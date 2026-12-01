/* global bus */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const box = $('phone'), sum = $('phone-n'), steps = $('phone-steps'), toggle = $('phone-toggle'), pair = $('phone-pair');
  const codeBox = $('phone-code'), addr = $('phone-addr'), digits = $('phone-digits'), until = $('phone-until'), list = $('phone-list'), msg = $('phone-msg');
  if (!box || !sum || !steps || !toggle || !pair || !codeBox || !addr || !digits || !until || !list || !msg) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  async function getJson() { try { const r = await fetch('/api/phone', { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(body) {
    try { const r = await fetch('/api/phone', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return await r.json(); } catch { return null; }
  }
  const say = text => { msg.textContent = text; msg.hidden = !text; };
  const failed = r => (r && r.error && typeof r.error.message === 'string' ? r.error.message : 'The app did not answer. Try again.');
  const day = at => { try { return at ? new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never'; } catch { return ''; } };
  let last = null, timer = null;

  function hideCode() { codeBox.hidden = true; digits.textContent = ''; if (timer) { clearInterval(timer); timer = null; } }
  function showCode(p, address) {
    addr.textContent = address; digits.textContent = p.code.slice(0, 4) + ' ' + p.code.slice(4); codeBox.hidden = false;
    const tick = () => { const left = Math.max(0, Math.round((p.until - Date.now()) / 1000)); until.textContent = left ? `Good for ${Math.floor(left / 60)} min ${left % 60} s, for one phone.` : ''; if (!left) hideCode(); };
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 1000); tick();
  }

  function step(done, text, detail) {
    const li = el('li', done ? 'done' : 'todo');
    li.append(el('span', 'phone-mark', done ? 'Done' : 'To do'), el('span', '', text));
    if (detail) li.append(el('code', 'phone-cmd', detail));
    steps.append(li);
  }

  function paint(d) {
    if (!d || d.ok === false) return;
    last = d;
    box.hidden = d.supported !== true;
    if (d.supported !== true) return;
    const ts = d.tailscale || {}, n = Array.isArray(d.devices) ? d.devices.length : 0;
    sum.textContent = !d.enabled ? 'Off' : d.problem ? 'Problem' : !d.address ? 'On, not reachable yet' : n ? `On, ${n} paired` : 'On, no phone paired';
    toggle.textContent = d.enabled ? 'Turn off' : 'Turn on';
    steps.replaceChildren();
    if (d.enabled) {
      step(ts.installed === true, 'Tailscale is installed on this Mac');
      step(ts.running === true, 'Tailscale is running and signed in, here and on the iPhone');
      step(ts.https === true || ts.serving === true, 'HTTPS certificates are on for your Tailscale network (Tailscale admin page, DNS, HTTPS Certificates)');
      step(ts.serving === true, 'Tailscale forwards this Mac\'s private address to the phone door. Run this once in Terminal:', ts.serving ? '' : d.setup);
      if (ts.public === true) step(false, 'Tailscale Funnel is on for the phone door, which makes it public. The door refuses to answer until Funnel is off.');
    }
    pair.hidden = !(d.enabled && d.running && d.address);
    if (!d.code || d.code.active !== true) hideCode();
    list.replaceChildren();
    for (const p of (Array.isArray(d.devices) ? d.devices : []).slice(0, 10)) {
      if (!p || typeof p.id !== 'string') continue;
      const li = el('li', 'phone-item');
      li.append(el('span', 'phone-name', String(p.name || 'Phone')), el('span', 'phone-seen', 'last used ' + day(p.seenAt)));
      const x = el('button', 'btn ghost', 'Remove'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + String(p.name || 'phone'));
      x.addEventListener('click', async () => { const r = await post({ act: 'remove', id: p.id }); if (r && r.ok) { say(''); paint(r); } else { say(failed(r)); refresh(); } });
      li.append(x); list.append(li);
    }
    say(d.problem || '');
  }

  toggle.addEventListener('click', async () => {
    const r = await post({ act: last && last.enabled ? 'off' : 'on' });
    if (r && r.ok) paint(r); else say(failed(r));
  });
  pair.addEventListener('click', async () => {
    const r = await post({ act: 'code' });
    if (r && r.ok && r.pairing) { paint(r); showCode(r.pairing, r.address); } else say(failed(r));
  });
  box.addEventListener('toggle', () => { if (/** @type {HTMLDetailsElement} */ (box).open) refresh(); });
  async function refresh() { paint(await getJson()); }
  bus.on('phone', paint);
  refresh();
})();
