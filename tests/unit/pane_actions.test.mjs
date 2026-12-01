// Unit tests for the pane and agent actions in core/actions.mjs (N11). Fake client, no herdr, no sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, ActionError, keyInfo, AGENT_KINDS } from '../../core/actions.mjs';

const pane = (id, agent = null, name = null, status = 'idle') => ({ id, agent, name, status: agent ? status : 'unknown', title: null, cwd: null, focused: false });
const MODEL = () => ({
  workspaces: [
    { id: 'w1', label: 'Alpha', tabs: [
      { id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob'), pane('w1:p2')] },
      { id: 'w1:t2', label: 'two', panes: [pane('w1:p3', 'codex', 'carol', 'blocked')] },
    ] },
    { id: 'w2', label: 'Beta', tabs: [{ id: 'w2:t1', label: 'solo', panes: [pane('w2:p1', 'codex', 'dave', 'working')] }] },
  ],
});
function setup({ armed = true, model = MODEL(), reply, paneActions = true } = {}) {
  const calls = [];
  const state = { armed, model };
  const client = { async request(method, params, opts) { calls.push({ method, params, opts }); return reply ? reply(method, params) : { type: 'ok' }; } };
  const actions = createActions({ client, getModel: () => state.model, isArmed: () => state.armed, paneActions });
  return { actions, calls, state };
}
const code = c => e => e instanceof ActionError && e.code === c;

test('PA01 the pane group is off unless asked for: the list and the table are unchanged', async () => {
  const off = setup({ paneActions: false });
  assert.ok(!off.actions.list().some(a => a.group === 'pane' || a.group === 'agent'));
  await assert.rejects(off.actions.run('pane.focus', { pane_id: 'w1:p1' }), code('unknown_action'));
  assert.equal(off.actions.paneActions, false);
  const on = setup();
  assert.equal(on.actions.paneActions, true);
  assert.deepEqual(on.actions.list().filter(a => a.group === 'pane' || a.group === 'agent').map(a => a.name), ['pane.split', 'pane.close', 'pane.focus', 'pane.rename', 'pane.zoom', 'pane.resize', 'pane.swap', 'pane.move', 'pane.read', 'pane.send_text', 'pane.send_keys', 'agent.start', 'agent.rename', 'agent.prompt', 'agent.wait', 'agent.explain']);
});

test('PA02 each action sends exactly the measured herdr method and params', async () => {
  const { actions, calls } = setup();
  const cases = [
    ['pane.split', { pane_id: 'w1:p2', direction: 'down' }, 'pane.split', { target_pane_id: 'w1:p2', direction: 'down' }],
    ['pane.focus', { pane_id: 'w1:p2' }, 'pane.focus', { pane_id: 'w1:p2' }],
    ['pane.rename', { pane_id: 'w1:p2', label: ' left ' }, 'pane.rename', { pane_id: 'w1:p2', label: 'left' }],
    ['pane.rename', { pane_id: 'w1:p2', clear: true }, 'pane.rename', { pane_id: 'w1:p2', label: null }],
    ['pane.zoom', { pane_id: 'w1:p2' }, 'pane.zoom', { pane_id: 'w1:p2' }],
    ['pane.zoom', { pane_id: 'w1:p2', mode: 'toggle' }, 'pane.zoom', { pane_id: 'w1:p2' }],
    ['pane.zoom', { pane_id: 'w1:p2', mode: 'on' }, 'pane.zoom', { pane_id: 'w1:p2', mode: 'on' }],
    ['pane.resize', { pane_id: 'w1:p2', direction: 'left', amount: 0.1 }, 'pane.resize', { pane_id: 'w1:p2', direction: 'left', amount: 0.1 }],
    ['pane.resize', { pane_id: 'w1:p2', direction: 'up' }, 'pane.resize', { pane_id: 'w1:p2', direction: 'up' }],
    ['pane.swap', { source_pane_id: 'w1:p1', target_pane_id: 'w1:p2' }, 'pane.swap', { source_pane_id: 'w1:p1', target_pane_id: 'w1:p2' }],
    ['pane.swap', { source_pane_id: 'w1:p1', direction: 'right' }, 'pane.swap', { source_pane_id: 'w1:p1', direction: 'right' }],
    ['pane.move', { pane_id: 'w1:p2', destination: 'tab', tab_id: 'w1:t2' }, 'pane.move', { pane_id: 'w1:p2', destination: { type: 'tab', tab_id: 'w1:t2', split: 'right' } }],
    ['pane.move', { pane_id: 'w1:p2', destination: 'tab', tab_id: 'w2:t1', split: 'down' }, 'pane.move', { pane_id: 'w1:p2', destination: { type: 'tab', tab_id: 'w2:t1', split: 'down' } }],
    ['pane.move', { pane_id: 'w1:p2', destination: 'new_tab', label: 'x' }, 'pane.move', { pane_id: 'w1:p2', destination: { type: 'new_tab', label: 'x' } }],
    ['pane.move', { pane_id: 'w1:p2', destination: 'new_workspace' }, 'pane.move', { pane_id: 'w1:p2', destination: { type: 'new_workspace' } }],
    ['pane.read', { pane_id: 'w1:p2' }, 'pane.read', { pane_id: 'w1:p2', source: 'recent_unwrapped', lines: 50 }],
    ['pane.read', { pane_id: 'w1:p2', source: 'visible', lines: 5 }, 'pane.read', { pane_id: 'w1:p2', source: 'visible', lines: 5 }],
    ['agent.rename', { pane_id: 'w1:p1', name: 'bobby' }, 'agent.rename', { target: 'w1:p1', name: 'bobby' }],
    ['agent.prompt', { pane_id: 'w1:p1', text: 'status?' }, 'agent.prompt', { target: 'w1:p1', text: 'status?' }],
    ['agent.wait', { pane_id: 'w1:p1' }, 'agent.wait', { target: 'w1:p1', timeout_ms: 10000 }],
    ['agent.wait', { pane_id: 'w2:p1', timeout_ms: 500, until: ['idle', 'blocked'] }, 'agent.wait', { target: 'w2:p1', timeout_ms: 500, until: ['idle', 'blocked'] }],
    ['agent.explain', { pane_id: 'w1:p1' }, 'agent.explain', { target: 'w1:p1' }],
    ['pane.send_text', { pane_id: 'w1:p1', text: 'hello there' }, 'pane.send_text', { pane_id: 'w1:p1', text: 'hello there' }],
    ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Up', 'Enter'] }, 'pane.send_keys', { pane_id: 'w1:p1', keys: ['Up', 'Enter'] }],
  ];
  for (const [name, params, method, wire] of cases) {
    calls.length = 0;
    const r = await actions.run(name, params, {});
    assert.equal(r.ok, true, name);
    assert.equal(calls.length, 1, name);
    assert.equal(calls[0].method, method, name);
    assert.deepEqual(calls[0].params, wire, name);
  }
});

test('PA03 agent.wait gives the socket call more time than the wait itself', async () => {
  const { actions, calls } = setup();
  await actions.run('agent.wait', { pane_id: 'w1:p1', timeout_ms: 30000 });
  assert.equal(calls[0].opts.timeoutMs, 34000);
});

test('PA04 reads work disarmed and change nothing; writes do not', async () => {
  const { actions, calls } = setup({ armed: false });
  for (const [n, p] of [['pane.read', { pane_id: 'w1:p2' }], ['agent.wait', { pane_id: 'w1:p1', timeout_ms: 100 }], ['agent.explain', { pane_id: 'w1:p1' }]]) await actions.run(n, p);
  assert.equal(calls.length, 3);
  calls.length = 0;
  for (const [n, p] of [['pane.split', { pane_id: 'w1:p2', direction: 'right' }], ['pane.focus', { pane_id: 'w1:p2' }], ['pane.close', { pane_id: 'w1:p2' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'x' }],
    ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Up'] }], ['agent.prompt', { pane_id: 'w1:p1', text: 'x' }], ['agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }], ['agent.rename', { pane_id: 'w1:p1', name: 'n' }]]) {
    await assert.rejects(actions.run(n, p, { confirm: 'w1:p2' }), code('not_armed'), n);
  }
  assert.equal(calls.length, 0);
});

