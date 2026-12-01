(function () {
  'use strict';
  const anchor = document.getElementById('command');
  if (!anchor || !anchor.parentNode) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const WORD = { working: 'Working', blocked: 'Waiting for you', done: 'Done', idle: 'Idle', unknown: 'Unknown' };
  const COL = { working: 0x7aa2ff, blocked: 0xff7d6e, done: 0x58d27f, idle: 0x7d8890, unknown: 0x8b96a0, sec: 0xa99cff, space: 0x34c3b3 };
  const hex = c => '#' + c.toString(16).padStart(6, '0');
  const stat = s => (WORD[s] ? s : 'unknown');
  const isDivider = name => /^[\s\-–—_=.~*]{3,}$/.test(String(name || ''));
  const ORCH_NAME = 'spaces-orchestrator';
  const HUB_NAME = 'Spaces Orchestrator';
  const agentsOf = t => (t.panes || []).filter(p => p.agent);

  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }

  const sec = el('section', 'panel mapbar'); sec.setAttribute('aria-labelledby', 'h-map');
  const head = el('div', 'map-head');
  const h = el('h2', 'eyebrow', 'Map'); h.id = 'h-map'; h.tabIndex = -1;
  const crumbs = el('nav', 'map-crumbs'); crumbs.setAttribute('aria-label', 'Map level');
  const waitBtn = el('button', 'map-wait', ''); waitBtn.type = 'button'; waitBtn.hidden = true;
  head.append(h, crumbs, waitBtn);
  const stage = el('div', 'map-stage'); stage.tabIndex = 0; stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', 'Map of your spaces. Left and right arrows move between spaces, Enter opens one, Escape goes back. The board below has the same information as text.');
  const insp = el('div', 'map-insp'); insp.setAttribute('aria-live', 'polite'); insp.hidden = true;
  const legend = el('div', 'map-legend');
  for (const k of ['working', 'blocked', 'done', 'idle']) { const s = el('span'); const d = el('i', 'map-dot'); d.style.background = hex(COL[k]); s.append(d, WORD[k]); legend.append(s); }
  const hint = el('p', 'map-hint', 'Click a space to open it. Drag to turn, scroll to zoom.');
  const hoverLbl = el('div', 'map-lbl small'); hoverLbl.hidden = true; hoverLbl.style.color = '#fff';
  const orbBox = el('div', 'map-orb');
  const orbCanvas = el('canvas'); orbCanvas.width = 160; orbCanvas.height = 160;
  const orbText = el('span', 'map-orbtext', 'Idle');
  orbBox.setAttribute('role', 'status'); orbCanvas.setAttribute('aria-hidden', 'true');
  orbBox.append(orbCanvas, orbText);
  const fallback = el('p', 'none-note', ''); fallback.hidden = true;
  const flow = el('div', 'map-flow'); flow.hidden = true; flow.setAttribute('role', 'status'); flow.setAttribute('aria-live', 'polite');
  stage.append(insp, legend, hint, orbBox, hoverLbl, flow);
  const drawer = el('aside', 'map-drawer'); drawer.hidden = true; drawer.id = 'map-drawer';
  const mbody = el('div', 'map-body'); mbody.append(stage, drawer);
  sec.append(head, mbody, fallback);
  anchor.parentNode.insertBefore(sec, anchor);

  if (typeof THREE === 'undefined') { stage.hidden = true; fallback.hidden = false; fallback.textContent = '3D drawing did not load. The board below shows the same information.'; return; }
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }); } catch { stage.hidden = true; fallback.hidden = false; fallback.textContent = '3D is not available here (no WebGL). The board below shows the same information.'; return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(0x08090b, 0.02);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  const world = new THREE.Group(); scene.add(world);

  const mkTex = draw => { const c = document.createElement('canvas'); c.width = c.height = 64; draw(c.getContext('2d')); return new THREE.CanvasTexture(c); };
  const glowTex = mkTex(g => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.25, 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
  const dotTex = mkTex(g => { g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 28, 0, Math.PI * 2); g.fill(); });
  const SIZE = { Secretary: .75, Space: .55, Tab: .34, Agent: .2 };
  const geo = {}; for (const k of Object.keys(SIZE)) geo[k] = new THREE.SphereGeometry(SIZE[k], 20, 14);
  { const g = new THREE.BufferGeometry(); const N = 260, p = new Float32Array(N * 3); for (let i = 0; i < N; i++) { p[i * 3] = (Math.random() - .5) * 90; p[i * 3 + 1] = (Math.random() - .5) * 40; p[i * 3 + 2] = (Math.random() - .5) * 90; } g.setAttribute('position', new THREE.BufferAttribute(p, 3)); scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0x5b6670, size: .08, transparent: true, opacity: .6, depthWrite: false }))); }

  let model = null, spaces = [], nodes = [], bloom = [], byId = new Map(), paneSpace = new Map(), paneInfo = new Map();
  let structSig = '', focusId = null, sel = null, hover = null, ringR = 6.6, waitList = [], waitIdx = -1;
  const packets = [], pulses = [], arcs = [];
  let orchId = null, orchInfo = null;
  let dirty = true, bloomAnim = 0;

  function mk(o, list) {
    const core = new THREE.Mesh(geo[o.kind], new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.scale.setScalar(SIZE[o.kind] * 6); core.add(glow);
    core.position.set(o.x, o.y, o.z); core.userData.n = o; o.core = core; o.glow = glow; o.children = []; o.base = o.base || 1; o.alpha = 1;
    if (o.kind === 'Space' || o.kind === 'Secretary') { const ring = new THREE.Mesh(new THREE.TorusGeometry(SIZE[o.kind] * 1.9, .014, 8, 48), new THREE.MeshBasicMaterial({ color: 0x34c3b3, transparent: true, opacity: .5 })); ring.rotation.x = Math.PI / 2.4; core.add(ring); o.ring = ring; }
    world.add(core); list.push(o); if (o.id) byId.set(o.id, o);
    if (o.parent) {
      o.parent.children.push(o);
      const a = o.parent.core.position, b = o.core.position, mid = a.clone().lerp(b, .5); mid.y += .7 + (o.kind === 'Space' ? 1.0 : 0);
      const line = new THREE.Mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a.clone(), mid, b.clone()), 16, o.kind === 'Agent' ? .025 : .035, 4, false), new THREE.MeshBasicMaterial({ color: 0x8b96a0, transparent: true, opacity: .2, depthWrite: false }));
      world.add(line); o.edge = { curve: line.geometry.parameters.path, line };
    }
    return o;
  }
  function addLabel(o, extra) {
    const d = el('div', 'map-lbl' + (o.kind === 'Tab' || o.kind === 'Agent' ? ' small' : ''));
    const nm = el('b', '', o.name); d.append(nm);
    if (extra) { const c = el('i', '', extra); d.append(c); o.cnt = c; }
    d.style.opacity = 0; stage.appendChild(d); o.lbl = d;
  }
  function drop(o) {
    world.remove(o.core); o.core.material.dispose(); o.glow.material.dispose();
    if (o.ring) { o.ring.geometry.dispose(); o.ring.material.dispose(); }
    if (o.edge) { world.remove(o.edge.line); o.edge.line.geometry.dispose(); o.edge.line.material.dispose(); }
    if (o.sat) { o.sat.geometry.dispose(); o.sat.material.dispose(); }
    if (o.lbl) o.lbl.remove();
    if (o.id) byId.delete(o.id);
  }
  function clearBloom() { for (const n of bloom) drop(n); bloom = []; }
  function clearAll() { clearBloom(); for (const n of nodes) drop(n); nodes = []; spaces = []; byId = new Map(); packets.length = 0; pulses.length = 0; clearArcs(); }

  function buildOverview() {
    const keepFocus = focusId, keepSel = sel && sel.id;
    clearAll();
    const secN = mk({ kind: 'Secretary', name: HUB_NAME, x: 0, y: 0, z: 0, status: 'working' }, nodes); addLabel(secN);
    const wss = (model.workspaces || []).filter(w => w.id !== orchId), n = wss.length;
    ringR = Math.max(6.6, 2.4 + n * .62);
    wss.forEach((ws, i) => {
      const a = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2, outer = n > 14 && i % 2 === 1, r = outer ? ringR + 3.4 : ringR;
      const ags = (ws.tabs || []).reduce((s, t) => s + agentsOf(t).length, 0);
      const nm = isDivider(ws.label) ? '(divider)' : (ws.label || ws.id);
      const sp = mk({ kind: 'Space', name: nm, id: ws.id, status: stat(ws.status), x: Math.cos(a) * r, y: Math.sin(a * 2) * .4, z: Math.sin(a) * r, parent: secN, ang: a, agents: ags, base: .85 + .5 * Math.sqrt(Math.min(ags, 30) / 30) }, nodes);
      addLabel(sp, ags ? String(ags) : '');
      sp.sat = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: .95, map: dotTex, vertexColors: true, transparent: true, alphaTest: .3, depthWrite: false, depthTest: false }));
      const k = Math.min(ags, 30), pos = new Float32Array(Math.max(1, k) * 3);
      for (let j = 0; j < k; j++) { const ring = Math.floor(j / 10), per = Math.min(10, k - ring * 10), ang = ((j % 10) / per) * Math.PI * 2 + ring * .4, rad = 2.5 + ring * .8; pos[j * 3] = Math.cos(ang) * rad; pos[j * 3 + 1] = (ring % 2 ? .25 : -.1); pos[j * 3 + 2] = Math.sin(ang) * rad; }
      sp.sat.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      sp.sat.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(Math.max(1, k) * 3), 3));
      sp.sat.geometry.setDrawRange(0, k); sp.satCount = k;
      sp.sat.renderOrder = 5; sp.core.add(sp.sat);
      spaces.push(sp);
    });
    fit();
    if (keepFocus && byId.has(keepFocus)) setFocus(keepFocus, true); else { focusId = null; applyDim(); }
    sel = keepSel && byId.has(keepSel) ? byId.get(keepSel) : null;
    refreshColors(); crumbsRender(); renderInsp(); dirty = true;
  }
  const fit = () => { const d = Math.max(32, ringR * 3.4 + (nodes.length > 40 ? 6 : 0)); oDist = d; if (!focusId) tDist = d; };

  function basis(axis) { const a = axis.clone().normalize(), up = Math.abs(a.y) > .9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), e1 = new THREE.Vector3().crossVectors(a, up).normalize(), e2 = new THREE.Vector3().crossVectors(a, e1).normalize(); return [a, e1, e2]; }
  function fan(count, axis, maxDeg) {
    const [a, e1, e2] = basis(axis), out = [];
    for (let i = 0; i < count; i++) {
      const th = count === 1 ? 0 : (maxDeg * Math.PI / 180) * Math.sqrt((i + .5) / count), ph = i * 2.39996;
      out.push(a.clone().multiplyScalar(Math.cos(th)).addScaledVector(e1, Math.cos(ph) * Math.sin(th)).addScaledVector(e2, Math.sin(ph) * Math.sin(th)));
    }
    return out;
  }
  function buildBloom(sp) {
    clearBloom();
    const ws = (model.workspaces || []).find(w => w.id === sp.id); if (!ws) return 0;
    const tabs = ws.tabs || [], totalAg = tabs.reduce((s, t) => s + agentsOf(t).length, 0);
    const P = sp.core.position.clone(), out = new THREE.Vector3(P.x, 0, P.z); if (out.length() < .01) out.set(0, 0, 1);
    out.normalize(); const axis = out.clone().add(new THREE.Vector3(0, .35, 0));
    const rT = 3 + Math.min(4, tabs.length * .3), dirs = fan(tabs.length, axis, tabs.length > 6 ? 78 : 22 + tabs.length * 9);
    let extent = rT;
    tabs.forEach((t, i) => {
      const tp = P.clone().addScaledVector(dirs[i], rT), ags = agentsOf(t);
      const tn = mk({ kind: 'Tab', name: t.label || t.id, id: t.id, status: stat(t.status), x: tp.x, y: tp.y, z: tp.z, parent: sp, panes: t.paneCount || (t.panes || []).length, agents: ags.length }, bloom);
      addLabel(tn);
      const rA = 1.0 + Math.min(2.2, ags.length * .1), ad = fan(ags.length, dirs[i], ags.length > 4 ? 80 : 30 + ags.length * 10);
      ags.forEach((p, j) => {
        const ap = tp.clone().addScaledVector(ad[j], rA);
        const an = mk({ kind: 'Agent', name: p.name || p.agent || p.id, id: p.id, status: stat(p.status), agent: p.agent, x: ap.x, y: ap.y, z: ap.z, parent: tn }, bloom);
        if (totalAg <= 24) addLabel(an);
      });
      extent = Math.max(extent, rT + rA);
    });
    bloomExtent = extent; bloomAnim = REDUCED ? 0 : 0.35; refreshColors(); return totalAg;
  }
  let bloomExtent = 4;
  function applyDim() {
    for (const n of nodes) if (n.kind === 'Secretary') { const d = !!focusId; n.core.material.opacity = d ? .3 : 1; n.glow.material.opacity = d ? .2 : 1; if (n.ring) n.ring.material.opacity = d ? .12 : .5; if (n.edge) n.edge.line.material.opacity = d ? .06 : .2; }
    for (const s of spaces) {
      const dim = !!focusId && s.id !== focusId;
      s.alpha = dim ? .28 : 1; s.core.material.opacity = s.alpha; s.glow.material.opacity = dim ? .25 : 1; if (s.ring) s.ring.material.opacity = dim ? .12 : .5;
      s.sat.visible = !focusId; s.edge.line.material.opacity = dim ? .06 : .2;
    }
    dirty = true;
  }
  function setFocus(id, keepSel) {
    clearBloom(); focusId = id || null;
    if (id && byId.has(id)) {
      const sp = byId.get(id); buildBloom(sp); applyDim();
      const P = sp.core.position, o = new THREE.Vector3(P.x, 0, P.z).normalize();
      tLook.set(P.x + o.x * bloomExtent * .55, P.y + .8, P.z + o.z * bloomExtent * .55); tDist = 9 + bloomExtent * 1.5; rotateUntil = 0;
    } else { focusId = null; applyDim(); tLook.set(0, 1.2, 0); tDist = oDist; }
    if (!keepSel) select(focusId ? byId.get(focusId) : null);
    crumbsRender(); dirty = true;
    loadTodos().then(renderDrawer);
    renderDrawer();
  }

  let lookPending = null;
  let todoState = { enabled: null, items: [], persistent: false }, drawerSig = '';
  const drafts = new Map();
  async function loadTodos() { const r = await getJson('/api/todos'); if (r && r.ok) todoState = { enabled: r.enabled === true, items: Array.isArray(r.items) ? r.items : [], persistent: r.persistent === true }; return todoState; }
  async function todoAct(body) {
    const r = await post('/api/todos', body);
    if (r && r.ok && Array.isArray(r.items)) { todoState.items = r.items; return true; }
    drawerNote((r && r.error && r.error.message) || 'Could not save that.'); return false;
  }
  let noteEl = null;
  function drawerNote(t) { if (noteEl) { noteEl.textContent = t || ''; noteEl.hidden = !t; } }
  function renderDrawer() {
    const ws = focusId && model ? (model.workspaces || []).find(w => w.id === focusId) : null;
    drawer.hidden = !ws; stage.classList.toggle('with-drawer', !!ws);
    if (!ws) { drawerSig = ''; return; }
    const tabs = ws.tabs || [];
    const mine = todoState.items.filter(x => x.space === ws.label);
    const sig = JSON.stringify([ws.id, ws.label, todoState.enabled, mine, tabs.map(t => [t.id, t.label, stat(t.status), agentsOf(t).filter(p => stat(p.status) === 'blocked').map(p => p.name || p.agent)])]);
    if (sig === drawerSig) return; drawerSig = sig;
    const active = document.activeElement && drawer.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.key : null;
    for (const i of drawer.querySelectorAll('input[data-key]')) drafts.set(i.dataset.key, i.value);
    drawer.replaceChildren();
    drawer.setAttribute('aria-label', 'To-do list for ' + (ws.label || 'this space'));
    const top = el('div', 'dr-top'); top.append(el('h3', '', 'To-do by tab'), el('span', 'dr-space', ws.label || ''));
    const close = el('button', 'map-crumb', 'Close'); close.type = 'button'; close.addEventListener('click', () => setFocus(null)); top.append(close);
    drawer.append(top);
    noteEl = el('p', 'dr-note'); noteEl.hidden = true; noteEl.setAttribute('role', 'status'); drawer.append(noteEl);
    if (todoState.enabled === false) { drawer.append(el('p', 'dr-none', 'Not switched on in this build. The to-do list needs the desktop app.')); return; }
    if (todoState.enabled === null) { drawer.append(el('p', 'dr-none', 'Loading...')); return; }
    const tabNames = new Set(tabs.map(t => t.label || t.id));
    const strays = mine.filter(x => !tabNames.has(x.tab));
    if (!tabs.length) drawer.append(el('p', 'dr-none', 'This space has no tabs yet, so there is nothing to attach a to-do to.'));
    const group = (title, tabNode, tabLabel, status, waiting) => {
      const g = el('section', 'dr-group'); const items = tabLabel === null ? strays : mine.filter(x => x.tab === tabLabel);
      const gh = el('div', 'dr-gh');
      if (tabNode) { const b = el('button', 'dr-tab', title); b.type = 'button'; b.addEventListener('click', () => { select(tabNode); stage.focus({ preventScroll: true }); }); gh.append(b); } else gh.append(el('b', '', title));
      if (status) gh.append(el('span', 'dr-st ' + status, WORD[status]));
      const open = items.filter(x => !x.done).length; gh.append(el('span', 'dr-n', open ? open + ' open' : ''));
      g.append(gh);
      for (const w of waiting || []) g.append(el('p', 'dr-wait', (w || 'An agent') + ' is waiting for you'));
      const ul = el('ul', 'dr-list');
      for (const it of items) {
        const li = el('li', it.done ? 'done' : ''); const l = el('label'); const c = el('input'); c.type = 'checkbox'; c.checked = it.done === true;
        c.setAttribute('aria-label', (it.done ? 'Mark not done: ' : 'Mark done: ') + it.text);
        c.addEventListener('change', async () => { if (await todoAct({ act: c.checked ? 'done' : 'undone', id: it.id })) { drawerSig = ''; renderDrawer(); } else c.checked = !c.checked; });
        l.append(c, el('span', '', it.text)); li.append(l);
        const rm = el('button', 'dr-x', '×'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove: ' + it.text);
        rm.addEventListener('click', async () => { if (await todoAct({ act: 'remove', id: it.id })) { drawerSig = ''; renderDrawer(); } });
        li.append(rm); ul.append(li);
      }
      g.append(ul);
      if (tabLabel === null) return g;
      const row = el('form', 'dr-add'); const key = 't:' + tabLabel + ':' + ws.id;
      const inp = el('input'); inp.type = 'text'; inp.maxLength = 300; inp.placeholder = 'Add a to-do'; inp.dataset.key = key; inp.autocomplete = 'off';
      inp.setAttribute('aria-label', 'Add a to-do for the tab ' + tabLabel);
      inp.value = drafts.get(key) || '';
      const add = el('button', 'btn ghost', 'Add'); add.type = 'submit';
      row.addEventListener('submit', async e => {
        e.preventDefault(); const v = inp.value.trim(); if (!v) return;
        if (await todoAct({ act: 'add', space: ws.label, tab: tabLabel, text: v })) { drafts.delete(key); inp.value = ''; drawerSig = ''; renderDrawer(); const again = drawer.querySelector('input[data-key="' + CSS.escape(key) + '"]'); if (again) again.focus(); }
      });
      row.append(inp, add); g.append(row);
      return g;
    };
    for (const t of tabs) drawer.append(group(t.label || t.id, byId.get(t.id) || null, t.label || t.id, stat(t.status), agentsOf(t).filter(p => stat(p.status) === 'blocked').map(p => p.name || p.agent)));
    if (strays.length) drawer.append(group('Not on a tab', null, null, null, null));
    if (!todoState.persistent) drawer.append(el('p', 'dr-none', 'These are not saved when the app closes in this build.'));
    if (active) { const back = drawer.querySelector('input[data-key="' + CSS.escape(active) + '"]'); if (back) back.focus(); }
  }

  const colorOf = n => n.kind === 'Secretary' ? COL.sec : (n.kind === 'Space' || n.kind === 'Tab') ? (n.status === 'blocked' ? COL.blocked : COL.space) : COL[n.status];
  const tmpC = new THREE.Color();
  function refreshColors() {
    for (const n of nodes.concat(bloom)) { const c = colorOf(n); n.core.material.color.setHex(c); n.glow.material.color.setHex(c); }
    for (const s of spaces) {
      const ws = (model.workspaces || []).find(w => w.id === s.id); if (!ws) continue;
      const col = s.sat.geometry.getAttribute('color'); let i = 0, waiting = 0;
      for (const t of ws.tabs || []) for (const p of agentsOf(t)) { if (stat(p.status) === 'blocked') waiting++; if (i < s.satCount) { tmpC.setHex(COL[stat(p.status)]); col.setXYZ(i, tmpC.r, tmpC.g, tmpC.b); i++; } }
      col.needsUpdate = true; s.waiting = waiting;
      if (s.cnt) { s.cnt.textContent = (s.agents ? String(s.agents) : '') + (waiting ? '  ! ' + waiting : ''); s.cnt.classList.toggle('warn', waiting > 0); }
    }
    waitList = [];
    for (const ws of model.workspaces || []) for (const t of ws.tabs || []) for (const p of agentsOf(t)) if (stat(p.status) === 'blocked') waitList.push({ ws: ws.id, pane: p.id });
    waitBtn.hidden = !waitList.length; waitBtn.textContent = 'Waiting for you · ' + waitList.length;
    dirty = true;
  }
  const ambientNow = () => nodes.some(n => n.status === 'working') || bloom.some(n => n.status === 'working');

  function update(m) {
    model = m;
    const wss = m.workspaces || [];
    paneSpace = new Map(); paneInfo = new Map(); orchId = null; orchInfo = null;
    for (const w of wss) for (const t of w.tabs || []) for (const p of t.panes || []) { paneInfo.set(p.id, p); if (p.agent) paneSpace.set(p.id, w.id); if (p.agent && p.name === ORCH_NAME) { orchId = w.id; orchInfo = { space: w.label || w.id, agent: p.name, status: stat(p.status), doing: p.title ? String(p.title).slice(0, 60) : '' }; } }
    const sig = JSON.stringify([orchId, wss.map(w => [w.id, w.label, (w.tabs || []).map(t => [t.id, t.label, agentsOf(t).map(p => [p.id, p.name || p.agent])])])]);
    if (sig !== structSig) { structSig = sig; buildOverview(); return; }
    for (const ws of wss) { const sp = byId.get(ws.id); if (sp) sp.status = stat(ws.status); for (const t of ws.tabs || []) { const tn = byId.get(t.id); if (tn) tn.status = stat(t.status); for (const p of agentsOf(t)) { const an = byId.get(p.id); if (an) an.status = stat(p.status); } } }
    const hubN = nodes.find(n => n.kind === 'Secretary'); if (hubN) hubN.status = orchInfo ? orchInfo.status : 'working';
    refreshColors(); if (sel) renderInsp(); renderDrawer();
  }

  function crumbsRender() {
    crumbs.replaceChildren();
    const add = (label, fn, current) => { const b = el('button', 'map-crumb', label); b.type = 'button'; if (current) b.setAttribute('aria-current', 'true'); b.addEventListener('click', fn); if (crumbs.childNodes.length) crumbs.append(el('span', 'map-sep', '›')); crumbs.append(b); };
    add('All spaces', () => { setFocus(null); }, !focusId);
    if (focusId && byId.has(focusId)) { const sp = byId.get(focusId); add(sp.name, () => { select(sp); }, sel === sp || !sel); if (sel && sel !== sp) { const t = sel.kind === 'Agent' ? sel.parent : sel; if (t && t.kind === 'Tab') add(t.name, () => select(t), sel === t); if (sel.kind === 'Agent') add(sel.name, () => select(sel), true); } }
    hint.hidden = !!focusId;
  }
  waitBtn.addEventListener('click', () => {
    if (!waitList.length) return; waitIdx = (waitIdx + 1) % waitList.length; const w = waitList[waitIdx];
    if (focusId !== w.ws) setFocus(w.ws, true); const n = byId.get(w.pane); select(n || byId.get(w.ws)); dirty = true;
  });
  const chainOf = n => { const out = []; for (let p = n; p; p = p.parent) out.unshift(p.name); return out; };
  const below = n => n.kind === 'Agent' ? 0 : n.kind === 'Secretary' ? spaces.reduce((a, s) => a + (s.agents || 0), 0) : n.kind === 'Space' ? (n.agents || 0) : (n.agents || 0);
  const NEXT = { blocked: ['Answer it', 'It is waiting for you. Open the pane and reply, or tell its orchestrator to carry on.'], working: ['Let it finish', 'Working now. Ask for a status line if you need one.'], done: ['Check the answer', 'Finished. Rate the routing Right or Wrong in the log.'], idle: ['Give it work', 'Idle. Say "tell it to ..." to route a command here.'], unknown: ['Look at the pane', 'herdr cannot tell what this one is doing.'] };
  function renderInsp() {
    insp.replaceChildren(); const n = sel; insp.hidden = !n; if (!n) return;
    insp.append(el('h3', '', n.name), el('p', 'map-k', n.kind.toUpperCase()));
    const dl = el('dl'); const row = (k, v) => { if (v) dl.append(el('dt', '', k), el('dd', '', v)); };
    row('Status', WORD[n.status] || 'Unknown'); row('Chain', chainOf(n).join(' › '));
    if (n.kind === 'Secretary' && orchInfo) { row('herdr space', orchInfo.space); row('Agent', orchInfo.agent); row('Doing', orchInfo.doing); }
    if (n.kind !== 'Agent') row('Agents', String(below(n)));
    if (n.kind === 'Tab') row('Panes', String(n.panes ?? ''));
    if (n.kind === 'Agent') { const p = paneInfo.get(n.id); if (p) { row('Agent', p.agent); row('Doing', p.title ? String(p.title).slice(0, 60) : ''); row('Folder', p.cwd ? String(p.cwd).replace(/^\/Users\/[^/]+/, '~').slice(-40) : ''); } }
    insp.append(dl);
    const ask = askBy.get(selPane());
    if (ask && ask.prompt) {
      const box = el('div', 'map-ask'); box.append(el('p', 'map-askq', ask.prompt.question || 'It is waiting for you.'));
      if (ask.prompt.options.length) { const ol = el('ul', 'map-askl'); for (const o of ask.prompt.options) ol.append(el('li', '', (o.n != null ? o.n + '. ' : (o.key ? o.key.toUpperCase() + ': ' : '')) + o.label)); box.append(ol); }
      box.append(el('p', 'hint', ask.prompt.kind === 'text' ? 'Speak your answer: it is typed to the agent.' : ask.prompt.free != null ? 'Say "option one", "yes" or "no". Any other words are typed to the agent as your answer.' : 'Say "option one", "option two" ... or "yes" or "no".'));
      if (ask.flagged && ask.flagged.length) box.append(el('p', 'hint map-risk', 'Risky: ' + String(ask.why || '').replace(/[.\s]+$/, '') + '. Speaking does not approve it; use Approve anyway in "Waiting for you".'));
      const mic = el('button', 'btn', 'Speak your answer'); mic.type = 'button';
      mic.addEventListener('click', () => { const m = document.getElementById('mic'); if (m) m.click(); });
      box.append(mic); insp.append(box);
    }
    const nx = ask && ask.prompt ? ['Answer it', 'Say your answer, or use the card at the top of the page. The prompt stays with the agent until you do.'] : n.kind === 'Secretary' ? ['Tell it what you want', 'Press the mic or type below. It picks the space, tab and agent, and the prompt travels there.'] : (NEXT[n.status] || NEXT.unknown); const p = el('p', 'map-next'); p.append(el('b', '', 'Next move: ' + nx[0]), el('br'), document.createTextNode(nx[1])); insp.append(p);
    if (n.kind === 'Space') {
      const row2 = el('div', 'map-acts');
      const b = el('button', 'btn ghost', 'Look inside'); b.type = 'button';
      b.addEventListener('click', () => {
        const more = /** @type {HTMLDetailsElement|null} */ (document.getElementById('more')); if (more) more.open = true;
        const go = () => {
          const card = document.querySelector('.sp-card[data-id="' + CSS.escape(n.id) + '"]'); if (!card) return false;
          card.scrollIntoView({ block: 'center' }); const lb = [...card.querySelectorAll('button')].find(x => x.textContent === 'Look inside'); if (lb) lb.click(); return true;
        };
        if (lookPending) document.removeEventListener('cc-spaces-painted', lookPending);
        lookPending = null;
        if (!go()) { lookPending = () => { if (go()) { document.removeEventListener('cc-spaces-painted', lookPending); lookPending = null; } }; document.addEventListener('cc-spaces-painted', lookPending); }
      });
      row2.append(b);
      if (focusId === n.id) { const c = el('button', 'btn ghost', 'Close this space view'); c.type = 'button'; c.addEventListener('click', () => setFocus(null)); row2.append(c); }
      insp.append(row2);
    }
  }
  const selPane = () => { if (!sel) return null; if (sel.kind === 'Agent') return sel.id; if (sel.kind === 'Secretary') { for (const p of paneInfo.values()) if (p.agent && p.name === ORCH_NAME) return p.id; } return null; };
  const announceSel = () => { try { document.dispatchEvent(new CustomEvent('cc-map-select', { detail: { pane_id: selPane(), kind: sel ? sel.kind : null, space_id: sel && sel.kind === 'Space' ? sel.id : null, tab_id: sel && sel.kind === 'Tab' ? sel.id : null } })); } catch { /* the map works without it */ } };
  document.addEventListener('cc-map-clear', () => { if (sel) select(null); });
  let askBy = new Map();
  document.addEventListener('cc-blocked', (/** @type {CustomEvent} */ e) => { const items = e && e.detail && Array.isArray(e.detail.items) ? e.detail.items : []; askBy = new Map(items.map(i => [i.pane_id, i])); if (sel) renderInsp(); });
  function select(n) {
    sel = n || null;
    try { announceSel(); } catch { /* not ready yet */ }
    for (const m of nodes.concat(bloom)) { if (m.edge) { m.edge.line.material.opacity = (m.kind === 'Space' && focusId && m.id !== focusId) ? .06 : .2; m.edge.line.material.color.setHex(0x8b96a0); } }
    if (n) for (let p = n; p && p.parent; p = p.parent) { p.edge.line.material.opacity = .9; p.edge.line.material.color.setHex(0x34c3b3); }
    renderInsp(); crumbsRender(); dirty = true;
  }
  function back() {
    if (sel && (sel.kind === 'Agent' || sel.kind === 'Tab')) { select(sel.parent); return; }
    if (focusId) { setFocus(null); return; }
    select(null);
  }
  function choose(n) {
    if (!n) { back(); return; }
    if (n.kind === 'Space') { if (focusId !== n.id) setFocus(n.id); else select(n); return; }
    select(n);
  }

  let yaw = -.25, pitch = .5, dist = 30, oDist = 30, tYaw = yaw, tPitch = pitch, tDist = dist, drag = null, visible = true, rotateUntil = performance.now() + 9000;
  const look = new THREE.Vector3(0, 1.2, 0), tLook = new THREE.Vector3(0, 1.2, 0);
  const dom = renderer.domElement; dom.style.touchAction = 'none';
  const wake = () => { rotateUntil = 0; dirty = true; };
  dom.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; wake(); try { dom.setPointerCapture(e.pointerId); } catch { /* ignore */ } });
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  const hit = e => { const r = dom.getBoundingClientRect(); mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(mouse, camera); const h = ray.intersectObjects(nodes.concat(bloom).map(n => n.core), false)[0]; return h ? h.object.userData.n : null; };
  dom.addEventListener('pointermove', e => {
    if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy); tYaw += dx * .005; tPitch = Math.max(.05, Math.min(1.35, tPitch + dy * .004)); dirty = true; return; }
    const n = hit(e); if (n !== hover) { hover = n; dom.style.cursor = n ? 'pointer' : 'grab'; dirty = true; }
  });
  dom.addEventListener('pointerup', e => { const moved = drag ? drag.moved : 0; drag = null; if (moved < 5) choose(hit(e)); });
  dom.addEventListener('pointerleave', () => { if (hover) { hover = null; dirty = true; } });
  dom.addEventListener('wheel', e => { e.preventDefault(); tDist = Math.max(8, Math.min(90, tDist + e.deltaY * .02)); wake(); }, { passive: false });
  dom.style.cursor = 'grab';
  stage.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (sel || focusId) { e.preventDefault(); back(); } return; }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      if (!spaces.length) return; e.preventDefault();
      const i = spaces.findIndex(s => s.id === focusId), d = e.key === 'ArrowRight' ? 1 : -1, next = spaces[(i < 0 ? (d > 0 ? 0 : spaces.length - 1) : (i + d + spaces.length) % spaces.length)];
      setFocus(next.id); return;
    }
    if (e.key === 'Enter' && sel && sel.kind === 'Space' && focusId !== sel.id) { e.preventDefault(); setFocus(sel.id); }
  });
  function resize() { const w = stage.clientWidth, h2 = stage.clientHeight; if (!w || !h2) return; renderer.setSize(w, h2, false); camera.aspect = w / h2; camera.updateProjectionMatrix(); dirty = true; }
  if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(stage); resize();
  if (typeof IntersectionObserver === 'function') new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) dirty = true; }, { threshold: 0 }).observe(stage);

  const glowSprite = () => { const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); g.scale.setScalar(1.1); world.add(g); return g; };
  const ping = n => { if (n) pulses.push({ n, t: 0 }); };
  function send(from, to) {
    if (!from || !to) return;
    const path = []; for (let p = to; p && p !== from; p = p.parent) path.unshift(p);
    if (!path.length || path.length > 8) return;
    packets.push({ g: glowSprite(), path, seg: 0, t: 0 });
  }

  // BEGIN parse-allocation (tested by tests/unit/map_flow.test.mjs)
  function parseAllocation(reply, agentNames, tabLabels, spaceLabels) {
    const text = String(reply == null ? '' : reply).slice(0, 2000);
    const SEP = /\s*(?:\u203A|\u2192|\u00BB|\s>\s)\s*/;
    const line = text.split('\n').find(l => SEP.test(l)) || '';
    if (!line) return { agent: null, tab: null, space: null };
    const parts = line.split(SEP).map(x => x.replace(/[`*_"]/g, '').trim()).filter(Boolean);
    const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const find = (hay, names) => {
      let best = null, at = Infinity; const low = hay.toLowerCase();
      for (const n of names) {
        if (typeof n !== 'string' || n.trim().length < 2) continue;
        const m = new RegExp('(?<![\\w-])' + esc(n.trim().toLowerCase()) + '(?![\\w-])').exec(low);
        if (m && (m.index < at || (m.index === at && n.length > best.length))) { best = n; at = m.index; }
      }
      return best;
    };
    const last = parts[parts.length - 1] || '';
    const agent = parts.length >= 2 ? find(last, agentNames) : null;
    const tab = parts.length >= 3 ? find(parts[parts.length - 2], tabLabels) : null;
    const space = find(parts[0], spaceLabels);
    return { agent, tab, space };
  }
  // END parse-allocation
  function clearArcs() { for (const r of arcs) disposeArc(r); arcs.length = 0; }
  function disposeArc(r) { world.remove(r.line); r.line.geometry.dispose(); r.line.material.dispose(); for (const g of [r.head, ...r.trail]) { world.remove(g); g.material.dispose(); } }
  let flowTimer = null;
  function say(text) { flow.hidden = !text; flow.textContent = text || ''; clearTimeout(flowTimer); if (text) flowTimer = setTimeout(() => { flow.hidden = true; }, 8000); }
  function arcFlight(from, to, caption) {
    if (!from || !to || from === to) return;
    const a = from.core.position.clone(), b = to.core.position.clone(), mid = a.clone().lerp(b, .5); mid.y += 2.2 + a.distanceTo(b) * .3;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const line = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, .06, 6, false), new THREE.MeshBasicMaterial({ color: 0xa99cff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    world.add(line);
    const head = glowSprite(); head.material.color.setHex(0xffe08a); head.scale.setScalar(2.2);
    const trail = []; for (let i = 0; i < 5; i++) { const g = glowSprite(); g.material.color.setHex(0xa99cff); g.scale.setScalar(1.7 - i * .24); g.material.opacity = .55 - i * .1; trail.push(g); }
    arcs.push({ curve, line, head, trail, from, to, age: 0, dur: REDUCED ? .01 : 2.2, arrived: false });
    if (caption) say(caption);
    dirty = true;
  }
  function tickArcs(dt) {
    for (let i = arcs.length - 1; i >= 0; i--) {
      const r = arcs[i]; r.age += dt; const k = Math.min(1, r.age / r.dur), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      r.curve.getPoint(e, r.head.position); r.head.visible = k < 1 && !REDUCED;
      r.trail.forEach((g, j) => { r.curve.getPoint(Math.max(0, e - (j + 1) * .045), g.position); g.visible = k < 1 && !REDUCED; });
      r.line.material.opacity = k < 1 ? .55 * Math.min(1, r.age / .25) : Math.max(0, .55 * (1 - (r.age - r.dur) / 1.6));
      if (!r.arrived && k >= 1) { r.arrived = true; ping(r.to); }
      if (r.age > r.dur + 1.6) { disposeArc(r); arcs.splice(i, 1); }
    }
  }

  const orbR = new THREE.WebGLRenderer({ canvas: orbCanvas, antialias: true, alpha: true, powerPreference: 'low-power' }); orbR.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5)); orbR.setSize(80, 80, false);
  const orbS = new THREE.Scene(), orbCam = new THREE.PerspectiveCamera(32, 1, .1, 10); orbCam.position.z = 4.1;
  const U = { uTime: { value: 0 }, uLevel: { value: 0 }, uA: { value: new THREE.Color(0x3a4a52) }, uB: { value: new THREE.Color(0x6f8c96) } };
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 14), new THREE.ShaderMaterial({ uniforms: U, transparent: true,
    vertexShader: 'uniform float uTime,uLevel;varying vec3 vN;varying float vD;float nz(vec3 p){return sin(p.x*2.1+uTime*1.3)*sin(p.y*2.3-uTime*1.1)*sin(p.z*2.0+uTime*.9);}void main(){vec3 p=position;float d=nz(p*1.6)*(.07+uLevel*.5);p+=normal*d;vD=d;vN=normalize(normalMatrix*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}',
    fragmentShader: 'uniform vec3 uA,uB;varying vec3 vN;varying float vD;void main(){float f=pow(1.-abs(vN.z),2.2);vec3 c=mix(uA,uB,smoothstep(-.15,.25,vD)+f*.5);c+=f*uB*.9;gl_FragColor=vec4(c,.95);}' }));
  orbS.add(orb);
  const ORB = { idle: [0x3a4a52, 0x6f8c96, 'Idle'], listening: [0x34c3b3, 0x7aa2ff, 'Listening'], thinking: [0xa99cff, 0xff7d9a, 'Working on it'], sent: [0x58d27f, 0x34c3b3, 'Sent'], attention: [0xf0a24a, 0xff7d6e, 'Needs you'] };
  const MAPV = { idle: 'idle', listening: 'listening', hearing: 'listening', processing: 'thinking', heard: 'thinking', editing: 'thinking', needs_click: 'attention', sent: 'sent', cancelled: 'idle', blocked: 'attention', error: 'attention' };
  let orbState = 'idle', micLevel = 0, orbLevel = 0, orbDirty = true; const cA = new THREE.Color(), cB = new THREE.Color(); let sentTimer = null;
  function setOrb(vs) { const k = MAPV[vs] || 'idle'; if (k === orbState) return; orbState = k; orbDirty = true; cA.setHex(ORB[k][0]); cB.setHex(ORB[k][1]); orbText.textContent = ORB[k][2]; if (k === 'sent') { clearTimeout(sentTimer); sentTimer = setTimeout(() => setOrb('idle'), 1500); } }
  cA.setHex(ORB.idle[0]); cB.setHex(ORB.idle[1]);

  let base = false, lastStateAt = 0, stateTimer = null; const cmdSeen = new Map();
  function takeState(m) { if (!m || !Array.isArray(m.workspaces)) return; lastStateAt = Date.now(); update(m); }
  if (typeof EventSource === 'function') {
    const es = new EventSource('/events');
    es.addEventListener('state', e => {
      let p; try { p = JSON.parse(e.data); } catch { return; }
      if (!p || !p.model) return;
      if (Date.now() - lastStateAt > 450) takeState(p.model); else { clearTimeout(stateTimer); stateTimer = setTimeout(() => takeState(p.model), 450); }
    });
    es.addEventListener('command', e => { let p; try { p = JSON.parse(e.data); } catch { return; } if (!p || !base) return; if (p.type === 'upsert' && p.command) onCommand(p.command, false); else if (p.type === 'snapshot' && Array.isArray(p.commands)) for (const c of p.commands) if (!cmdSeen.has(c.id)) cmdSeen.set(c.id, c.status); });
    es.addEventListener('voice', e => { let p; try { p = JSON.parse(e.data); } catch { return; } if (!p) return; if (p.type === 'state' && p.state && typeof p.state.state === 'string') setOrb(p.state.state); else if (p.type === 'level' && typeof p.value === 'number') micLevel = Math.max(0, Math.min(1, p.value)); });
  }
  async function pollState() { if (document.hidden) return; const s = await getJson('/api/state'); if (s && s.model) takeState(s.model); }
  const flowDone = new Set();
  function allocatedNode(reply) {
    if (!model) return null;
    const names = [], tabsL = [], spL = []; const byName = new Map(), byTab = new Map(), bySp = new Map();
    for (const w of model.workspaces || []) { if (w.label) { spL.push(w.label); bySp.set(w.label.toLowerCase(), w); } for (const t of w.tabs || []) { if (t.label) { tabsL.push(t.label); byTab.set(t.label.toLowerCase(), t); } for (const p of t.panes || []) if (p.agent && p.name && p.name !== ORCH_NAME) { names.push(p.name); byName.set(p.name.toLowerCase(), p); } } }
    const r = parseAllocation(reply, names, tabsL, spL);
    if (r.agent) { const p = byName.get(r.agent.toLowerCase()); const n = p && (byId.get(p.id) || byId.get(paneSpace.get(p.id))); if (n) return { node: n, name: r.agent }; }
    if (r.tab) { const t = byTab.get(r.tab.toLowerCase()); const n = t && byId.get(t.id); if (n) return { node: n, name: r.tab }; }
    if (r.space) { const w = bySp.get(r.space.toLowerCase()); const n = w && byId.get(w.id); if (n) return { node: n, name: r.space }; }
    return null;
  }
  function onCommand(c, firstLook) {
    const prev = cmdSeen.get(c.id); cmdSeen.set(c.id, c.status);
    if (firstLook || !base || prev === c.status) return;
    const sn = nodes.find(n => n.kind === 'Secretary'), orch = orchId ? sn : null;
    if ((c.status === 'sent' || c.status === 'done') && c.routedTo) {
      const leaf = byId.get(c.routedTo.pane_id) || byId.get(paneSpace.get(c.routedTo.pane_id));
      if (leaf) { send(sn, leaf); if (c.status === 'done') ping(leaf); }
    }
    if (c.status === 'done' && !c.routedTo && orch && c.reply && !flowDone.has(c.id + 'a')) {
      flowDone.add(c.id + 'a'); if (flowDone.size > 400) flowDone.clear();
      const hit = allocatedNode(c.reply);
      if (hit) arcFlight(sn, hit.node, HUB_NAME + ' \u2192 ' + hit.name + (c.text ? ': \u201C' + String(c.text).slice(0, 70) + (String(c.text).length > 70 ? '...' : '') + '\u201D' : ''));
      else ping(orch);
    }
  }
  async function pollCommands() {
    if (document.hidden || !nodes.length) return; const j = await getJson('/api/commands?limit=20'); if (!j || !Array.isArray(j.commands)) return;
    for (const c of j.commands) onCommand(c, false);
    base = true;
  }
  pollState(); setInterval(() => { if (Date.now() - lastStateAt > 8000) pollState(); }, 8000);
  pollCommands(); setInterval(pollCommands, 3000);

  const tmp = new THREE.Vector3();
  const prio = n => (n === sel ? 100 : n === hover ? 95 : n.id === focusId ? 90 : n.kind === 'Secretary' ? 80 : n.kind === 'Space' ? (n.waiting ? 70 : 40) + Math.min(20, (n.agents || 0) * .5) : n.kind === 'Tab' ? 45 : 30);
  let labelPlan = new Map(), planAt = 0;
  function planLabels(now) {
    const w = stage.clientWidth, hh = stage.clientHeight, cands = [];
    for (const n of nodes.concat(bloom)) {
      if (!n.lbl) continue;
      if (n.kind === 'Agent' && n !== sel && n !== hover && n.parent !== (sel && (sel.kind === 'Tab' ? sel : sel.kind === 'Agent' ? sel.parent : null))) { if (bloom.filter(x => x.kind === 'Agent').length > 14) continue; }
      tmp.copy(n.core.position); world.localToWorld(tmp); tmp.project(camera);
      if (tmp.z >= 1 || tmp.x < -1.05 || tmp.x > 1.05 || tmp.y < -1.05 || tmp.y > 1.05) continue;
      const x = (tmp.x * .5 + .5) * w, y = (-tmp.y * .5 + .5) * hh + SIZE[n.kind] * 34 * n.base + 3, wd = (n.lbl.textContent.length) * 6.4 + 10;
      cands.push({ n, x, y, wd, p: prio(n) - tmp.z * 8 });
    }
    cands.sort((a, b) => b.p - a.p);
    const placed = [], plan = new Map();
    for (const c of cands) {
      const r = { l: c.x - c.wd / 2, r: c.x + c.wd / 2, t: c.y, b: c.y + 15 };
      if (c.p < 90 && placed.some(q => r.l < q.r && r.r > q.l && r.t < q.b && r.b > q.t)) continue;
      placed.push(r); plan.set(c.n, c);
    }
    labelPlan = plan; planAt = now;
  }
  function placeLabels() {
    for (const n of nodes.concat(bloom)) {
      if (!n.lbl) continue; const c = labelPlan.get(n);
      if (!c) { n.lbl.style.opacity = 0; continue; }
      tmp.copy(n.core.position); world.localToWorld(tmp); tmp.project(camera);
      const w = stage.clientWidth, hh = stage.clientHeight;
      n.lbl.style.opacity = (n.kind === 'Space' && focusId && n.id !== focusId ? .4 : 1) * (n.kind === 'Agent' || n.kind === 'Tab' ? .85 : 1);
      n.lbl.style.transform = 'translate(-50%,0) translate(' + ((tmp.x * .5 + .5) * w) + 'px,' + ((-tmp.y * .5 + .5) * hh + SIZE[n.kind] * 34 * n.base + 3) + 'px)';
      n.lbl.classList.toggle('sel', n === sel);
    }
    if (hover && !hover.lbl) { tmp.copy(hover.core.position); world.localToWorld(tmp); tmp.project(camera); hoverLbl.hidden = false; hoverLbl.textContent = hover.name + ' (' + (WORD[hover.status] || 'Unknown').toLowerCase() + ')'; hoverLbl.style.transform = 'translate(-50%,0) translate(' + ((tmp.x * .5 + .5) * stage.clientWidth) + 'px,' + ((-tmp.y * .5 + .5) * stage.clientHeight + 12) + 'px)'; } else hoverLbl.hidden = true;
  }

  let last = 0, lastOrb = 0, prevT = 0;
  const settled = () => Math.abs(tYaw - yaw) < 5e-4 && Math.abs(tPitch - pitch) < 5e-4 && Math.abs(tDist - dist) < .02 && look.distanceTo(tLook) < .02;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || !visible) { prevT = now; return; }
    const dt = Math.min((now - prevT) / 1000, .05); prevT = now; const t = now / 1000;
    const rotating = !REDUCED && now < rotateUntil && !focusId && !sel;
    const moving = !!drag || (!rotating && !settled()) || packets.length || arcs.length || pulses.length || bloomAnim > 0;
    const ambient = !REDUCED && ambientNow() && document.hasFocus();
    const gap = moving ? 0 : rotating ? 33 : ambient ? 120 : Infinity;
    if (dirty || now - last >= gap) {
      const camWork = dirty || moving || rotating; last = now; dirty = false;
      if (rotating && !drag) tYaw += .0012 * (dt * 60);
      const k = 1 - Math.pow(.001, dt); yaw += (tYaw - yaw) * k; pitch += (tPitch - pitch) * k; dist += (tDist - dist) * k; look.lerp(tLook, k);
      camera.position.set(look.x + Math.sin(yaw) * Math.cos(pitch) * dist, look.y + Math.sin(pitch) * dist, look.z + Math.cos(yaw) * Math.cos(pitch) * dist); camera.lookAt(look);
      if (bloomAnim > 0) bloomAnim = Math.max(0, bloomAnim - dt);
      const grow = bloomAnim > 0 ? 1 - bloomAnim / .35 : 1;
      for (const n of nodes) { const pulse = (n.status === 'working' || (n.waiting && n.kind === 'Space')) && !REDUCED ? Math.sin(t * (n.waiting ? 4 : 2.4) + n.core.position.x) * (n.waiting ? .14 : .07) : 0; n.core.scale.setScalar(n.base * (n === sel ? 1.3 : n === hover ? 1.15 : 1) * (1 + pulse)); if (n.ring) n.ring.rotation.z = t * .4; }
      for (const n of bloom) n.core.scale.setScalar(Math.max(.01, grow) * (n === sel ? 1.5 : n === hover ? 1.25 : 1) * (1 + (n.status === 'working' && !REDUCED ? Math.sin(t * 2.4 + n.core.position.x) * .08 : 0)));
      for (let i = pulses.length - 1; i >= 0; i--) { const p = pulses[i]; p.t += dt; const kk = p.t / .9; if (kk >= 1) { p.n.glow.scale.setScalar(SIZE[p.n.kind] * 6); pulses.splice(i, 1); } else p.n.glow.scale.setScalar(SIZE[p.n.kind] * (6 + Math.sin(kk * Math.PI) * 8)); }
      tickArcs(dt);
      for (let i = packets.length - 1; i >= 0; i--) { const p = packets[i], hop = p.path[p.seg]; p.t += dt * .75; if (p.t >= 1) { p.t = 0; ping(hop); p.seg++; if (p.seg >= p.path.length) { world.remove(p.g); p.g.material.dispose(); packets.splice(i, 1); continue; } } p.path[p.seg].edge.curve.getPoint(p.t, p.g.position); p.g.scale.setScalar(.9 + Math.sin(p.t * Math.PI) * .5); }
      if (camWork) { if (now - planAt > 120 || moving) planLabels(now); placeLabels(); }
      renderer.render(scene, camera);
    }
    const orbGap = orbState === 'idle' ? Infinity : 33;
    if (orbDirty || now - lastOrb >= orbGap) {
      lastOrb = now; orbDirty = false;
      const target = orbState === 'listening' ? .1 + micLevel * .6 + Math.abs(Math.sin(t * 9)) * .12 : orbState === 'thinking' ? .14 + Math.sin(t * 5) * .05 : .03;
      orbLevel += (target - orbLevel) * .3; U.uTime.value = t; U.uLevel.value = orbLevel; U.uA.value.lerp(cA, .2); U.uB.value.lerp(cB, .2);
      orb.rotation.y = t * .3; orb.rotation.x = t * .12; orbR.render(orbS, orbCam);
      if (Math.abs(U.uA.value.r - cA.r) + Math.abs(U.uA.value.g - cA.g) + Math.abs(U.uA.value.b - cA.b) > .01) orbDirty = true;
    }
  }
  requestAnimationFrame(frame);
})();
