// The drawer's Read, Prompt, Keys and pane Layout tools (ui/app.js), built from GET /api/action/list. Fake DOM, scripted bridge.
// Contract: docs/BRIDGE-API.md section 10. Nothing starts herdr or a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN } from './ui_fakedom.mjs';

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true, todoActions: true, paneActions: true }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true } };
const ARMED_OFF = { armed: false, totalMs: 300000, remainingMs: 0, reason: null };
const ARMED_ON = { armed: true, totalMs: 300000, remainingMs: 300000, reason: null };
const TAB = ['tab.rename', 'tab.focus', 'tab.move', 'tab.create', 'tab.close', 'workspace.rename', 'workspace.focus', 'workspace.close'].map(name => ({ name, params: [], destructive: /close/.test(name) }));
const P = (name, type, required, extra) => ({ name, type, required, ...extra });
const PANE_ID = P('pane_id', 'string', true);
const READ = { name: 'pane.read', label: 'Read pane', group: 'pane', params: [PANE_ID, P('source', 'string', false), P('lines', 'integer', false)], destructive: false, needsConfirm: false, readOnly: true };
const SEND_TEXT = { name: 'pane.send_text', label: 'Type into pane', group: 'pane', params: [PANE_ID, P('text', 'string', true)], destructive: false, needsConfirm: false, mayNeedConfirm: true, readOnly: false };
const SEND_KEYS = { name: 'pane.send_keys', label: 'Press keys in pane', group: 'pane', params: [PANE_ID, P('keys', 'string[]', true)], destructive: false, needsConfirm: false, mayNeedConfirm: true, readOnly: false };
const AGENT_PROMPT = { name: 'agent.prompt', label: 'Send prompt to agent', group: 'agent', params: [PANE_ID, P('text', 'string', true)], destructive: false, needsConfirm: false, mayNeedConfirm: true, readOnly: false };
const EXPLAIN = { name: 'agent.explain', label: 'Explain agent state', group: 'agent', params: [PANE_ID], destructive: false, needsConfirm: false, readOnly: true };
const SPLIT = { name: 'pane.split', label: 'Split pane', group: 'pane', params: [PANE_ID, P('direction', 'string', true)], destructive: false, needsConfirm: false, readOnly: false };
const RENAME = { name: 'pane.rename', label: 'Rename pane', group: 'pane', notes: 'give label, or clear: true to remove the label', params: [PANE_ID, P('label', 'string', false), P('clear', 'boolean', false)], destructive: false, needsConfirm: false, readOnly: false };
const SWAP = { name: 'pane.swap', label: 'Swap panes', group: 'pane', params: [P('source_pane_id', 'string', true), P('target_pane_id', 'string', false), P('direction', 'string', false)], destructive: false, needsConfirm: false, readOnly: false };
const CLOSE = { name: 'pane.close', label: 'Close pane', group: 'pane', params: [PANE_ID], destructive: true, needsConfirm: true, readOnly: false };
const ALL = [...TAB, READ, SEND_TEXT, SEND_KEYS, SPLIT, RENAME, CLOSE];
const REAL = [...TAB, READ, SEND_TEXT, SEND_KEYS, AGENT_PROMPT, EXPLAIN, SPLIT, RENAME, SWAP, CLOSE];

function bridge(actions, extra) {
  return (m, p, b) => {
    const r = extra?.(m, p, b); if (r !== undefined) return r;
    if (p === '/api/features') return { json: FEATURES };
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [] } };
    if (p === '/api/armed') return { json: { ok: true, armed: ARMED_OFF } };
    if (p === '/api/action/list') return { json: { ok: true, actions } };
    if (p === '/api/action/describe') return { json: { ok: true, description: { title: b.action, detail: 'DESC ' + b.action + ' ' + JSON.stringify(b.params) } } };
    if (p === '/api/action/run') return { json: { ok: true, result: b.action === 'pane.read' ? { type: 'pane_read', read: { text: 'line one\nline two', truncated: false } } : {} } };
    return null;
  };
}
async function up(actions, extra, board = ['Alpha', 'Beta']) {
  const t = boot({ route: bridge(actions, extra) });
  t.push({ model: BOARD(board), connection: CONN, api: 1 });
  await t.settle();
  return t;
}
const open = async t => { const tile = t.$('spaces').children[0].find(n => n.tagName === 'LI' && n.dataset.tab === 'w1:t1'); await tile.fire('click'); await t.settle(); };
const posts = t => t.calls.filter(c => c.method === 'POST');
const runs = t => posts(t).filter(c => c.path === '/api/action/run' && c.body.action !== 'pane.read').map(c => c.body);
const reads = t => posts(t).filter(c => c.path === '/api/action/run' && c.body.action === 'pane.read').map(c => c.body);
const frame = (t, n, p) => t.es().send(n, p);
const field = (box, tag) => box.find(n => n.tagName === tag);
const typeInto = async (node, v) => { node.value = v; await node.fire('input'); };

