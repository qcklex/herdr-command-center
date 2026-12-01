// Tester (cc-tester), N11 over HTTP: the pane and agent actions through the real bridge (token, Origin, size, rate limit, armed switch), with a fake herdr client.
// Nothing here talks to herdr or the microphone. What must hold: a refused request never reaches the client, errors keep their typed codes and statuses, the armed switch is the only gate that opens writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';
import { createActions } from '../../core/actions.mjs';
import { createArmed } from '../../core/armed.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pane = (id, agent = null, name = null, status = null) => ({ id, agent, name, status: status ?? (agent ? 'working' : 'unknown'), title: null, cwd: null, focused: false });
const MODEL = () => ({ workspaces: [{ id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob', 'idle'), pane('w1:p2'), pane('w1:p5', 'claude', 'carl', 'blocked')] }] }] });
class FakeState extends EventEmitter { constructor(model) { super(); this.model = model; this.connected = true; this.error = null; } }

async function rig({ totalMs = 300000 } = {}) {
  const calls = []; const client = { async request(method, params, opts) { calls.push({ method, params: structuredClone(params), opts }); return { type: 'ok' }; } };
  const model = MODEL(); const armed = createArmed({ totalMs });
  const actions = createActions({ client, getModel: () => model, isArmed: armed.isArmed, paneActions: true });
  const b = await createBridge({ state: new FakeState(model), uiDir, session: 'pah', actions, armed, voiceIntervalMs: 0 });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body, { headers = {}, raw } = {}) => new Promise((res, rej) => {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const hd = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}), ...headers };
    for (const k of Object.keys(hd)) if (hd[k] === undefined) delete hd[k];
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: hd, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', x => { t += x; }); resp.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* plain */ } res({ status: resp.statusCode, text: t, json: j }); }); });
    r.on('error', rej); if (data !== undefined) r.write(data); r.end();
  });
  const post = (p, body, o) => call('POST', p, body, o); const run = (action, params, extra = {}) => post('/api/action/run', { action, params, ...extra });
  return { calls, post, run, get: (p, o) => call('GET', p, undefined, o), armed, b, stop: async () => { armed.disarm('shutdown'); await b.close(); } };
}
const withRig = async (fn, o) => { const r = await rig(o); try { await fn(r); } finally { await r.stop(); } };

test('PH01 disarmed: every writing pane action answers 403 not_armed and reaches nothing; the read only ones work; describe works', () => withRig(async r => {
  for (const [a, p] of [['pane.send_text', { pane_id: 'w1:p1', text: 'x' }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Up'] }], ['pane.close', { pane_id: 'w1:p2' }], ['pane.split', { pane_id: 'w1:p2', direction: 'right' }], ['agent.rename', { pane_id: 'w1:p1', name: 'n' }], ['agent.prompt', { pane_id: 'w1:p1', text: 'x' }], ['agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }]]) {
    const x = await r.run(a, p, { confirm: p.pane_id, confirmForeign: true }); assert.equal(x.status, 403, a); assert.equal(x.json.error.code, 'not_armed');
  }
  assert.equal(r.calls.length, 0);
  assert.equal((await r.run('pane.read', { pane_id: 'w1:p2' })).status, 200); assert.equal((await r.run('agent.explain', { pane_id: 'w1:p1' })).status, 200);
  assert.equal((await r.post('/api/action/describe', { action: 'pane.close', params: { pane_id: 'w1:p1' } })).status, 200);
  assert.equal(r.calls.every(c => ['pane.read', 'agent.explain'].includes(c.method)), true);
}));

test('PH02 armed: the typed confirm and the foreign confirm have exact types over HTTP; anything else is a 400 before the action layer runs, and nothing is sent', () => withRig(async r => {
  assert.equal((await r.post('/api/armed', { armed: true })).status, 200);
  let n = 0; const pace = async () => { if (++n % 10 === 0) await sleep(1100); };       // the bridge limits writes per second (see PH05); stay under it so every answer is the real one
  for (const extra of [{ confirm: 5 }, { confirm: ['w1:p1'] }, { confirm: 'x'.repeat(201) }, { confirm: {} }, { confirmForeign: 'true' }, { confirmForeign: 1 }, { confirmForeign: null }, { confirmForeign: [] }, { confirmGroup: 5 }, { confirmGroup: 'g'.repeat(41) }]) {
    await pace(); const x = await r.run('pane.close', { pane_id: 'w1:p1' }, extra); assert.equal(x.status, 400, JSON.stringify(extra)); assert.equal(x.json.error.code, 'bad_params');
  }
  for (const body of [{ action: ['pane.close'], params: { pane_id: 'w1:p1' } }, { action: 5 }, { params: { pane_id: 'w1:p1' } }, { action: 'pane.close', params: [] }, { action: 'pane.close', params: 'w1:p1' }, { action: 'pane.close', params: null }, { action: 'Pane.Close', params: { pane_id: 'w1:p1' } }, { action: 'pane.close ', params: { pane_id: 'w1:p1' } }, { action: '__proto__' }, { action: 'constructor' }])
  { await pace(); const x = await r.post('/api/action/run', body); assert.ok([400].includes(x.status), `${JSON.stringify(body)} ${x.status}`); }
  assert.equal(r.calls.length, 0);
  await sleep(1100); const x = await r.run('pane.close', { pane_id: 'w1:p1' }, { confirm: 'w1:p1' }); assert.equal(x.status, 409); assert.equal(x.json.error.code, 'foreign_confirm_required');
  const y = await r.run('pane.send_text', { pane_id: 'w1:p5', text: 'y' }, {}); assert.equal(y.status, 409); assert.equal(y.json.error.code, 'blocked_confirm_required');
  assert.equal(r.calls.length, 0);
  assert.equal((await r.run('pane.send_text', { pane_id: 'w1:p5', text: 'y' }, { confirm: 'w1:p5' })).status, 200); assert.equal(r.calls.length, 1);
}));

