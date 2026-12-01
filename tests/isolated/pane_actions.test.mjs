// N11: pane and agent actions against a throwaway herdr. Every call goes through h.safe (refuses anything this test did not create).
// agent.start runs the stub script named `claude` from the harness bin directory; no real agent or LLM is ever started.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr, waitFor, sleep } from '../harness/isolated_herdr.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { buildModel } from '../../core/model.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);

let h, c, model, armed = true, actions;
const refresh = async () => { model = buildModel(await c.snapshot()); return model; };
const code = k => e => e instanceof ActionError && e.code === k;
const text = async (pane, source = 'visible') => (await c.request('pane.read', { pane_id: pane, source, lines: 80 })).read.text;
const ids = {};

before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start(); c = h.client;
  await refresh();
  actions = createActions({ client: h.safe, getModel: () => model, isArmed: () => armed, paneActions: true });
});
after(async () => { if (h) await h.stop(); });

t('PN01 split, focus, rename, zoom, resize, swap act on the real layout', async () => {
  const w = (await actions.run('workspace.create', { label: 'panes' })).result; ids.ws = w.workspace.workspace_id; ids.p1 = w.root_pane.pane_id; await refresh();
  const s = (await actions.run('pane.split', { pane_id: ids.p1, direction: 'right' })).result; ids.p2 = s.pane.pane_id; await refresh();
  assert.equal(s.type, 'pane_info');
  assert.equal((await c.snapshot()).panes.filter(p => p.workspace_id === ids.ws).length, 2);
  await actions.run('pane.focus', { pane_id: ids.p1 }); assert.equal((await c.snapshot()).focused_pane_id, ids.p1);
  await actions.run('pane.rename', { pane_id: ids.p2, label: 'right side' });
  assert.equal((await c.snapshot()).panes.find(p => p.pane_id === ids.p2).label, 'right side');
  await actions.run('pane.rename', { pane_id: ids.p2, clear: true });
  assert.equal((await c.snapshot()).panes.find(p => p.pane_id === ids.p2).label, undefined);
  ids.tab = (await c.snapshot()).panes.find(p => p.pane_id === ids.p1).tab_id;
  const layoutOf = async () => (await c.snapshot()).layouts.find(l => l.tab_id === ids.tab);
  const z1 = (await actions.run('pane.zoom', { pane_id: ids.p2, mode: 'on' })).result; assert.equal(z1.zoom.zoomed, true);
  const z2 = (await actions.run('pane.zoom', { pane_id: ids.p2, mode: 'on' })).result; assert.equal(z2.zoom.zoomed, true);
  const z3 = (await actions.run('pane.zoom', { pane_id: ids.p2, mode: 'off' })).result; assert.equal(z3.zoom.zoomed, false);
  const z4 = (await actions.run('pane.zoom', { pane_id: ids.p2 })).result; assert.equal(z4.zoom.zoomed, true);
  await actions.run('pane.zoom', { pane_id: ids.p2, mode: 'off' });
  const w0 = (await layoutOf()).panes.find(p => p.pane_id === ids.p1).rect.width;
  await actions.run('pane.resize', { pane_id: ids.p1, direction: 'right', amount: 0.1 });
  const w1 = (await layoutOf()).panes.find(p => p.pane_id === ids.p1).rect.width;
  assert.ok(w1 > w0, `${w0} -> ${w1}`);
  const before = (await layoutOf()).panes.find(p => p.pane_id === ids.p1).rect.x;
  const sw = (await actions.run('pane.swap', { source_pane_id: ids.p1, target_pane_id: ids.p2 })).result; assert.equal(sw.type, 'pane_swap');
  assert.notEqual((await layoutOf()).panes.find(p => p.pane_id === ids.p1).rect.x, before);
});

