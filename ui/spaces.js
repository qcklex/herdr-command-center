(function () {
  'use strict';
  const anchor = document.getElementById('more-body');
  if (!anchor) return;
  const moreEl = /** @type {HTMLDetailsElement|null} */ (document.getElementById('more'));
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const ORDER = ['blocked', 'working', 'done', 'idle', 'unknown'];
  const WORD = { working: 'working', blocked: 'waiting for you', done: 'done', idle: 'idle', unknown: 'unknown' };
  const STATUS = s => (ORDER.includes(s) ? s : 'unknown');

  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return { ok: false, error: { code: 'down', message: 'The app is not answering.' } }; }
  }
  const run = (action, params, extra) => post('/api/action/run', Object.assign({ action, params }, extra));

  const sec = el('section', 'panel pad spacebar');
  sec.setAttribute('aria-labelledby', 'h-spaces');
  const head = el('div', 'row-between');
  const h = el('h2', 'eyebrow', 'Spaces'); h.id = 'h-spaces'; h.tabIndex = -1;
  head.append(h, el('p', 'hint', 'Open, close and look inside. Changes need Armed on.'));
  const form = el('form', 'sp-form');
  const lab = el('label', '', 'New space'); lab.htmlFor = 'sp-name';
  const inp = el('input'); inp.id = 'sp-name'; inp.type = 'text'; inp.maxLength = 60; inp.autocomplete = 'off'; inp.placeholder = 'Name, for example Growth';
  const openBtn = el('button', 'btn', 'Open a space'); openBtn.type = 'submit';
  form.append(lab, inp, openBtn);
  const msg = el('p', 'msg', ''); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite'); msg.hidden = true;
  const shownBar = el('div', 'sp-shown');
  const divLab = el('label', 'sp-divs'); const divChk = el('input'); divChk.type = 'checkbox'; divChk.id = 'sp-show-dividers';
  divLab.htmlFor = divChk.id; divLab.append(divChk, document.createTextNode(' Show dividers'));
  const divNote = el('span', 'hint', '');
  const hiddenBox = el('div', 'sp-hidden'); hiddenBox.hidden = true;
  shownBar.append(divLab, divNote, hiddenBox);
  divChk.addEventListener('change', async () => {
    const want = divChk.checked; divChk.disabled = true;
    const r = await post('/api/view', { showDividers: want });
    divChk.disabled = false;
    if (r && r.ok) { viewInfo = r; say(want ? 'Dividers are shown.' : 'Dividers are left out.'); } else { divChk.checked = !want; say(errText(r), true); }
    poll();
  });
  const list = el('ul', 'sp-list');
  const empty = el('p', 'none-note', 'No spaces yet. Name one above and press "Open a space".');
  sec.append(head, form, msg, shownBar, list, empty);
  anchor.prepend(sec);

  let model = null, armed = false, viewInfo = null;
  const open = new Map();
  const closing = new Map();
  const say = (t, bad) => { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'msg' + (bad ? ' bad' : ''); };
  const errText = r => (r && r.error && r.error.message) || 'That did not work.';

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const label = inp.value.trim();
    if (!label) { say('Give the space a name first.', true); inp.focus(); return; }
    if (!armed) { say('Locked. Turn on Armed (top right) to open a space.', true); return; }
    openBtn.disabled = true; say('Opening "' + label + '"...');
    const r = await run('workspace.create', { label });
    openBtn.disabled = false;
    if (r && r.ok) { inp.value = ''; say('Opened "' + label + '". It shows up in herdr and in Ghostty.'); poll(); } else say(errText(r), true);
  });

  const counts = ws => { const c = {}; for (const t of ws.tabs || []) for (const p of t.panes || []) { const s = STATUS(p.status); if (p.agent) c[s] = (c[s] || 0) + 1; } return c; };
  const busiest = ws => { let best = null, rank = 99; for (const t of ws.tabs || []) for (const p of t.panes || []) { const r = ORDER.indexOf(STATUS(p.status)) + (p.agent ? 0 : 10); if (r < rank) { rank = r; best = p; } } return best; };
  const sumText = c => { const parts = ORDER.filter(k => c[k]).map(k => c[k] + ' ' + WORD[k]); return parts.length ? parts.join(', ') : 'no agents'; };

  async function readPane(ws) {
    const p = busiest(ws); const st = open.get(ws.id); if (!p || !st) return;
    const r = await run('pane.read', { pane_id: p.id, lines: 14 });
    if (!open.has(ws.id)) return;
    let t;
    if (r && r.ok) { const x = r.result; t = typeof x === 'string' ? x : (x && (x.text || x.read?.text)) || ''; }
    else t = errText(r);
    st.text = String(t).split('\n').map(l => l.replace(/\s+$/, '')).filter((l, i, a) => l || (a[i - 1])).slice(-14).join('\n').slice(0, 4000) || '(nothing printed yet)';
    st.pane = p.id; paint();
  }

  function card(ws) {
    const li = el('li', 'sp-card'); li.dataset.id = ws.id;
    const status = STATUS(ws.status), c = counts(ws);
    const top = el('div', 'sp-top');
    const dot = el('span', 'st ' + status); dot.setAttribute('aria-hidden', 'true');
    const name = el('h3', 'sp-name', /^[\s\-\u2013\u2014_=.~*]{3,}$/.test(ws.label || '') ? '(divider)' : (ws.label || ws.id));
    const meta = el('span', 'sp-meta', (ws.tabCount || 0) + (ws.tabCount === 1 ? ' tab' : ' tabs') + ' · ' + (ws.paneCount || 0) + (ws.paneCount === 1 ? ' pane' : ' panes') + ' · ' + sumText(c));
    top.append(dot, name, meta);
    const acts = el('div', 'sp-acts');
    const isOpen = open.has(ws.id);
    const look = el('button', 'btn ghost', isOpen ? 'Hide' : 'Look inside'); look.type = 'button'; look.setAttribute('aria-expanded', String(isOpen));
    look.addEventListener('click', () => { if (open.has(ws.id)) { clearInterval(open.get(ws.id).timer); open.delete(ws.id); paint(); } else { const st = { text: 'Reading...', timer: null }; st.timer = setInterval(() => { const w = (model.workspaces || []).find(x => x.id === ws.id); if (w) readPane(w); }, 3000); open.set(ws.id, st); paint(); readPane(ws); } });
    const closeB = el('button', 'btn ghost danger-btn', 'Close space'); closeB.type = 'button';
    closeB.addEventListener('click', () => { closing.set(ws.id, true); paint(); });
    const hideB = el('button', 'btn ghost', 'Hide from Command Center'); hideB.type = 'button';
    hideB.title = 'Only hides it here. The space stays in herdr and Ghostty.';
    hideB.addEventListener('click', async () => {
      const r = await post('/api/view', { hide: ws.label || '' });
      if (r && r.ok) { viewInfo = r; say('Hid "' + (ws.label || ws.id) + '" from Command Center. It is still in herdr. Use "Show again" below to bring it back.'); poll(); } else say(errText(r), true);
    });
    hideB.disabled = !(ws.label || '').trim();
    acts.append(look, hideB, closeB);
    li.append(top, acts);

    if (isOpen) {
      const body = el('div', 'sp-body');
      for (const t of ws.tabs || []) {
        const row = el('p', 'sp-tab');
        const d = el('span', 'st ' + STATUS(t.status)); d.setAttribute('aria-hidden', 'true');
        const agents = (t.panes || []).filter(p => p.agent).map(p => (p.name || p.agent) + ' (' + WORD[STATUS(p.status)] + ')');
        row.append(d, el('b', '', ' ' + (t.label || t.id) + ' '), document.createTextNode(agents.length ? agents.join(', ') : (t.paneCount || 0) + ' pane(s), no agent'));
        body.append(row);
      }
      const st = open.get(ws.id);
      body.append(el('p', 'hint', 'Latest output of the busiest pane' + (st.pane ? ' (' + st.pane + ')' : '') + ':'));
      const pre = el('pre', 'sp-out', st.text); pre.tabIndex = 0; pre.setAttribute('aria-label', 'Latest output of ' + (ws.label || ws.id));
      body.append(pre);
      li.append(body);
    }

    if (closing.has(ws.id)) li.append(confirmBox(ws));
    return li;
  }

  function confirmBox(ws) {
    const box = el('div', 'confirm sp-confirm');
    const c = counts(ws); const n = Object.values(c).reduce((a, b) => a + b, 0);
    const p = el('p'); const d = el('span', 'st blocked'); d.setAttribute('aria-hidden', 'true');
    p.append(d, document.createTextNode(' Closing "' + (ws.label || ws.id) + '" ends ' + (ws.paneCount || 0) + ' pane(s) and ' + n + ' agent(s) in it. This cannot be undone.'));
    const field = el('div', 'field'); const l = el('label', '', 'Type the space name to confirm'); const t = el('input'); t.type = 'text'; t.autocomplete = 'off'; t.spellcheck = false; t.id = 'sp-confirm-' + ws.id; l.htmlFor = t.id;
    field.append(l, t);
    const foreignWrap = el('label', 'sp-foreign'); foreignWrap.hidden = true; const fc = el('input'); fc.type = 'checkbox'; foreignWrap.append(fc, document.createTextNode(' This space was not made by this app. Close it anyway.'));
    const row = el('div', 'inline');
    const yes = el('button', 'btn danger-solid', 'Yes, close it'); yes.type = 'button';
    const no = el('button', 'btn ghost', 'Keep it'); no.type = 'button';
    const out = el('p', 'msg bad'); out.hidden = true; out.setAttribute('role', 'alert');
    no.addEventListener('click', () => { closing.delete(ws.id); paint(); });
    yes.addEventListener('click', async () => {
      if (!armed) { out.hidden = false; out.textContent = 'Locked. Turn on Armed first.'; return; }
      yes.disabled = true;
      const r = await run('workspace.close', { workspace_id: ws.id }, { confirm: t.value.trim(), confirmForeign: fc.checked });
      yes.disabled = false;
      if (r && r.ok) { clearInterval((open.get(ws.id) || {}).timer); open.delete(ws.id); closing.delete(ws.id); say('Closed "' + (ws.label || ws.id) + '".'); poll(); return; }
      if (r && r.error && r.error.code === 'foreign_confirm_required') foreignWrap.hidden = false;
      out.hidden = false; out.textContent = errText(r);
    });
    row.append(yes, no);
    box.append(p, field, foreignWrap, row, out);
    queueMicrotask(() => { try { t.focus(); } catch { /* gone */ } });
    return box;
  }

  function paintShown() {
    const ok = !!(viewInfo && viewInfo.supported);
    shownBar.hidden = !ok; if (!ok) return;
    divChk.checked = viewInfo.view.showDividers === true;
    const hid = viewInfo.hidden || [];
    const dividers = hid.filter(h => h.why === 'divider').length;
    divNote.textContent = dividers ? dividers + (dividers === 1 ? ' divider is left out.' : ' dividers are left out.') : '';
    const byName = hid.filter(h => h.why === 'hidden');
    const gone = (viewInfo.view.hiddenSpaces || []).filter(n => !byName.some(h => (h.label || '').trim() === n));
    const rows = [];
    const row = (name, extra) => {
      const r = el('p', 'sp-hid'); r.append(el('b', '', name), document.createTextNode(extra || ' '));
      const b = el('button', 'btn ghost', 'Show again'); b.type = 'button';
      b.setAttribute('aria-label', 'Show ' + name + ' again');
      b.addEventListener('click', async () => { const x = await post('/api/view', { show: name }); if (x && x.ok) { viewInfo = x; say('"' + name + '" is shown again.'); poll(); } else say(errText(x), true); });
      r.append(b); rows.push(r);
    };
    const seen = new Set();
    for (const h of byName) { const n = (h.label || '').trim(); if (!seen.has(n)) { seen.add(n); row(n, ' hidden from Command Center '); } }
    for (const n of gone) row(n, ' hidden, and not open in herdr right now ');
    hiddenBox.hidden = rows.length === 0;
    hiddenBox.replaceChildren(...(rows.length ? [el('p', 'hint', 'Hidden by you:'), ...rows] : []));
  }

  // Repaint only when the shown data changed, so typing in a confirm box is never wiped by a poll.
  let lastSig = '';
  function paint(force) {
    const wss = (model && model.workspaces) || [];
    const sig = JSON.stringify([wss, [...open.entries()].map(([k, v]) => [k, v.text, v.pane]), [...closing.keys()], armed, viewInfo && [viewInfo.view, viewInfo.hidden]]);
    if (!force && sig === lastSig) return;
    if (closing.size && document.activeElement && sec.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && lastSig && !force) {
      const prev = JSON.parse(lastSig)[0]; if (prev.length === wss.length) return;
    }
    lastSig = sig;
    paintShown();
    empty.hidden = wss.length > 0;
    list.replaceChildren(...wss.map(card));
    openBtn.setAttribute('aria-disabled', String(!armed));
    openBtn.title = armed ? '' : 'Turn on Armed first';
    for (const id of [...closing.keys()]) if (!wss.some(w => w.id === id)) closing.delete(id);
    for (const id of [...open.keys()]) if (!wss.some(w => w.id === id)) { clearInterval(open.get(id).timer); open.delete(id); }
    document.dispatchEvent(new CustomEvent('cc-spaces-painted'));
  }

  async function poll() {
    if (document.hidden || (moreEl && !moreEl.open)) return;
    const [s, a, v] = await Promise.all([getJson('/api/state'), getJson('/api/armed'), getJson('/api/view')]);
    if (s && s.model) model = s.model;
    if (v && v.ok) viewInfo = v;
    if (a && a.armed) armed = a.armed.armed === true;
    paint();
  }
  poll(); setInterval(poll, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  if (moreEl) moreEl.addEventListener('toggle', () => { if (moreEl.open) poll(); });
})();