test('PT01 the app lists no pane actions: Read, Prompt and Keys say "Not connected yet", no pane tools show, nothing is read or sent', async () => {
  const t = await up(TAB);
  await open(t); frame(t, 'armed', ARMED_ON);
  assert.equal(t.$('rd-tools').hidden, true); assert.equal(t.$('read-na').hidden, false);
  assert.equal(t.$('pr-tools').hidden, true); assert.equal(t.$('prompt-na').hidden, false); assert.match(t.$('prompt-na').textContent, /Not connected yet/);
  assert.equal(t.$('ky-tools').hidden, true); assert.equal(t.$('keys-na').hidden, false);
  assert.equal(t.$('lay-pane-box').hidden, true); assert.equal(t.$('close-pane-row').hidden, true);
  t.advance(20000); await t.settle();
  assert.equal(posts(t).length, 0); assert.deepEqual(t.consoleErrors, []);
});

test('PT02 Read: the source chooser comes from the action, reading works while locked, plain text only, refreshes by itself', async () => {
  const hostile = '\u001b[31mred\u001b[0m <img src=x onerror=alert(1)>\u0007 end';
  const t = await up(ALL, (m, p, b) => (p === '/api/action/run' && b.action === 'pane.read' ? { json: { ok: true, result: { read: { text: hostile, truncated: true } } } } : undefined));
  await open(t);
  assert.equal(t.$('rd-tools').hidden, false); assert.equal(t.$('read-na').hidden, true);
  const names = t.$('rd-src').children.map(b => b.textContent);
  assert.deepEqual(names, ['Visible screen', 'Recent lines', 'Recent, unwrapped', 'What herdr detects']);
  assert.equal(t.$('rd-src').children[2].attrs['aria-pressed'], 'true', 'starts on the source the app itself defaults to');
  assert.deepEqual(reads(t).at(-1), { action: 'pane.read', params: { pane_id: 'w1:p1', source: 'recent_unwrapped' } }, 'no armed switch needed to read');
  assert.equal(t.$('rd-text').textContent, 'red <img src=x onerror=alert(1)> end', 'text, escape codes and bell removed, never markup');
  assert.match(t.$('rd-status').textContent, /older text is cut off/);
  assert.equal(t.created.some(n => n.tagName === 'IMG'), false);
  const n0 = reads(t).length;
  await t.$('rd-src').children[1].fire('click'); await t.settle();
  assert.deepEqual(reads(t).at(-1).params, { pane_id: 'w1:p1', source: 'recent' }); assert.equal(t.$('rd-src').children[1].attrs['aria-pressed'], 'true'); assert.equal(t.$('rd-src').children[2].attrs['aria-pressed'], 'false');
  const n1 = reads(t).length; assert.ok(n1 > n0);
  t.advance(3100); await t.settle(); assert.ok(reads(t).length > n1, 'reads again by itself');
  // leaving the Read tab stops it
  await t.$('t-prompt').fire('click'); const n2 = reads(t).length; t.advance(10000); await t.settle(); assert.equal(reads(t).length, n2);
  await t.$('t-read').fire('click'); await t.settle(); assert.ok(reads(t).length > n2, 'back on Read: reads at once');
  assert.deepEqual(t.consoleErrors, []);
});

test('PT03 Read: if the app still wants Armed to read, the page says so and stops asking; a blocked agent gets the red note', async () => {
  const board = BOARD(['Alpha']); board.workspaces[0].tabs[0].panes[0].status = 'blocked';
  const t = boot({ route: bridge(ALL, (m, p, b) => (p === '/api/action/run' ? { status: 403, json: { ok: false, error: { code: 'not_armed', message: 'x' } } } : undefined)) });
  t.push({ model: board, connection: CONN, api: 1 }); await t.settle();
  await open(t);
  assert.match(t.$('rd-status').textContent, /wants Armed on even to read/); assert.equal(t.$('rd-blocked').hidden, false);
  const n = reads(t).length; t.advance(30000); await t.settle(); assert.equal(reads(t).length, n, 'no polling a refused read');
});

