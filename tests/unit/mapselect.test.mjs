// A space selected on the map: its orchestrator gets what the user says or types. The selection module, its routes, the page part and the send hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createMapSelect, SELECT_TTL_MS, SelectError } from '../../core/mapselect.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const uiDir = path.join(root, 'ui');
const pane = (id, name) => ({ id, agent: 'claude', name, status: 'idle' });
const MODEL = { workspaces: [
  { id: 'w1', label: 'Growth', tabs: [{ id: 'w1:t1', label: 'Captions', panes: [pane('w1:p1', 'growth-lead'), pane('w1:p2', 'web-writer')] }] },
  { id: 'w2', label: 'Finance', tabs: [{ id: 'w2:t1', label: 'Books', panes: [pane('w2:p1', 'ledger'), pane('w2:p2', 'auditor')] }] },
  { id: 'w3', label: 'Solo', tabs: [{ id: 'w3:t1', label: 'Main', panes: [pane('w3:p1', 'only-one')] }] },
  { id: 'w4', label: 'Two leads', tabs: [{ id: 'w4:t1', label: 'Main', panes: [pane('w4:p1', 'chief'), pane('w4:p2', 'orchestrator')] }] },
  { id: 'w5', label: 'Empty', tabs: [{ id: 'w5:t1', label: 'Main', panes: [{ id: 'w5:p1', agent: null, name: null, status: 'unknown' }] }] },
] };

test('MS01 a selected space resolves to its lead; one agent is the lead by itself; no lead or two leads is said plainly', () => {
  const m = createMapSelect({ getModel: () => MODEL });
  assert.equal(m.target(), null); assert.equal(m.describe(), null);
  m.set({ workspace_id: 'w1' });
  assert.deepEqual(m.target(), { scope: 'workspace', workspace_id: 'w1', label: 'Growth › growth-lead' });
  let d = m.describe(); assert.equal(d.ok, true); assert.equal(d.space, 'Growth'); assert.equal(d.orchestrator.name, 'growth-lead'); assert.equal(d.orchestrator.pane_id, 'w1:p1'); assert.equal(d.orchestrator.tab, 'Captions');
  m.set({ workspace_id: 'w3' }); d = m.describe(); assert.equal(d.ok, true); assert.equal(d.orchestrator.name, 'only-one');
  m.set({ workspace_id: 'w2' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /2 agents and no lead/); assert.match(d.note, /asked which one/);
  m.set({ workspace_id: 'w4' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /more than one lead/);
  m.set({ workspace_id: 'w5' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /no agent/);
  m.set({ workspace_id: 'w9' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /not there any more/);
  m.set(null); assert.equal(m.target(), null);
});

test('MS02 the selection lapses after ten minutes; a bad id is refused; space names are plain text', () => {
  let t = 0; const m = createMapSelect({ getModel: () => ({ workspaces: [{ id: 'w1', label: 'Grow‮th\u0007', tabs: [{ id: 'w1:t1', label: 'T', panes: [pane('w1:p1', 'lead')] }] }] }), now: () => t });
  m.set({ workspace_id: 'w1' }); assert.ok(m.target()); assert.ok(!/[‮\u0007]/.test(m.describe().space));
  t += SELECT_TTL_MS + 1; assert.equal(m.target(), null); assert.equal(m.describe(), null);
  for (const bad of [{}, { workspace_id: 5 }, { workspace_id: 'x1' }, { workspace_id: 'w1; rm' }, { workspace_id: '' }, { workspace_id: 'w' + 'a'.repeat(40) }]) assert.throws(() => m.set(bad), SelectError, JSON.stringify(bad));
});

class FakeState extends EventEmitter { model = MODEL; connected = true; error = null; }
async function withApi(fn, { mapSelect } = {}) {
  const state = new FakeState();
  const b = await createBridge({ state, uiDir, session: 'api', heartbeatMs: 50, voiceIntervalMs: 0, ...(mapSelect && { mapSelect }) });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body) => new Promise((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { /* not json */ } res({ status: resp.statusCode, json }); }); });
    r.on('error', rej); if (data !== undefined) r.write(data); r.end();
  });
  try { await fn({ get: p => call('GET', p), post: (p, body) => call('POST', p, body) }); } finally { await b.close(); }
}

test('MS03 routes: POST /api/map/target selects and clears; GET says who gets the words; bad input is 400; a build without it is 501', async () => {
  const m = createMapSelect({ getModel: () => MODEL });
  await withApi(async s => {
    assert.equal((await s.get('/api/features')).json.features.mapTarget, true);
    assert.equal((await s.get('/api/map/target')).json.target, null);
    const r = await s.post('/api/map/target', { workspace_id: 'w1' });
    assert.equal(r.status, 200); assert.equal(r.json.target.orchestrator.name, 'growth-lead'); assert.deepEqual(m.target(), { scope: 'workspace', workspace_id: 'w1', label: 'Growth › growth-lead' });
    assert.equal((await s.get('/api/map/target')).json.target.space, 'Growth');
    for (const body of [{ workspace_id: 'nope' }, { workspace_id: 7 }, { workspace_id: ['w1'] }]) assert.equal((await s.post('/api/map/target', body)).status, 400, JSON.stringify(body));
    assert.equal((await s.post('/api/map/target', { workspace_id: null })).status, 200); assert.equal(m.target(), null);
  }, { mapSelect: m });
  await withApi(async s => {
    assert.equal((await s.get('/api/features')).json.features.mapTarget, false);
    assert.equal((await s.get('/api/map/target')).json.enabled, false);
    assert.equal((await s.post('/api/map/target', { workspace_id: 'w1' })).status, 501);
  });
});

