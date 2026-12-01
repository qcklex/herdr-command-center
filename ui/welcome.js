(function () {
  'use strict';
  /** @type {(id:string)=>any} */
  const $ = id => document.getElementById(id);
  const root = $('welcome');
  if (!root) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btn = (label, cls, fn) => { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.addEventListener('click', fn); return b; };

  async function getJson(path) { try { const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function post(path, body) {
    try { const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return await r.json(); } catch { return null; }
  }

  let data = { launch: null, auth: null, spaces: null };
  let step = 0, from = null;

  const AUTH_WORD = { authorized: 'allowed', notDetermined: 'not asked yet', denied: 'blocked', restricted: 'blocked', unknown: 'unknown' };
  const li = (parent, strong, text) => { const x = el('li'); if (strong) x.append(el('b', '', strong + ' ')); x.append(document.createTextNode(text)); parent.append(x); return x; };

  const STEPS = [
    {
      title: 'Welcome to herdr Command Center',
      render(body) {
        body.append(el('p', '', 'Talk to your agents. Say what you want, and the Spaces Orchestrator passes it to the right space, tab and agent. You see the answer and its status here, live.'));
        body.append(el('p', 'hint', 'This app sits on top of herdr, the multiplexer you see in Ghostty. Ghostty shows the terminals. This window steers them.'));
        const L = data.launch;
        const box = el('div', 'wl-box');
        if (L && L.mode === 'attached') {
          box.append(el('h3', '', 'Your latest herdr session'));
          box.append(el('p', '', 'Found a running session called "' + L.session + '"' + (data.spaces != null ? ' with ' + data.spaces + ' space' + (data.spaces === 1 ? '' : 's') : '') + '. ' + (L.ghosttyOpened ? 'It is open in Ghostty, and shown live in this window.' : L.ghosttyAlreadyOpen ? 'Ghostty is already showing herdr, so no second window was opened. It is shown live in this window.' : 'It is shown live in this window.')));
        } else if (L && L.mode === 'created') {
          box.append(el('h3', '', 'A new herdr session, from scratch'));
          box.append(el('p', '', 'No herdr session was running, so a new one called "' + L.session + '" was started' + (L.ghosttyOpened ? ' and opened in Ghostty' : '') + '. It is empty. This is how it works there:'));
          const ol = el('ol');
          li(ol, 'Open a space.', 'Use "Open a space" in the Spaces part of this page. A space is one project or one job.');
          li(ol, 'Start agents in it.', 'Each tab is a lane with its own agent. The first agent of a tab is its orchestrator.');
          li(ol, 'Choose your Spaces Orchestrator.', 'It is the agent every spoken command goes to first. It decides which space, tab and agent gets the work.');
          li(ol, 'Talk.', 'Hold Option+Space anywhere, speak, and read the answer in the log.');
          box.append(ol);
        } else {
          box.append(el('h3', '', 'herdr session'));
          box.append(el('p', '', (L && L.note) || 'This window was not started with a herdr session of its own. The board shows the session you opened it with.'));
        }
        if (L && L.note && L.mode !== 'none') box.append(el('p', 'hint', L.note));
        if (L && L.ghostty && L.session) {
          const row = el('p', 'inline');
          const b = btn(L.ghosttyOpened ? 'Open Ghostty again' : 'Open in Ghostty', 'ghost', async () => { b.disabled = true; try { await post('/api/launch/ghostty'); } finally { b.disabled = false; } });
          row.append(b); box.append(row);
        }
        body.append(box);
      },
    },
    {
      title: 'Who does what',
      render(body) {
        body.append(el('p', '', 'A command goes down a short chain. Each part has one job.'));
        const ol = el('ol', 'wl-chain');
        li(ol, 'You', 'say or type what you want, in your own words.');
        li(ol, 'Spaces Orchestrator', 'reads it and decides where it belongs.');
        li(ol, 'Space', 'is one project (a herdr workspace).');
        li(ol, 'Tab and its orchestrator', 'is one lane of work and the agent that runs it.');
        li(ol, 'Agent', 'does the work in its pane. You can always look at the pane.');
        body.append(ol);
        body.append(el('p', 'hint', 'Every command shows its answer and its status: Queued, Seen, Sent, Done. You mark each routing Right or Wrong, and the app keeps the score per session.'));
      },
    },
    {
      title: 'Talking to it',
      render(body) {
        body.append(el('p', '', 'The microphone is the main way in. Press Option+Space from any app, or click the mic. Typing always works too.'));
        const ul = el('ul');
        li(ul, 'Ask and Remember', 'are sent after a short pause you can cancel.');
        li(ul, 'Do', 'waits for a 3 second countdown you can cancel.');
        li(ul, 'Anything risky', '(delete, send, pay, and similar) always needs a click. Saying yes never counts.');
        body.append(ul);
        const box = el('div', 'wl-box');
        box.append(el('h3', '', 'Allow the microphone'));
        const A = data.auth;
        if (!A || A.error) {
          box.append(el('p', '', 'This window cannot check the microphone permission yet. You can still press the button, or type your commands.'));
        } else {
          box.append(el('p', '', A.speechNeeded === false ? 'Microphone: ' + (AUTH_WORD[A.microphone] || A.microphone) + '. Speech is recognised on this Mac, so no Speech Recognition permission is needed.' : 'Speech recognition: ' + (AUTH_WORD[A.speech] || A.speech) + '. Microphone: ' + (AUTH_WORD[A.microphone] || A.microphone) + '.'));
        }
        const ok = A && (A.speech === 'authorized' || A.speechNeeded === false) && A.microphone === 'authorized';
        const msg = el('p', 'hint'); msg.setAttribute('role', 'status');
        if (ok) msg.textContent = 'All set. Nothing is recorded or saved: your voice is turned into text on this Mac and thrown away.';
        else {
          const row = el('p', 'inline');
          const b = btn('Allow microphone and speech', '', async () => {
            b.disabled = true; msg.textContent = 'macOS will ask for the microphone, and for Speech Recognition if this Mac needs it. Answer Allow. Waiting for your answer...';
            const r = await post('/api/voice/act', { act: 'permission' });
            data.auth = (r && r.auth) || data.auth; render();
          });
          row.append(b);
          if (A && (A.speech === 'denied' || A.microphone === 'denied' || A.speech === 'restricted' || A.microphone === 'restricted')) row.append(btn('Open System Settings', 'ghost', () => post('/api/voice/act', { act: 'settings' })));
          box.append(row);
        }
        box.append(msg);
        body.append(box);
      },
    },
    {
      title: 'You stay in control',
      render(body) {
        const ul = el('ul');
        li(ul, 'Read only first.', 'Nothing changes in herdr until you flip the Armed switch. It switches itself off after 5 minutes.');
        li(ul, 'Closing needs a typed confirmation.', 'A space, tab or pane cannot disappear by accident, and never by voice alone.');
        li(ul, 'Your voice stays on this Mac.', 'Audio is never saved. The microphone light goes out the moment you stop.');
        li(ul, 'Nothing goes to an agent', 'unless the build you run has sending switched on. The page tells you when it is off.');
        body.append(ul);
      },
    },
    {
      title: 'Spaces: open, close, look inside',
      render(body) {
        body.append(el('p', '', 'The Spaces part of the page lists every space of the session. For each one you see its tabs, how many agents work, wait for you or are done, and what the busy pane printed last.'));
        const ul = el('ul');
        li(ul, 'Open a space', 'with the "Open a space" button. Give it a name; it appears in Ghostty at once.');
        li(ul, 'Look inside', 'by clicking a space, a tab or a pane. The side panel reads the pane for you.');
        li(ul, 'Close a space', 'from its side panel. You type its name to confirm. Everything inside it ends.');
        body.append(ul);
        body.append(el('p', 'hint', 'You can open this tour again any time with "How it works" at the top.'));
      },
    },
  ];

  function render() {
    const s = STEPS[step];
    $('wl-step').textContent = 'Step ' + (step + 1) + ' of ' + STEPS.length;
    $('wl-title').textContent = s.title;
    const body = $('wl-body'); body.replaceChildren(); s.render(body);
    $('wl-back').hidden = step === 0;
    $('wl-next').textContent = step === STEPS.length - 1 ? 'Start' : 'Next';
    const dots = $('wl-dots'); dots.replaceChildren();
    STEPS.forEach((_, i) => { const d = el('span', 'wl-dot' + (i === step ? ' on' : '')); d.setAttribute('aria-hidden', 'true'); dots.append(d); });
  }

  async function open(startAt) {
    if (!root.hidden) return;
    from = document.activeElement;
    step = startAt || 0;
    const [L, S, A] = await Promise.all([getJson('/api/launch'), getJson('/api/state'), getJson('/api/voice/auth')]);
    data.launch = L && L.launch; data.auth = A && A.auth;
    const ws = S && S.model && S.model.workspaces; data.spaces = Array.isArray(ws) ? ws.length : null;
    render();
    root.hidden = false;
    const page = $('page'); if (page) page.inert = true;
    $('wl-title').focus();
  }
  function close(markSeen) {
    root.hidden = true;
    const page = $('page'); if (page) page.inert = false;
    if (markSeen) post('/api/prefs', { welcomeSeen: true });
    if (from && from.focus) { try { from.focus(); } catch { /* gone */ } }
  }

  $('wl-skip').addEventListener('click', () => close(true));
  $('wl-back').addEventListener('click', () => { if (step > 0) { step--; render(); $('wl-title').focus(); } });
  $('wl-next').addEventListener('click', () => { if (step < STEPS.length - 1) { step++; render(); $('wl-title').focus(); } else close(true); });
  const opener = $('wl-open'); if (opener) opener.addEventListener('click', () => open(0));
  document.addEventListener('keydown', e => {
    if (root.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'Tab') {
      const f = [...root.querySelectorAll('button:not([disabled]):not([hidden]), [tabindex="-1"]#wl-title')].filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    }
  });

  (async function first() {
    const p = await getJson('/api/prefs');
    if (p && p.prefs && p.prefs.welcomeSeen === false) open(0);
  })();
})();
