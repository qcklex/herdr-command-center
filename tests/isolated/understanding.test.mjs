import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr, waitFor } from '../harness/isolated_herdr.mjs';
import { ensureBuilt } from '../harness/cc_listen.mjs';
import { startApp } from '../../core/app.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
let h, app, orchestrator, worker;

before(async () => {
  if (!ON) return;
  await ensureBuilt();
  h = await new IsolatedHerdr().start();
  const a = await h.workspace('Hub'); orchestrator = a.root_pane.pane_id; await h.stubAgent(orchestrator, 'spaces-orchestrator');
  const b = await h.workspace('Growth'); worker = b.root_pane.pane_id; await h.stubAgent(worker, 'growth-lead');
  app = await startApp({ client: h.client, port: 0, allowStub: true, dispatch: { secretary: { target: orchestrator }, pollMs: 150, seenGraceMs: 5000, askWaitMs: 20000 } });
  await waitFor(() => ['spaces-orchestrator', 'growth-lead'].every(n => JSON.stringify(app.state.model).includes(`"name":"${n}"`)), { timeout: 15000, what: 'agent names in the model' });
});
after(async () => { try { await app?.stop(); } catch { /* ignore */ } if (h) await h.stop(); });

const read = async pane => (await h.client.request('agent.read', { target: pane, source: 'recent_unwrapped', lines: 200 })).read.text;
async function say(text, opts = {}) {
  assert.equal(app.voice.submitText(text, { kind: 'ask', sendNow: true, ...opts }), true);
  const id = app.voice.snapshot().id;
  await waitFor(() => { const c = app.commands.get(id); return c && ['done', 'not_done'].includes(c.status) ? c : null; }, { timeout: 25000, every: 100, what: `command ${id} to finish; is ${app.commands.get(id)?.status}` });
  return app.commands.get(id);
}

t('UI01 with understanding on (the app default), a plain command goes to the Spaces Orchestrator in an envelope and never straight to another agent', async () => {
  const c = await say('what is the growth lead doing tokA1');
  assert.equal(c.status, 'done', c.reason ?? '');
  const hub = await read(orchestrator);
  assert.match(hub, /From the user via Command Center #\d+/);
  assert.match(hub, /tokA1/);
  assert.doesNotMatch(await read(worker), /tokA1/);
});

t('UI02 a command with an explicit target still goes through the Spaces Orchestrator, which is told the destination', async () => {
  const c = await say('summarise the week tokB2', { target: { scope: 'pane', pane_id: worker } });
  assert.equal(c.status, 'done', c.reason ?? '');
  const hub = await read(orchestrator);
  assert.match(hub, /tokB2/);
  assert.match(hub, /growth-lead|Growth/);
  assert.doesNotMatch(await read(worker), /tokB2/);
});

t('UI03 when the Spaces Orchestrator is blocked, nothing is sent anywhere', async () => {
  await h.client.request('pane.report_agent', { pane_id: orchestrator, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  await waitFor(async () => (await h.client.request('agent.get', { target: orchestrator })).agent.agent_status === 'blocked', { what: 'blocked' });
  const c = await say('carry on with the plan tokC3');
  assert.equal(c.status, 'not_done');
  assert.match(c.reason, /blocked/i);
  assert.doesNotMatch(await read(worker), /tokC3/);
});
