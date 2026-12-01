(function () {
  'use strict';
  const anchor = document.getElementById('acc-section');
  if (!anchor || !anchor.parentNode) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }
  const sec = el('section', 'panel pad sendtobar'); sec.setAttribute('aria-labelledby', 'h-sendto');
  const head = el('div', 'row-between');
  const h = el('h2', 'eyebrow', 'Send prompts to'); h.id = 'h-sendto'; h.tabIndex = -1;
  head.append(h, el('p', 'hint', 'Where a command goes when you do not name an agent.'));
  const status = el('p', 'hint', 'Checking...'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const row = el('div', 'inline');
  const input = el('input'); input.type = 'text'; input.id = 'sendto-name'; input.maxLength = 80; input.setAttribute('aria-label', 'Agent name or pane id'); input.autocomplete = 'off'; input.spellcheck = false;
  const save = el('button', 'btn ghost', 'Save'); save.type = 'button';
  row.append(input, save);
  sec.append(head, status, row);
  anchor.parentNode.insertBefore(sec, anchor);

  function paint(d, keepInput) {
    if (!d || d.ok === false) { status.textContent = 'Could not read this setting.'; return; }
    if (!d.enabled) { status.textContent = 'Not switched on in this build. Prompts are not sent to agents.'; save.disabled = true; input.disabled = true; return; }
    if (!keepInput) input.value = d.target || '';
    status.textContent = d.found
      ? 'Prompts that name no agent go to "' + d.target + '". A prompt that names one agent goes straight to it.'
      : 'There is no agent called "' + d.target + '" in this herdr right now. Those prompts will be marked Not done until it exists or you pick another name.';
  }
  async function refresh(keepInput) { paint(await getJson('/api/dispatch'), keepInput); }
  save.addEventListener('click', async () => {
    const v = input.value.trim();
    if (!v) { status.textContent = 'Type an agent name or pane id first.'; return; }
    const r = await post('/api/prefs', { sendTo: v });
    if (r && r.ok) await refresh(true); else status.textContent = (r && r.error && r.error.message) || 'Could not save.';
  });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
  const more = /** @type {HTMLDetailsElement|null} */ (document.getElementById('more'));
  if (more) more.addEventListener('toggle', () => { if (more.open) refresh(true); });
  refresh(false);
})();
