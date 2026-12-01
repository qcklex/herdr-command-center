// Phase 1 exit test: the live model matches a fresh snapshot after each of 20 scripted changes,
// with the safety-net poll OFF, so convergence proves the event path (including per-pane status subscriptions).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { IsolatedHerdr, waitFor } from '../harness/isolated_herdr.mjs';
import { StateCache } from '../../core/state.mjs';
import { buildModel } from '../../core/model.mjs';
import { createBridge } from '../../core/server.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);
let h, c, cache;
before(async () => { if (!ON) return; h = await new IsolatedHerdr().start(); c = h.client; cache = await new StateCache(c, { pollMs: 0 }).start(); });
after(async () => { cache?.stop(); if (h) await h.stop(); });

const same = async () => JSON.stringify(cache.model) === JSON.stringify(buildModel(await c.snapshot()));
const converge = what => waitFor(same, { timeout: 4000, every: 40, what: `model to match snapshot after: ${what}` });

t('B01 empty server: empty model, connected', async () => {
  assert.equal(cache.connected, true); assert.equal(cache.model.counts.workspaces, 0);
});

t('B02 twenty scripted changes each converge by events alone', async () => {
  const ids = {};
  const steps = [
    ['workspace.create alpha', async () => { const r = await h.workspace('alpha'); ids.w1 = r.workspace.workspace_id; ids.p1 = r.root_pane.pane_id; ids.t1 = r.tab.tab_id; }],
    ['tab.create', async () => { const r = await c.request('tab.create', { workspace_id: ids.w1, label: 'second' }); ids.t2 = r.tab.tab_id; ids.p2 = r.root_pane.pane_id; }],
    ['tab.rename', () => c.request('tab.rename', { tab_id: ids.t2, label: 'renamed' })],
    ['pane.split', async () => { ids.p3 = (await c.request('pane.split', { direction: 'right', target_pane_id: ids.p1 })).pane.pane_id; }],
    ['workspace.create beta', async () => { const r = await h.workspace('beta'); ids.w2 = r.workspace.workspace_id; ids.p4 = r.root_pane.pane_id; }],
    ['workspace.rename', () => c.request('workspace.rename', { workspace_id: ids.w2, label: 'beta2' })],
    ['stub agent in p1', () => h.stubAgent(ids.p1, 'agent-one')],
    ['p1 working', () => c.request('pane.report_agent', { pane_id: ids.p1, source: 'custom:cc-test', agent: 'claude', state: 'working' })],
    ['p1 blocked', () => c.request('pane.report_agent', { pane_id: ids.p1, source: 'custom:cc-test', agent: 'claude', state: 'blocked' })],
    ['p1 unknown', () => c.request('pane.report_agent', { pane_id: ids.p1, source: 'custom:cc-test', agent: 'claude', state: 'unknown' })],
    ['p1 idle', () => c.request('pane.report_agent', { pane_id: ids.p1, source: 'custom:cc-test', agent: 'claude', state: 'idle' })],
    ['pane.close p3', () => c.request('pane.close', { pane_id: ids.p3 })],
    ['stub agent in p4', () => h.stubAgent(ids.p4, 'agent-two')],
    ['p4 working (pane created after start: needs its own subscription)', () => c.request('pane.report_agent', { pane_id: ids.p4, source: 'custom:cc-test', agent: 'claude', state: 'working' })],
    ['agent.rename', () => c.request('agent.rename', { target: 'agent-two', name: 'agent-2b' })],
    ['workspace.focus', () => c.request('workspace.focus', { workspace_id: ids.w1 })],
    ['tab.close', () => c.request('tab.close', { tab_id: ids.t2 })],
    ['tab.create again', () => c.request('tab.create', { workspace_id: ids.w1, label: 'third' })],
    ['workspace.close beta2', () => c.request('workspace.close', { workspace_id: ids.w2 })],
    ['pane.send_text (no model change expected)', () => c.request('pane.send_text', { pane_id: ids.p1, text: 'echo hi\n' })],
  ];
  assert.equal(steps.length, 20);
  for (const [name, run] of steps) { await run(); await converge(name); }
  assert.ok(cache.stats.resubscribes >= 3, `resubscribed ${cache.stats.resubscribes} times as the pane set changed`);
  assert.equal(cache.model.counts.workspaces, 1);
});

t('B03 agent status in the model follows report_agent state (working then blocked)', async () => {
  const pane = cache.model.workspaces[0].tabs.flatMap(x => x.panes).find(p => p.name === 'agent-one');
  assert.ok(pane, 'agent-one visible in the model');
  await c.request('pane.report_agent', { pane_id: pane.id, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  await waitFor(() => cache.model.workspaces[0].tabs.flatMap(x => x.panes).find(p => p.id === pane.id).status === 'blocked', { timeout: 3000, what: 'blocked status' });
  assert.equal(cache.model.counts.byStatus.blocked, 1);
});

t('B04 bridge serves the live model over /api/state and /events', async () => {
  const bridge = await createBridge({ state: cache, uiDir: path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui'), session: 'iso' });
  try {
    const body = await new Promise((res, rej) => http.get(`${bridge.url.replace('/?t=', '/api/state?t=')}`, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => res(b)); }).on('error', rej));
    const j = JSON.parse(body);
    assert.equal(j.connection.connected, true);
    assert.equal(JSON.stringify(j.model), JSON.stringify(buildModel(await c.snapshot())));
  } finally { await bridge.close(); }
});
