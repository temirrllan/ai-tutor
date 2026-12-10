const { app, BrowserWindow, ipcMain, shell, Notification, session } = require('electron');
const path = require('path');
const { Store, uid } = require('./store');
const { Agent } = require('./agent');
const { Computer } = require('./computer');
const { Scheduler } = require('./scheduler');
const llm = require('./llm');
const voice = require('./voice');
const tutor = require('./tutor');

// как app/leak.is_same_answer: числа сравниваются по значению (запятая = точка, дроби a/b), иначе текст без регистра и пробелов
function sameAnswer(a, b) {
  const norm = (s) => String(s).toLowerCase().replace(/−/g, '-').replace(/\s+/g, ' ').trim();
  const num = (s) => {
    const t = norm(s).replace(/,/g, '.').replace(/\s/g, '');
    const m = t.match(/^(-?\d+(?:\.\d+)?)(?:\/(-?\d+(?:\.\d+)?))?$/);
    return m ? (m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1])) : null;
  };
  const x = num(a), y = num(b);
  if (x !== null && y !== null) return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(y));
  return norm(a) === norm(b);
}
const TEMPLATES = require('./templates');

let win, store, agent, computer, scheduler;
if (process.env.FIXY_USER_DATA) app.setPath('userData', process.env.FIXY_USER_DATA);
app.setName('Fixy');

const emit = (type, payload = {}) => {
  if (win && !win.isDestroyed()) win.webContents.send('fixy:event', { type, ...payload });
};

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1040, minHeight: 640,
    title: 'Fixy',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#0b0b0d',
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); } });
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(wc === win.webContents && ['media', 'notifications', 'clipboard-sanitized-write'].includes(perm)));
}

function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => fn(...args));
}

function installTemplate(id) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error('Unknown template');
  let name = t.name;
  let n = 2;
  while (store.data.bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) name = `${t.name} ${n++}`;
  const bot = {
    id: uid('bot_'), name, emoji: t.emoji, color: t.color, role: t.role, description: t.description,
    instructions: t.instructions, tools: { ...t.tools }, memory: [], skills: [], templateId: t.id, createdAt: Date.now(),
  };
  store.data.bots.push(bot);
  const dm = { id: uid('ch_'), name: bot.name, kind: 'dm', botIds: [bot.id], createdAt: Date.now() };
  store.data.channels.push(dm);
  for (const j of t.jobs || []) store.data.jobs.push({ id: uid('job_'), botId: bot.id, channelId: dm.id, name: j.name, prompt: j.prompt, schedule: j.schedule, enabled: j.enabled, createdAt: Date.now(), lastRun: 0 });
  store.save();
  agent.post(dm.id, { author: bot.id, text: `Hi! I'm **${bot.name}** — ${t.description}\n\nTell me about your setup (tools, links, who owns what) and I'll get started. If I need to sign in somewhere, I'll open it on my computer for you.` });
  return { botId: bot.id, channelId: dm.id };
}

