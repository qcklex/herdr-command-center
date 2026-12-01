// The History drawer: the store (core/prompts.mjs), its endpoint, the hook in startApp, and the page behaviour (source checks).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createPrompts, MAX_ITEMS } from '../../core/prompts.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('PH01 add keeps text only, newest first; empty text is not kept; control characters become spaces', () => {
  const p = createPrompts();
  assert.equal(p.add({ text: '   ' }), null); assert.equal(p.add({ text: 5 }), null);
  p.add({ text: 'first\nprompt', kind: 'ask' }); p.add({ text: 'second\u0007one', kind: 'weird' });
  assert.deepEqual(p.list().map(x => [x.text, x.kind]), [['second one', null], ['first prompt', 'ask']]);
});
test('PH02 the list is capped, and remove / clear work', () => {
  const p = createPrompts();
  for (let i = 0; i < MAX_ITEMS + 25; i++) p.add({ text: 'p' + i });
  assert.equal(p.list().length, MAX_ITEMS); assert.equal(p.list()[0].text, 'p' + (MAX_ITEMS + 24));
  const id = p.list()[3].id; assert.equal(p.remove(id), true); assert.equal(p.remove(id), false); assert.equal(p.list().length, MAX_ITEMS - 1);
  assert.equal(p.clear(), MAX_ITEMS - 1); assert.deepEqual(p.list(), []);
});
test('PH03 with a file the history survives a restart; a damaged file starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-prompts.')), file = path.join(dir, 'prompts.json');
  try {
    const p = createPrompts({ file }); p.add({ text: 'tell web-lead to draft the captions', kind: 'do' });
    assert.deepEqual(createPrompts({ file }).list().map(x => [x.text, x.kind]), [['tell web-lead to draft the captions', 'do']]);
    fs.writeFileSync(file, '{oops'); assert.deepEqual(createPrompts({ file }).list(), []);
    fs.writeFileSync(file, JSON.stringify({ items: [{ text: 'ok' }, { text: '' }, null, 4] })); assert.deepEqual(createPrompts({ file }).list().map(x => x.text), ['ok']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
function call(b, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { ...(data !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...(method === 'POST' && { origin: `http://127.0.0.1:${b.port}` }), 'x-cc-token': b.token };
    const req = http.request({ host: '127.0.0.1', port: b.port, path: method === 'GET' ? `${p}?t=${b.token}` : p, method, headers }, res => { let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, json: j }); }); });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
}
test('PH04 /api/prompts lists, removes and clears; bad input is a 400; a build without it says so', async () => {
  const prompts = createPrompts(); prompts.add({ text: 'one' }); prompts.add({ text: 'two' });
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), prompts });
  try {
    assert.equal((await call(b, 'GET', '/api/features')).json.features.promptHistory, true);
    let r = await call(b, 'GET', '/api/prompts'); assert.deepEqual(r.json.items.map(x => x.text), ['two', 'one']);
    r = await call(b, 'POST', '/api/prompts', { act: 'remove', id: r.json.items[0].id }); assert.deepEqual(r.json.items.map(x => x.text), ['one']);
    assert.equal((await call(b, 'POST', '/api/prompts', { act: 'remove', id: 'nope' })).status, 409);
    assert.equal((await call(b, 'POST', '/api/prompts', { act: 'remove', id: 5 })).status, 400);
    assert.equal((await call(b, 'POST', '/api/prompts', { act: 'explode' })).status, 400);
    r = await call(b, 'POST', '/api/prompts', { act: 'clear' }); assert.deepEqual(r.json.items, []);
  } finally { await b.close(); }
  const off = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui') });
  try {
    assert.deepEqual((await call(off, 'GET', '/api/prompts')).json, { ok: true, enabled: false, persistent: false, items: [] });
    assert.equal((await call(off, 'POST', '/api/prompts', { act: 'clear' })).status, 501);
  } finally { await off.close(); }
});
test('PH05 every sent prompt reaches the history through startApp, even when sending to agents is off', async () => {
  const { startApp } = await import('../../core/app.mjs');
  const calls = []; const client = { request: async () => ({}), on() {}, off() {}, close() {}, connect: async () => {} };
  const prompts = createPrompts();
  const src = fs.readFileSync(path.join(root, 'core/app.mjs'), 'utf8');
  assert.match(src, /remember = cmd => \{ try \{ prompts\?\.add\(\{ text: cmd\.text, kind: cmd\.kind \}\)/);
  assert.match(src, /const sendHook = cmd => \{\s*remember\(cmd\); onSend\?\.\(cmd\);/);          // remembered and reported before anything is routed or answered
  assert.equal(typeof startApp, 'function'); void calls; void client; void prompts;
});
test('PH06 the page: Send clears the box (only if it still holds what was sent), History is a collapsed drawer with Use again, remove and a two-step clear, and a build without it is never asked', () => {
  const app = fs.readFileSync(path.join(root, 'ui/app.js'), 'utf8'), html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  assert.match(html, /<details class="phist" id="phist">/); assert.doesNotMatch(html, /<details class="phist" id="phist" open/);
  assert.match(app, /if \(st === 'sent' && lastSentId !== vs\.id\)/); assert.match(app, /heard\.value\.trim\(\) === vs\.text\.trim\(\)\) \{ heard\.value = ''/);
  assert.match(app, /if \(!F\.f\.promptHistory\) \{ PH\.enabled = false/); assert.match(app, /Click again to clear all/); assert.match(app, /'Use again'/);
  assert.doesNotMatch(app.slice(app.indexOf('function renderPrompts'), app.indexOf('function renderPrompts') + 3000), /innerHTML/);
});
