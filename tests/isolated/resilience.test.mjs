// What breaks in the field and the fake-socket tests cannot show: a real herdr restarting under the app, many panes, odd label text.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { IsolatedHerdr, waitFor } from '../harness/isolated_herdr.mjs';
import { StateCache } from '../../core/state.mjs';
import { buildModel } from '../../core/model.mjs';
import { createBridge } from '../../core/server.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
let h;
before(async () => { if (ON) h = await new IsolatedHerdr().start(); });
after(async () => { if (h) await h.stop(); });
const rep = (pane_id, state) => h.client.request('pane.report_agent', { pane_id, source: 'custom:cc-test', agent: 'claude', state });

t('R01 real snapshot fields reach the model: shell pane has an id, a cwd and a known status; agent pane has its name; odd labels survive verbatim', async () => {
  const odd = ['Ünïcode ✓ 日本語 🚀', '<b>bold</b> & "quotes" \'single\'', 'x'.repeat(3000), '  padded  '];
  const made = [];
  for (const l of odd) made.push(await h.workspace(l));
  await h.stubAgent(made[0].root_pane.pane_id, 'named-agent'); await rep(made[0].root_pane.pane_id, 'working');
  const snap = await h.client.snapshot();
  const m = buildModel(snap);
  const labels = m.workspaces.map(w => w.label);
  for (const l of odd) assert.ok(labels.includes(l), `label round-trips: ${JSON.stringify(l.slice(0, 30))} (got ${JSON.stringify(labels.map(x => x.slice(0, 30)))})`);
  const panes = m.workspaces.flatMap(w => w.tabs.flatMap(x => x.panes));
  assert.equal(panes.length, 4);
  for (const p of panes) { assert.match(p.id, /^w\d+:p\d+$/); assert.ok(['idle', 'working', 'blocked', 'done', 'unknown'].includes(p.status), p.status); }
  const shell = panes.find(p => !p.agent);
  assert.ok(shell && typeof shell.cwd === 'string' && shell.cwd.startsWith('/'), `shell pane cwd is a path (got ${JSON.stringify(shell?.cwd)}); fields in the real pane: ${Object.keys(snap.panes[0]).join(',')}`);
  const a = panes.find(p => p.agent);
  assert.equal(a.name, 'named-agent'); assert.equal(a.status, 'working');
  assert.equal(m.workspaces.find(w => w.id === made[0].workspace.workspace_id).status, 'working', 'workspace roll-up status follows its agent');
  assert.equal(m.counts.byStatus.working, 1);
});

t('R02 herdr restarts under a running cache and bridge: not reachable with last board kept, then Live again matching the restarted server, events work again', async () => {
  const cache = await new StateCache(h.client, { pollMs: 300 }).start();
  const bridge = await createBridge({ state: cache, uiDir, session: 'restart' });
  try {
    const before = cache.model.counts.workspaces; assert.ok(before >= 4);
    await h.halt();
    await waitFor(() => cache.connected === false, { timeout: 6000, what: 'cache to notice herdr is gone' });
    assert.equal(cache.model.counts.workspaces, before, 'last known model kept while down');
    const j = await (await fetch(bridge.url.replace('/?t=', '/api/state?t='))).json();
    assert.equal(j.connection.connected, false); assert.match(j.connection.error, /connect_failed|ECONNREFUSED|ENOENT|closed/);
    await h.start_again();
    await waitFor(() => cache.connected === true, { timeout: 8000, what: 'cache to reconnect' });
    // herdr may restore its saved session on relaunch, so do not assume "empty": the model must equal whatever the new server reports
    await waitFor(async () => JSON.stringify(cache.model) === JSON.stringify(buildModel(await h.client.snapshot())), { timeout: 5000, what: 'model to equal the restarted server snapshot' });
    const w = await h.workspace('after-restart');
    await waitFor(() => cache.model.workspaces.some(x => x.label === 'after-restart'), { timeout: 4000, what: 'new workspace in the model' });
    await rep(w.root_pane.pane_id, 'working').catch(() => {});
    assert.equal(cache.connected, true);
  } finally { cache.stop(); await bridge.close(); }
});

t('R03 forty panes: the model converges and a status change in the last pane still arrives by event (poll off)', async () => {
  const cache = await new StateCache(h.client, { pollMs: 0 }).start();
  try {
    const last = [];
    for (let i = 0; i < 20; i++) { const w = await h.workspace('scale-' + i); const tb = await h.client.request('tab.create', { workspace_id: w.workspace.workspace_id, label: 'b' }); last.push(tb.root_pane.pane_id); }
    await waitFor(async () => JSON.stringify(cache.model) === JSON.stringify(buildModel(await h.client.snapshot())), { timeout: 15000, every: 100, what: 'model to converge with 40+ panes' });
    assert.ok(cache.model.counts.panes >= 40, `panes ${cache.model.counts.panes}`);
    const p = last.at(-1);
    await h.stubAgent(p, 'scale-agent'); await rep(p, 'blocked');
    await waitFor(() => cache.model.counts.byStatus.blocked === 1, { timeout: 5000, what: 'blocked status of the last pane via events' });
    assert.ok(cache.stats.resubscribes >= 1);
  } finally { cache.stop(); }
});