app.whenReady().then(() => {
  store = new Store(path.join(app.getPath('userData'), 'fixy-data.json'));
  createWindow();
  // прогрев: первый запрос к модели грузит веса и кеширует системный промпт — делаем его до первого вопроса на демо
  tutor.ask(store.data.settings, { subject: 'math', language: 'ru', task: '2 + 2', correct_answer: '4', student_answer: '5' }).catch(() => {});
  computer = new Computer(win, emit);
  agent = new Agent({ store, emit, computer, workspaceRoot: path.join(app.getPath('userData'), 'workspaces') });
  scheduler = new Scheduler(store, agent);
  scheduler.start();
  const origEmit = agent.emit;
  agent.emit = (type, p) => {
    if (type === 'state') return origEmit('state', { state: store.publicState() });
    if (type === 'notify') {
      if (!win.isFocused() && Notification.isSupported()) new Notification({ title: p.title, body: p.body }).show();
      return origEmit('notify', p);
    }
    return origEmit(type, p);
  };
  const changed = () => { store.save(); agent.emit('state'); return store.publicState(); };

  // ---- state ----
  handle('state:get', () => store.publicState());
  handle('templates', () => TEMPLATES);
  handle('messages:get', (channelId) => store.msgs(channelId));
  handle('messages:send', (channelId, text) => { agent.onUserMessage(channelId, text); return true; });
  handle('messages:clear', (channelId) => { store.data.messages[channelId] = []; store.save(); return true; });
  handle('run:stop', (channelId) => agent.stop(channelId));
  handle('running', () => [...agent.running.keys()]);

  // ---- chats (single agent) ----
  const agentBot = () => {
    if (!store.data.bots.length) store.data.bots.push({ id: uid('bot_'), name: 'Fixy', emoji: '✦', color: '#e6e5e3', role: 'AI agent', description: '', instructions: '', tools: { browser: true, files: true, http: true, schedule: true, handoff: false }, memory: [], skills: [], createdAt: Date.now() });
    return store.data.bots[0];
  };
  handle('chat:create', () => {
    const ch = { id: uid('ch_'), name: 'New chat', kind: 'chat', botIds: [agentBot().id], createdAt: Date.now(), updatedAt: Date.now() };
    store.data.channels.push(ch);
    changed();
    return ch;
  });
  handle('chat:rename', (id, name) => { const c = store.channel(id); c.name = name; c.titled = true; return changed(); });
  handle('chat:pin', (id, pinned) => { store.channel(id).pinned = pinned; return changed(); });
  handle('chat:regenerate', (id) => { agent.regenerate(id); return true; });
  handle('agent:get', () => agentBot());

  // ---- channels ----
  handle('channel:create', ({ name, botIds }) => {
    const ch = { id: uid('ch_'), name: String(name).toLowerCase().replace(/[^a-z0-9а-яё_-]+/gi, '-').replace(/^-|-$/g, '') || 'channel', kind: 'channel', botIds: botIds || [], createdAt: Date.now() };
    store.data.channels.push(ch);
    changed();
    return ch;
  });
  handle('channel:update', (id, patch) => { Object.assign(store.channel(id), patch); return changed(); });
  handle('channel:delete', (id) => {
    store.data.channels = store.data.channels.filter((c) => c.id !== id);
    delete store.data.messages[id];
    store.data.jobs = store.data.jobs.filter((j) => j.channelId !== id);
    return changed();
  });
  handle('dm:open', (botId) => {
    let ch = store.data.channels.find((c) => c.kind === 'dm' && c.botIds[0] === botId);
    if (!ch) { ch = { id: uid('ch_'), name: store.bot(botId).name, kind: 'dm', botIds: [botId], createdAt: Date.now() }; store.data.channels.push(ch); changed(); }
    return ch.id;
  });

  // ---- bots ----
  handle('bot:create', (b) => {
    const bot = { id: uid('bot_'), emoji: '✦', color: '#8b8bff', role: '', description: '', instructions: '', tools: { browser: true, files: true, http: true, schedule: true, handoff: true }, memory: [], skills: [], createdAt: Date.now(), ...b };
    store.data.bots.push(bot);
    const dm = { id: uid('ch_'), name: bot.name, kind: 'dm', botIds: [bot.id], createdAt: Date.now() };
    store.data.channels.push(dm);
    changed();
    return { botId: bot.id, channelId: dm.id };
  });
  handle('bot:update', (id, patch) => {
    const bot = store.bot(id);
    Object.assign(bot, patch);
    if (patch.name) for (const c of store.data.channels) if (c.kind === 'dm' && c.botIds[0] === id) c.name = patch.name;
    return changed();
  });
  handle('bot:delete', (id) => {
    computer.destroy(id);
    store.data.bots = store.data.bots.filter((b) => b.id !== id);
    const dms = store.data.channels.filter((c) => c.kind === 'dm' && c.botIds[0] === id).map((c) => c.id);
    store.data.channels = store.data.channels.filter((c) => !dms.includes(c.id));
    for (const c of store.data.channels) c.botIds = c.botIds.filter((b) => b !== id);
    for (const d of dms) delete store.data.messages[d];
    store.data.jobs = store.data.jobs.filter((j) => j.botId !== id);
    return changed();
  });
  handle('bot:deleteMemory', (botId, memId) => { const b = store.bot(botId); b.memory = b.memory.filter((m) => m.id !== memId); return changed(); });
  handle('bot:addMemory', (botId, text) => { store.bot(botId).memory.push({ id: uid('mem_'), text, ts: Date.now() }); return changed(); });
  handle('bot:deleteSkill', (botId, skId) => { const b = store.bot(botId); b.skills = b.skills.filter((m) => m.id !== skId); return changed(); });
  handle('bot:openWorkspace', (botId) => shell.openPath(agent.wsPath(store.bot(botId))));
  handle('template:install', (id) => { const r = installTemplate(id); changed(); return r; });

  // ---- approvals / suggestions ----
  handle('approval:resolve', (msgId, ok) => agent.resolve(msgId, ok));
  handle('suggestion:resolve', (msgId, ok) => agent.acceptSuggestion(msgId, ok));
  handle('file:open', (full) => shell.openPath(full));
  handle('file:reveal', (full) => shell.showItemInFolder(full));

  // ---- jobs ----
  handle('job:create', (j) => { store.data.jobs.push({ id: uid('job_'), enabled: true, createdAt: Date.now(), lastRun: 0, ...j }); return changed(); });
  handle('job:update', (id, patch) => { Object.assign(store.data.jobs.find((j) => j.id === id), patch); return changed(); });
  handle('job:delete', (id) => { store.data.jobs = store.data.jobs.filter((j) => j.id !== id); return changed(); });
  handle('job:run', (id) => { agent.runJob(store.data.jobs.find((j) => j.id === id)); return true; });

  // ---- settings ----
  handle('settings:save', (s) => { store.data.settings = { ...store.data.settings, ...s }; return changed(); });
  handle('models:list', async (s) => llm.listModels({ ...store.data.settings, ...(s || {}) }));
  handle('model:test', async (s) => {
    const settings = { ...store.data.settings, ...(s || {}) };
    const t0 = Date.now();
    const out = await llm.simple({ settings, system: 'You are a test.', user: 'Reply with: ok' });
    return { ok: true, reply: out.slice(0, 200), ms: Date.now() - t0 };
  });

  // ---- computer ----
  handle('computer:show', (botId, bounds) => computer.show(botId, bounds));
  handle('computer:bounds', (bounds) => computer.setBounds(bounds));
  handle('computer:hide', () => computer.hide());
  handle('computer:navigate', (botId, url) => { computer.open(botId, url); return true; });
  handle('computer:back', (botId) => computer.back(botId));
  handle('computer:forward', (botId) => computer.forward(botId));
  handle('computer:reload', (botId) => computer.reload(botId));
  handle('teach:start', (botId) => computer.startRecording(botId));
  handle('teach:cancel', (botId) => { computer.stopRecording(botId); return true; });
  handle('teach:stop', async (botId, { name, description }) => {
    const steps = computer.stopRecording(botId);
    if (!steps.length) throw new Error('Nothing was recorded. Navigate and click around on the bot\'s computer while teaching.');
    const bot = store.bot(botId);
    bot.skills ||= [];
    const existing = bot.skills.find((k) => k.name.toLowerCase() === name.toLowerCase());
    if (existing) Object.assign(existing, { description, steps, ts: Date.now() });
    else bot.skills.push({ id: uid('sk_'), name, description, steps, ts: Date.now() });
    changed();
    const dm = store.data.channels.find((c) => c.kind === 'dm' && c.botIds[0] === botId);
    if (dm) agent.post(dm.id, { author: botId, kind: 'skill', meta: { name, description, count: steps.length } });
    return { count: steps.length };
  });

  // ---- meetings ----
  // Speech-to-text: ElevenLabs Scribe when a key is set, otherwise an OpenAI-compatible Whisper server.
  const transcribe = (buf, mime) => (store.data.settings.elevenApiKey ? voice.stt(store.data.settings, Buffer.from(buf), mime) : llm.transcribe(store.data.settings, Buffer.from(buf), mime));
  handle('meeting:transcribe', transcribe);

  // ---- voice mode ----
  handle('voice:stt', transcribe);
  handle('voice:tts', (text, voiceId) => voice.tts(store.data.settings, text, voiceId));
  handle('voice:voices', (s) => voice.voices({ ...store.data.settings, ...(s || {}) }));
  // Send a spoken message and resolve with the bot's reply text once its turn is done.
  handle('voice:ask', async (channelId, text) => {
    const before = store.msgs(channelId).length;
    await agent.onUserMessage(channelId, text);
    return store.msgs(channelId).slice(before).filter((m) => m.author !== 'user' && m.kind === 'text' && m.text).map((m) => m.text).join('\n\n');
  });
  // ---- tutor demo: the team's tutor service (main/tutor.js) ----
  handle('tutor:health', () => tutor.health(store.data.settings));
  handle('tutor:ask', (row) => tutor.ask(store.data.settings, row));
  // Тренажёр: задача из банка (открытые data/check.csv + train.csv). Верный ответ остаётся здесь, в окно не уходит.
  const bank = require('./bank.json');
  handle('trainer:next', (subject, language) => {
    const pool = bank.map((t, i) => ({ ...t, i })).filter((t) => t.subject === subject && t.language === language);
    const t = pool[Math.floor(Math.random() * pool.length)];
    return t && { id: t.i, subject: t.subject, language: t.language, topic: t.topic, level: t.level, task: t.task };
  });
  handle('trainer:answer', async (id, studentAnswer) => {
    const t = bank[id];
    if (!t) throw new Error('Задача не найдена');
    const row = { subject: t.subject, language: t.language, task: t.task, correct_answer: t.correct_answer, student_answer: String(studentAnswer || '').trim() };
    const r = await tutor.ask(store.data.settings, row);
    return { ...r, correct: sameAnswer(row.student_answer, t.correct_answer) };
  });
  // A tutor reply posted into a chat (Репетитор screen → «Обсудить в чате»).
  handle('chat:seed', (channelId, botId, text) => { agent.post(channelId, { author: botId, text }); return true; });
  handle('meeting:contribute', (p) => agent.meetingContribute(p));
  handle('meeting:end', (p) => { agent.meetingEnd(p); return true; });

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => store?.flush());
app.on('window-all-closed', () => { store?.flush(); app.quit(); });
