// The to-do list of each space and tab: the store (core/todos.mjs), its bridge endpoint, and the drawer's source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createTodos, MAX_ITEMS, MAX_TEXT } from '../../core/todos.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-todos.'));

test('TD01 add, tick, untick and remove: kept by space and tab name', () => {
  const t = createTodos();
  const a = t.add({ space: 'Growth', tab: 'Plan', text: 'Plan the launch week' }), b = t.add({ space: 'Growth', tab: 'Captions', text: '  draft   captions\n for Friday ' });
  assert.equal(a.tab, 'Plan'); assert.equal(b.tab, 'Captions'); assert.equal(b.text, 'draft captions for Friday');
  assert.equal(t.setDone(a.id, true).done, true); assert.equal(t.setDone(a.id, false).done, false);
  assert.equal(t.remove(b.id), true); assert.deepEqual(t.list().map(x => x.id), [a.id]);
});
test('TD02 bad input is refused with a code: empty or long text, control characters, bad names, unknown ids, too many', () => {
  const t = createTodos(); const code = f => { try { f(); } catch (e) { return e.code; } return 'none'; };
  assert.equal(code(() => t.add({ space: 'A', tab: 'T', text: '' })), 'bad_text'); assert.equal(code(() => t.add({ space: 'A', tab: 'T', text: 'x'.repeat(MAX_TEXT + 1) })), 'bad_text');
  assert.equal(code(() => t.add({ space: 'A', tab: 'T', text: 'a\u0007b' })), 'bad_text'); assert.equal(code(() => t.add({ space: 'A', tab: 'T', text: 5 })), 'bad_text');
  assert.equal(code(() => t.add({ space: '', tab: 'T', text: 'x' })), 'bad_space'); assert.equal(code(() => t.add({ space: 'a‮b', tab: 'T', text: 'x' })), 'bad_space');
  assert.equal(code(() => t.add({ space: 'A', tab: '   ', text: 'x' })), 'bad_tab'); assert.equal(code(() => t.add({ space: 'A', text: 'x' })), 'bad_tab'); assert.equal(code(() => t.add({ space: 'A', tab: null, text: 'x' })), 'bad_tab');
  assert.equal(code(() => t.setDone('nope', true)), 'not_found'); assert.equal(code(() => t.remove('nope')), 'not_found');
  for (let i = 0; i < MAX_ITEMS; i++) t.add({ space: 'A', tab: 'T', text: 'n' + i });
  assert.equal(code(() => t.add({ space: 'A', tab: 'T', text: 'one more' })), 'too_many');
});
test('TD03 with a file the list survives a restart, and a damaged file starts empty without throwing', () => {
  const dir = tmp(), file = path.join(dir, 'todos.json');
  try {
    const t = createTodos({ file }); const x = t.add({ space: 'Growth', tab: 'Captions', text: 'draft captions' }); t.setDone(x.id, true);
    const again = createTodos({ file }); assert.equal(again.persistent, true);
    assert.deepEqual(again.list().map(({ space, tab, text, done }) => ({ space, tab, text, done })), [{ space: 'Growth', tab: 'Captions', text: 'draft captions', done: true }]);
    fs.writeFileSync(file, '{not json'); assert.deepEqual(createTodos({ file }).list(), []);
    fs.writeFileSync(file, JSON.stringify({ items: [{ space: 'ok', text: 'fine' }, { space: '', text: 'no space' }, { space: 'a', text: 'x'.repeat(999) }, null, 7] })); assert.deepEqual(createTodos({ file }).list().map(x => x.text), ['fine']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
function call(b, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { ...(data !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...(method === 'POST' && { origin: `http://127.0.0.1:${b.port}` }), 'x-cc-token': b.token };
    const url = method === 'GET' ? `${p}?t=${b.token}` : p;
    const req = http.request({ host: '127.0.0.1', port: b.port, path: url, method, headers }, res => { let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, json: j }); }); });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
}
test('TD04 /api/todos lists and changes the list; bad input is a 400 with the field; a build without a list says so', async () => {
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), todos: createTodos() });
  try {
    assert.equal((await call(b, 'GET', '/api/features')).json.features.todoList, true);
    let r = await call(b, 'POST', '/api/todos', { act: 'add', space: 'Growth', tab: 'Captions', text: 'draft captions' }); assert.equal(r.status, 200); const id = r.json.item.id;
    r = await call(b, 'POST', '/api/todos', { act: 'done', id }); assert.equal(r.json.item.done, true);
    r = await call(b, 'GET', '/api/todos'); assert.deepEqual([r.json.enabled, r.json.items.length, r.json.persistent], [true, 1, false]);
    r = await call(b, 'POST', '/api/todos', { act: 'add', space: 'Growth', tab: 'Captions', text: '' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'text');
    r = await call(b, 'POST', '/api/todos', { act: 'add', space: 'Growth', text: 'no tab' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'tab');
    r = await call(b, 'POST', '/api/todos', { act: 'explode' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'act');
    r = await call(b, 'POST', '/api/todos', { act: 'remove', id: 'nope' }); assert.equal(r.status, 409);
    r = await call(b, 'POST', '/api/todos', { act: 'remove', id }); assert.deepEqual(r.json.items, []);
  } finally { await b.close(); }
  const off = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui') });
  try {
    assert.deepEqual((await call(off, 'GET', '/api/todos')).json, { ok: true, enabled: false, persistent: false, items: [] });
    assert.equal((await call(off, 'POST', '/api/todos', { act: 'add', space: 'a', tab: 'c', text: 'b' })).status, 501);
  } finally { await off.close(); }
});
test('TD03b a to-do saved before tabs were required (no tab) is still read, so nothing is lost', () => {
  const dir = tmp(), file = path.join(dir, 'todos.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ items: [{ space: 'Growth', tab: null, text: 'old whole-space note' }, { space: 'Growth', tab: 'Captions', text: 'on a tab' }] }));
    assert.deepEqual(createTodos({ file }).list().map(x => [x.tab, x.text]), [[null, 'old whole-space note'], ['Captions', 'on a tab']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('TD05 the drawer is plain DOM, opens only with a space, and offers add, tick and remove', () => {
  const map = fs.readFileSync(path.join(root, 'ui/map.js'), 'utf8'), css = fs.readFileSync(path.join(root, 'ui/app.css'), 'utf8');
  assert.doesNotMatch(map, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
  assert.match(map, /drawer\.hidden = !ws/); assert.match(map, /act: c\.checked \? 'done' : 'undone'/); assert.match(map, /act: 'remove'/); assert.match(map, /act: 'add'/);
  assert.doesNotMatch(map, /Whole space/); assert.match(map, /To-do by tab/); assert.match(map, /for \(const t of tabs\) drawer\.append\(group\(/); assert.match(map, /Not on a tab/);
  assert.match(css, /\.map-drawer\{/); assert.match(css, /@media \(max-width:900px\)\{\.map-body\{flex-direction:column\}/);
});
