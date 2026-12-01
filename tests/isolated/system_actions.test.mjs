// N12: server, layout, worktree, machine, integration and notification actions against a throwaway herdr and a throwaway git repo.
// Every herdr call goes through h.safe. The repo lives under /private/tmp and is removed afterwards.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { IsolatedHerdr } from '../harness/isolated_herdr.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { createCli } from '../../core/herdr_cli.mjs';
import { buildModel } from '../../core/model.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);
const code = k => e => e instanceof ActionError && e.code === k;

let h, c, model, armed = true, actions, tmp, repo;
const refresh = async () => { model = buildModel(await c.snapshot()); return model; };
const git = (...a) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
const ids = {};
const TREE = { type: 'split', direction: 'down', ratio: 0.5, first: { type: 'pane', label: 'top' }, second: { type: 'pane', label: 'bottom' } };

before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start(); c = h.client;
  tmp = fs.mkdtempSync('/private/tmp/cc-sys.'); repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'init');
  await refresh();
  const cliEnv = { ...h.env, HOME: tmp, XDG_CONFIG_HOME: path.join(tmp, 'c') };
  actions = createActions({ client: h.safe, getModel: () => model, isArmed: () => armed, paneActions: true, systemActions: true, cli: createCli({ env: cliEnv }) });
});
after(async () => { if (h) await h.stop(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

t('SY01 reads work disarmed: server.status, agent manifests, integration list, machine list and status (scratch config: no machines)', async () => {
  armed = false;
  const st = (await actions.run('server.status', {})).result; assert.equal(st.type, 'server_status'); assert.equal(typeof st.version, 'string'); assert.equal(typeof st.protocol, 'number');
  assert.equal((await actions.run('server.agent_manifests', {})).result.type, 'agent_manifest_status');
  const il = (await actions.run('integration.list', {})).result; assert.equal(il.type, 'integration_list'); assert.ok(il.integrations.length > 5);
  assert.deepEqual((await actions.run('machine.list', {})).result, { type: 'cli_result', value: [] });
  assert.deepEqual((await actions.run('machine.status', {})).result, { type: 'cli_result', value: [] });
  armed = true;
});

t('SY02 server.reload_config needs "reload" typed and is applied by herdr', async () => {
  await assert.rejects(actions.run('server.reload_config', {}), code('confirm_required'));
  const r = (await actions.run('server.reload_config', {}, { confirm: 'reload' })).result; assert.equal(r.type, 'config_reload'); assert.equal(r.status, 'applied');
});

t('SY03 layout.export, and layout.apply into a new tab keeps everything that was there', async () => {
  const w = (await actions.run('workspace.create', { label: 'lay' })).result; ids.ws = w.workspace.workspace_id; ids.tab = w.tab.tab_id; ids.p = w.root_pane.pane_id;
  await actions.run('pane.split', { pane_id: ids.p, direction: 'right' }); await refresh();
  const ex = (await actions.run('layout.export', { tab_id: ids.tab })).result.layout; assert.equal(ex.root.type, 'split'); assert.equal(ex.tab_id, ids.tab);
  const before = (await c.snapshot()).panes.length;
  const d = actions.describe('layout.apply', { root: TREE, workspace_id: ids.ws }); assert.equal(d.confirm.required, false); assert.equal(d.willCreate.panes, 2);
  const r = (await actions.run('layout.apply', { root: TREE, workspace_id: ids.ws, tab_label: 'grid' })).result;
  assert.equal(r.type, 'layout_apply'); ids.newTab = r.layout.tab_id;
  const s = await c.snapshot(); assert.equal(s.panes.length, before + 2); assert.ok(s.tabs.some(x => x.tab_id === ids.tab)); assert.equal(s.tabs.find(x => x.tab_id === ids.newTab).label, 'grid');
  assert.deepEqual(s.panes.filter(p => p.tab_id === ids.newTab).map(p => p.label).sort(), ['bottom', 'top']);
});

t('SY04 layout.apply with tab_id replaces the tab: describe lists what closes, a typed confirm is needed, the old tab is gone afterwards', async () => {
  await refresh();
  const d = actions.describe('layout.apply', { root: TREE, tab_id: ids.tab });
  assert.equal(d.replacesTab, true); assert.equal(d.willClose.panes, 2); assert.equal(d.confirm.required, true);
  await assert.rejects(actions.run('layout.apply', { root: TREE, tab_id: ids.tab }), code('confirm_required'));
  const r = (await actions.run('layout.apply', { root: TREE, tab_id: ids.tab }, { confirm: ids.tab })).result;
  const s = await c.snapshot();
  assert.ok(!s.tabs.some(x => x.tab_id === ids.tab)); assert.ok(s.tabs.some(x => x.tab_id === r.layout.tab_id));
});

t('SY05 worktree.list is read only; worktree.create makes the branch and the checkout; remove works for ours and refuses everything else', async () => {
  const wt = path.join(tmp, 'wt1');
  const l0 = (await actions.run('worktree.list', { cwd: repo })).result; assert.equal(l0.worktrees.length, 1);
  assert.equal((await c.snapshot()).workspaces.filter(w => /repo/.test(w.label)).length, 0, 'list opened nothing');
  await assert.rejects(actions.run('worktree.create', { cwd: repo, branch: 'cc-one', path: wt }), code('confirm_required'));
  const cr = (await actions.run('worktree.create', { cwd: repo, branch: 'cc-one', path: wt, label: 'wt1' }, { confirm: 'cc-one' })).result;
  ids.wt = cr.workspace.workspace_id; assert.equal(cr.type, 'worktree_created'); assert.ok(fs.existsSync(wt)); assert.match(git('branch'), /cc-one/);
  assert.equal((await actions.run('worktree.list', { cwd: repo })).result.worktrees.length, 2);
  await refresh();
  // the source repo workspace herdr opened is not ours: it cannot be removed
  const srcWs = model.workspaces.find(w => w.id !== ids.wt && w.id !== ids.ws && w.id !== 'w1');
  if (srcWs) await assert.rejects(actions.run('worktree.remove', { workspace_id: srcWs.id }, { confirm: srcWs.id }), code('not_allowed'));
  await assert.rejects(actions.run('worktree.remove', { workspace_id: ids.ws }, { confirm: ids.ws }), code('not_allowed'));
  assert.equal(actions.describe('worktree.remove', { workspace_id: ids.wt }).ours, true);
  await assert.rejects(actions.run('worktree.remove', { workspace_id: ids.wt }), code('confirm_required'));
  const rm = (await actions.run('worktree.remove', { workspace_id: ids.wt }, { confirm: ids.wt })).result; assert.equal(rm.type, 'worktree_removed');
  assert.ok(!fs.existsSync(wt)); assert.ok(!(await c.snapshot()).workspaces.some(w => w.workspace_id === ids.wt));
  assert.equal(fs.existsSync(path.join(repo, '.git')), true, 'the main checkout is untouched');
  await assert.rejects(actions.run('worktree.remove', { workspace_id: ids.wt }, { confirm: ids.wt }), e => e instanceof ActionError);
});

t('SY06 notification.show reaches herdr (it answers shown:false when notifications are off in the throwaway config)', async () => {
  const r = (await actions.run('notification.show', { title: 'test', body: 'from the app', sound: 'none' })).result; assert.equal(r.type, 'notification_show');
});

t('SY07 nothing outside what this test made was touched', () => { assert.deepEqual(h.safe.refused, []); });
