/* Fixy — AI bots desktop app. Vanilla JS, no build step. */
const api = window.fixy;
const S = {
  state: null,
  msgs: {},
  botId: null,
  running: new Set(),
  nav: {},
  panel: false,
  attachments: [],
  openSteps: new Set(),
  openThink: new Set(),
  modal: false,
  rec: null,
};

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// формулы модели в LaTeX ($6^2$, \frac{a}{b}) → обычный текст (6², a/b): в демо без отрисовки TeX
const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻', '+': '⁺', 'n': 'ⁿ' };
const SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
const TEXW = { cdot: '·', times: '×', div: ':', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', infty: '∞', pi: 'π', alpha: 'α', beta: 'β', gamma: 'γ', Delta: 'Δ', delta: 'δ', lambda: 'λ', mu: 'μ', omega: 'ω', Omega: 'Ω', theta: 'θ', rho: 'ρ', sigma: 'σ', to: '→', rightarrow: '→', circ: '°', degree: '°', left: '', right: '', quad: ' ', ',': ' ', ';': ' ', '!': '' };
function texify(m) {
  let t = m;
  for (let i = 0; i < 3; i++) {
    t = t.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${/^\w+$/.test(a) ? a : '(' + a + ')'}/${/^\w+$/.test(b) ? b : '(' + b + ')'}`)
      .replace(/\\sqrt\{([^{}]*)\}/g, (_, a) => `√${/^\w+$/.test(a) ? a : '(' + a + ')'}`)
      .replace(/\\(?:text|mathrm|mathbf|operatorname)\{([^{}]*)\}/g, '$1');
  }
  t = t.replace(/\^\{([-+\dn]+)\}|\^([-+]?\d+|n)/g, (x, a, b) => [...(a || b)].map((c) => SUP[c] || c).join(''))
    .replace(/_\{(\d+)\}|_(\d)/g, (x, a, b) => [...(a || b)].map((c) => SUB[c] || c).join(''))
    .replace(/\\([a-zA-Z]+|[,;!])/g, (x, w) => (w in TEXW ? TEXW[w] : w))
    .replace(/[{}]/g, '');
  return t;
}
const tex = (s) => String(s ?? '').replace(/\$\$([^$]+)\$\$|\$([^$\n]+)\$|\\\(([^]*?)\\\)/g, (_, a, b, c) => texify(a || b || c));
const ic = (n, s = 18, w) => window.icon(n, s, w);
const bot = (id) => S.state.bots.find((b) => b.id === id);
const dmOf = (botId) => S.state.channels.find((c) => c.kind === 'dm' && c.botIds[0] === botId);
const chId = () => dmOf(S.botId)?.id;
const isRunning = (cid) => !!cid && [...S.running].some((k) => k.startsWith(cid + ':'));
const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const call = async (...a) => { try { return await api.call(...a); } catch (e) { toast(cleanErr(e), true); throw e; } };
const initials = (n) => String(n || 'Y').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
function toast(text, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = text;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 6000 : 2200);
}

DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener'); } });
marked.setOptions({ breaks: true, gfm: true });
function md(t) {
  let s = tex(t || '');
  const names = S.state.bots.map((b) => b.name).sort((a, b) => b.length - a.length);
  if (names.length) s = s.replace(new RegExp('@(' + names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'g'), (m) => `<span class="mention">${esc(m)}</span>`);
  return DOMPurify.sanitize(marked.parse(s));
}

// ---------- init ----------
async function init() {
  S.state = await api.call('state:get');
  for (const k of await api.call('running')) S.running.add(k);
  for (const b of S.state.bots) if (!dmOf(b.id)) await api.call('dm:open', b.id);
  S.state = await api.call('state:get');
  await Promise.all(S.state.channels.map(async (c) => (S.msgs[c.id] = await api.call('messages:get', c.id))));
  S.botId = (S.state.bots.find((b) => b.pinned) || S.state.bots[0])?.id || null;
  api.on(onEvent);
  renderSidebar();
  renderMain();
  window.addEventListener('resize', syncBounds);
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
    if (mod && e.key === ',') { e.preventDefault(); openSettings(); }
    if (e.key === 'Escape') { if (VM.on) closeVoice(); else if ($('.pop')) closePop(); else if (S.modal) closeModal(); }
  });
  document.addEventListener('mousedown', (e) => { if ($('.pop') && !e.target.closest('.pop')) closePop(); });
  const s = S.state.settings;
  if (!s.model && !s.apiKey && s.baseUrl === 'http://localhost:8081/v1') setTimeout(() => openSettings('model'), 400);
}

function onEvent(ev) {
  switch (ev.type) {
    case 'state':
      S.state = ev.state;
      if (S.botId && !bot(S.botId)) S.botId = S.state.bots[0]?.id || null;
      renderSidebar();
      renderTop();
      break;
    case 'message:new': {
      const m = ev.message;
      (S.msgs[m.channelId] ||= []).push(m);
      if (m.channelId === chId()) appendMsg(m);
      else if (m.author !== 'user' && m.kind === 'text') { const c = S.state.channels.find((x) => x.id === m.channelId); if (c) c.unread = true; }
      renderSidebar();
      break;
    }
    case 'message:update': {
      const m = ev.message;
      const list = S.msgs[m.channelId];
      if (list) { const i = list.findIndex((x) => x.id === m.id); if (i >= 0) list[i] = m; }
      if (m.channelId === chId()) updateMsg(m);
      if (!m.streaming) renderSidebar();
      break;
    }
    case 'message:delete': {
      const list = S.msgs[ev.channelId];
      if (list) S.msgs[ev.channelId] = list.filter((x) => x.id !== ev.id);
      $(`[data-mid="${ev.id}"]`)?.remove();
      break;
    }
    case 'run:status': {
      const k = `${ev.channelId}:${ev.botId}`;
      ev.running ? S.running.add(k) : S.running.delete(k);
      renderSidebar();
      if (ev.channelId === chId()) { renderTyping(); renderGo(); refreshActions(); }
      break;
    }
    case 'computer:nav':
      S.nav[ev.botId] = ev;
      if (ev.botId === S.botId) updateUrlbar();
      break;
    case 'computer:activity':
    case 'computer:open':
      if (ev.botId !== S.botId) break;
      if (!S.panel && (ev.type === 'computer:open' || S.state.settings.autoOpenComputer)) openPanel();
      break;
    case 'notify':
      if (ev.channelId !== chId()) toast(ev.title);
      break;
  }
}

// ---------- sidebar ----------
function preview(b) {
  const c = dmOf(b.id);
  if (!c) return '';
  if (isRunning(c.id)) return { t: 'печатает…', typing: true };
  const list = S.msgs[c.id] || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.kind === 'text' && m.text) return { t: (m.author === 'user' ? 'Вы: ' : '') + m.text.replace(/<file[\s\S]*?<\/file>/g, '').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim() };
    if (m.kind === 'approval' && m.meta.status === 'pending') return { t: 'Ждёт подтверждения' };
  }
  return { t: b.description || b.role || '' };
}

function renderSidebar() {
  const bots = S.state.bots;
  const pinned = bots.filter((b) => b.pinned);
  const rest = bots.filter((b) => !b.pinned).sort((a, b) => (dmOf(b.id)?.updatedAt || b.createdAt) - (dmOf(a.id)?.updatedAt || a.createdAt));
  const unread = (b) => dmOf(b.id)?.unread && b.id !== S.botId;
  $('#sidebar').innerHTML = `
    <div class="s-top">
      <button class="rb" id="s-search" title="Поиск  ⌘K">${ic('search', 19)}</button>
      <button class="rb" id="s-new" title="Новый чат  ⌘N">${ic('plus', 20)}</button>
    </div>
    <button class="tutor-row ${S.view === 'tutor' ? 'active' : ''}" id="s-tutor">${ic('bulb', 20)}<span>Репетитор</span></button>
    <div class="s-scroll">
      ${pinned.length ? `<div class="pins">${pinned.map((b) => `<button class="pin ${b.id === S.botId ? 'active' : ''}" data-bot="${b.id}" title="${esc(b.name)}">${blob(b, 66, isRunning(dmOf(b.id)?.id))}<span class="nm">${esc(b.name)}</span>${unread(b) ? '<span class="dot"></span>' : ''}</button>`).join('')}</div>` : ''}
      ${rest.map((b) => { const p = preview(b); return `<button class="bot-row ${b.id === S.botId ? 'active' : ''}" data-bot="${b.id}">${blob(b, 46, isRunning(dmOf(b.id)?.id))}<div class="txt"><div class="nm">${esc(b.name)}</div><div class="pv ${p.typing ? 'typing' : ''}">${esc(p.t || '')}</div></div>${unread(b) ? '<span class="dot"></span>' : ''}</button>`; }).join('')}
    </div>
    <div class="s-foot"><button class="me-row" id="s-me"><span class="initials">${esc(initials(S.state.settings.userName))}</span><span>${esc(S.state.settings.userName)}</span></button></div>`;
  $('#s-search').onclick = openSearch;
  $('#s-new').onclick = newChat;
  $('#s-me').onclick = () => openSettings();
  $('#s-tutor').onclick = openTutor;
  $$('[data-bot]').forEach((el) => {
    el.onclick = () => openBot(el.dataset.bot);
    el.oncontextmenu = (e) => { e.preventDefault(); botMenu(el.dataset.bot, { x: e.clientX, y: e.clientY }); };
  });
}

function botMenu(id, at) {
  const b = bot(id);
  showPop(at, `
    <button class="p-item" data-a="edit">${ic('edit', 17)} Настроить бота</button>
    <button class="p-item" data-a="pin">${ic(b.pinned ? 'unpin' : 'pin', 17)} ${b.pinned ? 'Открепить' : 'Закрепить наверху'}</button>
    <button class="p-item" data-a="clear">${ic('regen', 17)} Очистить переписку</button>
    <button class="p-item danger" data-a="del">${ic('trash', 17)} Удалить бота</button>`, async (a) => {
    if (a === 'edit') botEditor(b);
    if (a === 'pin') await call('bot:update', id, { pinned: !b.pinned });
    if (a === 'clear' && (await confirmBox('Очистить переписку?', `Сообщения с ${b.name} будут удалены. Память и навыки бота останутся.`, 'Очистить'))) {
      const c = dmOf(id); await call('messages:clear', c.id); S.msgs[c.id] = []; if (id === S.botId) renderMain(); renderSidebar();
    }
    if (a === 'del' && (await confirmBox(`Удалить ${b.name}?`, 'Переписка, память, навыки и сессии компьютера бота будут удалены.', 'Удалить'))) {
      if (S.panel && id === S.botId) closePanel();
      await call('bot:delete', id);
      S.state = await api.call('state:get');
      S.botId = S.state.bots[0]?.id || null;
      renderSidebar(); renderMain();
    }
  });
}

function openBot(id) {
  if (S.botId === id && S.view !== 'tutor') return;
  S.view = null;
  S.botId = id;
  S.attachments = [];
  const c = dmOf(id);
  if (c) c.unread = false;
  renderSidebar();
  renderMain();
  if (S.panel) openPanel();
}

// ---------- main ----------
function renderMain() {
  if (S.view === 'tutor') return renderTutor();
  const b = bot(S.botId);
  if (!b) {
    $('#main').innerHTML = `<div class="topbar"></div><div class="hello">${blob({ id: 'x', blob: { shape: 0, color: '#c6c6c6' } }, 96, true)}<h2>Нет чатов</h2><p>Начните новый чат — настроить его можно потом, правым кликом.</p><button class="btn primary" id="mk">Новый чат</button></div>`;
    $('#mk').onclick = newChat;
    return;
  }
  $('#main').innerHTML = `<div class="topbar" id="top"></div>
    <div class="conv" id="conv"><div class="col" id="col"></div></div>
    <div class="bottom"><div class="wrap" id="cw"></div></div>`;
  renderTop();
  renderComposer();
  renderMessages();
}

function renderTop() {
  const top = $('#top');
  const b = bot(S.botId);
  if (!top || !b) return;
  top.innerHTML = `<div class="left"></div>
    <button class="bot-pill" id="t-bot">${blob(b, 28, isRunning(chId()))}<span>${esc(b.name)}</span></button>
    <div class="right"><button class="rb ${S.panel ? 'on' : ''}" id="t-comp" title="Компьютер бота">${ic('monitor', 18)}</button><button class="pillbtn" id="t-share">Поделиться</button></div>`;
  $('#t-bot').onclick = (e) => botMenu(b.id, e.currentTarget);
  $('#t-comp').onclick = () => (S.panel ? closePanel() : openPanel());
  $('#t-share').onclick = share;
}

async function share() {
  const b = bot(S.botId);
  const list = (S.msgs[chId()] || []).filter((m) => m.kind === 'text' && m.text);
  const text = `# ${b.name}\n\n` + list.map((m) => `**${m.author === 'user' ? S.state.settings.userName : b.name}:** ${m.text}`).join('\n\n');
  await navigator.clipboard.writeText(text);
  toast('Переписка скопирована в буфер обмена');
}

// ---------- composer ----------
function renderComposer() {
  const b = bot(S.botId);
  $('#cw').innerHTML = `<div class="taskbar" id="taskbar" hidden></div><form class="composer" id="composer">
      <div class="attach-row" id="atts" hidden></div>
      <button type="button" class="c-plus" id="c-att" title="Прикрепить файл">${ic('plus', 20)}</button>
      <textarea id="input" rows="1" placeholder="${b.autoName || b.mode === 'tutor' ? 'Сообщение' : `Сообщение для ${esc(b.name)}`}"></textarea>
      <span id="go-slot"></span>
      <input type="file" id="c-file" multiple hidden />
    </form>`;
  const ta = $('#input');
  const form = $('#composer');
  ta.addEventListener('input', () => { ta.style.height = '26px'; ta.style.height = Math.min(240, ta.scrollHeight - 18) + 'px'; renderGo(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  form.onsubmit = (e) => { e.preventDefault(); send(); };
  $('#c-att').onclick = () => $('#c-file').click();
  $('#c-file').onchange = (e) => addFiles(e.target.files);
  form.addEventListener('dragover', (e) => { e.preventDefault(); form.classList.add('drag'); });
  form.addEventListener('dragleave', () => form.classList.remove('drag'));
  form.addEventListener('drop', (e) => { e.preventDefault(); form.classList.remove('drag'); addFiles(e.dataTransfer.files); });
  ta.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } });
  renderAttachments();
  renderTaskbar();
  renderGo();
  ta.focus();
}

// The white circle: mic when empty, send when there is text, stop while the bot works.
function renderGo() {
  const slot = $('#go-slot');
  if (!slot) return;
  const has = ($('#input')?.value.trim() || '') !== '' || S.attachments.length > 0;
  if (isRunning(chId()) && !has) slot.innerHTML = `<button type="button" class="c-go" id="go" title="Остановить">${ic('stop', 18)}</button>`;
  else if (has) slot.innerHTML = `<button type="submit" class="c-go" id="go" title="Отправить">${ic('send', 20, 2.2)}</button>`;
  else slot.innerHTML = `<button type="button" class="c-go" id="go" title="Голосовой режим">${ic('waveform', 21, 2)}</button>`;
  const go = $('#go');
  if (go.type === 'button') go.onclick = isRunning(chId()) && !has ? () => call('run:stop', chId()) : openVoice;
}

// ---------- tutor demo: form -> POST {tutorUrl}/tutor (main: tutor:ask), no agent ----------
const TUTOR_EXAMPLES = [ // data/check.csv ids 2, 93, 56
  { label: 'Производная · ru', subject: 'math', language: 'ru', task: 'Найдите f′(2), если f(x) = (5x − 1)^2.', correct_answer: '90', student_answer: '18' },
  { label: 'Серіппе · kk', subject: 'physics', language: 'kk', task: 'Массасы 0,5 кг жүк қатаңдығы 400 Н/м серіппеге ілінген. Тербеліс периодын табыңыз. Жауабын секундпен, жүздікке дейін дөңгелектеңіз.', correct_answer: '0,22', student_answer: '177,72' },
  { label: 'Fe₂O₃ · ru', subject: 'chemistry', language: 'ru', task: 'Вычислите массовую долю элемента Fe в соединении Fe₂O₃ (M = 160 г/моль). Ответ в %, округлите до десятых.', correct_answer: '70', student_answer: '35' },
];
const SUBJECTS = [['math', 'Математика'], ['physics', 'Физика'], ['chemistry', 'Химия'], ['informatics', 'Информатика']];

function openTutor() {
  if (S.panel) closePanel();
  S.view = 'tutor';
  renderSidebar();
  renderMain();
}

const TUTOR_BLOB = { id: 'tutor', blob: { shape: 2, color: '#f2c94c' } };
const TUTOR_TXT = {
  ru: { sub: 'Покажите задачу и ответ ученика — найду ошибку и подведу к решению подсказками. Сам ответ не скажу.', task: 'Условие задачи', right: 'Верный ответ', student: 'Ответ ученика', ex: 'Пример', wait: 'Ищу, где ошибка…', next: 'Следующая подсказка', all: 'Показать все', check: 'Проверь себя', empty: 'Не получилось разобрать — попробуйте переформулировать условие.', hint: 'Подсказка',
    tsub: 'Выбери предмет — я дам задачу. Напиши свой ответ, а я подскажу, где ошибка. Сам ответ не скажу.', mine: 'Твой ответ', other: 'Другая задача', ok: 'Верно! Молодец.', nextTask: 'Следующая задача', again: 'Попробуй ещё раз — впиши новый ответ.', modeT: 'Тренажёр', modeF: 'Свой пример', fsub: 'Покажите задачу и ответ ученика — найду ошибку и подведу к решению подсказками. Сам ответ не скажу.' },
  kk: { sub: 'Есепті және оқушының жауабын көрсетіңіз — қатені тауып, кеңестермен шешімге жетелеймін. Жауапты өзім айтпаймын.', task: 'Есептің шарты', right: 'Дұрыс жауап', student: 'Оқушының жауабы', ex: 'Мысал', wait: 'Қатені іздеп жатырмын…', next: 'Келесі кеңес', all: 'Барлығын көрсету', check: 'Өзіңді тексер', empty: 'Талдау шықпады — шартты басқаша жазып көріңіз.', hint: 'Кеңес',
    tsub: 'Пәнді таңда — мен есеп беремін. Жауабыңды жаз, ал мен қатені көрсетемін. Жауапты өзім айтпаймын.', mine: 'Сенің жауабың', other: 'Басқа есеп', ok: 'Дұрыс! Жарайсың.', nextTask: 'Келесі есеп', again: 'Тағы байқап көр — жаңа жауап жаз.', modeT: 'Жаттықтырғыш', modeF: 'Өз мысалың', fsub: 'Есепті және оқушының жауабын көрсетіңіз — қатені тауып, кеңестермен шешімге жетелеймін. Жауапты өзім айтпаймын.' },
};
const T = (k) => TUTOR_TXT[S.tutor?.language || 'ru'][k];

const modeBar = (st) => `<div class="t-mode">${[['trainer', T('modeT')], ['form', T('modeF')]].map(([k, l]) => `<button type="button" class="t-link${st.mode === k ? ' on' : ''}" data-mode="${k}">${l}</button>`).join('<span>·</span>')}</div>`;
const bindMode = () => $$('[data-mode]').forEach((b) => (b.onclick = () => { S.tutor.mode = b.dataset.mode; renderTutor(); }));

function renderTutor() {
  S.tutor ||= { subject: 'math', language: 'ru', mode: 'trainer' };
  const st = S.tutor;
  if (st.mode === 'trainer') return renderTrainer();
  const seg = (name, list, v) => `<div class="t-seg" role="radiogroup">${list.map(([k, l]) => `<button type="button" role="radio" aria-checked="${k === v}" class="${k === v ? 'on' : ''}" data-${name}="${k}">${l}</button>`).join('')}</div>`;
  $('#main').innerHTML = `<div class="topbar"></div>
    <div class="conv" id="t-conv"><div class="col t-col">
      <div class="t-hero">${blob(TUTOR_BLOB, 64, true)}<div><h2>Репетитор</h2><p>${T('fsub')}</p></div></div>
      ${modeBar(st)}
      <form class="t-sheet" id="tf" autocomplete="off">
        <div class="t-bar">${seg('subj', SUBJECTS, st.subject)}${seg('lang', [['ru', 'RU'], ['kk', 'KZ']], st.language)}</div>
        <textarea name="task" rows="3" required placeholder="${T('task')}" aria-label="${T('task')}"></textarea>
        <div class="t-foot">
          <label class="t-ans ok"><span>${T('right')}</span><input name="correct_answer" required /></label>
          <label class="t-ans bad"><span>${T('student')}</span><input name="student_answer" required /></label>
          <button type="submit" class="c-go" id="t-go" title="Разобрать" aria-label="Разобрать">${ic('send', 20, 2.2)}</button>
        </div>
      </form>
      <div class="t-ex">${T('ex')}: ${TUTOR_EXAMPLES.map((e, i) => `<button type="button" data-ex="${i}">${esc(e.label.split(' · ')[0])}</button>`).join('<span>·</span>')}</div>
      <div class="t-down" id="t-down" hidden></div>
      <div id="t-out" aria-live="polite"></div>
    </div></div>`;
  const f = $('#tf');
  const fill = (e) => { for (const k of ['task', 'correct_answer', 'student_answer']) f.elements[k].value = e[k] || ''; };
  const keep = () => ({ task: f.elements.task.value, correct_answer: f.elements.correct_answer.value, student_answer: f.elements.student_answer.value });
  if (st.draft) fill(st.draft);
  $$('[data-subj]', f).forEach((b) => (b.onclick = () => { st.subject = b.dataset.subj; st.draft = keep(); renderTutor(); }));
  $$('[data-lang]', f).forEach((b) => (b.onclick = () => { st.language = b.dataset.lang; st.draft = keep(); renderTutor(); }));
  $$('[data-ex]').forEach((b) => (b.onclick = () => { const e = TUTOR_EXAMPLES[b.dataset.ex]; Object.assign(st, { subject: e.subject, language: e.language, draft: e }); renderTutor(); }));
  bindMode();
  f.elements.task.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) f.requestSubmit(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    st.draft = keep();
    const row = { subject: st.subject, language: st.language, ...st.draft };
    const out = $('#t-out');
    $('#t-go').disabled = true;
    out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36, true)}<div class="t-msg"><span class="shimmer">${T('wait')}</span></div></div>`;
    try {
      const r = await api.call('tutor:ask', row);
      showTutorReply(r);
    } catch (err) {
      out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36)}<div class="t-msg err-b"><div class="eb-t">${esc(cleanErr(err))}</div></div></div>`;
    }
    if ($('#t-go')) $('#t-go').disabled = false;
  };
  checkTutor();
}

