(function () {
  'use strict';
  const anchor = document.getElementById('acc-section');
  if (!anchor || !anchor.parentNode) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }
  const ROWS = [
    ['commands', 'My commands', 'Needs your OK, Done, Not done.'],
    ['blocked', 'Agents waiting for me', 'An agent has an approval or a question open.'],
    ['finished', 'Agents that finished', 'Can be noisy when many agents work.'],
    ['problems', 'Problems', 'herdr stops answering, or the microphone is blocked.'],
  ];
  const sec = el('section', 'panel pad notifybar'); sec.setAttribute('aria-labelledby', 'h-notify');
  const head = el('div', 'row-between');
  const h = el('h2', 'eyebrow', 'Notifications'); h.id = 'h-notify'; h.tabIndex = -1;
  head.append(h, el('p', 'hint', 'macOS banners, shown when this window is not in front.'));
  const list = el('ul', 'nt-list');
  const msg = el('p', 'msg', ''); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite'); msg.hidden = true;
  const row = el('div', 'inline');
  const test = el('button', 'btn ghost', 'Send a test notification'); test.type = 'button';
  const sys = el('p', 'hint', 'If no banner appears: System Settings > Notifications > Herdr Command Center, then allow notifications.');
  row.append(test);
  sec.append(head, list, row, msg, sys);
  anchor.parentNode.insertBefore(sec, anchor);

  const say = (t, bad) => { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'msg' + (bad ? ' bad' : ''); };
  function paint(settings, supported) {
    list.replaceChildren();
    for (const [key, label, why] of ROWS) {
      const li = el('li'); const l = el('label'); const c = el('input'); c.type = 'checkbox'; c.checked = !!(settings && settings[key]); c.disabled = !supported;
      c.addEventListener('change', async () => { const r = await post('/api/notify', { [key]: c.checked }); if (r && r.ok) say('Saved.'); else { c.checked = !c.checked; say((r && r.error && r.error.message) || 'Could not save.', true); } });
      l.append(c, el('b', '', ' ' + label + ' '), el('span', 'hint', why)); li.append(l); list.append(li);
    }
    test.disabled = !supported;
    if (!supported) say('Notifications are not available here (this page is not running inside the app).', true);
  }
  test.addEventListener('click', async () => { const r = await post('/api/notify/test'); say(r && r.ok ? 'Sent. Look at the top right of your screen.' : (r && r.error && r.error.message) || 'Could not send.', !(r && r.ok)); });
  getJson('/api/notify').then(j => { const n = j && j.notify; paint(n && n.settings, !!(n && n.supported && n.settings)); });
})();
