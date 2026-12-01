// Tester: actions and the model against a real throwaway herdr. tab.move must show in the live model (events only, polling off).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr, waitFor } from '../harness/isolated_herdr.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { StateCache } from '../../core/state.mjs';
import { buildModel } from '../../core/model.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
let h, c, cache, actions, armed = true;
before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start(); c = h.client;
  cache = await new StateCache(c, { pollMs: 0 }).start();   // events only: proves tab.moved reaches the model without the safety-net poll
  actions = createActions({ client: c, getModel: () => cache.model, isArmed: () => armed });
});
after(async () => { cache?.stop(); if (h) await h.stop(); });

const modelTabs = wsId => cache.model.workspaces.find(w => w.id === wsId).tabs.map(x => x.id);
const snapTabs = async wsId => (await c.snapshot()).tabs.filter(x => x.workspace_id === wsId).map(x => x.tab_id);
const same = async () => JSON.stringify(cache.model) === JSON.stringify(buildModel(await c.snapshot()));
const ws = {};

t('TM01 a real tab.move shows in the live model, in the new order, by events alone', async () => {
  const w = await h.workspace('movers'); ws.id = w.workspace.workspace_id; ws.t1 = w.tab.tab_id;
  const t2 = (await c.request('tab.create', { workspace_id: ws.id, label: 'b' })).tab.tab_id;
  const t3 = (await c.request('tab.create', { workspace_id: ws.id, label: 'c' })).tab.tab_id;
  const t4 = (await c.request('tab.create', { workspace_id: ws.id, label: 'd' })).tab.tab_id;
  Object.assign(ws, { t2, t3, t4 });
  await waitFor(() => modelTabs(ws.id).length === 4, { what: 'four tabs in the model' });
  assert.deepEqual(modelTabs(ws.id), [ws.t1, t2, t3, t4]);
  let changes = 0; const on = () => { changes++; }; cache.on('change', on);
  await c.request('tab.move', { tab_id: t4, insert_index: 0 });
  await waitFor(async () => (await same()) && modelTabs(ws.id)[0] === t4, { timeout: 4000, every: 40, what: 'moved tab first in the model' });
  cache.off('change', on);
  assert.deepEqual(modelTabs(ws.id), [t4, ws.t1, t2, t3]);
  assert.deepEqual(modelTabs(ws.id), await snapTabs(ws.id), 'model order equals herdr order');
  assert.ok(changes >= 1, 'a change event fired');
});

t('TM02 a tab keeps its own `number` when moved (the reason the model must not sort by it), and both ends of the range work', async () => {
  const before = Object.fromEntries((await c.snapshot()).tabs.filter(x => x.workspace_id === ws.id).map(x => [x.tab_id, x.number]));
  await c.request('tab.move', { tab_id: ws.t1, insert_index: 4 });      // to the end
  await waitFor(async () => (await same()) && modelTabs(ws.id).at(-1) === ws.t1, { timeout: 4000, every: 40, what: 'tab moved to the end' });
  await c.request('tab.move', { tab_id: ws.t1, insert_index: 0 });      // and back to the front
  await waitFor(async () => (await same()) && modelTabs(ws.id)[0] === ws.t1, { timeout: 4000, every: 40, what: 'tab moved to the front' });
  const after = Object.fromEntries(cache.model.workspaces.find(w => w.id === ws.id).tabs.map(x => [x.id, x.number]));
  assert.deepEqual(after, before, 'creation numbers unchanged by moves');
  assert.notDeepEqual(modelTabs(ws.id).map(id => after[id]), [...modelTabs(ws.id).map(id => after[id])].sort((a, b) => a - b), 'the order really differs from number order, so sorting by number would have been wrong');
});