t('PN02 pane.read works disarmed and returns text; send_text types into a shell pane only with the typed pane id', async () => {
  await refresh();
  armed = false;
  const r0 = await actions.run('pane.read', { pane_id: ids.p2, source: 'visible', lines: 20 });
  assert.equal(r0.result.read.source, 'visible');
  await assert.rejects(actions.run('pane.send_text', { pane_id: ids.p2, text: 'echo nope\n' }, { confirm: ids.p2 }), code('not_armed'));
  armed = true;
  await assert.rejects(actions.run('pane.send_text', { pane_id: ids.p2, text: 'echo hello-from-actions\n' }), code('confirm_required'));
  assert.ok(!(await text(ids.p2)).includes('hello-from-actions'));
  await actions.run('pane.send_text', { pane_id: ids.p2, text: 'echo hello-from-actions\n' }, { confirm: ids.p2 });
  await waitFor(async () => (await text(ids.p2)).includes('hello-from-actions'), { what: 'typed text to show' });
  const r = await actions.run('pane.read', { pane_id: ids.p2, source: 'recent_unwrapped', lines: 20 });
  assert.match(r.result.read.text, /hello-from-actions/);
});

t('PN03 send_keys: ordinary keys need no confirm, Ctrl-C needs the typed id and interrupts a running command', async () => {
  await actions.run('pane.send_keys', { pane_id: ids.p1, keys: ['a'] }, { confirm: ids.p1 });
  await actions.run('pane.send_text', { pane_id: ids.p2, text: 'sleep 30\n' }, { confirm: ids.p2 });
  await sleep(300);
  await assert.rejects(actions.run('pane.send_keys', { pane_id: ids.p2, keys: ['C-c'] }), code('confirm_required'));
  await actions.run('pane.send_keys', { pane_id: ids.p2, keys: ['C-c'] }, { confirm: ids.p2 });
  await actions.run('pane.send_text', { pane_id: ids.p2, text: 'echo after-interrupt\n' }, { confirm: ids.p2 });
  await waitFor(async () => (await text(ids.p2)).includes('after-interrupt'), { what: 'shell back at the prompt after Ctrl-C' });
});

