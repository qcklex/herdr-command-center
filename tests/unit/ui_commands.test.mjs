// The command bar, log, Needs-your-OK panel, drawer and armed switch in ui/app.js, driven through a fake DOM built from the real index.html.
// Contract under test: docs/BRIDGE-API.md. Every bridge answer here is scripted; nothing starts herdr or a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN, read } from './ui_fakedom.mjs';

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true, todoActions: true, paneActions: false }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, shortcut: 'Option+Space' } };
const ACTIONS = ['workspace.rename', 'workspace.focus', 'workspace.close', 'tab.create', 'tab.rename', 'tab.focus', 'tab.move', 'tab.close'].map(name => ({ name }));
const snap = (o = {}) => ({ state: 'idle', id: 1, text: '', partial: '', kind: null, kindSource: null, needsClick: false, safety: null, countdown: null, edited: false, error: null, blocked: null, last: null, reason: null, ...o });
const ARMED_OFF = { armed: false, totalMs: 300000, remainingMs: 0, reason: null };
const ARMED_ON = { armed: true, totalMs: 300000, remainingMs: 300000, reason: null };
const steps = states => ['secretary', 'space', 'tab', 'orchestrator', 'agent'].map((key, i) => ({ key, state: states[i], note: key + ' note' }));
const cmd = (o = {}) => ({ id: 12, text: 'Tell the Growth tab to draft the captions.', heard: null, via: 'voice', kind: 'do', kindSource: 'guess', target: { scope: 'any' }, status: 'sent', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, steps: steps(['done', 'done', 'done', 'done', 'now']), safety: { categories: [], explain: '' }, reason: null, reply: null, routedTo: { pane_id: 'w1:p1', name: 'agent-1' }, edited: false, rating: null, ...o });

// A bridge that has everything. `extra` can answer first; return undefined to fall through.
function ready(extra) {
  return (m, p, b) => {
    const r = extra?.(m, p, b); if (r !== undefined) return r;
    if (p === '/api/features') return { json: FEATURES };
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [] } };
    if (p === '/api/armed') return { json: { ok: true, armed: ARMED_OFF } };
    if (p === '/api/action/list') return { json: { ok: true, actions: ACTIONS } };
    return null;
  };
}
const hasClass = (n, c) => n.className.split(/\s+/).includes(c);
const byClass = (root, c) => root.all(n => hasClass(n, c));
const button = (root, label) => root.find(n => n.tagName === 'BUTTON' && n.textContent === label);
const posts = t => t.calls.filter(c => c.method === 'POST');
const frame = (t, name, p) => t.es().send(name, p);
const voice = (t, s) => frame(t, 'voice', { type: 'state', state: s });
const API = { api: 1 };
async function up(extra, board = ['Alpha', 'Beta']) {
  const t = boot({ route: ready(extra) });
  t.push({ model: board ? BOARD(board) : null, connection: CONN, ...API });
  await t.settle();
  return t;
}

test('every new endpoint missing (plain 404): a visible "Not connected yet" note, locked controls, the board still works, no console errors, no POST sent', async () => {
  const t = boot({ route: () => null });
  t.push({ model: BOARD(['A', 'B']), connection: CONN, ...API });
  await t.settle();
  assert.equal(t.$('cmd-off').hidden, false);
  assert.match(t.$('cmd-off').textContent, /Not connected yet/);
  assert.equal(t.$('spaces').children.length, 2, 'the board still draws');
  assert.equal(t.$('mic').attrs['aria-disabled'], 'true');
  assert.equal(t.$('b-submit').attrs['aria-disabled'], 'true');
  assert.equal(t.$('armed-text').textContent, 'Armed: not connected yet');
  assert.match(t.$('log-empty').textContent, /fills in once/);
  await t.$('mic').fire('click'); await t.$('b-submit').fire('click'); await t.$('armed').fire('click');
  assert.match(t.$('cmd-msg').textContent, /Not connected yet/);
  assert.match(t.$('dr-msg').textContent, /Not connected yet/);
  assert.equal(posts(t).length, 0, 'nothing is sent to an endpoint that is not there');
  assert.deepEqual(t.consoleErrors, []);
});

test('the bridge as it is today (no `api` in the state frame): the same note, and the page asks it for nothing, so no 404 reaches the console', async () => {
  const t = boot({ route: () => null });
  assert.equal(t.$('cmd-off').hidden, true, 'nothing is said before the first frame');
  t.push({ model: BOARD(['A']), connection: CONN });
  await t.settle();
  assert.equal(t.$('cmd-off').hidden, false); assert.match(t.$('cmd-off').textContent, /Not connected yet/);
  assert.equal(t.$('mic').attrs['aria-disabled'], 'true'); assert.equal(t.$('spaces').children.length, 1);
  t.push({ model: BOARD(['A']), connection: CONN }); await t.settle();
  assert.equal(t.calls.length, 0, 'not one request');
  t.push({ model: BOARD(['A']), connection: CONN, ...API }); await t.settle();
  assert.deepEqual(t.calls.map(c => c.path), ['/api/features'], 'the bridge is upgraded while the page is open: the page picks it up');
  assert.deepEqual(t.consoleErrors, []);
});

test('no fetch at all: same note, nothing throws', async () => {
  const t = boot({ noFetch: true });
  t.push({ model: BOARD(['A']), connection: CONN, ...API }); await t.settle();
  assert.equal(t.$('cmd-off').hidden, false);
  assert.equal(t.$('mic').attrs['aria-disabled'], 'true');
  assert.equal(t.$('spaces').children.length, 1);
  assert.deepEqual(t.consoleErrors, []);
});

test('the app does not answer at all: "not answering" wording, then it recovers when the stream reopens', async () => {
  let down = true;
  const t = boot({ route: ready(() => (down ? { down: true } : undefined)) });
  t.push({ model: BOARD(['A']), connection: CONN, ...API }); await t.settle();
  assert.equal(t.$('cmd-off').hidden, false);
  assert.match(t.$('cmd-off-body').textContent, /not answering/);
  down = false; t.es().open(); t.push({ model: BOARD(['A']), connection: CONN, ...API }); await t.settle();
  assert.equal(t.$('cmd-off').hidden, true);
  assert.equal(t.$('mic').attrs['aria-disabled'], 'false');
});