// ---------- тренажёр: задача из банка, ученик пишет только свой ответ ----------
async function renderTrainer() {
  const st = S.tutor;
  const seg = (name, list, v) => `<div class="t-seg" role="radiogroup">${list.map(([k, l]) => `<button type="button" role="radio" aria-checked="${k === v}" class="${k === v ? 'on' : ''}" data-${name}="${k}">${l}</button>`).join('')}</div>`;
  if (!st.item || st.item.subject !== st.subject || st.item.language !== st.language) {
    st.item = await api.call('trainer:next', st.subject, st.language);
  }
  const it = st.item || { task: '—' };
  $('#main').innerHTML = `<div class="topbar"></div>
    <div class="conv" id="t-conv"><div class="col t-col">
      <div class="t-hero">${blob(TUTOR_BLOB, 64, true)}<div><h2>Репетитор</h2><p>${T('tsub')}</p></div></div>
      ${modeBar(st)}
      <form class="t-sheet" id="tf" autocomplete="off">
        <div class="t-bar">${seg('subj', SUBJECTS, st.subject)}${seg('lang', [['ru', 'RU'], ['kk', 'KZ']], st.language)}</div>
        <div class="t-task"><div class="t-topic">${esc(it.topic || '')}</div><p>${esc(it.task)}</p></div>
        <div class="t-foot">
          <label class="t-ans bad"><span>${T('mine')}</span><input name="student_answer" required autofocus /></label>
          <button type="button" class="btn sm" id="t-other">${T('other')}</button>
          <button type="submit" class="c-go" id="t-go" title="Проверить" aria-label="Проверить">${ic('send', 20, 2.2)}</button>
        </div>
      </form>
      <div class="t-down" id="t-down" hidden></div>
      <div id="t-out" aria-live="polite"></div>
    </div></div>`;
  const f = $('#tf');
  const next = () => { st.item = null; renderTrainer(); };
  $$('[data-subj]', f).forEach((b) => (b.onclick = () => { st.subject = b.dataset.subj; renderTrainer(); }));
  $$('[data-lang]', f).forEach((b) => (b.onclick = () => { st.language = b.dataset.lang; renderTrainer(); }));
  $('#t-other').onclick = next;
  bindMode();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const ans = f.elements.student_answer.value.trim();
    if (!ans || !st.item) return;
    const out = $('#t-out');
    $('#t-go').disabled = true;
    out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36, true)}<div class="t-msg"><span class="shimmer">${T('wait')}</span></div></div>`;
    try {
      const t0 = Date.now();
      const r = await api.call('trainer:answer', st.item.id, ans);
      if (r.correct) {
        out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36)}<div class="t-msg"><p class="t-diag">✓ ${T('ok')}</p>
          ${r.diagnosis ? `<p>${esc(tex(r.diagnosis))}</p>` : ''}
          <div class="t-more"><button class="btn sm" id="t-nexttask">${T('nextTask')}</button></div>
          <div class="t-ms"><span></span><span>${((Date.now() - t0) / 1000).toFixed(1)} с · Qwen3.5-0.8B</span></div></div></div>`;
        $('#t-nexttask').onclick = next;
      } else {
        showTutorReply(r, true);
        out.insertAdjacentHTML('beforeend', `<p class="t-again">${T('again')}</p>`);
        f.elements.student_answer.select();
      }
    } catch (err) {
      out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36)}<div class="t-msg err-b"><div class="eb-t">${esc(cleanErr(err))}</div></div></div>`;
    }
    if ($('#t-go')) $('#t-go').disabled = false;
  };
  checkTutor();
}

function showTutorReply(r, trainer = false) {
  const out = $('#t-out');
  if (!r.diagnosis.trim() || !r.hint_steps.length) {
    out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36)}<div class="t-msg"><p>${T('empty')}</p></div></div>`;
    return;
  }
  let shown = 1;
  const draw = () => {
    const done = shown >= r.hint_steps.length;
    out.innerHTML = `<div class="t-reply">${blob(TUTOR_BLOB, 36)}<div class="t-msg">
      <p class="t-diag">${esc(tex(r.diagnosis))}</p>
      <ol class="t-steps">${r.hint_steps.slice(0, shown).map((s, i) => `<li><span class="n">${i + 1}</span><span>${esc(tex(s))}</span></li>`).join('')}</ol>
      ${done ? (r.check_question ? `<div class="t-check"><span>${T('check')}</span>${esc(tex(r.check_question))}</div>` : '')
        : `<div class="t-more"><button class="btn sm" id="t-next">${T('next')} · ${shown + 1}/${r.hint_steps.length}</button><button class="t-link" id="t-all">${T('all')}</button></div>`}
      <div class="t-ms">${trainer ? '<span></span>' : '<button class="t-link" id="t-chat">Обсудить в чате</button>'}<span>${(r.ms / 1000).toFixed(1)} с · Qwen3.5-0.8B</span></div></div></div>`;
    if (!trainer) $('#t-chat').onclick = () => discussInChat(r);
    if (!done) { $('#t-next').onclick = () => { shown++; draw(); }; $('#t-all').onclick = () => { shown = r.hint_steps.length; draw(); }; }
    const c = $('#t-conv'); c.scrollTop = c.scrollHeight;
  };
  draw();
}

