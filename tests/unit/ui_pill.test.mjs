// The floating pill page (ui/pill.js): maps the bridge's voice frames onto its states, draws only text, and posts only known acts.
// The frame shape under test is the one core/voice.mjs already sends: {type:'state', state:<voice_rules snapshot>}, {type:'level', value}, {type:'helper', ...}.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootPill, read } from './ui_fakedom.mjs';

const snap = (o = {}) => ({ state: 'idle', id: 1, text: '', partial: '', kind: null, kindSource: null, needsClick: false, safety: null, countdown: null, edited: false, error: null, blocked: null, last: null, reason: null, ...o });
const state = (t, s) => t.es().send('voice', { type: 'state', state: s });
const cls = (n, c) => n.className.split(/\s+/).includes(c);
const word = t => t.pill().find(n => cls(n, 'vp-word'))?.textContent;
const buttons = t => t.pill().all(n => n.tagName === 'BUTTON' && n.parent && cls(n.parent, 'vp-actions')).map(n => n.textContent);
const btn = (t, label) => t.pill().find(n => n.tagName === 'BUTTON' && n.textContent === label);

test('idle is just the mic; it is inert until a voice frame arrives', () => {
  const t = bootPill();
  assert.ok(cls(t.pill(), 'vs-idle')); assert.ok(cls(t.pill(), 'vp-left'));
  assert.equal(t.pill().children.length, 1, 'only the mic');
  assert.equal(t.pill().children[0].dataset.act, 'mic');
  assert.equal(t.doc.documentElement.dataset.w, '120');
  assert.equal(t.calls.length, 0);
});

test('the real snapshot states map onto the pill: words, glyph changes, and which buttons exist', () => {
  const t = bootPill();
  const seen = [];
  const cases = [
    [snap({ state: 'listening' }), 'Listening', ['Cancel', 'Send']],
    [snap({ state: 'hearing', text: 'tell the growth' }), 'Hearing you', ['Cancel', 'Send']],
    [snap({ state: 'processing', text: '', partial: 'tell the growth tab' }), 'Processing', []],
    [snap({ state: 'heard', text: 'what is blocked', kind: 'ask', countdown: { totalMs: 1500, remainingMs: 1500 } }), 'Heard', ['Cancel', 'Edit', 'Send now']],
    [snap({ state: 'needs_click', text: 'email the client', safety: { categories: ['mail'], explain: 'Sends a message' } }), 'Needs your OK', ['Approve and send', 'Cancel', 'Edit']],
    [snap({ state: 'editing', text: 'what is blocked' }), 'Heard', ['Cancel']],
    [snap({ state: 'blocked', blocked: { reason: 'not_authorized', hint: 'Turn on the microphone in System Settings.' } }), 'Mic blocked', ['Allow microphone and speech', 'Open System Settings', 'Type instead']],
    [snap({ state: 'error', text: 'half a sentence', error: { code: 'no_final', message: 'no final transcript arrived' } }), 'Problem', ['Edit', 'Dismiss']],
  ];
  for (const [s, w, b] of cases) { state(t, s); seen.push(word(t)); assert.equal(word(t), w, s.state); assert.deepEqual(buttons(t), b, s.state); }
  for (const idle of ['sent', 'cancelled', 'idle']) { state(t, snap({ state: 'listening' })); state(t, snap({ state: idle })); assert.ok(cls(t.pill(), 'vs-idle'), idle + ' collapses to the mic'); }
  assert.equal(new Set(seen).size, seen.length - 1, 'every state has its own word (heard and editing share one on purpose)');
});

