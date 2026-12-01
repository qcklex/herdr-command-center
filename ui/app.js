'use strict';
const bus = {
  last: {}, subs: {},
  on(name, fn) { (this.subs[name] = this.subs[name] || []).push(fn); if (this.last[name] !== undefined) { try { fn(this.last[name]); } catch { /* a listener must not break the board */ } } },
  emit(name, data, keep) { if (keep !== false) this.last[name] = data; for (const fn of this.subs[name] || []) { try { fn(data); } catch { /* a listener must not break the board */ } } },
};
(function () {
  /** @type {(id:string)=>any} */
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const setText = (e, t) => { if (e.textContent !== t) e.textContent = t; };
  const setClass = (e, c) => { if (e.className !== c) e.className = c; };
  const ORDER = ['working', 'blocked', 'done', 'idle', 'unknown'];
  const WORD = { working: 'Working', blocked: 'Blocked', done: 'Done', idle: 'Idle', unknown: 'Unknown' };
  const flash = e => { e.classList.remove('flash'); void e.offsetWidth; e.classList.add('flash'); };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  const shown = (status, hasAgent) => hasAgent ? { key: ORDER.includes(status) ? status : 'unknown', word: WORD[status] || 'Unknown' } : { key: 'unknown', word: 'No agent' };

  const sig = new Map();
  const cards = new Map();
  const tiles = new Map();
  let model = null, conn = null, appDown = false, firstPaint = true, apiVer = 0;

  function paneSquare(p) { return el('b', p.agent ? (ORDER.includes(p.status) ? p.status : 'unknown') : 'shell'); }

  function tabNote(t) {
    const agents = t.panes.filter(p => p.agent);
    if (!agents.length) return t.panes.length ? 'Shell only' : 'Empty tab';
    const names = agents.map(p => p.name || p.agent).join(', ');
    const by = {};
    for (const p of agents) by[p.status] = (by[p.status] || 0) + 1;
    const mixed = Object.keys(by).length > 1 ? ' (' + ORDER.filter(k => by[k]).map(k => by[k] + ' ' + k).join(', ') + ')' : '';
    return names + mixed;
  }

  const dashSelect = d => { try { document.dispatchEvent(new CustomEvent('cc-dash-select', { detail: d })); } catch { /* the panel is optional */ } };

  function makeTile() {
    const tile = el('li', 'tab');
    tile.tabIndex = 0;
    const open = () => { if (tile.dataset.tab) { dashSelect({ kind: 'Tab', tab_id: tile.dataset.tab, space_id: tile.dataset.ws }); bus.emit('tile', { tab: tile.dataset.tab, el: tile }, false); } };
    if (typeof tile.addEventListener === 'function') {
      tile.addEventListener('click', open);
      tile.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    }
    const top = el('div', 'tab-top');
    top.append(el('span', 'tab-name clamp3'), el('span', 'chip'));
    const st = el('div', 'tab-st');
    st.append(el('span', 'st'), el('span'));
    tile.append(top, st, el('div', 'panes'), el('small', 'clamp2'));
    return tile;
  }

  function fillTile(tile, t, wsLabel, wsId) {
    tile.dataset.tab = t.id; tile.dataset.ws = wsId;
    const hasAgent = t.panes.some(p => p.agent);
    const s = shown(t.status, hasAgent);
    setClass(tile, 'tab s-' + s.key + (t.focused ? ' focus' : ''));
    const [top, st, panes, note] = tile.children;
    setText(top.children[0], t.label); top.children[0].title = t.label;
    top.children[1].hidden = !t.focused; setText(top.children[1], 'In focus');
    setClass(st.children[0], 'st ' + s.key); setText(st.children[1], s.word);
    const sq = t.panes.slice(0, 12).map(p => (p.agent ? (ORDER.includes(p.status) ? p.status : 'unknown') : 'shell')).join(' ') + '|' + t.paneCount;
    if (panes.dataset.sig !== sq) {
      panes.dataset.sig = sq;
      panes.replaceChildren(...t.panes.slice(0, 12).map(paneSquare), el('em', '', plural(t.paneCount, 'pane')));
    }
    const n = tabNote(t);
    setText(note, n); note.title = n;
    tile.title = t.panes.map(p => p.id + (p.agent ? ' ' + (p.name || p.agent) + ' (' + p.status + ')' : ' shell') + (p.cwd ? ' ' + p.cwd : '')).join('\n');
    tile.setAttribute('aria-label', wsLabel + ', tab ' + t.label + ': ' + s.word + '. ' + plural(t.paneCount, 'pane') + '. ' + n + (t.focused ? '. In focus.' : ''));
  }

  function makeCard() {
    const root = el('article', 'panel card');
    const head = el('div', 'card-head');
    const roll = el('span', 'rollup'); roll.append(el('span', 'st'), el('span'));
    head.append(el('h2', 'clamp2'), el('span', 'wsid'), roll, el('span', 'stat'), el('span', 'chip', 'In focus'), el('span', 'chip warn', 'Last known'));
    const tabs = el('ul', 'tabs'); tabs.setAttribute('aria-label', 'Tabs');
    head.tabIndex = 0; head.setAttribute('role', 'button'); head.dataset.tip = 'Select this whole space: show its overview in the panel on the right.';
    const pickSpace = () => { if (root.dataset.ws) dashSelect({ kind: 'Space', space_id: root.dataset.ws }); };
    if (typeof head.addEventListener === 'function') { head.addEventListener('click', pickSpace); head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickSpace(); } }); }
    root.append(head, tabs);
    return root;
  }

  function fillCard(root, ws, i, stale) {
    root.dataset.ws = ws.id;
    root.style.setProperty('--c', 'var(--c' + ((i % 6) + 1) + ')');
    setClass(root, 'panel card' + (stale ? ' stale' : ''));
    const [head, tabs] = root.children;
    const [h, id, roll, stat, focus, staleChip] = head.children;
    const hasAgent = ws.tabs.some(t => t.panes.some(p => p.agent));
    const s = shown(ws.status, hasAgent);
    setText(h, ws.label); h.title = ws.label; setText(id, ws.id);
    setClass(roll.children[0], 'st ' + s.key); setText(roll.children[1], s.word);
    setText(stat, plural(ws.tabCount, 'tab') + ', ' + plural(ws.paneCount, 'pane'));
    focus.hidden = !ws.focused; staleChip.hidden = !stale;

    const want = [];
    for (const t of ws.tabs) {
      let tile = tiles.get(t.id);
      const fresh = !tile;
      if (fresh) { tile = makeTile(); tiles.set(t.id, tile); }
      const key = JSON.stringify(t);
      if (fresh || sig.get(t.id) !== key) {
        fillTile(tile, t, ws.label, ws.id);
        if (!fresh && !firstPaint) flash(tile);
        sig.set(t.id, key);
      }
      want.push(tile);
    }
    reconcile(tabs, want, ws.tabs.length ? null : 'No tabs in this workspace.');
    const key = JSON.stringify([ws.label, ws.status, ws.tabCount, ws.paneCount, ws.focused]);
    if (sig.get(ws.id) !== key) { if (sig.has(ws.id) && !firstPaint) flash(head); sig.set(ws.id, key); }
  }

  function reconcile(host, want, noneText) {
    const keep = new Set(want);
    for (const c of [...host.children]) if (!keep.has(c) && !c.classList.contains('none')) c.remove();
    let none = host.querySelector(':scope > .none');
    if (noneText) { if (!none) { none = el('li', 'none'); host.append(none); } setText(none, noneText); } else if (none) none.remove();
    want.forEach((e, i) => { if (host.children[i] !== e) host.insertBefore(e, host.children[i] || null); });
  }

  function showNotice(kind, title, body, glyph) {
    const n = $('notice');
    if (!kind) { n.hidden = true; return; }
    n.hidden = false; setClass(n, 'panel notice' + (kind === 'bad' ? ' bad' : ''));
    setClass($('notice-glyph'), 'st ' + glyph); setText($('notice-title'), title); setText($('notice-body'), body); $('notice-body').title = body;
  }

  function setLive(kind, text) {
    const live = $('live');
    setClass(live, 'live ' + kind);
    setClass(live.firstChild, 'st ' + (kind === 'on' ? 'working' : kind === 'bad' ? 'blocked' : 'unknown'));
    setText(live.lastChild, text);
  }

  function render() {
    const banner = $('banner');
    const host = $('spaces');
    if (appDown) {
      setLive('', 'Reconnecting to the app');
      banner.hidden = false; setText(banner, 'Lost the connection to the Command Center app. Showing the last known state; reconnecting by itself.');
    } else if (conn && !conn.connected) {
      setLive('bad', 'herdr not reachable');
      banner.hidden = !model;
      if (model) { setText(banner, 'Cannot reach the herdr session "' + conn.session + '" (' + (conn.error || 'no answer') + '). Showing the last known state; retrying.'); banner.title = banner.textContent; }
    } else if (conn) {
      setLive('on', 'Live'); banner.hidden = true;
    }
    const stale = appDown || !!(conn && !conn.connected);

    if (!model) {
      bus.emit('state', { model: null, conn, api: apiVer });
      host.hidden = true;
      if (appDown) showNotice('bad', 'Cannot reach the app', 'The Command Center app is not answering. This page keeps trying and will fill in by itself when it is back.', 'blocked');
      else if (conn && !conn.connected) showNotice('bad', 'herdr is not reachable', 'No herdr session "' + conn.session + '" is answering (' + (conn.error || 'no answer') + '). Start herdr, or check the session name. This page retries by itself.', 'blocked');
      else showNotice('wait', 'Waiting for the first snapshot', 'Asking herdr what is running. This takes a moment.', 'unknown');
      setText($('summary'), conn && !conn.connected ? 'No data yet.' : 'Waiting for the first snapshot.');
      return;
    }

    const m = model, c = m.counts, s = c.byStatus || {};
    document.title = (s.blocked ? '(' + s.blocked + ' blocked) ' : '') + 'herdr Command Center';
    setText($('summary'), plural(c.workspaces, 'workspace') + ', ' + plural(c.tabs, 'tab') + ', ' + plural(c.panes, 'pane') + ', ' + plural(c.agents, 'agent') + '.');
    for (const li of $('legend').children) {
      const n = s[li.dataset.s] || 0;
      setText(li.lastChild, String(n)); li.classList.toggle('zero', !n);
    }
    const metaText = 'Session "' + (conn ? conn.session : '') + '", herdr ' + (m.version || '?') + ', protocol ' + (m.protocol || '?') + '. ' + (stale ? 'Last update ' : 'Updated ') + new Date().toLocaleTimeString([], { hour12: false }) + '.';
    setText($('meta'), metaText); $('meta').title = metaText;

    if (!m.workspaces.length) {
      bus.emit('state', { model: m, conn, api: apiVer });
      host.hidden = true;
      showNotice('wait', 'No workspaces yet', 'This herdr session is running but has no workspaces. Create one in herdr and it appears here by itself.', 'idle');
      return;
    }
    showNotice(null);
    host.hidden = false;
    const want = [], live = new Set();
    m.workspaces.forEach((ws, i) => {
      let card = cards.get(ws.id);
      if (!card) { card = makeCard(); cards.set(ws.id, card); }
      fillCard(card, ws, i, stale);
      want.push(card); live.add(ws.id);
    });
    for (const [id] of cards) if (!live.has(id)) { cards.delete(id); sig.delete(id); }
    const tabIds = new Set(m.workspaces.flatMap(w => w.tabs.map(t => t.id)));
    for (const id of [...tiles.keys()]) if (!tabIds.has(id)) { tiles.delete(id); sig.delete(id); }
    reconcile(host, want, null);
    firstPaint = false;
    bus.emit('state', { model: m, conn, api: apiVer });
  }

  const CLOSED = typeof EventSource.CLOSED === 'number' ? EventSource.CLOSED : 2;
  let es = null, wait = 1000, timer = null;
  function connect() {
    timer = null;
    es = new EventSource('/events');
    es.addEventListener('state', e => {
      let p;
      try { p = JSON.parse(e.data); } catch { return;  }
      wait = 1000;
      try { model = p.model || model; conn = p.connection; apiVer = Number.isInteger(p.api) && p.api > 0 ? p.api : 0; appDown = false; render(); } catch { /* ignore a bad frame */ }
    });
    for (const name of ['voice', 'command', 'armed', 'reports', 'attachments', 'phone']) {
      es.addEventListener(name, e => { let p; try { p = JSON.parse(e.data); } catch { return; } if (p && typeof p === 'object') bus.emit(name, p, name === 'armed'); });
    }
    es.onopen = () => bus.emit('open', { at: Date.now() }, false);
    es.onerror = () => {
      appDown = true; render(); bus.emit('down', { at: Date.now() }, false);
      if (es.readyState === CLOSED && !timer && typeof setTimeout === 'function') {
        es.close();
        timer = setTimeout(connect, wait);
        wait = Math.min(wait * 2, 5000);
      }
    };
  }
  render();
  connect();
})();

