(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const STATUS = {
    queued: ['Waiting to send', ''], seen: ['Working', ''], needs_ok: ['Needs your OK on the Mac', 'hold'], sent: ['Sent', 'good'],
    done: ['Done', 'good'], not_done: ['Not done', 'bad'], todo: ['Kept as a to-do', ''],
  };
  const AGENT = { working: 'Working', blocked: 'Needs you', idle: 'Idle', done: 'Done', unknown: 'Unknown' };

  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch {
      return { ok: false, status: 0, message: 'The Mac cannot be reached. Check that Tailscale is on, here and on the Mac.' };
    }
    let j = null;
    try { j = await res.json(); } catch { /* not JSON */ }
    if (res.ok && j && j.ok) return { ok: true, status: res.status, data: j };
    return { ok: false, status: res.status, message: (j && j.error && j.error.message) || 'The Command Center did not answer as expected.' };
  }

  const time = at => { try { return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

  function showCommands(rows) {
    const log = $('log'), waiting = $('waiting-list');
    log.replaceChildren(); waiting.replaceChildren();
    for (const c of rows) {
      const [label, tone] = STATUS[c.status] || [c.status, ''];
      const li = el('li', 'card' + (c.status === 'needs_ok' ? ' hold' : ''));
      li.append(el('p', 'said', c.text));
      const meta = el('p', 'meta');
      meta.append(el('span', 'st ' + tone, label));
      meta.append(document.createTextNode([c.to ? ' · to ' + c.to : '', c.at ? ' · ' + time(c.at) : '', c.via === 'voice' ? ' · spoken' : ''].join('')));
      li.append(meta);
      if (c.reason) li.append(el('p', 'meta', c.reason));
      if (c.status === 'needs_ok' && c.why && c.why !== c.reason) li.append(el('p', 'meta', c.why));
      if (c.reply) li.append(el('p', 'reply', c.reply));
      (c.status === 'needs_ok' ? waiting : log).append(li);
    }
    $('waiting').hidden = !waiting.children.length;
    $('log-empty').hidden = !!log.children.length;
  }

  function showBoard(b) {
    const body = $('board-body');
    body.replaceChildren();
    let agents = 0, needs = 0;
    for (const s of b.spaces || []) {
      body.append(el('p', 'space', s.label || 'Space'));
      for (const t of s.tabs || []) {
        if (!t.agents.length) continue;
        body.append(el('p', 'tab', t.label || 'Tab'));
        for (const a of t.agents) {
          agents++; if (a.status === 'blocked') needs++;
          const row = el('p', 'agent');
          row.append(el('span', '', a.name || 'Agent'), el('span', 'st' + (a.status === 'blocked' ? ' hold' : ''), AGENT[a.status] || a.status));
          body.append(row);
        }
      }
    }
    $('board-sum').textContent = `${(b.spaces || []).length} spaces, ${agents} agents` + (needs ? `, ${needs} need you` : '');
  }

  let source = null;
  function link(state) {
    $('link-dot').className = 'dot' + (state === 'on' ? ' on' : state === 'off' ? ' off' : '');
    $('link-text').textContent = state === 'on' ? 'Connected to the Mac' : state === 'off' ? 'Not connected' : 'Connecting';
  }
  function listen() {
    if (source) source.close();
    link('wait');
    source = new EventSource('/events');
    source.addEventListener('open', () => link('on'));
    source.addEventListener('board', e => { try { showBoard(JSON.parse(e.data)); } catch { /* skip a bad frame */ } });
    source.addEventListener('commands', e => { try { showCommands(JSON.parse(e.data).commands); } catch { /* skip a bad frame */ } });
    source.addEventListener('error', async () => {
      link('off');
      const s = await call('GET', '/api/session');
      if (s.ok && !s.data.paired) { source.close(); source = null; show(false); }
    });
  }

  function show(paired) {
    $('pair').hidden = paired; $('app').hidden = !paired;
    if (paired) listen(); else $('pair-code').focus();
  }

  $('pair-form').addEventListener('submit', async e => {
    e.preventDefault();
    $('pair-msg').textContent = '';
    const r = await call('POST', '/api/pair', { code: $('pair-code').value, name: $('pair-name').value });
    if (!r.ok) { $('pair-msg').textContent = r.message; return; }
    $('pair-code').value = '';
    show(true);
  });

  let sending = false;
  async function send() {
    const text = $('text').value.trim();
    if (!text || sending) return;
    sending = true; $('go').disabled = true; $('send-msg').textContent = 'Sending';
    const r = await call('POST', '/api/command', { text });
    sending = false; $('go').disabled = false;
    if (!r.ok) { $('send-msg').textContent = r.message; if (r.status === 401) show(false); return; }
    $('text').value = ''; $('send-msg').textContent = 'Sent to the Command Center.';
  }
  $('send').addEventListener('submit', e => { e.preventDefault(); stopTalk(); send(); });

  $('forget').addEventListener('click', async () => {
    const r = await call('POST', '/api/forget', {});
    if (r.ok || r.status === 401) { if (source) { source.close(); source = null; } show(false); }
  });

  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let talk = null;
  function stopTalk() { if (talk) { try { talk.stop(); } catch { /* already stopped */ } } }
  if (Recognition) {
    $('mic').hidden = false;
    $('mic').addEventListener('click', () => {
      if (talk) { stopTalk(); return; }
      const r = new Recognition();
      r.lang = navigator.language || 'en-GB'; r.interimResults = true; r.continuous = false;
      const before = $('text').value.trim();
      r.onresult = e => {
        let said = '';
        for (const res of e.results) said += res[0].transcript;
        $('text').value = (before ? before + ' ' : '') + said.trim();
      };
      r.onerror = e => { $('send-msg').textContent = e.error === 'not-allowed' ? 'The microphone is not allowed for this page. Use the microphone key on the keyboard.' : 'Could not hear that. Try again, or use the microphone key on the keyboard.'; };
      r.onend = () => { talk = null; $('mic').setAttribute('aria-pressed', 'false'); $('mic').textContent = 'Talk'; };
      try { r.start(); } catch { return; }
      talk = r; $('mic').setAttribute('aria-pressed', 'true'); $('mic').textContent = 'Stop'; $('send-msg').textContent = 'Listening. Check the text, then press Send.';
    });
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden && (!source || source.readyState === 2)) listen(); });
  call('GET', '/api/session').then(s => {
    if (!s.ok) { $('pair').hidden = false; $('pair-msg').textContent = s.message; return; }
    show(s.data.paired);
  });
})();