// Open a plain chat with this task attached and the tutor's analysis as its first message.
async function discussInChat(r) {
  const st = S.tutor;
  const task = { subject: st.subject, language: st.language, ...st.draft };
  const text = [r.diagnosis, ...r.hint_steps.map((h, i) => `${i + 1}. ${h}`), r.check_question].filter(Boolean).join('\n\n');
  S.view = null;
  const c = await newChat({ name: task.task.replace(/\s+/g, ' ').slice(0, 40), task });
  await call('chat:seed', c.channelId, c.botId, text);
}

async function checkTutor() {
  let ok = false;
  try { ok = await api.call('tutor:health'); } catch {}
  const d = $('#t-down');
  if (!d) return;
  d.hidden = ok;
  if (!ok) {
    d.innerHTML = `${ic('alert', 16)} Сервис репетитора не отвечает на ${esc(S.state.settings.tutorUrl || 'http://localhost:8000')} <button class="t-link" id="t-set">Изменить адрес</button>`;
    $('#t-set').onclick = () => openSettings('model');
  }
}

// ---------- voice mode (ChatGPT-style: big blob + 4 dots, hands-free loop) ----------
const VM = { on: false };

async function openVoice() {
  const b = bot(S.botId);
  const cid = chId();
  if (!b || !cid) return;
  if (!S.state.settings.elevenApiKey) { toast('Добавьте ключ ElevenLabs: Настройки → Голос'); return openSettings('voice'); }
  if (VM.on) return;
  Object.assign(VM, { on: true, state: 'starting', muted: false, level: 0, smooth: 0, floor: 0.01, speechMs: 0, silenceMs: 0, heard: false, recStart: 0, rec: null, audio: null, cid, botId: b.id, last: performance.now() });
  S.modal = true;
  api.call('computer:hide');
  const el = document.createElement('div');
  el.className = 'voice';
  el.id = 'voice';
  el.innerHTML = `<div class="v-top"><span class="v-name">${esc(b.name)}</span></div>
    <div class="v-stage"><button class="v-blob" id="v-blob" title="Нажмите, чтобы перебить">${blob(b, 230)}</button>
      <div class="v-dots" id="v-dots"><i></i><i></i><i></i><i></i></div></div>
    <div class="v-cap" id="v-cap"></div>
    <div class="v-status" id="v-status">Подключаю микрофон…</div>
    <div class="v-bar"><button class="v-btn" id="v-mute" title="Выключить микрофон">${ic('mic', 24)}</button><button class="v-btn x" id="v-x" title="Завершить">${ic('x', 24, 2)}</button></div>`;
  document.body.appendChild(el);
  $('#v-x').onclick = closeVoice;
  $('#v-mute').onclick = () => { VM.muted = !VM.muted; $('#v-mute').innerHTML = ic(VM.muted ? 'micOff' : 'mic', 24); $('#v-mute').classList.toggle('off', VM.muted); setStatus(); };
  $('#v-blob').onclick = () => { if (VM.state === 'speaking') { stopAudio(); listen(); } };
  try {
    VM.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) { toast('Нет доступа к микрофону: ' + e.message, true); return closeVoice(); }
  VM.ctx = new AudioContext();
  VM.micAn = VM.ctx.createAnalyser(); VM.micAn.fftSize = 1024;
  VM.ctx.createMediaStreamSource(VM.stream).connect(VM.micAn);
  VM.outAn = VM.ctx.createAnalyser(); VM.outAn.fftSize = 1024;
  VM.outAn.connect(VM.ctx.destination);
  VM.buf = new Float32Array(1024);
  listen();
  requestAnimationFrame(voiceLoop);
}

