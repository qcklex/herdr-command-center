// Phase 2a: workspace and tab actions against a throwaway herdr. Run via tools/test_workflow.mjs (gates, heavy.lock).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr } from '../harness/isolated_herdr.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { buildModel } from '../../core/model.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);

let h, c, model, armed = true, actions;
// The model is a cache in the real app; here it is refreshed explicitly so a test controls staleness.
const refresh = async () => { model = buildModel(await c.snapshot()); return model; };
// Snapshot order is the real order (tab `number` is a creation number, not a position).
const order = async () => { const s = await c.snapshot(); return { ws: s.workspaces.map(w => w.label), tabs: id => s.tabs.filter(x => x.workspace_id === id).map(x => x.label) }; };
const code = k => e => e instanceof ActionError && e.code === k;

before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start(); c = h.client;
  await refresh();
  actions = createActions({ client: c, getModel: () => model, isArmed: () => armed });
});
after(async () => { if (h) await h.stop(); });

const ids = {};

t('AI01 workspace.create returns herdr ids; the snapshot shows the new workspace', async () => {
  const r = await actions.run('workspace.create', { label: 'alpha' });
  assert.equal(r.ok, true);
  assert.equal(r.result.type, 'workspace_created');
  ids.a = r.result.workspace.workspace_id;
  const r2 = await actions.run('workspace.create', { label: 'beta', cwd: '/private/tmp' });
  ids.b = r2.result.workspace.workspace_id;
  const r3 = await actions.run('workspace.create', { label: 'gamma', focus: true });
  ids.c = r3.result.workspace.workspace_id;
  await refresh();
  assert.deepEqual((await order()).ws, ['alpha', 'beta', 'gamma']);
  assert.equal(model.focused.workspace, ids.c);
  const beta = (await c.snapshot()).panes.find(p => p.workspace_id === ids.b);
  assert.equal(beta.cwd, '/private/tmp');
});

t('AI02 workspace.rename and workspace.focus', async () => {
  await actions.run('workspace.rename', { workspace_id: ids.a, label: 'Alpha 2' });
  await actions.run('workspace.focus', { workspace_id: ids.a });
  await refresh();
  assert.equal(model.workspaces.find(w => w.id === ids.a).label, 'Alpha 2');
  assert.equal(model.focused.workspace, ids.a);
});

t('AI03 workspace.move reorders; workspace.move_block moves a block before a target', async () => {
  await actions.run('workspace.move', { workspace_id: ids.c, insert_index: 0 });
  assert.deepEqual((await order()).ws, ['gamma', 'Alpha 2', 'beta']);
  await refresh();
  await actions.run('workspace.move_block', { workspace_ids: [ids.a, ids.b], before_workspace_id: ids.c });
  assert.deepEqual((await order()).ws, ['Alpha 2', 'beta', 'gamma']);
  await refresh();
  await actions.run('workspace.move_block', { workspace_ids: [ids.a] });
  assert.deepEqual((await order()).ws, ['beta', 'gamma', 'Alpha 2']);
});

t('AI04 tab.create, tab.rename, tab.focus, tab.move', async () => {
  await refresh();
  const a = await actions.run('tab.create', { workspace_id: ids.a, label: 'second' });
  ids.t2 = a.result.tab.tab_id;
  const b = await actions.run('tab.create', { workspace_id: ids.a, label: 'third', cwd: '/private/tmp', focus: true });
  ids.t3 = b.result.tab.tab_id;
  await refresh();
  assert.equal(model.focused.tab, ids.t3);
  assert.deepEqual((await order()).tabs(ids.a), ['1', 'second', 'third']);
  await actions.run('tab.rename', { tab_id: ids.t2, label: 'two' });
  await actions.run('tab.focus', { tab_id: ids.t2 });
  await refresh();
  assert.equal(model.focused.tab, ids.t2);
  await actions.run('tab.move', { tab_id: ids.t3, insert_index: 0 });
  assert.deepEqual((await order()).tabs(ids.a), ['third', '2', 'two']); // unlabelled tabs are numbered by position
});

t('AI05 the app-created tab closes with the typed confirm only; a foreign tab also needs confirmForeign', async () => {
  await refresh();
  await assert.rejects(actions.run('tab.close', { tab_id: ids.t2 }, {}), code('confirm_required'));
  await actions.run('tab.close', { tab_id: ids.t2 }, { confirm: 'two' });
  // a tab made behind the app's back is foreign, even inside a workspace the app created
  const fr = await c.request('tab.create', { workspace_id: ids.a, label: 'user-made' });
  const foreign = fr.tab.tab_id;
  await refresh();
  await assert.rejects(actions.run('tab.close', { tab_id: foreign }, { confirm: foreign }), code('foreign_confirm_required'));
  assert.ok((await order()).tabs(ids.a).includes('user-made'));
  await actions.run('tab.close', { tab_id: foreign }, { confirm: 'user-made', confirmForeign: true });
  assert.ok(!(await order()).tabs(ids.a).includes('user-made'));
});

t('AI06 a tab the app did not create (root tab made by the app inside workspace.create) is tracked as created', async () => {
  // workspace.create also makes the workspace's first tab, so the app owns it
  const r = await actions.run('workspace.create', { label: 'own-root' });
  ids.d = r.result.workspace.workspace_id;
  await refresh();
  const rootTab = model.workspaces.find(w => w.id === ids.d).tabs[0].id;
  await actions.run('tab.create', { workspace_id: ids.d, label: 'extra' });
  await refresh();
  await actions.run('tab.close', { tab_id: rootTab }, { confirm: rootTab });
  assert.equal((await order()).tabs(ids.d).length, 1);
});