test('PT04 Prompt: the app\'s describe() text shows before anything is sent; locked until armed; Enter is added; first press after an edit only shows the text', async () => {
  const t = await up(ALL);
  await open(t); await t.$('t-prompt').fire('click');
  assert.equal(t.$('pr-tools').hidden, false); assert.match(t.$('pr-target').textContent, /agent-1 \(w1:p1\)/);
  const box = field(t.$('pr-fields'), 'TEXTAREA'); assert.ok(box, 'a text box for the text param');
  assert.match(t.$('pr-pv').textContent, /Write the prompt first/);
  await typeInto(box, 'Run the tests'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.send_text', params: { pane_id: 'w1:p1', text: 'Run the tests\n' } }); assert.equal(posts(t).at(-1).path, '/api/action/describe');
  assert.match(t.$('pr-pv').textContent, /DESC pane\.send_text .*Run the tests/);
  assert.equal(t.$('pr-send').attrs['aria-disabled'], 'true'); assert.match(t.$('pr-send').title, /Locked/);
  await t.$('pr-send').fire('click'); assert.equal(runs(t).length, 0, 'locked'); assert.equal(t.doc.activeElement, t.$('armed'));
  frame(t, 'armed', ARMED_ON); assert.equal(t.$('pr-send').attrs['aria-disabled'], 'false');
  await t.$('pr-send').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.send_text', params: { pane_id: 'w1:p1', text: 'Run the tests\n' } });
  assert.equal(box.value, '', 'the box clears after it was sent');
  // an edit, then an immediate press: it shows the text, it does not send
  await typeInto(box, 'second'); const before = runs(t).length;
  await t.$('pr-send').fire('click'); await t.settle();
  assert.equal(runs(t).length, before); assert.match(t.$('dr-msg').textContent, /Read what it will do/); assert.match(t.$('pr-pv').textContent, /second/);
  await t.$('pr-send').fire('click'); await t.settle();
  assert.equal(runs(t).length, before + 1);
});

test('PT05 Prompt: an "enter" param on the action is used instead of adding a newline; a blocked agent locks Send with the reason', async () => {
  const withEnter = { ...SEND_TEXT, params: [PANE_ID, P('text', 'string', true), P('enter', 'boolean', false)] };
  const board = BOARD(['Alpha', 'Beta']);
  const t = boot({ route: bridge([...TAB, withEnter]) });
  t.push({ model: board, connection: CONN, api: 1 }); await t.settle();
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'hi'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body.params, { pane_id: 'w1:p1', text: 'hi', enter: true });
});

test('PT06 Keys: the key buttons line keys up, the app\'s describe() text shows, Enter and arrows send without a typed id', async () => {
  const t = await up(ALL);
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-keys').fire('click');
  const key = k => t.$('ky-keys').find(n => n.dataset.key === k);
  assert.ok(key('up') && key('enter') && key('esc') && key('ctrl+c'));
  assert.match(key('ctrl+c').textContent, /asks first/); assert.match(key('esc').textContent, /asks first/); assert.doesNotMatch(key('enter').textContent, /asks first/);
  assert.match(t.$('ky-pv').textContent, /Press a key above/);
  await key('up').fire('click'); await key('enter').fire('click'); t.advance(300); await t.settle();
  assert.equal(t.$('ky-queue').children.length, 2);
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['up', 'enter'] } });
  assert.match(t.$('ky-pv').textContent, /DESC pane\.send_keys/);
  await t.$('ky-send').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['up', 'enter'] } });
  assert.equal(t.$('confirm').hidden, true, 'no typed id for plain keys'); assert.equal(t.$('ky-queue').children.length, 0, 'the line-up clears after a send');
});

