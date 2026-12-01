// N11: the pane and agent actions through the real bridge routes (/api/features, /api/action/list|describe|run). Fake herdr client, loopback port.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';
import { createArmed } from '../../core/armed.mjs';
import { createActions } from '../../core/actions.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const pane = (id, agent = null, name = null, status = 'idle') => ({ id, agent, name, status, title: null, cwd: null, focused: false });
class FakeState extends EventEmitter {
  model = { counts: { workspaces: 1 }, workspaces: [{ id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'main', paneCount: 3, panes: [pane('w1:p1', 'claude', 'bob', 'blocked'), pane('w1:p2'), pane('w1:p3', 'codex', 'cy')] }] }] };
  connected = true; error = null;
}
async function withApi(fn, { paneActions = true } = {}) {
  const state = new FakeState(); const armed = createArmed(); const calls = [];
  const client = { request: async (m, p) => { calls.push([m, p]); return { type: 'ok' }; } };
  const actions = createActions({ client, getModel: () => state.model, isArmed: armed.isArmed, paneActions });
  const b = await createBridge({ state, uiDir, session: 'api', heartbeatMs: 50, armed, actions, voiceIntervalMs: 0 });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body) => new Promise((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* plain */ } res({ status: resp.statusCode, json: j }); }); });
    r.on('error', rej); if (data !== undefined) r.write(data); r.end();
  });
  try { await fn({ get: p => call('GET', p), post: (p, body) => call('POST', p, body), armed, calls, state }); } finally { await b.close(); }
}

test('PI01 /api/features reports paneActions only when the action layer has them', async () => {
  await withApi(async s => { assert.equal((await s.get('/api/features')).json.features.paneActions, true); });
  await withApi(async s => { assert.equal((await s.get('/api/features')).json.features.paneActions, false); const l = (await s.get('/api/action/list')).json.actions; assert.ok(!l.some(a => a.group === 'pane')); }, { paneActions: false });
});

test('PI02 /api/action/list shows the pane group with needsConfirm, mayNeedConfirm and readOnly', async () => {
  await withApi(async s => {
    const l = (await s.get('/api/action/list')).json.actions; const by = Object.fromEntries(l.map(a => [a.name, a]));
    assert.equal(by['pane.close'].needsConfirm, true); assert.equal(by['agent.start'].needsConfirm, true);
    assert.equal(by['pane.send_text'].mayNeedConfirm, true); assert.equal(by['pane.read'].readOnly, true); assert.equal(by['pane.read'].needsConfirm, false);
    assert.equal(by['pane.split'].group, 'pane'); assert.equal(by['agent.prompt'].group, 'agent');
  });
});

test('PI03 a read works while disarmed; a write does not and sends nothing; arming lets it through', async () => {
  await withApi(async s => {
    assert.equal((await s.post('/api/action/run', { action: 'pane.read', params: { pane_id: 'w1:p2' } })).status, 200);
    const r = await s.post('/api/action/run', { action: 'pane.focus', params: { pane_id: 'w1:p2' } });
    assert.equal(r.status, 403); assert.equal(r.json.error.code, 'not_armed');
    assert.deepEqual(s.calls.map(c => c[0]), ['pane.read']);
    s.armed.arm(); assert.equal((await s.post('/api/action/run', { action: 'pane.focus', params: { pane_id: 'w1:p2' } })).status, 200);
  });
});

test('PI04 a blocked agent gets a 409 blocked_confirm_required; the typed pane id lets it through; describe says why', async () => {
  await withApi(async s => {
    s.armed.arm();
    const r = await s.post('/api/action/run', { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['Enter'] } });
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'blocked_confirm_required');
    assert.equal(s.calls.length, 0);
    const d = (await s.post('/api/action/describe', { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['Enter'] } })).json.description;
    assert.equal(d.confirm.required, true); assert.equal(d.confirm.blocked, true); assert.equal(d.confirm.type, 'w1:p1');
    assert.equal((await s.post('/api/action/run', { action: 'pane.send_keys', params: { pane_id: 'w1:p1', keys: ['Enter'] }, confirm: 'w1:p1' })).status, 200);
  });
});

test('PI05 closing a pane that holds an agent: describe names the agent; run needs confirm and confirmForeign', async () => {
  await withApi(async s => {
    s.armed.arm();
    const d = (await s.post('/api/action/describe', { action: 'pane.close', params: { pane_id: 'w1:p3' } })).json.description;
    assert.match(d.detail, /holds a codex agent named "cy"/); assert.deepEqual(d.willClose.agents, ['cy']);
    assert.equal((await s.post('/api/action/run', { action: 'pane.close', params: { pane_id: 'w1:p3' } })).json.error.code, 'confirm_required');
    assert.equal((await s.post('/api/action/run', { action: 'pane.close', params: { pane_id: 'w1:p3' }, confirm: 'w1:p3' })).json.error.code, 'foreign_confirm_required');
    assert.equal(s.calls.length, 0);
    assert.equal((await s.post('/api/action/run', { action: 'pane.close', params: { pane_id: 'w1:p3' }, confirm: 'w1:p3', confirmForeign: true })).status, 200);
    assert.deepEqual(s.calls, [['pane.close', { pane_id: 'w1:p3' }]]);
  });
});