test('a 404 that carries JSON is a real answer, not "endpoint missing"; bad shapes from /api/features count as missing', async () => {
  const t = boot({ route: (m, p) => (p === '/api/features' ? { json: { ok: true, features: 'nope' } } : null) });
  t.push({ model: BOARD(['A']), connection: CONN, ...API }); await t.settle();
  assert.equal(t.$('cmd-off').hidden, false);
  const u = await up((m, p) => (p === '/api/commands?limit=50' ? { status: 404, json: { ok: false, error: { code: 'unknown_command', message: 'x' } } } : undefined));
  assert.equal(u.$('cmd-off').hidden, true, 'features were fine; a JSON 404 on the log does not hide them');
});

test('voice frames drive the mic, the words and the meter; Cancel, Edit and Send now post the right act', async () => {
  const t = await up((m, p, b) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'cancelled', id: 2 }) } } : undefined));
  assert.equal(t.$('cmd-off').hidden, true);
  assert.equal(t.$('mic').dataset.state, 'idle');
  voice(t, snap({ state: 'listening', id: 2 }));
  assert.equal(t.$('mic').dataset.state, 'listening'); assert.equal(t.$('mic-label').textContent, 'Click to stop'); assert.equal(t.$('vword').textContent, 'Listening');
  voice(t, snap({ state: 'hearing', id: 2, text: 'tell the growth' }));
  assert.equal(t.$('heard').value, 'tell the growth'); assert.equal(t.$('vword').textContent, 'Hearing you');
  frame(t, 'voice', { type: 'level', value: 0.8 });
  assert.ok(Number(t.$('meter').children[0].style.props['--h']) > 0.1, 'meter follows the level');
  frame(t, 'voice', { type: 'level', value: 5 });
  assert.ok(t.$('meter').children.every(b => Number(b.style.props['--h']) <= 1), 'level is clamped to 1');
  voice(t, snap({ state: 'heard', id: 2, text: 'what is blocked', kind: 'ask', countdown: { deadline: 0, totalMs: 1500, remainingMs: 1500 } }));
  assert.equal(t.$('hactions').hidden, false); assert.equal(t.$('needsok').hidden, true);
  assert.equal(t.$('cd-text').textContent, 'Sends in 2 s');
  t.advance(1100); assert.equal(t.$('cd-text').textContent, 'Sends in 1 s');
  assert.equal(t.$('understood').textContent, 'Ask, Spaces Orchestrator decides');
  await t.$('b-cancel').fire('click'); await t.settle(); await t.$('b-edit').fire('click'); await t.settle(); await t.$('b-now').fire('click'); await t.settle();
  assert.deepEqual(posts(t).map(c => c.body), [{ act: 'cancel' }, { act: 'edit' }, { act: 'send' }]);
  assert.equal(t.$('hactions').hidden, true, 'the cancelled snapshot from the answer is applied');
});

test('Needs your OK: no countdown, flagged words marked, Approve and Cancel post their acts, spoken text is never markup', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'sent', id: 4 }) } } : undefined));
  const text = 'Email the client the quote <img src=x onerror=alert(1)> and mark it paid';
  voice(t, snap({ state: 'needs_click', id: 4, text, kind: 'do', safety: { categories: ['mail', 'pay'], explain: 'Sends a message; Pays', words: ['email', 'paid', 'x'.repeat(41)] } }));
  assert.equal(t.$('needsok').hidden, false); assert.equal(t.$('hactions').hidden, true, 'no countdown chip');
  const marks = t.$('needsok-list').all(n => n.tagName === 'MARK').map(n => n.textContent);
  assert.deepEqual(marks, ['Email', 'paid']);
  assert.ok(t.$('needsok-list').textContent.includes('<img src=x onerror=alert(1)>'), 'shown verbatim as text');
  assert.match(t.$('needsok-list').textContent, /Why it stopped: Sends a message; Pays/);
  assert.ok(!t.created.some(n => ['IMG', 'SCRIPT', 'IFRAME'].includes(n.tagName)));
  assert.equal(t.$('heard').value, text);
  await button(t.$('needsok-list'), 'Approve and send').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { act: 'approve' });
  assert.equal(t.$('needsok').hidden, true, 'sent: the panel closes');
});

test('a logged command held for a click (status needs_ok) appears in the panel once, and approving it uses the command endpoint', async () => {
  const t = await up((m, p) => (p === '/api/command/9/approve' ? { json: { ok: true, command: cmd({ id: 9, status: 'sent' }) } } : undefined));
  voice(t, snap({ state: 'needs_click', id: 9, text: 'delete the logs', safety: { categories: ['delete'], explain: 'Deletes data', words: [] } }));
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 9, status: 'needs_ok', text: 'delete the logs', routedTo: null, steps: [], reason: 'Deletes data' }) });
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 10, status: 'needs_ok', text: 'push the branch', routedTo: null, steps: [], reason: 'Pushes' }) });
  const items = t.$('needsok-list').children;
  assert.equal(items.length, 2, 'the live utterance and the other held command, no duplicate for id 9');
  await button(items[1], 'Approve and send').fire('click');
  assert.equal(posts(t).at(-1).path, '/api/command/10/approve');
  const row = t.$('log').children.find(r => r.textContent.includes('push the branch'));
  assert.ok(button(row, 'Do not send'), 'the log row has its own decision buttons');
});

