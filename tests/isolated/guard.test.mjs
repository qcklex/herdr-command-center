// The harness guard against a real throwaway herdr: a pane the test did not create is refused and left alone.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr } from '../harness/isolated_herdr.mjs';
import { GuardError } from '../harness/owned_guard.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);
let h;
before(async () => { if (ON) h = await new IsolatedHerdr().start(); });
after(async () => { if (h) await h.stop(); });

t('G01 h.safe changes what the test made, and refuses (without sending) a pane made behind its back', async () => {
  const mine = await h.workspace('mine');
  const foreign = await h.client.request('workspace.create', { label: 'not-mine' });   // raw client: the guard never saw it
  await h.safe.request('pane.send_text', { pane_id: mine.root_pane.pane_id, text: 'echo ok\n' });
  await assert.rejects(h.safe.request('pane.close', { pane_id: foreign.root_pane.pane_id }), GuardError);
  await assert.rejects(h.safe.request('workspace.rename', { workspace_id: foreign.workspace.workspace_id, label: 'hijacked' }), GuardError);
  await assert.rejects(h.safe.request('tab.create', { workspace_id: foreign.workspace.workspace_id }), GuardError);
  const snap = await h.client.snapshot();
  const w = snap.workspaces.find(x => x.workspace_id === foreign.workspace.workspace_id);
  assert.equal(w.label, 'not-mine'); assert.equal(w.tab_count, 1);
  assert.ok(snap.panes.some(p => p.pane_id === foreign.root_pane.pane_id), 'foreign pane still exists');
  h.safe.adopt(foreign.workspace.workspace_id);
  assert.equal((await h.safe.request('workspace.rename', { workspace_id: foreign.workspace.workspace_id, label: 'adopted' })).workspace.label, 'adopted');
});

t('G02 the harness itself only ever talks to a /private/tmp/cc-iso.* socket', () => {
  assert.match(h.socket, /^\/private\/tmp\/cc-iso\.[^/]+\/c\/herdr\/herdr\.sock$/);
});
