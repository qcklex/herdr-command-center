// Tester (cc-tester): ui/pill.js against hostile frames, hostile text, flags used as words, reconnect storms and a hostile preload.
// Complements the designer's tests/unit/ui_pill.test.mjs. Fake DOM (tests/unit/ui_fakedom.mjs), fake clock, no browser, no bridge.
// Gaps are `todo` with BUG/GAP text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootPill, FakeEventSource } from './ui_fakedom.mjs';

const snap = (o = {}) => ({ state: 'idle', id: 1, text: '', partial: '', kind: null, kindSource: null, needsClick: false, safety: null, countdown: null, edited: false, error: null, blocked: null, last: null, reason: null, ...o });
const state = (t, s) => t.es().send('voice', { type: 'state', state: s });
const cls = (n, c) => n.className.split(/\s+/).includes(c);
const word = t => t.pill().find(n => cls(n, 'vp-word'))?.textContent;
const btn = (t, label) => t.pill().find(n => n.tagName === 'BUTTON' && n.textContent === label);
const textOf = t => t.pill().find(n => cls(n, 'vp-text'))?.textContent;
const marks = t => t.pill().all(n => n.tagName === 'MARK').map(n => n.textContent);
const noMarkup = t => { for (const bad of ['IMG', 'SCRIPT', 'IFRAME', 'A', 'STYLE', 'OBJECT', 'SVG_FAKE']) assert.ok(!t.created.some(n => n.tagName === bad), bad); };
const HEARD = (o = {}) => snap({ state: 'heard', text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 }, ...o });
const NEEDS = (o = {}) => snap({ state: 'needs_click', text: 'delete the logs and push to main', safety: { categories: ['delete', 'push'], explain: 'Deletes data; Pushes code', words: ['delete', 'push'] }, ...o });

test('PA01 frames whose state names are Object.prototype members or other junk are ignored, in the snapshot shape and the flat shape', () => {
  const t = bootPill();
  state(t, snap({ state: 'listening' }));
  for (const s of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype', '', ' idle', 'IDLE', 'idle\n', ['idle'], { toString: () => 'idle' }, 5, null, true]) {
    state(t, { ...snap(), state: s });
    t.es().send('voice', { state: s, text: 'x' });                       // flat shape
    t.es().send('voice', { type: 'state', state: { state: s } });
    assert.equal(word(t), 'Listening', `state ${JSON.stringify(s)} moved the pill`);
  }
  for (const f of ['{"type":"state","state":{"state":"idle","__proto__":{"state":"needs_click"}}}', '{"__proto__":{"state":"needsok"},"type":"nope"}']) { t.es().send('voice', f); }
  assert.equal(({}).state, undefined);
  assert.notEqual(word(t), 'Needs your OK');
});

test('PA02 every text-like field of the wrong type becomes empty text, never the string "[object Object]" or a throw', () => {
  const t = bootPill();
  for (const bad of [5, null, true, ['a', 'b'], { toString: () => 'EVIL' }, { a: 1 }]) {
    state(t, HEARD({ text: bad }));
    assert.equal(textOf(t), '', JSON.stringify(bad));
    state(t, snap({ state: 'processing', text: bad, partial: bad }));
    assert.equal(textOf(t), '', JSON.stringify(bad));
    state(t, snap({ state: 'blocked', blocked: { reason: bad, hint: bad } }));
    assert.ok(!/object Object|EVIL/.test(t.pill().textContent), JSON.stringify(bad));
    state(t, snap({ state: 'error', error: { code: bad, message: bad } }));
    assert.ok(!/object Object|EVIL/.test(t.pill().textContent), JSON.stringify(bad));
  }
});

test('PA03 numbers from outside (NaN, Infinity, negatives, strings, 1e999, huge) never show NaN, Infinity or a negative second in the chip, and never throw', () => {
  const t = bootPill();
  const bads = [NaN, Infinity, -Infinity, -5, '3', '', null, {}, [], Number.MAX_VALUE, 1e300, 3600001, -1e9];
  for (const x of bads) {
    state(t, snap({ state: 'heard', text: 'hi', countdown: { totalMs: x, remainingMs: x } }));
    state(t, snap({ state: 'heard', text: 'hi', countdown: { totalMs: 1500, remainingMs: x } }));
    state(t, snap({ state: 'heard', text: 'hi', countdown: { totalMs: x, remainingMs: 1500 } }));
    const chip = t.pill().find(n => cls(n, 'cd-text'))?.textContent ?? '';
    assert.ok(!/NaN|Infinity|-\d/.test(chip), `${JSON.stringify(x)} -> ${chip}`);
    t.es().send('voice', { type: 'level', value: x });
  }
  state(t, snap({ state: 'listening' }));
  for (const x of bads) t.es().send('voice', { type: 'level', value: x });
  for (const b of t.pill().all(n => n.tagName === 'I')) { const h = Number(b.style.props['--h']); assert.ok(h >= 0.1 && h <= 1, `bar ${h}`); }
  const ring = t.pill().find(n => cls(n, 'vp-ring')); const lvl = Number(ring.style.props['--lvl']);
  assert.ok(lvl >= 1.05 && lvl <= 1.25, `ring ${lvl}`);
});