function closeVoice() {
  if (!VM.on) return;
  VM.on = false;
  stopAudio();
  try { if (VM.rec && VM.rec.state !== 'inactive') { VM.rec.onstop = null; VM.rec.stop(); } } catch {}
  VM.stream?.getTracks().forEach((t) => t.stop());
  VM.ctx?.close();
  $('#voice')?.remove();
  S.modal = false;
  if (S.panel) requestAnimationFrame(() => api.call('computer:show', S.botId, hostRect()));
  $('#input')?.focus();
}

function setStatus(text) {
  const st = $('#v-status');
  if (!st) return;
  const map = { listening: VM.muted ? 'Микрофон выключен' : 'Слушаю…', transcribing: 'Распознаю…', thinking: 'Думаю…', speaking: 'Говорю — нажмите на кляксу, чтобы перебить' };
  st.textContent = text || map[VM.state] || '';
  $('#voice')?.setAttribute('data-state', VM.state);
}
function setCaption(who, text) { const c = $('#v-cap'); if (c) c.innerHTML = text ? `<span class="who">${esc(who)}</span> ${esc(text.length > 220 ? text.slice(0, 220) + '…' : text)}` : ''; }

function rms(an) { an.getFloatTimeDomainData(VM.buf); let s = 0; for (const v of VM.buf) s += v * v; return Math.sqrt(s / VM.buf.length); }

function listen() {
  if (!VM.on) return;
  VM.state = 'listening';
  VM.heard = false; VM.speechMs = 0; VM.silenceMs = 0;
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(VM.stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => { if (VM.on && rec._use) onUtterance(new Blob(chunks, { type: rec.mimeType }), rec.mimeType); };
  rec.start(250);
  VM.rec = rec;
  VM.recStart = performance.now();
  setStatus();
}

async function onUtterance(audioBlob, mime) {
  VM.state = 'transcribing'; setStatus();
  let text = '';
  try { text = await api.call('voice:stt', await audioBlob.arrayBuffer(), mime); } catch (e) { toast(cleanErr(e), true); }
  if (!VM.on) return;
  if (!text || text.replace(/[\s.,!?…-]/g, '').length < 2) return listen();
  setCaption('Вы:', text);
  VM.state = 'thinking'; setStatus();
  let reply = '';
  try { reply = await api.call('voice:ask', VM.cid, text); } catch (e) { toast(cleanErr(e), true); }
  if (!VM.on) return;
  if (!reply) { setCaption('', ''); return listen(); }
  setCaption(bot(VM.botId)?.name + ':', reply);
  try {
    const data = await api.call('voice:tts', reply);
    if (!VM.on) return;
    await playAudio(new Blob([data], { type: 'audio/mpeg' }));
  } catch (e) { if (VM.on) toast(cleanErr(e), true); }
  if (VM.on && VM.state !== 'listening') listen();
}

function playAudio(b) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(b);
    const a = new Audio(url);
    VM.audio = a;
    VM.ctx.createMediaElementSource(a).connect(VM.outAn);
    VM.state = 'speaking'; setStatus();
    const done = () => { URL.revokeObjectURL(url); if (VM.audio === a) VM.audio = null; resolve(); };
    a.onended = done; a.onerror = done; a._done = done;
    a.play().catch(done);
  });
}
function stopAudio() { const a = VM.audio; if (a) { a.pause(); a._done?.(); } }

function voiceLoop(now) {
  if (!VM.on) return;
  const dt = now - VM.last; VM.last = now;
  let level = 0;
  if (VM.state === 'listening' && !VM.muted && VM.micAn) {
    const r = rms(VM.micAn);
    const thr = Math.max(0.018, VM.floor * 2.6);
    if (r > thr) { VM.speechMs += dt; VM.silenceMs = 0; if (VM.speechMs > 140) VM.heard = true; }
    else { VM.floor = VM.floor * 0.98 + r * 0.02; if (VM.heard) VM.silenceMs += dt; else VM.speechMs = Math.max(0, VM.speechMs - dt / 2); }
    level = Math.min(1, r * 9);
    const rec = VM.rec;
    if (VM.heard && VM.silenceMs > 1100 && rec?.state === 'recording') { rec._use = true; rec.stop(); }
    else if (!VM.heard && now - VM.recStart > 15000 && rec?.state === 'recording') { rec.stop(); listen(); }
  } else if (VM.state === 'speaking' && VM.outAn) level = Math.min(1, rms(VM.outAn) * 5);
  VM.smooth += (level - VM.smooth) * (level > VM.smooth ? 0.45 : 0.12);
  const L = VM.smooth;
  const bl = $('#v-blob');
  if (bl) bl.style.transform = `scale(${1 + L * 0.28}) rotate(${(L * 6).toFixed(2)}deg)`;
  bl?.querySelector('.blob')?.classList.toggle('alive', VM.state === 'thinking' || VM.state === 'transcribing');
  const dots = $$('#v-dots i');
  const active = VM.state === 'listening' || VM.state === 'speaking';
  const W = [0.6, 1, 0.85, 0.5];
  dots.forEach((d, i) => { d.style.height = active ? `${16 + L * 46 * W[(i + Math.floor(now / 140)) % 4]}px` : ''; });
  requestAnimationFrame(voiceLoop);
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|zsh|sql|toml|ini|log)$/i;
async function addFiles(files) {
  for (const f of files) {
    if (f.size > 512 * 1024) { toast(`${f.name}: больше 512 КБ`, true); continue; }
    if (!TEXT_EXT.test(f.name) && !(f.type || '').startsWith('text/')) { toast(`${f.name}: пока поддерживаются текстовые файлы`, true); continue; }
    S.attachments.push({ name: f.name, text: await f.text() });
  }
  renderAttachments();
  renderGo();
}
function renderAttachments() {
  const row = $('#atts');
  if (!row) return;
  row.hidden = !S.attachments.length;
  row.innerHTML = S.attachments.map((a, i) => `<div class="att">${ic('file', 15)}<span class="n">${esc(a.name)}</span><button type="button" data-rm="${i}">${ic('x', 14)}</button></div>`).join('');
  $$('[data-rm]', row).forEach((b) => (b.onclick = () => { S.attachments.splice(+b.dataset.rm, 1); renderAttachments(); renderGo(); }));
}

