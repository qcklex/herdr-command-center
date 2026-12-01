/* global bus */
(function () {
  'use strict';
  const box = document.getElementById('attach'), listEl = document.getElementById('attach-list'), msg = document.getElementById('attach-msg');
  const pick = document.getElementById('attach-pick'), input = /** @type {HTMLInputElement|null} */ (document.getElementById('attach-input'));
  const panel = document.getElementById('command'), heard = document.getElementById('heard');
  if (!box || !listEl || !msg || !pick || !input || !panel) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(body) {
    try { const r = await fetch('/api/attachments', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return await r.json(); } catch { return null; }
  }
  const say = text => { msg.textContent = text; msg.hidden = !text; };
  const size = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
  const KIND = { image: 'Image', folder: 'Folder', file: 'File' };
  let on = false;

  function paint(d) {
    if (!d || d.ok === false || !Array.isArray(d.items)) return;
    on = d.enabled === true;
    box.hidden = !on;
    listEl.replaceChildren();
    for (const it of d.items.slice(0, 20)) {
      if (!it || typeof it.id !== 'string' || typeof it.name !== 'string') continue;
      const li = el('li', 'attach-item');
      li.title = typeof it.path === 'string' ? it.path : it.name;
      li.append(el('span', 'attach-kind', KIND[it.kind] || 'File'), el('span', 'attach-name', it.name));
      if (it.kind !== 'folder' && typeof it.size === 'number') li.append(el('span', 'attach-size', size(it.size)));
      const x = el('button', 'attach-x', 'Remove'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + it.name);
      x.addEventListener('click', async () => { const r = await post({ act: 'remove', id: it.id }); if (r && r.ok) paint(r); else refresh(); });
      li.append(x);
      listEl.append(li);
    }
    listEl.hidden = !listEl.firstChild;
  }
  async function refresh() { paint(await getJson('/api/attachments')); }

  async function addFiles(files) {
    const all = Array.from(files || []);
    if (!all.length) return;
    if (!on) { say('Attaching files is not on in this build.'); return; }
    const bridge = window.ccFiles;
    if (!bridge) { say('Dropping files works in the Command Center app window, not in a browser tab.'); return; }
    say('');
    const problems = [];
    for (const f of all) {
      let p;
      try { p = bridge.pathOf(f) || ''; } catch { p = ''; }
      let r;
      if (p) r = await post({ act: 'add', path: p });
      else { try { r = await bridge.save(f.name || 'pasted', await f.arrayBuffer()); } catch { r = null; } }
      if (!r || r.ok === false) problems.push((f.name || 'A file') + ': ' + ((r && (r.message || (r.error && r.error.message))) || 'could not be attached.'));
    }
    await refresh();
    say(problems.join(' '));
  }

  const hasFiles = e => { const t = e.dataTransfer && e.dataTransfer.types; return !!t && Array.from(t).includes('Files'); };
  let depth = 0;
  const lit = v => { if (v) panel.classList.add('dropping'); else panel.classList.remove('dropping'); };
  document.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; lit(true); });
  document.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('dragleave', e => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) lit(false); });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; lit(false);
    if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'nearest' });
    addFiles(e.dataTransfer.files);
  });
  if (heard) heard.addEventListener('paste', e => { const f = e.clipboardData && e.clipboardData.files; if (f && f.length) { e.preventDefault(); addFiles(f); } });
  pick.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { const f = Array.from(input.files || []); input.value = ''; addFiles(f); });

  if (typeof bus === 'object' && bus) bus.on('attachments', paint);
  refresh();
})();