test('Processing shows the partial words; Heard counts down from the app\'s remaining time on the page\'s own clock; Editing stops the chip', () => {
  const t = bootPill();
  state(t, snap({ state: 'processing', text: '', partial: 'tell the growth tab' }));
  assert.equal(t.pill().find(n => cls(n, 'vp-text')).textContent, 'tell the growth tab');
  state(t, snap({ state: 'heard', text: 'draft the caption set', kind: 'do', countdown: { totalMs: 3000, remainingMs: 3000 } }));
  assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Sends in 3 s');
  t.advance(1200); assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Sends in 2 s');
  assert.equal(t.pill().find(n => cls(n, 'cd')).style.props['--p'], '0.6');
  state(t, snap({ state: 'editing', text: 'draft the caption set' }));
  assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Editing'); assert.ok(cls(t.pill().find(n => cls(n, 'cd')), 'paused'));
  assert.match(t.pill().textContent, /Fix the words in the main window/);
});

test('Needs your OK: the app\'s sentence and the words it flagged are shown, no countdown, saying yes does nothing', () => {
  const t = bootPill();
  state(t, snap({ state: 'needs_click', text: 'Email the client and mark it PAID', safety: { categories: ['mail', 'pay'], explain: 'Sends a message; Pays', words: ['email', 'paid', '(', '.*'] } }));
  assert.deepEqual(t.pill().all(n => n.tagName === 'MARK').map(n => n.textContent), ['Email', 'PAID'], 'regex characters in flagged words are harmless');
  assert.match(t.pill().textContent, /Sends a message; Pays/); assert.match(t.pill().textContent, /Saying yes does nothing/);
  assert.equal(t.pill().find(n => cls(n, 'cd')), undefined);
  assert.ok(cls(t.pill(), 'vs-needsok'));
});

test('the level frame moves the ring and the bars only while listening or hearing, and is clamped', () => {
  const t = bootPill();
  t.es().send('voice', { type: 'level', value: 0.9 });
  assert.equal(t.pill().find(n => cls(n, 'vp-ring')).style.props['--lvl'], '1.05', 'idle: the ring stays at rest size');
  state(t, snap({ state: 'listening' }));
  t.es().send('voice', { type: 'level', value: 0.9 });
  assert.equal(t.pill().find(n => cls(n, 'vp-ring')).style.props['--lvl'], '1.23');
  t.es().send('voice', { type: 'level', value: 7 });
  assert.equal(t.pill().find(n => cls(n, 'vp-ring')).style.props['--lvl'], '1.25');
  for (const b of t.pill().all(n => n.tagName === 'I' && n.parent && cls(n.parent, 'vp-meter'))) assert.ok(Number(b.style.props['--h']) <= 1);
  t.es().send('voice', { type: 'level', value: 'loud' }); t.es().send('voice', { type: 'helper', ready: { mode: 'live' } });
  assert.equal(word(t), 'Listening');
});

test('reduced motion keeps the ring still', () => {
  const t = bootPill({ reduceMotion: true });
  state(t, snap({ state: 'listening' })); t.es().send('voice', { type: 'level', value: 0.9 });
  assert.equal(t.pill().find(n => cls(n, 'vp-ring')).style.props['--lvl'], undefined);
});

test('bad frames are ignored; hostile text is drawn as text and long text is cut', () => {
  const t = bootPill();
  state(t, snap({ state: 'listening' }));
  t.es().send('voice', '{not json'); t.es().send('voice', 'null'); t.es().send('voice', '[]');
  state(t, snap({ state: 'exploding' })); state(t, null); t.es().send('voice', { type: 'state' }); t.es().send('voice', { type: 'nope' });
  assert.equal(word(t), 'Listening');
  const evil = '<img src=x onerror=alert(1)><script>1</script>';
  state(t, snap({ state: 'heard', text: evil + 'a'.repeat(5000), countdown: { totalMs: 1500, remainingMs: 1500 } }));
  const text = t.pill().find(n => cls(n, 'vp-text')).textContent;
  assert.ok(text.startsWith(evil)); assert.ok(text.length <= 2000);
  for (const bad of ['IMG', 'SCRIPT', 'IFRAME']) assert.ok(!t.created.some(n => n.tagName === bad), bad);
  state(t, snap({ state: 'heard', text: 'ok', countdown: { totalMs: -5, remainingMs: 'x' } }));
  assert.ok(cls(t.pill(), 'vs-heard'), 'a bad countdown does not break the frame');
});

