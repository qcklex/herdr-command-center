(function () {
  'use strict';
  const anchor = document.getElementById('command');
  if (!anchor || !anchor.parentNode) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max);
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }

  const sec = el('section', 'panel pad waiting'); sec.id = 'waiting'; sec.hidden = true; sec.setAttribute('aria-labelledby', 'h-waiting');
  const head = el('div', 'row-between');
  const h = el('h2', 'eyebrow', 'Waiting for you'); h.id = 'h-waiting'; h.tabIndex = -1;
  const sub = el('p', 'hint', 'An agent stopped to ask you something. Answer here, or open its pane.');
  head.append(h, sub);
  const list = el('div', 'wlist');
  const flash = el('p', 'msg', ''); flash.hidden = true; flash.setAttribute('role', 'status'); flash.setAttribute('aria-live', 'polite');
  sec.append(head, flash, list);
  anchor.parentNode.insertBefore(sec, anchor);

  const cards = new Map();
  const drafts = new Map();
  const confirming = new Map();
  let busy = new Set(), flashTimer = null, enabled = null;

  function say(text, bad) {
    clearTimeout(flashTimer);
    if (!text) { flash.hidden = true; return; }
    flash.hidden = false; flash.className = 'msg' + (bad ? ' bad' : ''); flash.textContent = text;
    flashTimer = setTimeout(() => { flash.hidden = true; }, 12000);
  }
  function waited(since) {
    const s = Math.max(0, Math.round((Date.now() - since) / 1000));
    if (s < 60) return 'waiting ' + s + ' s';
    const m = Math.floor(s / 60); if (m < 60) return 'waiting ' + m + ' min';
    return 'waiting ' + Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }
  const errMsg = r => (r && r.error && r.error.message) ? str(r.error.message, 300) : 'The app did not answer. Nothing was sent.';

  async function answer(item, body, ui) {
    if (busy.has(item.pane_id)) return;
    busy.add(item.pane_id); ui.setBusy(true);
    const r = await post('/api/blocked/respond', Object.assign({ pane_id: item.pane_id, prompt_id: item.prompt.id }, body));
    busy.delete(item.pane_id); ui.setBusy(false);
    if (r && r.ok) { drafts.delete(item.pane_id); say(str(item.name, 60) + ': ' + str(r.note, 200), !r.cleared); }
    else if (r && r.error && r.error.code === 'confirm_required') { ui.needConfirm(str(r.error.message, 300)); return; }
    else say(str(item.name, 60) + ': ' + errMsg(r), true);
    refresh();
  }

  function build(item) {
    const p = item.prompt;
    const root = el('article', 'wcard'); root.setAttribute('aria-label', str(item.name, 60) + ' is waiting for you');
    const top = el('div', 'wtop');
    const st = el('span', 'st blocked'); st.setAttribute('aria-hidden', 'true');
    const who = el('b', 'wname', str(item.name, 60));
    const where = el('span', 'wwhere', str(item.space, 60) + ' › ' + str(item.tab, 60));
    const waitEl = el('span', 'wwait', waited(item.since));
    top.append(st, who, where, waitEl);
    root.append(top);
    /** @type {{setBusy:(on:boolean)=>void, needConfirm:(m:string)=>void}} */
    const ui = { setBusy() {}, needConfirm() {} };
    if (!p) { root.append(el('p', 'msg bad', str(item.error, 300) || 'Could not read what it asks. Open its pane.')); return { root, waitEl, ui }; }

    if (p.question) root.append(el('p', 'wq', str(p.question, 300)));
    if (p.detail) {
      const d = el('details', 'wdetail'); d.append(el('summary', '', 'What it wants to do')); d.append(el('pre', 'term', str(p.detail, 1600)));
      d.open = p.detail.split('\n').length <= 4; root.append(d);
    }
    if (item.flagged && item.flagged.length) root.append(el('p', 'wrisk', '⚠ ' + str(item.why || 'This looks risky.', 300).replace(/[.\s]+$/, '') + '. Approving needs a second click.'));

    const btns = el('div', 'wbtns');
    const all = [];
    const mk = (label, cls, title) => { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; if (title) b.title = title; all.push(b); return b; };
    const risky = item.flagged && item.flagged.length > 0;
    const guarded = (b, base, send) => {
      const key = item.pane_id + '|' + base;
      b.addEventListener('click', () => {
        if (risky && !confirming.has(key)) {
          b.textContent = base === 'Approve' ? 'Approve anyway' : 'Approve anyway: ' + base; b.classList.add('danger-solid');
          confirming.set(key, setTimeout(() => { confirming.delete(key); b.textContent = base; b.classList.remove('danger-solid'); }, 7000));
          return;
        }
        clearTimeout(confirming.get(key)); confirming.delete(key);
        send(risky);
      });
    };
    const optByKey = k => p.options.find(o => String(o.n == null ? o.key : o.n) === String(k));
    if (p.approve != null) {
      const o = optByKey(p.approve); const b = mk('Approve', '', o ? str(o.label, 160) : 'Yes');
      guarded(b, 'Approve', c => answer(item, { answer: 'approve', confirmFlagged: c }, ui)); btns.append(b);
    }
    if (p.decline != null || p.canEsc) {
      const o = p.decline != null ? optByKey(p.decline) : null;
      const b = mk(o ? 'Decline' : 'Decline (Esc)', 'ghost', o ? str(o.label, 160) : 'Presses Escape, which cancels this request');
      b.addEventListener('click', () => answer(item, { answer: 'decline' }, ui)); btns.append(b);
    }
    for (const o of p.options) {
      const k = o.n == null ? o.key : o.n;
      if (String(k) === String(p.approve) || String(k) === String(p.decline) || (p.kind === 'yesno')) continue;
      if (o.free && (o.role === 'decline')) continue;
      const base = (o.n != null ? o.n + '. ' : '') + str(o.label, 90);
      const b = mk(base, 'ghost', str(o.label, 160));
      if (o.role === 'decline') b.addEventListener('click', () => answer(item, { answer: 'option', option: o.n }, ui));
      else guarded(b, base, c => answer(item, { answer: 'option', option: o.n, confirmFlagged: c }, ui));
      btns.append(b);
    }
    if (btns.childNodes.length) root.append(btns);

    const canText = p.kind === 'text' || (p.kind === 'options' && p.free != null);
    let input = null, sendBtn;
    if (canText) {
      const row = el('div', 'wtype');
      input = el('input'); input.type = 'text'; input.maxLength = 2000; input.autocomplete = 'off'; input.spellcheck = true;
      input.placeholder = p.kind === 'text' ? 'Type your answer' : 'Or type a different answer';
      input.setAttribute('aria-label', 'Type an answer for ' + str(item.name, 60));
      input.value = drafts.get(item.pane_id) || '';
      input.addEventListener('input', () => drafts.set(item.pane_id, input.value));
      sendBtn = mk('Send answer', 'ghost');
      const go = () => { const t = input.value.trim(); if (!t) { say('Type something to send first.', true); input.focus(); return; } answer(item, { answer: 'text', text: t }, ui); };
      sendBtn.addEventListener('click', go);
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      row.append(input, sendBtn); root.append(row);
    } else if (!btns.childNodes.length) root.append(el('p', 'hint', 'This one cannot be answered from here. Open its pane.'));
    const note = el('p', 'hint wnote', ''); note.hidden = true; note.setAttribute('role', 'status'); root.append(note);
    ui.setBusy = on => { for (const b of all) b.disabled = on; if (input) input.disabled = on; };
    ui.needConfirm = m => { note.hidden = false; note.textContent = m; };
    return { root, waitEl, ui };
  }

  function paint(items) {
    const seen = new Set();
    const want = [];
    for (const item of items) {
      const sig = item.pane_id + '|' + (item.prompt ? item.prompt.id : 'x') + '|' + (item.flagged || []).join(',') + '|' + str(item.name, 60) + '|' + str(item.error, 60);
      let c = cards.get(item.pane_id);
      if (!c || c.sig !== sig) {
        const active = document.activeElement;
        const hadFocus = c && c.root.contains(active) && active.tagName === 'INPUT';
        const b = build(item); c = Object.assign(b, { sig }); cards.set(item.pane_id, c);
        if (hadFocus) { const i = c.root.querySelector('input'); if (i) { i.focus(); } }
      }
      c.waitEl.textContent = waited(item.since);
      seen.add(item.pane_id); want.push(c.root);
    }
    for (const id of [...cards.keys()]) if (!seen.has(id)) { cards.delete(id); drafts.delete(id); }
    const same = want.length === list.childNodes.length && want.every((n, i) => list.childNodes[i] === n);
    if (!same) list.replaceChildren(...want);
    sec.hidden = want.length === 0;
    h.textContent = 'Waiting for you' + (want.length > 1 ? ' (' + want.length + ')' : '');
    lastItems = items;
    try { document.dispatchEvent(new CustomEvent('cc-blocked', { detail: { items } })); } catch { /* the cards work without it */ }
    syncTarget();
  }

  let selPane = null, posted = null, lastItems = [];
  async function syncTarget() {
    const it = selPane ? lastItems.find(x => x.pane_id === selPane && x.prompt) : null;
    for (const [id, c] of cards) c.root.classList.toggle('wsel', !!it && id === it.pane_id);
    if (!it) { if (posted) { posted = null; await post('/api/blocked/target', { pane_id: null }); } return; }
    if (posted && posted.pane === it.pane_id && posted.id === it.prompt.id && Date.now() - posted.at < 30000) return;
    posted = { pane: it.pane_id, id: it.prompt.id, at: Date.now() };
    await post('/api/blocked/target', { pane_id: it.pane_id, prompt_id: it.prompt.id });
  }
  document.addEventListener('cc-map-select', (/** @type {CustomEvent} */ e) => { selPane = e && e.detail && typeof e.detail.pane_id === 'string' ? e.detail.pane_id : null; syncTarget(); });
  let timer = null, inflight = false;
  async function refresh() {
    if (inflight) return; inflight = true;
    try {
      const d = await getJson('/api/blocked');
      if (d && d.ok) {
        enabled = d.enabled === true;
        paint(enabled && Array.isArray(d.items) ? d.items.map(x => ({
          pane_id: str(x.pane_id, 40), name: str(x.name, 60), agent: str(x.agent, 30), space: str(x.space, 80), tab: str(x.tab, 80), since: Number.isFinite(x.since) ? x.since : Date.now(),
          flagged: Array.isArray(x.flagged) ? x.flagged.map(c => str(c, 30)) : [], why: str(x.why, 300), error: x.error ? str(x.error, 300) : null,
          prompt: x.prompt && typeof x.prompt === 'object' ? {
            id: str(x.prompt.id, 20), kind: str(x.prompt.kind, 10), question: str(x.prompt.question, 300), detail: str(x.prompt.detail, 1600),
            approve: x.prompt.approve == null ? null : x.prompt.approve, decline: x.prompt.decline == null ? null : x.prompt.decline, free: x.prompt.free == null ? null : x.prompt.free, canEsc: x.prompt.canEsc === true,
            options: Array.isArray(x.prompt.options) ? x.prompt.options.slice(0, 12).map(o => ({ n: Number.isInteger(o.n) ? o.n : null, key: o.key == null ? null : str(o.key, 4), label: str(o.label, 160), role: str(o.role, 14), free: o.free === true })) : [],
          } : null,
        })).filter(x => x.pane_id) : []);
      }
    } finally { inflight = false; }
  }
  const tick = () => { clearTimeout(timer); refresh().then(() => { timer = setTimeout(tick, document.hidden ? 8000 : (cards.size ? 2500 : 4000)); }); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  tick();
})();