test('typing over a countdown posts Edit once; typed text goes to /api/command; editing sends Commit; long text is refused before any POST', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'editing', id: 5, text: 'what is blocked' }) } } : p === '/api/command' ? { json: { ok: true, state: snap({ state: 'heard', id: 6, text: 'x', kind: 'do', countdown: { totalMs: 3000, remainingMs: 3000 } }) } } : undefined));
  voice(t, snap({ state: 'heard', id: 5, text: 'what is blocked', kind: 'ask', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  t.$('heard').value = 'what is blocked now'; await t.$('heard').fire('input'); await t.settle();
  assert.deepEqual(posts(t).map(c => c.body), [{ act: 'edit' }]);
  assert.equal(t.$('vword').textContent, 'Editing'); assert.equal(t.$('cd-text').textContent, 'Editing'); assert.equal(t.$('b-submit').textContent, 'Send edited text');
  await t.$('b-submit').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { act: 'commit', text: 'what is blocked now' });
  voice(t, snap({ state: 'idle', id: 7 }));
  t.$('heard').value = '   '; await t.$('b-submit').fire('click'); assert.match(t.$('cmd-msg').textContent, /Type or say something/);
  t.$('heard').value = 'a'.repeat(8001); const before = posts(t).length; await t.$('b-submit').fire('click'); assert.equal(posts(t).length, before); assert.match(t.$('cmd-msg').textContent, /longer than 8000/);
  t.$('heard').value = 'list my blocked agents';
  t.$('cmd-kind').find(n => n.tagName === 'INPUT' && n.value === 'ask').checked = true; t.$('cmd-kind').find(n => n.tagName === 'INPUT' && n.value === 'auto').checked = false;
  await t.$('b-submit').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1), { method: 'POST', path: '/api/command', body: { text: 'list my blocked agents', kind: 'ask' }, headers: { 'content-type': 'application/json' } });
});

test('Details: Auto sends no kind and no target; choosing a target sends it; changing them while pending posts kind/target acts; the target list comes from the board', async () => {
  const t = await up((m, p) => (p === '/api/command' ? { json: { ok: true, state: snap({ state: 'idle' }) } } : p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'heard', id: 3, text: 't', kind: 'ask', kindSource: 'user', countdown: { totalMs: 1500, remainingMs: 1500 } }) } } : undefined));
  const opts = t.$('cmd-target').all(n => n.tagName === 'OPTION').map(n => n.value);
  assert.deepEqual(opts, ['any', 'ws:w1', 'tab:w1:t1', 'pane:w1:p1', 'tab:w1:t2', 'pane:w1:p2', 'ws:w2', 'tab:w2:t1', 'pane:w2:p1', 'tab:w2:t2', 'pane:w2:p2']);
  t.$('heard').value = 'hello'; await t.$('b-submit').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { text: 'hello' });
  t.$('cmd-target').value = 'tab:w2:t1'; await t.$('cmd-target').fire('change'); await t.$('b-submit').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { text: 'hello', target: { scope: 'tab', tab_id: 'w2:t1' } });
  assert.equal(t.$('changed').hidden, false, '"Changed by you" shows once a target is picked');
  voice(t, snap({ state: 'heard', id: 3, text: 't', kind: 'ask', countdown: { totalMs: 1500, remainingMs: 1500 } }));
  await t.$('cmd-kind').fire('change', { target: { value: 'do' } });
  t.$('cmd-target').value = 'tab:w2:t2'; await t.$('cmd-target').fire('change'); await t.settle();
  assert.ok(posts(t).some(c => c.path === '/api/voice/act' && c.body.act === 'kind' && c.body.kind === 'do'));
  assert.ok(posts(t).some(c => c.path === '/api/voice/act' && c.body.act === 'target'));
  t.$('details').open = true; voice(t, snap({ state: 'heard', id: 3, text: 't', kind: 'ask', countdown: { totalMs: 1500, remainingMs: 1500 } })); const n = posts(t).length;
  await t.$('details').fire('toggle'); await t.settle();
  assert.deepEqual(posts(t).slice(n).map(c => c.body), [{ act: 'edit' }], 'opening Details pauses the countdown');
});

test('mic blocked and recogniser errors show the fix in words; Open System Settings posts the settings act', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'blocked', id: 8, blocked: { reason: 'not_authorized', hint: 'Turn on Speech Recognition.' } }) } } : undefined));
  voice(t, snap({ state: 'blocked', id: 8, blocked: { reason: 'not_authorized', hint: 'Turn on Speech Recognition for herdr Command Center.' } }));
  assert.equal(t.$('blocked-help').hidden, false); assert.match(t.$('blocked-body').textContent, /Turn on Speech Recognition/); assert.equal(t.$('mic').dataset.state, 'blocked');
  await t.$('b-settings').fire('click'); assert.deepEqual(posts(t).at(-1).body, { act: 'settings' });
  voice(t, snap({ state: 'error', id: 9, text: 'half a sentence', error: { code: 'no_final', message: 'no final transcript arrived' } }));
  assert.equal(t.$('blocked-help').hidden, false); assert.equal(t.$('b-settings').hidden, true); assert.equal(t.$('heard').value, 'half a sentence', 'text heard so far is kept for editing');
  assert.match(t.$('vtext').textContent, /no final transcript/);
});

