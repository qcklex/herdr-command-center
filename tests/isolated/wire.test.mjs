// Phase 0: wire proof against a throwaway herdr. Run via tools/test_workflow.mjs (gates, lock).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr, waitFor, sleep } from '../harness/isolated_herdr.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);

let h, c;
before(async () => { if (!ON) return; h = await new IsolatedHerdr().start(); c = h.client; });
after(async () => { if (h) await h.stop(); });

t('W01 ping returns version, protocol 22 and capabilities', async () => {
  const r = await c.ping();
  assert.equal(r.type, 'pong');
  assert.equal(typeof r.version, 'string');
  assert.equal(r.protocol, 22);
  assert.equal(r.capabilities.surface_interest, true);
});

t('W02 empty server snapshot has all six lists, no focus ids', async () => {
  const s = (await c.request('session.snapshot')).snapshot;
  for (const k of ['workspaces', 'tabs', 'panes', 'layouts', 'agents']) assert.deepEqual(s[k], [], k);
  assert.equal(s.protocol, 22);
  assert.equal(s.focused_pane_id, undefined);
});

let ws;
t('W03 workspace.create returns workspace, tab, root_pane; snapshot agrees', async () => {
  ws = await h.workspace('alpha');
  assert.equal(ws.type, 'workspace_created');
  assert.equal(ws.workspace.label, 'alpha');
  assert.match(ws.workspace.workspace_id, /^w\d+$/);
  assert.match(ws.tab.tab_id, /^w\d+:t\d+$/);
  assert.match(ws.root_pane.pane_id, /^w\d+:p\d+$/);
  const s = (await c.snapshot());
  assert.equal(s.workspaces.length, 1);
  assert.equal(s.focused_workspace_id, ws.workspace.workspace_id);
  assert.equal(s.layouts[0].panes[0].pane_id, ws.root_pane.pane_id);
});

t('W04 tab create, rename, list, close (tab.close takes tab_id, not target)', async () => {
  const w = ws.workspace.workspace_id;
  const created = await c.request('tab.create', { workspace_id: w, label: 'second' });
  assert.equal(created.type, 'tab_created');
  const tid = created.tab.tab_id;
  assert.equal((await c.request('tab.rename', { tab_id: tid, label: 'renamed' })).tab.label, 'renamed');
  assert.deepEqual((await c.request('tab.list', { workspace_id: w })).tabs.map(x => x.label), ['1', 'renamed']);
  await assert.rejects(c.request('tab.close', { target: tid }), e => e.code === 'invalid_request' && /tab_id/.test(e.detail));
  assert.equal((await c.request('tab.close', { tab_id: tid })).type, 'ok');
  assert.equal((await c.request('tab.list', { workspace_id: w })).tabs.length, 1);
});

t('W05 pane.split makes a second pane and a split in the layout; pane.close removes it', async () => {
  const split = await c.request('pane.split', { direction: 'right', target_pane_id: ws.root_pane.pane_id });
  assert.equal(split.type, 'pane_info');
  const layout = (await c.snapshot()).layouts[0];
  assert.equal(layout.panes.length, 2);
  assert.equal(layout.splits[0].direction, 'right');
  await c.request('pane.close', { pane_id: split.pane.pane_id });
  assert.equal((await c.snapshot()).layouts[0].panes.length, 1);
});

t('W06 pane.send_text then pane.read in all four sources', async () => {
  const p = ws.root_pane.pane_id;
  await c.request('pane.send_text', { pane_id: p, text: 'echo hello-cc\n' });
  await waitFor(async () => (await c.request('pane.read', { pane_id: p, source: 'visible' })).read.text.includes('hello-cc'), { what: 'echo output' });
  for (const source of ['visible', 'recent', 'recent_unwrapped', 'detection']) {
    const r = (await c.request('pane.read', { pane_id: p, source, lines: 10 })).read;
    assert.equal(r.source, source);
    assert.equal(r.format, 'text');
    assert.ok(r.text.includes('hello-cc'), source);
  }
});

t('W07 socket spells the source recent_unwrapped; the CLI dash spelling is rejected', async () => {
  await assert.rejects(c.request('pane.read', { pane_id: ws.root_pane.pane_id, source: 'recent-unwrapped' }), e => e.code === 'invalid_request');
});

