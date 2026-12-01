// Dividers and hidden spaces: core/view.mjs (pure), /api/view and the filtered /api/state in the bridge, and source checks on the Spaces panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createBridge } from '../../core/server.mjs';
import { isDivider, cleanView, changeView, applyView, DEFAULT_VIEW } from '../../core/view.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pane = (id, status, agent = 'claude') => ({ id, status, agent, name: id });
const ws = (id, label, panes = []) => ({ id, label, number: 1, status: 'idle', focused: false, paneCount: panes.length, tabCount: 1, worktree: null, tabs: [{ id: id + 't', label: 'main', number: 1, status: 'idle', focused: false, paneCount: panes.length, panes }] });
const MODEL = () => ({ version: '0.9.3', counts: { workspaces: 4, tabs: 4, panes: 3, agents: 3, byStatus: { working: 2, blocked: 1 } }, workspaces: [ws('w1', 'Growth', [pane('p1', 'working'), pane('p2', 'blocked')]), ws('w2', '----------'), ws('w3', 'Scratch', [pane('p3', 'working')]), ws('w4', '=====')] });
class FakeState extends EventEmitter { model = MODEL(); connected = true; error = null; }

test('V01 isDivider: lines of dashes and friends are dividers, real names are not', () => {
  for (const n of ['---', '----------', '— — —', '=====', '___', '. . .', '***', '~~~']) assert.equal(isDivider(n), true, n);
  for (const n of ['Growth', 'a---b', '--', '', null, undefined, '- notes -', 'Q4 --- plan']) assert.equal(isDivider(n), false, String(n));
});

test('V02 default view leaves dividers out, keeps the rest, and recounts', () => {
  const m = applyView(MODEL(), DEFAULT_VIEW);
  assert.deepEqual(m.workspaces.map(w => w.id), ['w1', 'w3']);
  assert.deepEqual(m.hidden.map(h => [h.id, h.why]), [['w2', 'divider'], ['w4', 'divider']]);
  assert.equal(m.counts.workspaces, 2); assert.equal(m.counts.tabs, 2); assert.equal(m.counts.panes, 3); assert.equal(m.counts.agents, 3);
  assert.deepEqual(m.counts.byStatus, { working: 2, blocked: 1 });
});

test('V03 showDividers brings them back; hidden names go; Show again undoes it', () => {
  assert.equal(applyView(MODEL(), { showDividers: true }).workspaces.length, 4);
  let v = changeView(DEFAULT_VIEW, { hide: 'Scratch' });
  let m = applyView(MODEL(), v);
  assert.deepEqual(m.workspaces.map(w => w.id), ['w1']);
  assert.equal(m.hidden.find(h => h.id === 'w3').why, 'hidden');
  assert.equal(m.counts.agents, 2);
  v = changeView(v, { show: 'Scratch' });
  assert.deepEqual(applyView(MODEL(), v).workspaces.map(w => w.id), ['w1', 'w3']);
});

test('V04 the input is never mutated, and bad views fall back to the default', () => {
  const m = MODEL(), before = JSON.stringify(m);
  applyView(m, { hiddenSpaces: ['Growth'] });
  assert.equal(JSON.stringify(m), before);
  assert.deepEqual(cleanView('nope'), { showDividers: false, hiddenSpaces: [] });
  assert.deepEqual(cleanView({ showDividers: 'yes', hiddenSpaces: [1, null, ' A ', 'A', ''] }), { showDividers: false, hiddenSpaces: ['A'] });
  assert.equal(cleanView({ hiddenSpaces: Array.from({ length: 500 }, (_, i) => 'n' + i) }).hiddenSpaces.length, 200);
  assert.equal(applyView(null, DEFAULT_VIEW), null);
  assert.deepEqual(changeView(DEFAULT_VIEW, { hide: '   ' }).hiddenSpaces, []);
});