(function () {
  /** @type {(id:string)=>any} */
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const setText = (e, t) => { if (e && e.textContent !== t) e.textContent = t; };
  const setClass = (e, c) => { if (e && e.className !== c) e.className = c; };
  const on = (e, type, fn) => { if (e && typeof e.addEventListener === 'function') e.addEventListener(type, fn); };
  const focus = e => { if (e && typeof e.focus === 'function') e.focus(); };
  const later = (fn, ms) => (typeof setTimeout === 'function' ? setTimeout(fn, ms) : null);
  const walk = (e, fn) => { fn(e); for (const c of e.children || []) walk(c, fn); };
  const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
  const num = (x, lo, hi) => (typeof x === 'number' && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null);
  const pressed = (e, v) => e.setAttribute('aria-pressed', v ? 'true' : 'false');
  const disabled = (e, v) => e.setAttribute('aria-disabled', v ? 'true' : 'false');
  const isOff = e => e.attrs ? e.attrs['aria-disabled'] === 'true' : e.getAttribute('aria-disabled') === 'true';
  const clock = t => { try { return new Date(t).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

  const canFetch = typeof fetch === 'function';
  async function call(method, path, body) {
    if (!canFetch) return { missing: true };
    let r;
    try {
      r = await fetch(path, { method, headers: method === 'POST' || body !== undefined ? { 'content-type': 'application/json' } : {}, body: body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
    } catch { return { down: true }; }
    let j = null;
    const ct = (r.headers && typeof r.headers.get === 'function' && r.headers.get('content-type')) || '';
    if (/json/i.test(ct)) { try { j = await r.json(); } catch { j = null; } }
    if (!j && (r.status === 404 || r.status === 405)) return { missing: true, status: r.status };
    return { status: r.status, ok: !!r.ok && !(j && j.ok === false), json: j };
  }
  function errText(r) {
    if (r.down) return 'Lost the connection to the app.';
    if (r.missing) return 'Not connected yet: the app does not have this part.';
    const e = r.json && r.json.error;
    if (!e) return r.status === 401 || r.status === 403 ? 'The app refused this page. Reload it from the app.' : 'The app did not answer as expected.';
    const m = str(e.message, 300);
    switch (e.code) {
      case 'not_armed': return 'Locked. Turn on Armed first.';
      case 'bad_origin': case 'bad_host': case 'unauthorized': return 'The app refused this page. Reload it from the app.';
      case 'no_model': return 'herdr has not answered yet. Try again in a moment.';
      case 'unknown_target': return 'That is no longer in the session.';
      case 'already_sent': return 'Already sent.';
      case 'rate_limited': return 'Too many requests. Wait a moment.';
      case 'not_supported': return 'Not supported in this build.';
      default: return m || 'It did not work.';
    }
  }
  function say(box, text, bad) {
    if (!box) return;
    if (!text) { box.hidden = true; return; }
    box.hidden = false; setClass(box, 'msg' + (bad ? ' bad' : '')); setText(box, text);
  }

  const F = { state: 'unknown', f: {}, maxText: 8000, armedTotal: 300000 };
  let actions = new Set(), loading = false;
  const ACT = new Map(); let actVer = 0;
  const PTYPES = ['string', 'boolean', 'integer', 'number', 'string[]'];
  function cleanValues(v) {
    const out = [];
    for (const x of Array.isArray(v) ? v : []) {
      const o = typeof x === 'string' ? { value: x } : x && typeof x === 'object' ? x : null;
      if (!o || typeof o.value !== 'string' || !o.value || o.value.length > 40) continue;
      out.push({ value: o.value, label: str(o.label, 40), destructive: o.destructive === true });
      if (out.length >= 24) break;
    }
    return out;
  }
  function setActionList(list) {
    ACT.clear(); actVer++;
    for (const a of Array.isArray(list) ? list : []) {
      if (!a || typeof a !== 'object' || typeof a.name !== 'string' || !/^[a-z][a-z_]{0,20}\.[a-z][a-z_]{0,30}$/.test(a.name)) continue;
      const params = [];
      for (const q of Array.isArray(a.params) ? a.params : []) {
        if (!q || typeof q !== 'object' || typeof q.name !== 'string' || !/^[a-z][a-z_]{0,40}$/.test(q.name)) continue;
        params.push({ name: q.name, type: PTYPES.includes(q.type) ? q.type : 'other', required: q.required === true, label: str(q.label, 60), values: cleanValues(q.values || q.enum), def: q.default === undefined ? undefined : q.default, max: num(q.maxLength, 1, 1e6) });
      }
      ACT.set(a.name, { name: a.name, label: str(a.label, 80) || a.name, group: str(a.group, 20), params, destructive: a.destructive === true, needsConfirm: a.needsConfirm === true, write: !(a.write === false || a.readOnly === true), notes: str(a.notes, 200), destructiveKeys: (Array.isArray(a.destructiveKeys) ? a.destructiveKeys : []).filter(k => typeof k === 'string').slice(0, 20) });
    }
    actions = new Set(ACT.keys());
    if (typeof renderSys === 'function') renderSys();
  }

  const KINDS = ['do', 'ask', 'remember'];
  const STATUS = ['queued', 'seen', 'needs_ok', 'sent', 'done', 'not_done', 'todo'];
  const STEP_KEYS = ['secretary', 'space', 'tab', 'orchestrator', 'agent'];
  const STEP_STATES = ['done', 'now', 'todo', 'bypassed', 'stop'];
  const VOICE_STATES = ['idle', 'listening', 'hearing', 'processing', 'heard', 'needs_click', 'editing', 'sent', 'cancelled', 'blocked', 'error'];

  function cleanVoice(s) {
    if (!s || typeof s !== 'object' || !VOICE_STATES.includes(s.state)) return null;
    const out = { state: s.state, rev: Number.isInteger(s.rev) && s.rev >= 0 && s.rev <= 1e15 ? s.rev : null, id: num(s.id, 0, 1e12) || 0, text: str(s.text, 8000), partial: str(s.partial, 8000), kind: KINDS.includes(s.kind) ? s.kind : null, kindSource: s.kindSource === 'user' ? 'user' : 'guess', edited: s.edited === true, safety: null, countdown: null, error: null, blocked: null };
    if (s.safety && typeof s.safety === 'object') out.safety = { categories: Array.isArray(s.safety.categories) ? s.safety.categories.filter(x => typeof x === 'string').slice(0, 12).map(x => x.slice(0, 40)) : [], explain: str(s.safety.explain, 400), words: Array.isArray(s.safety.words) ? s.safety.words.filter(x => typeof x === 'string' && x && x.length <= 40).slice(0, 20) : [] };
    if (s.countdown && typeof s.countdown === 'object') { const t = num(s.countdown.totalMs, 0, 3600000), r = num(s.countdown.remainingMs, 0, 3600000); if (t !== null && r !== null) out.countdown = { totalMs: t, remainingMs: r }; }
    if (s.error && typeof s.error === 'object') out.error = { code: str(s.error.code, 60), message: str(s.error.message, 300) };
    if (s.blocked && typeof s.blocked === 'object') out.blocked = { reason: str(s.blocked.reason, 80), hint: str(s.blocked.hint, 300) };
    return out;
  }

  function cleanCommand(c) {
    if (!c || typeof c !== 'object') return null;
    const id = Number.isInteger(c.id) && c.id > 0 && c.id < 1e12 ? c.id : null;
    if (id === null || !STATUS.includes(c.status)) return null;
    const out = { id, text: str(c.text, 8000), heard: typeof c.heard === 'string' ? c.heard.slice(0, 8000) : null, via: c.via === 'voice' ? 'voice' : 'typed', kind: KINDS.includes(c.kind) ? c.kind : 'do', status: c.status, createdAt: num(c.createdAt, 0, 8.64e15) || 0, reason: typeof c.reason === 'string' ? c.reason.slice(0, 600) : null, reply: typeof c.reply === 'string' ? c.reply.slice(0, 4000) : null, edited: c.edited === true, rating: ['right', 'wrong', 'misheard'].includes(c.rating) ? c.rating : null, steps: [], target: { scope: 'any', label: '' }, routedTo: null, safety: { categories: [], explain: '' } };
    if (c.target && typeof c.target === 'object') { const sc = ['any', 'workspace', 'tab', 'pane'].includes(c.target.scope) ? c.target.scope : 'any'; out.target = { scope: sc, label: str(c.target.label, 80) || str(c.target.workspace_id || c.target.tab_id || c.target.pane_id, 60) }; }
    if (c.routedTo && typeof c.routedTo === 'object' && typeof c.routedTo.pane_id === 'string') out.routedTo = { pane_id: c.routedTo.pane_id.slice(0, 60), name: str(c.routedTo.name, 80) };
    if (c.safety && typeof c.safety === 'object') out.safety = { categories: [], explain: str(c.safety.explain, 400) };
    if (Array.isArray(c.candidates)) out.candidates = cleanCandidates(c.candidates);
    if (Array.isArray(c.files)) out.files = c.files.filter(f => f && typeof f === 'object' && typeof f.name === 'string' && f.name).slice(0, 10).map(f => f.name.slice(0, 120));
    if (Array.isArray(c.steps) && c.steps.length === 5 && c.steps.every((s, i) => s && typeof s === 'object' && s.key === STEP_KEYS[i] && STEP_STATES.includes(s.state))) out.steps = c.steps.map(s => ({ key: s.key, state: s.state, note: str(s.note, 120) }));
    return out;
  }

  let model = null;
  let vs = { state: 'idle', id: 0, text: '', partial: '', kind: null, kindSource: 'guess', edited: false, safety: null, countdown: null, error: null, blocked: null };
  let level = 0, cd = null, cdTimer = null, lastTextId = -1, lastSentId = -1;
  let lastRev = null;
  const cmds = new Map();
  const rows = new Map();
  let armed = { on: false, until: 0 };
  let armTimer = null;
  const settings = { language: 'system', onDevice: true, shortcut: 'Option+Space' };

  const mic = $('mic'), heard = $('heard');
  const VW = {
    idle: ['Idle', 'idle'], listening: ['Listening', 'working'], hearing: ['Hearing you', 'hearing'], processing: ['Processing', 'unknown'], heard: ['Heard', 'done'],
    needs_click: ['Needs your OK', 'blocked'], editing: ['Editing', 'idle'], sent: ['Sent', 'working'], cancelled: ['Cancelled', 'idle'], blocked: ['Mic blocked', 'blocked'], error: ['Problem', 'blocked'],
  };
  const MIC_STATE = { idle: 'idle', listening: 'listening', hearing: 'hearing', processing: 'processing', heard: 'heard', needs_click: 'needsok', editing: 'heard', sent: 'idle', cancelled: 'idle', blocked: 'blocked', error: 'blocked' };
  const MIC_LABEL = { idle: 'Click to talk', listening: 'Click to stop', hearing: 'Click to stop', processing: 'Working', heard: 'Click to cancel', needs_click: 'Click to cancel', editing: 'Click to talk', sent: 'Click to talk', cancelled: 'Click to talk', blocked: 'Try again', error: 'Try again' };
  const SAY = {
    idle: 'Click the mic and speak, or type below.', listening: 'Speak now. Pauses are fine. Press Send when you are done.', hearing: 'Pauses are fine. Press Send (or click the mic) when you are done. It goes at once.', processing: 'Finishing the transcript.',
    heard: 'Check it. It sends when the timer ends, or press Send now.', needs_click: 'Waiting for your click. Nothing is sent without it.', editing: 'Fix the words, then press Send.',
    sent: 'Sent. It is in the log below.', cancelled: 'Cancelled. Nothing was sent.', blocked: 'The microphone is not available.', error: 'Something went wrong.',
  };
  const KIND_WORD = { do: 'Do', ask: 'Ask', remember: 'Remember' };

  const voiceOn = () => F.state === 'ready' && F.f.voice === true;
  const textOn = () => F.state === 'ready' && F.f.voice === true;
  const pendingNow = () => ['heard', 'needs_click', 'editing'].includes(vs.state);
  let streamDown = false;
  const reconnecting = () => say($('cmd-msg'), 'Reconnecting to the app. Try again in a moment.', false);

  function kindChoice() {
    let v = 'auto';
    const fs = $('cmd-kind');
    if (fs) walk(fs, n => { if (n.tagName === 'INPUT' && n.checked) v = n.value; });
    return v;
  }
  function setKindChoice(v) { const fs = $('cmd-kind'); if (fs) walk(fs, n => { if (n.tagName === 'INPUT') n.checked = n.value === v; }); }
  function targetChoice() {
    const v = $('cmd-target').value || 'any';
    if (v === 'any') return { scope: 'any' };
    const i = v.indexOf(':');
    const scope = v.slice(0, i), id = v.slice(i + 1);
    if (scope === 'ws') return { scope: 'workspace', workspace_id: id };
    if (scope === 'tab') return { scope: 'tab', tab_id: id };
    if (scope === 'pane') return { scope: 'pane', pane_id: id };
    return { scope: 'any' };
  }

  function renderOff() {
    const box = $('cmd-off');
    const show = F.state === 'missing' || F.state === 'down';
    box.hidden = !show;
    if (show) setText($('cmd-off-body'), F.state === 'down' ? 'The app is not answering for the command parts right now. The board keeps working. This page tries again when the connection is back.' : 'The Command Center app does not have the voice and command parts yet. The board below keeps working, and this page checks again when it reconnects.');
  }

  function remainingNow() {
    if (!cd) return 0;
    return Math.max(0, cd.remaining - (Date.now() - cd.at));
  }
  function paintChip() {
    if (vs.state !== 'heard' && vs.state !== 'editing') return;
    const c = $('cd'), txt = $('cd-text');
    const editing = vs.state === 'editing';
    setText(txt, editing ? 'Editing' : cd ? 'Sends in ' + Math.ceil(remainingNow() / 1000) + ' s' : 'Waiting');
    c.style.setProperty('--p', String(cd && cd.total ? Math.max(0, Math.min(1, remainingNow() / cd.total)) : 1));
    setClass(c, 'cd' + (editing ? ' paused' : ''));
    if (vs.state === 'heard' && cd && cdTimer === null) cdTimer = later(() => { cdTimer = null; paintChip(); }, 200);
  }

  function understoodText() {
    if (!pendingNow() && vs.state !== 'sent') return 'Nothing to send yet';
    const k = vs.kind ? KIND_WORD[vs.kind] : 'Spaces Orchestrator decides';
    const t = targetChoice();
    const to = t.scope === 'any' ? 'Spaces Orchestrator decides' : $('cmd-target').value && selectedLabel();
    return k + ', ' + to;
  }
  function selectedLabel() {
    let label = '';
    walk($('cmd-target'), n => { if (n.tagName === 'OPTION' && n.value === $('cmd-target').value) label = n.textContent; });
    return label || 'chosen target';
  }

  const hiddenNow = n => { for (let x = n; x; x = x.parentNode || x.parent) if (x.hidden === true) return true; return false; };
  const active = () => (typeof document.activeElement !== 'undefined' ? document.activeElement : null);
  const inCommand = n => { for (let x = n; x; x = x.parentNode || x.parent) if (x === $('command')) return true; return false; };
  function keepFocus(before) {
    if (!before || before === document.body || !hiddenNow(before)) return;
    if (!inCommand(before)) return;
    focus(vs.state === 'needs_click' ? $('h-needsok') : vs.state === 'sent' || vs.state === 'idle' ? mic : heard);
  }

  function renderVoice() {
    const before = active();
    const st = vs.state;
    const [word, glyph] = VW[st];
    mic.dataset.state = MIC_STATE[st];
    setClass($('mic-badge-glyph'), 'st ' + glyph);
    setText($('mic-label'), MIC_LABEL[st]);
    setText($('mic-key'), settings.shortcut);
    mic.setAttribute('aria-label', MIC_LABEL[st] + ' (' + settings.shortcut + ')');
    disabled(mic, !voiceOn() || st === 'processing'); mic.dataset.off = String(!voiceOn());
    const m = $('meter'), lvl = st === 'listening' || st === 'hearing' ? level : 0;
    let i = 0; for (const b of m.children) { const wave = 0.35 + 0.65 * Math.abs(Math.sin((i + 1) * 1.7)); b.style.setProperty('--h', Math.max(0.08, lvl * wave).toFixed(2)); i++; }
    m.setAttribute('aria-valuenow', String(Math.round(lvl * 100)));
    setText($('meter-text'), st === 'listening' ? 'Listening' : st === 'hearing' ? 'Hearing you' : 'Mic is off');
    setClass($('vglyph'), 'st ' + glyph); setText($('vword'), word);
    setText($('vtext'), streamDown ? 'Reconnecting to the app. The buttons come back with the connection.' : st === 'error' && vs.error && vs.error.message ? vs.error.message : st === 'blocked' && vs.blocked && vs.blocked.hint ? vs.blocked.hint : SAY[st]);
    if (['listening', 'hearing', 'processing', 'heard', 'needs_click'].includes(st)) {
      const t = st === 'processing' ? (vs.partial || vs.text) : vs.text;
      if (heard.value !== t) heard.value = t;
      lastTextId = vs.id;
    } else if ((st === 'error' || st === 'cancelled') && vs.text && lastTextId !== vs.id) { heard.value = vs.text; lastTextId = vs.id; }
    if (st === 'sent' && lastSentId !== vs.id) {
      lastSentId = vs.id;
      if (!vs.text || heard.value.trim() === vs.text.trim()) { heard.value = ''; lastTextId = vs.id; }
      loadPrompts();
    }
    const counting = st === 'heard' || st === 'editing';
    $('hactions').hidden = !counting;
    if (counting) {
      $('b-edit').hidden = st === 'editing'; $('b-now').hidden = st === 'editing';
      for (const id of ['b-cancel', 'b-edit', 'b-now']) disabled($(id), streamDown);
      paintChip();
    }
    const sendOn = textOn();
    disabled($('b-submit'), !sendOn);
    $('typed-row').hidden = st === 'heard' || st === 'needs_click';
    setText($('b-submit'), st === 'editing' ? 'Send edited text' : 'Send');
    const bl = st === 'blocked' || st === 'error';
    $('blocked-help').hidden = !bl;
    if (bl) {
      setText($('blocked-title'), st === 'blocked' ? 'The microphone is blocked.' : 'The recogniser stopped.');
      setText($('blocked-body'), st === 'blocked' ? (vs.blocked && vs.blocked.hint) || 'Check Speech Recognition and Microphone in System Settings, Privacy and Security.' : (vs.error && vs.error.message) || 'Try again.');
      $('b-settings').hidden = st !== 'blocked'; $('b-allow').hidden = st !== 'blocked';
    }
    setText($('understood'), understoodText());
    $('changed').hidden = !(vs.kindSource === 'user' || $('cmd-target').value !== 'any');
    renderNeedsOk();
    keepFocus(before);
  }


  const PH = { items: [], enabled: null, confirm: false, timer: null };
  async function loadPrompts() {
    if (!F.f.promptHistory) { PH.enabled = false; renderPrompts(); return; }
    const r = await call('GET', '/api/prompts');
    if (r.ok && r.json && r.json.ok) { PH.enabled = r.json.enabled === true; PH.items = Array.isArray(r.json.items) ? r.json.items.map(x => ({ id: String(x.id || ''), text: String(x.text || '').slice(0, 8000), kind: KINDS.includes(x.kind) ? x.kind : null, at: Number.isFinite(x.at) ? x.at : 0 })).filter(x => x.id && x.text) : []; }
    else if (PH.enabled === null) PH.enabled = false;
    renderPrompts();
  }
  function whenText(at) {
    if (!at) return '';
    const d = new Date(at), now = new Date(), hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return d.toDateString() === now.toDateString() ? hm : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + hm;
  }
  function renderPrompts() {
    const body = $('phist-body'); if (!body) return;
    body.replaceChildren();
    setText($('phist-n'), PH.enabled === false ? 'Not switched on' : PH.items.length ? PH.items.length + (PH.items.length === 1 ? ' prompt' : ' prompts') : 'No prompts yet');
    if (PH.enabled === false) { body.append(el('p', 'none-note', 'Not switched on in this build. The prompt history needs the desktop app.')); return; }
    if (!PH.items.length) { body.append(el('p', 'none-note', 'Prompts you send appear here, newest first.')); return; }
    const ul = el('ul', 'phl');
    for (const it of PH.items) {
      const li = el('li'); const meta = el('span', 'phl-meta', whenText(it.at) + (it.kind ? ' · ' + KIND_WORD[it.kind] : ''));
      const tx = el('span', 'phl-text', it.text); tx.title = it.text;
      const again = el('button', 'btn ghost', 'Use again'); again.type = 'button'; again.setAttribute('aria-label', 'Put this prompt back in the box: ' + it.text.slice(0, 80));
      on(again, 'click', () => { heard.value = it.text; lastTextId = vs.id; focus(heard); });
      const rm = el('button', 'phl-x', '×'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove from history: ' + it.text.slice(0, 80));
      on(rm, 'click', async () => { const r = await call('POST', '/api/prompts', { act: 'remove', id: it.id }); if (r.ok) loadPrompts(); });
      li.append(meta, tx, again, rm); ul.append(li);
    }
    body.append(ul);
    const clear = el('button', 'btn ghost', PH.confirm ? 'Click again to clear all' : 'Clear history'); clear.type = 'button';
    on(clear, 'click', async () => {
      if (!PH.confirm) { PH.confirm = true; clearTimeout(PH.timer); PH.timer = setTimeout(() => { PH.confirm = false; renderPrompts(); }, 4000); renderPrompts(); return; }
      PH.confirm = false; clearTimeout(PH.timer); const r = await call('POST', '/api/prompts', { act: 'clear' }); if (r.ok) loadPrompts();
    });
    body.append(clear);
  }
  on($('phist'), 'toggle', () => { if ($('phist').open) loadPrompts(); });

  let okSig = '', okSeen = new Set();
  const HELD_SHOWN = 50;
  function renderNeedsOk() {
    const all = [];
    if (vs.state === 'needs_click') all.push({ key: 'u' + vs.id, id: vs.id, live: true, text: vs.text, why: vs.safety && vs.safety.explain, words: vs.safety ? vs.safety.words : [] });
    for (const c of cmds.values()) if (c.status === 'needs_ok' && !(vs.state === 'needs_click' && c.id === vs.id)) all.push({ key: 'c' + c.id, id: c.id, live: false, text: c.text, why: c.reason || c.safety.explain, words: [] });
    const items = all.slice(0, HELD_SHOWN), more = all.length - items.length;
    for (const it of items) if (!it.live) wantCandidates(it.id);
    const sig = JSON.stringify(items.map(x => [x.key, x.text, x.why, x.words, candSig(x.id)])) + String(more) + String(F.f.commands) + String(streamDown);
    $('needsok').hidden = !items.length;
    if (sig === okSig) return;
    okSig = sig;
    const fresh = items.filter(x => !okSeen.has(x.key));
    okSeen = new Set(items.map(x => x.key));
    if (!items.length) setText($('alert'), '');
    else if (fresh.length) {
      const msg = 'Needs your OK: ' + fresh[0].text.slice(0, 200) + '. Nothing is sent until you press Approve and send.';
      setText($('alert'), ''); later(() => setText($('alert'), msg), 50);
      const a = active(); if (a && a !== document.body && inCommand(a)) focus($('h-needsok'));
    }
    const rest = more ? [el('li', 'why', more + ' more are waiting. They show here as you answer these.')] : [];
    $('needsok-list').replaceChildren(...items.map(it => {
      const li = el('li');
      const p = el('p'); p.append(...flagged(it.text, it.words)); li.append(p);
      if (it.why) li.append(el('p', 'why', 'Why it stopped: ' + it.why));
      const pk = it.live ? null : pickGroup(cmds.get(it.id)); if (pk) li.append(pk);
      const row = el('div', 'inline');
      const ok = el('button', 'btn', 'Approve and send'); ok.type = 'button'; ok.setAttribute('aria-label', 'Approve and send: ' + it.text.slice(0, 80));
      const no = el('button', 'btn ghost', it.live ? 'Cancel' : 'Do not send'); no.type = 'button'; no.setAttribute('aria-label', (it.live ? 'Cancel: ' : 'Do not send: ') + it.text.slice(0, 80));
      if (streamDown) { disabled(ok, true); disabled(no, true); ok.title = no.title = 'Reconnecting to the app. The buttons come back with the connection.'; }
      on(ok, 'click', () => { if (isOff(ok)) reconnecting(); else if (it.live) voiceAct('approve'); else commandAct(it.id, 'approve'); });
      on(no, 'click', () => { if (isOff(no)) reconnecting(); else if (it.live) voiceAct('cancel'); else commandAct(it.id, 'cancel'); });
      row.append(ok, no);
      if (it.live) { const ed = el('button', 'btn ghost', 'Edit'); ed.type = 'button'; if (streamDown) disabled(ed, true); on(ed, 'click', () => { if (isOff(ed)) reconnecting(); else startEdit(); }); row.append(ed); }
      li.append(row);
      return li;
    }), ...rest);
  }
  function flagged(text, words) {
    const out = [];
    const ws = (words || []).filter(Boolean);
    if (!ws.length) return [text];
    const hits = [];
    let re;
    try { re = new RegExp('(?:' + [...ws].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi'); } catch { re = null; }
    if (!re) return [text];
    let m;
    while ((m = re.exec(text))) { if (!m[0]) { re.lastIndex++; continue; } hits.push([m.index, m.index + m[0].length]); }
    let at = 0;
    for (const [a, b] of hits) { if (a < at) continue; if (a > at) out.push(text.slice(at, a)); out.push(el('mark', 'flag', text.slice(a, b))); at = b; }
    if (at < text.length) out.push(text.slice(at));
    return out;
  }

  const flying = new Set();
  async function once(key, fn) {
    if (flying.has(key)) return null;
    flying.add(key);
    try { return await fn(); } finally { flying.delete(key); }
  }
  function voiceAct(act, extra) {
    if (!voiceOn()) { say($('cmd-msg'), 'Not connected yet: the app does not have the voice part.', false); return Promise.resolve(null); }
    return once('v:' + act, async () => {
      const r = await call('POST', '/api/voice/act', Object.assign({ act }, extra));
      const snap = r.json && r.json.state ? cleanVoice(r.json.state) : null;
      if (snap) applyVoice(snap, true);
      if (r.ok) say($('cmd-msg'), '');
      else say($('cmd-msg'), errText(r), true);
      return r;
    });
  }
  function startEdit() { return voiceAct('edit').then(() => focus(heard)); }
  function submitTyped() { return once('typed', submitNow); }
  async function submitNow() {
    if (!textOn()) { say($('cmd-msg'), 'Not connected yet: the app does not take typed commands yet.', false); return; }
    if (['listening', 'hearing', 'processing'].includes(vs.state)) { await voiceAct('send'); return; }
    const text = heard.value.trim();
    if (!text || /^[\p{Cf}\p{Z}\s]*$/u.test(text)) { say($('cmd-msg'), 'Type or say something first.', false); focus(heard); return; }
    if (text.length > F.maxText) { say($('cmd-msg'), 'That is longer than ' + F.maxText + ' characters.', true); return; }
    const kind = kindChoice(), target = targetChoice();
    if (vs.state === 'editing') {
      const r = await voiceAct('commit', { text });
      if (r && r.ok) { if (kind !== 'auto') await voiceAct('kind', { kind }); if (target.scope !== 'any') await voiceAct('target', { target }); }
      return;
    }
    const body = { text }; if (kind !== 'auto') body.kind = kind; if (target.scope !== 'any') body.target = target;
    const r = await call('POST', '/api/command', body);
    const snap = r.json && r.json.state ? cleanVoice(r.json.state) : null;
    if (snap) applyVoice(snap, true);
    say($('cmd-msg'), r.ok ? '' : errText(r), !r.ok);
  }
  function commandAct(id, what, body) {
    return once('c:' + id + ':' + what, async () => {
      const r = await call('POST', '/api/command/' + id + '/' + what, body);
      if (r.json && r.json.command) upsert(cleanCommand(r.json.command));
      say($('cmd-msg'), r.ok ? '' : errText(r), !r.ok);
      return r;
    });
  }

  // `answer` is true for the snapshot inside the reply to a POST. The stream is in order; a reply can be late, so a reply about an
  // older utterance than the one on screen is dropped (it must not bring the old words and the old Approve panel back).
  function applyVoice(snap, answer) {
    if (snap.rev !== null && snap.rev !== undefined) { if (lastRev !== null && snap.rev < lastRev) return; lastRev = snap.rev; }
    if (answer && snap.id > 0 && vs.id > 0 && snap.id < vs.id) return;
    vs = snap;
    if (snap.countdown) cd = { at: Date.now(), remaining: snap.countdown.remainingMs, total: snap.countdown.totalMs };
    else if (snap.state !== 'heard') cd = null;
    if (snap.state !== 'listening' && snap.state !== 'hearing') level = 0;
    if (snap.state !== 'heard' && cdTimer !== null && typeof clearTimeout === 'function') { clearTimeout(cdTimer); cdTimer = null; }
    if (snap.state === 'idle' || snap.state === 'listening') setKindChoice('auto');
    renderVoice();
  }

  const HOLD_MS = 350, MIN_HOLD = 900;
  let holdTimer = null, held = 0, swallow = false;
  const idleish = () => ['idle', 'sent', 'cancelled', 'editing'].includes(vs.state);
  on(mic, 'pointerdown', e => {
    if (e && e.button > 0) return;
    if (isOff(mic) || !idleish()) return;
    holdTimer = later(() => { holdTimer = null; held = Date.now(); mic.dataset.held = 'true'; voiceAct('mic'); }, HOLD_MS);
  });
  function endHold() {
    if (holdTimer !== null) { if (typeof clearTimeout === 'function') clearTimeout(holdTimer); holdTimer = null; return; }
    if (!held) return;
    const long = Date.now() - held >= MIN_HOLD;
    held = 0; delete mic.dataset.held; swallow = true; later(() => { swallow = false; }, 80);
    if (long && (vs.state === 'listening' || vs.state === 'hearing')) voiceAct('mic');
  }
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) on(mic, t, endHold);
  on(mic, 'click', () => { if (swallow) { swallow = false; return; } if (isOff(mic)) { say($('cmd-msg'), voiceOn() ? 'Still working on the last words.' : 'Not connected yet: the app does not have the voice part.', false); return; } voiceAct('mic'); });
  on($('b-submit'), 'click', () => { if (isOff($('b-submit'))) { say($('cmd-msg'), 'Not connected yet: the app does not take typed commands yet.', false); return; } submitTyped(); });
  on($('b-cancel'), 'click', () => { if (isOff($('b-cancel'))) reconnecting(); else voiceAct('cancel'); });
  on($('b-edit'), 'click', () => { if (isOff($('b-edit'))) reconnecting(); else startEdit(); });
  on($('b-now'), 'click', () => { if (isOff($('b-now'))) reconnecting(); else voiceAct('send'); });
  on($('b-settings'), 'click', () => voiceAct('settings'));
  on($('b-allow'), 'click', () => { say($('cmd-msg'), 'macOS will ask for the microphone, and for Speech Recognition if this Mac needs it. Answer Allow.', false); voiceAct('permission'); });
  on($('cmd-recheck'), 'click', () => loadFeatures(true));
  on(heard, 'input', () => { if (vs.state === 'heard' || vs.state === 'needs_click') voiceAct('edit'); });
  on(heard, 'keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (vs.state === 'heard') { if (!streamDown) voiceAct('send'); }
      else if (vs.state === 'needs_click') say($('cmd-msg'), 'It needs a click on Approve and send. The keyboard shortcut does not approve.', false);
      else if (!isOff($('b-submit'))) submitTyped();
    }
    else if (e.key === 'Escape' && pendingNow()) { e.preventDefault(); voiceAct('cancel'); }
  });
  on($('cmd-kind'), 'change', e => { const v = e && e.target && e.target.value; if (!['auto', 'do', 'ask', 'remember'].includes(v)) return; if (pendingNow()) voiceAct('kind', { kind: v }); renderVoice(); });
  on($('cmd-target'), 'change', () => { if (pendingNow()) voiceAct('target', { target: targetChoice() }); pushChosen(true); renderVoice(); });
  let chosenAt = 0;
  function pushChosen(force) {
    if (!F.f.chosenTarget) return;
    const t = targetChoice();
    if (t.scope === 'any') { if (chosenAt) { chosenAt = 0; call('POST', '/api/command/target', { target: null }); } return; }
    if (!force && Date.now() - chosenAt < 15000) return;
    chosenAt = Date.now();
    const label = selectedLabel().slice(0, 80);
    call('POST', '/api/command/target', { target: label && !/[\u0000-\u001f\u007f]/.test(label) ? Object.assign({}, t, { label }) : t });
  }
  if (typeof setInterval === 'function') setInterval(() => pushChosen(false), 20000);
  on($('details'), 'toggle', () => { if ($('details').open && vs.state === 'heard') voiceAct('edit'); });

  on($('lang'), 'change', async () => {
    const r = await call('POST', '/api/voice/settings', { language: $('lang').value });
    if (r.ok && r.json && r.json.voiceSettings) readSettings(r.json.voiceSettings); else { say($('cmd-msg'), errText(r), true); $('lang').value = settings.language; }
  });
  on($('ondevice'), 'click', async () => {
    const next = !settings.onDevice;
    const r = await call('POST', '/api/voice/settings', { onDevice: next });
    if (r.ok && r.json && r.json.voiceSettings) readSettings(r.json.voiceSettings); else say($('cmd-msg'), errText(r), true);
  });
  function readSettings(s) {
    if (!s || typeof s !== 'object') return;
    if (typeof s.language === 'string' && /^(system|[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2})$/.test(s.language)) settings.language = s.language;
    if (typeof s.onDevice === 'boolean') settings.onDevice = s.onDevice;
    if (typeof s.shortcut === 'string' && s.shortcut.length <= 24) settings.shortcut = s.shortcut;
    paintSettings(); renderVoice();
  }
  function paintSettings() {
    $('lang').value = settings.language;
    $('ondevice').setAttribute('aria-checked', String(settings.onDevice));
    setText($('ondevice-text'), 'On this Mac: ' + (settings.onDevice ? 'on' : 'off'));
    setText($('sc-key'), settings.shortcut);
    const off = !(F.state === 'ready' && F.f.voice);
    disabled($('ondevice'), off); $('lang').disabled = off;
  }

  let targetSig = '', mapPickText = '';
  if (typeof document.addEventListener === 'function') document.addEventListener('cc-map-pick', (/** @type {CustomEvent} */ e) => { const t = e && e.detail && typeof e.detail.text === 'string' ? e.detail.text.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) : ''; if (t === mapPickText) return; mapPickText = t; targetSig = ''; renderTargets(model); });
  function renderTargets(m) {
    const sel = $('cmd-target');
    const sig = m ? JSON.stringify(m.workspaces.map(w => [w.id, w.label, w.tabs.map(t => [t.id, t.label, t.panes.filter(p => p.agent).map(p => [p.id, p.name || p.agent])])])) : '';
    const sigAll = sig + '|' + mapPickText;
    if (sigAll === targetSig) return;
    targetSig = sigAll;
    const keep = sel.value || 'any';
    const opts = [Object.assign(el('option', '', mapPickText ? 'Selected on the map: ' + mapPickText + ' (pick another here to override)' : 'Spaces Orchestrator decides (recommended)'), { value: 'any' })];
    for (const w of (m ? m.workspaces : [])) {
      const g = el('optgroup'); g.label = w.label + ' (' + w.id + ')';
      g.append(Object.assign(el('option', '', 'Whole space'), { value: 'ws:' + w.id }));
      for (const t of w.tabs) {
        g.append(Object.assign(el('option', '', 'Tab: ' + t.label + ' (its orchestrator)'), { value: 'tab:' + t.id }));
        for (const p of t.panes) if (p.agent) g.append(Object.assign(el('option', '', 'Agent: ' + (p.name || p.agent) + ' (' + p.id + ')'), { value: 'pane:' + p.id }));
      }
      opts.push(g);
    }
    sel.replaceChildren(...opts);
    let found = false; walk(sel, n => { if (n.tagName === 'OPTION' && n.value === keep) found = true; });
    sel.value = found ? keep : 'any';
    pushChosen(true);
  }

  const PILL = { queued: ['queued', 'idle', 'Queued'], seen: ['seen', 'seen', 'Seen'], needs_ok: ['needsok', 'blocked', 'Needs your OK'], sent: ['sent', 'working', 'Sent'], done: ['done', 'cmddone', 'Done'], not_done: ['declined', 'failed', 'Not done'], todo: ['todo', 'todo', 'To-do'] };
  const STEP_GLYPH = { done: 'done', now: 'working', todo: 'idle', bypassed: 'unknown', stop: 'blocked' };
  const STEP_WORD = { secretary: 'Spaces Orchestrator', space: 'Space', tab: 'Tab', orchestrator: 'Orchestrator', agent: 'Agent' };

  const SAID = { sent: 'Sent', done: 'Done', not_done: 'Not done' };
  function upsert(c) {
    if (!c) return;
    const old = cmds.get(c.id);
    cmds.set(c.id, c); if (c.status !== 'needs_ok') cand.delete(c.id); else takeCandidates(c); renderLog(); renderNeedsOk();
    if (SAID[c.status] && (!old || old.status !== c.status) && (old || c.status !== 'done')) setText($('log-live'), 'Command ' + SAID[c.status].toLowerCase() + ': ' + c.text.slice(0, 80));
  }
  function setCommands(list) { cmds.clear(); for (const c of list) { const k = cleanCommand(c); if (k) { cmds.set(k.id, k); if (k.status === 'needs_ok') takeCandidates(k); } } renderLog(); renderNeedsOk(); }
  function targetWord(c) {
    if (c.target.scope === 'any') return 'Spaces Orchestrator decides';
    return c.target.label || c.target.scope;
  }
  const btn = (label, cls, fn, key) => { const b = el('button', 'btn ghost' + (cls ? ' ' + cls : ''), label); b.type = 'button'; if (key) b.dataset.k = key; on(b, 'click', () => { if (!isOff(b)) fn(); }); return b; };

  function buildRow(c) {
    const li = el('li', 'cmdrow');
    const head = el('div', 'cmdrow-head');
    const [pcls, glyph, word] = PILL[c.status];
    const pill = el('span', 'pill ' + pcls); pill.append(Object.assign(el('span', 'st ' + glyph), {}), word); pill.children[0].setAttribute('aria-hidden', 'true');
    head.append(pill);
    if (c.via === 'voice') { const v = el('span', 'vchip'); const g = el('span', 'st seen'); g.setAttribute('aria-hidden', 'true'); v.append(g, 'Voice'); head.append(v); }
    head.append(el('span', 'meta', KIND_WORD[c.kind] + ' to ' + targetWord(c) + (c.createdAt ? ' · ' + clock(c.createdAt) : '')));
    li.append(head, el('p', 'cmdrow-text', c.text));
    if (c.heard && c.heard !== c.text) li.append(el('p', 'heardline', 'I heard: "' + c.heard + '"'));
    if (c.files && c.files.length) li.append(el('p', 'heardline filesline', 'Attached: ' + c.files.join(', ')));
    if (c.steps.length === 5) {
      const ol = el('ol', 'chain'); ol.setAttribute('aria-label', 'Route of this command');
      for (const s of c.steps) {
        const st = el('li', 'step ' + s.state), g = el('span', 'st ' + STEP_GLYPH[s.state]); g.setAttribute('aria-hidden', 'true');
        st.append(g, el('b', '', STEP_WORD[s.key]), el('small', '', s.note));
        ol.append(st);
      }
      li.append(ol);
    }
    if (c.status === 'needs_ok') {
      const box = el('div', 'ask-ok'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Your decision');
      box.append(el('p', '', 'Why it stopped: ' + (c.reason || c.safety.explain || 'it is on the safety list.')));
      const pk = pickGroup(c); if (pk) box.append(pk);
      const a = el('button', 'btn', 'Approve and send'); a.type = 'button'; on(a, 'click', () => commandAct(c.id, 'approve')); a.dataset.k = 'approve'; a.setAttribute('aria-label', 'Approve and send: ' + c.text.slice(0, 80));
      const dn = btn('Do not send', '', () => commandAct(c.id, 'cancel'), 'decline'); dn.setAttribute('aria-label', 'Do not send: ' + c.text.slice(0, 80));
      box.append(a, dn);
      li.append(box);
    } else if (c.status === 'not_done' && c.reason) li.append(el('p', 'why', 'Why not done: ' + c.reason));
    if (c.reply) { const pre = el('pre', 'reply', c.reply); pre.tabIndex = 0; pre.setAttribute('aria-label', 'Reply, last lines'); li.append(pre); }
    const route = el('div', 'route'); route.setAttribute('role', 'group');
    if (c.routedTo) {
      route.setAttribute('aria-label', 'Was this the right agent?');
      route.append(el('span', '', 'Routed to ' + (c.routedTo.name || c.routedTo.pane_id) + ' (' + c.routedTo.pane_id + ')'));
      const mis = c.rating === 'misheard';
      const right = btn('Right agent', 'ok', () => rate(c, 'right'), 'right'), wrong = btn('Wrong agent', 'no', () => rate(c, 'wrong'), 'wrong');
      pressed(right, c.rating === 'right'); pressed(wrong, c.rating === 'wrong');
      if (mis) { disabled(right, true); disabled(wrong, true); }
      route.append(right, wrong);
      if (c.reply) route.append(btn('Copy reply', '', () => copy(c.reply), 'copy'));
      const m = btn('Misheard', 'warn', () => rate(c, 'misheard'), 'mis'); pressed(m, mis); route.append(m);
    }
    if (c.routedTo && (c.status === 'not_done' || c.status === 'sent')) route.append(btn('Open pane ' + c.routedTo.pane_id, '', () => openPane(c.routedTo.pane_id), 'open'));
    if (c.status === 'todo') { route.setAttribute('aria-label', 'To-do'); route.append(el('span', '', 'Kept in this log. Nothing is sent to an agent.')); }
    if (F.f.todoActions && (c.status === 'todo' || c.status === 'done' || c.status === 'not_done')) {
      if (c.status === 'todo') route.append(btn('Mark done', '', () => commandAct(c.id, 'done'), 'tdone'));
      route.append(btn('Remove', '', () => commandAct(c.id, 'remove'), 'remove'));
    }
    if (route.children.length) li.append(route);
    if (c.rating === 'misheard') {
      const note = el('p', 'mis-note', 'Not counted in routing accuracy: the text was wrong, not the route. ');
      note.append(btn('Edit and send again', '', () => { heard.value = c.text; focus(heard); }, 'again'));
      li.append(note);
    }
    return li;
  }
  function rate(c, r) { commandAct(c.id, 'rate', { rating: c.rating === r ? null : r }).then(x => { if (x && x.ok && F.f.accuracy) later(loadAccuracy, 300); }); }
  function copy(text) { try { if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {}); } catch { /* ignore */ } }

  function renderLog() {
    const host = $('log');
    const list = [...cmds.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id).slice(0, 50);
    const want = [], live = new Set();
    for (const c of list) {
      live.add(c.id);
      const sig = JSON.stringify(c) + '|' + String(F.f.todoActions) + '|' + candSig(c.id) + '|' + String(streamDown);
      let r = rows.get(c.id);
      if (!r || r.sig !== sig) {
        let key = null;
        if (r) { const a = /** @type {HTMLElement|null} */ (document.activeElement); if (a && a.dataset && r.root.children && contains(r.root, a)) key = a.dataset.k || null; }
        const root = buildRow(c);
        if (r && r.root.parent) r.root.parent.insertBefore(root, r.root);
        if (r) r.root.remove();
        r = { root, sig }; rows.set(c.id, r);
        if (key) walk(root, n => { if (n.dataset && n.dataset.k === key) focus(n); });
      }
      want.push(r.root);
    }
    for (const id of [...rows.keys()]) if (!live.has(id)) { rows.get(id).root.remove(); rows.delete(id); }
    want.forEach((e, i) => { if (host.children[i] !== e) host.insertBefore(e, host.children[i] || null); });
    $('log-empty').hidden = list.length > 0;
    setText($('log-empty'), F.state === 'ready' ? 'No commands yet. Speak with the pill, or type above.' : 'The command log fills in once the app has the command parts.');
  }
  function contains(root, node) { let f = false; walk(root, n => { if (n === node) f = true; }); return f; }

  function setArmed(a) {
    if (!a || typeof a !== 'object' || typeof a.armed !== 'boolean') return;
    const rem = num(a.remainingMs, 0, 3600000);
    if (a.armed && rem !== null && rem > 0) { armed = { on: true, until: Date.now() + rem }; if (num(a.totalMs, 1, 3600000)) F.armedTotal = a.totalMs; } else armed = { on: false, until: 0 };
    renderArmed();
  }
  function armedLeft() { return armed.on ? Math.max(0, armed.until - Date.now()) : 0; }
  function renderArmed() {
    const sw = $('armed');
    if (armed.on && armedLeft() <= 0) armed = { on: false, until: 0 };
    const ready = F.state === 'ready' && F.f.armed === true;
    sw.setAttribute('aria-checked', String(armed.on));
    disabled(sw, !ready);
    const left = Math.ceil(armedLeft() / 1000);
    setText($('armed-text'), !ready ? 'Armed: not connected yet' : armed.on ? 'Armed: ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ' left' : 'Armed: off');
    applyLocks();
    if (armed.on && armTimer === null) armTimer = later(() => { armTimer = null; renderArmed(); }, 1000);
  }
  on($('armed'), 'click', async () => {
    if (isOff($('armed'))) { say($('dr-msg'), 'Not connected yet: the app does not have the armed switch.', false); return; }
    const r = await call('POST', '/api/armed', { armed: !armed.on });
    if (r.ok && r.json && r.json.armed) { setArmed(r.json.armed); say($('dr-msg'), ''); } else say($('dr-msg'), errText(r), true);
  });

  const D = { open: false, tab: null, ws: null, pane: null, el: null, filled: '', confirm: null, sig: '', sel: 0 };
  const drawer = $('drawer');
  const lockables = [];
  walk(drawer, n => { if (n.dataset && n.dataset.need) lockables.push(n); });

  function findTab(id) {
    if (!model) return null;
    for (const w of model.workspaces) { const t = w.tabs.find(x => x.id === id); if (t) return { ws: w, tab: t }; }
    return null;
  }
  const lockOf = name => {
    if (F.state !== 'ready' || !F.f.actions || !actions.has(name)) return 'na';
    const s = ACT.get(name);
    return s && s.write === false ? null : !armed.on ? 'locked' : null;
  };
  const dynLock = [];
  function applyLocks() {
    for (const b of lockables.concat(dynLock)) {
      const why = D.tab ? lockOf(b.dataset.need) : 'na';
      disabled(b, !!why);
      b.title = why === 'na' ? 'Not available yet: the app does not offer this action.' : why === 'locked' ? 'Locked. Turn on Armed to use this.' : '';
    }

  }
  function guard(b) {
    const why = lockOf(b.dataset.need);
    if (!why) return true;
    say($('dr-msg'), why === 'na' ? 'Not available yet: the app does not offer this action.' : 'Locked. Turn on Armed first.', false);
    if (why === 'locked') focus($('armed'));
    return false;
  }

  const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width:1039px)') : null;
  function setModal() {
    const modal = !!(D.open && narrow && narrow.matches);
    $('scrim').hidden = !modal;
    const page = $('page'); if (page) page.inert = modal;
    drawer.setAttribute('aria-modal', modal ? 'true' : 'false');
  }
  if (narrow && typeof narrow.addEventListener === 'function') narrow.addEventListener('change', setModal);
  on($('scrim'), 'click', () => closeDrawer());

  function openDrawer(tabId, tileEl) {
    if (!findTab(tabId)) return;
    if (D.el && D.el !== tileEl) D.el.removeAttribute('aria-current');
    D.open = true; D.tab = tabId; D.el = tileEl || D.el; D.pane = null; D.filled = ''; D.confirm = null;
    if (D.el) D.el.setAttribute('aria-current', 'true');
    drawer.hidden = false; document.body.classList.add('drawer-open'); setModal();
    $('confirm').hidden = true; say($('dr-msg'), '');
    renderDrawer(true); if (D.sel === 0) readNow();
    focus($('dr-title'));
  }
  function closeDrawer() {
    if (!D.open) return;
    D.open = false; D.confirm = null; stopRead();
    drawer.hidden = true; document.body.classList.remove('drawer-open'); setModal();
    const back = D.el; if (back) back.removeAttribute('aria-current');
    D.tab = null; applyLocks(); focus(back);
  }
  function openPane(paneId) {
    if (!model) return;
    for (const w of model.workspaces) for (const t of w.tabs) if (t.panes.some(p => p.id === paneId)) { openDrawer(t.id, null); D.pane = paneId; renderDrawer(true); return; }
    say($('cmd-msg'), 'That pane is not in the session any more.', false);
  }
  const STATUS_WORD = { working: 'Working', blocked: 'Blocked', done: 'Done', idle: 'Idle', unknown: 'Unknown' };

  function renderDrawer(force) {
    if (!D.open) return;
    const hit = findTab(D.tab);
    if (!hit) {
      setText($('dr-eyebrow'), 'Tab'); setText($('dr-title'), 'This tab is gone'); setText($('dr-sub'), 'It is no longer in the herdr session.');
      $('panepick').replaceChildren(); $('pane-facts').replaceChildren(); stopRead(); applyLocks(); return;
    }
    const { ws, tab } = hit;
    setText($('dr-eyebrow'), 'Tab in ' + ws.label + ' (' + ws.id + ')');
    setText($('dr-title'), tab.label);
    const hasAgent = tab.panes.some(p => p.agent);
    const word = hasAgent ? STATUS_WORD[tab.status] || 'Unknown' : 'No agent';
    setText($('dr-sub'), word + ' · ' + tab.id + ' · ' + tab.paneCount + (tab.paneCount === 1 ? ' pane' : ' panes'));
    if (!tab.panes.some(p => p.id === D.pane)) D.pane = tab.panes.length ? tab.panes[0].id : null;
    const sig = JSON.stringify([tab.panes.map(p => [p.id, p.agent, p.name, p.status, p.cwd, p.title]), D.pane]);
    if (force || sig !== D.sig) {
      D.sig = sig;
      $('panepick').replaceChildren(...tab.panes.map(p => {
        const b = el('button', ''); b.type = 'button'; pressed(b, p.id === D.pane);
        const g = el('span', 'st ' + (p.agent ? (STATUS_WORD[p.status] ? p.status : 'unknown') : 'unknown')); g.setAttribute('aria-hidden', 'true');
        const t = el('span'); t.append(el('b', '', p.name || p.agent || 'Shell'), el('small', '', p.id + ' · ' + (p.agent ? STATUS_WORD[p.status] || 'Unknown' : 'No agent')));
        b.append(g, t); on(b, 'click', () => { D.pane = p.id; renderDrawer(true); });
        return b;
      }));
      const p = tab.panes.find(x => x.id === D.pane);
      const rows2 = p ? [['Pane', p.id], ['Agent', p.agent ? (p.name || p.agent) : 'None (a shell)'], ['Status', p.agent ? STATUS_WORD[p.status] || 'Unknown' : 'No agent'], ['Folder', p.cwd || 'Unknown'], ['Title', p.title || '']] : [['Pane', 'This tab has no panes.']];
      const dl = []; for (const [k, v] of rows2) { dl.push(el('dt', '', k), el('dd', '', v)); }
      $('pane-facts').replaceChildren(...dl);
    }
    setText($('lay-tab'), tab.label + ' (' + tab.id + ')'); setText($('lay-ws'), ws.label + ' (' + ws.id + ')');
    const fill = tab.id + '|' + tab.label + '|' + ws.label;
    if (D.filled !== fill) { $('rn-tab').value = tab.label; $('rn-ws').value = ws.label; D.filled = fill; }
    renderPaneTools();
    setText($('close-note'), 'Closing "' + tab.label + '" ends ' + tab.paneCount + (tab.paneCount === 1 ? ' pane' : ' panes') + ' and every agent in them. Closing the only tab of a workspace closes the workspace. This cannot be undone.');
    applyLocks();
  }

  const TABS = [['t-read', 'p-read'], ['t-prompt', 'p-prompt'], ['t-keys', 'p-keys'], ['t-layout', 'p-layout']];
  function showTab(i) {
    D.sel = i; if (i === 0) readNow(); else stopRead();
    TABS.forEach(([t, p], j) => { const b = $(t); b.setAttribute('aria-selected', String(i === j)); b.tabIndex = i === j ? 0 : -1; $(p).hidden = i !== j; });
    focus($(TABS[i][0]));
  }
  TABS.forEach(([t], i) => {
    on($(t), 'click', () => showTab(i));
    on($(t), 'keydown', e => { if (e.key === 'ArrowRight') { e.preventDefault(); showTab((i + 1) % 4); } else if (e.key === 'ArrowLeft') { e.preventDefault(); showTab((i + 3) % 4); } else if (e.key === 'Home') { e.preventDefault(); showTab(0); } else if (e.key === 'End') { e.preventDefault(); showTab(3); } });
  });
  on($('dr-close'), 'click', closeDrawer);
  if (typeof document.addEventListener === 'function') document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !D.open || pendingNow() || !$('kbd').hidden) return;
    if (D.confirm) { D.confirm = null; $('confirm').hidden = true; return; }
    const a = /** @type {HTMLElement|null} */ (document.activeElement);
    if (a && /^(TEXTAREA|INPUT)$/.test(a.tagName || '') && /** @type {HTMLInputElement} */ (a).value) { focus($('dr-title')); return; }
    closeDrawer();
  });

  async function run(name, params, extra) {
    const r = await call('POST', '/api/action/run', Object.assign({ action: name, params }, extra));
    if (r.ok) { say($('dr-msg'), 'Done.', false); return r; }
    const code = r.json && r.json.error && r.json.error.code;
    if (code === 'not_armed') { armed = { on: false, until: 0 }; renderArmed(); focus($('armed')); }
    say($('dr-msg'), errText(r), true);
    return r;
  }
  const hitNow = () => (D.tab ? findTab(D.tab) : null);
  const DO = {
    'rename-tab': () => { const h = hitNow(); if (h) run('tab.rename', { tab_id: h.tab.id, label: $('rn-tab').value }); },
    'focus-tab': () => { const h = hitNow(); if (h) run('tab.focus', { tab_id: h.tab.id }); },
    'tab-earlier': () => { const h = hitNow(); if (!h) return; const i = h.ws.tabs.findIndex(t => t.id === h.tab.id); if (i <= 0) return say($('dr-msg'), 'It is already the first tab.', false); run('tab.move', { tab_id: h.tab.id, insert_index: i - 1 }); },
    'tab-later': () => { const h = hitNow(); if (!h) return; const i = h.ws.tabs.findIndex(t => t.id === h.tab.id); if (i >= h.ws.tabs.length - 1) return say($('dr-msg'), 'It is already the last tab.', false); run('tab.move', { tab_id: h.tab.id, insert_index: i + 2 }); },
    'new-tab': async () => { const h = hitNow(); if (!h) return; const r = await run('tab.create', { workspace_id: h.ws.id, label: $('nw-tab').value }); if (r && r.ok) $('nw-tab').value = ''; },
    'rename-ws': () => { const h = hitNow(); if (h) run('workspace.rename', { workspace_id: h.ws.id, label: $('rn-ws').value }); },
    'focus-ws': () => { const h = hitNow(); if (h) run('workspace.focus', { workspace_id: h.ws.id }); },
    'close-tab': () => askClose('tab'),
    'close-ws': () => askClose('ws'),
  };
  for (const b of lockables) on(b, 'click', () => { if (!guard(b)) return; const f = DO[b.dataset.do]; if (f) f(); });

  function askConfirm(c) {
    c.foreign = false; D.confirm = c;
    setText($('confirm-detail'), c.detail);
    setText($('typed-label'), 'Type the ' + c.noun + ' id, ' + c.id + ', to confirm');
    $('typed').value = ''; $('confirm-foreign').hidden = true; setText($('confirm-yes'), c.verb); disabled($('confirm-yes'), true);
    $('confirm').hidden = false; say($('dr-msg'), ''); focus($('typed'));
    if (typeof $('confirm').scrollIntoView === 'function') $('confirm').scrollIntoView({ block: 'nearest' });
  }
  async function askClose(kind) {
    const h = hitNow(); if (!h) return;
    const name = kind === 'tab' ? 'tab.close' : 'workspace.close';
    const id = kind === 'tab' ? h.tab.id : h.ws.id, label = kind === 'tab' ? h.tab.label : h.ws.label;
    const params = kind === 'tab' ? { tab_id: id } : { workspace_id: id };
    const r = await call('POST', '/api/action/describe', { action: name, params });
    if (!r.ok) { say($('dr-msg'), errText(r), true); return; }
    const d = r.json && r.json.description;
    askConfirm({ name, params, id, label, noun: kind === 'tab' ? 'tab' : 'workspace', verb: 'Yes, close it', detail: d && typeof d.detail === 'string' ? d.detail.slice(0, 600) : 'This will close ' + label + ' (' + id + ').' });
  }
  const typedOk = c => { const v = $('typed').value; return v === c.id || (!!c.label && v === c.label); };
  on($('typed'), 'input', () => { const c = D.confirm; if (!c) return; disabled($('confirm-yes'), !typedOk(c)); });
  on($('confirm-no'), 'click', () => { D.confirm = null; $('confirm').hidden = true; });
  on($('confirm-yes'), 'click', async () => {
    const c = D.confirm; if (!c) return;
    if (isOff($('confirm-yes'))) { say($('dr-msg'), 'Type ' + c.id + ' first.', false); focus($('typed')); return; }
    const extra = { confirm: $('typed').value }; if (c.foreign) extra.confirmForeign = true;
    const r = await run(c.name, c.params, extra);
    const code = r && r.json && r.json.error && r.json.error.code;
    if (code === 'foreign_confirm_required') {
      c.foreign = true; $('confirm-foreign').hidden = false; setText($('confirm-yes'), c.verb.replace('Yes, ', '') .replace(/^./, x => x.toUpperCase()) + ' anyway'); say($('dr-msg'), 'This was not created by this app. Press the button again to go ahead anyway.', true);
    } else if (r && r.ok) { D.confirm = null; $('confirm').hidden = true; if (typeof c.after === 'function') c.after(); }
  });

  const TARGETS = ['pane_id', 'source_pane_id'];
  const SOURCE_WORDS = { visible: 'Visible screen', recent: 'Recent lines', recent_unwrapped: 'Recent, unwrapped', detection: 'What herdr detects' };
  const FALLBACK_VALUES = {
    'pane.read:source': ['visible', 'recent', 'recent_unwrapped', 'detection'], 'pane.split:direction': ['right', 'down'], 'pane.resize:direction': ['left', 'right', 'up', 'down'],
    'agent.start:kind': ['pi', 'claude', 'codex', 'gemini', 'cursor', 'devin', 'agy', 'cline', 'omp', 'mastracode', 'opencode', 'copilot', 'kimi', 'kiro', 'droid', 'amp', 'grok', 'hermes', 'kilo', 'qodercli', 'qwen', 'letta', 'maki', 'muse'],
    'pane.swap:direction': ['left', 'right', 'up', 'down'], 'pane.zoom:mode': ['toggle', 'on', 'off'], 'pane.move:destination': ['tab', 'new_tab', 'new_workspace'], 'pane.move:split': ['right', 'down'],
  };
  const KEY_FALLBACK = [['enter', 'Enter'], ['esc', 'Esc'], ['tab', 'Tab'], ['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right'], ['backspace', 'Backspace'], ['ctrl+c', 'Ctrl+C']];
  const MAX_KEYS = 16;
  const ENTER_PARAMS = ['enter', 'submit', 'press_enter', 'send_enter'];
  const niceName = n => n.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
  const wordsOf = (name, v) => (name === 'source' && SOURCE_WORDS[v]) || niceName(v);
  const curPane = () => { const h = D.tab ? findTab(D.tab) : null; return h && D.pane ? h.tab.panes.find(p => p.id === D.pane) || null : null; };
  const paneName = p => (p ? (p.name || p.agent || 'Shell') + ' (' + p.id + ')' : 'no pane');
  const paneBlocked = p => !!(p && p.agent && p.status === 'blocked');
  const keyNorm = k => String(k).toLowerCase().replace(/\s+/g, '');
  const isDestructiveKey = (k, extra) => { const n = keyNorm(k); return /^(esc|escape|ctrl[+-]c|c-c|\^c|ctrl[+-]\[|c-\[)$/.test(n) || (extra || []).some(x => keyNorm(x) === n); };

  let uid = 0;
  function fieldFor(q, opt) {
    opt = opt || {};
    const id = 'pf' + (++uid), wrap = el('div', 'field' + (opt.grow ? ' grow' : ''));
    const label = (q.label || niceName(q.name)) + (q.required || opt.noOptional ? '' : ' (optional)');
    const nm = q.label || niceName(q.name);
    const need = msg => ({ error: msg === 'empty' ? (opt.empty || 'Fill in "' + nm + '" first.') : msg === 'choice' ? 'Pick "' + nm + '" first.' : nm + ' ' + msg });
    if (q.type === 'boolean') {
      const row = el('label', 'check'); const box = el('input'); box.type = 'checkbox'; box.id = id; box.checked = q.def === true || opt.checked === true;
      row.append(box, el('span', '', opt.text || label)); wrap.append(row);
      return { node: wrap, input: box, get: () => (box.checked !== (q.def === true) || q.required ? { value: !!box.checked } : { skip: true }), watch: fn => on(box, 'change', fn) };
    }
    const lab = el('label', '', label); lab.setAttribute('for', id); if (!opt.seg) wrap.append(lab);
    if (q.values.length > 6) {
      const sel = el('select'); sel.id = id;
      const none = el('option', '', q.required ? 'Choose one' : 'Not set'); none.value = ''; sel.append(none);
      for (const v of q.values) { const o = el('option', '', v.label || wordsOf(q.name, v.value)); o.value = v.value; sel.append(o); }
      if (q.def !== undefined && q.values.some(v => v.value === q.def)) sel.value = q.def;
      wrap.append(sel);
      return { node: wrap, input: sel, watch: fn => on(sel, 'change', fn), get: () => (sel.value && q.values.some(v => v.value === sel.value) ? { value: sel.value } : q.required ? need('choice') : { skip: true }) };
    }
    if (q.values.length) {
      let val = q.def !== undefined && q.values.some(v => v.value === q.def) ? q.def : q.required ? q.values[0].value : '';
      const apply = () => { for (const b of seg.children) pressed(b, b.dataset.v === val); };
      const seg = opt.seg || el('div', 'segpick'); seg.replaceChildren(); if (!opt.seg) { seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', label); }
      const fns = [];
      for (const v of q.values) {
        const b = el('button', 'seg-b', v.label || wordsOf(q.name, v.value)); b.type = 'button'; b.dataset.v = v.value;
        on(b, 'click', () => { val = !q.required && val === v.value ? '' : v.value; apply(); fns.forEach(f => f()); });
        seg.append(b);
      }
      apply(); if (!opt.seg) wrap.append(seg);
      return { node: wrap, get: () => (val ? { value: val } : q.required ? need('choice') : { skip: true }), watch: fn => fns.push(fn), set: v => { val = v; apply(); }, seg };
    }
    const area = q.type === 'string' && /^(text|prompt|message|body)$/.test(q.name);
    const inp = el(area ? 'textarea' : 'input'); inp.id = id; inp.autocomplete = 'off'; inp.spellcheck = false;
    if (area) inp.rows = opt.rows || 3; else inp.type = q.type === 'integer' || q.type === 'number' ? 'number' : 'text';
    inp.setAttribute('maxlength', String(opt.max || q.max || (area ? F.maxText : 200)));
    if (opt.placeholder) inp.placeholder = opt.placeholder;
    if (q.def !== undefined && q.def !== null) inp.value = String(q.def);
    wrap.append(inp);
    return {
      node: wrap, input: inp, watch: fn => on(inp, 'input', fn),
      get() {
        const raw = inp.value;
        if (q.type === 'string') { if (!raw.trim()) return q.required ? need('empty') : { skip: true }; return { value: area ? raw : raw.trim() }; }
        if (q.type === 'string[]') { const l = raw.split(',').map(x => x.trim()).filter(Boolean); return l.length ? { value: l } : q.required ? need('empty') : { skip: true }; }
        if (!raw.trim()) return q.required ? need('empty') : { skip: true };
        const n = Number(raw);
        return q.type === 'integer' ? (Number.isInteger(n) ? { value: n } : need('must be a whole number.')) : isFinite(n) ? { value: n } : need('must be a number.');
      },
    };
  }
  function buildFields(spec, box, o) {
    o = o || {}; box.replaceChildren();
    const fields = [], more = el('details', 'more');
    more.append(el('summary', '', 'More options'));
    const moreBox = el('div', 'more-b'); more.append(moreBox);
    let extra = 0;
    const own = spec.params.filter(q => !TARGETS.includes(q.name) && !(o.skip || []).includes(q.name));
    const noneRequired = !o.keepMore && !own.some(q => q.required);
    for (const q0 of own) {
      const fb = FALLBACK_VALUES[spec.name + ':' + q0.name];
      const q = !q0.values.length && fb ? Object.assign({}, q0, { values: fb.map(v => ({ value: v, label: '', destructive: false })) }) : q0;
      if (q.type === 'other') { if (q.required) return { fields: [], broken: true }; continue; }
      const main = q.required || noneRequired || (o.main || []).includes(q.name);
      const f = fieldFor(q, { rows: o.rows, placeholder: o.placeholder, noOptional: main, empty: o.empty, max: o.max });
      f.q = q; fields.push(f); (main ? box : moreBox).append(f.node); if (!main) extra++;
    }
    if (extra) box.append(more);
    return { fields, broken: false };
  }
  function collect(spec, fields, paneId, add) {
    const params = {};
    for (const q of spec.params) if (TARGETS.includes(q.name)) { if (!paneId) return { error: 'Pick a pane first.' }; params[q.name] = paneId; }
    for (const f of fields) { const g = f.get(); if (g.error) return { error: g.error }; if (!g.skip) params[f.q.name] = g.value; }
    return add ? add(params) : params;
  }

  function makeWriter(o) {
    const W = { key: '', ok: false, text: '', confirm: null, seq: 0, t: null };
    const nm = () => (typeof o.name === 'function' ? o.name() : o.name);
    const show = (t, bad) => { setText(o.box, t); setClass(o.box, 'pv' + (bad ? ' bad' : '')); };
    async function refresh() {
      const name = nm(); const spec = name && ACT.get(name); if (!spec) return;
      const p = o.params();
      if (p.error) { W.key = ''; W.ok = false; W.text = ''; show(p.error, false); return; }
      const key = JSON.stringify([name, p]);
      if (key === W.key) return;
      W.key = key; W.ok = false; W.confirm = null; const seq = ++W.seq;
      show('Checking what this does.', false);
      const r = await call('POST', '/api/action/describe', { action: name, params: p });
      if (seq !== W.seq) return;
      const d = r.ok && r.json && r.json.description && typeof r.json.description === 'object' ? r.json.description : null;
      if (!d || (typeof d.detail !== 'string' && typeof d.title !== 'string')) { W.key = ''; show(missingR(r) || r.ok ? 'The app did not describe this action, so it will not send it.' : errText(r), true); return; }
      const title = str(d.title, 200), detail = str(d.detail, 600);
      W.text = title && detail && title !== detail ? title + '. ' + detail : detail || title;
      W.confirm = d.confirm && typeof d.confirm === 'object' && d.confirm.required === true ? { reason: str(d.confirm.reason, 300), blocked: d.confirm.blocked === true } : null;
      W.ok = true; show(W.text + (W.confirm ? ' You will be asked to type the pane id.' : ''), false);
    }
    const soon = () => {
      W.seq++; W.key = ''; W.ok = false; if (W.t && typeof clearTimeout === 'function') clearTimeout(W.t);
      const p = nm() && ACT.has(nm()) ? o.params() : { error: '' };
      if (p.error !== undefined) { setClass(o.box, 'pv'); setText(o.box, p.error); return; }
      setClass(o.box, 'pv'); setText(o.box, ''); W.t = later(refresh, 250);
    };
    const ask = (name, p, reason) => askConfirm({ name, params: p, id: D.pane, label: '', noun: 'pane', verb: o.verb || 'Yes, send it', detail: (reason ? reason + ' ' : '') + W.text, after: () => { if (o.after) o.after(); } });
    async function send() {
      o.btn.dataset.need = nm() || '';
      if (!guard(o.btn)) return;
      const name = nm(), p = o.params(); if (p.error) { say($('dr-msg'), p.error, false); return; }
      const spec = ACT.get(name);
      if (spec && spec.write === false) { const r0 = await run(name, p); if (r0 && r0.ok && o.after) o.after(r0.json && r0.json.result); return; }
      if (!W.ok || W.key !== JSON.stringify([name, p])) { await refresh(); if (W.ok) say($('dr-msg'), 'Read what it will do, then press the button again.', false); return; }
      const hard = !!spec && (spec.destructive || spec.needsConfirm || /\.close$/.test(name) || !!W.confirm || (o.hard && o.hard(p)));
      if (hard) { ask(name, p, W.confirm && W.confirm.reason); return; }
      const r = await run(name, p);
      const code = r && r.json && r.json.error && r.json.error.code;
      if (r && r.ok) { W.key = ''; if (o.after) o.after(r.json && r.json.result); }
      else if (code === 'confirm_required' || code === 'blocked_confirm_required') ask(name, p, str(r.json.error.message, 300));
    }
    o.btn._h = send;
    if (!o.btn.dataset.wired) { o.btn.dataset.wired = '1'; on(o.btn, 'click', () => { o.btn._h(); }); }
    o.btn.dataset.need = nm() || ''; if (!dynLock.includes(o.btn)) dynLock.push(o.btn);
    return { refresh, soon, reset() { W.key = ''; W.ok = false; W.seq++; setText(o.box, ''); }, nm };
  }

  const RD = { gen: 0, timer: null, src: null, key: '', fields: [], spec: null, more: null };
  const cleanPaneText = t => String(t).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b[@-_]/g, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
  function readText(res) {
    const read = res && typeof res === 'object' ? (res.read && typeof res.read === 'object' ? res.read : res) : null;
    const t = read && typeof read.text === 'string' ? read.text : typeof res === 'string' ? res : null;
    return t === null ? null : { text: t, truncated: !!(read && read.truncated) };
  }
  function stopRead() { RD.gen++; if (RD.timer && typeof clearTimeout === 'function') clearTimeout(RD.timer); RD.timer = null; }
  function readOn() { return D.open && D.sel === 0 && !!RD.spec && !!curPane(); }
  async function readNow() {
    if (!readOn()) return;
    if (RD.timer && typeof clearTimeout === 'function') clearTimeout(RD.timer); RD.timer = null;
    if (document.hidden === true) { RD.timer = later(readNow, 3000); return; }
    const pane = curPane(), gen = ++RD.gen, st = $('rd-status');
    const p = collect(RD.spec, RD.fields, pane.id);
    if (p.error) { setText(st, p.error); return; }
    setText(st, 'Reading.');
    const r = await call('POST', '/api/action/run', { action: 'pane.read', params: p });
    if (gen !== RD.gen || !readOn() || D.pane !== pane.id) return;
    const code = r.json && r.json.error && r.json.error.code;
    if (!r.ok) {
      setText(st, code === 'not_armed' ? 'The app wants Armed on even to read. Turn it on, or ask the builder to let reads through.' : errText(r));
      if (code === 'not_armed') RD.timer = null; else RD.timer = later(readNow, 8000);
      return;
    }
    const got = readText(r.json && r.json.result);
    if (!got) { setText(st, 'The app answered, but with no text.'); return; }
    let t = cleanPaneText(got.text), cut = got.truncated;
    if (t.length > 40000) { t = t.slice(-40000); cut = true; }
    const box = $('rd-text'), atEnd = (box.scrollTop || 0) + (box.clientHeight || 0) >= (box.scrollHeight || 0) - 24;
    setText(box, t);
    if (atEnd && typeof box.scrollHeight === 'number') box.scrollTop = box.scrollHeight;
    setText(st, 'Updated ' + clock(Date.now()) + ' · ' + plural(t ? t.split('\n').length : 0, 'line') + (cut ? ' · older text is cut off' : '') + ' · refreshes by itself every 3 seconds');
    RD.timer = later(readNow, 3000);
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  on($('rd-refresh'), 'click', () => { readNow(); });
  on($('ky-clear'), 'click', () => { PT.queue = []; drawQueue(); if (PT.keys) PT.keys.soon(); });

  const PT = { ver: -1, prompt: null, keys: null, text: null, queue: [], acts: [] };
  function buildPaneTools() {
    PT.ver = actVer; stopRead(); RD.spec = null; PT.prompt = PT.keys = PT.text = null;
    for (const b of PT.acts.splice(0)) { const i = dynLock.indexOf(b); if (i >= 0) dynLock.splice(i, 1); }
    PT.writers = []; PT.queue = []; PT.key = ''; PT.enterBox = null; PT.pick = null;
    const rs = ACT.get('pane.read');
    $('read-na').hidden = !!rs; $('rd-tools').hidden = !rs;
    if (rs) {
      RD.spec = rs; RD.fields = [];
      const srcQ = rs.params.find(q => q.name === 'source');
      const srcBox = $('rd-src'); srcBox.replaceChildren(); $('rd-srcbox').hidden = !srcQ;
      if (srcQ) {
        const q = Object.assign({}, srcQ, { required: true, values: srcQ.values.length ? srcQ.values : FALLBACK_VALUES['pane.read:source'].map(v => ({ value: v, label: SOURCE_WORDS[v], destructive: false })), def: srcQ.def !== undefined ? srcQ.def : 'recent_unwrapped' });
        if (!q.values.some(v => v.value === q.def)) q.def = q.values[0].value;
        const f = fieldFor(q, { noOptional: true, seg: srcBox }); f.q = q;
        f.watch(() => { readNow(); }); RD.fields.push(f);
      }
      const x = buildFields(rs, $('rd-more-box'), { skip: ['source'], keepMore: true });
      if (!x.broken) for (const f of x.fields) { RD.fields.push(f); f.watch(() => { readNow(); }); }
      else { $('rd-tools').hidden = true; $('read-na').hidden = false; RD.spec = null; }
    }
    const sendTextSpec = ACT.get('pane.send_text'), agentSpec = ACT.get('agent.prompt'), ph = $('pr-fields');
    const ps = agentSpec || sendTextSpec;
    $('prompt-na').hidden = !!ps; $('pr-tools').hidden = !ps; ph.replaceChildren();
    if (ps) {
      const textQ = ps.params.find(q => q.type === 'string' && !TARGETS.includes(q.name) && q.required) || ps.params.find(q => q.type === 'string' && !TARGETS.includes(q.name));
      const enterQ = sendTextSpec && sendTextSpec.params.find(q => q.type === 'boolean' && ENTER_PARAMS.includes(q.name));
      const x = buildFields(ps, ph, { skip: ENTER_PARAMS, main: textQ ? [textQ.name] : [], rows: 4, placeholder: 'Write what the agent should do.', empty: 'Write the prompt first.', max: ps.name === 'agent.prompt' ? 8000 : 4000 });
      const enter = enterQ ? fieldFor(Object.assign({}, enterQ, { def: true }), { text: 'Press Enter after the text', checked: true }) : fieldFor({ name: 'enter', type: 'boolean', required: false, values: [], def: false }, { text: 'Press Enter after the text', checked: true });
      enter.synthetic = !enterQ; ph.append(enter.node);
      const pick = () => (agentSpec && curPane() && curPane().agent ? 'agent.prompt' : sendTextSpec ? 'pane.send_text' : agentSpec ? 'agent.prompt' : '');
      const params = () => {
        const name = pick(), spec = ACT.get(name); if (!spec) return { error: 'This app cannot send a prompt to this pane.' };
        return collect(spec, x.fields, D.pane, p => {
          if (!p[textQ && textQ.name]) return { error: 'Write the prompt first.' };
          if (name === 'pane.send_text') { if (enter.synthetic) { if (enter.input.checked) p[textQ.name] = p[textQ.name].replace(/\n+$/, '') + '\n'; } else p[enterQ.name] = !!enter.input.checked; }
          return p;
        });
      };
      if (x.broken) { $('pr-tools').hidden = true; $('prompt-na').hidden = false; }
      else {
        PT.prompt = makeWriter({ name: pick, params, box: $('pr-pv'), btn: $('pr-send'), after: () => { for (const f of x.fields) if (f.input) f.input.value = ''; PT.prompt.reset(); PT.prompt.soon(); } });
        PT.enterBox = enter.node; PT.pick = pick;
        for (const f of x.fields.concat(enter)) f.watch(PT.prompt.soon);
      }
    }
    const ks = ACT.get('pane.send_keys');
    $('keys-na').hidden = !!ks; $('ky-tools').hidden = !ks;
    if (ks) {
      const kq = ks.params.find(q => q.name === 'keys');
      const list = kq && kq.values.length ? kq.values.map(v => [v.value, v.label || niceName(v.value), v.destructive]) : KEY_FALLBACK.map(([v, l]) => [v, l, false]);
      const pad = $('ky-keys'); pad.replaceChildren();
      for (const [v, l, d] of list) {
        const hard = d || isDestructiveKey(v, ks.destructiveKeys);
        const b = el('button', 'btn ghost keyb' + (hard ? ' hard' : '')); b.type = 'button'; b.dataset.key = v;
        b.append(el('span', '', l)); if (hard) b.append(el('small', '', 'asks first'));
        b.setAttribute('aria-label', 'Add ' + l + ' to the keys' + (hard ? '. It asks for the pane id first' : ''));
        on(b, 'click', () => { if (PT.queue.length >= MAX_KEYS) return say($('dr-msg'), 'That is the most keys the app sends in one go (' + MAX_KEYS + '). Send these first.', false); PT.queue.push(v); drawQueue(); PT.keys.soon(); });
        pad.append(b);
      }
      const params = () => (PT.queue.length ? collect(ks, [], D.pane, p => { p.keys = PT.queue.slice(); return p; }) : { error: 'Press a key above to line it up.' });
      PT.keys = makeWriter({ name: 'pane.send_keys', params, box: $('ky-pv'), btn: $('ky-send'), hard: p => (p.keys || []).some(k => isDestructiveKey(k, ks.destructiveKeys) || list.some(x => x[0] === k && x[2])), verb: 'Yes, send the keys', after: () => { PT.queue = []; drawQueue(); PT.keys.reset(); PT.keys.soon(); } });
      PT.keyList = list; PT.keySpec = ks; drawQueue();
      const kt = ACT.get('pane.send_text'), th = $('kt-fields');
      $('ky-text-box').hidden = !kt; th.replaceChildren();
      if (kt) {
        const textQ = kt.params.find(q => q.type === 'string' && !TARGETS.includes(q.name) && q.required) || kt.params.find(q => q.type === 'string' && !TARGETS.includes(q.name));
        const x = buildFields(kt, th, { skip: ENTER_PARAMS, main: textQ ? [textQ.name] : [], rows: 2, placeholder: 'Text to type into the pane.', empty: 'Write the text first.' });
        const enterQ = kt.params.find(q => q.type === 'boolean' && ENTER_PARAMS.includes(q.name));
        const tparams = () => collect(kt, x.fields, D.pane, p => { if (!p[textQ && textQ.name]) return { error: 'Write the text first.' }; if (enterQ) p[enterQ.name] = false; return p; });
        if (x.broken) $('ky-text-box').hidden = true;
        else {
          PT.text = makeWriter({ name: 'pane.send_text', params: tparams, box: $('kt-pv'), btn: $('kt-send'), blocked: () => false, after: () => { for (const f of x.fields) if (f.input) f.input.value = ''; PT.text.reset(); PT.text.soon(); } });
          for (const f of x.fields) f.watch(PT.text.soon);
        }
      }
    }
    const lay = $('lay-pane-acts'); lay.replaceChildren(); const cp = $('close-pane-row'); cp.replaceChildren();
    const claimed = ['pane.read', 'pane.send_text', 'pane.send_keys', 'pane.send_input', 'agent.prompt'];
    let shown = 0;
    for (const [name, spec] of ACT) {
      if (!/^(pane|agent)\./.test(name) || claimed.includes(name)) continue;
      if (/\.close$/.test(name)) {
        const b = el('button', 'btn ghost danger-btn', spec.label); b.type = 'button'; b.dataset.need = name; b.dataset.k = 'act:' + name; dynLock.push(b); PT.acts.push(b); cp.append(b);
        on(b, 'click', async () => {
          if (!guard(b)) return;
          const pane = curPane(); if (!pane) return;
          const r = await call('POST', '/api/action/describe', { action: name, params: { pane_id: pane.id } });
          if (!r.ok) { say($('dr-msg'), errText(r), true); return; }
          const d = r.json && r.json.description;
          askConfirm({ name, params: { pane_id: pane.id }, id: pane.id, label: '', noun: 'pane', verb: 'Yes, close it', detail: d && typeof d.detail === 'string' ? d.detail.slice(0, 600) : 'This will close ' + paneName(pane) + '.' });
        });
        continue;
      }
      const card = el('div', 'actcard'); card.dataset.k = 'act:' + name;
      const fbox = el('div', 'act-f'), pv = el('p', 'pv'), b = el('button', 'btn ghost', spec.label); b.type = 'button'; b.dataset.need = name;
      const x = buildFields(spec, fbox, { rows: 1 });
      if (x.broken) continue;
      const row = el('div', 'inline'), out = el('pre', 'paneread act-out'); out.hidden = true; row.append(b);
      card.append(el('h5', 'act-h', spec.label)); if (spec.notes) card.append(el('p', 'hint', spec.notes)); card.append(fbox, row, pv, out);
      const w = makeWriter({ name, params: () => collect(spec, x.fields, D.pane), box: pv, btn: b, verb: 'Yes, go ahead', after: res => { w.reset(); if (spec.write === false) { setText(out, resultText(res)); out.hidden = false; } else w.soon(); } });
      for (const f of x.fields) f.watch(w.soon);
      PT.acts.push(b); dynLock.push(b); lay.append(card); shown++; PT.writers.push(w);
    }
    $('lay-pane-box').hidden = !shown; cp.hidden = !cp.children.length;
  }
  function drawQueue() {
    const box = $('ky-queue'); box.replaceChildren();
    if (!PT.queue.length) { box.hidden = true; return; }
    box.hidden = false;
    PT.queue.forEach((k, i) => {
      const hard = isDestructiveKey(k, PT.keySpec && PT.keySpec.destructiveKeys) || (PT.keyList || []).some(x => x[0] === k && x[2]);
      const lab = (PT.keyList || []).find(x => x[0] === k); const name = lab ? lab[1] : niceName(k);
      const c = el('span', 'kchip' + (hard ? ' hard' : '')); c.append(el('span', '', (hard ? '⚠ ' : '') + name));
      const x = el('button', 'kx', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + name + ' (number ' + (i + 1) + ')');
      on(x, 'click', () => { PT.queue.splice(i, 1); drawQueue(); PT.keys.soon(); });
      c.append(x); box.append(c);
    });
  }
  function renderPaneTools() {
    if (PT.ver !== actVer) buildPaneTools();
    const pane = curPane();
    for (const id of ['pr-target', 'ky-target']) setText($(id), pane ? 'For: ' + paneName(pane) : 'This tab has no panes.');
    setText($('lay-pane'), pane ? paneName(pane) : '');
    const blocked = paneBlocked(pane);
    $('rd-blocked').hidden = !blocked; $('pr-blocked').hidden = !blocked;
    if (PT.enterBox && PT.pick) PT.enterBox.hidden = PT.pick() === 'agent.prompt';
    if (PT.prompt) $('pr-send').dataset.need = PT.prompt.nm() || '';
    const key = D.tab + '|' + D.pane + '|' + actVer;
    if (key !== PT.key) {
      PT.key = key;
      if (PT.prompt) PT.prompt.soon(); if (PT.keys) PT.keys.soon(); if (PT.text) PT.text.soon(); for (const w of PT.writers || []) w.soon();
      if (D.sel === 0 && RD.spec) { setText($('rd-text'), ''); setText($('rd-status'), ''); readNow(); }
    }
  }
  const resultText = r => { try { const t = JSON.stringify(r, null, 2); return t.length > 1500 ? t.slice(0, 1500) + '\n...' : t; } catch { return ''; } };

  const SYS_ACTIONS = [['server.status', 'Server'], ['integration.list', 'Integrations'], ['machine.list', 'Machines'], ['machine.status', 'Check machines']];
  const SYS = { gen: 0, busy: false };
  function sysLines(v, depth, out, pad) {
    if (out.length >= 160) return;
    const clean = x => String(x).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ').slice(0, 200);
    if (Array.isArray(v)) {
      if (!v.length) { out.push(pad + '(none)'); return; }
      for (const x of v.slice(0, 40)) {
        if (x && typeof x === 'object' && depth < 4) { out.push(pad + '-'); sysLines(x, depth + 1, out, pad + '  '); } else out.push(pad + '- ' + clean(x));
      }
      if (v.length > 40) out.push(pad + '... and ' + (v.length - 40) + ' more');
    } else if (v && typeof v === 'object') {
      const ks = Object.keys(v).filter(k => k !== 'type').slice(0, 40);
      if (!ks.length) { out.push(pad + '(nothing)'); return; }
      for (const k of ks) {
        const x = v[k];
        if (x && typeof x === 'object' && depth < 4) { out.push(pad + clean(k) + ':'); sysLines(x, depth + 1, out, pad + '  '); } else out.push(pad + clean(k) + ': ' + (x && typeof x === 'object' ? '(more)' : clean(x)));
      }
    } else out.push(pad + clean(v));
  }
  function renderSys() {
    const box = $('sys-btns'); if (!box) return;
    const have = SYS_ACTIONS.filter(([n]) => { const s = ACT.get(n); return s && !s.write && s.params.every(q => !q.required); });
    $('sys-section').hidden = !have.length;
    box.replaceChildren(); SYS.gen++; setText($('sys-status'), ''); $('sys-out').hidden = true;
    for (const [name, word] of have) {
      const b = el('button', 'btn ghost', word); b.type = 'button'; b.dataset.sys = name;
      on(b, 'click', async () => {
        if (SYS.busy) return;
        const gen = ++SYS.gen; SYS.busy = true; setText($('sys-status'), word === 'Check machines' ? 'Checking. This can take up to 20 seconds.' : 'Asking herdr.');
        const r = await call('POST', '/api/action/run', { action: name, params: {} });
        SYS.busy = false;
        if (gen !== SYS.gen) return;
        if (!r.ok) { setText($('sys-status'), errText(r)); $('sys-out').hidden = true; return; }
        const lines = []; sysLines(r.json && r.json.result, 0, lines, '');
        setText($('sys-out'), lines.join('\n')); $('sys-out').hidden = false;
        setText($('sys-status'), word + ': answered ' + new Date().toLocaleTimeString([], { hour12: false }) + '.');
      });
      box.append(b);
    }
  }

  const THEMES = ['auto', 'light', 'dark'];
  function applyTheme(v) {
    const root = document.documentElement;
    if (root && typeof root.setAttribute === 'function') { if (v === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', v); }
    walk($('themepick'), b => { if (b.dataset && b.dataset.themeSet) pressed(b, b.dataset.themeSet === v); });
  }
  let theme = 'auto';
  try { const t = typeof localStorage === 'object' && localStorage ? localStorage.getItem('cc-theme') : null; if (THEMES.includes(t)) theme = t; } catch { /* storage is not available: stay on Auto */ }
  applyTheme(theme);
  walk($('themepick'), b => {
    if (!b.dataset || !b.dataset.themeSet) return;
    on(b, 'click', () => {
      theme = b.dataset.themeSet; applyTheme(theme);
      try { if (typeof localStorage === 'object' && localStorage) localStorage.setItem('cc-theme', theme); } catch { /* not remembered, still applied */ }
      setText($('log-live'), 'Theme: ' + (theme === 'auto' ? 'default (dark)' : theme));
    });
  });

  const SHORTCUTS = [
    ['Anywhere on your Mac', null],
    [['Option+Space'], 'Start or stop the microphone, from any app (the app must be running).'],
    ['In this window', null],
    [['?'], 'Open or close this list.'],
    [['Tab', 'Shift+Tab'], 'Move through everything in the order it is on the screen. The three skip links come first.'],
    [['Ctrl+Enter', 'Cmd+Enter'], 'In the command box: send typed text, or Send now while a command waits. It never approves anything.'],
    [['Esc'], 'Cancel the command that is waiting. In the drawer: Keep it on a confirm, otherwise close the drawer.'],
    [['Enter', 'Space'], 'Open the drawer of the tab that has the focus.'],
    [['Left', 'Right', 'Home', 'End'], 'Move between Read, Prompt, Keys and Layout in the drawer.'],
    ['Mouse', null],
    [['~Big mic'], 'Press and hold it to speak. Let go to stop.'],
  ];
  const kbd = $('kbd'); let kbdFrom = null;
  const kbdOpen = () => !kbd.hidden;
  (function drawShortcuts() {
    const rows = [];
    for (const [k, d] of SHORTCUTS) {
      if (d === null) { rows.push(el('dt', 'keys-h', k)); rows[rows.length - 1].setAttribute('role', 'presentation'); rows.push(el('dd')); rows[rows.length - 1].hidden = true; continue; }
      const dt = el('dt'); for (const part of k) dt.append(part[0] === '~' ? el('span', '', part.slice(1)) : el('kbd', '', part)); rows.push(dt, el('dd', '', d));
    }
    $('kbd-list').replaceChildren(...rows);
  })();
  function openShortcuts() {
    if (kbdOpen()) return;
    kbdFrom = typeof document.activeElement === 'object' ? document.activeElement : null;
    kbd.hidden = false; const page = $('page'); if (page) page.inert = true; if (drawer) drawer.inert = true;
    focus($('kbd-title'));
  }
  function closeShortcuts() {
    if (!kbdOpen()) return;
    kbd.hidden = true; const page = $('page'); if (page) page.inert = !!(D.open && narrow && narrow.matches); if (drawer) drawer.inert = false;
    focus(kbdFrom && kbdFrom !== document.body ? kbdFrom : $('kbd-open')); kbdFrom = null;
  }
  on($('kbd-open'), 'click', openShortcuts);
  on($('kbd-close'), 'click', closeShortcuts);
  on($('kbd'), 'click', e => { if (e && e.target === kbd) closeShortcuts(); });
  const typing = n => !!n && (/^(TEXTAREA|INPUT|SELECT)$/.test(n.tagName || '') || n.isContentEditable === true);
  if (typeof document.addEventListener === 'function') document.addEventListener('keydown', e => {
    if (kbdOpen()) {
      if (e.key === 'Escape' || e.key === '?') { if (e.preventDefault) e.preventDefault(); closeShortcuts(); }
      else if (e.key === 'Tab') { if (e.preventDefault) e.preventDefault(); focus(typeof document.activeElement === 'object' && document.activeElement === $('kbd-close') ? $('kbd-title') : $('kbd-close')); }
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(typeof document.activeElement === 'object' ? document.activeElement : null)) { if (e.preventDefault) e.preventDefault(); openShortcuts(); }
  });

  async function loadFeatures(force) {
    if (loading && !force) return;
    loading = true; F.noApi = false;
    try {
      const r = await call('GET', '/api/features');
      if (r.missing || r.down || !r.json || r.json.ok !== true || !r.json.features || typeof r.json.features !== 'object') {
        F.state = r.down ? 'down' : 'missing'; F.f = {}; setActionList([]);
      } else {
        F.state = 'ready'; F.f = {};
        for (const k of ['voice', 'commands', 'actions', 'armed', 'todoActions', 'paneActions', 'choose', 'history', 'accuracy', 'reports', 'promptHistory']) F.f[k] = r.json.features[k] === true;
        F.maxText = (r.json.limits && num(r.json.limits.maxText, 1, 100000)) || 8000;
        F.armedTotal = num(r.json.armedTotalMs, 1000, 3600000) || 300000;
        readSettings(r.json.voiceSettings);
        if (F.f.commands) { const c = await call('GET', '/api/commands?limit=50'); if (c.ok && c.json && Array.isArray(c.json.commands)) setCommands(c.json.commands); }
        if (F.f.armed) { const a = await call('GET', '/api/armed'); if (a.ok && a.json) setArmed(a.json.armed); }
        if (F.f.actions) { const l = await call('GET', '/api/action/list'); if (l.ok && l.json && Array.isArray(l.json.actions)) setActionList(l.json.actions); }
      }
    } finally { loading = false; }
    renderOff(); paintSettings(); renderVoice(); renderLog(); renderArmed(); renderDrawer(true); loadPhase4();
  }

  const missingR = r => !!(r && (r.missing || r.status === 501 || (r.json && r.json.error && r.json.error.code === 'not_supported')));
  const stamp = t => { try { return new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }); } catch { return ''; } };
  const int = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
  const PANE_ID = /^[\w-]{1,30}:[\w-]{1,30}$/;
  const asyncCopy = (text, box) => {
    const old = () => { try { if (box && typeof box.select === 'function' && typeof document.execCommand === 'function') { box.focus(); box.select(); return document.execCommand('copy') === true; } } catch { /* ignore */ } return false; };
    try { if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => old()); } catch { /* ignore */ }
    return Promise.resolve(old());
  };

  const cand = new Map();
  const candSig = id => { const k = cand.get(id); return k ? k.state + ':' + k.list.map(a => a.pane_id).join(',') : ''; };
  function takeCandidates(c) { if (F.f.choose && c.candidates) cand.set(c.id, { state: 'ok', list: c.candidates }); }
  function cleanCandidates(list) {
    const out = [];
    for (const a of Array.isArray(list) ? list : []) {
      if (!a || typeof a !== 'object' || typeof a.pane_id !== 'string' || !PANE_ID.test(a.pane_id)) continue;
      const where = str(a.where, 80) || [str(a.workspace, 40), str(a.tab, 40)].filter(Boolean).join(' / ');
      out.push({ pane_id: a.pane_id, name: str(a.name, 80) || str(a.agent, 80) || a.pane_id, where });
      if (out.length >= 6) break;
    }
    return out;
  }
  function wantCandidates(id) {
    if (!F.f.choose || cand.has(id)) return;
    const mine = cmds.get(id); if (mine && mine.candidates) { takeCandidates(mine); return; }
    cand.set(id, { state: 'loading', list: [] });
    call('GET', '/api/command/' + id + '/candidates').then(r => {
      cand.set(id, r.ok && r.json && Array.isArray(r.json.candidates) ? { state: 'ok', list: cleanCandidates(r.json.candidates) } : { state: missingR(r) ? 'missing' : 'error', list: [] });
      okSig = ''; renderNeedsOk(); renderLog();
    });
  }
  async function chooseAgent(id, a) {
    const r = await commandAct(id, 'choose', { pane_id: a.pane_id });
    if (!r) return;
    if (missingR(r)) { cand.set(id, { state: 'missing', list: [] }); say($('cmd-msg'), 'Not connected yet: the app cannot take your choice of agent yet.', false); }
    else if (!r.ok) { cand.delete(id); wantCandidates(id); }
    okSig = ''; renderNeedsOk(); renderLog();
  }
  function paneInfo(id) {
    if (!model) return null;
    for (const w of model.workspaces) for (const t of w.tabs) { const p = t.panes.find(x => x.id === id); if (p) return { w, t, p }; }
    return null;
  }
  function pickGroup(c) {
    if (!F.f.choose || c.status !== 'needs_ok') return null;
    const k = cand.get(c.id);
    if (!k) return null;
    const box = el('div', 'pick'); box.setAttribute('role', 'group'); box.dataset.k = 'pick';
    box.setAttribute('aria-label', 'Pick one of these agents for: ' + c.text.slice(0, 80));
    if (k.state === 'loading') { box.setAttribute('aria-busy', 'true'); box.append(el('p', 'hint', 'Looking for the agents that fit.')); return box; }
    if (k.state === 'missing') { box.append(el('p', 'hint', 'Not connected yet: the app cannot offer a choice of agents. Approve and send looks again, and sends only if exactly one agent fits.')); return box; }
    if (k.state === 'error') {
      box.append(el('p', 'hint', 'The list of agents did not load.'));
      box.append(btn('Try again', '', () => { cand.delete(c.id); wantCandidates(c.id); okSig = ''; renderNeedsOk(); renderLog(); }, 'pick-again'));
      return box;
    }
    if (!k.list.length) { box.append(el('p', 'hint', 'No agent fits these words. Check the board, or say which agent you mean.')); return box; }
    box.append(el('p', 'pick-h', k.list.length === 1 ? 'One agent fits:' : 'More than one agent fits. Pick one:'));
    const ul = el('ul', 'pick-l');
    for (const a0 of k.list) {
      const hit = paneInfo(a0.pane_id);
      const a = { pane_id: a0.pane_id, name: a0.name && a0.name !== a0.pane_id ? a0.name : hit ? hit.p.name || hit.p.agent || a0.pane_id : a0.name, where: a0.where || (hit ? hit.w.label + ' / ' + hit.t.label : '') };
      const li = el('li');
      const b = el('button', 'btn ghost pick-b'); b.type = 'button'; b.dataset.k = 'pick:' + a.pane_id;
      b.append(el('b', '', 'Send to ' + a.name));
      if (a.where) b.append(el('small', '', a.where));
      b.setAttribute('aria-label', 'Send to ' + a.name + (a.where ? ' (' + a.where + ')' : '') + ': ' + c.text.slice(0, 80));
      if (streamDown) { disabled(b, true); b.title = 'Reconnecting to the app. The buttons come back with the connection.'; }
      on(b, 'click', () => { if (isOff(b)) reconnecting(); else chooseAgent(c.id, a); });
      li.append(b); ul.append(li);
    }
    box.append(ul);
    return box;
  }

  const H = { state: 'idle', rows: [], current: null, limit: 50, more: false };
  function cleanHistoryRow(raw) { const k = cleanCommand(raw); if (!k) return null; k.session = int(raw.session, 0, 1e9); return k; }
  async function loadHistory(more) {
    if (!F.f.history) { renderHistory(); return; }
    if (more) H.limit = Math.min(200, H.limit + 50);
    H.state = H.rows.length ? 'ready' : 'loading'; renderHistory();
    const r = await call('GET', '/api/history?limit=' + H.limit);
    if (r.ok && r.json && Array.isArray(r.json.commands)) {
      H.rows = r.json.commands.map(cleanHistoryRow).filter(Boolean); H.current = null; H.state = 'ready';
      H.more = r.json.commands.length >= H.limit && H.limit < 200;
    } else H.state = missingR(r) ? 'missing' : r.down ? 'down' : 'error';
    renderHistory();
  }
  const RATE_WORD = { right: ['✓', 'Right agent'], wrong: ['✕', 'Wrong agent'], misheard: ['?', 'Misheard'] };
  function histRow(c) {
    const li = el('li', 'cmdrow hist');
    const head = el('div', 'cmdrow-head');
    const [pcls, glyph, word] = PILL[c.status];
    const pill = el('span', 'pill ' + pcls); const g = el('span', 'st ' + glyph); g.setAttribute('aria-hidden', 'true'); pill.append(g, word);
    head.append(pill);
    if (c.routedTo) { const rw = RATE_WORD[c.rating]; head.append(el('span', 'chip' + (c.rating === 'wrong' ? ' warn' : ''), rw ? rw[0] + ' ' + rw[1] : 'Not rated')); }
    head.append(el('span', 'meta', (c.session !== null ? 'Session ' + c.session + ' · ' : '') + stamp(c.createdAt) + (c.routedTo ? ' · to ' + (c.routedTo.name || c.routedTo.pane_id) : '')));
    li.append(head, el('p', 'cmdrow-text clamp2', c.text));
    if (c.status === 'not_done' && c.reason) li.append(el('p', 'why clamp2', 'Why not done: ' + c.reason));
    return li;
  }
  const OFF_HIST = 'Not switched on in this build. This app does not keep a history yet. Nothing is broken.';
  const OFF_ACC = 'Not switched on in this build. This app does not count routing accuracy yet. Nothing is broken.';
  const OFF_REP = 'Not switched on in this build. This app does not read space reports yet. Nothing is broken.';
  function renderHistory() {
    const list = $('hist'), note = $('hist-note'), more = $('hist-more');
    const rows = H.rows.filter(c => H.current === null || c.session !== H.current);
    let msg = '';
    if (!F.f.history) msg = F.state === 'ready' ? OFF_HIST : 'The history shows once the app has the command parts.';
    else if (H.state === 'loading') msg = 'Loading the history.';
    else if (H.state === 'missing') msg = OFF_HIST;
    else if (H.state === 'down') msg = 'Lost the connection to the app.';
    else if (H.state === 'error') msg = 'The history did not load.';
    else if (!rows.length) msg = 'No earlier runs yet. Commands from earlier runs of the app show here.';
    setText(note, msg); note.hidden = !msg; note.classList.toggle('offstate', msg === OFF_HIST);
    list.replaceChildren(...(msg && !rows.length ? [] : rows.map(histRow)));
    more.hidden = !(F.f.history && H.state === 'ready' && H.more);
    $('hist-refresh').hidden = !(F.f.history && (H.state === 'ready' || H.state === 'error' || H.state === 'down'));
  }
  on($('hist-more'), 'click', () => { once('hist', () => loadHistory(true)); });
  on($('hist-refresh'), 'click', () => { once('hist', () => loadHistory(false)); });

  const A = { state: 'idle', data: null };
  function cleanAccuracy(j) {
    const a = j && typeof j === 'object' && j.accuracy && typeof j.accuracy === 'object' ? j.accuracy : null;
    if (!a) return null;
    const cnt = x => int(x, 0, 1e9) || 0;
    const sessions = (Array.isArray(a.sessions) ? a.sessions : []).slice(0, 200).map(s => {
      if (!s || typeof s !== 'object') return null;
      const id = int(s.session, 0, 1e9); if (id === null) return null;
      return { id, startedAt: num(s.startedAt, 0, 8.64e15), endedAt: s.endedAt === null || s.endedAt === undefined ? null : num(s.endedAt, 0, 8.64e15), current: false, right: cnt(s.right), wrong: cnt(s.wrong), unrated: cnt(s.unrated), misheard: cnt(s.misheard) };
    }).filter(Boolean).sort((x, y) => y.id - x.id);
    if (sessions.length && sessions[0].endedAt === null) sessions[0].current = true;
    const sum = k => sessions.reduce((n, s) => n + s[k], 0);
    const t = a.totals && typeof a.totals === 'object' ? a.totals : {};
    const totals = { right: t.right === undefined ? sum('right') : cnt(t.right), wrong: t.wrong === undefined ? sum('wrong') : cnt(t.wrong), unrated: t.unrated === undefined ? sum('unrated') : cnt(t.unrated), misheard: t.misheard === undefined ? sum('misheard') : cnt(t.misheard) };
    totals.rate = totals.right + totals.wrong ? totals.right / (totals.right + totals.wrong) : null;
    let json; try { json = JSON.stringify(a, null, 2); } catch { json = ''; }
    return { sessions, totals, json: json.length <= 300000 ? json : '' };
  }
  async function loadAccuracy() {
    if (!F.f.accuracy) { renderAccuracy(); return; }
    if (!A.data) { A.state = 'loading'; renderAccuracy(); }
    const r = await call('GET', '/api/accuracy');
    const d = r.ok ? cleanAccuracy(r.json) : null;
    if (d) { A.data = d; A.state = 'ready'; }
    else A.state = missingR(r) ? 'missing' : r.down ? 'down' : 'error';
    renderAccuracy();
  }
  const pct = x => Math.round(x * 100) + '%';
  const nWord = (n, one) => n + ' ' + one;
  function barFor(s, max) {
    const total = s.right + s.wrong + s.unrated;
    const li = el('li', 'acc-row');
    li.append(el('p', 'acc-label', 'Session ' + s.id + (s.current ? ' (this run)' : '') + (s.startedAt ? ' · ' + stamp(s.startedAt) : '')));
    const bar = el('div', 'bar'); bar.setAttribute('role', 'img');
    const said = s.right + ' right, ' + s.wrong + ' wrong, ' + s.unrated + ' not rated' + (s.misheard ? ', ' + s.misheard + ' misheard (not counted)' : '');
    bar.setAttribute('aria-label', 'Session ' + s.id + ': ' + said);
    bar.style.setProperty('--w', String(max ? Math.max(4, Math.round((total / max) * 100)) : 4));
    for (const [cls, n, mark] of [['right', s.right, '✓'], ['wrong', s.wrong, '✕'], ['unrated', s.unrated, '–']]) {
      if (!n) continue;
      const seg = el('span', 'accseg ' + cls); seg.append(el('span', 'n', mark + ' ' + n)); seg.style.setProperty('--n', String(n)); seg.setAttribute('aria-hidden', 'true'); bar.append(seg);
    }
    if (!total) bar.append(Object.assign(el('span', 'accseg none', 'Nothing routed'), {}));
    li.append(bar);
    const rate = s.right + s.wrong ? pct(s.right / (s.right + s.wrong)) + ' right' : 'nothing rated yet';
    li.append(el('p', 'acc-nums', said + ' · ' + rate));
    return li;
  }
  function renderAccuracy() {
    const body = $('acc-body'), note = $('acc-note');
    let msg = '';
    if (!F.f.accuracy) msg = F.state === 'ready' ? OFF_ACC : 'The accuracy shows once the app has the command parts.';
    else if (A.state === 'loading') msg = 'Loading the accuracy.';
    else if (A.state === 'missing') msg = OFF_ACC;
    else if (A.state === 'down') msg = 'Lost the connection to the app.';
    else if (A.state === 'error') msg = 'The accuracy did not load.';
    setText(note, msg); note.hidden = !msg; note.classList.toggle('offstate', msg === OFF_ACC);
    body.hidden = !(F.f.accuracy && A.data && (A.state === 'ready' || A.state === 'error' || A.state === 'down'));
    if (body.hidden) return;
    const t = A.data.totals, rated = t.right + t.wrong;
    setText($('acc-rate'), rated ? pct(t.rate) : 'No rating yet');
    setText($('acc-total'), rated
      ? t.right + ' of ' + rated + ' rated commands went to the right agent. ' + nWord(t.wrong, 'wrong') + ', ' + nWord(t.unrated, 'not rated yet') + (t.misheard ? ', ' + nWord(t.misheard, 'misheard (not counted)') : '') + '.'
      : 'Nothing is rated yet. Press Right agent or Wrong agent under a command in the log. ' + (t.unrated ? nWord(t.unrated, 'routed command waiting') + ' for a rating.' : ''));
    const max = Math.max(0, ...A.data.sessions.map(s => s.right + s.wrong + s.unrated));
    const shown = A.data.sessions.slice(0, 12);
    $('acc-bars').replaceChildren(...shown.map(s => barFor(s, max)));
    setText($('acc-more'), A.data.sessions.length > shown.length ? 'Showing the newest ' + shown.length + ' of ' + A.data.sessions.length + ' sessions. The export has all of them.' : '');
  }
  on($('acc-refresh'), 'click', () => { once('acc', () => loadAccuracy()); });
  on($('acc-export'), 'click', async () => {
    if (!A.data) { say($('acc-msg'), 'There is nothing to export yet.', false); return; }
    const json = A.data.json || JSON.stringify({ totals: A.data.totals, sessions: A.data.sessions.map(s => ({ session: s.id, startedAt: s.startedAt, endedAt: s.endedAt, right: s.right, wrong: s.wrong, unrated: s.unrated, misheard: s.misheard })) }, null, 2);
    const ta = $('acc-json'); ta.hidden = false; ta.value = json;
    const ok = await asyncCopy(json, ta);
    say($('acc-msg'), ok ? 'Copied the JSON. It is also shown below.' : 'Could not copy by itself. The JSON is below: select it and copy.', false);
  });

  const R = { state: 'idle', snap: null, seen: new Map(), loaded: false, flash: new Set(), sig: '' };
  function cleanReports(x) {
    if (!x || typeof x !== 'object') return null;
    const sections = [];
    for (const r of Array.isArray(x.sections) ? x.sections : []) {
      if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || r.id.length > 100) continue;
      const next = (Array.isArray(r.nextMoves) ? r.nextMoves : []).filter(m => typeof m === 'string' && m.trim()).slice(0, 10).map(m => m.slice(0, 300));
      const out = { id: r.id, title: str(r.title, 120) || r.id, summary: str(r.summary, 1200), next, updatedAt: num(r.updatedAt, 0, 8.64e15) || 0 };
      out.sig = out.title + '|' + out.summary + '|' + next.join('\u0001');
      sections.push(out);
      if (sections.length >= 50) break;
    }
    return { enabled: x.enabled === true, state: ['off', 'none', 'ok'].includes(x.state) ? x.state : 'none', message: str(x.message, 200), sections };
  }
  function flashReport(sec) {
    R.flash.add(sec.id);
    setText($('log-live'), 'Report updated: ' + sec.title);
    later(() => { R.flash.delete(sec.id); renderReports(); }, 6000);
  }
  function applyReports(x) {
    const snap = cleanReports(x);
    if (!snap) return;
    const seen = new Map();
    for (const sec of snap.sections) { seen.set(sec.id, sec.sig); if (R.loaded && R.seen.get(sec.id) !== sec.sig) flashReport(sec); }
    R.snap = snap; R.seen = seen; R.loaded = true; R.state = 'ready'; renderReports();
  }
  async function loadReports() {
    if (!F.f.reports) { renderReports(); return; }
    if (!R.loaded) { R.state = 'loading'; renderReports(); }
    const r = await call('GET', '/api/reports');
    if (r.ok && r.json && r.json.reports) applyReports(r.json.reports);
    else { R.state = missingR(r) ? 'missing' : r.down ? 'down' : 'error'; renderReports(); }
  }
  function reportCard(sec) {
    const li = el('li', 'report' + (R.flash.has(sec.id) ? ' rflash' : ''));
    li.dataset.section = sec.id;
    const head = el('div', 'report-head');
    head.append(el('h3', 'report-h', sec.title));
    if (R.flash.has(sec.id)) { const g = el('span', 'st working'); g.setAttribute('aria-hidden', 'true'); const c = el('span', 'chip new'); c.append(g, 'Updated just now'); head.append(c); }
    else if (sec.updatedAt) head.append(el('span', 'meta', 'Updated ' + stamp(sec.updatedAt)));
    li.append(head, el('p', 'report-sum', sec.summary || 'This report has no summary.'), el('h4', 'sect', 'Next moves'));
    if (sec.next.length) { const ol = el('ol', 'next'); for (const n of sec.next) ol.append(el('li', '', n)); li.append(ol); }
    else li.append(el('p', 'none-note', 'No next moves listed.'));
    return li;
  }
  function renderReports() {
    const list = $('reports'), note = $('reports-note');
    const snap = R.snap;
    let msg = '';
    if (!F.f.reports) msg = F.state === 'ready' ? OFF_REP : 'The reports show once the app has the command parts.';
    else if (R.state === 'loading') msg = 'Loading the reports.';
    else if (R.state === 'missing') msg = OFF_REP;
    else if (R.state === 'down') msg = 'Lost the connection to the app.';
    else if (R.state === 'error') msg = 'The reports did not load.';
    else if (snap && !snap.sections.length) msg = snap.state === 'off' ? OFF_REP : 'No report yet. It shows here as soon as one is written.';
    setText(note, msg); note.hidden = !msg; note.classList.toggle('offstate', msg === OFF_REP);
    const secs = F.f.reports && snap ? snap.sections : [];
    const sig = JSON.stringify([secs.map(x => [x.id, x.sig, x.updatedAt]), [...R.flash], msg]);
    if (sig === R.sig) return;
    R.sig = sig;
    list.replaceChildren(...secs.map(reportCard));
  }
  bus.on('reports', p => { if (F.f.reports) applyReports(p); });
  function loadPhase4() {
    loadPrompts();
    if (F.f.history) loadHistory(false); else renderHistory();
    if (F.f.accuracy) loadAccuracy(); else renderAccuracy();
    if (F.f.reports) loadReports(); else renderReports();
  }

  bus.on('state', d => {
    model = d.model; renderTargets(model); renderDrawer(); renderVoice(); renderReports();
    if (!d.conn) return;
    if (d.api && (F.state === 'unknown' || F.state === 'down' || (F.state === 'missing' && F.noApi))) loadFeatures();
    else if (!d.api && F.state !== 'missing') { F.state = 'missing'; F.noApi = true; F.f = {}; setActionList([]); renderOff(); paintSettings(); renderVoice(); renderLog(); renderArmed(); renderDrawer(true); loadPhase4(); }
  });
  bus.on('tile', d => openDrawer(d.tab, d.el));
  bus.on('voice', p => {
    if (streamDown) setStreamDown(false);
    if (p.type === 'state') { const s = cleanVoice(p.state); if (s) applyVoice(s); }
    else if (p.type === 'helper' && p.ready && (p.ready.engine === 'analyzer' || p.ready.engine === 'legacy')) { const n = $('engine-note'); if (n) { n.hidden = false; n.textContent = p.ready.engine === 'analyzer' ? 'Recognition engine: Apple on-device, new (macOS 26). Audio stays on this Mac.' : 'Recognition engine: Apple on-device, older. The newer one is used when its model for your language is installed.'; } }
    else if (p.type === 'level') { const v = num(p.value, 0, 1); if (v !== null && (vs.state === 'listening' || vs.state === 'hearing')) { level = v; renderVoice(); } }
  });
  bus.on('command', p => {
    if (p.type === 'snapshot' && Array.isArray(p.commands)) setCommands(p.commands);
    else if (p.type === 'upsert') upsert(cleanCommand(p.command));
    else if (p.type === 'remove' && Number.isInteger(p.id)) { cmds.delete(p.id); renderLog(); renderNeedsOk(); }
  });
  bus.on('armed', a => setArmed(a));
  bus.on('open', () => { lastRev = null; cand.clear(); if (streamDown) setStreamDown(false); if (F.state === 'ready') loadFeatures(true); });
  bus.on('down', () => { lastRev = null; setStreamDown(true); });
  function setStreamDown(v) { if (streamDown === v) return; streamDown = v; renderVoice(); okSig = ''; renderNeedsOk(); renderLog(); }

  renderVoice(); renderLog(); renderArmed(); paintSettings();
})();
