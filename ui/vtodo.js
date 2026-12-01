(function () {
  'use strict';
  const box = /** @type {HTMLDetailsElement} */ (document.getElementById('vtodo')), body = document.getElementById('vtodo-body'), count = document.getElementById('vtodo-n');
  if (!box || !body || !count) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max);
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  const when = ms => { if (!Number.isFinite(ms) || ms <= 0) return ''; const d = new Date(ms); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const SUB = 'Second brain, Notion and tabs';
  let timer = null;

  const openState = {};
  function source(title, hint) {
    const sec = el('details', 'vt-source'); sec.dataset.source = title;
    const sum = el('summary', '', ''); sum.append(el('b', 'vt-src-h', title), el('span', 'vt-meta', ''));
    sec.append(sum); if (hint) sec.append(el('p', 'hint', hint));
    sec.addEventListener('toggle', () => { openState[title] = sec.open; });
    return sec;
  }
  function done(sec, n, note) {
    sec.querySelector('summary .vt-meta').textContent = ' ' + (note || n + ' open');
    const title = sec.dataset.source;
    sec.open = Object.prototype.hasOwnProperty.call(openState, title) ? openState[title] : n > 0 && n <= 12;
    return [sec, n];
  }
  function fileBlock(title, meta, items, foot, open) {
    const det = el('details', 'vt-file'); det.open = open;
    const sum = el('summary', '', ''); sum.append(el('b', '', title), el('span', 'vt-meta', ' ' + meta));
    det.append(sum);
    const ul = el('ul', 'vt-list'); let last = null;
    for (const it of items.slice(0, 300)) {
      if (it.heading && it.heading !== last) { last = it.heading; ul.append(el('li', 'vt-head', str(it.heading, 120))); }
      const li = el('li', 'vt-item'); li.append(el('span', 'vt-box', '☐'), el('span', 'vt-text', str(it.text, 300))); ul.append(li);
    }
    det.append(ul); if (foot) det.append(el('p', 'hint vt-src', foot));
    return det;
  }

  function paintVault(d) {
    const sec = source('Second brain', 'From Obsidian, read only: every open checkbox on your project, task and to-do pages. Tick or fix an item on its page in Obsidian.');
    if (!d || d.ok === false) { sec.append(el('p', 'none-note', 'Could not read the second brain. Try again in a moment.')); return done(sec, 0, 'could not be read'); }
    if (!d.enabled) { sec.append(el('p', 'none-note', 'Not switched on in this build. The desktop app reads the second brain.')); return done(sec, 0, 'not switched on'); }
    if (!d.found) { sec.append(el('p', 'none-note', 'The second brain folder was not found, so there is nothing to list. Nothing was changed.')); return done(sec, 0, 'folder not found'); }
    const open = Number(d.open) || 0;
    if (!open) { sec.append(el('p', 'none-note', 'Nothing open on those pages.')); return done(sec, 0); }
    for (const a of Array.isArray(d.areas) ? d.areas : []) {
      const area = el('section', 'vt-area'); area.append(el('h4', 'vt-h', str(a.area, 60)));
      for (const f of Array.isArray(a.files) ? a.files : []) area.append(fileBlock(str(f.title, 80), (Number(f.open) || 0) + ' open' + (f.done ? ', ' + f.done + ' done' : '') + (f.updated ? ' · page changed ' + when(f.updated) : ''), Array.isArray(f.items) ? f.items : [], str(f.file, 200), Number(f.open) <= 6));
      sec.append(area);
    }
    if (d.truncated) sec.append(el('p', 'hint', 'Long lists are cut. The rest is on the pages.'));
    return done(sec, open);
  }

  function paintNotion(d) {
    const sec = source('Notion', 'Read only: every unticked to-do on the Notion pages you chose. Tick an item on its page in Notion.');
    if (!d || d.ok === false) { sec.append(el('p', 'none-note', 'Could not read Notion. Try again in a moment.')); return done(sec, 0, 'could not be read'); }
    if (!d.enabled) { sec.append(el('p', 'none-note', 'Not switched on in this build. The desktop app reads Notion.')); return done(sec, 0, 'not switched on'); }
    if (!d.connected) { sec.append(el('p', 'none-note', d.problem ? str(d.problem, 200) : 'Notion is not connected yet. It needs a Notion connection token saved in the macOS Keychain; the steps are in the user guide, under To-do.')); return done(sec, 0, 'not connected'); }
    if (!d.configured) { sec.append(el('p', 'none-note', 'Notion is connected, but no page is chosen yet.')); return done(sec, 0, 'no page chosen'); }
    const open = Number(d.open) || 0;
    for (const p of Array.isArray(d.pages) ? d.pages : []) {
      if (p.problem) { const w = el('p', 'none-note', ''); w.append(el('b', '', str(p.title, 120)), el('span', '', ': ' + str(p.problem, 200))); sec.append(w); continue; }
      if (!Number(p.open)) { sec.append(el('p', 'none-note', str(p.title, 120) + ': nothing open.')); continue; }
      sec.append(fileBlock(str(p.title, 120), (Number(p.open) || 0) + ' open' + (p.done ? ', ' + p.done + ' done' : ''), Array.isArray(p.items) ? p.items : [], '', Number(p.open) <= 12));
    }
    if (d.truncated) sec.append(el('p', 'hint', 'Long lists are cut. The rest is on the pages.'));
    return done(sec, open);
  }

  function paintTabs(d) {
    const sec = source('Your tabs', 'To-dos you added to a tab in this app. Tick or remove them in "To-do by tab" on the map.');
    if (!d || d.ok === false) { sec.append(el('p', 'none-note', 'Could not read the tab to-dos. Try again in a moment.')); return done(sec, 0, 'could not be read'); }
    if (!d.enabled) { sec.append(el('p', 'none-note', 'Not switched on in this build.')); return done(sec, 0, 'not switched on'); }
    const open = (Array.isArray(d.items) ? d.items : []).filter(x => x && x.done !== true);
    if (!open.length) { sec.append(el('p', 'none-note', 'Nothing open on any tab.')); return done(sec, 0); }
    const groups = new Map();
    for (const it of open) { const k = str(it.space, 80) + ' / ' + str(it.tab || 'no tab', 80); if (!groups.has(k)) groups.set(k, []); groups.get(k).push({ text: it.text }); }
    for (const [k, items] of groups) sec.append(fileBlock(k, items.length + ' open', items, '', items.length <= 12));
    return done(sec, open.length);
  }

  function paint(vault, notion, tabs) {
    const parts = [paintVault(vault), paintNotion(notion), paintTabs(tabs)];
    body.replaceChildren(...parts.map(p => p[0]));
    count.textContent = SUB + ' · ' + parts.reduce((n, p) => n + p[1], 0) + ' open';
  }
  async function refresh() { const [v, n, t] = await Promise.all([getJson('/api/vault-todos'), getJson('/api/notion-todos'), getJson('/api/todos')]); paint(v, n, t); }
  box.addEventListener('toggle', () => { clearTimeout(timer); if (box.open) { refresh(); timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000); } else { clearInterval(timer); } });
  Promise.all([getJson('/api/vault-todos'), getJson('/api/notion-todos'), getJson('/api/todos')]).then(([v, n, t]) => {
    const open = (v && v.ok && v.enabled && v.found ? Number(v.open) || 0 : 0) + (n && n.ok && n.connected ? Number(n.open) || 0 : 0) + (t && t.ok && Array.isArray(t.items) ? t.items.filter(x => x && x.done !== true).length : 0);
    count.textContent = SUB + ' · ' + open + ' open';
  });
})();