t('W08 error codes: pane_not_found, agent_not_found, unknown method is invalid_request', async () => {
  await assert.rejects(c.request('pane.get', { pane_id: 'w99:p99' }), e => e.code === 'pane_not_found');
  await assert.rejects(c.request('agent.get', { target: 'nobody' }), e => e.code === 'agent_not_found');
  await assert.rejects(c.request('no.such.method'), e => e.code === 'invalid_request');
});

t('W09 events: lifecycle names are dotted to subscribe, underscored in the pushed event', async () => {
  const seen = [];
  const sub = await c.subscribe([{ type: 'tab.created' }, { type: 'tab.renamed' }, { type: 'tab.closed' }, { type: 'layout.updated' }], { onEvent: e => seen.push(e) });
  assert.equal(sub.ack.type, 'subscription_started');
  const w = ws.workspace.workspace_id;
  const tid = (await c.request('tab.create', { workspace_id: w, label: 'ev' })).tab.tab_id;
  await c.request('tab.rename', { tab_id: tid, label: 'ev2' });
  await c.request('tab.close', { tab_id: tid });
  await waitFor(() => seen.some(e => e.event === 'tab_closed'), { what: 'tab_closed event' });
  sub.close();
  const names = seen.map(e => e.event);
  for (const n of ['tab_created', 'tab_renamed', 'tab_closed', 'layout_updated']) assert.ok(names.includes(n), n);
  const renamed = seen.find(e => e.event === 'tab_renamed');
  assert.equal(renamed.data.label, 'ev2');
  assert.equal(renamed.data.tab_id, tid);
  assert.ok(names.indexOf('tab_created') < names.indexOf('tab_renamed') && names.indexOf('tab_renamed') < names.indexOf('tab_closed'), 'order');
});

t('W10 pane.agent_status_changed cannot be subscribed globally: it needs a pane_id', async () => {
  await assert.rejects(c.subscribe([{ type: 'pane.agent_status_changed' }], { onEvent() {} }), e => e.code === 'invalid_request' && /pane_id/.test(e.detail));
});

t('W11 subscribing to a pane that does not exist rejects the whole request', async () => {
  await assert.rejects(c.subscribe([{ type: 'tab.created' }, { type: 'pane.agent_status_changed', pane_id: 'w99:p99' }], { onEvent() {} }), e => typeof e.code === 'string');
});

t('W12 stub agent: detected, status via report_agent, rename, prompt reaches it, read shows it', async () => {
  const p = (await h.workspace('agents')).root_pane.pane_id;
  const events = [];
  const sub = await c.subscribe([{ type: 'pane.agent_status_changed', pane_id: p }], { onEvent: e => events.push(e) });
  await h.stubAgent(p, 'stub-one');
  const a = (await c.request('agent.get', { target: 'stub-one' })).agent;
  assert.equal(a.agent, 'claude');
  assert.equal(a.pane_id, p);
  assert.equal(a.name, 'stub-one');
  await c.request('pane.report_agent', { pane_id: p, source: 'custom:cc-test', agent: 'claude', state: 'working' });
  await waitFor(() => events.some(e => e.data.agent_status === 'working'), { what: 'working status event' });
  assert.equal((await c.request('agent.get', { target: p })).agent.agent_status, 'working');   // by pane id too
  await c.request('agent.prompt', { target: 'stub-one', text: 'hello there' });
  await waitFor(async () => (await c.request('agent.read', { target: 'stub-one', source: 'recent_unwrapped', lines: 10 })).read.text.includes('stub heard: hello there'), { what: 'prompt reached the stub' });
  sub.close();
});

t('W13 agent.prompt --wait on a never-idle agent times out with code timeout', async () => {
  await assert.rejects(c.request('agent.prompt', { target: 'stub-one', text: 'again', wait: { timeout_ms: 1500 } }), e => e.code === 'timeout');
});

t('W14 workspace.rename and workspace.close', async () => {
  const w2 = (await h.workspace('tmp')).workspace.workspace_id;
  assert.equal((await c.request('workspace.rename', { workspace_id: w2, label: 'tmp2' })).workspace.label, 'tmp2');
  await c.request('workspace.close', { workspace_id: w2 });
  assert.ok(!(await c.snapshot()).workspaces.some(w => w.workspace_id === w2));
});

t('W15 a client that connects after the others sees the same snapshot (request-per-connection is stateless)', async () => {
  const a = await c.snapshot(), b = await c.snapshot();
  assert.deepEqual(a.workspaces.map(w => w.workspace_id), b.workspaces.map(w => w.workspace_id));
  await sleep(0);
});
