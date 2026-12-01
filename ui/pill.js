'use strict';
(function () {
  /** @type {(id:string)=>any} */
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const NS = 'http://www.w3.org/2000/svg';
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const WORD = { idle: 'Idle', listening: 'Listening', hearing: 'Hearing you', processing: 'Processing', heard: 'Heard', needsok: 'Needs your OK', blocked: 'Mic blocked', error: 'Problem' };
  const GLYPH = { idle: 'mic', listening: 'mic', hearing: 'micfill', processing: 'dash', heard: 'tick', needsok: 'tri', blocked: 'slash', error: 'tri' };
  const SPEC = {
    mic: [['rect', { x: 9.5, y: 3, width: 5, height: 10, rx: 2.5 }], ['path', { d: 'M6 11a6 6 0 0 0 12 0M12 17v3.5' }]],
    micfill: [['rect', { x: 9.5, y: 3, width: 5, height: 10, rx: 2.5, class: 'fill' }], ['path', { d: 'M6 11a6 6 0 0 0 12 0M12 17v3.5' }]],
    dash: [['circle', { cx: 12, cy: 12, r: 7.5, 'stroke-dasharray': '3.2 3.2' }]],
    tick: [['circle', { cx: 12, cy: 12, r: 8 }], ['path', { d: 'M8.4 12.2l2.6 2.6 4.6-5.2' }]],
    tri: [['path', { d: 'M12 4.2l8.2 14.3H3.8z' }], ['path', { d: 'M12 10v4M12 16.4v.1' }]],
    slash: [['rect', { x: 9.5, y: 3, width: 5, height: 10, rx: 2.5 }], ['path', { d: 'M6 11a6 6 0 0 0 12 0M12 17v3.5M4.5 4.5l15 15' }]],
  };
  const BLOCKED = {
    permission: 'macOS is blocking the microphone. Fix it in System Settings, or type in the main window.',
    speech: 'Speech recognition is not allowed for this app. Fix it in System Settings, or type in the main window.',
    no_device: 'No microphone was found. Plug one in, or type in the main window.',
    default: 'The microphone is not available. Fix it in System Settings, or type in the main window.',
  };
  const RULES = { idle: 'idle', listening: 'listening', hearing: 'hearing', processing: 'processing', heard: 'heard', needs_click: 'needsok', editing: 'heard', sent: 'idle', cancelled: 'idle', blocked: 'blocked', error: 'error' };
  const REASON = { not_authorized: 'permission', on_device_unavailable: 'speech' };
  const ACTS = new Set(['mic', 'cancel', 'edit', 'send', 'approve', 'settings', 'permission']);
  const BARS = [0.5, 0.8, 0.6, 1, 0.7, 0.55, 0.85, 0.45];

  let v = { state: 'idle', text: '', level: 0, sendAt: 0, totalMs: 0, paused: false, editing: false, note: '', flags: [], edge: 'left', reason: '', shortcut: 'Option+Space', conn: 'ok' };
  let key = '', pillEl = null, tick = null, throttle = 0;
  const q = new URLSearchParams(location.search);
  const STATIC = q.has('state');

  const num = (x, lo, hi) => (typeof x === 'number' && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null);

  function clean(d) {
    if (!d || typeof d !== 'object' || typeof d.state !== 'string' || !Object.prototype.hasOwnProperty.call(WORD, d.state)) return null;
    const out = { state: d.state };
    out.text = typeof d.text === 'string' ? d.text.slice(0, 2000) : '';
    out.level = num(d.level, 0, 1) || 0;
    out.flags = Array.isArray(d.flags) ? d.flags.filter(f => typeof f === 'string' && f && f.length <= 40).slice(0, 20) : [];
    out.paused = d.paused === true;
    out.editing = d.editing === true;
    out.note = typeof d.note === 'string' ? d.note.slice(0, 300) : '';
    out.totalMs = num(d.totalMs, 0, 3600000) || 0;
    const rem = num(d.remainingMs, 0, 3600000);
    out.sendAt = num(d.sendAt, 0, 8.64e15) || (rem !== null ? Date.now() + rem : 0);
    if (d.edge === 'left' || d.edge === 'right') out.edge = d.edge;
    if (typeof d.reason === 'string') out.reason = d.reason.slice(0, 40);
    if (typeof d.shortcut === 'string' && d.shortcut.length <= 24) out.shortcut = d.shortcut;
    return out;
  }

  const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
  function fromRules(s) {
    if (!s || typeof s !== 'object' || typeof s.state !== 'string' || !Object.prototype.hasOwnProperty.call(RULES, s.state)) return null;
    const out = { state: RULES[s.state], editing: s.state === 'editing' };
    out.text = s.state === 'processing' ? (str(s.partial, 2000) || str(s.text, 2000)) : str(s.text, 2000);
    if (s.countdown && typeof s.countdown === 'object') { out.remainingMs = s.countdown.remainingMs; out.totalMs = s.countdown.totalMs; }
    if (s.safety && typeof s.safety === 'object') {
      if (Array.isArray(s.safety.words)) out.flags = s.safety.words;
      out.note = str(s.safety.explain, 300);
    }
    if (s.state === 'blocked' && s.blocked && typeof s.blocked === 'object') { out.reason = REASON[s.blocked.reason] || 'default'; out.note = str(s.blocked.hint, 300); }
    if (s.state === 'error' && s.error && typeof s.error === 'object') out.note = str(s.error.message, 300) || 'The microphone or the recogniser stopped. Edit what was heard, or try again.';
    return out;
  }

  function svg(name) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    for (const [tag, attrs] of SPEC[name]) { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); s.append(n); }
    return s;
  }

  function flaggedText(text, flags) {
    const frag = document.createDocumentFragment();
    let re = null;
    if (flags.length) { try { re = new RegExp('(' + flags.map(f => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi'); } catch { re = null; } }
    if (!re) { frag.append(text); return frag; }
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      frag.append(text.slice(last, m.index)); frag.append(el('mark', '', m[0])); last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    return frag;
  }

  const button = (label, act, cls) => { const b = el('button', 'vp-btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.dataset.act = act; return b; };

  function remaining() { return v.sendAt ? Math.max(0, v.sendAt - Date.now()) : 0; }
  const waitMs = () => (v.sendAt ? remaining() : v.totalMs);
  function chipText() { return v.conn === 'down' ? 'Waiting for the app' : v.editing ? 'Editing' : v.paused ? 'Paused' : 'Sends in ' + Math.ceil(waitMs() / 1000) + ' s'; }
  function chipFill() { return v.totalMs ? Math.max(0, Math.min(1, waitMs() / v.totalMs)) : 1; }

  function build() {
    const st = v.state;
    const root = el('div', 'vp vp-' + v.edge + ' vs-' + st);
    root.setAttribute('role', 'group'); root.setAttribute('aria-label', 'Voice pill: ' + WORD[st] + (v.conn === 'down' ? ', not connected to the app' : ''));
    if (v.conn === 'down') { root.dataset.conn = 'down'; root.title = 'Not connected to the Command Center app. Retrying.'; }
    const down = v.conn === 'down';
    const interactive = !down && (st === 'idle' || st === 'listening' || st === 'hearing');
    const mic = el(interactive ? 'button' : 'span', 'vp-mic');
    if (interactive) { mic.type = 'button'; mic.dataset.act = 'mic'; mic.setAttribute('aria-label', (st === 'idle' ? 'Start listening' : 'Stop listening') + ' (' + v.shortcut + ')'); mic.title = (st === 'idle' ? 'Talk' : 'Stop') + ': click, or ' + v.shortcut; }
    mic.append(el('span', 'vp-ring'), svg(GLYPH[st]));
    root.append(mic);
    if (st === 'idle') return root;

    const body = el('div', 'vp-body'), head = el('div', 'vp-head');
    head.append(el('b', 'vp-word', WORD[st]));
    if (st === 'listening' || st === 'hearing') { const m = el('span', 'vp-meter'); m.setAttribute('aria-hidden', 'true'); for (let i = 0; i < BARS.length; i++) m.append(el('i')); head.append(m); }
    if (st === 'heard') {
      const c = el('span', 'cd' + (v.paused || v.editing ? ' paused' : '')); c.setAttribute('role', 'timer');
      const bar = el('span', 'cd-bar'); bar.setAttribute('aria-hidden', 'true'); bar.append(el('i'));
      c.append(bar, el('b', 'cd-text', chipText())); head.append(c);
    }
    body.append(head);
    if (st === 'hearing' || st === 'processing') body.append(el('p', 'vp-text c2', v.text));
    if (st === 'heard') body.append(el('p', 'vp-text c3', v.text));
    if (st === 'needsok') {
      const t = el('p', 'vp-text c5'); t.append(flaggedText(v.text, v.flags)); t.title = v.text; body.append(t);
      if (v.note) body.append(el('p', 'vp-note', v.note));
      body.append(el('p', 'vp-note', 'No countdown. A click is required. Saying yes does nothing.'));
    }
    if (st === 'heard' && v.editing) body.append(el('p', 'vp-note', 'Fix the words in the main window, then send.'));
    if (st === 'blocked') body.append(el('p', 'vp-note', v.note || BLOCKED[v.reason] || BLOCKED.default));
    if (st === 'error') { if (v.text) body.append(el('p', 'vp-text c2', v.text)); body.append(el('p', 'vp-note', v.note || 'Something went wrong. Try again.')); }
    const acts = el('div', 'vp-actions');
    if (st === 'heard' && v.editing) acts.append(button('Cancel', 'cancel'));
    else if (st === 'heard') acts.append(button('Cancel', 'cancel'), button('Edit', 'edit'), button('Send now', 'send', 'primary'));
    if (st === 'listening' || st === 'hearing') acts.append(button('Cancel', 'cancel'), button('Send', 'send', 'primary'));
    if (st === 'error') { if (v.text) acts.append(button('Edit', 'edit', 'primary')); acts.append(button('Dismiss', 'cancel')); }
    if (st === 'needsok') acts.append(button('Approve and send', 'approve', 'danger'), button('Cancel', 'cancel'), button('Edit', 'edit'));
    if (st === 'blocked') acts.append(button('Allow microphone and speech', 'permission', 'primary'), button('Open System Settings', 'settings'), button('Type instead', 'edit'));
    if (acts.children.length) body.append(down ? el('p', 'vp-note', 'Not connected to the app, so the buttons are off. They come back when it reconnects.') : acts);
    root.append(body);
    return root;
  }

  function paintLevel() {
    if (!pillEl) return;
    const on = v.state === 'listening' || v.state === 'hearing';
    const lvl = on ? v.level : 0;
    const bars = pillEl.querySelectorAll('.vp-meter i');
    bars.forEach((b, i) => b.style.setProperty('--h', Math.max(0.1, lvl * BARS[i % BARS.length]).toFixed(2)));
    const ring = pillEl.querySelector('.vp-ring');
    if (ring && !reduce) ring.style.setProperty('--lvl', (1.05 + lvl * 0.2).toFixed(2));
  }

  function paintChip() {
    if (!pillEl) return;
    const c = pillEl.querySelector('.cd'); if (!c) return;
    const t = c.querySelector('.cd-text'); const s = chipText(); if (t.textContent !== s) t.textContent = s;
    c.style.setProperty('--p', String(chipFill()));
    c.classList.toggle('paused', v.paused || v.editing);
  }

  function report() {
    if (!pillEl) return;
    const r = pillEl.getBoundingClientRect(), w = Math.ceil(r.width), h = Math.ceil(r.height);
    document.documentElement.dataset.w = String(w); document.documentElement.dataset.h = String(h); document.title = 'cc-pill ' + w + 'x' + h;
    if (window.ccPill && typeof window.ccPill.size === 'function') { try { window.ccPill.size(w, h); } catch { /* ignore */ } }
  }

  function announce(msg, loud) {
    const live = $('live'), alert = $('alert');
    if (live.setAttribute) live.setAttribute('aria-live', loud && alert ? 'off' : 'polite');
    live.textContent = msg;
    if (alert) alert.textContent = loud ? msg : '';
  }
  let want = '';
  function focusedAct() {
    const a = /** @type {HTMLElement|null} */ (document.activeElement);
    return a && a.dataset && a.dataset.act && pillEl && pillEl.dataset.state === v.state ? a.dataset.act : '';
  }
  function refocus() {
    if (!want || !pillEl) return;
    const w = want; want = '';
    const all = [...pillEl.querySelectorAll('.vp-btn'), ...pillEl.querySelectorAll('.vp-mic')];
    const b = all.find(n => n.dataset && n.dataset.act === w);
    if (b && typeof b.focus === 'function') b.focus();
  }

  function render() {
    document.documentElement.dataset.edge = v.edge;
    const k = [v.state, v.edge, v.conn, v.paused, v.editing, v.sendAt, v.totalMs, v.flags.join(','), v.reason, v.note, v.shortcut, (v.state === 'heard' || v.state === 'needsok' || v.state === 'error') ? v.text : ''].join('|');
    const changedState = !pillEl || pillEl.dataset.state !== v.state;
    if (k !== key || !pillEl) {
      key = k;
      const had = focusedAct();
      pillEl = build(); pillEl.dataset.state = v.state;
      $('slot').replaceChildren(pillEl);
      want = had;
      if (changedState) announce(WORD[v.state] + (v.state === 'needsok' || v.state === 'heard' ? ': ' + v.text.slice(0, 200) : v.state === 'error' || v.state === 'blocked' ? ': ' + (v.note || '').slice(0, 200) : ''), v.state === 'needsok' || v.state === 'error' || v.state === 'blocked');
      refocus();
      clearInterval(tick); tick = null;
      if (v.state === 'heard' && !v.paused && !v.editing && v.sendAt && !STATIC && v.conn !== 'down') tick = setInterval(paintChip, 200);
      paintChip(); paintLevel(); requestAnimationFrame(report);
      return;
    }
    const t = pillEl.querySelector('.vp-text');
    if (t && (v.state === 'hearing' || v.state === 'processing') && t.textContent !== v.text) { t.textContent = v.text; requestAnimationFrame(report); }
    paintLevel();
  }

  function apply(d) {
    const c = clean(d); if (!c) return;
    const keepEdge = v.edge, keepShortcut = v.shortcut, keepConn = v.conn;
    v = /** @type {typeof v} */ (Object.assign({ edge: keepEdge, shortcut: keepShortcut, reason: '', conn: keepConn }, c));
    if (inflight.size) for (const a of [...inflight.keys()]) release(a);
    if (v.state !== 'listening' && v.state !== 'hearing') v.level = 0;
    if (reduce && v.level && Date.now() - throttle < 250 && pillEl && pillEl.dataset.state === v.state) return;
    throttle = Date.now();
    render();
  }

  let lastRev = null;
  const revOf = s => (s && Number.isInteger(s.rev) && s.rev >= 0 && s.rev <= 1e15 ? s.rev : null);
  function onFrame(p) {
    if (!p || typeof p !== 'object') return;
    if (p.type === 'level') {
      const n = num(p.value, 0, 1);
      if (n !== null && (v.state === 'listening' || v.state === 'hearing')) { v.level = n; if (!reduce || Date.now() - throttle >= 250) { throttle = Date.now(); paintLevel(); } }
      return;
    }
    if (p.type === 'helper') return;
    if (p.type === 'state') { const r = revOf(p.state); if (r !== null) { if (lastRev !== null && r < lastRev) return; lastRev = r; } apply(fromRules(p.state)); return; }
    apply(p);
  }

  const inflight = new Map();
  function busy(a, on) {
    if (!pillEl) return;
    for (const n of [...pillEl.querySelectorAll('.vp-btn')]) if (n.dataset && n.dataset.act === a) { if (on) n.setAttribute('aria-disabled', 'true'); else n.removeAttribute('aria-disabled'); }
  }
  function release(a) { inflight.delete(a); busy(a, false); }
  function act(a) {
    if (!ACTS.has(a) || STATIC || v.conn === 'down') return;
    if (a !== 'mic') {
      const at = inflight.get(a);
      if (at && Date.now() - at < 3000) return;
      inflight.set(a, Date.now()); busy(a, true);
      if (typeof setTimeout === 'function') setTimeout(() => release(a), 3000);
    }
    if (window.ccPill && typeof window.ccPill.act === 'function') { try { window.ccPill.act(a); } catch { release(a); } return; }
    try { fetch('/api/voice/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ act: a }) }).catch(() => release(a)); } catch { release(a); }
  }
  $('slot').addEventListener('click', e => { const b = e.target.closest ? e.target.closest('[data-act]') : null; if (b) act(b.dataset.act); });

  const CLOSED = typeof EventSource === 'function' && typeof EventSource.CLOSED === 'number' ? EventSource.CLOSED : 2;
  let es = null, wait = 1000, timer = null;
  function connect() {
    timer = null;
    lastRev = null;
    es = new EventSource('/events');
    es.onopen = () => { lastRev = null; if (v.conn !== 'ok') { v.conn = 'ok'; key = ''; render(); } };
    es.addEventListener('voice', e => { let p; try { p = JSON.parse(e.data); } catch { return; } wait = 1000; if (v.conn !== 'ok') v.conn = 'ok'; onFrame(p); });
    es.onerror = () => {
      lastRev = null;
      if (v.conn !== 'down') { v.conn = 'down'; key = ''; render(); }
      if (es.readyState === CLOSED && !timer) { es.close(); timer = setTimeout(connect, wait); wait = Math.min(wait * 2, 5000); }
    };
  }

  const edge = q.get('edge'); if (edge === 'left' || edge === 'right') v.edge = edge;
  const bg = q.get('bg'); if (bg === 'light' || bg === 'dark') document.documentElement.dataset.bg = bg;
  if (STATIC) {
    const lvlDefault = { listening: 0.15, hearing: 0.6 }[q.get('state')] || 0;
    const secs = num(parseFloat(q.get('secs')), 0, 3600);
    apply({
      state: q.get('state'), text: q.get('text') || '', flags: (q.get('flags') || '').split(',').map(s => s.trim()).filter(Boolean),
      level: num(parseFloat(q.get('level')), 0, 1) ?? lvlDefault, remainingMs: secs === null ? (q.get('state') === 'heard' ? 2000 : null) : secs * 1000,
      totalMs: secs === null ? 2000 : secs * 1000, paused: q.get('paused') === '1', reason: q.get('reason') || '', edge: v.edge,
    });
    if (q.get('conn') === 'down') { v.conn = 'down'; key = ''; render(); }
    if (!pillEl) { v.state = 'idle'; render(); }
  } else {
    render();
    if (window.ccPill && typeof window.ccPill.onVoice === 'function') { try { window.ccPill.onVoice(onFrame); } catch { /* ignore */ } }
    if (typeof EventSource === 'function') connect();
  }
})();
