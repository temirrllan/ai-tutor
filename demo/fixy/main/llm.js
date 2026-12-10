// OpenAI-compatible chat client (vLLM, Ollama, LM Studio, TGI, llama.cpp server, OpenRouter...)

function headers(apiKey) {
  const h = { 'Content-Type': 'application/json' };
  if (apiKey) h.Authorization = `Bearer ${apiKey}`;
  return h;
}

const base = (u) => (u || '').replace(/\/+$/, '');

function stripThink(s) {
  return (s || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^\s+/, '');
}

// ---- prompt-mode tool calling (Hermes / Qwen style) ----
function promptToolsBlock(tools) {
  return `\n\n# Tools\nYou can call tools. To call one, output exactly:\n<tool_call>\n{"name": "<tool name>", "arguments": { ... }}\n</tool_call>\nYou may output several tool calls. After calling tools, STOP and wait: results come back inside <tool_response> tags. When you are done, answer normally without tool calls.\n\nAvailable tools (JSON schema):\n${tools
    .map((t) => JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }))
    .join('\n')}`;
}

function parsePromptToolCalls(text) {
  const calls = [];
  const re = /<tool_call>\s*([\s\S]*?)\s*(<\/tool_call>|$)/g;
  let m;
  while ((m = re.exec(text))) {
    try {
      const j = JSON.parse(m[1]);
      calls.push({ id: 'call_' + Math.random().toString(36).slice(2, 10), name: j.name, arguments: j.arguments || j.parameters || {} });
    } catch { /* ignore malformed */ }
  }
  return calls;
}

function stripToolCalls(text) {
  return text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
}

/**
 * Stream a chat completion.
 * Returns { content, toolCalls: [{id, name, arguments(object)}] }
 */
async function chat({ settings, messages, tools, signal, onDelta }) {
  if (!settings.baseUrl) throw new Error('Model API URL is not set. Open Settings.');
  const body = { model: settings.model || undefined, messages, stream: true };
  if (settings.temperature !== '' && settings.temperature != null) body.temperature = Number(settings.temperature);
  if (Number(settings.maxTokens) > 0) body.max_tokens = Number(settings.maxTokens);
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    body.tool_choice = 'auto';
  }
  const res = await fetch(base(settings.baseUrl) + '/chat/completions', {
    method: 'POST',
    headers: headers(settings.apiKey),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Model API error ${res.status}: ${t.slice(0, 400)}`);
  }

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('event-stream')) {
    const j = await res.json();
    const m = j.choices?.[0]?.message || {};
    const content = m.content || '';
    onDelta?.(content);
    return { content, toolCalls: normalizeCalls(m.tool_calls) };
  }

  let content = '';
  let reasoning = '';
  const acc = []; // tool call accumulators by index
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      const rc = d.reasoning_content || d.reasoning;
      if (rc) {
        reasoning += rc;
        onDelta?.(content, reasoning);
      }
      if (d.content) {
        content += d.content;
        onDelta?.(content, reasoning);
      }
      for (const tc of d.tool_calls || []) {
        const k = tc.index ?? acc.length;
        acc[k] ||= { id: '', name: '', args: '' };
        if (tc.id) acc[k].id = tc.id;
        if (tc.function?.name) acc[k].name += tc.function.name;
        if (tc.function?.arguments) acc[k].args += tc.function.arguments;
      }
    }
  }
  const toolCalls = acc.filter(Boolean).map((a) => ({
    id: a.id || 'call_' + Math.random().toString(36).slice(2, 10),
    name: a.name,
    arguments: safeJson(a.args),
  }));
  return { content, reasoning, toolCalls };
}

// Pull <think>…</think> text out of content (for reasoning fine-tunes).
function extractThink(s) {
  const parts = [];
  (s || '').replace(/<think>([\s\S]*?)(<\/think>|$)/g, (_, t) => { parts.push(t); return ''; });
  return parts.join('\n').trim();
}

function safeJson(s) {
  if (!s) return {};
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch { return { _raw: s }; }
}

function normalizeCalls(calls) {
  return (calls || []).map((c) => ({ id: c.id || 'call_' + Math.random().toString(36).slice(2, 10), name: c.function?.name, arguments: safeJson(c.function?.arguments) }));
}

async function simple({ settings, system, user, signal }) {
  const r = await chat({ settings, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], signal });
  return stripThink(r.content).trim();
}

async function listModels(settings) {
  const res = await fetch(base(settings.baseUrl) + '/models', { headers: headers(settings.apiKey) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
}

async function transcribe(settings, buffer, mime) {
  const url = base(settings.sttBaseUrl || settings.baseUrl) + '/audio/transcriptions';
  const fd = new FormData();
  const ext = mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm';
  fd.append('file', new Blob([buffer], { type: mime }), `chunk.${ext}`);
  fd.append('model', settings.sttModel || 'whisper-1');
  const h = {};
  const key = settings.sttApiKey || settings.apiKey;
  if (key) h.Authorization = `Bearer ${key}`;
  const res = await fetch(url, { method: 'POST', headers: h, body: fd });
  if (!res.ok) throw new Error(`Transcription error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  return (j.text || '').trim();
}

module.exports = { chat, simple, listModels, transcribe, stripThink, extractThink, promptToolsBlock, parsePromptToolCalls, stripToolCalls };