test('PA04 flags used as words: regex characters are literal, empty and non-string flags are dropped, only 20 flags of 40 characters count, matching is case-insensitive and keeps the original text', () => {
  const t = bootPill();
  const tricky = ['.*', '(', ')', '[', ']', '\\', '|', '$', '^', '+', '?', '{', '}', '(?:)', '(a+)+$', '\\1', '.'];
  for (const f of tricky) {
    state(t, NEEDS({ text: `a ${f} b ${f}${f} c`, safety: { explain: '', words: [f] } }));
    assert.equal(textOf(t), `a ${f} b ${f}${f} c`, `the text survives flag ${JSON.stringify(f)}`);
    assert.ok(marks(t).every(m => m === f), `only the literal ${JSON.stringify(f)} is marked: ${JSON.stringify(marks(t))}`);
    assert.equal(marks(t).length, 3, JSON.stringify(f));
  }
  state(t, NEEDS({ text: 'DELETE it and Push it', safety: { explain: '', words: ['delete', 'PUSH'] } }));
  assert.deepEqual(marks(t), ['DELETE', 'Push'], 'case-insensitive, original spelling kept');
  state(t, NEEDS({ text: 'x '.repeat(30) + 'delete', safety: { explain: '', words: ['', 5, null, {}, ['delete'], 'x'.repeat(41), 'delete'] } }));
  assert.deepEqual(marks(t), ['delete'], 'empty, non-string and over-long flags are dropped');
  const many = Array.from({ length: 50 }, (_, i) => 'q' + String(i).padStart(2, '0') + 'z');   // none is a prefix of another
  state(t, NEEDS({ text: many.join(' '), safety: { explain: '', words: many } }));
  assert.equal(marks(t).length, 20, 'only the first 20 flags are used');
  noMarkup(t);
});

test('PA05 a flag that is a letter or a fragment marks inside words but the whole text stays exactly as spoken (nothing dropped, nothing doubled)', () => {
  const t = bootPill();
  for (const [text, words] of [['aaaaaaaa', ['a']], ['pushing pushed push', ['push']], ['ǅ ß İstanbul ﬁne', ['ss', 'i', 'fi', 'ǆ']], ['emoji \u{1F600}\u{1F600} done', ['\u{1F600}']], ['a\u0000b‮c', ['\u0000', '‮']], ['x'.repeat(2000), ['x', 'xx', 'xxx']]]) {
    state(t, NEEDS({ text, safety: { explain: '', words } }));
    assert.equal(textOf(t), text.slice(0, 2000), JSON.stringify(text.slice(0, 20)));
  }
});

test('PA06 2000 characters with a flag on every character: bounded work and bounded nodes', () => {
  const t = bootPill();
  const t0 = Date.now();
  state(t, NEEDS({ text: 'a'.repeat(5000), safety: { explain: '', words: ['a', 'aa', 'aaa'] } }));
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.equal(textOf(t).length, 2000);
  assert.ok(marks(t).length <= 2000);
  assert.ok(t.created.length < 6000, `${t.created.length} nodes created`);
});

test('PA07 2000 state frames in a row (all states, junk between them) stay under a second, keep exactly one pill in the slot and at most one pending timer', () => {
  const t = bootPill();
  const order = [snap({ state: 'listening' }), snap({ state: 'hearing', text: 'tell' }), snap({ state: 'processing', partial: 'tell the' }), HEARD(), NEEDS(), snap({ state: 'editing', text: 'x' }), snap({ state: 'blocked' }), snap({ state: 'error', error: { message: 'e' } }), snap({ state: 'idle' })];
  const t0 = Date.now();
  for (let i = 0; i < 2000; i++) { state(t, order[i % order.length]); if (i % 7 === 0) t.es().send('voice', '{nope'); if (i % 11 === 0) t.es().send('voice', { type: 'level', value: (i % 100) / 100 }); }
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  assert.equal(t.$('slot').children.length, 1);
  assert.ok(t.clock.timers.length <= 1, `${t.clock.timers.length} timers pending`);
});