t('AI07 closing the last tab closes the workspace; describe() says so beforehand', async () => {
  await refresh();
  const only = model.workspaces.find(w => w.id === ids.d).tabs[0];
  const d = actions.describe('tab.close', { tab_id: only.id });
  assert.equal(d.closesWorkspace, true);
  await actions.run('tab.close', { tab_id: only.id }, { confirm: only.id });
  assert.ok(!(await c.snapshot()).workspaces.some(w => w.workspace_id === ids.d));
});

t('AI08 describe() reports panes and agent names that match what herdr then closes', async () => {
  const r = await actions.run('workspace.create', { label: 'busy' });
  ids.e = r.result.workspace.workspace_id;
  await h.stubAgent(r.result.root_pane.pane_id, 'worker-1');
  await c.request('pane.split', { direction: 'right', target_pane_id: r.result.root_pane.pane_id });
  await refresh();
  const d = actions.describe('workspace.close', { workspace_id: ids.e });
  assert.deepEqual(d.willClose, { panes: 2, agents: ['worker-1'] });
  assert.match(d.detail, /worker-1/);
  const before = (await c.snapshot()).panes.filter(p => p.workspace_id === ids.e).length;
  assert.equal(before, d.willClose.panes);
  await assert.rejects(actions.run('workspace.close', { workspace_id: ids.e }, {}), code('confirm_required'));
  // the agent and the split pane were not made by the app, so the typed confirm alone is not enough
  await assert.rejects(actions.run('workspace.close', { workspace_id: ids.e }, { confirm: 'busy' }), code('foreign_confirm_required'));
  await actions.run('workspace.close', { workspace_id: ids.e }, { confirm: 'busy', confirmForeign: true });
  const s = await c.snapshot();
  assert.ok(!s.workspaces.some(w => w.workspace_id === ids.e));
  assert.ok(!s.agents.some(a => a.name === 'worker-1'));
});

t('AI09 close_group needs "group"; on a plain workspace herdr closes just that workspace', async () => {
  await refresh();
  const p = { workspace_id: ids.b, close_group: true };
  await assert.rejects(actions.run('workspace.close', p, { confirm: ids.b, confirmForeign: true }), code('confirm_group_required'));
  assert.ok((await c.snapshot()).workspaces.some(w => w.workspace_id === ids.b));
  await actions.run('workspace.close', p, { confirm: ids.b, confirmForeign: true, confirmGroup: 'group' });
  const labels = (await order()).ws;
  assert.ok(!labels.includes('beta'));
  assert.equal(labels.length, 2); // the others are untouched
});

t('AI10 disarmed: nothing changes in herdr', async () => {
  await refresh();
  const before = JSON.stringify(await c.snapshot());
  armed = false;
  try {
    for (const [n, p] of [['workspace.create', { label: 'no' }], ['workspace.rename', { workspace_id: ids.a, label: 'no' }], ['workspace.focus', { workspace_id: ids.c }],
      ['workspace.close', { workspace_id: ids.c }], ['tab.create', { workspace_id: ids.a, label: 'no' }], ['tab.close', { tab_id: ids.t3 }]]) {
      await assert.rejects(actions.run(n, p, { confirm: ids.c, confirmForeign: true }), code('not_armed'), n);
    }
  } finally { armed = true; }
  assert.equal(JSON.stringify(await c.snapshot()), before);
});

t('AI11 herdr errors come back typed: a stale model names a workspace that is already gone', async () => {
  const r = await actions.run('workspace.create', { label: 'ghost' });
  const id = r.result.workspace.workspace_id;
  await refresh();
  await c.request('workspace.close', { workspace_id: id }); // closed behind the app's back; model is now stale
  await assert.rejects(actions.run('workspace.rename', { workspace_id: id, label: 'x' }),
    e => e instanceof ActionError && e.code === 'herdr_error' && e.herdrCode === 'workspace_not_found' && /not found/.test(e.message));
  await assert.rejects(actions.run('tab.focus', { tab_id: `${id}:t1` }), e => e.herdrCode === 'tab_not_found');
});

t('AI12 insert_index means "before the item at that index"; the count means the end', async () => {
  await refresh();
  const n = model.workspaces.length;
  assert.ok(n >= 2);
  await assert.rejects(actions.run('workspace.move', { workspace_id: model.workspaces[0].id, insert_index: n + 1 }), e => e.code === 'bad_params');
  const first = model.workspaces[0];
  await actions.run('workspace.move', { workspace_id: first.id, insert_index: n });
  assert.equal((await order()).ws.at(-1), first.label);
  await refresh();
  const last = model.workspaces.at(-1);
  await actions.run('workspace.move', { workspace_id: last.id, insert_index: 0 });
  assert.equal((await order()).ws[0], last.label);
});

t('AI13 a label with newlines or 500 characters never reaches herdr (herdr itself accepts both)', async () => {
  await refresh();
  const before = (await c.snapshot()).workspaces.length;
  await assert.rejects(actions.run('workspace.create', { label: 'a\nb' }), code('bad_params'));
  await assert.rejects(actions.run('workspace.create', { label: 'x'.repeat(500) }), code('bad_params'));
  assert.equal((await c.snapshot()).workspaces.length, before);
});
