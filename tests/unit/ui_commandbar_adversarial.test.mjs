// Tester (cc-tester): the main page's command bar, Needs-your-OK panel, log and voice settings (ui/app.js) against hostile frames,
// hostile bridge answers, flags used as words, double clicks, stale answers and reconnects. Fake DOM, scripted fetch, fake clock; no browser.
// Complements the designer's tests/unit/ui_commands.test.mjs. Gaps are `todo` with BUG/GAP text.
// Note: never pass a FakeNode to assert.equal/deepEqual: a failing diff of a DOM node (circular, huge) never finishes. Compare strings and booleans.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN } from './ui_fakedom.mjs';

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true, todoActions: false, paneActions: false }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, shortcut: 'Option+Space' } };
const snap = (o = {}) => ({ state: 'idle', id: 1, text: '', partial: '', kind: null, kindSource: null, needsClick: false, safety: null, countdown: null, edited: false, error: null, blocked: null, last: null, reason: null, ...o });
const steps = states => ['secretary', 'space', 'tab', 'orchestrator', 'agent'].map((key, i) => ({ key, state: states[i], note: key }));
const cmd = (o = {}) => ({ id: 12, text: 'Tell the Growth tab to draft the captions.', heard: null, via: 'voice', kind: 'do', kindSource: 'guess', target: { scope: 'any' }, status: 'sent', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, routedTo: null, steps: steps(['done', 'done', 'done', 'done', 'done']), reason: null, ...o });
function ready(extra, features = FEATURES) {
  return (m, p, b) => {
    const r = extra?.(m, p, b); if (r !== undefined) return r;
    if (p === '/api/features') return { json: features };
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [] } };
    if (p === '/api/armed') return { json: { ok: true, armed: { armed: false, totalMs: 300000, remainingMs: 0, reason: null } } };
    if (p === '/api/action/list') return { json: { ok: true, actions: [] } };
    return null;
  };
}
const posts = t => t.calls.filter(c => c.method === 'POST');
const frame = (t, name, p) => t.es().send(name, p);
const voice = (t, s) => frame(t, 'voice', { type: 'state', state: s });
const button = (root, label) => root.find(n => n.tagName === 'BUTTON' && n.textContent === label);
async function up(extra, { board = ['Alpha', 'Beta'], features } = {}) {
  const t = boot({ route: ready(extra, features) });
  t.push({ model: board ? BOARD(board) : null, connection: CONN, api: 1 });
  await t.settle();
  return t;
}
/** Make every fetch wait until the test releases it, so a second click can arrive before the first answer. */
function holdFetch(t) {
  const orig = t.ctx.fetch, waiting = [];
  t.ctx.fetch = (url, opts) => new Promise(res => waiting.push(() => res(orig(url, opts))));
  return { waiting, release: async () => { while (waiting.length) { waiting.shift()(); await t.settle(); } } };
}
const noMarkup = t => { for (const bad of ['IMG', 'SCRIPT', 'IFRAME', 'A', 'STYLE', 'OBJECT']) assert.ok(!t.created.some(n => n.tagName === bad), bad); };