test('PA05 a broken armed switch is not armed for pane writes either', async () => {
  const calls = [];
  const actions = createActions({ client: { request: async (m, p) => { calls.push(m); return { type: 'ok' }; } }, getModel: MODEL, isArmed: () => { throw new Error('x'); }, paneActions: true });
  await assert.rejects(actions.run('pane.focus', { pane_id: 'w1:p1' }), code('not_armed'));
  assert.equal(calls.length, 0);
});

test('PA06 bad params: unknown names, bad ids, bad enums, bad numbers and cross-field rules are refused before any call', async () => {
  const { actions, calls } = setup();
  const bads = [
    ['pane.split', { pane_id: 'w1:p2', direction: 'left' }], ['pane.split', { pane_id: 'w1:p2' }], ['pane.split', { pane_id: 'w1:t1', direction: 'right' }], ['pane.split', { pane_id: 'w1:p2', direction: 'right', extra: 1 }],
    ['pane.rename', { pane_id: 'w1:p2' }], ['pane.rename', { pane_id: 'w1:p2', label: 'a', clear: true }], ['pane.rename', { pane_id: 'w1:p2', label: 'a‮b' }], ['pane.rename', { pane_id: 'w1:p2', label: '' }],
    ['pane.zoom', { pane_id: 'w1:p2', mode: 'maybe' }], ['pane.resize', { pane_id: 'w1:p2', direction: 'up', amount: 2 }], ['pane.resize', { pane_id: 'w1:p2', direction: 'up', amount: '0.1' }], ['pane.resize', { pane_id: 'w1:p2', direction: 'up', amount: NaN }],
    ['pane.swap', { source_pane_id: 'w1:p1' }], ['pane.swap', { source_pane_id: 'w1:p1', target_pane_id: 'w1:p2', direction: 'left' }], ['pane.swap', { source_pane_id: 'w1:p1', target_pane_id: 'w1:p1' }],
    ['pane.move', { pane_id: 'w1:p2', destination: 'tab' }], ['pane.move', { pane_id: 'w1:p2', destination: 'new_tab', tab_id: 'w1:t1' }], ['pane.move', { pane_id: 'w1:p2', destination: 'new_workspace', label: 'x' }], ['pane.move', { pane_id: 'w1:p2', destination: 'elsewhere' }],
    ['pane.read', { pane_id: 'w1:p2', source: 'recent-unwrapped' }], ['pane.read', { pane_id: 'w1:p2', lines: 0 }], ['pane.read', { pane_id: 'w1:p2', lines: 5000 }], ['pane.read', { pane_id: 'w1:p2', lines: 1.5 }],
    ['pane.send_text', { pane_id: 'w1:p1', text: '' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'a\u001bb' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'a\u0003' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'x'.repeat(4001) }], ['pane.send_text', { pane_id: 'w1:p1', text: 'a\r' }],
    ['pane.send_keys', { pane_id: 'w1:p1', keys: [] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: 'Enter' }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Ctrl-C'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['\u001b'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: Array(17).fill('a') }], ['pane.send_keys', { pane_id: 'w1:p1', keys: [5] }],
    ['agent.start', { pane_id: 'w1:p2', kind: 'rm', name: 'n' }], ['agent.start', { pane_id: 'w1:p2', kind: 'claude' }], ['agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n', args: ['--x'] }],
    ['agent.prompt', { pane_id: 'w1:p1', text: 'x', wait: true }], ['agent.wait', { pane_id: 'w1:p1', timeout_ms: 10 }], ['agent.wait', { pane_id: 'w1:p1', timeout_ms: 999999 }], ['agent.wait', { pane_id: 'w1:p1', until: [] }], ['agent.wait', { pane_id: 'w1:p1', until: ['idle', 'idle'] }], ['agent.wait', { pane_id: 'w1:p1', until: ['sleeping'] }],
  ];
  for (const [n, p] of bads) await assert.rejects(actions.run(n, p, { confirm: 'w1:p1', confirmForeign: true }), code('bad_params'), `${n} ${JSON.stringify(p).slice(0, 80)}`);
  assert.equal(calls.length, 0);
});