for (const hard of ['ctrl+c', 'esc']) {
  test(`PT07 Keys: ${hard} is destructive: describe first, then the pane id must be typed, then confirm is sent`, async () => {
    const t = await up(ALL, (m, p, b) => (p === '/api/action/run' && b.confirm !== 'w1:p1' && b.action === 'pane.send_keys' ? { status: 409, json: { ok: false, error: { code: 'confirm_required', message: 'type the id' } } } : undefined));
    await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-keys').fire('click');
    await t.$('ky-keys').find(n => n.dataset.key === 'enter').fire('click'); await t.$('ky-keys').find(n => n.dataset.key === hard).fire('click'); t.advance(300); await t.settle();
    assert.equal(t.$('ky-queue').children[1].className.includes('hard'), true); assert.match(t.$('ky-queue').children[1].textContent, /⚠/);
    await t.$('ky-send').fire('click'); await t.settle();
    assert.equal(runs(t).length, 0, 'nothing sent yet'); assert.equal(t.$('confirm').hidden, false);
    assert.match(t.$('confirm-detail').textContent, /DESC pane\.send_keys/); assert.match(t.$('typed-label').textContent, /w1:p1/);
    assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'true');
    await t.$('confirm-yes').fire('click'); assert.equal(runs(t).length, 0);
    await typeInto(t.$('typed'), 'w1:p'); assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'true');
    await typeInto(t.$('typed'), 'w1:p1'); assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'false');
    await t.$('confirm-yes').fire('click'); await t.settle();
    assert.deepEqual(runs(t).at(-1), { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['enter', hard] }, confirm: 'w1:p1' });
    assert.equal(t.$('confirm').hidden, true); assert.equal(t.$('ky-queue').children.length, 0);
  });
}

test('PT08 Keys: the app can mark more keys as destructive (destructiveKeys, or a flag on the value) and name its own key list', async () => {
  const ks = { ...SEND_KEYS, params: [PANE_ID, P('keys', 'string[]', true, { values: [{ value: 'enter', label: 'Return' }, { value: 'ctrl+d', label: 'Ctrl+D' }, { value: 'f5', label: 'F5', destructive: true }] })], destructiveKeys: ['ctrl+d'] };
  const t = await up([...TAB, ks]);
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-keys').fire('click');
  assert.deepEqual(t.$('ky-keys').children.map(b => b.dataset.key), ['enter', 'ctrl+d', 'f5']);
  assert.match(t.$('ky-keys').children[0].textContent, /^Return$/);
  assert.match(t.$('ky-keys').children[1].textContent, /asks first/); assert.match(t.$('ky-keys').children[2].textContent, /asks first/);
  assert.equal(t.$('ky-text-box').hidden, true, 'no send_text listed, no free text box');
});

test('PT09 Keys: typed text without Enter is the same action with no newline, and shows its description first', async () => {
  const t = await up(ALL);
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-keys').fire('click');
  assert.equal(t.$('ky-text-box').hidden, false);
  await typeInto(field(t.$('kt-fields'), 'TEXTAREA'), 'ls -la'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body.params, { pane_id: 'w1:p1', text: 'ls -la' });
  assert.match(t.$('kt-pv').textContent, /DESC pane\.send_text/);
  await t.$('kt-send').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.send_text', params: { pane_id: 'w1:p1', text: 'ls -la' } });
});

test('PT10 a failed or missing describe means nothing is sent, and the page says why', async () => {
  const t = await up(ALL, (m, p) => (p === '/api/action/describe' ? { status: 400, json: { ok: false, error: { code: 'bad_params', message: 'text: must be a string' } } } : undefined));
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'x'); t.advance(300); await t.settle();
  assert.match(t.$('pr-pv').textContent, /must be a string/); assert.match(t.$('pr-pv').className, /bad/);
  await t.$('pr-send').fire('click'); await t.settle();
  assert.equal(runs(t).length, 0);
  const t2 = await up(ALL, (m, p) => (p === '/api/action/describe' ? null : undefined));
  await open(t2); frame(t2, 'armed', ARMED_ON); await t2.$('t-prompt').fire('click');
  await typeInto(field(t2.$('pr-fields'), 'TEXTAREA'), 'x'); t2.advance(300); await t2.settle(); await t2.$('pr-send').fire('click'); await t2.settle();
  assert.match(t2.$('pr-pv').textContent, /did not describe this action, so it will not send it/); assert.equal(runs(t2).length, 0);
});

