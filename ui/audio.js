(function () {
  'use strict';
  const sel = /** @type {HTMLSelectElement} */ (document.getElementById('mic-device')), note = document.getElementById('mic-device-note');
  if (!sel || !note) return;
  const VIRTUAL = /splashtop|remote|zoom|teams|blackhole|loopback|soundflower|virtual|aggregate|multi-output|obs/i;
  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }
  const opt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
  let data = null;

  function paint() {
    if (!data) return;
    const devs = data.devices || [];
    const def = devs.find(d => d.uid === data.default);
    sel.replaceChildren(opt('default', 'System default' + (def ? ' (' + def.name + ')' : '')), ...devs.map(d => opt(d.uid, d.name)));
    const cur = data.selected || 'default';
    sel.value = devs.some(d => d.uid === cur) || cur === 'default' ? cur : 'default';
    const using = cur === 'default' ? def : devs.find(d => d.uid === cur);
    note.replaceChildren();
    if (!devs.length) { note.textContent = 'No microphone found. Plug one in, then reopen this list.'; return; }
    if (using && VIRTUAL.test(using.name)) {
      note.append('"' + using.name + '" looks like a virtual device, not a real microphone. ');
      const built = devs.find(d => /microphone/i.test(d.name) && !VIRTUAL.test(d.name) && !/iphone/i.test(d.name)) || devs.find(d => !VIRTUAL.test(d.name));
      if (built) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost'; b.textContent = 'Use ' + built.name;
        b.addEventListener('click', () => choose(built.uid));
        note.append(b);
      }
    } else note.textContent = using ? 'Listening to: ' + using.name + '.' : 'Choose where your voice comes from.';
  }
  async function choose(uid) {
    const r = await post('/api/voice/settings', { inputDevice: uid });
    if (r && r.ok && r.voiceSettings) { data.selected = r.voiceSettings.inputDevice; paint(); } else { note.textContent = (r && r.error && r.error.message) || 'Could not change the microphone.'; await load(); }
  }
  async function load() { const j = await getJson('/api/voice/inputs'); if (j && !j.error) { data = j; paint(); } else if (!data) note.textContent = 'This page cannot list microphones (it is not running inside the app).'; }
  sel.addEventListener('change', () => choose(sel.value));
  window.addEventListener('cc-input-changed', load);
  window.addEventListener('focus', load);
  load();
})();
