// Unit tests for core/actions.mjs with a fake client. No herdr, no sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, ActionError } from '../../core/actions.mjs';

const pane = (id, agent = null, name = null) => ({ id, agent, name, status: agent ? 'idle' : 'unknown', title: null, cwd: null, focused: false });
const MODEL = () => ({
  workspaces: [
    { id: 'w1', label: 'Alpha', tabs: [
      { id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob'), pane('w1:p2')] },
      { id: 'w1:t2', label: 'two', panes: [pane('w1:p3')] },
    ] },
    { id: 'w2', label: 'Beta', tabs: [
      { id: 'w2:t1', label: 'solo', panes: [pane('w2:p1', 'codex')] },
    ] },
    { id: 'wN', label: 'Letters', tabs: [{ id: 'wN:t1', label: '1', panes: [pane('wN:p1')] }] },
  ],
});

function setup({ armed = true, model = MODEL(), reply } = {}) {
  const calls = [];
  const state = { armed, model };
  const client = {
    async request(method, params) {
      calls.push({ method, params });
      if (reply) return reply(method, params);
      return { type: 'ok' };
    },
  };
  const actions = createActions({ client, getModel: () => state.model, isArmed: () => state.armed });
  return { actions, calls, state };
}
const code = c => e => e instanceof ActionError && e.code === c;

test('A01 list() describes all actions with schema, destructive and group', () => {
  const { actions } = setup();
  const list = actions.list();
  assert.deepEqual(list.map(a => a.name), ['workspace.create', 'workspace.rename', 'workspace.focus', 'workspace.move', 'workspace.move_block', 'workspace.close',
    'tab.create', 'tab.rename', 'tab.focus', 'tab.move', 'tab.close']);
  for (const a of list) {
    assert.equal(typeof a.label, 'string');
    assert.ok(['workspace', 'tab'].includes(a.group));
    assert.equal(typeof a.destructive, 'boolean');
    assert.equal(a.needsConfirm, a.destructive);
    for (const p of a.params) assert.ok(p.name && p.type && typeof p.required === 'boolean');
  }
  assert.deepEqual(list.filter(a => a.destructive).map(a => a.name), ['workspace.close', 'tab.close']);
  const create = list.find(a => a.name === 'workspace.create');
  assert.deepEqual(create.params, [{ name: 'label', type: 'string', required: true }, { name: 'cwd', type: 'string', required: false }, { name: 'focus', type: 'boolean', required: false }]);
});

test('A02 happy path: each non-destructive action sends exactly the measured herdr method and params', async () => {
  const { actions, calls } = setup();
  const cases = [
    ['workspace.create', { label: ' New ' }, 'workspace.create', { label: 'New' }],
    ['workspace.create', { label: 'N', cwd: '/tmp', focus: true }, 'workspace.create', { label: 'N', cwd: '/tmp', focus: true }],
    ['workspace.rename', { workspace_id: 'w1', label: 'Z' }, 'workspace.rename', { workspace_id: 'w1', label: 'Z' }],
    ['workspace.focus', { workspace_id: 'w2' }, 'workspace.focus', { workspace_id: 'w2' }],
    ['workspace.move', { workspace_id: 'w2', insert_index: 0 }, 'workspace.move', { workspace_id: 'w2', insert_index: 0 }],
    ['workspace.move_block', { workspace_ids: ['w1', 'w2'], before_workspace_id: 'wN' }, 'workspace.move_block', { workspace_ids: ['w1', 'w2'], before_workspace_id: 'wN' }],
    ['workspace.move_block', { workspace_ids: ['w1'] }, 'workspace.move_block', { workspace_ids: ['w1'] }],
    ['tab.create', { workspace_id: 'w1', label: 'T' }, 'tab.create', { workspace_id: 'w1', label: 'T' }],
    ['tab.create', { workspace_id: 'w1', label: 'T', cwd: '/tmp', focus: false }, 'tab.create', { workspace_id: 'w1', label: 'T', cwd: '/tmp', focus: false }],
    ['tab.rename', { tab_id: 'w1:t1', label: 'R' }, 'tab.rename', { tab_id: 'w1:t1', label: 'R' }],
    ['tab.focus', { tab_id: 'w1:t2' }, 'tab.focus', { tab_id: 'w1:t2' }],
    ['tab.move', { tab_id: 'w1:t1', insert_index: 1 }, 'tab.move', { tab_id: 'w1:t1', insert_index: 1 }],
  ];
  for (const [name, params, method, sent] of cases) {
    calls.length = 0;
    const r = await actions.run(name, params);
    assert.equal(r.ok, true, name);
    assert.deepEqual(calls, [{ method, params: sent }], name);
  }
});

test('A03 unknown action names are rejected, including prototype tricks', async () => {
  const { actions, calls } = setup();
  for (const n of ['pane.close', '', 'workspace.nuke', '__proto__', 'constructor', 'toString', undefined, 7]) {
    await assert.rejects(actions.run(n, {}), code('unknown_action'), String(n));
    assert.throws(() => actions.describe(n, {}), code('unknown_action'));
  }
  assert.equal(calls.length, 0);
});

const BAD = [
  // [action, params, field]
  ['workspace.create', {}, 'label'],
  ['workspace.create', { label: '' }, 'label'],
  ['workspace.create', { label: '   ' }, 'label'],
  ['workspace.create', { label: 'x'.repeat(81) }, 'label'],
  ['workspace.create', { label: 'a\nb' }, 'label'],
  ['workspace.create', { label: 'a\u0000b' }, 'label'],
  ['workspace.create', { label: 5 }, 'label'],
  ['workspace.create', { label: null }, 'label'],
  ['workspace.create', { label: ['a'] }, 'label'],
  ['workspace.create', { label: 'ok', cwd: 'relative/path' }, 'cwd'],
  ['workspace.create', { label: 'ok', cwd: '/a\nb' }, 'cwd'],
  ['workspace.create', { label: 'ok', cwd: '/' + 'a'.repeat(1100) }, 'cwd'],
  ['workspace.create', { label: 'ok', cwd: 5 }, 'cwd'],
  ['workspace.create', { label: 'ok', focus: 'yes' }, 'focus'],
  ['workspace.create', { label: 'ok', bogus: 1 }, 'bogus'],
  ['workspace.create', { label: 'ok', __proto__x: 1 }, '__proto__x'],
  ['workspace.rename', { label: 'x' }, 'workspace_id'],
  ['workspace.rename', { workspace_id: 'w1' }, 'label'],
  ['workspace.rename', { workspace_id: 'w1', label: '' }, 'label'],
  ['workspace.rename', { workspace_id: 'w1:t1', label: 'x' }, 'workspace_id'],
  ['workspace.rename', { workspace_id: 'x1', label: 'x' }, 'workspace_id'],
  ['workspace.rename', { workspace_id: 'w1; rm', label: 'x' }, 'workspace_id'],
  ['workspace.rename', { workspace_id: 1, label: 'x' }, 'workspace_id'],
  ['workspace.rename', { workspace_id: 'w1', label: 'x', target: 'w1' }, 'target'],
  ['workspace.focus', { workspace_id: '' }, 'workspace_id'],
  ['workspace.focus', { workspace_id: 'w' }, 'workspace_id'],
  ['workspace.focus', {}, 'workspace_id'],
  ['workspace.move', { workspace_id: 'w1' }, 'insert_index'],
  ['workspace.move', { workspace_id: 'w1', insert_index: -1 }, 'insert_index'],
  ['workspace.move', { workspace_id: 'w1', insert_index: 1.5 }, 'insert_index'],
  ['workspace.move', { workspace_id: 'w1', insert_index: '1' }, 'insert_index'],
  ['workspace.move', { workspace_id: 'w1', insert_index: 1e9 }, 'insert_index'],
  ['workspace.move', { workspace_id: 'w1', insert_index: NaN }, 'insert_index'],
  ['workspace.move_block', { workspace_ids: [] }, 'workspace_ids'],
  ['workspace.move_block', { workspace_ids: 'w1' }, 'workspace_ids'],
  ['workspace.move_block', { workspace_ids: ['w1', 'w1'] }, 'workspace_ids'],
  ['workspace.move_block', { workspace_ids: ['w1', 'nope'] }, 'workspace_ids'],
  ['workspace.move_block', { workspace_ids: ['w1'], before_workspace_id: 'w1:t1' }, 'before_workspace_id'],
  ['workspace.close', { workspace_id: 'w1', close_group: 'true' }, 'close_group'],
  ['workspace.close', { workspace_id: 'w1', close_group: 1 }, 'close_group'],
  ['tab.create', { label: 'x' }, 'workspace_id'],
  ['tab.create', { workspace_id: 'w1' }, 'label'],
  ['tab.create', { workspace_id: 'w1:t1', label: 'x' }, 'workspace_id'],
  ['tab.create', { workspace_id: 'w1', label: 'x'.repeat(200) }, 'label'],
  ['tab.rename', { tab_id: 'w1', label: 'x' }, 'tab_id'],
  ['tab.rename', { tab_id: 'w1:p1', label: 'x' }, 'tab_id'],
  ['tab.rename', { tab_id: 'w1:t1' }, 'label'],
  ['tab.rename', { tab_id: 'w1:t1', label: '\t' }, 'label'],
  ['tab.focus', { tab_id: 'w1:t' }, 'tab_id'],
  ['tab.focus', { target: 'w1:t1' }, 'target'],
  ['tab.move', { tab_id: 'w1:t1', insert_index: -2 }, 'insert_index'],
  ['tab.move', { tab_id: 'w1:t1', insert_index: 0, workspace_id: 'w2' }, 'workspace_id'],
  ['tab.close', { tab_id: 5 }, 'tab_id'],
  ['tab.close', {}, 'tab_id'],
];
test('A04 validation table: bad params are rejected with bad_params and never reach herdr', async () => {
  const { actions, calls } = setup();
  for (const [name, params, field] of BAD) {
    await assert.rejects(actions.run(name, params, { confirm: 'w1' }), e => e instanceof ActionError && e.code === 'bad_params' && e.field === field, `${name} ${JSON.stringify(params)}`);
  }
  for (const nonObject of ['str', 7, [1]]) await assert.rejects(actions.run('workspace.create', nonObject), code('bad_params'));
  await assert.rejects(actions.run('workspace.create', null), code('bad_params')); // null is treated as {}: label is missing
  assert.equal(calls.length, 0);
});

test('A05 ids must exist in the current model', async () => {
  const { actions, calls } = setup();
  for (const [name, params, field] of [
    ['workspace.rename', { workspace_id: 'w9', label: 'x' }, 'workspace_id'],
    ['workspace.focus', { workspace_id: 'w9' }, 'workspace_id'],
    ['workspace.move', { workspace_id: 'w9', insert_index: 0 }, 'workspace_id'],
    ['workspace.move_block', { workspace_ids: ['w1', 'w9'] }, 'workspace_ids'],
    ['workspace.move_block', { workspace_ids: ['w1'], before_workspace_id: 'w9' }, 'before_workspace_id'],
    ['tab.create', { workspace_id: 'w9', label: 'x' }, 'workspace_id'],
    ['tab.rename', { tab_id: 'w1:t9', label: 'x' }, 'tab_id'],
    ['tab.rename', { tab_id: 'w2:t2', label: 'x' }, 'tab_id'],
    ['tab.focus', { tab_id: 'w9:t1' }, 'tab_id'],
    ['tab.move', { tab_id: 'w1:t9', insert_index: 0 }, 'tab_id'],
    ['workspace.close', { workspace_id: 'w9' }, 'workspace_id'],
    ['tab.close', { tab_id: 'w1:t9' }, 'tab_id'],
  ]) {
    await assert.rejects(actions.run(name, params, { confirm: 'w9', confirmForeign: true }), e => e.code === 'unknown_target' && e.field === field, name);
  }
  assert.equal(calls.length, 0);
});

test('A06 letter ids (wN, wN:t1) are valid', async () => {
  const { actions, calls } = setup();
  await actions.run('workspace.focus', { workspace_id: 'wN' });
  await actions.run('tab.focus', { tab_id: 'wN:t1' });
  assert.equal(calls.length, 2);
});

test('A07 no model yet: id actions fail with no_model, workspace.create still works', async () => {
  const { actions, calls } = setup({ model: null });
  await assert.rejects(actions.run('workspace.focus', { workspace_id: 'w1' }), code('no_model'));
  await actions.run('workspace.create', { label: 'x' });
  assert.equal(calls.length, 1);
});

test('A08 index range: at most the sibling count (count means the end)', async () => {
  const { actions, calls } = setup();
  await assert.rejects(actions.run('workspace.move', { workspace_id: 'w1', insert_index: 4 }), e => e.code === 'bad_params' && e.field === 'insert_index');
  await actions.run('workspace.move', { workspace_id: 'w1', insert_index: 3 });
  await assert.rejects(actions.run('tab.move', { tab_id: 'w1:t1', insert_index: 3 }), e => e.code === 'bad_params');
  await assert.rejects(actions.run('tab.move', { tab_id: 'w2:t1', insert_index: 2 }), e => e.code === 'bad_params');
  await actions.run('tab.move', { tab_id: 'w1:t1', insert_index: 2 });
  await actions.run('tab.move', { tab_id: 'w2:t1', insert_index: 1 });
  assert.equal(calls.length, 3);
});

test('A09 not armed: every action is refused with not_armed before anything is sent', async () => {
  const { actions, calls } = setup({ armed: false });
  const sample = {
    'workspace.create': { label: 'x' }, 'workspace.rename': { workspace_id: 'w1', label: 'x' }, 'workspace.focus': { workspace_id: 'w1' },
    'workspace.move': { workspace_id: 'w1', insert_index: 0 }, 'workspace.move_block': { workspace_ids: ['w1'] }, 'workspace.close': { workspace_id: 'w1' },
    'tab.create': { workspace_id: 'w1', label: 'x' }, 'tab.rename': { tab_id: 'w1:t1', label: 'x' }, 'tab.focus': { tab_id: 'w1:t1' },
    'tab.move': { tab_id: 'w1:t1', insert_index: 0 }, 'tab.close': { tab_id: 'w1:t1' },
  };
  for (const a of actions.list()) {
    await assert.rejects(actions.run(a.name, sample[a.name], { confirm: 'w1', confirmForeign: true, confirmGroup: 'group' }), code('not_armed'), a.name);
  }
  assert.equal(calls.length, 0);
});

test('A10 arming is read live on every call', async () => {
  const { actions, state, calls } = setup({ armed: false });
  await assert.rejects(actions.run('workspace.focus', { workspace_id: 'w1' }), code('not_armed'));
  state.armed = true;
  await actions.run('workspace.focus', { workspace_id: 'w1' });
  state.armed = false;
  await assert.rejects(actions.run('workspace.focus', { workspace_id: 'w1' }), code('not_armed'));
  assert.equal(calls.length, 1);
});

test('A11 describe() is read-only: works while disarmed and sends nothing', () => {
  const { actions, calls } = setup({ armed: false });
  actions.describe('workspace.close', { workspace_id: 'w1' });
  assert.equal(calls.length, 0);
});

test('A12 typed confirm: close needs the exact id or label', async () => {
  const { actions, calls } = setup();
  const p = { workspace_id: 'w1' };
  for (const ctx of [undefined, {}, { confirm: '' }, { confirm: 'W1' }, { confirm: 'w1 ' }, { confirm: 'alpha' }, { confirm: 'w2' }, { confirm: true }, { confirm: 1 }, { confirm: ['w1'] }, { confirm: null }]) {
    await assert.rejects(actions.run('workspace.close', p, ctx), code('confirm_required'), JSON.stringify(ctx));
  }
  assert.equal(calls.length, 0);
  // not created by the app, so it also needs confirmForeign
  await assert.rejects(actions.run('workspace.close', p, { confirm: 'w1' }), code('foreign_confirm_required'));
  await actions.run('workspace.close', p, { confirm: 'w1', confirmForeign: true });
  await actions.run('workspace.close', { workspace_id: 'w2' }, { confirm: 'Beta', confirmForeign: true });
  assert.deepEqual(calls, [{ method: 'workspace.close', params: { workspace_id: 'w1' } }, { method: 'workspace.close', params: { workspace_id: 'w2' } }]);
});

test('A13 confirmForeign must be exactly true', async () => {
  const { actions, calls } = setup();
  for (const f of [false, 'true', 1, 'yes', {}, undefined]) {
    await assert.rejects(actions.run('tab.close', { tab_id: 'w1:t2' }, { confirm: 'w1:t2', confirmForeign: f }), code('foreign_confirm_required'));
  }
  assert.equal(calls.length, 0);
  await actions.run('tab.close', { tab_id: 'w1:t2' }, { confirm: 'two', confirmForeign: true });
  assert.equal(calls.length, 1);
});

test('A14 close_group needs the second typed confirm "group"', async () => {
  const { actions, calls } = setup();
  const p = { workspace_id: 'w1', close_group: true };
  for (const g of [undefined, 'Group', 'yes', true, '']) {
    await assert.rejects(actions.run('workspace.close', p, { confirm: 'w1', confirmForeign: true, confirmGroup: g }), code('confirm_group_required'));
  }
  assert.equal(calls.length, 0);
  await actions.run('workspace.close', p, { confirm: 'w1', confirmForeign: true, confirmGroup: 'group' });
  assert.deepEqual(calls, [{ method: 'workspace.close', params: { workspace_id: 'w1', close_group: true } }]);
  // close_group false needs no second confirm
  await actions.run('workspace.close', { workspace_id: 'w2', close_group: false }, { confirm: 'w2', confirmForeign: true });
  assert.equal(calls.length, 2);
});

test('A15 ids the app created can be closed without confirmForeign, but still need the typed confirm', async () => {
  const created = { type: 'workspace_created', workspace: { workspace_id: 'w3', label: 'mine' }, tab: { tab_id: 'w3:t1' }, root_pane: { pane_id: 'w3:p1' } };
  const { actions: a2, state: st2, calls: c2 } = setup({ reply: m => (m === 'workspace.create' ? created : m === 'tab.create' ? { type: 'tab_created', tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p9' } } : { type: 'ok' }) });
  await a2.run('workspace.create', { label: 'mine' });
  await a2.run('tab.create', { workspace_id: 'w1', label: 'mytab' });
  // the cache catches up
  st2.model.workspaces.push({ id: 'w3', label: 'mine', tabs: [{ id: 'w3:t1', label: '1', panes: [pane('w3:p1')] }] });
  st2.model.workspaces[0].tabs.push({ id: 'w1:t7', label: 'mytab', panes: [pane('w1:p9')] });
  await assert.rejects(a2.run('workspace.close', { workspace_id: 'w3' }, {}), code('confirm_required'));
  c2.length = 0;
  await a2.run('workspace.close', { workspace_id: 'w3' }, { confirm: 'mine' });
  await a2.run('tab.close', { tab_id: 'w1:t7' }, { confirm: 'w1:t7' });
  assert.deepEqual(c2.map(c => c.method), ['workspace.close', 'tab.close']);
  // a foreign tab in the same workspace is still foreign
  await assert.rejects(a2.run('tab.close', { tab_id: 'w1:t2' }, { confirm: 'w1:t2' }), code('foreign_confirm_required'));
  // after closing, it is forgotten: the id is no longer the app's (model no longer has it)
  st2.model.workspaces = st2.model.workspaces.filter(w => w.id !== 'w3');
  await assert.rejects(a2.run('workspace.close', { workspace_id: 'w3' }, { confirm: 'w3' }), code('unknown_target'));
});

test('A16 a just-created id is usable before the cache sees it, but not closable', async () => {
  const created = { type: 'workspace_created', workspace: { workspace_id: 'w8', label: 'fresh' }, tab: { tab_id: 'w8:t1' }, root_pane: { pane_id: 'w8:p1' } };
  const { actions, calls } = setup({ reply: m => (m === 'workspace.create' ? created : { type: 'ok' }) });
  await actions.run('workspace.create', { label: 'fresh' });
  await actions.run('workspace.rename', { workspace_id: 'w8', label: 'fresher' });
  await actions.run('tab.create', { workspace_id: 'w8', label: 't' });
  assert.deepEqual(calls.map(c => c.method), ['workspace.create', 'workspace.rename', 'tab.create']);
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w8' }, { confirm: 'w8', confirmForeign: true }), code('unknown_target'));
  // an id the app never created is not given that grace
  await assert.rejects(actions.run('workspace.rename', { workspace_id: 'w9', label: 'x' }), code('unknown_target'));
});

test('A17 a failed create is not tracked as created', async () => {
  const { actions, state } = setup({ reply: m => { if (m === 'workspace.create') throw Object.assign(new Error('x'), { code: 'invalid_request', detail: 'nope' }); return { type: 'ok' }; } });
  await assert.rejects(actions.run('workspace.create', { label: 'x' }), code('herdr_error'));
  state.model.workspaces.push({ id: 'w5', label: 'other', tabs: [{ id: 'w5:t1', label: '1', panes: [] }] });
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w5' }, { confirm: 'w5' }), code('foreign_confirm_required'));
});

test('A18 herdr errors become typed errors with herdrCode; client errors too', async () => {
  const mk = (code, detail) => Object.assign(new Error(`m: ${code}: ${detail}`), { name: 'HerdrError', code, detail });
  const { actions } = setup({ reply: () => { throw mk('workspace_move_failed', 'insert_index 99 is out of bounds'); } });
  await assert.rejects(actions.run('workspace.focus', { workspace_id: 'w1' }), e => e instanceof ActionError && e.code === 'herdr_error' && e.herdrCode === 'workspace_move_failed' && /out of bounds/.test(e.message));
  const { actions: b } = setup({ reply: () => { throw mk('connect_failed', 'ENOENT'); } });
  await assert.rejects(b.run('workspace.focus', { workspace_id: 'w1' }), e => e.code === 'herdr_error' && e.herdrCode === 'connect_failed');
  const { actions: c } = setup({ reply: () => { throw new TypeError('boom'); } });
  await assert.rejects(c.run('workspace.focus', { workspace_id: 'w1' }), e => e.code === 'internal' && e.herdrCode === undefined);
});

test('A19 describe(workspace.close) lists panes and agent names from the model', () => {
  const { actions } = setup();
  const d = actions.describe('workspace.close', { workspace_id: 'w1' });
  assert.deepEqual(d.willClose, { panes: 3, agents: ['bob'] });
  assert.match(d.title, /Alpha/);
  assert.match(d.detail, /3 panes/);
  assert.match(d.detail, /bob/);
  const d2 = actions.describe('workspace.close', { workspace_id: 'w2' });
  assert.deepEqual(d2.willClose, { panes: 1, agents: ['codex'] }); // unnamed agent falls back to its kind
  const d3 = actions.describe('workspace.close', { workspace_id: 'wN' });
  assert.deepEqual(d3.willClose, { panes: 1, agents: [] });
  assert.match(d3.detail, /no agents/);
  assert.match(d3.detail, /1 pane\b/);
});

test('A20 describe(tab.close) counts the tab and flags a workspace closing with its last tab', () => {
  const { actions } = setup();
  const d = actions.describe('tab.close', { tab_id: 'w1:t1' });
  assert.deepEqual(d.willClose, { panes: 2, agents: ['bob'] });
  assert.equal(d.closesWorkspace, false);
  const last = actions.describe('tab.close', { tab_id: 'w2:t1' });
  assert.equal(last.closesWorkspace, true);
  assert.match(last.detail, /closes the workspace too/);
});

test('A21 describe(close_group) warns about the group and flags it', () => {
  const { actions } = setup();
  const d = actions.describe('workspace.close', { workspace_id: 'w1', close_group: true });
  assert.equal(d.closeGroup, true);
  assert.match(d.detail, /worktree group/);
});

test('A22 describe() of a non-destructive action loses nothing; unknown ids and bad params throw', () => {
  const { actions } = setup();
  assert.deepEqual(actions.describe('tab.focus', { tab_id: 'w1:t1' }).willClose, { panes: 0, agents: [] });
  assert.throws(() => actions.describe('workspace.close', { workspace_id: 'w9' }), code('unknown_target'));
  assert.throws(() => actions.describe('workspace.close', { workspace_id: 'nope' }), code('bad_params'));
});

test('A23 closing the last tab of a workspace the app did not create needs confirmForeign even for an app-created tab', async () => {
  // the app made w2:t1's tab, but the workspace is the user's and this is its only tab
  const replies = { 'tab.create': { type: 'tab_created', tab: { tab_id: 'w2:t1' }, root_pane: { pane_id: 'w2:p1' } } };
  const { actions } = setup({ reply: m => replies[m] ?? { type: 'ok' } });
  await actions.run('tab.create', { workspace_id: 'w2', label: 'x' });
  await assert.rejects(actions.run('tab.close', { tab_id: 'w2:t1' }, { confirm: 'w2:t1' }), code('foreign_confirm_required'));
  await actions.run('tab.close', { tab_id: 'w2:t1' }, { confirm: 'w2:t1', confirmForeign: true });
});

test('A24 params are not mutated and extra ctx keys are ignored', async () => {
  const { actions } = setup();
  const p = Object.freeze({ workspace_id: 'w1', label: ' x ' });
  await actions.run('workspace.rename', p, { confirm: 'ignored', other: 1 });
  assert.equal(p.label, ' x ');
});

test('A25 hostile model labels cannot widen the confirm: label match is exact and empty never matches', async () => {
  const model = MODEL();
  model.workspaces[1].label = '';
  const { actions, calls } = setup({ model });
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w2' }, { confirm: '', confirmForeign: true }), code('confirm_required'));
  await assert.rejects(actions.run('workspace.close', { workspace_id: 'w2' }, { confirm: undefined, confirmForeign: true }), code('confirm_required'));
  assert.equal(calls.length, 0);
});
