(function () {
  'use strict';
  const anchor = document.querySelector('#command .vgrid');
  if (!anchor || !anchor.parentNode) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max);
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }

  const bar = el('div', 'selbar'); bar.hidden = true; bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite'); bar.id = 'selbar';
  const text = el('p', 'selbar-text'); const clear = el('button', 'btn ghost', 'Send to the Spaces Orchestrator instead'); clear.type = 'button';
  bar.append(text, clear);
  anchor.parentNode.insertBefore(bar, anchor);

  let pick = null, lastPost = 0, timer = null;
  const heading = document.getElementById('h-cmd'); const base = heading ? heading.textContent : '';
  function tell(text) { try { document.dispatchEvent(new CustomEvent('cc-map-pick', { detail: { text: text || '' } })); } catch { /* the page part is optional */ } }
  function paint(t) {
    tell(pick && t && t.ok && t.orchestrator ? str(t.orchestrator.name, 80) + (t.scope === 'pane' ? '' : ', orchestrator of ' + (t.scope === 'tab' ? 'tab ' + str(t.orchestrator.tab, 60) : 'space ' + str(t.space, 60))) : '');
    if (heading) heading.textContent = pick && t && t.ok && t.orchestrator ? 'Tell ' + str(t.orchestrator.name, 80) : base;
    if (!pick || !t) { bar.hidden = true; bar.classList.remove('bad'); return; }
    bar.hidden = false; bar.classList.toggle('bad', !t.ok);
    text.replaceChildren();
    if (t.ok && t.orchestrator) {
      const o = t.orchestrator, tail = '. Not to the Spaces Orchestrator.';
      if (t.scope === 'pane') text.append('What you say or type goes to ', el('b', '', str(o.name, 80)), ' (tab ' + str(o.tab, 80) + ' in the ', el('b', '', str(t.space, 80)), ' space)' + tail);
      else if (t.scope === 'tab') text.append('What you say or type goes to ', el('b', '', str(o.name, 80)), ', the orchestrator of the tab ', el('b', '', str(o.tab, 80)), ' in the ', el('b', '', str(t.space, 80)), ' space' + tail);
      else text.append('What you say or type goes to ', el('b', '', str(o.name, 80)), ', the orchestrator of the ', el('b', '', str(t.space, 80)), ' space' + (o.tab ? ' (tab ' + str(o.tab, 80) + ')' : '') + tail);
    } else {
      text.append('Selected: ', el('b', '', str(t.space || 'something on the map', 80)), '. ' + str(t.note, 240));
    }
  }
  async function sync(force) {
    clearTimeout(timer);
    if (!pick) { if (lastPost) { lastPost = 0; await post('/api/map/target', { workspace_id: null }); } paint(null); return; }
    let r;
    if (force || Date.now() - lastPost > 30000) { lastPost = Date.now(); r = await post('/api/map/target', pick); }
    else r = await getJson('/api/map/target');
    if (!r || r.ok === false) { if (r && r.error && r.error.code === 'not_supported') { pick = null; paint(null); return; } paint(null); }
    else {
      const t = r.target || null;
      if (!t) { lastPost = 0; }
      paint(t);
    }
    timer = setTimeout(() => sync(false), 5000);
  }
  const idOf = v => (typeof v === 'string' && v ? v : null);
  const onSelect = e => {
    const d = (e && e.detail) || {};
    const next = d.kind === 'Space' && idOf(d.space_id) ? { workspace_id: d.space_id } : d.kind === 'Tab' && idOf(d.tab_id) ? { tab_id: d.tab_id } : d.kind === 'Agent' && idOf(d.pane_id) ? { pane_id: d.pane_id } : null;
    const same = (a, b) => (!a && !b) || (a && b && JSON.stringify(a) === JSON.stringify(b));
    if (same(next, pick)) return;
    pick = next; sync(true);
  };
  document.addEventListener('cc-map-select', onSelect); document.addEventListener('cc-dash-select', onSelect);
  clear.addEventListener('click', () => { document.dispatchEvent(new CustomEvent('cc-map-clear')); pick = null; sync(true); });
})();