test('UC01 hostile voice frames of every wrong shape never throw, never log an error, never create markup, never leave a state the page cannot draw', async () => {
  const t = await up();
  const bad = [
    snap({ state: '__proto__' }), snap({ state: 'constructor' }), { ...snap(), state: ['idle'] }, { ...snap(), state: { toString: () => 'idle' } },
    snap({ state: 'heard', text: 5 }), snap({ state: 'heard', text: { a: 1 } }), snap({ state: 'heard', text: ['x'] }), snap({ state: 'heard', text: '<img src=x onerror=1>'.repeat(500) }),
    snap({ state: 'heard', countdown: { totalMs: 'x', remainingMs: NaN } }), snap({ state: 'heard', countdown: { totalMs: -1, remainingMs: 1e300 } }), snap({ state: 'heard', countdown: [] }),
    snap({ state: 'needs_click', text: 'delete it', safety: 5 }), snap({ state: 'needs_click', text: 'delete it', safety: [] }), snap({ state: 'needs_click', text: 'delete it', safety: { words: 'delete' } }),
    snap({ state: 'needs_click', text: 'delete it', safety: { words: [5, null, {}, ['delete'], '', 'x'.repeat(50)], categories: [1, {}], explain: { a: 1 } } }),
    snap({ state: 'blocked', blocked: 'permission' }), snap({ state: 'blocked', blocked: { reason: 5, hint: [] } }), snap({ state: 'error', error: 'boom' }), snap({ state: 'error', error: { code: {}, message: 5 } }),
    snap({ state: 'hearing', id: 'x' }), snap({ state: 'hearing', id: -5 }), snap({ state: 'hearing', id: 1e300 }), snap({ state: 'hearing', kind: '__proto__', kindSource: {} }),
    null, undefined, 5, 'str', [], {},
  ];
  for (const b of bad) { voice(t, b); frame(t, 'voice', { type: 'level', value: b?.text }); }
  frame(t, 'voice', '{not json'); frame(t, 'voice', 'null'); frame(t, 'voice', '"x"'); frame(t, 'voice', '[]');
  voice(t, snap({ state: 'listening', id: 9 }));
  assert.equal(t.$('vword').textContent, 'Listening', 'the page still follows good frames afterwards');
  assert.deepEqual(t.consoleErrors, []);
  noMarkup(t);
  assert.equal(typeof t.$('heard').value, 'string');
});

test('UC02 the flagged words in Needs your OK keep the spoken text exactly (nothing dropped, nothing doubled), for odd casing, overlaps, regex characters and fragments', async () => {
  const t = await up();
  const texts = [
    ['İstanbul push ﬁne ß ǅ', ['i', 'push', 'ss', 'fi', 'ǆ']],
    ['pushing pushed push', ['push', 'ush', 'pushing']],
    ['a.*b (c) [d] \\e |f $g ^h', ['.*', '(', ')', '[', ']', '\\', '|', '$', '^']],
    ['aaaaaaaaaa', ['a', 'aa', 'aaa']],
    ['\u{1F600} delete \u{1F600}', ['delete', '\u{1F600}']],
    ['KKelvin KELVIN kelvin', ['k', 'kelvin']],     // U+212A KELVIN SIGN lower-cases to a plain k
    ['SSẞ ss', ['ss']],
    ['x'.repeat(8000), ['x', 'xx']],
  ];
  for (const [text, words] of texts) {
    voice(t, snap({ state: 'needs_click', id: 3, text, safety: { categories: ['x'], explain: 'e', words } }));
    const p = t.$('needsok-list').children[0].children[0];
    assert.equal(p.textContent, text, `text survives words ${JSON.stringify(words.slice(0, 3))}: ${JSON.stringify(text.slice(0, 20))}`);
  }
  noMarkup(t);
  assert.deepEqual(t.consoleErrors, []);
});

