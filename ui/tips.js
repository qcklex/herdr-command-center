(function () {
  'use strict';
  if (!document.body) return;
  const SEL = 'button, [role="button"], summary, select, input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"]';

  const BY_ID = {
    'wl-open': 'Open the short tour: who does what, and how to talk to the Spaces Orchestrator.',
    'kbd-open': 'Show the keyboard shortcuts.', 'kbd-close': 'Close the shortcuts list.',
    'cmd-recheck': 'Check the microphone and speech permissions again, after you changed them in System Settings.',
    'mic': 'Start or stop dictation. What you say is turned into text on this Mac, then waits for you to send it.',
    'b-cancel': 'Throw away what was heard. Nothing is sent.', 'b-edit': 'Edit the words before they are sent.',
    'b-now': 'Send right now, without waiting for the countdown.', 'b-submit': 'Send these words to the Spaces Orchestrator (or the target you chose).',
    'b-allow': 'Ask macOS for permission to use the microphone and speech recognition.', 'b-settings': 'Open the macOS privacy settings, where the microphone and speech switches are.',
    'ondevice': 'Switch between recognising speech on this Mac only (private) and letting macOS decide.',
    'acc-export': 'Download your Right / Wrong marks as a JSON file.', 'acc-refresh': 'Reload the routing accuracy numbers.',
    'hist-more': 'Show older prompts.', 'hist-refresh': 'Reload the prompt history.',
    'pv-refresh': 'Look again for the latest render, running apps and brief.', 'pv-close': 'Close this panel and clear the selection.', 'dr-close': 'Close the tab drawer.',
    'armed': 'Armed lets the app type into agents and close things. While it is off, nothing is sent or changed. Click to switch it.',
    't-read': 'Show what is on this pane right now.', 't-prompt': 'Send a prompt to the agent in this pane.', 't-keys': 'Send raw keystrokes to this pane.', 't-layout': 'Rename, move, or close this tab.',
    'rd-refresh': 'Read the pane again.', 'pr-send': 'Send this prompt to the agent.', 'ky-send': 'Send these keys to the pane.', 'ky-clear': 'Empty the keys box.', 'kt-send': 'Type this text into the pane.',
    'confirm-yes': 'Yes, do it. This cannot be undone.', 'confirm-no': 'No, keep it as it is.',
    'wl-skip': 'Skip the tour.', 'wl-back': 'Previous step.', 'wl-next': 'Next step.',
  };
  const BY_TEXT = {
    'default': 'Use your Mac\'s own light or dark look.', 'light': 'Use the light look.', 'dark': 'Use the dark look.',
    'save': 'Save the change you just made.', 'create': 'Create it.', 'focus in herdr': 'Bring this tab to the front in herdr (Ghostty).',
    'move earlier': 'Move this tab one place to the left.', 'move later': 'Move this tab one place to the right.',
    'close tab': 'Close this tab in herdr. You will be asked to confirm.', 'close workspace': 'Close this whole space in herdr. You will be asked to confirm.', 'close space': 'Close this whole space in herdr. You will be asked to confirm.',
    'refresh': 'Look again for newer information.', 'close': 'Close this.', 'cancel': 'Cancel. Nothing is changed.', 'edit': 'Edit this before it goes anywhere.',
    'send': 'Send these words.', 'send now': 'Send right now, without waiting.', 'approve': 'Let the agent do what it asks. It types your answer into its pane.', 'approve anyway': 'This request looks risky. Click only if you are sure.',
    'decline': 'Say no to the agent\'s request.', 'approve and send': 'Send the held words as they are, after your OK.', 'do not send': 'Drop the held words. Nothing is sent.',
    'copy reply': 'Copy the agent\'s reply to the clipboard.', 'edit and send again': 'Put the words back in the box so you can change and resend them.', 'use again': 'Put these words back in the box.',
    'turn on': 'Start the phone door. It listens on this Mac only; Tailscale brings your phone to it.', 'turn off': 'Close the phone door. Paired phones stay paired but cannot connect.', 'pair a phone': 'Show a one-time code, good for 5 minutes, to type on the phone.',
    'attach files': 'Choose files to send with your next command. The agent gets their paths.', 'mark done': 'Tick this to-do off.', 'remove': 'Remove this item.', 'try again': 'Send it again.', 'add': 'Add it to the list.', 'look inside': 'Open this space on the map to see its tabs and agents.',
    'close this space view': 'Go back to the overview of all spaces.', 'speak your answer': 'Answer this agent by voice: say option one, two or three, yes or no, or any words to type.',
    'send a test notification': 'Show a sample macOS notification to check that they arrive.', 'send to the spaces orchestrator instead': 'Stop sending to the selected place; the Spaces Orchestrator decides again.',
    'open a space': 'Create a new space in herdr with that name.', 'hide from command center': 'Hide this space here only. It stays in herdr.', 'show again': 'Show this hidden space again.', 'keep it': 'No, keep it.', 'yes, close it': 'Yes, close it. This cannot be undone.',
    'allow microphone and speech': 'Ask macOS for permission to use the microphone and speech recognition.', 'export json': 'Download this as a JSON file.', 'show more': 'Show more.',
    'reload app': 'Load the app in the panel again (after the agent changed something).', 'right': 'Mark: the Spaces Orchestrator picked the right agent.', 'wrong agent': 'Mark: it picked the wrong agent. This helps us see where routing fails.', 'misheard': 'Mark: the words were heard wrong.',
    'check again': 'Check the microphone and speech permissions again.', 'how it works': 'Open the short tour.', 'next': 'Next step.', 'back': 'Previous step.', 'skip': 'Skip the tour.',
    'read': 'Show what is on this pane right now.', 'prompt': 'Send a prompt to the agent in this pane.', 'keys': 'Send raw keystrokes to this pane.', 'layout': 'Rename, move, or close this tab.',
    'live app': 'Click through the running app of this project, inside this panel.', 'latest render': 'The newest screenshot this project produced.', 'what to test': 'What was asked to be built or fixed here, to check it by hand.',
  };
  /** @type {[RegExp, string][]} */
  const BY_PATTERN = [
    [/^open pane\b/, 'Open this pane in the drawer: read it, prompt it, or send keys.'],
    [/^option \d|^\d\b/, 'Choose this option for the agent. It types the number into its pane.'],
    [/^(yes|allow)\b/, 'Answer yes for the agent.'], [/^(no|deny)\b/, 'Answer no for the agent.'],
    [/^armed/, 'Armed lets the app type into agents and close things. While it is off, nothing is sent or changed.'],
    [/^on this mac/, 'Switch between recognising speech on this Mac only (private) and letting macOS decide.'],
    [/^click to talk/, 'Start or stop dictation. What you say is turned into text on this Mac, then waits for you to send it.'],
  ];

  const tip = document.createElement('div'); tip.className = 'cc-tip'; tip.id = 'cc-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  document.body.appendChild(tip);

  const clean = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  function labelOf(b) { return clean(b.getAttribute('aria-label') || b.textContent || b.value || ''); }
  function normal(l) { return l.toLowerCase().replace(/\s*[↓↑▾▸].*$/, '').replace(/\s+\d+$/, '').trim(); }

  function describe(b) {
    const own = b.getAttribute('data-tip'); if (own) return clean(own);
    const t = b.getAttribute('title');
    if (t) { b.setAttribute('data-tip', clean(t)); if (!b.getAttribute('aria-label') && !clean(b.textContent)) b.setAttribute('aria-label', clean(t)); b.removeAttribute('title'); return clean(t); }
    if (b.id && Object.prototype.hasOwnProperty.call(BY_ID, b.id)) return BY_ID[b.id];
    const label = labelOf(b), n = normal(label);
    if (Object.prototype.hasOwnProperty.call(BY_TEXT, n)) return BY_TEXT[n];
    for (const [re, text] of BY_PATTERN) if (re.test(n)) return text;
    if (b.tagName === 'SUMMARY') return 'Click to open or close: ' + (clean(b.firstElementChild ? b.firstElementChild.textContent : label) || 'this section') + '.';
    if (b.tagName === 'SELECT') return 'Choose from the list' + (label ? ': ' + label : '') + '.';
    if (b.getAttribute('type') === 'checkbox' || b.getAttribute('type') === 'radio') return 'Tick or untick' + (label ? ': ' + label : '') + '.';
    return label ? 'Click to: ' + label.slice(0, 80) + '.' : '';
  }

  let cur = null, showTimer = null;
  function hide() {
    clearTimeout(showTimer); showTimer = null;
    if (cur && cur.getAttribute('aria-describedby') === 'cc-tip') cur.removeAttribute('aria-describedby');
    cur = null; tip.hidden = true;
  }
  function place(b) {
    const r = b.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    tip.style.left = '0px'; tip.style.top = '0px';
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, vw - w - 8));
    let y = r.bottom + 8; if (y + h > vh - 8) y = Math.max(8, r.top - h - 8);
    tip.style.left = Math.round(x) + 'px'; tip.style.top = Math.round(y) + 'px';
  }
  function show(b) {
    if (!b.isConnected) return;
    let text = describe(b); if (!text) return;
    if (b.disabled || b.getAttribute('aria-disabled') === 'true') text += ' (not available right now)';
    tip.textContent = text; tip.hidden = false; cur = b; b.setAttribute('aria-describedby', 'cc-tip'); place(b);
  }
  function target(n) { return n && n.closest ? n.closest(SEL) : null; }
  function arm(b, delay) {
    if (b === cur) return;
    hide(); if (!b) return;
    showTimer = setTimeout(() => show(b), delay);
  }

  // Hover: mousemove + elementFromPoint, because a disabled button receives no mouse events of its own.
  let last = 0;
  document.addEventListener('mousemove', e => {
    const now = Date.now(); if (now - last < 80) return; last = now;
    const under = document.elementFromPoint(e.clientX, e.clientY); const b = target(under);
    if (b !== cur) arm(b, 450);
  }, true);
  document.documentElement.addEventListener('mouseleave', hide);
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('wheel', hide, { capture: true, passive: true });
  document.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); }, true);
  document.addEventListener('focusin', e => { const b = target(e.target); if (b && b.matches && b.matches(':focus-visible')) arm(b, 200); }, true);
  document.addEventListener('focusout', hide, true);
  window.addEventListener('blur', hide);
  setInterval(() => { if (cur && (!cur.isConnected || cur.hidden)) hide(); }, 1000);
})();