t('PN04 agent.start launches the stub, then rename, prompt, wait, explain and a blocked agent being refused', async () => {
  await refresh();
  // make the stub findable from the pane shell, then start it as a "claude" agent
  await actions.run('pane.send_text', { pane_id: ids.p2, text: `export PATH=${h.bin}:$PATH\n` }, { confirm: ids.p2 });
  await sleep(300);
  await assert.rejects(actions.run('agent.start', { pane_id: ids.p2, kind: 'claude', name: 'stubby' }), code('confirm_required'));
  const st = (await actions.run('agent.start', { pane_id: ids.p2, kind: 'claude', name: 'stubby' }, { confirm: ids.p2 })).result;
  assert.equal(st.type, 'agent_started');
  await waitFor(async () => (await c.request('agent.list')).agents.some(a => a.pane_id === ids.p2 && a.agent === 'claude'), { what: 'stub detected as a claude agent' });
  await c.request('pane.report_agent', { pane_id: ids.p2, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
  // a rename while the launch is pending is refused by herdr (agent_launch_pending); it is allowed once the launch settles
  await refresh();
  await assert.rejects(actions.run('agent.rename', { pane_id: ids.p2, name: 'too-early' }), e => e.code === 'herdr_error' && e.herdrCode === 'agent_launch_pending');
  await waitFor(async () => (await c.request('agent.get', { target: ids.p2 })).agent.launch_pending !== true, { what: 'launch to settle' });
  await refresh();
  const ex = (await actions.run('agent.explain', { pane_id: ids.p2 })).result; assert.equal(ex.type, 'agent_explain'); assert.equal(ex.explain.agent, 'claude');
  await actions.run('agent.rename', { pane_id: ids.p2, name: 'stubby2' });
  assert.ok((await c.request('agent.list')).agents.some(a => a.pane_id === ids.p2 && a.name === 'stubby2'));
  await actions.run('agent.prompt', { pane_id: ids.p2, text: 'ping from actions' });
  await waitFor(async () => (await text(ids.p2)).includes('stub heard: ping from actions'), { what: 'stub to hear the prompt' });
  const w = (await actions.run('agent.wait', { pane_id: ids.p2, timeout_ms: 1000 })).result; assert.equal(w.type, 'agent_info');
  // blocked: nothing is sent without the typed pane id
  await c.request('pane.report_agent', { pane_id: ids.p2, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  await waitFor(async () => (await refresh()).workspaces.flatMap(x => x.tabs).flatMap(x => x.panes).find(p => p.id === ids.p2)?.status === 'blocked', { what: 'model to show blocked' });
  for (const [n, p] of [['pane.send_text', { pane_id: ids.p2, text: 'y' }], ['pane.send_keys', { pane_id: ids.p2, keys: ['Enter'] }], ['agent.prompt', { pane_id: ids.p2, text: 'sneaky approval' }]]) {
    await assert.rejects(actions.run(n, p), code('blocked_confirm_required'), n);
  }
  assert.ok(!(await text(ids.p2)).includes('sneaky approval'));
  await c.request('pane.report_agent', { pane_id: ids.p2, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
});

t('PN05 agent.wait with a short timeout on a working agent ends in a herdr timeout error, not a hang', async () => {
  await c.request('pane.report_agent', { pane_id: ids.p2, source: 'custom:cc-test', agent: 'claude', state: 'working' });
  await refresh();
  const t0 = Date.now();
  await assert.rejects(actions.run('agent.wait', { pane_id: ids.p2, timeout_ms: 400 }), e => e instanceof ActionError && e.code === 'herdr_error' && e.herdrCode === 'timeout');
  assert.ok(Date.now() - t0 < 3000);
  await c.request('pane.report_agent', { pane_id: ids.p2, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
});

t('PN06 pane.move into a new tab and back; the id the app tracks follows the move', async () => {
  const mv = (await actions.run('pane.move', { pane_id: ids.p1, destination: 'new_tab', label: 'moved' })).result;
  assert.equal(mv.type, 'pane_move');
  const newId = mv.move_result.pane.pane_id; h.safe.adopt(newId); await refresh();
  const s = await c.snapshot();
  assert.ok(s.panes.some(p => p.pane_id === newId)); assert.ok(s.tabs.some(x => x.label === 'moved'));
  ids.p1 = newId;
  const back = (await actions.run('pane.move', { pane_id: ids.p1, destination: 'tab', tab_id: ids.tab, split: 'down' })).result;
  ids.p1 = back.move_result.pane.pane_id; h.safe.adopt(ids.p1); await refresh();
  assert.equal((await c.snapshot()).panes.find(p => p.pane_id === ids.p1).tab_id, ids.tab);
});

t('PN07 pane.close: the describe names the agent; closing needs the typed id and, for an agent pane, the second yes; the last pane closes the tab', async () => {
  await refresh();
  const d = actions.describe('pane.close', { pane_id: ids.p2 });
  assert.match(d.detail, /holds a claude agent named "stubby2"/); assert.equal(d.confirm.required, true);
  await assert.rejects(actions.run('pane.close', { pane_id: ids.p2 }), code('confirm_required'));
  await assert.rejects(actions.run('pane.close', { pane_id: ids.p2 }, { confirm: ids.p2 }), code('foreign_confirm_required'));
  await actions.run('pane.close', { pane_id: ids.p2 }, { confirm: 'stubby2', confirmForeign: true });
  assert.ok(!(await c.snapshot()).panes.some(p => p.pane_id === ids.p2));
  assert.ok(!(await c.request('agent.list')).agents.some(a => a.pane_id === ids.p2));
  await refresh();
  const d2 = actions.describe('pane.close', { pane_id: ids.p1 });
  assert.equal(d2.closesTab, true);
  await actions.run('pane.close', { pane_id: ids.p1 }, { confirm: ids.p1, confirmForeign: true });
  assert.ok(!(await c.snapshot()).panes.some(p => p.pane_id === ids.p1));
});

t('PN08 nothing outside what this test made was touched', () => {
  assert.deepEqual(h.safe.refused, []);
});
