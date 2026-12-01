import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnedGuard, GuardError, assertIsolatedSocket } from '../harness/owned_guard.mjs';

const fake = () => {
  const sent = [];
  return { sent, request: async (m, p) => {
    sent.push([m, p]);
    if (m === 'workspace.create') return { type: 'workspace_created', workspace: { workspace_id: 'w7' }, tab: { tab_id: 'w7:t1', workspace_id: 'w7' }, root_pane: { pane_id: 'w7:p1' } };
    if (m === 'tab.create') return { tab: { tab_id: 'w7:t2' }, root_pane: { pane_id: 'w7:p2' } };
    if (m === 'pane.split') return { pane: { pane_id: 'w7:p3' } };
    return { type: 'ok' };
  } };
};

test('things the test created can be changed; their new children become owned too', async () => {
  const c = fake(), g = new OwnedGuard(c);
  await g.request('workspace.create', { label: 'x' });
  await g.request('tab.create', { workspace_id: 'w7', label: 'b' });
  await g.request('pane.split', { target_pane_id: 'w7:p2', direction: 'right' });
  await g.request('pane.send_text', { pane_id: 'w7:p3', text: 'hi' });
  await g.request('pane.close', { pane_id: 'w7:p3' });
  await g.request('workspace.close', { workspace_id: 'w7' });
  assert.equal(c.sent.length, 6);
});

test('anything not created by the test is refused before it reaches the socket, for every id-bearing parameter', async () => {
  const c = fake(), g = new OwnedGuard(c);
  await g.request('workspace.create', {});
  const cases = [['pane.close', { pane_id: 'w1:p1' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'x' }], ['tab.close', { tab_id: 'w1:t1' }], ['workspace.close', { workspace_id: 'w1' }],
    ['workspace.rename', { workspace_id: 'w2', label: 'x' }], ['tab.create', { workspace_id: 'w1' }], ['pane.split', { target_pane_id: 'w1:p1' }], ['agent.prompt', { target: 'someone-elses-agent', text: 'x' }],
    ['agent.rename', { target: 'w1:p1', name: 'mine' }], ['pane.report_agent', { pane_id: 'w3:p9', state: 'working' }]];
  const before = c.sent.length;
  for (const [m, p] of cases) await assert.rejects(g.request(m, p), e => e instanceof GuardError && /not created by this test/.test(e.message), m);
  assert.equal(c.sent.length, before, 'nothing was sent');
  assert.equal(g.refused.length, cases.length);
});

test('read-only calls are allowed on anything', async () => {
  const c = fake(), g = new OwnedGuard(c);
  for (const [m, p] of [['pane.read', { pane_id: 'w1:p1' }], ['pane.get', { pane_id: 'w1:p1' }], ['agent.get', { target: 'x' }], ['tab.list', { workspace_id: 'w1' }], ['session.snapshot', {}], ['ping', {}]]) await g.request(m, p);
  assert.equal(c.sent.length, 6);
});

test('adopt() makes a foreign id usable on purpose; a renamed own agent keeps working by name', async () => {
  const c = fake(), g = new OwnedGuard(c);
  await assert.rejects(g.request('pane.close', { pane_id: 'w9:p1' }), GuardError);
  g.adopt('w9:p1'); await g.request('pane.close', { pane_id: 'w9:p1' });
  await g.request('workspace.create', {}); await g.request('agent.rename', { target: 'w7:p1', name: 'mine' });
  await g.request('agent.prompt', { target: 'mine', text: 'hi' });
});

test('assertIsolatedSocket accepts only /private/tmp/cc-iso.* sockets', () => {
  assert.doesNotThrow(() => assertIsolatedSocket('/private/tmp/cc-iso.AbC123/c/herdr/herdr.sock'));
  for (const bad of ['/Users/me/.config/herdr/herdr.sock', '/Users/me/.config/herdr/sessions/x/herdr.sock', '/tmp/herdr.sock', '/private/tmp/cc-iso.x/../../Users/me/.config/herdr/herdr.sock', '/private/tmp/other/herdr.sock', 'herdr.sock']) assert.throws(() => assertIsolatedSocket(bad), GuardError, bad);
});