test('MS04 the send hook gives the selected space as the target unless the user chose another one himself; the page part shows who gets the words', () => {
  const app = fs.readFileSync(path.join(root, 'core/app.mjs'), 'utf8');
  assert.match(app, /const picked = \(own && own\.scope !== 'any' \? own : null\) \?\? chosenTarget\?\.target\(\) \?\? mapSelect\?\.target\(\);/); assert.match(app, /if \(picked\) routed = \{ \.\.\.cmd, target: picked \}/); assert.match(app, /dispatcher\?\.send\(routed\)/);
  const sel = fs.readFileSync(path.join(uiDir, 'selection.js'), 'utf8'), map = fs.readFileSync(path.join(uiDir, 'map.js'), 'utf8');
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(sel));
  assert.match(sel, /\/api\/map\/target/); assert.match(sel, /not to the Spaces Orchestrator|Not to the Spaces Orchestrator/); assert.match(sel, /cc-map-select/);
  assert.match(map, /space_id: sel && sel\.kind === 'Space'/); assert.match(map, /cc-map-clear/);
  assert.match(fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), /<script src="\/selection\.js"><\/script>/);
});

test('MS05 a selected tab goes to that tab\'s orchestrator and a selected agent to that agent; one id at a time; bad ids refused; vanished ones said plainly', async () => {
  const m = createMapSelect({ getModel: () => MODEL });
  m.set({ tab_id: 'w1:t1' }); let d = m.describe(); assert.equal(d.scope, 'tab'); assert.equal(d.ok, true); assert.equal(d.orchestrator.name, 'growth-lead'); assert.equal(d.orchestrator.tab, 'Captions'); assert.equal(d.space, 'Growth');
  assert.deepEqual(m.target(), { scope: 'tab', tab_id: 'w1:t1', label: 'Growth › growth-lead' });
  m.set({ pane_id: 'w1:p2' }); d = m.describe(); assert.equal(d.scope, 'pane'); assert.equal(d.orchestrator.name, 'web-writer'); assert.equal(d.how, 'explicit');
  assert.deepEqual(m.target(), { scope: 'pane', pane_id: 'w1:p2', label: 'Growth › web-writer' });
  m.set({ tab_id: 'w2:t1' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /asked which one/);
  m.set({ tab_id: 'w9:t9' }); d = m.describe(); assert.equal(d.ok, false); assert.match(d.note, /not there any more/); m.set({ pane_id: 'w9:p9' }); assert.match(m.describe().note, /not there any more/);
  for (const bad of [{ tab_id: 'x' }, { pane_id: 'w1:p1; rm' }, { tab_id: 'w1:t1', pane_id: 'w1:p1' }, { tab_id: 5 }, {}]) assert.throws(() => m.set(bad), SelectError, JSON.stringify(bad));
  class S extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
  const mm = createMapSelect({ getModel: () => MODEL });
  const b = await createBridge({ state: new S(), uiDir, session: 'api', heartbeatMs: 50, voiceIntervalMs: 0, mapSelect: mm }); const cookie = `cc_token_${b.port}=${b.token}`;
  const post = body => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: b.port, path: '/api/map/target', method: 'POST', agent: false, headers: { host: `127.0.0.1:${b.port}`, cookie, origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } }, resp => { let t = ''; resp.on('data', x => { t += x; }); resp.on('end', () => res({ status: resp.statusCode, json: JSON.parse(t) })); }); r.on('error', rej); r.end(JSON.stringify(body)); });
  try {
    const r = await post({ tab_id: 'w1:t1' }); assert.equal(r.status, 200); assert.equal(r.json.target.scope, 'tab'); assert.equal(r.json.target.orchestrator.name, 'growth-lead');
    assert.equal((await post({ pane_id: 'w1:p2' })).json.target.orchestrator.name, 'web-writer');
    assert.equal((await post({ tab_id: 'w1:t1', pane_id: 'w1:p1' })).status, 400); assert.equal((await post({ tab_id: 'nope' })).status, 400);
    assert.equal((await post({})).json.target, null);
  } finally { await b.close(); }
  const sel = fs.readFileSync(path.join(uiDir, 'selection.js'), 'utf8'), map = fs.readFileSync(path.join(uiDir, 'map.js'), 'utf8');
  assert.match(map, /tab_id: sel && sel\.kind === 'Tab' \? sel\.id : null/); assert.match(sel, /kind === 'Tab'/); assert.match(sel, /kind === 'Agent'/); assert.ok(!/Secretary/.test(sel.split('cc-map-select')[1]), 'the Spaces Orchestrator node is not a special destination');
});
