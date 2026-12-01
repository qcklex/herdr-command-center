(function () {
  'use strict';
  const panel = document.getElementById('pview');
  if (!panel) return;
  /** @type {(id:string)=>any} */
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max);
  const ID = /^[A-Za-z0-9:_-]{1,40}$/;
  const title = $('pv-title'), eyebrow = $('pv-eyebrow'), sub = $('pv-sub'), body = $('pv-body'), seg = $('pv-seg'), closeBtn = $('pv-close'), refreshBtn = $('pv-refresh');

  const S = { kind: null, id: null, space: null, view: null, data: null, sig: '', app: null, timer: null, token: 0, full: false };

  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return 'just now'; if (s < 5400) return Math.round(s / 60) + ' min ago'; if (s < 129600) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' days ago';
  }

  function mark() {
    for (const n of document.querySelectorAll('[data-sel]')) n.removeAttribute('data-sel');
    if (panel.hidden || !S.id) return;
    const q = S.kind === 'tab' ? '.tab[data-tab="' + S.id + '"]' : '.card[data-ws="' + S.id + '"]';
    const n = document.querySelector(q); if (n) n.setAttribute('data-sel', '1');
  }

  function say(text, cls) { body.replaceChildren(el('p', cls || 'hint', text)); }

  function drawSpace(d) {
    body.replaceChildren(); seg.hidden = true;
    const s = d.space || {};
    eyebrow.textContent = 'Space'; title.textContent = str(s.label, 80); sub.textContent = (s.tabs || 0) + ' tabs, ' + (s.panes || 0) + ' panes, ' + str(s.status, 20);
    const ul = el('ul', 'pv-tabs');
    for (const t of d.tabs || []) {
      const li = el('li', 'pv-row');
      const b = el('button', 'pv-open'); b.type = 'button'; b.dataset.tip = 'Open ' + str(t.label, 60) + ' in this panel: its running app, latest render and what to test.';
      const head = el('div', 'pv-rowhead'); head.append(el('b', '', str(t.label, 80)), el('span', 'pv-st', str(t.status, 20)));
      b.append(head);
      if (t.agents && t.agents.length) b.append(el('small', '', t.agents.map(a => str(a, 40)).join(', ')));
      if (t.hasProject) {
        b.append(el('small', 'pv-folder', (t.folders || []).map(f => str(f, 120)).join('  ·  ')));
        if (t.render && t.render.url && /^\/api\/preview\/image\?tab_id=[A-Za-z0-9%:_-]+&v=\d+$/.test(t.render.url)) { const im = el('img', 'pv-thumb'); im.alt = 'Latest render of ' + str(t.label, 60); im.loading = 'lazy'; im.src = t.render.url; b.append(im); }
        const facts = []; if (t.apps) facts.push(t.apps + (t.apps === 1 ? ' app running' : ' apps running')); if (t.render) facts.push('render ' + ago(t.render.mtime)); if (t.brief && t.brief.title) facts.push('asked: ' + str(t.brief.title, 90));
        if (facts.length) b.append(el('small', 'pv-facts', facts.join('  ·  ')));
      } else b.append(el('small', 'pv-folder', 'No project folder (the agents run from your home folder).'));
      b.addEventListener('click', () => pick('tab', t.id, s.id));
      li.append(b); ul.append(li);
    }
    body.append(ul);
    if (!(d.tabs || []).length) say('This space has no tabs.');
  }

  function views() { const v = []; v.push(['live', 'Live app']); v.push(['render', 'Latest render']); v.push(['test', 'What to test']); return v; }
  function defaultView(d) { return d.apps && d.apps.length ? 'live' : d.render ? 'render' : d.brief ? 'test' : 'live'; }

  function drawSeg() {
    seg.hidden = false; seg.replaceChildren();
    for (const [key, label] of views()) {
      const b = el('button', 'pv-seg-b', label); b.type = 'button'; b.setAttribute('aria-pressed', S.view === key ? 'true' : 'false');
      b.dataset.tip = key === 'live' ? 'Click through the running app of this project, inside this panel.' : key === 'render' ? 'The newest screenshot this project produced.' : 'What was asked to be built or fixed here, to check it by hand.';
      b.addEventListener('click', () => { S.view = key; draw(); });
      seg.append(b);
    }
  }

  function drawLive(d) {
    const apps = d.apps || [];
    if (!apps.length) { body.append(el('p', 'hint', 'No app is running for this project right now. Start it in the tab (for example its dev server) and it shows up here within a few seconds. Only servers started from this project\'s folder are listed.')); return; }
    if (!S.app || !apps.some(a => a.port === S.app)) S.app = apps[0].port;
    const a = apps.find(x => x.port === S.app) || apps[0];
    const bar = el('div', 'pv-bar');
    if (apps.length > 1) {
      const sel = el('select'); sel.setAttribute('aria-label', 'Running app'); sel.dataset.tip = 'Choose which running app of this project to show.';
      for (const x of apps) { const o = el('option', '', ':' + x.port + (x.title ? '  ' + str(x.title, 40) : '')); o.value = String(x.port); if (x.port === a.port) o.selected = true; sel.append(o); }
      sel.addEventListener('change', () => { S.app = Number(sel.value) || null; S.sig = ''; draw(); });
      bar.append(sel);
    }
    bar.append(el('span', 'pv-addr', 'http://127.0.0.1:' + Number(a.port)), el('small', '', str(a.title, 80)));
    const reload = el('button', 'btn ghost', 'Reload app'); reload.type = 'button'; reload.dataset.tip = 'Load the app in the panel again (use it after the agent changed something).';
    reload.addEventListener('click', () => { const f = body.querySelector('iframe'); if (f) f.setAttribute('src', f.getAttribute('src')); });
    const out = el('button', 'btn ghost', 'Open in browser'); out.type = 'button'; out.dataset.tip = 'Open this app in your default browser.';
    out.addEventListener('click', async () => {
      out.disabled = true;
      let ok;
      try { const r = await fetch('/api/preview/open', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tab_id: d.tab && d.tab.id, port: Number(a.port) }) }); ok = r.ok; } catch { ok = false; }
      out.disabled = false; out.textContent = ok ? 'Opened in browser' : 'Could not open it';
    });
    bar.append(reload, out);
    body.append(bar);
    if (!a.frameable) { body.append(el('p', 'hint', 'This app does not allow being shown inside another page. Use Open in browser to try it.')); return; }
    const f = el('iframe', 'pv-frame'); f.title = 'Live app of ' + str(d.tab && d.tab.label, 60);
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms'); f.setAttribute('referrerpolicy', 'no-referrer'); f.setAttribute('loading', 'lazy');
    f.src = 'http://127.0.0.1:' + Number(a.port) + '/';
    body.append(f);
  }

  function drawRender(d) {
    const r = d.render;
    if (!r || !/^\/api\/preview\/image\?tab_id=[A-Za-z0-9%:_-]+&v=\d+$/.test(String(r.url))) { body.append(el('p', 'hint', 'No screenshot found for this project yet. The panel looks for the newest screenshot-like image in the project folders and in the screenshots folder next to them.')); return; }
    const fig = el('figure', 'pv-fig' + (S.full ? ' full' : ''));
    const im = el('img'); im.alt = 'Latest render: ' + str(r.name, 120); im.src = r.url; im.tabIndex = 0; im.dataset.tip = 'Click to switch between fit-to-panel and full size.';
    const toggle = () => { S.full = !S.full; fig.classList.toggle('full', S.full); };
    im.addEventListener('click', toggle); im.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    const cap = el('figcaption'); cap.append(el('b', '', str(r.name, 120)), el('small', '', str(r.where, 160) + '  ·  ' + ago(r.mtime)));
    fig.append(im, cap); body.append(fig);
  }

  function drawTest(d) {
    const b = d.brief;
    if (!b) { body.append(el('p', 'hint', 'No brief found next to this project (a brief.md, fix-brief.md or task.md in the project folder or the task folder above it).')); return; }
    body.append(el('h4', 'pv-h', str(b.title || 'What was asked', 140)), el('small', 'pv-facts', str(b.file, 160) + '  ·  ' + ago(b.mtime)));
    const ol = el('ol', 'pv-items'); for (const t of b.items || []) ol.append(el('li', '', str(t, 240)));
    body.append(ol);
    if (!(b.items || []).length) body.append(el('p', 'hint', 'The brief has no list to show. Open it in your editor for the full text.'));
    body.append(el('p', 'hint', 'Try these in the Live app view. The list is the newest brief found; the agents may have changed the plan since.'));
  }

  function drawTab(d) {
    eyebrow.textContent = 'Tab  ·  ' + str(d.space && d.space.label, 60); title.textContent = str(d.tab && d.tab.label, 80);
    sub.textContent = (d.folders || []).map(f => str(f, 120)).join('  ·  ');
    body.replaceChildren();
    if (!d.hasProject) { seg.hidden = true; body.append(el('p', 'hint', str(d.note, 300))); return; }
    if (!S.view) S.view = defaultView(d);
    drawSeg();
    if (S.view === 'live') drawLive(d); else if (S.view === 'render') drawRender(d); else drawTest(d);
  }

  function draw() {
    const d = S.data; if (!d) return;
    if (!d.ok) { seg.hidden = true; title.textContent = ''; say(str(d.note || 'Nothing to show.', 300)); return; }
    if (d.kind === 'space') drawSpace(d); else drawTab(d);
  }

  async function load(force) {
    if (panel.hidden || !S.id) return;
    const my = ++S.token;
    const d = await getJson('/api/preview?' + (S.kind === 'tab' ? 'tab_id=' : 'space_id=') + encodeURIComponent(S.id));
    if (my !== S.token || panel.hidden) return;
    if (!d) { if (!S.data) say('The panel could not reach the app.', 'hint warn'); return; }
    if (d.enabled === false) { say('The project panel is not on in this build.'); return; }
    const sig = JSON.stringify(d);
    if (!force && sig === S.sig) return;
    S.sig = sig; S.data = d; draw();
  }
  function schedule() { clearTimeout(S.timer); if (!panel.hidden) S.timer = setTimeout(async () => { await load(false); schedule(); }, 6000); }

  function open(kind, id, space) {
    if (!ID.test(String(id))) return;
    const changed = S.kind !== kind || S.id !== id;
    S.kind = kind; S.id = id; S.space = space || null;
    if (changed) { S.view = null; S.data = null; S.sig = ''; S.app = null; S.full = false; title.textContent = ''; eyebrow.textContent = kind === 'tab' ? 'Tab' : 'Space'; sub.textContent = ''; seg.hidden = true; say('Looking for the project…'); }
    panel.hidden = false; document.body.classList.add('pview-open'); mark();
    load(true).then(schedule);
  }
  function close() {
    panel.hidden = true; document.body.classList.remove('pview-open'); clearTimeout(S.timer); S.token++;
    S.kind = null; S.id = null; S.data = null; S.sig = ''; body.replaceChildren(); mark();
    try { document.dispatchEvent(new CustomEvent('cc-dash-select', { detail: { kind: null } })); } catch { /* ignore */ }
  }
  function pick(kind, id, space) { try { document.dispatchEvent(new CustomEvent('cc-dash-select', { detail: kind === 'tab' ? { kind: 'Tab', tab_id: id, space_id: space } : { kind: 'Space', space_id: id } })); } catch { open(kind, id, space); } }

  document.addEventListener('cc-dash-select', (/** @type {CustomEvent} */ e) => {
    const d = (e && e.detail) || {};
    if (d.kind === 'Tab' && typeof d.tab_id === 'string') open('tab', d.tab_id, d.space_id);
    else if (d.kind === 'Space' && typeof d.space_id === 'string') open('space', d.space_id);
  });
  document.addEventListener('cc-map-clear', () => { if (!panel.hidden) close(); });
  closeBtn.addEventListener('click', close);
  refreshBtn.addEventListener('click', () => { S.sig = ''; load(true); });
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  setInterval(mark, 1500);
})();
