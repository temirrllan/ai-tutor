// The team's tutor service (app/server.py): POST /tutor (JSON for grading) and POST /chat (talk about a task).
// Plain HTTP from the main process; separate from the agent LLM (settings.baseUrl).
const FIELDS = ['subject', 'language', 'task', 'correct_answer', 'student_answer'];

function base(settings) {
  const u = String(settings.tutorUrl || 'http://localhost:8000').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(u)) throw new Error('Адрес репетитора должен начинаться с http:// или https://');
  return u;
}

async function post(settings, path, body, ms, signal) {
  const url = base(settings);
  const init = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) };
  const go = async () => {
    try {
      return await fetch(url + path, { ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms) });
    } catch (e) {
      if (e.name === 'AbortError' && signal?.aborted) throw e;
      if (e.name === 'TimeoutError') throw new Error(`Репетитор думал дольше ${ms / 1000} с`);
      throw new Error(`Репетитор недоступен по адресу ${url}. Запущен ли сервис?`);
    }
  };
  let res = await go();
  if (res.status >= 500) res = await go(); // one retry: a live demo should survive a single server hiccup
  if (!res.ok) throw new Error(`Сервис репетитора ответил ошибкой ${res.status}`);
  return res.json();
}

const pick = (row) => Object.fromEntries(FIELDS.map((k) => [k, String(row?.[k] ?? '').trim()]));

async function ask(settings, row) {
  const t0 = Date.now();
  const j = await post(settings, '/tutor', pick(row), 30000);
  return {
    diagnosis: typeof j.diagnosis === 'string' ? j.diagnosis : '',
    hint_steps: Array.isArray(j.hint_steps) ? j.hint_steps.map(String) : [],
    check_question: typeof j.check_question === 'string' ? j.check_question : '',
    ms: Date.now() - t0,
  };
}

// turns: [{role: 'user'|'assistant', content}], last one from the student. Server keeps at most 20, 2000 chars each.
async function chat(settings, task, turns, signal) {
  const t = pick(task);
  const body = { ...t, language: t.language === 'kk' ? 'kk' : 'ru', messages: turns.slice(-20).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })) };
  const j = await post(settings, '/chat', body, 30000, signal);
  return String(j.reply || '').trim();
}

async function health(settings) {
  try { await post(settings, '/health', null, 4000); return true; } catch { return false; }
}

module.exports = { ask, chat, health };