test('the log: newest first, five-step chain with the right shapes, status words, voice chip, heard line, reply as text', async () => {
  const hostile = '<script>alert(1)</script>';
  const t = await up((m, p) => (p.startsWith('/api/commands') ? { json: { ok: true, commands: [
    cmd({ id: 1, createdAt: 1_700_000_000_000, status: 'done', steps: steps(['done', 'done', 'done', 'done', 'done']), reply: 'Tests: 41 pass.\n' + hostile }),
    cmd({ id: 2, createdAt: 1_700_000_100_000, status: 'sent', heard: 'tell the growth tab to draft the tick tock captions', text: 'Tell the Growth tab to draft the TikTok captions.' }),
    cmd({ id: 3, createdAt: 1_700_000_050_000, status: 'todo', kind: 'remember', routedTo: null, steps: [], text: 'Check the refund on Monday.', via: 'typed' }),
    cmd({ id: 4, createdAt: 1_700_000_040_000, status: 'not_done', reason: 'the agent is blocked', steps: steps(['bypassed', 'bypassed', 'bypassed', 'bypassed', 'stop']) }),
  ] } } : undefined));
  const rows = t.$('log').children;
  assert.deepEqual(rows.map(r => r.find(n => hasClass(n, 'cmdrow-text')).textContent.slice(0, 12)), ['Tell the Gro', 'Check the re', 'Tell the Gro', 'Tell the Gro']);
  assert.equal(t.$('log-empty').hidden, true);
  const first = rows[0];
  assert.equal(byClass(first, 'pill')[0].textContent, 'Sent'); assert.ok(byClass(first, 'vchip').length === 1);
  assert.match(first.textContent, /I heard: "tell the growth tab to draft the tick tock captions"/);
  const chain = byClass(first, 'step'); assert.equal(chain.length, 5);
  assert.deepEqual(chain.map(s => s.className), ['step done', 'step done', 'step done', 'step done', 'step now']);
  assert.deepEqual(chain.map(s => s.children[0].className), ['st done', 'st done', 'st done', 'st done', 'st working']);
  assert.deepEqual(chain.map(s => s.children[1].textContent), ['Spaces Orchestrator', 'Space', 'Tab', 'Orchestrator', 'Agent']);
  const todo = rows[1]; assert.equal(byClass(todo, 'pill')[0].textContent, 'To-do'); assert.equal(byClass(todo, 'chain').length, 0, 'a Remember has no chain'); assert.ok(button(todo, 'Mark done') && button(todo, 'Remove'));
  const notDone = rows[2]; assert.equal(byClass(notDone, 'pill')[0].textContent, 'Not done'); assert.match(notDone.textContent, /Why not done: the agent is blocked/); assert.deepEqual(byClass(notDone, 'step').map(s => s.className), ['step bypassed', 'step bypassed', 'step bypassed', 'step bypassed', 'step stop']);
  const done = rows[3]; assert.ok(done.textContent.includes(hostile), 'reply shown verbatim as text');
  assert.ok(!t.created.some(n => n.tagName === 'SCRIPT'));
});

test('Right agent, Wrong agent and Misheard post one rating each, toggle off with null, and Misheard takes the row out of the route rating', async () => {
  let current = cmd({ id: 12, status: 'done', reply: 'ok' });
  const t = await up((m, p, b) => {
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [current] } };
    if (p === '/api/command/12/rate') { current = { ...current, rating: b.rating }; return { json: { ok: true, command: current } }; }
  });
  const row = () => t.$('log').children[0];
  await button(row(), 'Right agent').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1), { method: 'POST', path: '/api/command/12/rate', body: { rating: 'right' }, headers: { 'content-type': 'application/json' } });
  assert.equal(button(row(), 'Right agent').attrs['aria-pressed'], 'true');
  await button(row(), 'Right agent').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { rating: null }); assert.equal(button(row(), 'Right agent').attrs['aria-pressed'], 'false');
  await button(row(), 'Misheard').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { rating: 'misheard' });
  assert.equal(button(row(), 'Right agent').attrs['aria-disabled'], 'true'); assert.equal(button(row(), 'Wrong agent').attrs['aria-disabled'], 'true');
  assert.match(row().textContent, /Not counted in routing accuracy/);
  await button(row(), 'Edit and send again').fire('click');
  assert.equal(t.$('heard').value, current.text, 'the text goes back in the box to fix');
  await button(row(), 'Right agent').fire('click'); assert.equal(posts(t).filter(c => c.path === '/api/command/12/rate').length, 3, 'the disabled button posted nothing more');
});

test('the To-do pill: Mark done and Remove show only when the app says todoActions', async () => {
  const feat = { ...FEATURES, features: { ...FEATURES.features, todoActions: false } };
  const t = await up((m, p) => (p === '/api/features' ? { json: feat } : p.startsWith('/api/commands') ? { json: { ok: true, commands: [cmd({ id: 3, status: 'todo', kind: 'remember', routedTo: null, steps: [] })] } } : undefined));
  assert.equal(button(t.$('log').children[0], 'Mark done'), undefined);
});

test('bad frames and bad rows are ignored: unknown status, wrong step count, bad voice state, junk JSON', async () => {
  const t = await up();
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 20, status: 'exploded' }) });
  frame(t, 'command', { type: 'upsert', command: cmd({ id: -1 }) });
  frame(t, 'command', { type: 'upsert', command: 'nope' });
  frame(t, 'command', '{not json'); frame(t, 'voice', '{not json'); frame(t, 'armed', 'null');
  voice(t, snap({ state: 'bogus' })); voice(t, null);
  frame(t, 'voice', { type: 'state' }); frame(t, 'voice', { type: 'level', value: 'loud' });
  assert.equal(t.$('log').children.length, 0);
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 21, steps: steps(['done', 'done', 'done', 'done', 'now']).slice(0, 4) }) });
  assert.equal(byClass(t.$('log'), 'chain').length, 0, 'four steps is not a chain');
  assert.equal(t.$('log').children.length, 1);
  assert.equal(t.$('mic').dataset.state, 'idle');
  assert.deepEqual(t.consoleErrors, []);
});

test('armed switch: arms through POST /api/armed, counts down 5:00 to 4:59, a frame can switch it off, a stale local clock never outlasts the frame', async () => {
  const t = await up((m, p, b) => (p === '/api/armed' && m === 'POST' ? { json: { ok: true, armed: b.armed ? ARMED_ON : ARMED_OFF } } : undefined));
  assert.equal(t.$('armed').attrs['aria-checked'], 'false'); assert.equal(t.$('armed-text').textContent, 'Armed: off');
  await t.$('armed').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { armed: true });
  assert.equal(t.$('armed').attrs['aria-checked'], 'true'); assert.equal(t.$('armed-text').textContent, 'Armed: 5:00 left');
  t.advance(1000); assert.equal(t.$('armed-text').textContent, 'Armed: 4:59 left');
  t.advance(299000); assert.equal(t.$('armed-text').textContent, 'Armed: off', 'runs out by itself');
  frame(t, 'armed', { armed: true, totalMs: 300000, remainingMs: 61000, reason: null }); assert.equal(t.$('armed-text').textContent, 'Armed: 1:01 left');
  frame(t, 'armed', { armed: false, totalMs: 300000, remainingMs: 0, reason: 'user' }); assert.equal(t.$('armed-text').textContent, 'Armed: off'); assert.equal(t.$('armed').attrs['aria-checked'], 'false');
  frame(t, 'armed', { armed: 'yes' }); assert.equal(t.$('armed-text').textContent, 'Armed: off');
});