test('PA07 targets must be in the model; agent actions need an agent; agent.start needs a pane without one', async () => {
  const { actions, calls } = setup();
  await assert.rejects(actions.run('pane.focus', { pane_id: 'w1:p99' }), code('unknown_target'));
  await assert.rejects(actions.run('pane.move', { pane_id: 'w1:p2', destination: 'tab', tab_id: 'w1:t99' }), code('unknown_target'));
  await assert.rejects(actions.run('pane.swap', { source_pane_id: 'w1:p1', target_pane_id: 'w9:p9' }), code('unknown_target'));
  await assert.rejects(actions.run('agent.rename', { pane_id: 'w1:p2', name: 'n' }), code('unknown_target'));
  await assert.rejects(actions.run('agent.prompt', { pane_id: 'w1:p2', text: 'hi' }), code('unknown_target'));
  await assert.rejects(actions.run('agent.explain', { pane_id: 'w1:p2' }), code('unknown_target'));
  await assert.rejects(actions.run('agent.start', { pane_id: 'w1:p1', kind: 'claude', name: 'n' }, { confirm: 'w1:p1' }), code('unknown_target'));
  assert.equal(calls.length, 0);
  const none = setup({ model: null });
  await assert.rejects(none.actions.run('pane.focus', { pane_id: 'w1:p1' }), code('no_model'));
});

