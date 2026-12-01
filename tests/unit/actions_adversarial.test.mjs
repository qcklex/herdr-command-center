// Adversarial tests for core/actions.mjs (tester). Fake client, no herdr. Complements the builder's A01 to A25.
// Findings that the builder should fix are `todo` tests: they run and report but do not fail the suite until fixed. Remove `todo` when fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, ActionError } from '../../core/actions.mjs';

const pane = (id, agent = null, name = null) => ({ id, agent, name, status: agent ? 'working' : 'unknown', title: null, cwd: null, focused: false });
const MODEL = () => ({
  workspaces: [
    { id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob'), pane('w1:p2')] }, { id: 'w1:t2', label: 'two', panes: [pane('w1:p3')] }] },
    { id: 'w2', label: 'Beta', tabs: [{ id: 'w2:t1', label: 'solo', panes: [pane('w2:p1', 'codex')] }] },
  ],
});
function setup({ armed = true, model = MODEL(), reply, getModel, isArmed } = {}) {
  const calls = []; const state = { armed, model };
  const client = { async request(method, params) { calls.push({ method, params: structuredClone(params) }); return reply ? reply(method, params, calls.length) : { type: 'ok' }; } };
  const actions = createActions({ client, getModel: getModel ?? (() => state.model), isArmed: isArmed ?? (() => state.armed) });
  return { actions, calls, state };
}
const WHITELIST = {
  'workspace.create': ['label', 'cwd', 'focus'], 'workspace.rename': ['workspace_id', 'label'], 'workspace.focus': ['workspace_id'], 'workspace.move': ['workspace_id', 'insert_index'],
  'workspace.move_block': ['workspace_ids', 'before_workspace_id'], 'workspace.close': ['workspace_id', 'close_group'],
  'tab.create': ['workspace_id', 'label', 'cwd', 'focus'], 'tab.rename': ['tab_id', 'label'], 'tab.focus': ['tab_id'], 'tab.move': ['tab_id', 'insert_index'], 'tab.close': ['tab_id'],
};

// Seeded PRNG so a failure reproduces.
const rng = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test('X01 parameters built from JSON.parse with __proto__, constructor and prototype keys are rejected as unknown parameters, and pollute nothing', async () => {
  const { actions, calls } = setup();
  for (const body of ['{"workspace_id":"w1","label":"x","__proto__":{"admin":true}}', '{"workspace_id":"w1","label":"x","constructor":{"prototype":{"p":1}}}', '{"workspace_id":"w1","label":"x","prototype":1}', '{"workspace_id":"w1","label":"x","toString":"y"}']) {
    await assert.rejects(actions.run('workspace.rename', JSON.parse(body)), e => e instanceof ActionError && e.code === 'bad_params', body);
  }
  assert.equal(calls.length, 0); assert.equal({}.admin, undefined); assert.equal({}.p, undefined);
});

test('X02 id shapes: trailing newline, spaces, case, wrong kind, arrays, objects and numbers never match', async () => {
  const { actions, calls } = setup();
  const badWs = ['w1\n', ' w1', 'w1 ', 'W1', 'w1:t1', 'w1:p1', 'w', '', 'w1;', 'w1/../w2', 'w' + 'x'.repeat(40), ['w1'], { toString: () => 'w1' }, 1, null, true, 'w1\u0000', 'w１'];
  for (const id of badWs) await assert.rejects(actions.run('workspace.focus', { workspace_id: id }), e => e instanceof ActionError && ['bad_params', 'unknown_target'].includes(e.code), JSON.stringify(id));
  const badTab = ['w1:t1\n', 'w1:t1:x', 'w1', 'w1:p1', ':t1', 'w1:t', ['w1:t1']];
  for (const id of badTab) await assert.rejects(actions.run('tab.focus', { tab_id: id }), e => e instanceof ActionError, JSON.stringify(id));
  assert.equal(calls.length, 0);
});

test('X03 index table: only integers 0..count pass; -0 is sent as 0; floats, strings, NaN, Infinity, 2**53 and 1e21 are refused', async () => {
  const { actions, calls } = setup();
  for (const v of [-1, 1.5, '1', NaN, Infinity, -Infinity, 2 ** 53, 1e21, null, [], {}, true, 3]) await assert.rejects(actions.run('workspace.move', { workspace_id: 'w1', insert_index: v }), e => e instanceof ActionError, String(v));
  await actions.run('workspace.move', { workspace_id: 'w1', insert_index: -0 });
  await actions.run('workspace.move', { workspace_id: 'w1', insert_index: 2 });
  assert.deepEqual(calls.map(c => JSON.stringify(c.params.insert_index)), ['0', '2'], 'what goes on the wire as JSON');
});

test('X04 move_block: duplicates, 201 ids, the anchor being inside the block, unknown ids and non-arrays are refused or handled before sending', async () => {
  const { actions, calls } = setup();
  const many = Array.from({ length: 201 }, (_, i) => `w${i}`);
  for (const ids of [['w1', 'w1'], many, [], 'w1', [['w1']], ['w1', 'nope'], null, { 0: 'w1', length: 1 }]) await assert.rejects(actions.run('workspace.move_block', { workspace_ids: ids }), e => e instanceof ActionError, JSON.stringify(ids)?.slice(0, 40));
  assert.equal(calls.length, 0);
});

test('X05 the whitelist: whatever junk is sent, the params that reach herdr contain only the measured names (5000 seeded random calls)', async () => {
  const r = rng(7);
  const pick = a => a[Math.floor(r() * a.length)];
  const junk = () => pick(['w1', 'w2', 'w1:t1', 'w1:t2', 'w2:t1', 'wZ', 'x', '', 0, 1, 2, -1, true, false, null, undefined, [], ['w1'], ['w1', 'w2'], {}, { a: 1 }, 'label', ' ', 'a\nb', '/tmp', '/', 'x'.repeat(90), 1.5, NaN]);
  const names = Object.keys(WHITELIST);
  const GOOD = { workspace_id: ['w1', 'w2'], tab_id: ['w1:t1', 'w1:t2', 'w2:t1'], label: ['ok', 'Two words'], insert_index: [0, 1], workspace_ids: [['w1', 'w2'], ['w2']], before_workspace_id: ['w1', 'w2'], close_group: [true, false], cwd: ['/tmp'], focus: [true, false] };
  let sent = 0, refused = 0;
  for (let i = 0; i < 5000; i++) {
    const { actions, calls } = setup({ armed: r() > 0.1 });
    const name = r() < 0.9 ? pick(names) : pick(['x', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty']);
    const keys = pick([(Object.hasOwn(WHITELIST, name) ? WHITELIST[name] : []), ['workspace_id', 'tab_id', 'label', 'insert_index', 'workspace_ids', 'close_group', 'cwd', 'focus', 'extra', '__proto__']]);
    const params = {}; for (const k of keys) if (r() > 0.3) params[k === '__proto__' ? 'x__proto__' : k] = (GOOD[k] && r() < 0.7) ? pick(GOOD[k]) : junk();
    const ctx = r() < 0.3 ? { confirm: junk(), confirmGroup: junk(), confirmForeign: junk() } : pick([undefined, null, {}]);
    try { await actions.run(name, r() < 0.05 ? junk() : params, ctx); } catch (e) { refused++; assert.ok(e instanceof ActionError, `raw ${e?.name}: ${e?.message} for ${name} ${JSON.stringify(params)}`); }
    for (const c of calls) { sent++; assert.deepEqual(Object.keys(c.params).filter(k => !WHITELIST[name].includes(k)), [], `${name} sent ${JSON.stringify(c.params)}`); assert.equal(c.method, name); }
  }
  assert.ok(sent > 100 && refused > 1000, `a useful mix: sent ${sent}, refused ${refused}`);
});

test('X06 close fuzz: with confirmForeign never true, nothing the app did not create is ever closed (3000 seeded random calls)', async () => {
  const r = rng(99); const pick = a => a[Math.floor(r() * a.length)];
  const ids = ['w1', 'w2', 'w1:t1', 'w1:t2', 'w2:t1', 'w9'];
  for (let i = 0; i < 3000; i++) {
    const { actions, calls } = setup();
    // the app creates one workspace of its own: w9 (not in the model yet, as with a lagging cache)
    await actions.run('workspace.create', { label: 'mine' });
    const target = pick(ids); const isTab = target.includes(':');
    const params = isTab ? { tab_id: target } : { workspace_id: target, ...(r() < 0.5 && { close_group: pick([true, false]) }) };
    const ctx = { confirm: pick([target, 'Alpha', 'Beta', 'one', 'solo', '', 'x']), confirmGroup: pick(['group', undefined, 'GROUP']), confirmForeign: pick([false, undefined, 'true', 1, null, 'yes']) };
    try { await actions.run(isTab ? 'tab.close' : 'workspace.close', params, ctx); } catch (e) { assert.ok(e instanceof ActionError, e.message); }
    const closes = calls.filter(c => /close$/.test(c.method));
    assert.equal(closes.length, 0, `closed foreign ${JSON.stringify(params)} with ${JSON.stringify(ctx)}`);
  }
});

test('X07 ctx getters are read once: a confirm that changes between reads cannot pass one check and fail another', async () => {
  const { actions, calls } = setup({ reply: m => (m === 'workspace.create' ? { workspace: { workspace_id: 'w1' } } : { type: 'ok' }) });
  await actions.run('workspace.create', { label: 'x' });   // w1 now counts as created
  let reads = 0; const ctx = { get confirm() { reads++; return reads === 1 ? 'w1' : 'something else'; }, get confirmForeign() { return true; } };
  await actions.run('workspace.close', { workspace_id: 'w1' }, ctx).catch(() => {});
  assert.ok(reads <= 1, `confirm read ${reads} times`);
  void calls;
});

test('X08 getModel or isArmed throwing, or returning garbage, gives a typed error, not a raw crash', async () => {
  for (const [label, o] of [['getModel throws', { getModel: () => { throw new Error('boom'); } }], ['isArmed throws', { isArmed: () => { throw new Error('boom'); } }], ['model without workspaces', { getModel: () => ({}) }], ['model is a string', { getModel: () => 'x' }]]) {
    const { actions, calls } = setup(o);
    await assert.rejects(actions.run('workspace.rename', { workspace_id: 'w1', label: 'x' }), e => e instanceof ActionError, label);
    assert.equal(calls.length, 0, label);
  }
});

test('X09 a failing isArmed fails closed (never armed by accident)', async () => {
  const { actions, calls } = setup({ isArmed: () => { throw new Error('boom'); } });
  await assert.rejects(actions.run('workspace.create', { label: 'x' }));
  assert.equal(calls.length, 0);
});

test('X10 concurrent closes of the same tab: both are typed outcomes, herdr sees what it sees, nothing is left half-tracked', async () => {
  let n = 0;
  const { actions } = setup({ reply: async m => { await new Promise(r => setTimeout(r, 5)); if (m === 'tab.close' && ++n === 2) { const e = new Error('x'); e.code = 'tab_not_found'; e.detail = 'gone'; throw e; } return { workspace: { workspace_id: 'w9' }, tab: { tab_id: 'w9:t1' }, root_pane: { pane_id: 'w9:p1' }, type: 'ok' }; } });
  const mk = await actions.run('tab.create', { workspace_id: 'w1', label: 'tmp' });   // tab w9:t1 tracked
  void mk;
  const m = MODEL(); m.workspaces[0].tabs.push({ id: 'w9:t1', label: 'tmp', panes: [pane('w9:p1')] });
  const { actions: a2 } = setup({ model: m, reply: async (meth) => { await new Promise(r => setTimeout(r, 5)); return meth === 'tab.create' ? { tab: { tab_id: 'w9:t1' }, root_pane: { pane_id: 'w9:p1' } } : { type: 'ok' }; } });
  await a2.run('tab.create', { workspace_id: 'w1', label: 'tmp' });
  const res = await Promise.allSettled([a2.run('tab.close', { tab_id: 'w9:t1' }, { confirm: 'tmp' }), a2.run('tab.close', { tab_id: 'w9:t1' }, { confirm: 'tmp' })]);
  for (const x of res) if (x.status === 'rejected') assert.ok(x.reason instanceof ActionError);
  assert.ok(res.some(x => x.status === 'fulfilled'));
});

test('X11 a herdr error with a huge or hostile message is typed and bounded', async () => {
  const { actions } = setup({ reply: async () => { const e = new Error('x'); e.code = 'invalid_request'; e.detail = '<img src=x onerror=1>'.repeat(50000); throw e; } });
  const e = await actions.run('workspace.focus', { workspace_id: 'w1' }).catch(x => x);
  assert.ok(e instanceof ActionError); assert.equal(e.code, 'herdr_error');
  assert.ok(e.message.length <= 2000, `message is ${e.message.length} characters: it goes into an HTTP reply and onto the screen`);
});

test('X12 action names must be strings: arrays and objects that stringify to a real name are not accepted', async () => {
  const { actions, calls } = setup();
  for (const n of [['workspace.focus'], { toString: () => 'workspace.focus' }, new String('workspace.focus')]) {
    await assert.rejects(actions.run(n, { workspace_id: 'w1' }), e => e instanceof ActionError && e.code === 'unknown_action', String(n));
  }
  assert.equal(calls.length, 0);
});

test('X13 labels that look empty or spoof other text are refused: zero-width only, bidi overrides, C1 controls, line separators', async () => {
  const { actions, calls } = setup();
  for (const l of ['​', '​​', '⁠', '﻿', 'a‮b', '‮', 'a\u0085b', 'a b', 'a b', ' ', 'ㅤ', 'a‏b']) {
    await assert.rejects(actions.run('workspace.rename', { workspace_id: 'w1', label: l }), e => e instanceof ActionError && e.code === 'bad_params', JSON.stringify(l));
  }
  assert.equal(calls.length, 0);
});

test('X14 a workspace the app created stays "ours" even after the user put their own tabs and agents in it: closing it still needs confirmForeign', async () => {
  const model = MODEL();
  const { actions, calls, state } = setup({ model, reply: m => (m === 'workspace.create' ? { workspace: { workspace_id: 'w5' }, tab: { tab_id: 'w5:t1' }, root_pane: { pane_id: 'w5:p1' } } : { type: 'ok' }) });
  await actions.run('workspace.create', { label: 'mine' });
  state.model = { workspaces: [...model.workspaces, { id: 'w5', label: 'mine', tabs: [{ id: 'w5:t1', label: '1', panes: [pane('w5:p1')] }, { id: 'w5:t7', label: 'users-own-tab', panes: [pane('w5:p9', 'claude', 'users-agent')] }] }] };
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w5' }, { confirm: 'w5' }), e => e instanceof ActionError && e.code === 'foreign_confirm_required');
  assert.equal(calls.filter(c => c.method === 'workspace.close').length, 0);
});

test('X15 describe() cannot be used to learn about or crash on hostile model text: 20 000-char labels, control characters and html stay plain strings', () => {
  const m = MODEL(); m.workspaces[0].label = '<b>' + 'W'.repeat(20000) + '\n\u0000'; m.workspaces[0].tabs[0].panes[0].name = '<script>1</script>';
  const { actions } = setup({ model: m });
  const d = actions.describe('workspace.close', { workspace_id: 'w1' });
  assert.equal(typeof d.detail, 'string'); assert.deepEqual(d.willClose.agents, ['<script>1</script>']);
});

test('X16 a stale describe is not a permission: describe, then the thing gains an agent, then closing needs the foreign confirm too', async () => {
  // Changed 14 Nov by the builder with the X14 fix (was: "still goes through"). An agent that appears after describe() is the user's work, so the
  // typed confirm alone no longer closes it; the describe the UI showed is stale, and the guard does not depend on it.
  const created = { workspace: { workspace_id: 'w5' }, tab: { tab_id: 'w5:t1' }, root_pane: { pane_id: 'w5:p1' } };
  const { actions, calls, state } = setup({ reply: m => (m === 'workspace.create' ? created : { type: 'ok' }) });
  await actions.run('workspace.create', { label: 'mine' });
  state.model = { workspaces: [{ id: 'w5', label: 'mine', tabs: [{ id: 'w5:t1', label: '1', panes: [pane('w5:p1')] }] }] };
  const before = actions.describe('workspace.close', { workspace_id: 'w5' });
  state.model.workspaces[0].tabs[0].panes.push(pane('w5:p2', 'claude', 'late-agent'));
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w5' }, { confirm: 'w5' }), e => e instanceof ActionError && e.code === 'foreign_confirm_required');
  assert.equal(calls.filter(c => c.method === 'workspace.close').length, 0);
  await actions.run('workspace.close', { workspace_id: 'w5' }, { confirm: 'w5', confirmForeign: true });
  assert.equal(before.willClose.agents.length, 0);
  assert.equal(calls.filter(c => c.method === 'workspace.close').length, 1);
});