async function send(textOverride) {
  const ta = $('#input');
  let text = (textOverride ?? ta.value).trim();
  const cid = chId();
  if ((!text && !S.attachments.length) || !cid || isRunning(cid)) return;
  if (S.attachments.length) text = (text || 'Посмотри прикреплённые файлы.') + S.attachments.map((a) => `\n\n<file name="${a.name}">\n${a.text}\n</file>`).join('');
  S.attachments = [];
  ta.value = '';
  ta.dispatchEvent(new Event('input'));
  renderAttachments();
  const b = bot(S.botId);
  if (b?.autoName) { // first message names the chat
    const name = text.replace(/<file[\s\S]*$/, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Чат';
    S.state = await call('bot:update', b.id, { name, autoName: false });
    renderTop(); renderSidebar();
  }
  await call('messages:send', cid, text);
}

// "+" / ⌘N: a plain new chat right away, no bot form. Plain chats (mode 'tutor') talk to the tutor service POST /chat.
async function newChat(opts = {}) {
  const blob = { shape: Math.floor(Math.random() * BLOB_SHAPES), color: BLOB_COLORS[Math.floor(Math.random() * 8)] };
  const tools = { browser: false, files: false, http: false, schedule: false, handoff: false };
  const named = opts.name ? { name: opts.name } : { name: 'Новый чат', autoName: true };
  const r = await call('bot:create', { ...named, mode: 'tutor', task: opts.task || null, blob, color: blob.color, tools, pinned: false });
  S.state = await api.call('state:get');
  S.msgs[r.channelId] = [];
  openBot(r.botId);
  setTimeout(() => $('#input')?.focus(), 30);
  return r;
}

// Task strip above the composer of a plain chat: the context POST /chat needs.
function renderTaskbar() {
  const b = bot(S.botId);
  const el = $('#taskbar');
  if (!el) return;
  if (b?.mode !== 'tutor') { el.hidden = true; return; }
  el.hidden = false;
  const t = b.task;
  el.innerHTML = t?.task
    ? `<button type="button" class="tb-card" id="tb-edit" title="Изменить задачу">${ic('file', 16)}<span class="tb-task">${esc(t.task)}</span><span class="tb-ans"><i class="ok"></i>${esc(t.correct_answer)}<i class="bad"></i>${esc(t.student_answer)}</span></button>`
    : `<button type="button" class="tb-add" id="tb-edit">${ic('plus', 15)} Прикрепить задачу — репетитор разберёт её с вами</button>`;
  $('#tb-edit').onclick = () => taskEditor(b);
}

function taskEditor(b) {
  const t = b.task || { subject: 'math', language: 'ru' };
  const opt = (list, v) => list.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('');
  const m = modal(`<button class="ib m-close" data-x>${ic('x', 18)}</button><h3>Задача для чата</h3>
    <form class="form" id="tkf">
      <div class="row"><div class="field"><label>Предмет</label><select name="subject">${opt(SUBJECTS, t.subject)}</select></div>
        <div class="field"><label>Язык</label><select name="language">${opt([['ru', 'Русский'], ['kk', 'Қазақша']], t.language)}</select></div></div>
      <div class="field"><label>Условие</label><textarea name="task" required style="min-height:90px">${esc(t.task || '')}</textarea></div>
      <div class="row"><div class="field"><label>Верный ответ</label><input type="text" name="correct_answer" required value="${esc(t.correct_answer || '')}" /></div>
        <div class="field"><label>Ответ ученика</label><input type="text" name="student_answer" required value="${esc(t.student_answer || '')}" /></div></div>
      <div class="help" style="color:var(--fg-3);font-size:13px">Верный ответ видит только репетитор — в чате он его не назовёт.</div>
      <div class="foot-btns"><button type="button" class="btn" data-x2>Отмена</button><button type="submit" class="btn primary">Сохранить</button></div>
    </form>`);
  $$('[data-x],[data-x2]', m).forEach((x) => (x.onclick = closeModal));
  $('#tkf').onsubmit = async (e) => {
    e.preventDefault();
    const task = Object.fromEntries(new FormData(e.target).entries());
    S.state = await call('bot:update', b.id, { task });
    closeModal();
    renderTaskbar();
  };
}

// ---------- messages ----------
const SUGG = ['Что ты умеешь?', 'Найди в интернете последние новости по моей теме', 'Составь план на неделю', 'Запомни: я предпочитаю короткие ответы'];

function renderMessages() {
  const b = bot(S.botId);
  const list = S.msgs[chId()] || [];
  $('#conv').innerHTML = '<div class="col" id="col"></div>';
  if (!list.length) {
    $('#conv').innerHTML = `<div class="hello">${blob(b, 110, true)}<h2>${esc(b.name)}</h2><p>${esc(b.description || 'Дайте задачу — бот поработает в своём браузере, запомнит важное и спросит перед тем, как что-то отправить.')}</p>
      <div class="sugg">${SUGG.map((s) => `<button>${esc(s)}</button>`).join('')}</div></div><div class="col" id="col"></div>`;
    $$('.sugg button').forEach((x) => (x.onclick = () => send(x.textContent)));
    renderTyping();
    return;
  }
  list.forEach((m, i) => { const el = msgEl(m, list[i - 1]); if (el) $('#col').appendChild(el); });
  renderTyping();
  refreshActions();
  const conv = $('#conv');
  conv.scrollTop = conv.scrollHeight;
  conv.onscroll = updateScrollBtn;
}

function nearBottom() { const c = $('#conv'); return !c || c.scrollHeight - c.scrollTop - c.clientHeight < 140; }
function stick(fn) { const b = nearBottom(); fn(); const c = $('#conv'); if (b && c) c.scrollTop = c.scrollHeight; updateScrollBtn(); }
function updateScrollBtn() {
  const bottom = $('.bottom');
  if (!bottom) return;
  let btn = $('.scroll-down', bottom);
  if (nearBottom()) { btn?.remove(); return; }
  if (!btn) {
    btn = document.createElement('button');
    btn.className = 'scroll-down';
    btn.innerHTML = ic('down', 17);
    btn.onclick = () => { const c = $('#conv'); c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' }); };
    bottom.appendChild(btn);
  }
}

function appendMsg(m) {
  if ($('.hello')) return renderMessages();
  const col = $('#col');
  if (!col) return;
  const list = S.msgs[m.channelId];
  const el = msgEl(m, list[list.length - 2]);
  if (!el) return;
  const typing = $('#typing');
  if (m.author === 'user') { col.insertBefore(el, typing); const c = $('#conv'); c.scrollTop = c.scrollHeight; }
  else stick(() => col.insertBefore(el, typing));
  renderTyping();
  refreshActions();
}

function updateMsg(m) {
  const el = $(`[data-mid="${m.id}"]`);
  if (!el) return appendMsg(m);
  stick(() => {
    const list = S.msgs[m.channelId];
    const prev = list[list.findIndex((x) => x.id === m.id) - 1];
    const mdEl = $('.b.bot .md', el);
    if (m.kind === 'text' && mdEl && !!$('.think', el) === !!m.think) {
      mdEl.innerHTML = md(m.text);
      $('.b.bot', el).hidden = !m.text;
      decorateCode(mdEl);
      if (m.think) { $('.think-b', el).textContent = m.think; $('.think-h .tl', el).outerHTML = thinkLabel(m); }
    } else {
      const n = msgEl(m, prev);
      if (n) el.replaceWith(n);
    }
  });
  renderTyping();
  refreshActions();
}

const DAYS = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
function stampText(ts) {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Сегодня ${time}`;
  if (now - d < 6 * 86400000) return `${DAYS[d.getDay()]} ${time}`;
  return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} ${time}`;
}

function thinkLabel(m) {
  if (!(m.thinkEnd || !m.streaming)) return '<span class="tl shimmer">Думает…</span>';
  const s = Math.max(1, Math.round(((m.thinkEnd || m.ts) - (m.thinkStart || m.ts)) / 1000));
  return `<span class="tl">Думал ${s} с</span>`;
}

// Raw transport errors ("fetch failed", "Model API error 502: …") -> a human line; the raw text stays in the tooltip.
function friendlyErr(text) {
  const t = String(text || '');
  const code = +(t.match(/\b(?:error|HTTP)\s+(\d{3})/i)?.[1] || 0);
  if (/not set/i.test(t)) return { t: 'Модель ещё не подключена', s: 'Укажите адрес модели в настройках — и можно болтать.' };
  if (/недоступен|fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|network|socket/i.test(t)) return { t: 'Не достучался до модели', s: 'Сервер молчит: похоже, он выключен или адрес изменился. Запустите его и нажмите «Повторить».' };
  if (/думал дольше|timeout|timed out|aborted/i.test(t)) return { t: 'Модель задумалась слишком надолго', s: 'Ответ не пришёл вовремя. Попробуйте ещё раз.' };
  if (code === 401 || code === 403) return { t: 'Модель не пустила', s: 'Проверьте API ключ в настройках модели.' };
  if (code === 404) return { t: 'Модель не нашлась по этому адресу', s: 'Проверьте адрес и название модели в настройках.' };
  if (code === 429) return { t: 'Модель просит передышку', s: 'Слишком много запросов. Подождите немного и повторите.' };
  if (code >= 500) return { t: 'Модель споткнулась', s: 'На стороне сервера что-то пошло не так. Попробуйте ещё раз.' };
  return { t: 'Что-то пошло не так', s: t.length > 160 ? t.slice(0, 160) + '…' : t };
}

function msgEl(m, prev) {
  const wrap = document.createElement('div');
  wrap.dataset.mid = m.id;
  const stamp = !prev || m.ts - prev.ts > 30 * 60000 ? `<div class="stamp">${stampText(m.ts)}</div>` : '';
  const firstOfTurn = !prev || prev.author === 'user' || !!stamp;
  const meta = m.meta || {};
  if (m.author === 'user') {
    const files = [];
    const text = m.text.replace(/\n*<file name="([^"]*)">[\s\S]*?<\/file>/g, (_, n) => { files.push(n); return ''; }).trim();
    wrap.innerHTML = `${stamp}<div class="row-me"><div class="line"><div class="acts"><button class="ib" data-copy title="Копировать">${ic('copy', 16)}</button></div><div class="b me">${files.map((f) => `<span class="file-tag">${ic('file', 14)}${esc(f)}</span>`).join('')}${files.length && text ? '<br/>' : ''}${esc(text)}</div></div></div>`;
    $('[data-copy]', wrap).onclick = (e) => copy(m.text, e.currentTarget);
    return wrap;
  }
  const row = (inner, extra = '') => `${stamp}<div class="row-bot ${firstOfTurn ? 'first' : ''}" ${extra}>${inner}</div>`;
  switch (m.kind) {
    case 'text': {
      const open = S.openThink.has(m.id);
      wrap.innerHTML = row(`${m.think ? `<div class="think ${open ? 'open' : ''}"><button class="think-h">${thinkLabel(m)}<span class="chev">${ic('chev', 14)}</span></button><div class="think-b">${esc(m.think)}</div></div>` : ''}
        <div class="line"><div class="b bot" ${m.text ? '' : 'hidden'}><div class="md">${md(m.text)}</div></div><div class="acts" data-acts></div></div>`);
      const th = $('.think-h', wrap);
      if (th) th.onclick = () => { const t = $('.think', wrap); t.classList.toggle('open'); t.classList.contains('open') ? S.openThink.add(m.id) : S.openThink.delete(m.id); };
      decorateCode($('.md', wrap));
      break;
    }
    case 'tool': {
      const open = S.openSteps.has(m.id);
      const [icon, label] = stepInfo(meta.name);
      wrap.innerHTML = row(`<button class="step ${meta.status}">${meta.status === 'running' ? '<span class="spin"></span>' : ic(meta.status === 'error' ? 'alert' : icon, 15)}<span class="s-lbl">${label}</span><span class="s-arg">${esc(stepArg(meta.name, meta.args))}</span></button>
        ${open ? `<div class="step-detail">${esc(JSON.stringify(meta.args, null, 2))}${meta.result ? `\n\n→ ${esc(meta.result)}` : ''}</div>` : ''}`);
      $('.row-bot', wrap).classList.remove('first');
      $('.step', wrap).onclick = () => { open ? S.openSteps.delete(m.id) : S.openSteps.add(m.id); updateMsg(m); };
      break;
    }
    case 'approval': {
      const st = meta.status;
      wrap.innerHTML = row(`<div class="card"><div class="c-k">${ic('shield', 18)} ${esc(actionTitle(meta.category))}</div><div class="c-v">${esc(meta.summary)}</div>
        ${st === 'pending' ? `<div class="c-act"><button class="btn primary" data-ok>Подтвердить</button><button class="btn" data-no>Отклонить</button></div>` : `<div class="c-st ${st === 'approved' ? 'ok' : 'no'}">${st === 'approved' ? 'Подтверждено' : st === 'expired' ? 'Истекло' : 'Отклонено'}</div>`}</div>`);
      bind(wrap, m, 'approval:resolve');
      break;
    }
    case 'signin': {
      const st = meta.status;
      wrap.innerHTML = row(`<div class="card"><div class="c-k">${ic('key', 18)} Нужен вход</div><div class="c-v">${esc(meta.reason || 'Войдите на сайт в моём браузере — дальше я продолжу сам.')}</div><div class="c-sub">${esc(meta.url)}</div>
        ${st === 'pending' ? `<div class="c-act"><button class="btn primary" data-ok>Я вошёл</button><button class="btn" data-comp>Открыть браузер</button></div>` : `<div class="c-st ${st === 'approved' ? 'ok' : 'no'}">${st === 'approved' ? 'Вход выполнен' : st === 'expired' ? 'Истекло' : 'Отменено'}</div>`}</div>`);
      bind(wrap, m, 'approval:resolve');
      const c = $('[data-comp]', wrap);
      if (c) c.onclick = openPanel;
      break;
    }
    case 'suggestion': {
      const st = meta.status;
      wrap.innerHTML = row(`<div class="card"><div class="c-k">${ic('bulb', 18)} Могу работать лучше</div><div class="c-v">${esc(meta.suggestion)}</div>${meta.reason ? `<div class="c-sub">${esc(meta.reason)}</div>` : ''}
        ${st === 'pending' ? `<div class="c-act"><button class="btn primary" data-ok>Обновить</button><button class="btn" data-no>Не сейчас</button></div>` : `<div class="c-st ${st === 'accepted' ? 'ok' : ''}">${st === 'accepted' ? 'Добавлено в инструкции' : 'Пропущено'}</div>`}</div>`);
      bind(wrap, m, 'suggestion:resolve');
      break;
    }
    case 'memory':
      wrap.innerHTML = row(`<div class="chip">${ic('brain', 15)} Сохранено в память · ${esc(meta.text)}</div>`);
      $('.row-bot', wrap).classList.remove('first');
      break;
    case 'file':
      wrap.innerHTML = row(`<div class="card" style="display:flex;align-items:center;gap:14px;padding:14px 18px"><div style="width:42px;height:42px;border-radius:12px;background:#383838;display:grid;place-items:center">${ic('file', 20)}</div><div style="flex:1;min-width:0"><div style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(meta.path)}</div><div class="c-sub" style="margin:0;font-size:13px">${(meta.size / 1024).toFixed(1)} КБ</div></div><button class="btn sm primary" data-open>Открыть</button><button class="btn sm" data-reveal>${ic('folder', 16)}</button></div>`);
      $('[data-open]', wrap).onclick = () => call('file:open', meta.full);
      $('[data-reveal]', wrap).onclick = () => call('file:reveal', meta.full);
      break;
    case 'skill':
      wrap.innerHTML = row(`<div class="chip">${ic('bolt', 15)} Новый навык: ${esc(meta.name)} · ${meta.count} шагов</div>`);
      break;
    case 'job':
      wrap.innerHTML = row(`<div class="chip">${ic('clock', 15)} По расписанию · ${esc(meta.jobName || '')}</div>`);
      break;
    case 'error':
      { const fe = friendlyErr(m.text); wrap.innerHTML = row(`<div class="b bot err-b" title="${esc(m.text)}"><div class="eb-t">${esc(fe.t)}</div><div class="eb-s">${esc(fe.s)}</div></div><div class="c-act" style="display:flex;gap:8px;margin-top:8px"><button class="btn sm" data-retry>${ic('regen', 15)} Повторить</button><button class="btn sm" data-set>Настройки модели</button></div>`); }
      $('[data-retry]', wrap).onclick = () => call('chat:regenerate', chId());
      $('[data-set]', wrap).onclick = () => openSettings('model');
      break;
    case 'notice':
      wrap.innerHTML = row(`<div class="chip">${esc(m.text === 'Stopped.' ? 'Остановлено' : m.text)}</div>`);
      break;
    default:
      if (!m.text) return null;
      wrap.innerHTML = row(`<div class="b bot"><div class="md">${md(m.text)}</div></div>`);
  }
  return wrap;
}

// Blob + dots while the bot works and hasn't started streaming text.
function renderTyping() {
  const col = $('#col');
  if (!col) return;
  let t = $('#typing');
  const cid = chId();
  const list = S.msgs[cid] || [];
  const last = list[list.length - 1];
  const show = isRunning(cid) && !(last && last.kind === 'text' && last.streaming && last.text);
  if (!show) { t?.remove(); return; }
  if (!t) {
    t = document.createElement('div');
    t.id = 'typing';
    t.className = 'typing-row';
    t.innerHTML = `${blob(bot(S.botId), 34, true)}<span class="dots"><i></i><i></i><i></i></span>`;
    stick(() => col.appendChild(t));
  } else col.appendChild(t);
}

function bind(el, m, ch) {
  const ok = $('[data-ok]', el), no = $('[data-no]', el);
  if (ok) ok.onclick = () => call(ch, m.id, true);
  if (no) no.onclick = () => call(ch, m.id, false);
}

function refreshActions() {
  const cid = chId();
  const list = S.msgs[cid] || [];
  const running = isRunning(cid);
  $$('[data-acts]').forEach((a) => { a.innerHTML = ''; a.classList.remove('show'); });
  let seenUser = true;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.author === 'user') { seenUser = true; continue; }
    if (m.kind !== 'text' || !m.text || !seenUser) continue;
    seenUser = false;
    const isLast = !list.slice(i + 1).some((x) => x.author === 'user');
    if (isLast && running) continue;
    const box = $(`[data-mid="${m.id}"] [data-acts]`);
    if (!box) continue;
    box.innerHTML = `<button class="ib" data-c title="Копировать">${ic('copy', 16)}</button>${isLast ? `<button class="ib" data-r title="Повторить">${ic('regen', 16)}</button>` : ''}`;
    $('[data-c]', box).onclick = (e) => copy(m.text, e.currentTarget);
    const r = $('[data-r]', box);
    if (r) r.onclick = () => call('chat:regenerate', cid);
  }
}
async function copy(text, btn) {
  await navigator.clipboard.writeText(text);
  if (btn) { const old = btn.innerHTML; btn.innerHTML = ic('check', 16); setTimeout(() => (btn.innerHTML = old), 1200); }
}
function decorateCode(root) {
  $$('pre', root).forEach((pre) => {
    if ($('.copy-code', pre)) return;
    const b = document.createElement('button');
    b.className = 'ib copy-code';
    b.innerHTML = ic('copy', 15);
    b.onclick = () => copy(pre.innerText, b);
    pre.appendChild(b);
  });
}