test('PA08 the countdown chip ticks only while Heard: leaving Heard (to any state) stops the interval, and re-entering it never stacks intervals', () => {
  const t = bootPill();
  for (const leave of ['idle', 'listening', 'needs_click', 'editing', 'blocked', 'error', 'cancelled']) {
    for (let i = 0; i < 20; i++) state(t, HEARD({ countdown: { totalMs: 1500, remainingMs: 1500 - i } }));
    assert.equal(t.clock.timers.length, 1, 'one interval while Heard');
    state(t, leave === 'needs_click' ? NEEDS() : snap({ state: leave, text: 'x', error: { message: 'm' } }));
    assert.equal(t.clock.timers.length, 0, `after ${leave}`);
  }
});

test('PA09 the chip counts down on the page clock and never goes below 0 or above the bridge\'s total; a frame later resets it', () => {
  const t = bootPill();
  state(t, HEARD({ countdown: { totalMs: 3000, remainingMs: 3000 } }));
  const chip = () => t.pill().find(n => cls(n, 'cd-text')).textContent;
  assert.equal(chip(), 'Sends in 3 s');
  t.advance(2500); assert.equal(chip(), 'Sends in 1 s');
  t.advance(60000); assert.equal(chip(), 'Sends in 0 s', 'a stalled stream cannot make the chip negative');
  state(t, HEARD({ countdown: { totalMs: 3000, remainingMs: 2200 } })); assert.equal(chip(), 'Sends in 3 s');
});

test('PA10 reconnect: errors while the browser is still retrying open nothing new; a closed stream is reopened with 1 s, 2 s, 4 s, then 5 s waits; a good frame resets the wait', () => {
  const t = bootPill();
  const first = t.es();
  for (let i = 0; i < 20; i++) first.onerror();                                           // readyState 1: the browser retries by itself
  assert.equal(FakeEventSource.all.length, 1);
  assert.equal(t.pill().dataset.conn, 'down');
  const waits = [];
  let cur = first;
  for (let i = 0; i < 6; i++) {
    cur.readyState = 2; cur.onerror(); cur.onerror(); cur.onerror();                         // CLOSED, several errors in a row: one timer only
    const before = FakeEventSource.all.length;
    const pending = t.clock.timers.map(x => x.at - t.clock.t);
    assert.equal(pending.length, 1, `exactly one reconnect timer (${pending})`);
    waits.push(pending[0]);
    t.advance(pending[0] - 1); assert.equal(FakeEventSource.all.length, before, 'not early');
    t.advance(1); assert.equal(FakeEventSource.all.length, before + 1);
    cur = t.es();
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 5000, 5000, 5000]);
  cur.send('voice', { type: 'state', state: snap({ state: 'listening' }) });
  assert.equal(t.pill().dataset.conn, undefined, 'a frame brings the pill back');
  cur.readyState = 2; cur.onerror();
  assert.equal(t.clock.timers[0].at - t.clock.t, 1000, 'the good frame reset the wait');
});

test('PA11 a stream that opens and fails 200 times creates exactly one EventSource at a time and leaves no timer pile', () => {
  const t = bootPill();
  for (let i = 0; i < 200; i++) { const e = t.es(); e.readyState = 2; e.onerror(); t.advance(5000); }
  assert.equal(FakeEventSource.all.length, 201);
  assert.ok(FakeEventSource.all.slice(0, -1).every(e => e.readyState === 2), 'every old stream was closed');
  assert.ok(t.clock.timers.length <= 1);
});

test('PA12 the stream can come back in a different state: the pill shows the new one, not the state from before the drop', () => {
  const t = bootPill();
  state(t, NEEDS());
  const e = t.es(); e.readyState = 2; e.onerror();
  assert.equal(t.pill().dataset.conn, 'down');
  t.advance(1000); t.es().onopen?.();
  t.es().send('voice', { type: 'state', state: snap({ state: 'idle' }) });
  assert.ok(cls(t.pill(), 'vs-idle')); assert.equal(t.pill().dataset.conn, undefined);
  assert.equal(t.pill().all(n => n.tagName === 'BUTTON').length, 1, 'only the mic button; no stale Approve');
});