test('PA08 pane.close needs the typed pane id (or its name) and a second yes for panes the app did not make or that hold an agent', async () => {
  const { actions, calls } = setup();
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p2' }), code('confirm_required'));
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p2' }, { confirm: 'w1:p1' }), code('confirm_required'));
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p2' }, { confirm: true }), code('confirm_required'));
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p2' }, { confirm: 'w1:p2' }), code('foreign_confirm_required'));
  assert.equal(calls.length, 0);
  await actions.run('pane.close', { pane_id: 'w1:p2' }, { confirm: 'w1:p2', confirmForeign: true });
  assert.deepEqual(calls.map(c => [c.method, c.params]), [['pane.close', { pane_id: 'w1:p2' }]]);
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p1' }, { confirm: 'bob' }), code('foreign_confirm_required'));
});

test('PA09 a pane the app split off can be closed with only the typed id; one holding an agent still needs the second yes', async () => {
  const model = MODEL();
  const { actions, calls, state } = setup({ model, reply: m => (m === 'pane.split' ? { type: 'pane_info', pane: { pane_id: 'w1:p7' } } : { type: 'ok' }) });
  await actions.run('pane.split', { pane_id: 'w1:p2', direction: 'right' });
  state.model.workspaces[0].tabs[0].panes.push(pane('w1:p7'));
  await actions.run('pane.close', { pane_id: 'w1:p7' }, { confirm: 'w1:p7' });
  assert.equal(calls.at(-1).method, 'pane.close');
  state.model.workspaces[0].tabs[0].panes.push(pane('w1:p7', 'claude', 'new'));
  await assert.rejects(actions.run('pane.close', { pane_id: 'w1:p7' }, { confirm: 'w1:p7' }), code('foreign_confirm_required'));
});

test('PA10 describe(pane.close) says whether the pane holds a running agent and what else closes; it is read-only', () => {
  const { actions, calls } = setup({ armed: false });
  const a = actions.describe('pane.close', { pane_id: 'w1:p1' });
  assert.match(a.detail, /holds a claude agent named "bob"/); assert.deepEqual(a.willClose, { panes: 1, agents: ['bob'] });
  assert.equal(a.confirm.required, true); assert.equal(a.confirm.type, 'w1:p1');
  const b = actions.describe('pane.close', { pane_id: 'w1:p2' });
  assert.match(b.detail, /no agent; it is a plain shell/); assert.deepEqual(b.willClose, { panes: 1, agents: [] });
  const last = actions.describe('pane.close', { pane_id: 'w2:p1' });
  assert.equal(last.closesWorkspace, true); assert.match(last.detail, /closes the workspace too/);
  const tab = actions.describe('pane.close', { pane_id: 'w1:p3' });
  assert.equal(tab.closesTab, true); assert.equal(tab.closesWorkspace, false); assert.match(tab.detail, /closes the tab too/);
  assert.equal(calls.length, 0);
});