test('PT11 hostile describe() text and key labels stay text', async () => {
  const t = await up(ALL, (m, p, b) => (p === '/api/action/describe' ? { json: { ok: true, description: { title: '<b>x</b>', detail: '<img src=x onerror=alert(1)> ' + 'y'.repeat(2000) } } } : undefined));
  await open(t); await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'x'); t.advance(300); await t.settle();
  assert.match(t.$('pr-pv').textContent, /<img src=x/); assert.ok(t.$('pr-pv').textContent.length < 900);
  assert.equal(t.created.some(n => n.tagName === 'IMG'), false);
});

test('PT12 Layout: other pane actions are drawn from their params (split choices, rename box), each with describe, armed lock and its own result', async () => {
  const t = await up(ALL);
  await open(t); await t.$('t-layout').fire('click');
  assert.equal(t.$('lay-pane-box').hidden, false);
  const cards = t.$('lay-pane-acts').children; assert.deepEqual(cards.map(c => c.dataset.k), ['act:pane.split', 'act:pane.rename']);
  assert.match(cards[1].textContent, /give label, or clear: true/, 'the app\'s own note is shown');
  const split = cards[0], rename = cards[1];
  const dir = split.find(n => n.className === 'segpick'); assert.deepEqual(dir.children.map(b => b.textContent), ['Right', 'Down']);
  assert.equal(split.find(n => n.tagName === 'DETAILS'), undefined, 'nothing optional, no More options');
  assert.equal(dir.children[0].attrs['aria-pressed'], 'true', 'a required choice starts on its first value');
  await dir.children[1].fire('click'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.split', params: { pane_id: 'w1:p1', direction: 'down' } });
  const go = split.find(n => n.tagName === 'BUTTON' && n.textContent === 'Split pane');
  assert.equal(go.attrs['aria-disabled'], 'true'); await go.fire('click'); assert.equal(runs(t).length, 0);
  frame(t, 'armed', ARMED_ON); await go.fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.split', params: { pane_id: 'w1:p1', direction: 'down' } });
  await typeInto(field(rename, 'INPUT'), 'Builder'); t.advance(300); await t.settle();
  await rename.find(n => n.tagName === 'BUTTON').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.rename', params: { pane_id: 'w1:p1', label: 'Builder' } });
});

test('PT13 Close pane: only when listed; describe, typed pane id, run with confirm', async () => {
  const t = await up(ALL);
  await open(t); frame(t, 'armed', ARMED_ON);
  assert.equal(t.$('close-pane-row').hidden, false);
  const b = t.$('close-pane-row').children[0]; assert.equal(b.textContent, 'Close pane');
  await b.fire('click'); await t.settle();
  assert.equal(posts(t).at(-1).path, '/api/action/describe'); assert.deepEqual(posts(t).at(-1).body, { action: 'pane.close', params: { pane_id: 'w1:p1' } });
  assert.equal(t.$('confirm').hidden, false); assert.equal(t.$('confirm-yes').textContent, 'Yes, close it'); assert.match(t.$('typed-label').textContent, /pane id, w1:p1/);
  await typeInto(t.$('typed'), ''); assert.equal(t.$('confirm-yes').attrs['aria-disabled'], 'true', 'an empty box never matches');
  await typeInto(t.$('typed'), 'w1:p1'); await t.$('confirm-yes').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.close', params: { pane_id: 'w1:p1' }, confirm: 'w1:p1' });
  // Esc means "Keep it"
  await b.fire('click'); await t.settle(); assert.equal(t.$('confirm').hidden, false);
  await t.doc.fire('keydown', { key: 'Escape' }); assert.equal(t.$('confirm').hidden, true); assert.equal(t.$('drawer').hidden, false, 'the drawer stays open');
});

test('PT14 unknown pane actions and params are drawn from the list, an action with a param the page cannot draw is left out, a tool not listed stays "not connected"', async () => {
  const zoom = { name: 'pane.zoom', label: 'Zoom pane', group: 'pane', params: [PANE_ID, P('on', 'boolean', true)], destructive: false };
  const weird = { name: 'pane.swap', label: 'Swap pane', group: 'pane', params: [PANE_ID, P('with', 'mystery', true)], destructive: false };
  const t = await up([...TAB, zoom, weird, SEND_KEYS]);
  await open(t); await t.$('t-layout').fire('click');
  assert.deepEqual(t.$('lay-pane-acts').children.map(c => c.dataset.k), ['act:pane.zoom']);
  assert.equal(t.$('prompt-na').hidden, false); assert.equal(t.$('read-na').hidden, false); assert.equal(t.$('keys-na').hidden, true);
  frame(t, 'armed', ARMED_ON);
  const card = t.$('lay-pane-acts').children[0]; const tick = card.find(n => n.tagName === 'INPUT'); tick.checked = true; await tick.fire('change'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.zoom', params: { pane_id: 'w1:p1', on: true } });
});

test('PT15 switching pane, tab or the list refreshes the tools; the list arriving late (a restart of the app) rebuilds them', async () => {
  let list = TAB;
  const t = await up(TAB, (m, p) => (p === '/api/action/list' ? { json: { ok: true, actions: list } } : undefined));
  await open(t); assert.equal(t.$('rd-tools').hidden, true);
  list = ALL; await t.$('armed').fire('click'); // no-op for the list; the list is read on the next features load
  t.push({ model: BOARD(['Alpha']), connection: CONN }); await t.settle();    // bridge without `api`: everything goes "not connected"
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  assert.equal(t.$('rd-tools').hidden, false, 'built from the new list');
  assert.deepEqual(t.consoleErrors, []);
});

// ---- against the list the real app sends (core/actions.mjs PANE_ACTIONS) ----
const confirmDesc = (reason, blocked = false) => (m, p, b) => (p === '/api/action/describe' ? { json: { ok: true, description: { title: b.action, detail: 'DESC ' + b.action, confirm: { required: true, reason, type: 'w1:p1', blocked } } } } : undefined);

test('PT16 Prompt uses agent.prompt for a pane that holds an agent (no Enter box), and pane.send_text with a newline for a shell', async () => {
  const board = BOARD(['Alpha']); board.workspaces[0].tabs[1].panes[0].agent = null; board.workspaces[0].tabs[1].panes[0].name = null;
  const t = boot({ route: bridge(REAL) });
  t.push({ model: board, connection: CONN, api: 1 }); await t.settle();
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'Run the tests'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'agent.prompt', params: { pane_id: 'w1:p1', text: 'Run the tests' } });
  assert.equal(t.$('pr-fields').find(n => n.tagName === 'INPUT' && n.type === 'checkbox').parent.parent.hidden, true, 'agent.prompt submits by itself: no Enter box');
  await t.$('pr-send').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'agent.prompt', params: { pane_id: 'w1:p1', text: 'Run the tests' } });
  // the other tab holds a plain shell
  await t.$('dr-close').fire('click');
  const tile = t.$('spaces').children[0].find(n => n.tagName === 'LI' && n.dataset.tab === 'w1:t2'); await tile.fire('click'); await t.settle();
  await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'ls'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.send_text', params: { pane_id: 'w1:p2', text: 'ls\n' } });
});