const actionTitle = (c) => ({ send: 'Отправить?', spend: 'Потратить деньги?', delete: 'Удалить?', publish: 'Опубликовать?' }[c] || 'Подтвердите действие');
function stepInfo(n) {
  return ({
    browser_open: ['globe', 'Открываю'], browser_read: ['globe', 'Читаю страницу'], browser_click: ['cursor', 'Нажимаю'], browser_type: ['type', 'Ввожу'],
    browser_scroll: ['scroll', 'Прокручиваю'], browser_back: ['back', 'Назад'], request_sign_in: ['key', 'Прошу войти'], run_skill: ['bolt', 'Выполняю навык'],
    list_files: ['folder', 'Смотрю файлы'], read_file: ['file', 'Читаю файл'], write_file: ['file', 'Создаю файл'], delete_file: ['trash', 'Удаляю файл'],
    http_request: ['api', 'Запрос'], mention_bot: ['robot', 'Передаю задачу'], schedule_job: ['calendar', 'Ставлю в расписание'], list_jobs: ['calendar', 'Расписание'],
    save_memory: ['brain', 'Запоминаю'], suggest_improvement: ['bulb', 'Предлагаю улучшение'],
  })[n] || ['cpu', n];
}
function stepArg(n, a = {}) {
  switch (n) {
    case 'browser_open': case 'request_sign_in': return a.url;
    case 'browser_type': return `«${a.text}»`;
    case 'run_skill': return a.name;
    case 'read_file': case 'write_file': case 'delete_file': return a.path;
    case 'http_request': return `${a.method || 'GET'} ${a.url}`;
    case 'mention_bot': return `@${a.bot_name}`;
    case 'schedule_job': return a.name;
    case 'save_memory': return a.fact;
    default: return '';
  }
}

// ---------- bot computer panel ----------
function openPanel() {
  const b = bot(S.botId);
  if (!b) return;
  S.panel = true;
  const p = $('#panel');
  p.hidden = false;
  p.innerHTML = `<div class="p-head"><div class="p-title">${blob(b, 26)} Компьютер ${esc(b.name)}</div><button class="ib" id="p-close">${ic('x', 18)}</button></div>
    <div class="urlbar"><button class="ib" id="p-back">${ic('back', 17)}</button><button class="ib" id="p-fwd">${ic('fwd', 17)}</button><button class="ib" id="p-rel">${ic('reload', 17)}</button><input id="p-url" placeholder="Адрес или поиск" spellcheck="false" /></div>
    <div id="computer-host"><div class="ph">${blob(b, 64, true)}Здесь ${esc(b.name)} работает в своём браузере.<br/>Войдите в нужные сервисы — бот будет работать в ваших сессиях.</div></div>`;
  $('#p-close').onclick = closePanel;
  $('#p-back').onclick = () => api.call('computer:back', b.id);
  $('#p-fwd').onclick = () => api.call('computer:forward', b.id);
  $('#p-rel').onclick = () => api.call('computer:reload', b.id);
  $('#p-url').onkeydown = (e) => { if (e.key === 'Enter') { api.call('computer:navigate', b.id, e.target.value); e.target.blur(); } };
  renderTop();
  requestAnimationFrame(() => { if (!S.modal) api.call('computer:show', b.id, hostRect()); updateUrlbar(); });
  new ResizeObserver(syncBounds).observe($('#computer-host'));
}
function closePanel() {
  S.panel = false;
  api.call('computer:hide');
  $('#panel').hidden = true;
  $('#panel').innerHTML = '';
  renderTop();
}
function hostRect() { const r = $('#computer-host')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; }
function syncBounds() { if (S.panel && !S.modal && $('#computer-host')) api.call('computer:bounds', hostRect()); }
function updateUrlbar() {
  const n = S.nav[S.botId], inp = $('#p-url');
  if (!inp || !n) return;
  if (document.activeElement !== inp) inp.value = n.url === 'about:blank' ? '' : n.url;
  $('#p-back').disabled = !n.canGoBack;
  $('#p-fwd').disabled = !n.canGoForward;
}

// ---------- popover ----------
let popCleanup = null;
function showPop(at, html, onPick, onClose) {
  closePop();
  const pop = document.createElement('div');
  pop.className = 'pop';
  pop.innerHTML = html;
  document.body.appendChild(pop);
  const r = at instanceof Element ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
  const pr = pop.getBoundingClientRect();
  let top = r.bottom + 6;
  if (top + pr.height > innerHeight - 8) top = r.top - pr.height - 6;
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pr.width - 8)) + 'px';
  pop.style.top = Math.max(8, top) + 'px';
  $$('[data-a]', pop).forEach((b) => (b.onclick = () => { closePop(); onPick(b.dataset.a); }));
  popCleanup = onClose;
}
function closePop() { $('.pop')?.remove(); popCleanup?.(); popCleanup = null; }