test('PA11 send_text and send_keys: a blocked agent, a shell pane, a line break, Escape and Ctrl keys all need the typed pane id', async () => {
  const { actions, calls } = setup();
  // fine without a confirm: plain text, no line break, idle agent; ordinary keys
  await actions.run('pane.send_text', { pane_id: 'w1:p1', text: 'hello' });
  await actions.run('pane.send_keys', { pane_id: 'w1:p1', keys: ['Up', 'Enter'] });
  assert.equal(calls.length, 2);
  calls.length = 0;
  for (const [n, p] of [
    ['pane.send_text', { pane_id: 'w1:p1', text: 'rm -rf x\n' }], ['pane.send_text', { pane_id: 'w1:p2', text: 'ls' }],
    ['pane.send_keys', { pane_id: 'w1:p1', keys: ['esc'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['C-c'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['ctrl+d'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Up', 'M-x'] }], ['pane.send_keys', { pane_id: 'w1:p2', keys: ['Enter'] }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['l', 's', 'Enter'] }],
  ]) {
    await assert.rejects(actions.run(n, p), code('confirm_required'), `${n} ${JSON.stringify(p)}`);
    await assert.rejects(actions.run(n, p, { confirm: 'nope' }), code('confirm_required'));
  }
  assert.equal(calls.length, 0);
  await actions.run('pane.send_keys', { pane_id: 'w1:p1', keys: ['C-c'] }, { confirm: 'w1:p1' });
  await actions.run('pane.send_keys', { pane_id: 'w1:p1', keys: ['esc'] }, { confirm: 'bob' });
  await actions.run('pane.send_text', { pane_id: 'w1:p2', text: 'ls\n' }, { confirm: 'w1:p2' });
  assert.equal(calls.length, 3);
});

test('PA12 a blocked agent is never sent to without the typed pane id, whatever the text or keys', async () => {
  const { actions, calls } = setup();
  for (const [n, p] of [['pane.send_text', { pane_id: 'w1:p3', text: 'y' }], ['pane.send_keys', { pane_id: 'w1:p3', keys: ['Enter'] }], ['pane.send_keys', { pane_id: 'w1:p3', keys: ['y'] }], ['agent.prompt', { pane_id: 'w1:p3', text: 'yes' }]]) {
    await assert.rejects(actions.run(n, p), code('blocked_confirm_required'), n);
    await assert.rejects(actions.run(n, p, { confirm: 'w1:p9' }), code('blocked_confirm_required'), n);
  }
  assert.equal(calls.length, 0);
  const d = actions.describe('agent.prompt', { pane_id: 'w1:p3', text: 'yes' });
  assert.equal(d.confirm.required, true); assert.equal(d.confirm.blocked, true); assert.match(d.confirm.reason, /waiting for an approval/);
  await actions.run('agent.prompt', { pane_id: 'w1:p3', text: 'yes' }, { confirm: 'carol' });
  assert.equal(calls.length, 1);
});

test('PA13 agent.prompt to a working or idle agent needs no confirm; the text is not echoed in describe', async () => {
  const { actions, calls } = setup();
  await actions.run('agent.prompt', { pane_id: 'w2:p1', text: 'secret words' });
  assert.equal(calls.length, 1);
  const d = actions.describe('agent.prompt', { pane_id: 'w2:p1', text: 'secret words' });
  assert.ok(!JSON.stringify(d).includes('secret words')); assert.equal(d.confirm.required, false);
});

test('PA14 agent.start always needs the typed pane id and sends only name, kind and pane_id', async () => {
  const { actions, calls } = setup();
  await assert.rejects(actions.run('agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }), code('confirm_required'));
  assert.equal(calls.length, 0);
  await actions.run('agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }, { confirm: 'w1:p2' });
  assert.deepEqual(calls[0], { method: 'agent.start', params: { name: 'n', kind: 'claude', pane_id: 'w1:p2' }, opts: undefined });
  assert.ok(AGENT_KINDS.includes('claude') && AGENT_KINDS.length === 24);
  assert.equal(actions.describe('agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }).confirm.required, true);
});

test('PA15 pane.read returns the herdr result and cuts a huge text; herdr errors become herdr_error with the code', async () => {
  const big = 'x'.repeat(250000);
  const { actions } = setup({ reply: (m, p) => (p.pane_id === 'w1:p1' ? { type: 'pane_read', read: { pane_id: p.pane_id, text: big } } : (() => { const e = new Error('boom'); e.code = 'timeout'; e.detail = 'timed out waiting for agent status'; throw e; })()) });
  const r = await actions.run('pane.read', { pane_id: 'w1:p1' });
  assert.equal(r.result.read.text.length, 100000); assert.equal(r.result.read.cut, true);
  await assert.rejects(actions.run('pane.read', { pane_id: 'w2:p1' }), e => e.code === 'herdr_error' && e.herdrCode === 'timeout');
});

test('PA16 keyInfo accepts the names herdr takes and flags the dangerous ones', () => {
  for (const k of ['Enter', 'enter', 'Tab', 'Up', 'PageDown', 'F5', 'a', '1', '/', 'space', 'Backspace']) assert.deepEqual(keyInfo(k), { danger: false }, k);
  for (const k of ['esc', 'Escape', 'ESC', 'C-c', 'ctrl+c', 'M-x', 'alt+f', 'ctrl+Up', 'C-d', 'C-z']) assert.equal(keyInfo(k)?.danger, true, k);
  for (const k of ['', 'Ctrl-C', 'bogus-key', '\u001b', '\u0003', 'ab', 'C-', 'C-ab', 'x'.repeat(40), 5, null, undefined, {}, ['a'], 'F13', ' ', '\n']) assert.equal(keyInfo(k), null, JSON.stringify(k));
});

test('PA17 a moved pane the app made stays "made by the app" under its new id; a foreign one does not become one', async () => {
  const model = MODEL();
  let n = 7;
  const { actions, calls, state } = setup({ model, reply: (m, p) => (m === 'pane.split' ? { type: 'pane_info', pane: { pane_id: `w1:p${n}` } } : m === 'pane.move' ? { type: 'pane_move', move_result: { pane: { pane_id: `w3:p${n + 10}`, tab_id: 'w3:t1', workspace_id: 'w3' } } } : { type: 'ok' }) });
  await actions.run('pane.split', { pane_id: 'w1:p2', direction: 'right' });
  state.model.workspaces[0].tabs[0].panes.push(pane('w1:p7'));
  await actions.run('pane.move', { pane_id: 'w1:p7', destination: 'new_workspace' });
  state.model.workspaces[0].tabs[0].panes.pop();
  state.model.workspaces.push({ id: 'w3', label: 'New', tabs: [{ id: 'w3:t1', label: '1', panes: [pane('w3:p17')] }] });
  await actions.run('pane.close', { pane_id: 'w3:p17' }, { confirm: 'w3:p17' });
  assert.equal(calls.at(-1).method, 'pane.close');
  n = 8;
  await actions.run('pane.move', { pane_id: 'w1:p2', destination: 'new_workspace' });
  state.model.workspaces.push({ id: 'w4', label: 'Other', tabs: [{ id: 'w4:t1', label: '1', panes: [pane('w3:p18')] }] });
  await assert.rejects(actions.run('pane.close', { pane_id: 'w3:p18' }, { confirm: 'w3:p18' }), code('foreign_confirm_required'));
});

test('PA18 describe works for every pane action while disarmed and sends nothing', () => {
  const { actions, calls } = setup({ armed: false });
  const samples = {
    'pane.split': { pane_id: 'w1:p2', direction: 'right' }, 'pane.focus': { pane_id: 'w1:p2' }, 'pane.rename': { pane_id: 'w1:p2', label: 'x' }, 'pane.zoom': { pane_id: 'w1:p2' }, 'pane.resize': { pane_id: 'w1:p2', direction: 'up' },
    'pane.swap': { source_pane_id: 'w1:p1', direction: 'right' }, 'pane.move': { pane_id: 'w1:p2', destination: 'new_tab' }, 'pane.read': { pane_id: 'w1:p2' }, 'pane.send_text': { pane_id: 'w1:p2', text: 'a' },
    'pane.send_keys': { pane_id: 'w1:p2', keys: ['esc'] }, 'agent.start': { pane_id: 'w1:p2', kind: 'claude', name: 'n' }, 'agent.rename': { pane_id: 'w1:p1', name: 'n' }, 'agent.prompt': { pane_id: 'w1:p1', text: 'x' }, 'agent.wait': { pane_id: 'w1:p1' }, 'agent.explain': { pane_id: 'w1:p1' }, 'pane.close': { pane_id: 'w1:p2' },
  };
  for (const [n, p] of Object.entries(samples)) { const d = actions.describe(n, p); assert.equal(typeof d.title, 'string', n); assert.equal(typeof d.detail, 'string', n); assert.equal(typeof d.confirm.required, 'boolean', n); }
  assert.equal(calls.length, 0);
});