t('TM03 twenty random tab moves through actions.run: the model equals herdr after each one; panes stay under their own tab', async () => {
  const w = await h.workspace('shuffle'); const id = w.workspace.workspace_id;
  const tabs = [w.tab.tab_id]; for (let i = 0; i < 4; i++) tabs.push((await c.request('tab.create', { workspace_id: id, label: 'x' + i })).tab.tab_id);
  await waitFor(() => modelTabs(id).length === 5, { what: 'five tabs' });
  const paneOf = Object.fromEntries((await c.snapshot()).panes.filter(p => p.workspace_id === id).map(p => [p.tab_id, p.pane_id]));
  let seed = 12345; const rnd = n => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 20; i++) {
    await actions.run('tab.move', { tab_id: tabs[rnd(5)], insert_index: rnd(6) });
    await waitFor(same, { timeout: 4000, every: 30, what: `model to match herdr after move ${i + 1}` });
    assert.deepEqual(modelTabs(id), await snapTabs(id));
  }
  for (const tab of cache.model.workspaces.find(x => x.id === id).tabs) assert.deepEqual(tab.panes.map(p => p.id), [paneOf[tab.id]], 'pane stays with its tab');
});

t('TA01 fuzz: 150 seeded random actions with confirmForeign never set; the foreign workspace loses no tab, pane or agent', async () => {
  const f = await c.request('workspace.create', { label: 'foreign' });   // raw client: the app did not create it
  const fid = f.workspace.workspace_id;
  const ft2 = (await c.request('tab.create', { workspace_id: fid, label: 'f2' })).tab.tab_id;
  await h.stubAgent(f.root_pane.pane_id, 'f-agent');
  await waitFor(() => cache.model.workspaces.some(x => x.id === fid && x.tabs.length === 2), { what: 'foreign workspace in model' });
  const keep = async () => { const s = await c.snapshot(); return JSON.stringify({ ws: s.workspaces.some(x => x.workspace_id === fid), tabs: s.tabs.filter(x => x.workspace_id === fid).map(x => x.tab_id).sort(), panes: s.panes.filter(x => x.workspace_id === fid).map(x => x.pane_id).sort(), agents: s.agents.filter(a => a.pane_id.startsWith(fid + ':')).map(a => a.name) }); };
  const original = await keep();
  let seed = 4242; const rnd = n => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; }; const pick = a => a[rnd(a.length)];
  const idsPool = [fid, ft2, f.tab.tab_id, ws.id, ws.t2, 'w99', 'x'];
  let ok = 0, refused = 0;
  for (let i = 0; i < 150; i++) {
    const target = pick(idsPool), isTab = target.includes(':');
    const kind = pick(['close', 'close', 'rename', 'move', 'create', 'focus']);
    const ctx = { confirm: pick([target, 'foreign', 'f2', '']), confirmGroup: pick(['group', undefined]), confirmForeign: pick([undefined, false, 'true']) };
    let name, params;
    if (kind === 'close') [name, params] = isTab ? ['tab.close', { tab_id: target }] : ['workspace.close', { workspace_id: target, ...(rnd(2) && { close_group: true }) }];
    else if (kind === 'rename') [name, params] = isTab ? ['tab.rename', { tab_id: target, label: 'r' + i }] : ['workspace.rename', { workspace_id: target, label: 'r' + i }];
    else if (kind === 'move') [name, params] = isTab ? ['tab.move', { tab_id: target, insert_index: rnd(3) }] : ['workspace.move', { workspace_id: target, insert_index: rnd(4) }];
    else if (kind === 'create') [name, params] = isTab ? ['tab.create', { workspace_id: target.split(':')[0], label: 'n' + i }] : ['workspace.create', { label: 'n' + i }];
    else [name, params] = isTab ? ['tab.focus', { tab_id: target }] : ['workspace.focus', { workspace_id: target }];
    try { await actions.run(name, params, ctx); ok++; } catch (e) { refused++; assert.ok(e instanceof ActionError, `${name}: ${e.message}`); }
    if (name.endsWith('create')) await waitFor(same, { timeout: 4000, every: 30, what: 'model catches up after a create' });
  }
  const now = JSON.parse(await keep()), was = JSON.parse(original);
  // creating tabs inside a foreign workspace is allowed (not destructive), so the sets may only grow; nothing may disappear
  assert.equal(now.ws, true); assert.deepEqual(was.tabs.filter(x => !now.tabs.includes(x)), [], 'no foreign tab lost'); assert.deepEqual(was.panes.filter(x => !now.panes.includes(x)), [], 'no foreign pane lost'); assert.deepEqual(now.agents, was.agents);
  assert.ok(ok > 10 && refused > 30, `useful mix ok=${ok} refused=${refused}`);
});

