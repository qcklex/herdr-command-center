// N12 unit tests: server, layout, worktree, machine, integration and notification actions (core/actions.mjs, core/herdr_cli.mjs). Fake client and fake cli.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, ActionError } from '../../core/actions.mjs';
import { createCli } from '../../core/herdr_cli.mjs';

const pane = (id, agent = null, name = null) => ({ id, agent, name, status: agent ? 'idle' : 'unknown', title: null, cwd: null, focused: false });
const MODEL = () => ({ workspaces: [
  { id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob'), pane('w1:p2')] }, { id: 'w1:t2', label: 'two', panes: [pane('w1:p3')] }] },
  { id: 'w2', label: 'Beta', tabs: [{ id: 'w2:t1', label: 'solo', panes: [pane('w2:p1')] }] },
] });
function setup({ armed = true, model = MODEL(), reply, cli, systemActions = true } = {}) {
  const calls = [], cliCalls = [], state = { armed, model };
  const client = { async request(method, params, opts) { calls.push({ method, params, opts }); return reply ? reply(method, params) : { type: 'ok' }; } };
  const runner = cli === undefined ? async args => { cliCalls.push(args); return []; } : cli;
  const actions = createActions({ client, getModel: () => state.model, isArmed: () => state.armed, systemActions, cli: runner });
  return { actions, calls, cliCalls, state };
}
const code = c => e => e instanceof ActionError && e.code === c;
const TREE = { type: 'split', direction: 'down', ratio: 0.5, first: { type: 'pane', label: 'a' }, second: { type: 'pane', label: 'b', cwd: '/tmp' } };

test('SA01 the system group is off unless asked for; with it the list has the 12 actions', () => {
  assert.ok(!setup({ systemActions: false }).actions.list().some(a => a.group === 'server'));
  const on = setup().actions;
  assert.equal(on.systemActions, true);
  assert.deepEqual(on.list().filter(a => a.system !== undefined || ['server', 'integration', 'machine', 'layout', 'worktree', 'notification'].includes(a.group)).map(a => a.name),
    ['server.status', 'server.agent_manifests', 'server.reload_config', 'integration.list', 'machine.list', 'machine.status', 'layout.export', 'layout.apply', 'worktree.list', 'worktree.create', 'worktree.remove', 'notification.show']);
});

test('SA02 the dangerous calls are not in the table whatever the flags: server.stop, update, channel set, reset-keys, machine add/remove', async () => {
  const { actions, calls } = setup();
  for (const n of ['server.stop', 'server.live_handoff', 'update', 'channel.set', 'config.reset_keys', 'machine.add', 'machine.remove', 'machine.enable', 'machine.disable', 'machine.reconnect', 'session.stop', 'session.delete', 'integration.install', 'integration.uninstall', 'plugin.link', 'server.update_agent_manifests', 'command.invoke', 'server.ssh_agent.register']) {
    await assert.rejects(actions.run(n, {}, { confirm: 'x', confirmForeign: true }), code('unknown_action'), n);
  }
  assert.equal(calls.length, 0);
});

test('SA03 reads run disarmed and send the measured call; server.status keeps only version, protocol and capabilities', async () => {
  const { actions, calls, cliCalls } = setup({ armed: false, reply: m => (m === 'ping' ? { type: 'pong', version: '0.9.3', protocol: 22, capabilities: { x: 1 }, secret: 'no' } : { type: 'ok' }) });
  const st = await actions.run('server.status', {}); assert.deepEqual(st.result, { type: 'server_status', version: '0.9.3', protocol: 22, capabilities: { x: 1 } });
  await actions.run('server.agent_manifests', {}); await actions.run('integration.list', {});
  await actions.run('layout.export', {}); await actions.run('layout.export', { tab_id: 'w1:t1' }); await actions.run('layout.export', { pane_id: 'w1:p1' });
  await actions.run('worktree.list', { cwd: '/tmp/repo' });
  assert.deepEqual(calls.map(c => [c.method, c.params]), [['ping', {}], ['server.agent_manifests', {}], ['integration.list', {}], ['layout.export', {}], ['layout.export', { tab_id: 'w1:t1' }], ['layout.export', { pane_id: 'w1:p1' }], ['worktree.list', { cwd: '/tmp/repo' }]]);
  await actions.run('machine.list', {}); await actions.run('machine.status', {});
  assert.deepEqual(cliCalls, [['machine', 'list', '--json'], ['machine', 'status', '--json']]);
});

test('SA04 every write is not_armed while disarmed and sends nothing', async () => {
  const { actions, calls, cliCalls } = setup({ armed: false });
  for (const [n, p] of [['server.reload_config', {}], ['layout.apply', { root: TREE, workspace_id: 'w1' }], ['worktree.create', { cwd: '/tmp/r', branch: 'b' }], ['worktree.remove', { workspace_id: 'w1' }], ['notification.show', { title: 'hi' }]]) {
    await assert.rejects(actions.run(n, p, { confirm: 'reload' }), code('not_armed'), n);
  }
  assert.equal(calls.length + cliCalls.length, 0);
});

test('SA05 server.reload_config needs "reload" typed', async () => {
  const { actions, calls } = setup();
  await assert.rejects(actions.run('server.reload_config', {}), code('confirm_required'));
  await assert.rejects(actions.run('server.reload_config', {}, { confirm: 'yes' }), code('confirm_required'));
  assert.equal(calls.length, 0);
  await actions.run('server.reload_config', {}, { confirm: 'reload' });
  assert.deepEqual(calls.map(c => c.method), ['server.reload_config']);
  assert.equal(actions.describe('server.reload_config', {}).confirm.type, 'reload');
});

test('SA06 layout.apply: a new tab in a workspace needs no confirm; the body is the measured shape', async () => {
  const { actions, calls } = setup();
  await actions.run('layout.apply', { root: TREE, workspace_id: 'w2', tab_label: 'grid', focus: true });
  assert.deepEqual(calls[0].params, { root: TREE, workspace_id: 'w2', tab_label: 'grid', focus: true });
  const d = actions.describe('layout.apply', { root: TREE, workspace_id: 'w2' });
  assert.equal(d.confirm.required, false); assert.equal(d.willCreate.panes, 2); assert.match(d.detail, /Opens a new tab in workspace "Beta" with 2 panes/);
});

test('SA07 layout.apply with tab_id REPLACES the tab: describe says what closes, typed id and the second yes are needed for a tab the app did not make', async () => {
  const { actions, calls } = setup();
  const d = actions.describe('layout.apply', { root: TREE, tab_id: 'w1:t1' });
  assert.equal(d.replacesTab, true); assert.deepEqual(d.willClose, { panes: 2, agents: ['bob'] }); assert.equal(d.confirm.required, true); assert.match(d.detail, /Replaces tab "one": its 2 panes close \(running agents: bob\)/);
  await assert.rejects(actions.run('layout.apply', { root: TREE, tab_id: 'w1:t1' }), code('confirm_required'));
  await assert.rejects(actions.run('layout.apply', { root: TREE, tab_id: 'w1:t1' }, { confirm: 'w1:t2' }), code('confirm_required'));
  await assert.rejects(actions.run('layout.apply', { root: TREE, tab_id: 'w1:t1' }, { confirm: 'w1:t1' }), code('foreign_confirm_required'));
  assert.equal(calls.length, 0);
  await actions.run('layout.apply', { root: TREE, tab_id: 'w1:t1' }, { confirm: 'one', confirmForeign: true });
  assert.equal(calls.length, 1);
});

test('SA08 layout.apply refuses commands, env, pane ids, deep or huge trees and bad combinations before any call', async () => {
  const { actions, calls } = setup();
  const pn = extra => ({ type: 'pane', ...extra });
  const sp = (a, b, ratio = 0.5) => ({ type: 'split', direction: 'right', ratio, first: a, second: b });
  let deep = pn(); for (let i = 0; i < 7; i++) deep = sp(deep, pn());
  let wide = pn(); for (let i = 0; i < 16; i++) wide = sp(wide, pn());
  const bads = [
    { root: pn({ command: ['rm', '-rf', '/'] }), workspace_id: 'w1' }, { root: pn({ env: { A: 'b' } }), workspace_id: 'w1' }, { root: pn({ pane_id: 'w1:p1' }), workspace_id: 'w1' },
    { root: sp(pn(), pn(), 0.99), workspace_id: 'w1' }, { root: sp(pn(), pn(), '0.5'), workspace_id: 'w1' }, { root: { type: 'split', direction: 'left', ratio: 0.5, first: pn(), second: pn() }, workspace_id: 'w1' },
    { root: { type: 'split', direction: 'right', ratio: 0.5, first: pn() }, workspace_id: 'w1' }, { root: { type: 'bogus' }, workspace_id: 'w1' }, { root: null, workspace_id: 'w1' }, { root: [pn()], workspace_id: 'w1' },
    { root: deep, workspace_id: 'w1' }, { root: wide, workspace_id: 'w1' }, { root: pn({ cwd: 'relative' }), workspace_id: 'w1' }, { root: pn({ label: 'a‮b' }), workspace_id: 'w1' },
    { root: pn() }, { root: pn(), tab_id: 'w1:t1', workspace_id: 'w1' }, { root: pn(), tab_id: 'w1:t1', tab_label: 'x' }, { root: pn(), workspace_id: 'w1', extra: 1 }, { workspace_id: 'w1' },
  ];
  for (const p of bads) await assert.rejects(actions.run('layout.apply', p, { confirm: 'w1:t1', confirmForeign: true }), code('bad_params'), JSON.stringify(p).slice(0, 90));
  assert.equal(calls.length, 0);
});

test('SA09 layout.apply: the new tab and panes become "ours"; a replaced tab stops being ours', async () => {
  const model = MODEL();
  const { actions, calls, state } = setup({ model, reply: m => (m === 'layout.apply' ? { type: 'layout_apply', layout: { tab_id: 'w2:t9', root: { type: 'split', direction: 'down', ratio: 0.5, first: { type: 'pane', pane_id: 'w2:p8' }, second: { type: 'pane', pane_id: 'w2:p9' } } } } : { type: 'ok' }) });
  await actions.run('layout.apply', { root: TREE, workspace_id: 'w2' });
  state.model.workspaces[1].tabs.push({ id: 'w2:t9', label: 'new', panes: [pane('w2:p8'), pane('w2:p9')] });
  await actions.run('layout.apply', { root: TREE, tab_id: 'w2:t9' }, { confirm: 'w2:t9' });
  assert.equal(calls.length, 2);
  await actions.run('pane.focus', { pane_id: 'w2:p8' }).catch(e => assert.ok(e instanceof ActionError));
});

test('SA10 worktree.create validates its params, needs the branch typed, and sends only the measured names', async () => {
  const { actions, calls } = setup();
  for (const p of [{ cwd: 'rel', branch: 'b' }, { cwd: '/r', branch: '-x' }, { cwd: '/r', branch: 'a..b' }, { cwd: '/r', branch: 'a b' }, { cwd: '/r', branch: 'x;rm' }, { cwd: '/r', branch: 'b.lock' }, { cwd: '/r' }, { branch: 'b' }, { cwd: '/r', branch: 'b', force: true }, { cwd: '/r', branch: 'b', trust_repository: true }, { cwd: '/r', branch: 'b', path: 'rel' }]) {
    await assert.rejects(actions.run('worktree.create', p, { confirm: 'b' }), code('bad_params'), JSON.stringify(p));
  }
  await assert.rejects(actions.run('worktree.create', { cwd: '/r', branch: 'feat/x' }), code('confirm_required'));
  await assert.rejects(actions.run('worktree.create', { cwd: '/r', branch: 'feat/x' }, { confirm: 'feat' }), code('confirm_required'));
  assert.equal(calls.length, 0);
  await actions.run('worktree.create', { cwd: '/r', branch: 'feat/x', base: 'main', path: '/r-wt', label: 'wt', focus: false }, { confirm: 'feat/x' });
  assert.deepEqual(calls[0].params, { cwd: '/r', branch: 'feat/x', base: 'main', path: '/r-wt', label: 'wt', focus: false });
});

test('SA11 worktree.remove only removes a worktree this app created in this run, needs the typed id, and has no force', async () => {
  const model = MODEL();
  const { actions, calls, state } = setup({ model, reply: m => (m === 'worktree.create' ? { type: 'worktree_created', workspace: { workspace_id: 'w5' }, tab: { tab_id: 'w5:t1' }, root_pane: { pane_id: 'w5:p1' } } : { type: 'ok' }) });
  await assert.rejects(actions.run('worktree.remove', { workspace_id: 'w1' }, { confirm: 'w1', confirmForeign: true }), code('not_allowed'));
  await assert.rejects(actions.run('worktree.remove', { workspace_id: 'w1', force: true }, { confirm: 'w1' }), code('bad_params'));
  assert.equal(calls.length, 0);
  await actions.run('worktree.create', { cwd: '/r', branch: 'b1' }, { confirm: 'b1' });
  state.model.workspaces.push({ id: 'w5', label: 'wt', tabs: [{ id: 'w5:t1', label: '1', panes: [pane('w5:p1')] }] });
  assert.equal(actions.describe('worktree.remove', { workspace_id: 'w5' }).ours, true);
  await assert.rejects(actions.run('worktree.remove', { workspace_id: 'w5' }), code('confirm_required'));
  await assert.rejects(actions.run('worktree.remove', { workspace_id: 'w5' }, { confirm: 'w1' }), code('confirm_required'));
  await actions.run('worktree.remove', { workspace_id: 'w5' }, { confirm: 'wt' });
  assert.deepEqual(calls.at(-1), { method: 'worktree.remove', params: { workspace_id: 'w5' }, opts: undefined });
  await assert.rejects(actions.run('worktree.remove', { workspace_id: 'w5' }, { confirm: 'w5' }), e => e instanceof ActionError && ['not_allowed', 'unknown_target'].includes(e.code));
});

test('SA12 notification.show sends one clean line only', async () => {
  const { actions, calls } = setup();
  await actions.run('notification.show', { title: ' Done ', body: 'all good', sound: 'none' });
  assert.deepEqual(calls[0].params, { title: 'Done', body: 'all good', sound: 'none' });
  for (const p of [{ title: '' }, { title: 'a\nb' }, { title: 'a‮b' }, { title: 'x'.repeat(201) }, { title: 'a', sound: 'siren' }, { title: 'a', position: 'top-left' }, {}]) await assert.rejects(actions.run('notification.show', p), code('bad_params'));
});

test('SA13 machine actions need a cli runner; a failing runner is a typed error, not a crash', async () => {
  const none = setup({ cli: null });
  await assert.rejects(none.actions.run('machine.list', {}), code('no_cli'));
  const failing = setup({ cli: async () => { throw Object.assign(new Error('timed out after 20000 ms'), { code: 'cli_failed' }); } });
  await assert.rejects(failing.actions.run('machine.status', {}), e => e.code === 'herdr_error' && e.herdrCode === 'cli_failed');
});

test('SA14 createCli: only the two fixed argument lists run, no shell, JSON out, bounded', async () => {
  const seen = [];
  const run = createCli({ bin: '/bin/herdr', exec: (bin, args, opts, cb) => { seen.push([bin, args, opts]); cb(null, '[{"label":"a"}]'); } });
  assert.deepEqual(await run(['machine', 'list', '--json']), [{ label: 'a' }]);
  assert.equal(seen[0][2].timeout, 10000); assert.equal(seen[0][2].maxBuffer, 1024 * 1024);
  for (const bad of [['machine', 'add', 'x'], ['machine', 'list'], ['machine', 'list', '--json', 'x'], ['server', 'stop'], 'machine list --json', null, [], ['machine', 'remove', 'a', '--json']]) {
    await assert.rejects(run(bad), e => e.code === 'cli_not_allowed', JSON.stringify(bad));
  }
  assert.equal(seen.length, 1);
  await assert.rejects(createCli({ exec: (b, a, o, cb) => cb(null, 'not json') })(['machine', 'status', '--json']), e => e.code === 'cli_failed');
  await assert.rejects(createCli({ exec: (b, a, o, cb) => cb(Object.assign(new Error('x'), { killed: true })) })(['machine', 'status', '--json']), e => /timed out/.test(e.message));
});

test('SA15 describe works disarmed for every system action and never calls herdr', () => {
  const { actions, calls, cliCalls } = setup({ armed: false });
  const samples = { 'server.status': {}, 'server.agent_manifests': {}, 'server.reload_config': {}, 'integration.list': {}, 'machine.list': {}, 'machine.status': {}, 'layout.export': {}, 'layout.apply': { root: TREE, workspace_id: 'w1' }, 'worktree.list': { cwd: '/r' }, 'worktree.create': { cwd: '/r', branch: 'b' }, 'worktree.remove': { workspace_id: 'w1' }, 'notification.show': { title: 'x' } };
  for (const [n, p] of Object.entries(samples)) { const d = actions.describe(n, p); assert.equal(typeof d.title, 'string', n); assert.equal(typeof d.detail, 'string', n); assert.equal(typeof d.confirm.required, 'boolean', n); }
  assert.equal(calls.length + cliCalls.length, 0);
});