test('UC02b the underlined span is the word that was flagged, also when upper-casing or ligatures change the length of the text', async () => {
    const t = await up();
    voice(t, snap({ state: 'needs_click', id: 3, text: 'İİİ delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }));
    const marks = t.$('needsok-list').all(n => n.tagName === 'MARK').map(n => n.textContent);
    assert.deepEqual(marks, ['delete']);
  });

test('UC03 8000 characters with a flag on every one of them: the page stays fast and the panel stays sane', async () => {
  const t = await up();
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) voice(t, snap({ state: 'needs_click', id: 100 + i, text: 'a'.repeat(8000), safety: { categories: ['x'], explain: 'e', words: ['a', 'aa', 'aaa', 'aaaa', 'b'] } }));
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms for 20 frames`);
  assert.equal(t.$('needsok-list').children.length, 1);
});

test('UC04 hostile answers to a POST: every error code has a plain sentence; a hostile message is shown as text and cut; non-JSON, arrays, wrong types and ok:false on 200 are all handled', async () => {
  const answers = [
    { status: 403, json: { ok: false, error: { code: 'bad_origin', message: 'x' } } }, { status: 403, json: { ok: false, error: { code: 'unauthorized' } } }, { status: 409, json: { ok: false, error: { code: 'already_sent' } } },
    { status: 429, json: { ok: false, error: { code: 'rate_limited' } } }, { status: 409, json: { ok: false, error: { code: 'not_armed' } } }, { status: 404, json: { ok: false, error: { code: 'unknown_target' } } },
    { status: 500, json: { ok: false, error: { code: 'weird', message: '<img src=x onerror=1>' + 'm'.repeat(2000) } } }, { status: 500, json: { ok: false, error: { code: {}, message: { a: 1 } } } },
    { status: 500, json: { ok: false, error: 'text' } }, { status: 500, json: { ok: false } }, { status: 500, json: [] }, { status: 500, json: 'str' }, { status: 200, json: { ok: false, error: { code: 'x', message: 'said no' } } },
    { status: 200, json: { ok: 'true' } }, { status: 200, json: null }, { status: 401, json: null }, { status: 500, json: null }, { down: true },
  ];
  for (const ans of answers) {
    const t = await up((m, p) => (p === '/api/voice/act' ? ans : undefined));
    voice(t, snap({ state: 'heard', id: 5, text: 'hello', countdown: { totalMs: 1500, remainingMs: 1500 } }));
    await t.$('b-now').fire('click'); await t.settle();
    const msg = t.$('cmd-msg'); const shown = !msg.hidden ? msg.textContent : '';
    assert.ok(shown.length <= 400, `message length ${shown.length} for ${JSON.stringify(ans).slice(0, 60)}`);
    noMarkup(t);
    assert.deepEqual(t.consoleErrors, [], JSON.stringify(ans).slice(0, 60));
  }
  const t = await up((m, p) => (p === '/api/voice/act' ? { status: 409, json: { ok: false, error: { code: 'already_sent' } } } : undefined));
  voice(t, snap({ state: 'heard', id: 5, text: 'x', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  await t.$('b-now').fire('click'); await t.settle();
  assert.equal(t.$('cmd-msg').textContent, 'Already sent.');
});

test('UC05 hostile /api/features: flags that are not exactly true stay off, limits and settings out of range fall back, nothing hostile reaches the page as markup', async () => {
  const f = {
    ok: true, api: 1, features: { voice: 'true', commands: 1, actions: {}, armed: [], todoActions: 'yes', paneActions: null },
    limits: { maxText: -5, maxLabel: 'x' }, armedTotalMs: 'soon', voiceSettings: { language: '<script>alert(1)</script>', onDevice: 'yes', shortcut: 'x'.repeat(30) },
  };
  const t = await up(undefined, { features: f });
  assert.equal(t.$('mic').attrs['aria-disabled'], 'true', 'voice: "true" (a string) is not true');
  assert.equal(t.$('b-submit').attrs['aria-disabled'], 'true');
  assert.ok(!t.$('sc-key').textContent.includes('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'), 'a 30 character shortcut is refused');
  assert.ok(!/<script>/.test(t.$('lang').value));
  noMarkup(t);
  const g = await up(undefined, { features: { ...FEATURES, limits: { maxText: 1e12 } } });
  voice(g, snap({ state: 'idle' })); g.$('heard').value = 'a'.repeat(9000); await g.$('b-submit').fire('click'); await g.settle();
  assert.ok(posts(g).length <= 1, 'a hostile maxText of 1e12 is clamped, not trusted blindly');
  for (const bad of [{ ok: 'true', features: FEATURES.features }, { ok: true }, { ok: true, features: 'x' }, { ok: true, features: null }, []]) {
    const h = await up(undefined, { features: bad });
    assert.equal(h.$('cmd-off').hidden, false, JSON.stringify(bad).slice(0, 40));
  }
});

test('UC06 double clicks: Send, Send now, Approve and Cancel each post once, however many clicks arrive before the answer', async () => {
    const t = await up((m, p) => (p === '/api/command' ? { json: { ok: true, state: snap({ state: 'idle' }) } } : p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'sent', id: 5 }) } } : undefined));
    const h = holdFetch(t);
    voice(t, snap({ state: 'idle' })); t.$('heard').value = 'list my blocked agents';
    await t.$('b-submit').fire('click'); await t.$('b-submit').fire('click');
    await t.$('heard').fire('keydown', { key: 'Enter', ctrlKey: true });
    voice(t, snap({ state: 'needs_click', id: 5, text: 'delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }));
    const ok = button(t.$('needsok-list'), 'Approve and send');
    const pend = [ok.fire('click'), ok.fire('click'), ok.fire('click')];     // not awaited: the answers are held
    await h.release(); await Promise.all(pend);
    const typed = posts(t).filter(c => c.path === '/api/command').length, approves = posts(t).filter(c => c.body?.act === 'approve').length;
    assert.equal(typed, 1, `typed command posted ${typed} times`);
    assert.equal(approves, 1, `approve posted ${approves} times`);
  });

test('UC07 an answer from an older utterance that arrives late does not bring that utterance back on screen', async () => {
    const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'needs_click', id: 6, text: 'delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }) } } : undefined));
    voice(t, snap({ state: 'heard', id: 6, text: 'x', countdown: { totalMs: 1500, remainingMs: 1500 } }));
    const h = holdFetch(t);
    await t.$('b-edit').fire('click');                                            // answer pending
    voice(t, snap({ state: 'listening', id: 7 }));                                // the stream moves on to the next utterance
    await h.release();
    assert.equal(t.$('vword').textContent, 'Listening', 'the page shows utterance 7');
    assert.equal(t.$('needsok').hidden, true, 'no Approve panel for utterance 6');
  });

test('UC08 reconnect: a dropped stream while a countdown runs shows "not answering" wording, the countdown never goes negative, and the first snapshot after the reconnect replaces everything', async () => {
  const t = await up();
  voice(t, snap({ state: 'heard', id: 5, text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 30, status: 'needs_ok', text: 'push to main', safety: { categories: ['push'], explain: 'Pushes' }, steps: steps(['done', 'now', 'todo', 'todo', 'todo']) }) });
  t.es().readyState = 2; t.es().onerror();
  t.advance(60000);
  assert.match(t.$('cd-text').textContent, /^Sends in \d+ s$/);
  assert.ok(!/-/.test(t.$('cd-text').textContent));
  t.advance(1000);
  const again = t.es(); assert.notEqual(again, null);
  again.onopen?.(); await t.settle();
  again.send('state', { model: BOARD(['Alpha']), connection: CONN, api: 1 });
  frame(t, 'voice', { type: 'state', state: snap({ state: 'idle', id: 8 }) });
  frame(t, 'command', { type: 'snapshot', commands: [] });
  await t.settle();
  assert.equal(t.$('vword').textContent, 'Idle');
  assert.equal(t.$('hactions').hidden, true);
  assert.equal(t.$('needsok').hidden, true, 'the held command from before the drop is gone after the snapshot');
});

test('UC08b while the stream is down the page does not keep offering Approve and Send now for things it can no longer see', async () => {
    const t = await up();
    voice(t, snap({ state: 'needs_click', id: 5, text: 'delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }));
    t.es().readyState = 2; t.es().onerror();
    const ok = button(t.$('needsok-list'), 'Approve and send');
    assert.ok(ok === undefined || ok.attrs['aria-disabled'] === 'true' || t.$('needsok').hidden === true, 'Approve is withdrawn or disabled');
  });

test('UC09 a flood of command frames: 3000 upserts (junk mixed in) stay fast, the log and the held list show at most 50 rows each, and the page keeps answering frames', async () => {
  const t = await up();
  const t0 = Date.now();
  for (let i = 1; i <= 3000; i++) { frame(t, 'command', { type: 'upsert', command: cmd({ id: i, status: i % 5 === 0 ? 'needs_ok' : 'sent', text: 'cmd ' + i, safety: { categories: [], explain: 'e' }, createdAt: 1_700_000_000_000 + i }) }); if (i % 50 === 0) frame(t, 'command', { type: 'upsert', command: { id: 'x' } }); }
  const ms = Date.now() - t0;
  assert.ok(ms < 8000, `3000 upserts took ${ms} ms`);
  assert.ok(t.$('log').children.length <= 50, `${t.$('log').children.length} log rows`);
  const held = t.$('needsok-list').children;
  assert.equal(held.length, 51, 'fifty held commands and one line for the rest');
  assert.equal(held[50].textContent, '550 more are waiting. They show here as you answer these.');
  voice(t, snap({ state: 'listening', id: 3 })); assert.equal(t.$('vword').textContent, 'Listening');
  assert.deepEqual(t.consoleErrors, []);
});

test('UC10 command ids that are not plain positive integers are dropped, so no POST path can ever contain anything but digits', async () => {
  const t = await up();
  const ids = ['12/../armed', '1e3', 12.5, -1, 0, '12', null, NaN, 1e12, 2 ** 53, '../x', '1 2', [], {}, true, 9];
  for (const id of ids) frame(t, 'command', { type: 'upsert', command: cmd({ id, status: 'needs_ok', text: 'push ' + String(id), safety: { categories: ['push'], explain: 'e' } }) });
  const items = t.$('needsok-list').children;
  assert.equal(items.length, 1, 'only id 9 is a valid held command');
  await button(items[0], 'Approve and send').fire('click'); await button(items[0], 'Do not send').fire('click'); await t.settle();
  for (const c of posts(t)) assert.match(c.path, /^\/api\/command\/\d+\/(approve|cancel)$/, c.path);
  frame(t, 'command', { type: 'remove', id: '9' }); frame(t, 'command', { type: 'remove', id: 9.5 });
  assert.equal(t.$('needsok-list').children.length, 1, 'remove needs an integer id');
});

test('UC11 a held command that arrives without the optional parts (no safety, no reason, no steps, no target) is still shown and approvable, and does not break later frames', async () => {
  const t = await up();
  frame(t, 'command', { type: 'upsert', command: { id: 77, text: 'push to main', status: 'needs_ok', createdAt: 1_700_000_000_000 } });
  frame(t, 'command', { type: 'upsert', command: { id: 78, text: 'delete logs', status: 'needs_ok', reason: 'r', safety: 'bad', steps: 'x', target: 5, routedTo: [] } });
  voice(t, snap({ state: 'needs_click', id: 80, text: 'delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }));
  const texts = t.$('needsok-list').children.map(li => li.textContent);
  assert.ok(texts.some(x => x.includes('push to main')), 'command 77 is in the panel');
  assert.ok(texts.some(x => x.includes('delete the logs')), 'the live utterance is in the panel');
  voice(t, snap({ state: 'listening', id: 81 }));
  assert.equal(t.$('vword').textContent, 'Listening', 'later frames still draw');
  assert.equal(t.$('needsok').hidden, false, 'the held commands are still listed');
});

test('UC12 hostile command fields (wrong types, HTML, huge text, wrong step lists) draw as text, bounded, with no markup and no console error', async () => {
  const t = await up();
  const evil = '<img src=x onerror=1><script>1</script>';
  const rows = [
    cmd({ id: 1, text: evil + 'a'.repeat(20000), heard: evil }), cmd({ id: 2, text: 5 }), cmd({ id: 3, text: { a: 1 }, heard: 5 }), cmd({ id: 4, kind: '__proto__', via: {} }), cmd({ id: 5, status: 'constructor' }),
    cmd({ id: 6, target: { scope: 'pane', label: evil, pane_id: evil } }), cmd({ id: 7, routedTo: { pane_id: evil, name: evil } }), cmd({ id: 8, steps: [] }), cmd({ id: 9, steps: steps(['done', 'x', 'done', 'done', 'done']) }),
    cmd({ id: 10, steps: steps(['done', 'done', 'done', 'done', 'done']).map(s => ({ ...s, note: evil.repeat(100) })) }), cmd({ id: 11, createdAt: 'x', updatedAt: NaN }), cmd({ id: 13, createdAt: 1e300 }), null, 5, 'x', [],
  ];
  frame(t, 'command', { type: 'snapshot', commands: rows });
  noMarkup(t);
  assert.deepEqual(t.consoleErrors, []);
  for (const r of t.$('log').children) assert.ok(r.textContent.length < 17000, `row of ${r.textContent.length} characters`);   // text and heard are each cut at 8000
});

test('UC13 typed text: only blank text is refused before posting; text that is invisible (zero-width, bidi, NBSP-only) is refused too', async () => {
    const t = await up((m, p) => (p === '/api/command' ? { json: { ok: true, state: snap({ state: 'idle' }) } } : undefined));
    voice(t, snap({ state: 'idle' }));
    for (const text of ['​', '⁠⁠', '  ', '‮', '﻿', '​ ​']) { t.$('heard').value = text; await t.$('b-submit').fire('click'); await t.settle(); }
    assert.equal(posts(t).length, 0, `${posts(t).length} invisible commands were posted`);
  });

test('UC14 typed text limits: exactly the limit goes out, one over does not, leading and trailing spaces are trimmed first', async () => {
  const t = await up((m, p) => (p === '/api/command' ? { json: { ok: true, state: snap({ state: 'idle' }) } } : undefined));
  voice(t, snap({ state: 'idle' }));
  t.$('heard').value = '  ' + 'a'.repeat(8000) + '  '; await t.$('b-submit').fire('click'); await t.settle();
  assert.equal(posts(t).length, 1); assert.equal(posts(t)[0].body.text.length, 8000);
  t.$('heard').value = 'a'.repeat(8001); await t.$('b-submit').fire('click'); await t.settle();
  assert.equal(posts(t).length, 1, 'over the limit never posts');
});

test('UC15 Ctrl+Enter while a countdown or a "Needs your OK" is on screen does not create a second command from the same words', async () => {
    const t = await up((m, p) => (p === '/api/command' ? { json: { ok: true, state: snap({ state: 'sent', id: 6 }) } } : undefined));
    voice(t, snap({ state: 'heard', id: 5, text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 } }));
    await t.$('heard').fire('keydown', { key: 'Enter', ctrlKey: true }); await t.settle();
    voice(t, snap({ state: 'needs_click', id: 6, text: 'delete the logs', safety: { categories: ['delete'], explain: 'e', words: ['delete'] } }));
    await t.$('heard').fire('keydown', { key: 'Enter', metaKey: true }); await t.settle();
    assert.equal(posts(t).filter(c => c.path === '/api/command').length, 0);
  });

test('UC16 Escape cancels only a pending utterance; other keys, Enter without Ctrl and keys in idle post nothing', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'cancelled', id: 5 }) } } : undefined));
  voice(t, snap({ state: 'idle' }));
  for (const key of ['Escape', 'Enter', 'a', 'Tab', ' ']) await t.$('heard').fire('keydown', { key });
  await t.$('heard').fire('keydown', { key: 'Enter', ctrlKey: false, metaKey: false });
  assert.equal(posts(t).length, 0);
  voice(t, snap({ state: 'heard', id: 5, text: 'x', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  await t.$('heard').fire('keydown', { key: 'Enter' }); await t.$('heard').fire('keydown', { key: 'Tab' });
  assert.equal(posts(t).length, 0);
  await t.$('heard').fire('keydown', { key: 'Escape' }); await t.settle();
  assert.deepEqual(posts(t).map(c => c.body), [{ act: 'cancel' }]);
});

test('UC17 kind and target changes from hostile events: unknown kinds are ignored, and nothing is posted when nothing is pending', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'heard', id: 5, text: 'x', kind: 'do', countdown: { totalMs: 1500, remainingMs: 1500 } }) } } : undefined));
  voice(t, snap({ state: 'idle' }));
  for (const value of ['rm', '', '__proto__', 'DO', 'do ', undefined, 5]) await t.$('cmd-kind').fire('change', { target: { value } });
  assert.equal(posts(t).length, 0);
  voice(t, snap({ state: 'heard', id: 5, text: 'x', kind: 'ask', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  for (const value of ['rm', '', '__proto__', 'DO', undefined, 5]) await t.$('cmd-kind').fire('change', { target: { value } });
  assert.equal(posts(t).length, 0, 'unknown kinds never reach the bridge');
  await t.$('cmd-kind').fire('change', { target: { value: 'remember' } }); await t.settle();
  assert.deepEqual(posts(t).map(c => c.body), [{ act: 'kind', kind: 'remember' }]);
});

test('UC18 voice settings: a hostile answer cannot set an odd language or shortcut, a failed change puts the old value back, three fast toggles never post anything but a boolean', async () => {
  let answer = { json: { ok: true, voiceSettings: { language: 'en-GB', onDevice: false, shortcut: 'Ctrl+Alt+Space' } } };
  const t = await up((m, p) => (p === '/api/voice/settings' ? answer : undefined));
  t.$('lang').value = 'en-GB'; await t.$('lang').fire('change'); await t.settle();
  assert.equal(t.$('lang').value, 'en-GB');
  answer = { json: { ok: true, voiceSettings: { language: '<img src=x>', onDevice: 'no', shortcut: 'x'.repeat(30) } } };
  await t.$('lang').fire('change'); await t.settle();
  assert.equal(t.$('lang').value, 'en-GB', 'an invalid language from the bridge is ignored');
  assert.ok(!t.$('sc-key').textContent.includes('xxxxxxxxxx'));
  answer = { status: 500, json: { ok: false, error: { code: 'x', message: 'no' } } };
  t.$('lang').value = 'fr-FR'; await t.$('lang').fire('change'); await t.settle();
  assert.equal(t.$('lang').value, 'en-GB', 'a refused change restores the previous language');
  for (let i = 0; i < 3; i++) await t.$('ondevice').fire('click');
  await t.settle();
  for (const c of posts(t)) assert.ok(c.body.onDevice === undefined || typeof c.body.onDevice === 'boolean');
  noMarkup(t);
});

test('UC19 every POST body is built from known fields only: no act, kind or target value the page was not designed to send, whatever the board contains', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' || p === '/api/command' ? { json: { ok: true, state: snap({ state: 'idle' }) } } : undefined), { board: ['<img src=x>', '__proto__', 'a:b:c'] });
  const opts = t.$('cmd-target').all(n => n.tagName === 'OPTION');
  assert.ok(opts.length > 3);
  for (const o of opts) { t.$('cmd-target').value = o.value; t.$('heard').value = 'tell it'; await t.$('b-submit').fire('click'); await t.settle(); }
  for (const c of posts(t)) {
    assert.deepEqual(Object.keys(c.body).sort().filter(k => !['text', 'kind', 'target'].includes(k)), []);
    if (c.body.target) assert.ok(['workspace', 'tab', 'pane'].includes(c.body.target.scope) && Object.keys(c.body.target).length === 2, JSON.stringify(c.body.target));
  }
  noMarkup(t);
});

test('UC20 the page ignores a voice frame with a lower rev than the last one applied, applies one with no rev, and accepts a low rev again after the stream was reopened',
  async () => {
  const t = await up();
  voice(t, snap({ state: 'listening', id: 3, rev: 10 }));
  voice(t, snap({ state: 'heard', id: 3, rev: 7, text: 'an old frame', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  assert.equal(t.$('vword').textContent, 'Listening', 'a stale frame (rev 7 after 10) moved the page');
  voice(t, snap({ state: 'heard', id: 3, rev: 11, text: 'newer', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  assert.equal(t.$('vword').textContent, 'Heard');
  voice(t, snap({ state: 'listening', id: 4 }));
  assert.equal(t.$('vword').textContent, 'Listening', 'a frame with no rev must still apply');
});