t('TA02 two simultaneous closes of one tab and ten simultaneous creates: every outcome typed, herdr consistent, model converges', async () => {
  const w = await actions.run('workspace.create', { label: 'race' }); const id = w.result.workspace.workspace_id;
  const made = await Promise.all(Array.from({ length: 10 }, (_, i) => actions.run('tab.create', { workspace_id: id, label: 'r' + i })));
  assert.equal(new Set(made.map(m => m.result.tab.tab_id)).size, 10, 'ten distinct tabs');
  await waitFor(async () => (await same()) && modelTabs(id).length === 11, { timeout: 6000, every: 40, what: 'eleven tabs in the model' });
  const victim = made[3].result.tab.tab_id;
  const res = await Promise.allSettled([actions.run('tab.close', { tab_id: victim }, { confirm: victim }), actions.run('tab.close', { tab_id: victim }, { confirm: victim })]);
  for (const r of res) if (r.status === 'rejected') assert.ok(r.reason instanceof ActionError, String(r.reason));
  assert.ok(res.some(r => r.status === 'fulfilled'), 'one close went through');
  await waitFor(async () => (await same()) && modelTabs(id).length === 10 && !modelTabs(id).includes(victim), { timeout: 6000, every: 40, what: 'victim gone from the model' });
});

t('TA03 stale model: the user closes a tab behind the app\'s back, then the app tries to rename and close it: typed herdr_error, no crash', async () => {
  const w = await actions.run('workspace.create', { label: 'stale' }); const id = w.result.workspace.workspace_id;
  const tb = (await actions.run('tab.create', { workspace_id: id, label: 'doomed' })).result.tab.tab_id;
  await waitFor(() => modelTabs(id).length === 2, { what: 'tab in model' });
  const frozen = cache.model;
  await c.request('tab.close', { tab_id: tb });                        // the user closes it with the CLI
  const stale = createActions({ client: c, getModel: () => frozen, isArmed: () => true });
  await assert.rejects(stale.run('tab.rename', { tab_id: tb, label: 'x' }), e => e instanceof ActionError && ['herdr_error', 'unknown_target'].includes(e.code));
  await assert.rejects(stale.run('tab.close', { tab_id: tb }, { confirm: tb, confirmForeign: true }), e => e instanceof ActionError);
});

t('TA04 labels that pass the app\'s checks round-trip through herdr verbatim (unicode, emoji, markup, quotes) and describe() still works', async () => {
  const w = await actions.run('workspace.create', { label: 'labels' }); const id = w.result.workspace.workspace_id;
  const odd = ['Ünï ✓ 日本語 🚀', '<b>x</b> & "q" \'s\'', 'x'.repeat(80), 'tab: one', 'Ça va? ñandú — “quotes”'];   // 14 Nov (builder): line separator, bidi and zero-width labels are refused since the X13 fix, so they left this round-trip list
  for (const label of odd) {
    await actions.run('workspace.rename', { workspace_id: id, label });
    await waitFor(() => cache.model.workspaces.find(x => x.id === id)?.label === label, { timeout: 4000, every: 40, what: `label ${JSON.stringify(label.slice(0, 12))} in the model` });
    assert.equal(typeof actions.describe('workspace.close', { workspace_id: id }).detail, 'string');
  }
});

t('TA05 disarmed at any moment: a burst of 30 writes sent while the switch flips off changes nothing after it flipped', async () => {
  const before = JSON.stringify((await c.snapshot()).workspaces.map(x => x.label));
  armed = false;
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => actions.run('workspace.create', { label: 'ghost' + i })));
  armed = true;
  for (const r of results) assert.ok(r.status === 'rejected' && r.reason.code === 'not_armed');
  assert.equal(JSON.stringify((await c.snapshot()).workspaces.map(x => x.label)), before);
});