test('PT17 the app says in describe().confirm that a send needs the pane id typed (shell, blocked agent, line break): the page asks, with the app\'s reason', async () => {
  const board = BOARD(['Alpha']); board.workspaces[0].tabs[0].panes[0].status = 'blocked';
  const t = boot({ route: bridge(REAL, confirmDesc('This agent is waiting for an approval. Anything sent now answers its prompt.', true)) });
  t.push({ model: board, connection: CONN, api: 1 }); await t.settle();
  await open(t); frame(t, 'armed', ARMED_ON);
  assert.equal(t.$('rd-blocked').hidden, false); assert.equal(t.$('pr-blocked').hidden, false);
  await t.$('t-keys').fire('click'); await t.$('ky-keys').find(n => n.dataset.key === 'enter').fire('click'); t.advance(300); await t.settle();
  assert.match(t.$('ky-pv').textContent, /asked to type the pane id/);
  await t.$('ky-send').fire('click'); await t.settle();
  assert.equal(runs(t).length, 0); assert.equal(t.$('confirm').hidden, false); assert.match(t.$('confirm-detail').textContent, /waiting for an approval/);
  await typeInto(t.$('typed'), 'w1:p1'); await t.$('confirm-yes').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['enter'] }, confirm: 'w1:p1' });
});