// ---------- modals ----------
let modalResolve = null;
function modal(html, cls = '') {
  S.modal = true;
  api.call('computer:hide');
  $('#overlay').innerHTML = `<div class="backdrop"><div class="modal ${cls}">${html}</div></div>`;
  $('.backdrop').onmousedown = (e) => { if (e.target.classList.contains('backdrop')) closeModal(); };
  return $('.modal');
}
function closeModal() {
  $('#overlay').innerHTML = '';
  S.modal = false;
  modalResolve?.(false);
  modalResolve = null;
  if (S.panel) requestAnimationFrame(() => api.call('computer:show', S.botId, hostRect()));
}
function confirmBox(title, text, ok = 'OK') {
  return new Promise((resolve) => {
    const m = modal(`<h3>${esc(title)}</h3><div style="color:var(--fg-2);line-height:1.5">${esc(text)}</div>
      <div class="foot-btns"><button class="btn" data-c>Отмена</button><button class="btn ${ok === 'Удалить' ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button></div>`);
    m.style.width = 'min(440px, 92vw)';
    modalResolve = resolve;
    $('[data-c]', m).onclick = closeModal;
    $('[data-ok]', m).onclick = () => { modalResolve = null; closeModal(); resolve(true); };
  });
}

function openSearch() {
  const m = modal(`<div class="search-in">${ic('search', 20)}<input id="q" placeholder="Поиск по ботам и сообщениям" /></div><div id="qr"></div>`);
  let sel = 0, items = [];
  const draw = () => {
    const q = $('#q').value.trim().toLowerCase();
    items = S.state.bots.map((b) => {
      if (!q || b.name.toLowerCase().includes(q)) return { b, sn: preview(b).t };
      const hit = (S.msgs[dmOf(b.id)?.id] || []).find((x) => (x.text || '').toLowerCase().includes(q));
      if (!hit) return null;
      const i = hit.text.toLowerCase().indexOf(q);
      return { b, sn: (i > 30 ? '…' : '') + hit.text.slice(Math.max(0, i - 30), i + 80) };
    }).filter(Boolean);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    $('#qr').innerHTML = items.map((x, i) => `<button class="s-res ${i === sel ? 'sel' : ''}" data-i="${i}">${blob(x.b, 36)}<div style="min-width:0"><div>${esc(x.b.name)}</div><div class="sn">${esc(x.sn || '')}</div></div></button>`).join('') || '<div style="color:var(--fg-3);padding:12px">Ничего не найдено</div>';
    $$('[data-i]', m).forEach((b) => (b.onclick = () => { closeModal(); openBot(items[+b.dataset.i].b.id); }));
  };
  $('#q').oninput = () => { sel = 0; draw(); };
  $('#q').onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    if (e.key === 'Enter' && items[sel]) { closeModal(); openBot(items[sel].b.id); }
  };
  draw();
  setTimeout(() => $('#q').focus(), 20);
}

// ---------- bot editor ----------
async function botEditor(existing) {
  const templates = existing ? [] : await api.call('templates');
  const d = existing
    ? { ...existing, blob: { ...blobOf(existing) } }
    : { name: '', role: '', description: '', instructions: '', blob: { shape: Math.floor(Math.random() * BLOB_SHAPES), color: BLOB_COLORS[Math.floor(Math.random() * 8)] }, tools: { browser: true, files: true, http: true, schedule: true, handoff: true }, pinned: S.state.bots.filter((b) => b.pinned).length < 3 };
  const TL = { browser: ['Компьютер', 'Свой браузер: открывает сайты, кликает, вводит текст'], files: ['Файлы', 'Создаёт отчёты и документы'], http: ['API и вебхуки', 'HTTP-запросы к сервисам'], schedule: ['Расписание', 'Сам ставит себе повторяющиеся задачи'], handoff: ['Командная работа', 'Передаёт задачи другим ботам'] };
  const m = modal(`<button class="ib m-close" data-x>${ic('x', 18)}</button><h3>${existing ? `Настройки ${esc(existing.name)}` : 'Новый бот'}</h3>
    <div class="form" id="bf">
      <div class="preview" id="bp"></div>
      ${templates.length ? `<div class="field"><label>Начать с шаблона</label><div class="tpl-row">${templates.map((t, i) => `<button class="tpl" data-t="${i}">${blob({ id: t.id, blob: { shape: i % BLOB_SHAPES, color: BLOB_COLORS[i % BLOB_COLORS.length] } }, 26)}${esc(t.name)}</button>`).join('')}</div></div>` : ''}
      <div class="field"><label>Имя</label><input type="text" id="b-name" value="${esc(d.name)}" placeholder="Например, Launch Bot" /></div>
      <div class="field"><label>Форма</label><div class="shapes" id="b-shapes"></div></div>
      <div class="field"><label>Цвет</label><div class="swatches" id="b-colors"></div></div>
      <div class="field"><label>Чем занимается</label><input type="text" id="b-desc" value="${esc(d.description || '')}" placeholder="Коротко — показывается в списке" /></div>
      <div class="field"><label>Инструкции</label><textarea id="b-ins" placeholder="За что отвечает бот, как работает, что уточнять, о чём спрашивать перед действием…">${esc(d.instructions || '')}</textarea></div>
      <div>${Object.entries(TL).map(([k, [t, s]]) => `<div class="tog-row"><div><div class="tr-t">${t}</div><div class="tr-s">${s}</div></div><label class="switch"><input type="checkbox" data-tool="${k}" ${d.tools?.[k] ? 'checked' : ''}/><span></span></label></div>`).join('')}</div>
      ${existing ? `<div class="field"><label>Память · ${(existing.memory || []).length}</label>
        <div style="display:flex;gap:8px;margin-bottom:6px"><input class="in" id="mem-in" placeholder="Добавить факт…" /><button class="btn sm" id="mem-add">Добавить</button></div>
        <div id="mem-list">${(existing.memory || []).slice().reverse().map((x) => `<div class="mem"><div class="t">${esc(x.text)}<div class="d">${new Date(x.ts).toLocaleString('ru-RU')}</div></div><button class="ib" data-mdel="${x.id}">${ic('trash', 15)}</button></div>`).join('') || '<div class="help" style="color:var(--fg-3);font-size:13px">Бот сохраняет сюда то, что узнаёт о вас и вашей работе.</div>'}</div></div>
        <div><button class="btn sm" id="b-ws">${ic('folder', 16)} Папка с файлами бота</button></div>` : ''}
    </div>
    <div class="foot-btns"><button class="btn" data-x2>Отмена</button><button class="btn primary" id="b-save">${existing ? 'Сохранить' : 'Создать'}</button></div>`);
  const draw = () => {
    $('#bp').innerHTML = blob({ blob: d.blob }, 92, true);
    $('#b-shapes').innerHTML = Array.from({ length: BLOB_SHAPES }, (_, i) => `<button data-s="${i}" class="${i === d.blob.shape ? 'sel' : ''}">${blob({ blob: { shape: i, color: d.blob.color } }, 40)}</button>`).join('');
    $('#b-colors').innerHTML = BLOB_COLORS.map((c) => `<button data-c="${c}" class="${c === d.blob.color ? 'sel' : ''}" style="background:${c}"></button>`).join('');
    $$('[data-s]', m).forEach((b) => (b.onclick = () => { d.blob.shape = +b.dataset.s; draw(); }));
    $$('[data-c]', m).forEach((b) => (b.onclick = () => { d.blob.color = b.dataset.c; draw(); }));
  };
  draw();
  $$('[data-x],[data-x2]', m).forEach((b) => (b.onclick = closeModal));
  $$('[data-t]', m).forEach((b) => (b.onclick = () => {
    const t = templates[+b.dataset.t];
    $$('[data-t]', m).forEach((x) => x.classList.toggle('sel', x === b));
    $('#b-name').value = t.name; $('#b-desc').value = t.description; $('#b-ins').value = t.instructions;
    d.role = t.role; d.blob = { shape: +b.dataset.t % BLOB_SHAPES, color: BLOB_COLORS[+b.dataset.t % BLOB_COLORS.length] };
    draw();
  }));
  if (existing) {
    const reload = async () => { closeModal(); botEditor(bot(existing.id)); };
    $('#mem-add').onclick = async () => { const v = $('#mem-in').value.trim(); if (!v) return; S.state = await call('bot:addMemory', existing.id, v); reload(); };
    $$('[data-mdel]', m).forEach((b) => (b.onclick = async () => { S.state = await call('bot:deleteMemory', existing.id, b.dataset.mdel); reload(); }));
    $('#b-ws').onclick = () => call('bot:openWorkspace', existing.id);
  }
  $('#b-save').onclick = async () => {
    const name = $('#b-name').value.trim();
    if (!name) return toast('Введите имя', true);
    if (S.state.bots.some((x) => x.id !== existing?.id && x.name.toLowerCase() === name.toLowerCase())) return toast('Бот с таким именем уже есть', true);
    const tools = {};
    $$('[data-tool]', m).forEach((x) => (tools[x.dataset.tool] = x.checked));
    const data = { name, description: $('#b-desc').value.trim(), instructions: $('#b-ins').value, blob: d.blob, color: d.blob.color, tools, role: d.role || $('#b-desc').value.trim() };
    if (existing) { S.state = await call('bot:update', existing.id, data); closeModal(); renderMain(); return; }
    const r = await call('bot:create', { ...data, pinned: d.pinned });
    S.state = await api.call('state:get');
    S.msgs[r.channelId] = [];
    closeModal();
    S.botId = r.botId;
    renderSidebar();
    renderMain();
  };
  setTimeout(() => $('#b-name').focus(), 30);
}

// ---------- settings ----------
function openSettings(tab = 'model') {
  const tabs = [['model', 'cpu', 'Модель'], ['voice', 'mic', 'Голос'], ['safety', 'shield', 'Безопасность'], ['general', 'user', 'Профиль']];
  const m = modal(`<div class="m-side"><h2>Настройки</h2>${tabs.map(([k, i, l]) => `<button class="m-tab ${k === tab ? 'active' : ''}" data-tab="${k}">${ic(i, 17)} ${l}</button>`).join('')}</div>
    <div class="m-main"><button class="ib m-close" data-x>${ic('x', 18)}</button><div id="tab"></div></div>`, 'wide');
  $('[data-x]', m).onclick = closeModal;
  $$('[data-tab]', m).forEach((b) => (b.onclick = () => { $$('[data-tab]', m).forEach((x) => x.classList.toggle('active', x === b)); renderTab(b.dataset.tab); }));
  renderTab(tab);
}