test('PH03 the same rules as every other write: no token, a foreign Origin, text/plain, a GET and a 1 MB body never reach the action layer', () => withRig(async r => {
  await r.post('/api/armed', { armed: true }); const good = { action: 'pane.send_text', params: { pane_id: 'w1:p1', text: 'hi' } };
  assert.equal((await r.post('/api/action/run', good, { headers: { cookie: undefined } })).status, 401);
  assert.equal((await r.post('/api/action/run', good, { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await r.post('/api/action/run', good, { headers: { origin: undefined, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await r.post('/api/action/run', good, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await r.get('/api/action/run')).status, 405);
  assert.equal((await r.post('/api/action/run', undefined, { raw: JSON.stringify({ action: 'pane.send_text', params: { pane_id: 'w1:p1', text: 'x'.repeat(1_000_000) } }) })).status, 413);
  assert.equal(r.calls.length, 0);
  assert.equal((await r.post('/api/action/run', good)).status, 200); assert.equal(r.calls.length, 1);
}));

test('PH04 hostile text over HTTP: control characters, bidi, a 4001 character text and a nested object are 400 and never typed; a text with unicode letters and emoji goes through whole', () => withRig(async r => {
  await r.post('/api/armed', { armed: true });
  for (const text of ['\u0003', 'a\u001b[31m', 'a‮b', 'x'.repeat(4001), { a: 1 }, ['a'], 5, null, '']) { const x = await r.run('pane.send_text', { pane_id: 'w1:p1', text }); assert.equal(x.status, 400, JSON.stringify(text)?.slice(0, 30)); }
  assert.equal(r.calls.length, 0);
  const t = 'héllo wörld ✓ 日本語 🙂'; assert.equal((await r.run('pane.send_text', { pane_id: 'w1:p1', text: t })).status, 200); assert.equal(r.calls[0].params.text, t);
}));

test('PH05 a burst of 300 writes over HTTP: the bridge answers every one (200, 409 or 429), never crashes, and what reached the client is only what was accepted; the armed switch is still on afterwards', () => withRig(async r => {
  await r.post('/api/armed', { armed: true });
  const rs = await Promise.all(Array.from({ length: 300 }, (_, i) => r.run('pane.send_text', { pane_id: 'w1:p1', text: `n${i}` })));
  const by = {}; for (const x of rs) by[x.status] = (by[x.status] ?? 0) + 1; console.log(`# 300 parallel writes: ${JSON.stringify(by)}; ${r.calls.length} reached the client`);
  assert.ok(rs.every(x => [200, 429].includes(x.status)), JSON.stringify(by)); assert.equal(r.calls.length, by[200] ?? 0);
  assert.equal(new Set(r.calls.map(c => c.params.text)).size, r.calls.length, 'a text was sent twice');
  await sleep(1100); assert.equal((await r.get('/api/armed')).json.armed.armed, true);
}));

test('PH06 the armed switch running out between two HTTP calls: the first goes, the second is 403, a write does not extend it, and describe still works', () => withRig(async r => {
  await r.post('/api/armed', { armed: true });
  assert.equal((await r.run('pane.send_text', { pane_id: 'w1:p1', text: 'one' })).status, 200);
  await sleep(450);
  assert.equal((await r.run('pane.send_text', { pane_id: 'w1:p1', text: 'two' })).status, 200, 'still armed at 0.45 s of 0.6 s');
  await sleep(300);
  const x = await r.run('pane.send_text', { pane_id: 'w1:p1', text: 'three' }); assert.equal(x.status, 403, 'a write extended the switch'); assert.equal(x.json.error.code, 'not_armed');
  assert.equal(r.calls.map(c => c.params.text).join(), 'one,two');
  assert.equal((await r.post('/api/action/describe', { action: 'pane.close', params: { pane_id: 'w1:p1' } })).status, 200);
}, { totalMs: 600 }));

test('PH07 the list and the features say what is on: pane actions are listed with their params, read only ones are marked, and nothing in the list names a way around the confirm', () => withRig(async r => {
  const l = (await r.get('/api/action/list')).json.actions; const f = (await r.get('/api/features')).json.features;
  assert.equal(f.paneActions, true);
  for (const n of ['pane.read', 'agent.wait', 'agent.explain']) assert.equal(l.find(a => a.name === n).readOnly, true, n);
  for (const n of ['pane.send_text', 'pane.send_keys', 'pane.close', 'agent.start', 'agent.prompt']) assert.equal(l.find(a => a.name === n).readOnly, false, n);
  assert.equal(l.find(a => a.name === 'pane.close').needsConfirm, true); assert.equal(l.find(a => a.name === 'agent.start').needsConfirm, true); assert.equal(l.find(a => a.name === 'pane.send_text').mayNeedConfirm, true);
  assert.ok(!JSON.stringify(l).match(/force|skip|bypass|yes_to_all|noConfirm/i));
}));