function openDrawer(t, ws = 0, tab = 0) {
  const tile = t.$('spaces').children[ws].find(n => n.tagName === 'LI' && n.dataset.tab === `w${ws + 1}:t${tab + 1}`);
  return tile.fire('click').then(() => tile);
}

test('drawer: a tile click opens it with the pane list and facts; every write is locked until armed; the locked click moves focus to the switch', async () => {
  const t = await up();
  const tile = await openDrawer(t);
  assert.equal(t.$('drawer').hidden, false); assert.ok(t.doc.body.classList.contains('drawer-open'));
  assert.equal(t.$('dr-title').textContent, 'Alpha tab 1'); assert.match(t.$('dr-eyebrow').textContent, /Alpha \(w1\)/);
  assert.equal(t.doc.activeElement, t.$('dr-title')); assert.equal(tile.attrs['aria-current'], 'true');
  assert.equal(t.$('panepick').children.length, 1); assert.match(t.$('pane-facts').textContent, /w1:p1/); assert.match(t.$('pane-facts').textContent, /agent-1/);
  const close = t.$('drawer').find(n => n.dataset.do === 'close-tab');
  assert.equal(close.attrs['aria-disabled'], 'true'); assert.match(close.title, /Locked/);
  await close.fire('click'); assert.match(t.$('dr-msg').textContent, /Locked/); assert.equal(t.doc.activeElement, t.$('armed')); assert.equal(posts(t).length, 0);
  frame(t, 'armed', ARMED_ON);
  assert.equal(close.attrs['aria-disabled'], 'false'); assert.equal(close.title, '');
  await t.doc.fire('keydown', { key: 'Escape' });
  assert.equal(t.$('drawer').hidden, true); assert.equal(t.doc.activeElement, tile); assert.equal(tile.attrs['aria-current'], undefined);
});

test('drawer: an action the app does not list stays locked as "not available yet", even when armed', async () => {
  const t = await up((m, p) => (p === '/api/action/list' ? { json: { ok: true, actions: [{ name: 'tab.rename' }] } } : undefined));
  await openDrawer(t); frame(t, 'armed', ARMED_ON);
  const rename = t.$('drawer').find(n => n.dataset.do === 'rename-tab'), close = t.$('drawer').find(n => n.dataset.do === 'close-tab');
  assert.equal(rename.attrs['aria-disabled'], 'false'); assert.equal(close.attrs['aria-disabled'], 'true'); assert.match(close.title, /Not available yet/);
  await close.fire('click'); assert.match(t.$('dr-msg').textContent, /Not available yet/); assert.equal(posts(t).length, 0);
});

test('drawer layout actions send exactly the documented params', async () => {
  const t = await up((m, p) => (p === '/api/action/run' ? { json: { ok: true, result: {} } } : undefined));
  await openDrawer(t); frame(t, 'armed', ARMED_ON);
  const act = d => t.$('drawer').find(n => n.dataset.do === d);
  t.$('rn-tab').value = 'Renamed'; await act('rename-tab').fire('click');
  await act('focus-tab').fire('click'); await act('tab-later').fire('click'); await t.settle();
  await act('tab-earlier').fire('click'); assert.match(t.$('dr-msg').textContent, /already the first/);
  t.$('nw-tab').value = 'Scratch'; await act('new-tab').fire('click');
  t.$('rn-ws').value = 'Alpha 2'; await act('rename-ws').fire('click'); await act('focus-ws').fire('click');
  await t.settle();
  assert.deepEqual(posts(t).map(c => [c.body.action, c.body.params]), [
    ['tab.rename', { tab_id: 'w1:t1', label: 'Renamed' }], ['tab.focus', { tab_id: 'w1:t1' }], ['tab.move', { tab_id: 'w1:t1', insert_index: 2 }],
    ['tab.create', { workspace_id: 'w1', label: 'Scratch' }], ['workspace.rename', { workspace_id: 'w1', label: 'Alpha 2' }], ['workspace.focus', { workspace_id: 'w1' }],
  ]);
  assert.equal(t.$('nw-tab').value, '', 'the new-tab box clears after it worked');
});

test('closing a tab: describe first, then the typed id is required, then run with confirm; a foreign object needs a second explicit click with confirmForeign', async () => {
  let foreign = true;
  const t = await up((m, p, b) => {
    if (p === '/api/action/describe') return { json: { ok: true, description: { title: 'Close tab: Alpha tab 1', detail: 'Tab "Alpha tab 1" (w1:t1) holds 1 pane and 1 agent: agent-1.', willClose: { panes: 1, agents: ['agent-1'] } } } };
    if (p === '/api/action/run') {
      if (b.confirm !== 'w1:t1') return { status: 409, json: { ok: false, error: { code: 'confirm_required', message: 'type the id' } } };
      if (foreign && b.confirmForeign !== true) return { status: 409, json: { ok: false, error: { code: 'foreign_confirm_required', message: 'not created by this app' } } };
      return { json: { ok: true, result: {} } };
    }
  });
  await openDrawer(t); frame(t, 'armed', ARMED_ON);
  await t.$('drawer').find(n => n.dataset.do === 'close-tab').fire('click'); await t.settle();
  assert.equal(posts(t).at(-1).path, '/api/action/describe'); assert.equal(t.$('confirm').hidden, false);
  assert.match(t.$('confirm-detail').textContent, /holds 1 pane and 1 agent/); assert.match(t.$('typed-label').textContent, /w1:t1/);
  assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'true');
  const before = posts(t).length; await t.$('confirm-yes').fire('click'); assert.equal(posts(t).length, before, 'no run without the typed id');
  t.$('typed').value = 'w1:t'; await t.$('typed').fire('input'); assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'true');
  t.$('typed').value = 'w1:t1'; await t.$('typed').fire('input'); assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'false');
  await t.$('confirm-yes').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'tab.close', params: { tab_id: 'w1:t1' }, confirm: 'w1:t1' }, 'confirmForeign is never sent first');
  assert.equal(t.$('confirm-foreign').hidden, false); assert.equal(t.$('confirm-yes').textContent, 'Close it anyway'); assert.equal(t.$('confirm').hidden, false);
  await t.$('confirm-yes').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'tab.close', params: { tab_id: 'w1:t1' }, confirm: 'w1:t1', confirmForeign: true });
  assert.equal(t.$('confirm').hidden, true);
  await t.$('drawer').find(n => n.dataset.do === 'close-ws').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'workspace.close', params: { workspace_id: 'w1' } }, 'describe for the workspace; close_group is never offered');
  await t.$('confirm-no').fire('click'); assert.equal(t.$('confirm').hidden, true);
});

