// Each bot gets its own "computer": a persistent browser (own cookies/session).
// The user signs in themselves; bots work inside those sessions. Passwords are never recorded.
const { WebContentsView } = require('electron');

const READ_SCRIPT = `(() => {
  document.querySelectorAll('[data-fixy-idx]').forEach(e => e.removeAttribute('data-fixy-idx'));
  const sel = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]';
  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (out.length >= 160) break;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    if (el.type === 'hidden') continue;
    const label = (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.title || el.name || el.getAttribute('alt') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    el.setAttribute('data-fixy-idx', String(i));
    out.push({ i, tag: el.tagName.toLowerCase(), type: el.type || el.getAttribute('role') || '', label, href: el.tagName === 'A' ? el.href.slice(0, 120) : undefined, value: (el.tagName === 'INPUT' && el.type !== 'password') || el.tagName === 'TEXTAREA' ? (el.value || '').slice(0, 60) : undefined, inView: r.top < innerHeight && r.bottom > 0 });
    i++;
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 7000);
  return { url: location.href, title: document.title, text, elements: out, scrollY: Math.round(scrollY), scrollH: document.documentElement.scrollHeight, viewH: innerHeight };
})()`;

const REC_SCRIPT = `(() => {
  if (window.__fixyRecInit) return; window.__fixyRecInit = true;
  const emit = (ev) => console.debug('__FIXY_REC__' + JSON.stringify(ev));
  const cssPath = (el) => {
    if (!(el instanceof Element)) return '';
    const parts = [];
    while (el && el.nodeType === 1 && parts.length < 6) {
      if (el.id && !/\\d{3,}/.test(el.id)) { parts.unshift('#' + CSS.escape(el.id)); break; }
      let p = el.tagName.toLowerCase();
      const name = el.getAttribute('name'); if (name) p += '[name="' + name + '"]';
      else if (el.getAttribute('aria-label')) p += '[aria-label="' + el.getAttribute('aria-label').replace(/"/g, '') + '"]';
      else if (el.parentElement) {
        const sib = [...el.parentElement.children].filter(c => c.tagName === el.tagName);
        if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(el) + 1) + ')';
      }
      parts.unshift(p); el = el.parentElement;
    }
    return parts.join(' > ');
  };
  const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.title || el.name || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  const sensitive = (el) => el.type === 'password' || /pass|otp|2fa|totp|code|card|cvv|cvc|iban|ssn/i.test((el.name || '') + (el.id || '') + (el.autocomplete || ''));
  document.addEventListener('click', (e) => {
    const el = e.target.closest('a,button,input,textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[onclick]') || e.target;
    if (el.matches('input[type=text],input[type=email],input[type=search],input:not([type]),textarea')) return;
    emit({ type: 'click', selector: cssPath(el), label: label(el), url: location.href });
  }, true);
  document.addEventListener('change', (e) => {
    const el = e.target; if (!el.matches || !el.matches('input,textarea,select')) return;
    const s = sensitive(el);
    emit({ type: el.tagName === 'SELECT' ? 'select' : 'type', selector: cssPath(el), label: label(el) || el.placeholder || el.name || '', value: s ? null : el.value, sensitive: s, url: location.href });
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches && e.target.matches('input,[contenteditable]')) {
      const el = e.target; const s = sensitive(el);
      emit({ type: 'type', selector: cssPath(el), label: label(el) || el.placeholder || '', value: s ? null : el.value, sensitive: s, url: location.href });
      emit({ type: 'enter', selector: cssPath(el), label: el.placeholder || '', url: location.href });
    }
  }, true);
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Computer {
  constructor(win, emit) {
    this.win = win;
    this.emit = emit;
    this.views = new Map();
    this.shown = null;
    this.recording = new Map(); // botId -> { steps, startedAt }
  }

  get(botId) {
    let v = this.views.get(botId);
    if (v) return v;
    v = new WebContentsView({
      webPreferences: { partition: `persist:bot-${botId}`, backgroundThrottling: false, sandbox: true, contextIsolation: true },
    });
    v.setBackgroundColor('#ffffff');
    const wc = v.webContents;
    wc.setUserAgent(wc.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*fixy\/\S+/i, ''));
    wc.setWindowOpenHandler(({ url }) => { wc.loadURL(url); return { action: 'deny' }; });
    const nav = () => this.emit('computer:nav', { botId, url: wc.getURL(), title: wc.getTitle(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), loading: wc.isLoading() });
    wc.on('did-navigate', nav);
    wc.on('did-navigate-in-page', nav);
    wc.on('page-title-updated', nav);
    wc.on('did-start-loading', nav);
    wc.on('did-stop-loading', nav);
    wc.on('dom-ready', () => { if (this.recording.has(botId)) wc.executeJavaScript(REC_SCRIPT).catch(() => {}); });
    wc.on('console-message', (e) => {
      const msg = e?.message;
      if (typeof msg !== 'string' || !msg.startsWith('__FIXY_REC__')) return;
      const rec = this.recording.get(botId);
      if (!rec) return;
      try {
        const step = JSON.parse(msg.slice(12));
        const last = rec.steps[rec.steps.length - 1];
        // collapse duplicate type events on same field
        if (step.type === 'type' && last && last.type === 'type' && last.selector === step.selector) rec.steps.pop();
        rec.steps.push(step);
        this.emit('teach:step', { botId, step, count: rec.steps.length });
      } catch {}
    });
    wc.loadURL('about:blank');
    this.views.set(botId, v);
    return v;
  }

  show(botId, bounds) {
    const v = this.get(botId);
    if (this.shown && this.shown !== v) this.win.contentView.removeChildView(this.shown);
    if (this.shown !== v) this.win.contentView.addChildView(v);
    this.shown = v;
    this.setBounds(bounds);
    const wc = v.webContents;
    this.emit('computer:nav', { botId, url: wc.getURL(), title: wc.getTitle(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), loading: wc.isLoading() });
  }
  setBounds(b) {
    if (this.shown && b) this.shown.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) });
  }
  hide() {
    if (this.shown) this.win.contentView.removeChildView(this.shown);
    this.shown = null;
  }
  destroy(botId) {
    const v = this.views.get(botId);
    if (!v) return;
    if (this.shown === v) this.hide();
    v.webContents.close();
    this.views.delete(botId);
  }

  async waitSettled(wc, timeout = 12000) {
    await sleep(400);
    const t0 = Date.now();
    while (wc.isLoading() && Date.now() - t0 < timeout) await sleep(150);
    await sleep(500);
  }

  normUrl(url) {
    url = String(url || '').trim();
    if (!/^[a-z]+:/i.test(url)) url = /\s/.test(url) || !url.includes('.') ? 'https://duckduckgo.com/?q=' + encodeURIComponent(url) : 'https://' + url;
    return url;
  }

  async open(botId, url) {
    const wc = this.get(botId).webContents;
    url = this.normUrl(url);
    const rec = this.recording.get(botId);
    if (rec) { rec.steps.push({ type: 'open', url }); this.emit('teach:step', { botId, step: { type: 'open', url }, count: rec.steps.length }); }
    wc.loadURL(url).catch(() => {});
    await this.waitSettled(wc, 20000);
    return this.read(botId);
  }

  async read(botId) {
    const wc = this.get(botId).webContents;
    const url = wc.getURL();
    if (!url || url === 'about:blank') return { url, title: '', text: '(blank page — use browser_open first)', elements: [] };
    return wc.executeJavaScript(READ_SCRIPT);
  }

  static formatPage(p) {
    const els = (p.elements || [])
      .map((e) => `[${e.i}] ${e.tag}${e.type ? `(${e.type})` : ''} "${e.label}"${e.href ? ` -> ${e.href}` : ''}${e.value ? ` value="${e.value}"` : ''}${e.inView ? '' : ' (offscreen)'}`)
      .join('\n');
    return `URL: ${p.url}\nTitle: ${p.title}\nScroll: ${p.scrollY ?? 0}/${p.scrollH ?? 0}\n\n--- Page text ---\n${p.text}\n\n--- Interactive elements (use index) ---\n${els || '(none)'}`;
  }

  async click(botId, index) {
    const wc = this.get(botId).webContents;
    const ok = await wc.executeJavaScript(`(() => { const el = document.querySelector('[data-fixy-idx="${Number(index)}"]'); if (!el) return false; el.scrollIntoView({block:'center'}); el.focus && el.focus(); el.click(); return (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().slice(0,60) || el.tagName; })()`);
    if (!ok) throw new Error(`Element [${index}] not found. Call browser_read to refresh indices.`);
    await this.waitSettled(wc);
    return ok;
  }

  async type(botId, index, text, submit) {
    const wc = this.get(botId).webContents;
    const ok = await wc.executeJavaScript(`(() => { const el = document.querySelector('[data-fixy-idx="${Number(index)}"]'); if (!el) return 'missing'; el.scrollIntoView({block:'center'}); el.focus(); if (el.isContentEditable) { document.execCommand('selectAll'); document.execCommand('delete'); return 'ce'; } if (el.tagName === 'SELECT') { const want = ${JSON.stringify(String(text))}.toLowerCase(); const o = [...el.options].find(o => o.text.toLowerCase().includes(want) || o.value.toLowerCase() === want); if (o) { el.value = o.value; el.dispatchEvent(new Event('change', {bubbles:true})); return 'select'; } return 'nooption'; } const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', {bubbles:true})); return 'input'; })()`);
    if (ok === 'missing') throw new Error(`Element [${index}] not found. Call browser_read to refresh indices.`);
    if (ok === 'nooption') throw new Error(`No option matching "${text}"`);
    if (ok !== 'select') await wc.insertText(String(text));
    if (submit) await this.pressEnter(wc);
    await this.waitSettled(wc);
  }

  async pressEnter(wc) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  }

  async scroll(botId, direction) {
    const wc = this.get(botId).webContents;
    const dy = direction === 'up' ? -0.85 : 0.85;
    await wc.executeJavaScript(direction === 'top' ? 'scrollTo(0,0)' : `scrollBy(0, innerHeight * ${dy})`);
    await sleep(400);
  }

  async back(botId) { const wc = this.get(botId).webContents; if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); await this.waitSettled(wc); }
  async forward(botId) { const wc = this.get(botId).webContents; if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); await this.waitSettled(wc); }
  reload(botId) { this.get(botId).webContents.reload(); }

  async screenshot(botId) {
    const img = await this.get(botId).webContents.capturePage();
    return img.resize({ width: Math.min(1024, img.getSize().width) }).toJPEG(70).toString('base64');
  }

  // ---- Teach by demonstration ----
  async startRecording(botId) {
    const wc = this.get(botId).webContents;
    const url = wc.getURL();
    const steps = url && url !== 'about:blank' ? [{ type: 'open', url }] : [];
    this.recording.set(botId, { steps, startedAt: Date.now() });
    await wc.executeJavaScript('window.__fixyRecInit = false').catch(() => {});
    await wc.executeJavaScript(REC_SCRIPT).catch(() => {});
    return { startedAt: Date.now(), steps };
  }
  stopRecording(botId) {
    const rec = this.recording.get(botId);
    this.recording.delete(botId);
    const wc = this.views.get(botId)?.webContents;
    wc?.executeJavaScript('window.__fixyRecInit = true').catch(() => {}); // listeners stay but emit is ignored when not recording
    return rec ? rec.steps : [];
  }

  async replay(botId, steps, inputs = {}, log = () => {}) {
    const wc = this.get(botId).webContents;
    const results = [];
    for (const [n, s] of steps.entries()) {
      const tag = `${n + 1}. ${s.type}${s.label ? ` "${s.label}"` : ''}`;
      try {
        if (s.type === 'open') {
          wc.loadURL(s.url).catch(() => {});
          await this.waitSettled(wc, 20000);
        } else {
          let value = s.value;
          const override = inputs[s.label] ?? inputs[s.selector];
          if (override != null) value = override;
          if ((s.type === 'type' || s.type === 'select') && value == null) {
            results.push(`${tag}: skipped (sensitive or missing value — user must fill it or pass it via inputs)`);
            continue;
          }
          const r = await wc.executeJavaScript(`(() => {
            const S = ${JSON.stringify(s)}; const V = ${JSON.stringify(value ?? null)};
            let el = null; try { el = document.querySelector(S.selector); } catch {}
            if (!el && S.label) {
              const want = S.label.toLowerCase();
              el = [...document.querySelectorAll('a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],label,summary')].find(e => ((e.getAttribute('aria-label') || e.innerText || e.placeholder || e.value || '').trim().toLowerCase()) === want)
                || [...document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],[role=menuitem]')].find(e => (e.innerText || '').trim().toLowerCase().includes(want));
            }
            if (!el) return 'notfound';
            el.scrollIntoView({block:'center'});
            if (S.type === 'click') { el.click(); return 'ok'; }
            el.focus();
            if (S.type === 'enter') return 'enter';
            if (S.type === 'select') { el.value = V; el.dispatchEvent(new Event('change', {bubbles:true})); return 'ok'; }
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            try { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, V); } catch { el.value = V; }
            el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true}));
            return 'ok';
          })()`);
          if (r === 'notfound') { results.push(`${tag}: element not found on ${wc.getURL()}`); continue; }
          if (r === 'enter') await this.pressEnter(wc);
          await this.waitSettled(wc);
        }
        results.push(`${tag}: ok`);
        log(tag);
      } catch (e) {
        results.push(`${tag}: error ${e.message}`);
      }
    }
    return results;
  }
}

module.exports = { Computer };