function call(b, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { 'x-cc-token': b.token, ...(data !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...(method === 'POST' && { origin: `http://127.0.0.1:${b.port}` }) };
    const req = http.request({ host: '127.0.0.1', port: b.port, path: method === 'GET' ? `${p}?t=${b.token}` : p, method, headers }, res => { let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, json: j }); }); });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
}

test('V05 bridge: /api/state is filtered, /api/view changes it, and the change is pushed to the page', async () => {
  let v = { ...DEFAULT_VIEW, hiddenSpaces: [] };
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), view: { get: () => v, set: n => { v = n; } } });
  try {
    let s = await call(b, 'GET', '/api/state');
    assert.deepEqual(s.json.model.workspaces.map(w => w.id), ['w1', 'w3']);
    assert.equal(s.json.model.counts.workspaces, 2);
    const info = await call(b, 'GET', '/api/view');
    assert.equal(info.json.supported, true); assert.equal(info.json.view.showDividers, false); assert.equal(info.json.hidden.length, 2);
    let r = await call(b, 'POST', '/api/view', { showDividers: true });
    assert.equal(r.status, 200); assert.equal(r.json.view.showDividers, true);
    assert.equal((await call(b, 'GET', '/api/state')).json.model.workspaces.length, 4);
    r = await call(b, 'POST', '/api/view', { showDividers: false, hide: 'Growth' });
    assert.deepEqual((await call(b, 'GET', '/api/state')).json.model.workspaces.map(w => w.id), ['w3']);
    assert.deepEqual(r.json.hidden.filter(h => h.why === 'hidden').map(h => h.label), ['Growth']);
    r = await call(b, 'POST', '/api/view', { show: 'Growth' });
    assert.deepEqual((await call(b, 'GET', '/api/state')).json.model.workspaces.map(w => w.id), ['w1', 'w3']);
    assert.equal((await call(b, 'POST', '/api/view', { showDividers: 'yes' })).status, 400);
    assert.equal((await call(b, 'POST', '/api/view', { hide: 5 })).status, 400);
    assert.equal((await call(b, 'POST', '/api/view', { hide: 'x'.repeat(81) })).status, 400);
  } finally { await b.close(); }
});

test('V06 bridge: no view option means nothing is filtered (tests, smoke) and changing it is a plain error', async () => {
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui') });
  try {
    assert.equal((await call(b, 'GET', '/api/state')).json.model.workspaces.length, 4);
    const g = await call(b, 'GET', '/api/view'); assert.equal(g.json.supported, false);
    const r = await call(b, 'POST', '/api/view', { showDividers: true }); assert.equal(r.json.ok, false); assert.notEqual(r.status, 200);
  } finally { await b.close(); }
});

test('V07 the live /events state frame is filtered too', async () => {
  let v = { ...DEFAULT_VIEW };
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), view: { get: () => v, set: n => { v = n; } } });
  try {
    const text = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: b.port, path: `/events?t=${b.token}`, headers: { 'x-cc-token': b.token } }, res => { let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; if (s.includes('\n\n')) { req.destroy(); resolve(s); } }); });
      req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); }); req.end();
    });
    const data = JSON.parse(text.split('\n').find(l => l.startsWith('data: ')).slice(6));
    assert.deepEqual(data.model.workspaces.map(w => w.id), ['w1', 'w3']);
  } finally { await b.close(); }
});

test('V08 the Spaces panel and Electron main use the view and keep textContent-only', () => {
  const ui = fs.readFileSync(path.join(root, 'ui/spaces.js'), 'utf8');
  assert.match(ui, /\/api\/view/); assert.match(ui, /Show dividers/); assert.match(ui, /Show again/); assert.match(ui, /Hide from Command Center/);
  assert.doesNotMatch(ui, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
  const main = fs.readFileSync(path.join(root, 'electron/main.mjs'), 'utf8');
  assert.match(main, /applyView/); assert.match(main, /view: \{ get:/);
  const build = fs.readFileSync(path.join(root, 'tools/build_app.mjs'), 'utf8');
  assert.match(build, /designated => identifier/);
});