test('a not_armed answer flips the switch back off and sends focus to it; a closed tab empties the drawer instead of showing stale data', async () => {
  const t = await up((m, p) => (p === '/api/action/run' ? { status: 403, json: { ok: false, error: { code: 'not_armed', message: 'read-only' } } } : undefined));
  await openDrawer(t); frame(t, 'armed', ARMED_ON);
  await t.$('drawer').find(n => n.dataset.do === 'focus-tab').fire('click'); await t.settle();
  assert.equal(t.$('armed').attrs['aria-checked'], 'false'); assert.equal(t.doc.activeElement, t.$('armed')); assert.match(t.$('dr-msg').textContent, /Locked/);
  const m = BOARD(['Alpha', 'Beta']); m.workspaces[0].tabs.shift(); t.push({ model: m, connection: CONN });
  assert.equal(t.$('dr-title').textContent, 'This tab is gone');
});

test('hostile workspace, tab, agent and cwd text in the drawer, target list and log stays text', async () => {
  const evil = '"><img src=x onerror=alert(1)><script>1</script>';
  const t = await up(undefined, null);
  const m = BOARD(['A']); m.workspaces[0].label = evil; m.workspaces[0].tabs[0].label = evil; m.workspaces[0].tabs[0].panes[0].name = evil; m.workspaces[0].tabs[0].panes[0].cwd = evil;
  t.push({ model: m, connection: CONN });
  await openDrawer(t);
  frame(t, 'command', { type: 'snapshot', commands: [cmd({ text: evil, heard: evil, reason: evil, reply: evil, routedTo: { pane_id: 'w1:p1', name: evil }, steps: steps(['done', 'done', 'done', 'done', 'now']).map(s => ({ ...s, note: evil })) })] });
  const all = []; t.doc.body.walk(n => all.push(n.textContent)); assert.ok(all.join('\n').includes(evil));
  for (const bad of ['IMG', 'SCRIPT', 'IFRAME', 'A', 'FORM']) assert.ok(!t.created.some(n => n.tagName === bad), bad);
  assert.ok(t.$('cmd-target').all(n => n.tagName === 'OPTGROUP').some(n => n.label.includes(evil)), 'optgroup label set as a property, not markup');
});

test('voice settings: language and on-device post to /api/voice/settings; a refused change puts the old value back', async () => {
  let ok = true; const cur = { language: 'system', onDevice: true, shortcut: 'Option+Space' };
  const t = await up((m, p, b) => (p === '/api/voice/settings' ? (ok ? { json: { ok: true, voiceSettings: Object.assign(cur, b) } } : { status: 400, json: { ok: false, error: { code: 'bad_params', message: 'locale looks wrong' } } }) : undefined));
  t.$('lang').value = 'es-ES'; await t.$('lang').fire('change'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { language: 'es-ES' }); assert.equal(t.$('lang').value, 'es-ES');
  await t.$('ondevice').fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { onDevice: false }); assert.equal(t.$('ondevice').attrs['aria-checked'], 'false'); assert.equal(t.$('ondevice-text').textContent, 'On this Mac: off');
  ok = false; t.$('lang').value = 'fr-FR'; await t.$('lang').fire('change'); await t.settle();
  assert.equal(t.$('lang').value, 'es-ES'); assert.match(t.$('cmd-msg').textContent, /locale looks wrong/);
});

test('every POST is JSON with a content-type header and carries no token in the URL; the page never sends GET with a body', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap() } } : undefined));
  await t.$('mic').fire('click'); await t.settle();
  for (const c of t.calls) { assert.ok(!/[?&]t=/.test(c.path), 'no token in the URL: ' + c.path); if (c.method === 'POST') assert.equal(c.headers['content-type'], 'application/json'); else assert.equal(c.body, undefined); }
});


// ---- accessibility and polish pass ----
const HEARD = (o = {}) => snap({ state: 'heard', id: 7, text: 'what is the builder doing', countdown: { totalMs: 1500, remainingMs: 1500 }, ...o });
const NEEDS = (o = {}) => snap({ state: 'needs_click', id: 8, text: 'delete the logs and push to main', safety: { categories: ['delete', 'push'], explain: 'Deletes data; Pushes code', words: ['delete', 'push'] }, ...o });
const micPost = t => posts(t).filter(c => c.path === '/api/voice/act' && c.body.act === 'mic').length;

test('a dangerous click is sent once: five fast clicks on Send now and on Approve and send post one act each', async () => {
  const t = await up();
  voice(t, HEARD());
  await Promise.all([1, 2, 3, 4, 5].map(() => t.$('b-now').fire('click')));
  await t.settle();
  assert.equal(posts(t).filter(c => c.body.act === 'send').length, 1);
  voice(t, NEEDS());
  const ok = t.$('needsok-list').find(n => n.tagName === 'BUTTON' && n.textContent === 'Approve and send');
  await Promise.all([1, 2, 3, 4, 5].map(() => ok.fire('click')));
  await t.settle();
  assert.equal(posts(t).filter(c => c.body.act === 'approve').length, 1);
  await ok.fire('click'); await t.settle();
  assert.equal(posts(t).filter(c => c.body.act === 'approve').length, 2, 'after the answer arrived the same act can be sent again');
});