test('buttons post only known acts to /api/voice/act; the Electron preload, when present, is used instead of fetch', async () => {
  const t = bootPill();
  state(t, snap({ state: 'needs_click', text: 'delete the logs', safety: { categories: ['delete'], explain: 'Deletes data' } }));
  await t.$('slot').fire('click', { target: btn(t, 'Approve and send') });
  await t.$('slot').fire('click', { target: btn(t, 'Cancel') });
  const fake = t.pill().find(n => n.tagName === 'BUTTON'); fake.dataset.act = 'rm-rf';
  await t.$('slot').fire('click', { target: fake });
  await t.$('slot').fire('click', { target: t.pill() });
  assert.deepEqual(t.calls.map(c => [c.method, c.path, c.body]), [['POST', '/api/voice/act', { act: 'approve' }], ['POST', '/api/voice/act', { act: 'cancel' }]]);
  const acts = [], sizes = []; let push = null;
  const p = bootPill({ ccPill: { act: a => acts.push(a), size: (w, h) => sizes.push([w, h]), onVoice: f => { push = f; } } });
  state(p, snap({ state: 'heard', text: 'hi', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  await p.$('slot').fire('click', { target: btn(p, 'Send now') });
  assert.deepEqual(acts, ['send']); assert.equal(p.calls.length, 0); assert.ok(sizes.length > 0 && sizes.at(-1)[0] === 120);
  push({ state: 'listening', level: 0.5 }); assert.equal(word(p), 'Listening', 'the preload can push the pill\'s own flat shape');
});

test('losing the stream draws a dashed "not connected" pill and the next frame brings it back; no EventSource is fine', () => {
  const t = bootPill();
  t.es().onerror();
  assert.equal(t.pill().dataset.conn, 'down'); assert.match(t.pill().attrs['aria-label'], /not connected/);
  state(t, snap({ state: 'listening' })); assert.equal(t.pill().dataset.conn, undefined);
  assert.doesNotThrow(() => bootPill({ noEventSource: true }));
});

test('?state= renders one state for screenshots and does nothing when clicked', async () => {
  const t = bootPill({ search: '?state=heard&secs=3&edge=right&text=hello' });
  assert.ok(cls(t.pill(), 'vs-heard')); assert.ok(cls(t.pill(), 'vp-right')); assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Sends in 3 s');
  await t.$('slot').fire('click', { target: btn(t, 'Send now') });
  assert.equal(t.calls.length, 0); assert.equal(t.es(), null, 'no stream in static mode');
});

test('source: pill.html loads only its own css and js; pill.js uses no markup-injection API', () => {
  const html = read('pill.html'), js = read('pill.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]), ['/pill.css', '/pill.js']);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i); assert.doesNotMatch(html, /\son[a-z]+\s*=/i); assert.doesNotMatch(html, /<style|\sstyle\s*=/i);
  for (const re of [/\binnerHTML\b/, /\bouterHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function/, /\bsrcdoc\b/, /DOMParser/]) assert.doesNotMatch(js, re, String(re));
  assert.doesNotMatch(read('pill.css'), /@import|url\(\s*['"]?(https?:)?\/\//i);
});

// ---- accessibility and polish pass ----
const HEARD = (o = {}) => snap({ state: 'heard', id: 7, text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 }, ...o });
const NEEDS = (o = {}) => snap({ state: 'needs_click', id: 8, text: 'delete the logs and push to main', safety: { categories: ['delete', 'push'], explain: 'Deletes data; Pushes code', words: ['delete', 'push'] }, ...o });

test('a button is sent once: five clicks post one act, the button reads as disabled, and the next frame (or 3 s, or a failed post) frees it', async () => {
  const t = bootPill();
  state(t, HEARD());
  const b = btn(t, 'Send now');
  for (let i = 0; i < 5; i++) await t.$('slot').fire('click', { target: b });
  assert.equal(t.calls.length, 1);
  assert.equal(b.attrs['aria-disabled'], 'true');
  await t.$('slot').fire('click', { target: btn(t, 'Cancel') });
  assert.equal(t.calls.length, 2, 'a different button is not blocked');
  t.advance(3100);
  assert.equal(b.attrs['aria-disabled'], undefined);
  await t.$('slot').fire('click', { target: b });
  assert.equal(t.calls.length, 3, 'after 3 s the same button works again');
  state(t, HEARD({ id: 8 }));
  await t.$('slot').fire('click', { target: btn(t, 'Send now') });
  assert.equal(t.calls.length, 4, 'a new frame frees the lock');
});

test('a post that fails frees the button at once', async () => {
  const t = bootPill();
  t.ctx.fetch = () => Promise.reject(new Error('down'));
  state(t, NEEDS());
  const b = btn(t, 'Approve and send');
  await t.$('slot').fire('click', { target: b });
  await new Promise(r => setImmediate(r));
  assert.equal(b.attrs['aria-disabled'], undefined);
});

test('while the stream is down the pill offers no buttons and no countdown, says why, and everything comes back with the next frame', () => {
  const t = bootPill();
  state(t, NEEDS()); t.es().onerror();
  assert.deepEqual(t.pill().all(n => n.tagName === 'BUTTON'), []);
  assert.match(t.pill().textContent, /Not connected to the app, so the buttons are off/);
  state(t, HEARD()); assert.equal(t.pill().dataset.conn, undefined);
  t.es().onerror();
  assert.deepEqual(t.pill().all(n => n.tagName === 'BUTTON'), []);
  assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Waiting for the app');
  const w = t.clock.timers.length;
  t.advance(5000);
  assert.equal(t.pill().find(n => cls(n, 'cd-text')).textContent, 'Waiting for the app', 'the chip does not keep counting');
  state(t, HEARD({ id: 9 }));
  assert.deepEqual(buttons(t), ['Cancel', 'Edit', 'Send now']);
  assert.ok(w >= 0);
});

test('a screen reader hears calm changes politely and the ones that need you at once: Needs your OK, Problem and Mic blocked go to the alert', () => {
  const t = bootPill();
  state(t, snap({ state: 'listening' }));
  assert.equal(t.$('live').textContent, 'Listening'); assert.equal(t.$('live').attrs['aria-live'], 'polite'); assert.equal(t.$('alert').textContent, '');
  state(t, NEEDS());
  assert.match(t.$('alert').textContent, /^Needs your OK: delete the logs and push to main/);
  assert.equal(t.$('live').attrs['aria-live'], 'off', 'the polite region keeps its text but does not repeat the alert');
  state(t, HEARD({ id: 9 }));
  assert.equal(t.$('alert').textContent, ''); assert.equal(t.$('live').attrs['aria-live'], 'polite'); assert.match(t.$('live').textContent, /^Heard: what is the builder doing/);
  state(t, snap({ state: 'error', error: { code: 'x', message: 'The recogniser stopped.' } }));
  assert.match(t.$('alert').textContent, /^Problem: The recogniser stopped\./);
  state(t, snap({ state: 'blocked', blocked: { reason: 'not_authorized', hint: 'Allow the microphone.' } }));
  assert.match(t.$('alert').textContent, /^Mic blocked: Allow the microphone\./);
});

test('the pill is rebuilt on each change, but keyboard focus stays on the same button when the same state redraws', () => {
  const t = bootPill();
  state(t, NEEDS()); btn(t, 'Cancel').focus();
  assert.equal(t.doc.activeElement.textContent, 'Cancel');
  state(t, NEEDS({ safety: { categories: ['delete'], explain: 'Deletes data', words: ['delete'] } }));
  assert.equal(t.doc.activeElement.textContent, 'Cancel');
  assert.ok(t.pill().find(n => n === t.doc.activeElement), 'and it is the new button, not the one that was thrown away');
});

test('pill.html has the polite status and the assertive alert, both screen-reader only', () => {
  const html = read('pill.html');
  assert.match(html, /<p class="sr" id="live" role="status" aria-live="polite"><\/p>/);
  assert.match(html, /<p class="sr" id="alert" role="alert"><\/p>/);
});