function renderTab(tab) {
  const s = S.state.settings;
  const box = $('#tab');
  const save = async (patch) => { S.state = await call('settings:save', patch); renderSidebar(); toast('Сохранено'); };
  const formObj = () => Object.fromEntries(new FormData($('#f')).entries());
  if (tab === 'model') {
    box.innerHTML = `<h3>Модель</h3><form class="form" id="f">
      <div class="field"><label>API URL (OpenAI-совместимый)</label><input type="text" name="baseUrl" value="${esc(s.baseUrl)}" placeholder="http://localhost:8081/v1" />
        <div class="help">Ваша дообученная модель за любым OpenAI-совместимым сервером: vLLM <code>…/v1</code>, Ollama <code>http://localhost:11434/v1</code>, LM Studio <code>http://localhost:1234/v1</code>, llama.cpp, TGI, OpenRouter…</div></div>
      <div class="row"><div class="field"><label>Модель</label><input type="text" name="model" value="${esc(s.model)}" list="ml" placeholder="my-finetune" /><datalist id="ml"></datalist></div>
        <div class="field"><label>API ключ</label><input type="password" name="apiKey" value="${esc(s.apiKey)}" placeholder="необязательно" /></div></div>
      <div class="row"><div class="field"><label>Temperature</label><input type="number" step="0.1" min="0" max="2" name="temperature" value="${esc(s.temperature)}" /></div>
        <div class="field"><label>Max tokens (0 — по умолчанию)</label><input type="number" name="maxTokens" value="${esc(s.maxTokens)}" /></div>
        <div class="field"><label>Шагов за ответ</label><input type="number" name="maxSteps" value="${esc(s.maxSteps)}" /></div></div>
      <div class="field"><label>Сервис репетитора (экран «Репетитор»)</label><input type="text" name="tutorUrl" value="${esc(s.tutorUrl)}" placeholder="http://localhost:8000" />
        <div class="help">Отдельно от модели выше: экран «Репетитор» шлёт задачу в <code>POST …/tutor</code> этого сервиса.</div></div>
      <div class="field"><label>Вызов инструментов</label><select name="toolMode"><option value="native" ${s.toolMode === 'native' ? 'selected' : ''}>Нативный (OpenAI tools API)</option><option value="prompt" ${s.toolMode === 'prompt' ? 'selected' : ''}>В тексте: &lt;tool_call&gt; JSON (Hermes/Qwen)</option></select>
        <div class="help">Если сервер не поддерживает <code>tools</code> (vLLM без <code>--enable-auto-tool-choice</code>), выберите «в тексте». Блоки <code>&lt;think&gt;</code> и <code>reasoning_content</code> показываются как «Думал N с».</div></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="submit" class="btn primary">Сохранить</button><button type="button" class="btn" id="t-test">Проверить</button><button type="button" class="btn" id="t-models">Список моделей</button></div>
      <div class="status-line" id="t-out"></div></form>`;
    const read = () => { const o = formObj(); return { ...o, temperature: parseFloat(o.temperature) || 0, maxTokens: parseInt(o.maxTokens, 10) || 0, maxSteps: parseInt(o.maxSteps, 10) || 15 }; };
    const out = (t, cls = '') => { const o = $('#t-out'); o.className = 'status-line ' + cls; o.textContent = t; };
    $('#f').onsubmit = (e) => { e.preventDefault(); save(read()); };
    $('#t-test').onclick = async () => { out('Проверяю…'); try { const r = await api.call('model:test', read()); out(`Работает · ${r.ms} мс · «${r.reply}»`, 'ok'); } catch (e) { out(cleanErr(e), 'no'); } };
    $('#t-models').onclick = async () => {
      try { const list = await api.call('models:list', read()); $('#ml').innerHTML = list.map((x) => `<option value="${esc(x)}">`).join(''); out(list.length ? `Найдено: ${list.join(', ').slice(0, 200)}` : 'Список пуст', list.length ? 'ok' : ''); if (list.length === 1 && !$('[name=model]').value) $('[name=model]').value = list[0]; }
      catch (e) { out(cleanErr(e), 'no'); }
    };
  }
  if (tab === 'voice') {
    const tts = [['eleven_flash_v2_5', 'Flash v2.5 — самый быстрый'], ['eleven_turbo_v2_5', 'Turbo v2.5'], ['eleven_multilingual_v2', 'Multilingual v2 — качество'], ['eleven_v3', 'v3 — самый выразительный']];
    box.innerHTML = `<h3>Голос · ElevenLabs</h3><form class="form" id="f">
      <div class="field"><label>API ключ ElevenLabs</label><input type="password" name="elevenApiKey" value="${esc(s.elevenApiKey)}" placeholder="sk_…" />
        <div class="help">elevenlabs.io → Profile → API Keys. Нужны права на Text to Speech, Speech to Text и Voices (read). Кнопка голоса справа в поле ввода открывает голосовой режим.</div></div>
      <div class="row"><div class="field"><label>Голос</label><select name="elevenVoiceId" id="v-sel"><option value="${esc(s.elevenVoiceId)}">${s.elevenVoiceId ? esc(s.elevenVoiceId) : 'По умолчанию'}</option></select></div>
        <div class="field" style="flex:none;justify-content:flex-end"><label>&nbsp;</label><button type="button" class="btn" id="v-load">${ic('refresh', 15)} Загрузить голоса</button></div></div>
      <div class="row"><div class="field"><label>Модель синтеза</label><select name="elevenModel">${tts.map(([v, l]) => `<option value="${v}" ${s.elevenModel === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>Модель распознавания</label><input type="text" name="elevenSttModel" value="${esc(s.elevenSttModel)}" /></div>
        <div class="field"><label>Язык (ISO, пусто — авто)</label><input type="text" name="voiceLanguage" value="${esc(s.voiceLanguage)}" placeholder="ru" /></div></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="submit" class="btn primary">Сохранить</button><button type="button" class="btn" id="v-test">${ic('volume', 15)} Прослушать</button></div>
      <div class="status-line" id="t-out"></div>
      <h3 style="margin-top:22px">Запасной вариант: свой Whisper</h3>
      <div class="help" style="margin-top:-6px">Используется для распознавания, только если ключ ElevenLabs пуст. Любой OpenAI-совместимый <code>/audio/transcriptions</code>.</div>
      <div class="field"><label>API распознавания речи</label><input type="text" name="sttBaseUrl" value="${esc(s.sttBaseUrl)}" placeholder="как у модели" /></div>
      <div class="row"><div class="field"><label>Модель</label><input type="text" name="sttModel" value="${esc(s.sttModel)}" /></div><div class="field"><label>API ключ</label><input type="password" name="sttApiKey" value="${esc(s.sttApiKey)}" placeholder="как у модели" /></div></div>
      </form>`;
    const out = (t, cls = '') => { const o = $('#t-out'); o.className = 'status-line ' + cls; o.textContent = t; };
    $('#f').onsubmit = (e) => { e.preventDefault(); save(formObj()); };
    $('#v-load').onclick = async () => {
      out('Загружаю голоса…');
      try {
        const list = await api.call('voice:voices', { elevenApiKey: $('[name=elevenApiKey]').value });
        const cur = $('#v-sel').value;
        $('#v-sel').innerHTML = `<option value="">По умолчанию</option>` + list.map((v) => `<option value="${esc(v.id)}" ${v.id === cur ? 'selected' : ''}>${esc(v.name)}${Object.values(v.labels || {}).length ? ' · ' + esc(Object.values(v.labels).join(', ')) : ''}</option>`).join('');
        out(`Голосов: ${list.length}`, 'ok');
      } catch (e) { out(cleanErr(e), 'no'); }
    };
    $('#v-test').onclick = async () => {
      out('Синтезирую…');
      try {
        await save(formObj());
        const data = await api.call('voice:tts', `Привет! Я ${bot(S.botId)?.name || 'Fixy'}. Так звучит мой голос.`);
        const url = URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' }));
        const a = new Audio(url); a.onended = () => URL.revokeObjectURL(url); await a.play();
        out('Играет', 'ok');
      } catch (e) { out(cleanErr(e), 'no'); }
    };
  }
  if (tab === 'safety') {
    const ap = s.approvals;
    const rows = [['send', 'Отправка', 'Письма, сообщения, формы'], ['spend', 'Расходы', 'Покупки, оплаты, бюджеты'], ['delete', 'Удаление', 'Удаление данных и файлов'], ['publish', 'Публикация', 'Всё, что становится публичным']];
    box.innerHTML = `<h3>Безопасность</h3><div style="color:var(--fg-3);font-size:13.5px;margin:-8px 0 8px">Боты останавливаются и ждут вашего «да» перед такими действиями.</div>
      ${rows.map(([k, t, sub]) => `<div class="tog-row"><div><div class="tr-t">${t}</div><div class="tr-s">${sub}</div></div><label class="switch"><input type="checkbox" data-ap="${k}" ${ap[k] ? 'checked' : ''}/><span></span></label></div>`).join('')}
      <div class="tog-row"><div><div class="tr-t">Показывать компьютер бота</div><div class="tr-s">Открывать панель браузера, когда бот начинает им пользоваться</div></div><label class="switch"><input type="checkbox" id="auto" ${s.autoOpenComputer ? 'checked' : ''}/><span></span></label></div>`;
    $$('[data-ap]', box).forEach((x) => (x.onchange = () => save({ approvals: { ...S.state.settings.approvals, [x.dataset.ap]: x.checked } })));
    $('#auto').onchange = (e) => save({ autoOpenComputer: e.target.checked });
  }
  if (tab === 'general') {
    box.innerHTML = `<h3>Профиль</h3><form class="form" id="f">
      <div class="field"><label>Ваше имя</label><input type="text" name="userName" value="${esc(s.userName)}" /></div>
      <div><button class="btn primary" type="submit">Сохранить</button></div>
      <div style="margin-top:20px;color:var(--fg-3);font-size:13px;line-height:1.9">⌘K — поиск · ⌘N — новый чат · ⌘, — настройки · правый клик по боту — меню</div></form>`;
    $('#f').onsubmit = (e) => { e.preventDefault(); save(formObj()); };
  }
}

init();