test('Needs your OK: announced at once through an alert, focus goes to its heading (never to Approve) only when it was in the command bar', async () => {
  const t = await up();
  voice(t, NEEDS());
  t.advance(100);
  assert.match(t.$('alert').textContent, /^Needs your OK: delete the logs and push to main\. Nothing is sent until you press Approve and send\.$/);
  assert.equal(t.doc.activeElement, null, 'focus was not in the command bar, so it is not moved');
  voice(t, snap({ state: 'idle' })); assert.equal(t.$('alert').textContent, '');
  t.$('heard').focus(); voice(t, NEEDS({ id: 9 })); t.advance(100);
  assert.equal(t.doc.activeElement, t.$('h-needsok'));
  const ok = t.$('needsok-list').find(n => n.tagName === 'BUTTON' && /^Approve/.test(n.textContent));
  assert.notEqual(t.doc.activeElement, ok);
  assert.match(ok.attrs['aria-label'], /^Approve and send: delete the logs/);
  voice(t, NEEDS({ id: 9, safety: { categories: ['delete'], explain: 'Deletes data', words: ['delete'] } })); t.advance(100);
  assert.equal(t.$('alert').textContent.length > 0, true);
});

test('when the button that had focus goes away, focus lands on the mic after Send and on the box after Cancel', async () => {
  const t = await up();
  voice(t, HEARD()); t.$('b-now').focus();
  voice(t, snap({ state: 'sent', id: 7 }));
  assert.equal(t.doc.activeElement, t.$('mic'));
  voice(t, HEARD({ id: 8 })); t.$('b-cancel').focus();
  voice(t, snap({ state: 'cancelled', id: 8 }));
  assert.equal(t.doc.activeElement, t.$('heard'));
  voice(t, snap({ state: 'idle' })); t.$('mic').focus(); voice(t, snap({ state: 'listening' }));
  assert.equal(t.doc.activeElement, t.$('mic'), 'a focused button that stays visible keeps focus');
});

test('hold to talk: press and hold starts, letting go after a real hold stops, a quick or slow click works like a click and is not doubled', async () => {
  const t = await up();
  // quick click: no hold, the click handler alone starts it
  await t.$('mic').fire('pointerdown', { button: 0 }); t.advance(100); await t.$('mic').fire('pointerup'); await t.$('mic').fire('click'); await t.settle();
  assert.equal(micPost(t), 1);
  // a real hold
  voice(t, snap({ state: 'idle', id: 2 }));
  await t.$('mic').fire('pointerdown', { button: 0 }); t.advance(400); await t.settle();
  assert.equal(micPost(t), 2); assert.equal(t.$('mic').dataset.held, 'true');
  voice(t, snap({ state: 'listening', id: 3 })); t.advance(1500);
  await t.$('mic').fire('pointerup'); await t.$('mic').fire('click'); await t.settle();
  assert.equal(micPost(t), 3, 'let go: stop, and the click that follows the release is swallowed');
  assert.equal(t.$('mic').dataset.held, undefined);
  // a slow click: held past the threshold but let go quickly, so it keeps listening
  voice(t, snap({ state: 'idle', id: 4 }));
  await t.$('mic').fire('pointerdown', { button: 0 }); t.advance(400); await t.settle();
  assert.equal(micPost(t), 4);
  voice(t, snap({ state: 'listening', id: 5 })); t.advance(200);
  await t.$('mic').fire('pointerup'); await t.$('mic').fire('click'); await t.settle();
  assert.equal(micPost(t), 4, 'a slow click is a click: it keeps listening');
  // the swallow flag does not outlive the click
  t.advance(200); await t.$('mic').fire('click'); await t.settle();
  assert.equal(micPost(t), 5);
  // right button and a busy mic never start a hold
  voice(t, snap({ state: 'idle', id: 6 }));
  await t.$('mic').fire('pointerdown', { button: 2 }); t.advance(600); await t.settle(); assert.equal(micPost(t), 5);
  voice(t, snap({ state: 'listening', id: 7 }));
  await t.$('mic').fire('pointerdown', { button: 0 }); t.advance(600); await t.settle(); assert.equal(micPost(t), 5, 'while listening a press is only a click');
});

test('hold to talk: leaving the button while held counts as letting go, and a cancelled pointer too', async () => {
  const t = await up();
  await t.$('mic').fire('pointerdown', { button: 0 }); t.advance(400); await t.settle();
  voice(t, snap({ state: 'listening', id: 2 })); t.advance(1500);
  await t.$('mic').fire('pointerleave'); await t.settle();
  assert.equal(micPost(t), 2);
  await t.$('mic').fire('pointerup'); await t.settle();
  assert.equal(micPost(t), 2, 'nothing more after the hold has ended');
});

test('narrow screens: the open drawer dims and blocks the page behind it, a click on the dim part or Escape closes it, wide screens leave the page alone', async () => {
  for (const wide of [false, true]) {
    const mm = { matches: !wide, addEventListener() {} };
    const t = boot({ route: ready(), ctxExtra: { matchMedia: () => mm } });
    t.push({ model: BOARD(['Alpha', 'Beta']), connection: CONN, ...API }); await t.settle();
    const tile = t.$('spaces').find(n => n.tagName === 'LI' && n.dataset.tab);
    await tile.fire('click');
    assert.equal(t.$('scrim').hidden, wide); assert.equal(t.$('page').inert, !wide); assert.equal(t.$('drawer').attrs['aria-modal'], wide ? 'false' : 'true');
    if (!wide) { await t.$('scrim').fire('click'); assert.equal(t.$('drawer').hidden, true); assert.equal(t.$('page').inert, false); assert.equal(t.$('scrim').hidden, true); assert.equal(t.doc.activeElement, tile); }
  }
});

