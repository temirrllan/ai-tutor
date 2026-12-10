const fs = require('fs');
const path = require('path');
const { uid } = require('./store');
const llm = require('./llm');
const { toolsFor } = require('./tools');
const { Computer } = require('./computer');
const tutor = require('./tutor');

const MAX_HANDOFF_DEPTH = 4;
const clip = (s, n = 9000) => (s.length > n ? s.slice(0, n) + `\n…(${s.length - n} more chars truncated)` : s);

class Agent {
  constructor({ store, emit, computer, workspaceRoot }) {
    this.store = store;
    this.emit = emit;
    this.computer = computer;
    this.workspaceRoot = workspaceRoot;
    this.running = new Map(); // `${channelId}:${botId}` -> AbortController
    this.waiters = new Map(); // messageId -> resolve(bool)
    this.lastEmit = new Map();
    this.scheduler = null;
    // stale approvals from a previous session
    for (const list of Object.values(store.data.messages)) for (const m of list) {
      if ((m.kind === 'approval' || m.kind === 'signin') && m.meta?.status === 'pending') m.meta.status = 'expired';
      if (m.streaming) m.streaming = false;
    }
  }

  // ---------- messages ----------
  post(channelId, msg) {
    const m = { id: uid('m_'), ts: Date.now(), kind: 'text', text: '', ...msg, channelId };
    this.store.msgs(channelId).push(m);
    const list = this.store.msgs(channelId);
    const ch = this.store.channel(channelId);
    if (ch) ch.updatedAt = m.ts;
    if (list.length > 2000) list.splice(0, list.length - 2000);
    this.store.save();
    this.emit('message:new', { message: m });
    return m;
  }
  update(channelId, id, patch, throttle = false) {
    const m = this.store.msgs(channelId).find((x) => x.id === id);
    if (!m) return;
    Object.assign(m, patch);
    if (throttle) {
      const now = Date.now();
      if (now - (this.lastEmit.get(id) || 0) < 50) return;
      this.lastEmit.set(id, now);
    }
    this.store.save();
    this.emit('message:update', { message: m });
  }
  remove(channelId, id) {
    const list = this.store.msgs(channelId);
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) list.splice(i, 1);
    this.store.save();
    this.emit('message:delete', { channelId, id });
  }

  // ---------- routing ----------
  mentionedBots(text, channel) {
    const bots = [...this.store.data.bots].sort((a, b) => b.name.length - a.name.length);
    const found = [];
    const lower = text.toLowerCase();
    for (const b of bots) {
      if (lower.includes('@' + b.name.toLowerCase()) && !found.includes(b.id)) found.push(b.id);
    }
    return found;
  }

  async onUserMessage(channelId, text) {
    const ch = this.store.channel(channelId);
    if (!ch) return;
    this.post(channelId, { author: 'user', text });
    let targets = this.mentionedBots(text, ch);
    for (const id of targets) if (!ch.botIds.includes(id)) { ch.botIds.push(id); this.emit('state', {}); }
    if (!targets.length) {
      if (ch.kind === 'dm' || ch.botIds.length === 1) targets = ch.botIds.slice(0, 1);
    }
    this.store.save();
    // answer pending sign-in waits when user writes "done"/"signed in"
    if (/^(done|ok|signed in|готово|вошел|вошёл)\b/i.test(text.trim())) {
      for (const m of this.store.msgs(channelId)) if (m.kind === 'signin' && m.meta.status === 'pending') this.resolve(m.id, true);
    }
    await Promise.all(targets.map((id) => this.runBot(id, channelId, { depth: 0 })));
  }

  stop(channelId) {
    for (const [k, ac] of this.running) if (k.startsWith(channelId + ':')) ac.abort();
    for (const m of this.store.msgs(channelId)) if ((m.kind === 'approval' || m.kind === 'signin') && m.meta.status === 'pending') this.resolve(m.id, false);
  }

  // ---------- prompt ----------
  nameOf(author) {
    if (author === 'user') return this.store.data.settings.userName || 'User';
    if (author === 'system') return 'System';
    return this.store.bot(author)?.name || 'Former bot';
  }

  systemPrompt(bot, channel) {
    const s = this.store.data.settings;
    const others = this.store.data.bots.filter((b) => b.id !== bot.id);
    const now = new Date();
    return [
      `You are ${bot.name}, an AI teammate in the "${s.workspaceName}" workspace. Your role: ${bot.role || 'teammate'}.`,
      bot.instructions ? `## Your standing instructions\n${bot.instructions}` : '',
      `## Context\nNow: ${now.toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).\nYou are in ${channel.kind !== 'channel' ? `a direct conversation with ${s.userName}` : `#${channel.name}`}. Human teammate: ${s.userName}.`,
      others.length ? `## Other bots on the team (hand off with mention_bot)\n${others.map((b) => `- ${b.name}: ${b.role}`).join('\n')}` : '',
      bot.memory?.length ? `## Memory (things you learned)\n${bot.memory.map((m) => `- ${m.text}`).join('\n')}` : '',
      bot.skills?.length ? `## Skills you were taught by demonstration (use run_skill)\n${bot.skills.map((k) => `- "${k.name}": ${k.description || ''} (${k.steps.length} steps)`).join('\n')}` : '',
      `## How you work
- Work like a reliable teammate: take the task end to end, use your tools, then report back briefly with what you did and the result.
- You have your own computer (a browser with its own sessions). The user signs in for you; NEVER ask for passwords, 2FA codes or card numbers. If a site needs login, call request_sign_in.
- Actions that send, spend, delete or publish must declare the right action_type; they will wait for human approval.
- When you learn a durable fact about the team, its workflows or preferences, call save_memory.
- If you notice your instructions could be better, call suggest_improvement.
- If part of the task fits another bot better, hand it off with mention_bot.
- Keep chat replies concise; put long outputs in files with write_file.`,
    ].filter(Boolean).join('\n\n');
  }

  history(bot, channelId, limit = 40) {
    const list = this.store.msgs(channelId).filter((m) => ['text', 'job', 'meeting'].includes(m.kind) && (m.text || '').trim());
    const out = [];
    for (const m of list.slice(-limit)) {
      let role, content;
      if (m.author === bot.id) { role = 'assistant'; content = m.text; }
      else {
        role = 'user';
        const prefix = m.kind === 'job' ? '[Scheduled job]' : m.kind === 'meeting' ? '[Meeting]' : `${this.nameOf(m.author)}${m.author !== 'user' && m.author !== 'system' ? ' (bot)' : ''}:`;
        content = `${prefix} ${m.text}`;
      }
      const last = out[out.length - 1];
      if (last && last.role === role) last.content += '\n\n' + content;
      else out.push({ role, content });
    }
    if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: '(conversation start)' });
    if (out[out.length - 1].role !== 'user') out.push({ role: 'user', content: '(continue)' });
    return out;
  }

  // ---------- the agent loop ----------
  async runBot(botId, channelId, { depth = 0 } = {}) {
    const key = `${channelId}:${botId}`;
    if (this.running.has(key)) return;
    const bot = this.store.bot(botId);
    const channel = this.store.channel(channelId);
    if (!bot || !channel) return;
    const ac = new AbortController();
    this.running.set(key, ac);
    this.emit('run:status', { channelId, botId, running: true });
    const s = this.store.data.settings;
    const prompt = s.toolMode === 'prompt';
    const tools = toolsFor(bot);
    const messages = [{ role: 'system', content: this.systemPrompt(bot, channel) + (prompt ? llm.promptToolsBlock(tools) : '') }, ...this.history(bot, channelId)];
    let reply = null;
    // все чаты — режим репетитора: в решении одна модель Qwen3.5-0.8B, агенту с инструментами она не обучена
    return this.tutorTurn(bot, channelId, ac, key);
    const ensureReply = () => (reply ||= this.post(channelId, { author: bot.id, text: '', streaming: true, thinkStart: Date.now() }));
    try {
      for (let step = 0; step < (Number(s.maxSteps) || 15); step++) {
        const res = await llm.chat({
          settings: s, messages, signal: ac.signal,
          tools: prompt ? null : tools,
          onDelta: (full, reasoning = '') => {
            const shown = llm.stripThink(prompt ? llm.stripToolCalls(full) : full);
            const think = [reasoning, llm.extractThink(full)].filter(Boolean).join('\n');
            if (shown.trim() || think) {
              ensureReply();
              const patch = { text: shown, think };
              if (shown.trim() && !reply.thinkEnd && think) patch.thinkEnd = Date.now();
              this.update(channelId, reply.id, patch, true);
            }
          },
        });
        let calls = res.toolCalls;
        let text = llm.stripThink(res.content);
        const think = [res.reasoning, llm.extractThink(res.content)].filter(Boolean).join('\n');
        if (prompt) { calls = llm.parsePromptToolCalls(res.content); text = llm.stripToolCalls(text); }
        text = text.trim();
        if (reply) {
          if (text || think) this.update(channelId, reply.id, { text, think, streaming: false, thinkEnd: reply.thinkEnd || Date.now() });
          else this.remove(channelId, reply.id);
          reply = null;
        } else if (text) this.post(channelId, { author: bot.id, text });

        if (!calls.length) break;

        if (prompt) messages.push({ role: 'assistant', content: res.content });
        else messages.push({ role: 'assistant', content: res.content || null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) });

        const results = [];
        for (const c of calls) {
          if (ac.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          const tm = this.post(channelId, { author: bot.id, kind: 'tool', meta: { name: c.name, args: c.arguments, status: 'running' } });
          let out;
          try {
            out = await this.execTool(bot, channelId, c.name, c.arguments || {}, { depth, signal: ac.signal });
            this.update(channelId, tm.id, { meta: { ...tm.meta, status: 'done', result: String(out).slice(0, 600) } });
          } catch (e) {
            out = `ERROR: ${e.message}`;
            this.update(channelId, tm.id, { meta: { ...tm.meta, status: 'error', result: e.message } });
          }
          results.push({ c, out: clip(String(out)) });
        }
        if (prompt) messages.push({ role: 'user', content: results.map((r) => `<tool_response>\n${JSON.stringify({ name: r.c.name, result: r.out })}\n</tool_response>`).join('\n') });
        else for (const r of results) messages.push({ role: 'tool', tool_call_id: r.c.id, content: r.out });
      }
    } catch (e) {
      if (reply) { if (reply.text) this.update(channelId, reply.id, { streaming: false }); else this.remove(channelId, reply.id); }
      if (e.name === 'AbortError' || ac.signal.aborted) this.post(channelId, { author: bot.id, kind: 'notice', text: 'Stopped.' });
      else this.post(channelId, { author: bot.id, kind: 'error', text: e.message });
    } finally {
      this.running.delete(key);
      this.emit('run:status', { channelId, botId, running: false });
      this.autoTitle(channelId).catch(() => {});
    }
  }

  // Plain chats (bot.mode 'tutor') talk to the team's tutor service POST /chat instead of the agent LLM.
  async tutorTurn(bot, channelId, ac, key) {
    try {
      const turns = this.store.msgs(channelId)
        .filter((m) => m.kind === 'text' && m.text && !m.streaming && (m.author === 'user' || m.author === bot.id))
        .map((m) => ({ role: m.author === 'user' ? 'user' : 'assistant', content: m.text }));
      while (turns.length && turns[turns.length - 1].role !== 'user') turns.pop();
      if (!turns.length) return;
      const text = await tutor.chat(this.store.data.settings, bot.task || {}, turns, ac.signal);
      if (text) this.post(channelId, { author: bot.id, text });
    } catch (e) {
      if (e.name === 'AbortError' || ac.signal.aborted) this.post(channelId, { author: bot.id, kind: 'notice', text: 'Stopped.' });
      else this.post(channelId, { author: bot.id, kind: 'error', text: e.message });
    } finally {
      this.running.delete(key);
      this.emit('run:status', { channelId, botId: bot.id, running: false });
    }
  }

  // Short title for a chat after its first exchange.
  async autoTitle(channelId) {
    const ch = this.store.channel(channelId);
    if (!ch || ch.kind !== 'chat' || ch.titled) return;
    const first = this.store.msgs(channelId).find((m) => m.author === 'user');
    if (!first) return;
    ch.titled = true;
    let title = first.text.slice(0, 60);
    try {
      const t = await llm.simple({ settings: this.store.data.settings, system: 'Write a 2-5 word title for this conversation, in the language of the message. Output only the title, no quotes or punctuation at the end.', user: first.text.slice(0, 2000) });
      if (t && t.length < 80) title = t.replace(/^["'«]|["'»]$/g, '').trim();
    } catch {}
    ch.name = title;
    this.store.save();
    this.emit('state', {});
  }

  // Drop the agent's answer to the last user message and run again.
  async regenerate(channelId) {
    const list = this.store.msgs(channelId);
    let i = list.length - 1;
    while (i >= 0 && list[i].author !== 'user') i--;
    if (i < 0) return;
    for (const m of list.slice(i + 1)) this.remove(channelId, m.id);
    const ch = this.store.channel(channelId);
    await this.runBot(ch.botIds[0], channelId);
  }

  // ---------- approvals ----------
  waitFor(msgId, signal) {
    return new Promise((resolve) => {
      this.waiters.set(msgId, resolve);
      signal?.addEventListener('abort', () => this.resolve(msgId, false), { once: true });
    });
  }
  resolve(msgId, ok) {
    const r = this.waiters.get(msgId);
    for (const list of Object.values(this.store.data.messages)) {
      const m = list.find((x) => x.id === msgId);
      if (m && m.meta?.status === 'pending') { m.meta.status = ok ? 'approved' : 'discarded'; this.store.save(); this.emit('message:update', { message: m }); }
    }
    if (r) { this.waiters.delete(msgId); r(ok); }
  }
  async approve(bot, channelId, category, summary, signal) {
    const s = this.store.data.settings;
    if (!category || category === 'none' || !s.approvals?.[category]) return true;
    const m = this.post(channelId, { author: bot.id, kind: 'approval', meta: { category, summary, status: 'pending' } });
    this.emit('notify', { title: `${bot.name} needs approval`, body: summary, channelId });
    return this.waitFor(m.id, signal);
  }

  // ---------- files ----------
  wsPath(bot, p = '.') {
    const root = path.join(this.workspaceRoot, bot.id);
    fs.mkdirSync(root, { recursive: true });
    const full = path.resolve(root, p);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('Path escapes your workspace');
    return full;
  }

  // ---------- tools ----------
  async execTool(bot, channelId, name, a, { depth, signal }) {
    const tool = toolsFor(bot).find((t) => t.name === name);
    if (!tool) throw new Error(`Unknown or disabled tool: ${name}`);
    const cat = tool.gate ? tool.gate(a) : null;
    if (cat && cat !== 'none') {
      const ok = await this.approve(bot, channelId, cat, describe(name, a), signal);
      if (!ok) return `The human DISCARDED this ${cat} action. Do not retry it; ask what to do instead.`;
    }
    const C = this.computer;
    const touch = () => this.emit('computer:activity', { botId: bot.id, channelId });
    switch (name) {
      case 'browser_open': touch(); return Computer.formatPage(await C.open(bot.id, a.url));
      case 'browser_read': touch(); return Computer.formatPage(await C.read(bot.id));
      case 'browser_click': { touch(); const label = await C.click(bot.id, a.index); return `Clicked "${label}".\n\n` + Computer.formatPage(await C.read(bot.id)); }
      case 'browser_type': touch(); await C.type(bot.id, a.index, a.text, a.submit); return 'Typed.\n\n' + Computer.formatPage(await C.read(bot.id));
      case 'browser_scroll': touch(); await C.scroll(bot.id, a.direction); return Computer.formatPage(await C.read(bot.id));
      case 'browser_back': touch(); await C.back(bot.id); return Computer.formatPage(await C.read(bot.id));
      case 'request_sign_in': {
        await C.open(bot.id, a.url);
        this.emit('computer:open', { botId: bot.id });
        const m = this.post(channelId, { author: bot.id, kind: 'signin', meta: { url: a.url, reason: a.reason || '', status: 'pending' } });
        this.emit('notify', { title: `${bot.name} needs you to sign in`, body: a.url, channelId });
        const ok = await this.waitFor(m.id, signal);
        return ok ? 'User confirmed they are signed in.\n\n' + Computer.formatPage(await C.read(bot.id)) : 'User declined to sign in.';
      }
      case 'run_skill': {
        const sk = (bot.skills || []).find((k) => k.name.toLowerCase() === String(a.name).toLowerCase());
        if (!sk) throw new Error(`No skill named "${a.name}". Known: ${(bot.skills || []).map((k) => k.name).join(', ') || 'none'}`);
        touch();
        const log = await C.replay(bot.id, sk.steps, a.inputs || {});
        return `Replayed "${sk.name}":\n${log.join('\n')}\n\n` + Computer.formatPage(await C.read(bot.id));
      }
      case 'list_files': {
        const dir = this.wsPath(bot, a.dir || '.');
        const walk = (d, pre = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), pre + e.name + '/') : [pre + e.name]));
        const files = fs.existsSync(dir) ? walk(dir) : [];
        return files.length ? files.join('\n') : '(empty)';
      }
      case 'read_file': return fs.readFileSync(this.wsPath(bot, a.path), 'utf8');
      case 'write_file': {
        const p = this.wsPath(bot, a.path);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, a.content ?? '');
        this.post(channelId, { author: bot.id, kind: 'file', meta: { path: a.path, full: p, size: Buffer.byteLength(a.content ?? '') } });
        return `Saved ${a.path}`;
      }
      case 'delete_file': fs.rmSync(this.wsPath(bot, a.path), { force: true }); return `Deleted ${a.path}`;
      case 'http_request': {
        const res = await fetch(a.url, { method: a.method || 'GET', headers: a.headers || {}, body: a.body && (a.method || 'GET') !== 'GET' ? a.body : undefined, signal });
        const ct = res.headers.get('content-type') || '';
        let body = await res.text();
        if (ct.includes('html')) body = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        return `HTTP ${res.status}\n${clip(body, 8000)}`;
      }
      case 'mention_bot': {
        const other = this.store.data.bots.find((b) => b.name.toLowerCase() === String(a.bot_name).replace(/^@/, '').toLowerCase());
        if (!other) throw new Error(`No bot named ${a.bot_name}`);
        if (other.id === bot.id) throw new Error('You cannot hand off to yourself');
        const ch = this.store.channel(channelId);
        if (!ch.botIds.includes(other.id)) { ch.botIds.push(other.id); this.store.save(); this.emit('state', {}); }
        this.post(channelId, { author: bot.id, text: `@${other.name} ${a.message}` });
        if (depth + 1 > MAX_HANDOFF_DEPTH) return 'Handoff chain too deep; message posted but the bot was not started.';
        setTimeout(() => this.runBot(other.id, channelId, { depth: depth + 1 }), 50);
        return `Handed off to ${other.name}. They will reply in this channel; you can finish your part.`;
      }
      case 'schedule_job': {
        const schedule = a.daily_at ? { type: 'daily', time: a.daily_at, days: a.weekdays?.length ? a.weekdays : [1, 2, 3, 4, 5] } : { type: 'interval', minutes: Math.max(5, Number(a.every_minutes) || 60) };
        const job = { id: uid('job_'), botId: bot.id, channelId, name: a.name, prompt: a.prompt, schedule, enabled: true, createdAt: Date.now(), lastRun: 0 };
        this.store.data.jobs.push(job);
        this.store.save();
        this.emit('state', {});
        return `Scheduled job "${a.name}" (${schedule.type === 'daily' ? `daily at ${schedule.time}` : `every ${schedule.minutes} min`}).`;
      }
      case 'list_jobs': {
        const jobs = this.store.data.jobs.filter((j) => j.botId === bot.id);
        return jobs.length ? jobs.map((j) => `- ${j.name} [${j.enabled ? 'on' : 'off'}]: ${j.prompt}`).join('\n') : 'No jobs.';
      }
      case 'save_memory': {
        const item = { id: uid('mem_'), text: String(a.fact).trim(), ts: Date.now() };
        bot.memory ||= [];
        bot.memory.push(item);
        this.store.save();
        this.emit('state', {});
        this.post(channelId, { author: bot.id, kind: 'memory', meta: { text: item.text } });
        return 'Saved to memory.';
      }
      case 'suggest_improvement': {
        this.post(channelId, { author: bot.id, kind: 'suggestion', meta: { suggestion: a.suggestion, reason: a.reason || '', status: 'pending' } });
        return 'Suggestion shown to the user.';
      }
    }
    throw new Error(`Tool ${name} not implemented`);
  }

  acceptSuggestion(msgId, accept) {
    for (const [chId, list] of Object.entries(this.store.data.messages)) {
      const m = list.find((x) => x.id === msgId);
      if (!m || m.kind !== 'suggestion' || m.meta.status !== 'pending') continue;
      if (accept) {
        const bot = this.store.bot(m.author);
        if (bot) bot.instructions = (bot.instructions || '').trimEnd() + '\n- ' + m.meta.suggestion;
        this.emit('state', {});
      }
      this.update(chId, m.id, { meta: { ...m.meta, status: accept ? 'accepted' : 'dismissed' } });
    }
  }

  // ---------- jobs ----------
  async runJob(job) {
    const bot = this.store.bot(job.botId);
    const ch = this.store.channel(job.channelId);
    if (!bot || !ch) return;
    job.lastRun = Date.now();
    this.store.save();
    this.post(ch.id, { author: 'system', kind: 'job', text: job.prompt, meta: { jobName: job.name, botId: bot.id } });
    await this.runBot(bot.id, ch.id);
  }

  // ---------- meetings ----------
  async meetingContribute({ botId, transcript, chat }) {
    const bot = this.store.bot(botId);
    const s = this.store.data.settings;
    const sys = `${this.systemPrompt(bot, { kind: 'channel', name: 'meeting' })}\n\nYou are sitting in a live meeting as a participant. You only see the transcript. Speak up ONLY if you add real value: a question was directed at you (${bot.name}) or the group that you can answer, a fact is wrong, or someone asked for information you have. Reply in 1-3 short sentences. Otherwise reply exactly: PASS`;
    const user = `Meeting chat so far:\n${chat || '(none)'}\n\nTranscript (latest at the end):\n${transcript.slice(-12000)}`;
    const out = await llm.simple({ settings: s, system: sys, user });
    return /^\W*PASS\W*$/i.test(out) ? null : out;
  }

  async meetingEnd({ botId, channelId, title, transcript, chat }) {
    const ch = this.store.channel(channelId);
    if (!ch.botIds.includes(botId)) ch.botIds.push(botId);
    this.post(channelId, {
      author: 'system', kind: 'meeting',
      text: `Meeting "${title || 'Untitled'}" just ended. Please post a concise summary (decisions, action items with owners, open questions), save anything durable to memory, write the full notes to meetings/<date>-<slug>.md, and follow up on action items that are yours.\n\nMeeting chat:\n${chat || '(none)'}\n\nTranscript:\n${clip(transcript || '(empty)', 30000)}`,
      meta: { title },
    });
    await this.runBot(botId, channelId);
  }
}

function describe(name, a) {
  switch (name) {
    case 'browser_click': return `Click element [${a.index}] on the current page (${a.action_type})`;
    case 'browser_type': return `Type "${String(a.text).slice(0, 120)}" and submit (${a.action_type})`;
    case 'http_request': return `${a.method || 'GET'} ${a.url}${a.body ? `\n${String(a.body).slice(0, 300)}` : ''}`;
    case 'delete_file': return `Delete file ${a.path}`;
    default: return `${name} ${JSON.stringify(a).slice(0, 300)}`;
  }
}

module.exports = { Agent };