test('PA13 while the stream is down the pill does not offer to approve or send something it can no longer see', () => {
    const t = bootPill();
    state(t, NEEDS());
    t.es().onerror();
    assert.ok(btn(t, 'Approve and send') === undefined, 'no Approve while disconnected');   // not assert.equal: a failing diff of a DOM node never finishes
    state(t, HEARD()); t.es().onerror();
    assert.ok(btn(t, 'Send now') === undefined, 'no Send now while disconnected');
  });

test('PA14 act posts: only the six known acts leave the pill, whatever data-act says, whoever is clicked, and a target without closest() (a text node) is ignored', async () => {
  const t = bootPill();
  state(t, NEEDS());
  const b = btn(t, 'Cancel');
  for (const bad of ['rm-rf', '', 'APPROVE', 'approve ', 'approve\n', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'approve,send', undefined]) {
    b.dataset.act = bad; await t.$('slot').fire('click', { target: b });
  }
  for (const target of [{}, { closest: null }, { closest: () => null }, { closest: () => ({ dataset: {} }) }, { closest: () => ({ dataset: { act: 'evil' } }) }]) await t.$('slot').fire('click', { target });
  assert.deepEqual(t.calls, []);
  for (const a of ['mic', 'cancel', 'edit', 'send', 'approve', 'settings']) { b.dataset.act = a; await t.$('slot').fire('click', { target: b }); }
  assert.deepEqual(t.calls.map(c => c.body), ['mic', 'cancel', 'edit', 'send', 'approve', 'settings'].map(act => ({ act })));
  assert.ok(t.calls.every(c => c.method === 'POST' && c.path === '/api/voice/act'));
});

test('PA15 a fetch that throws, or no fetch at all, does not break the pill when a button is clicked', async () => {
  const t = bootPill();
  state(t, NEEDS());
  t.ctx.fetch = () => { throw new Error('boom'); };
  await t.$('slot').fire('click', { target: btn(t, 'Approve and send') });
  t.ctx.fetch = () => Promise.reject(new Error('down'));
  await t.$('slot').fire('click', { target: btn(t, 'Cancel') });
  delete t.ctx.fetch;
  await t.$('slot').fire('click', { target: btn(t, 'Cancel') });
  assert.ok(cls(t.pill(), 'vs-needsok'));
});

test('PA16 one click on "Approve and send" posts once, even when clicked five times before the answer', async () => {
    const t = bootPill();
    state(t, NEEDS());
    const b = btn(t, 'Approve and send');
    for (let i = 0; i < 5; i++) await t.$('slot').fire('click', { target: b });
    assert.equal(t.calls.length, 1);
  });

test('PA17 a hostile preload: onVoice that throws, act that throws, size that throws, act that is not a function, onVoice frames of every wrong shape', async () => {
  let push = null;
  const t = bootPill({ ccPill: { onVoice: f => { push = f; throw new Error('preload bug'); }, act: () => { throw new Error('act bug'); }, size: () => { throw new Error('size bug'); } } });
  assert.ok(push);
  state(t, HEARD());
  await t.$('slot').fire('click', { target: btn(t, 'Send now') });
  assert.equal(t.calls.length, 0, 'a throwing preload act is not retried through fetch (one path only)');
  for (const f of [null, undefined, 5, 'str', [], {}, { state: 'nope' }, { type: 'state' }, { type: 'level', value: 'x' }, { state: '__proto__' }]) assert.doesNotThrow(() => push(f), JSON.stringify(f));
  push({ state: 'listening', level: 0.4 });
  assert.equal(word(t), 'Listening');
  const t2 = bootPill({ ccPill: { act: 'not a function', size: 5, onVoice: 'nope' } });
  state(t2, HEARD()); await t2.$('slot').fire('click', { target: btn(t2, 'Send now') });
  assert.deepEqual(t2.calls.map(c => c.body), [{ act: 'send' }], 'a preload without a usable act falls back to the bridge');
});