test('drawer tabs: Home and End jump to the first and last tab, arrows wrap, only the selected tab is in the tab order', async () => {
  const t = await up(); await openDrawer(t);
  const tabs = ['t-read', 't-prompt', 't-keys', 't-layout'].map(id => t.$(id));
  await tabs[0].fire('keydown', { key: 'End' }); assert.equal(tabs[3].attrs['aria-selected'], 'true');
  await tabs[3].fire('keydown', { key: 'ArrowRight' }); assert.equal(tabs[0].attrs['aria-selected'], 'true');
  await tabs[0].fire('keydown', { key: 'ArrowLeft' }); assert.equal(tabs[3].attrs['aria-selected'], 'true');
  await tabs[3].fire('keydown', { key: 'Home' }); assert.equal(tabs[0].attrs['aria-selected'], 'true');
  assert.deepEqual(tabs.map(x => x.tabIndex), [0, -1, -1, -1]);
  assert.equal(t.doc.activeElement, tabs[0]);
});

test('log: a command that finishes is said once, politely, and not the first time a finished command is loaded', async () => {
  const t = await up((m, p) => (p.startsWith('/api/commands') ? { json: { ok: true, commands: [cmd({ id: 3, status: 'done' })] } } : undefined));
  assert.equal(t.$('log-live').textContent, '');
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 4, status: 'sent' }) });
  assert.match(t.$('log-live').textContent, /^Command sent: /);
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 4, status: 'done' }) });
  assert.match(t.$('log-live').textContent, /^Command done: /);
  frame(t, 'command', { type: 'upsert', command: cmd({ id: 4, status: 'not_done', reason: 'no' }) });
  assert.match(t.$('log-live').textContent, /^Command not done: /);
});

test('page structure: three skip links that land on real ids, one main landmark holding the command bar, board and log, and a live region for alerts', () => {
  const html = read('index.html');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const skips = [...html.matchAll(/<a class="skip" href="#([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(skips, ['heard', 'spaces', 'h-log']);
  for (const s of skips) assert.ok(ids.has(s), s);
  assert.equal((html.match(/<main[\s>]/g) || []).length, 1);
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  for (const id of ['command', 'spaces', 'log-section']) assert.ok(main.includes('id="' + id + '"'), id + ' is inside main');
  assert.ok(!main.includes('id="drawer"'), 'the drawer is outside main');
  assert.match(html, /<p class="sr" id="alert" role="alert"><\/p>/);
  assert.match(html, /id="h-needsok" tabindex="-1"/);
});

test('while the stream is down the page withdraws Approve, Cancel, Edit and the countdown buttons, says so, and brings them back with the next frame', async () => {
  const t = await up();
  voice(t, NEEDS());
  t.es().readyState = 2; t.es().onerror();
  const ok = t.$('needsok-list').find(n => n.tagName === 'BUTTON' && /^Approve/.test(n.textContent));
  assert.equal(ok.attrs['aria-disabled'], 'true'); assert.match(t.$('vtext').textContent, /^Reconnecting to the app/);
  await ok.fire('click'); await t.settle();
  assert.equal(posts(t).length, 0); assert.match(t.$('cmd-msg').textContent, /Reconnecting/);
  voice(t, HEARD({ id: 9 }));
  for (const id of ['b-cancel', 'b-edit', 'b-now']) assert.equal(t.$(id).attrs['aria-disabled'], 'false', id);
  t.es().onerror(); voice(t, snap({ state: 'idle', id: 9 }));
  voice(t, HEARD({ id: 10 }));
  assert.equal(t.$('b-now').attrs['aria-disabled'], 'false', 'a frame brought the buttons back');
});

test('Ctrl+Enter: sends typed text when nothing is pending, means Send now during the countdown, and never approves a flagged command', async () => {
  const t = await up();
  t.$('heard').value = 'list my blocked agents';
  await t.$('heard').fire('keydown', { key: 'Enter', ctrlKey: true }); await t.settle();
  assert.deepEqual(posts(t).map(c => c.path), ['/api/command']);
  voice(t, HEARD({ id: 11 }));
  await t.$('heard').fire('keydown', { key: 'Enter', ctrlKey: true }); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { act: 'send' });
  voice(t, NEEDS({ id: 12 })); const n = posts(t).length;
  await t.$('heard').fire('keydown', { key: 'Enter', metaKey: true }); await t.settle();
  assert.equal(posts(t).length, n); assert.match(t.$('cmd-msg').textContent, /does not approve/);
});

test('an answer about an older utterance is dropped; the stream itself is always taken as it comes', async () => {
  const t = await up((m, p) => (p === '/api/voice/act' ? { json: { ok: true, state: snap({ state: 'idle', id: 3 }) } } : undefined));
  voice(t, HEARD({ id: 5 }));
  await t.$('b-cancel').fire('click'); await t.settle();
  assert.equal(t.$('vword').textContent, 'Heard', 'the reply was about utterance 3, the screen shows 5');
  voice(t, snap({ state: 'listening', id: 2 }));
  assert.equal(t.$('vword').textContent, 'Listening', 'a frame on the stream is never dropped (the app may have restarted)');
});

test('source: every element id the script asks for exists in index.html; the page loads one script and one stylesheet from its own origin', () => {
  const js = read('app.js'), html = read('index.html');
  const have = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const want = new Set([...js.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map(m => m[1]));
  for (const id of want) assert.ok(have.has(id), `index.html has no id="${id}"`);
  assert.deepEqual([...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]), ['/app.js', '/welcome.js', '/spaces.js', '/notify.js', '/sendto.js', '/phone.js', '/waiting.js', '/selection.js', '/preview.js', '/vtodo.js', '/attach.js', '/audio.js', '/vendor/three.min.js', '/map.js', '/tips.js']);   // the tour and the spaces panel are their own same-origin files
  assert.deepEqual([...html.matchAll(/<link[^>]*href="([^"]+)"/g)].map(m => m[1]), ['/app.css']);
  const dup = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]).filter((x, i, a) => a.indexOf(x) !== i); assert.deepEqual(dup, [], 'duplicate ids');
  const lock = [...html.matchAll(/data-do="([^"]+)"/g)].map(m => m[1]);
  for (const d of lock) assert.ok(js.includes(`'${d}'`), `no handler for data-do="${d}"`);
});