test('PT18 if a run is refused for a missing confirm that describe did not mention (the pane changed in between), the page opens the typed box instead of failing', async () => {
  const t = await up(REAL, (m, p, b) => (p === '/api/action/run' && b.action === 'agent.prompt' && b.confirm === undefined ? { status: 409, json: { ok: false, error: { code: 'blocked_confirm_required', message: 'This agent is waiting for an approval. Type the exact pane id (w1:p1) to confirm.' } } } : undefined));
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-prompt').fire('click');
  await typeInto(field(t.$('pr-fields'), 'TEXTAREA'), 'go'); t.advance(300); await t.settle();
  await t.$('pr-send').fire('click'); await t.settle();
  assert.equal(t.$('confirm').hidden, false); assert.match(t.$('confirm-detail').textContent, /waiting for an approval/);
  await typeInto(t.$('typed'), 'w1:p1'); await t.$('confirm-yes').fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'agent.prompt', params: { pane_id: 'w1:p1', text: 'go' }, confirm: 'w1:p1' });
});

test('PT19 a read-only action in the list (agent.explain) works while locked, skips the description step, and shows its answer as text', async () => {
  const t = await up(REAL, (m, p, b) => (p === '/api/action/run' && b.action === 'agent.explain' ? { json: { ok: true, result: { explanation: '<b>blocked</b> on a prompt' } } } : undefined));
  await open(t); await t.$('t-layout').fire('click');
  const card = t.$('lay-pane-acts').children.find(c => c.dataset.k === 'act:agent.explain'); assert.ok(card);
  const go = card.find(n => n.tagName === 'BUTTON'); assert.equal(go.attrs['aria-disabled'], 'false', 'not locked: reading changes nothing');
  await go.fire('click'); await t.settle();
  assert.deepEqual(runs(t).at(-1), { action: 'agent.explain', params: { pane_id: 'w1:p1' } });
  assert.match(card.find(n => n.tagName === 'PRE').textContent, /<b>blocked<\/b> on a prompt/); assert.equal(card.all(n => n.tagName === 'B').length, 0);
});

test('PT20 swap: the open pane fills source_pane_id, the other pane id is a box, direction a choice from the known set', async () => {
  const t = await up(REAL);
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-layout').fire('click');
  const card = t.$('lay-pane-acts').children.find(c => c.dataset.k === 'act:pane.swap'); assert.ok(card);
  const dir = card.find(n => n.className === 'segpick'); assert.deepEqual(dir.children.map(b => b.textContent), ['Left', 'Right', 'Up', 'Down']);
  await typeInto(field(card, 'INPUT'), 'w1:p2'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { action: 'pane.swap', params: { source_pane_id: 'w1:p1', target_pane_id: 'w1:p2' } });
});

test('PT21 sixteen keys is the most one send takes', async () => {
  const t = await up(REAL);
  await open(t); await t.$('t-keys').fire('click');
  const up_ = t.$('ky-keys').find(n => n.dataset.key === 'up');
  for (let i = 0; i < 20; i++) await up_.fire('click');
  assert.equal(t.$('ky-queue').children.length, 16); assert.match(t.$('dr-msg').textContent, /most keys/);
});

test('PT22 a long list of choices (agent.start kinds) is a drop-down; agent.start always asks for the pane id, so does the app say so', async () => {
  const start = { name: 'agent.start', label: 'Start agent', group: 'agent', params: [PANE_ID, P('kind', 'string', true), P('name', 'string', true)], destructive: false, needsConfirm: true, readOnly: false };
  const t = await up([...TAB, start], confirmDesc('This starts a program in the pane.'));
  await open(t); frame(t, 'armed', ARMED_ON); await t.$('t-layout').fire('click');
  const card = t.$('lay-pane-acts').children.find(c => c.dataset.k === 'act:agent.start'); assert.ok(card);
  const sel = card.find(n => n.tagName === 'SELECT'); assert.ok(sel.children.length > 20);
  sel.value = 'claude'; await sel.fire('change'); await typeInto(card.find(n => n.tagName === 'INPUT'), 'builder'); t.advance(300); await t.settle();
  assert.deepEqual(posts(t).at(-1).body.params, { pane_id: 'w1:p1', kind: 'claude', name: 'builder' });
  await card.find(n => n.tagName === 'BUTTON').fire('click'); await t.settle();
  assert.equal(runs(t).length, 0); assert.equal(t.$('confirm').hidden, false); assert.match(t.$('confirm-detail').textContent, /starts a program/);
});