test('PA18 ?state= with hostile query values never throws, never injects, and shows a calm pill', async () => {
  const q = s => '?' + s;
  const cases = [
    'state=__proto__', 'state=constructor', 'state=hasOwnProperty', 'state=', 'state=IDLE', 'state=heard&secs=abc', 'state=heard&secs=-5', 'state=heard&secs=1e999', 'state=heard&secs=NaN', 'state=heard&secs=99999999',
    'state=hearing&level=nan', 'state=hearing&level=-1', 'state=hearing&level=9', 'state=needsok&text=%3Cimg%20src%3Dx%20onerror%3D1%3E&flags=%2E%2A,(,,,[', 'state=needsok&flags=' + 'a,'.repeat(5000),
    'state=heard&edge=../../x', 'state=heard&edge=left%0Aright', 'state=idle&bg=%22%3E%3Cscript%3E', 'state=blocked&reason=__proto__', 'state=blocked&reason=%3Cb%3E', 'state=heard&text=' + 'z'.repeat(100000), 'state=heard&paused=%00', 'state=error&conn=down',
  ];
  for (const c of cases) {
    const t = bootPill({ search: q(c) });
    assert.ok(t.pill(), c.slice(0, 40));
    noMarkup(t);
    assert.ok((textOf(t) ?? '').length <= 2000);
    assert.equal(t.es(), null, 'static mode opens no stream');
    for (const b of t.pill().all(n => n.tagName === 'BUTTON')) await t.$('slot').fire('click', { target: b });
    assert.equal(t.calls.length, 0, `static pill posted something for ${c.slice(0, 40)}`);
    assert.ok(['left', 'right'].includes(t.doc.documentElement.dataset.edge), 'edge is always left or right');
    assert.ok(t.doc.documentElement.dataset.bg === undefined || ['light', 'dark'].includes(t.doc.documentElement.dataset.bg));
  }
});

test('PA19 the live region (screen readers) carries hostile text as text and is bounded', () => {
  const t = bootPill();
  state(t, NEEDS({ text: '<b>x</b>'.repeat(500) }));
  assert.ok(t.$('live').textContent.length <= 'Needs your OK: '.length + 200);
  assert.ok(t.$('live').children.length === 0);
  state(t, snap({ state: 'blocked', blocked: { reason: 'not_authorized', hint: 'h'.repeat(5000) } }));
  assert.ok(t.$('live').textContent.length <= 'Mic blocked: '.length + 200);
});

test('PA20 shortcut and edge from a frame: only a short string / left or right is taken, and the shortcut only reaches text and attributes', () => {
  const t = bootPill();
  t.es().send('voice', { state: 'idle', shortcut: '"><img src=x onerror=1>', edge: 'top' });
  noMarkup(t);
  assert.ok(['left', 'right'].includes(t.doc.documentElement.dataset.edge));
  t.es().send('voice', { state: 'idle', shortcut: 'x'.repeat(25) });
  const mic = t.pill().children[0];
  assert.ok(!(mic.attrs['aria-label'] ?? '').includes('x'.repeat(25)), 'a 25 character shortcut is refused');
});

test('PA21 a voice frame with a lower rev than the last one applied is stale and is ignored (an old frame or an old GET answer arriving late must not bring "email" back over the full text)',
  () => {
  const t = bootPill();
  state(t, snap({ state: 'listening', rev: 10, id: 3 }));
  state(t, snap({ state: 'needs_click', rev: 7, id: 3, text: 'email', safety: { categories: ['mail'], explain: 'Sends mail', words: ['email'] } }));
  assert.equal(word(t), 'Listening', 'a stale frame (rev 7 after rev 10) moved the pill');
  state(t, snap({ state: 'heard', rev: 11, id: 3, text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  assert.equal(word(t), 'Heard', 'a newer frame was ignored');
  state(t, snap({ state: 'listening', rev: 'x', id: 3 })); state(t, snap({ state: 'listening', rev: NaN, id: 3 })); state(t, snap({ state: 'listening', rev: -5, id: 3 }));
  assert.ok(['Heard', 'Listening'].includes(word(t)), 'junk revs must not blank the pill');
});

test('PA22 after the stream is reopened (the app was restarted and its rev started again at 1) a low rev is accepted: the pill never freezes on the old session', () => {
  const t = bootPill();
  state(t, snap({ state: 'listening', rev: 500, id: 90 }));
  assert.equal(word(t), 'Listening');
  let cur = t.es(); cur.readyState = 2; cur.onerror(); t.advance(1000); cur = t.es(); cur.open?.();
  state(t, snap({ state: 'needs_click', rev: 1, id: 1, text: 'delete the logs', safety: { categories: ['delete'], explain: 'Deletes data', words: ['delete'] } }));
  assert.equal(word(t), 'Needs your OK', 'a restarted app\'s first frame (rev 1) was dropped as stale');
});
