// The to-do drawer, second brain part: read from the vault, read only, separate from History.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseChecklist, createVaultTodos, LIMITS } from '../../core/vault_todos.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const uiDir = path.join(root, 'ui');

test('VT01 parseChecklist: open and done boxes, the heading each sits under, links and emphasis become plain text, code fences are skipped', () => {
  const md = ['# Plan', '## Week 3', '- [ ] Read **Handbook** 4.4 and [[truth-tables|tables]]', '- [x] Done thing', '  * [ ] nested [link](http://x.test)', '```', '- [ ] not a task', '```', '### Later', '1. [ ] numbered', '- not a box', '- [ ]', '- [ ] <b>html</b> text'].join('\n');
  const r = parseChecklist(md);
  assert.deepEqual(r.map(x => [x.done, x.text, x.heading]), [[false, 'Read Handbook 4.4 and tables', 'Week 3'], [true, 'Done thing', 'Week 3'], [false, 'nested link', 'Week 3'], [false, 'numbered', 'Later'], [false, 'html text', 'Later']]);
  assert.equal(r[0].line, 3);
  assert.deepEqual(parseChecklist(null), []); assert.deepEqual(parseChecklist(42), []);
});

test('VT02 parseChecklist: control and direction characters are removed and long lines are cut', () => {
  const r = parseChecklist('- [ ] a‮b\u0007c ' + 'x'.repeat(1000));
  assert.ok(r[0].text.length <= LIMITS.text); assert.ok(!/[‮\u0007]/.test(r[0].text));
});

function vault(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-vault.'));
  for (const [rel, text] of Object.entries(files)) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
  return dir;
}

test('VT03 the list groups open items by area and page, counts done ones, ignores other pages, and writes nothing', () => {
  const dir = vault({
    'projects/sd/plan.md': '# Open items\n- [ ] Read the brief\n- [x] Lab 1\n- [ ] Quiz 2 date',
    'projects/lp/exam.md': '## Exam\n- [x] only done',
    'tasks.md': '## Deadlines\n- [ ] **Mon 9 Nov: decide A or B**',
    'notes/todo-games.md': '# Next\n- [ ] choose partner', 'notes/other-note.md': '- [ ] not a task page',
    'journal/2026-11-14.md': '- [ ] not a source', 'company/x.md': '- [ ] not a source',
  });
  try {
    const before = JSON.stringify(fs.readdirSync(dir, { recursive: true }).sort());
    const r = createVaultTodos({ root: dir }).read();
    assert.equal(r.found, true); assert.equal(r.open, 4); assert.equal(r.done, 2);
    assert.deepEqual(r.areas.map(a => a.area).sort(), ['Projects', 'Tasks']);
    const proj = r.areas.find(a => a.area === 'Projects'); assert.equal(proj.files.length, 1);       // the page with only done items is not listed
    assert.deepEqual(proj.files[0].items.map(i => i.text), ['Read the brief', 'Quiz 2 date']); assert.equal(proj.files[0].done, 1); assert.equal(proj.files[0].file, 'projects/sd/plan.md');
    const soc = r.areas.find(a => a.area === 'Tasks'); assert.deepEqual(soc.files.map(f => f.file).sort(), ['notes/todo-games.md', 'tasks.md']);
    assert.equal(soc.files.find(f => f.file === 'tasks.md').items[0].text, 'Mon 9 Nov: decide A or B');
    assert.equal(JSON.stringify(fs.readdirSync(dir, { recursive: true }).sort()), before);     // nothing created, nothing removed
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('VT04 a missing vault says so; a symlink out of the vault, a huge page and dot folders are not read; the list is capped', () => {
  assert.equal(createVaultTodos({ root: path.join(os.tmpdir(), 'cc-no-such-vault') }).read().found, false);
  const outside = vault({ 'secret.md': '- [ ] outside the vault' });
  const many = Array.from({ length: 300 }, (_, i) => `- [ ] item ${i}`).join('\n');
  const dir = vault({ 'projects/big.md': many, 'projects/huge.md': '- [ ] huge\n' + 'x'.repeat(LIMITS.fileBytes + 10), 'projects/.hidden/h.md': '- [ ] hidden' });
  try {
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'projects/link.md'));
    const r = createVaultTodos({ root: dir }).read();
    const texts = r.areas.flatMap(a => a.files.flatMap(f => f.items.map(i => i.text)));
    assert.ok(!texts.includes('outside the vault')); assert.ok(!texts.includes('huge')); assert.ok(!texts.includes('hidden'));
    assert.equal(r.areas[0].files[0].items.length, LIMITS.perFile); assert.equal(r.truncated, true); assert.equal(r.areas[0].files[0].open, 300);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
async function withApi(fn, opts = {}) {
  const state = new FakeState();
  const b = await createBridge({ state, uiDir, session: 'api', heartbeatMs: 50, voiceIntervalMs: 0, ...opts });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body) => new Promise((res, rej) => {
    const h = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { /* not json */ } res({ status: resp.statusCode, json }); }); });
    r.on('error', rej); if (body !== undefined) r.write(JSON.stringify(body)); r.end();
  });
  try { await fn({ get: p => call('GET', p), post: (p, body) => call('POST', p, body) }); } finally { await b.close(); }
}

test('VT05 route GET /api/vault-todos serves the list; there is no write route; a build without it says off', async () => {
  const dir = vault({ 'tasks.md': '# T\n- [ ] one' });
  try {
    await withApi(async s => {
      assert.equal((await s.get('/api/features')).json.features.vaultTodos, true);
      const g = await s.get('/api/vault-todos'); assert.equal(g.status, 200); assert.equal(g.json.open, 1); assert.equal(g.json.areas[0].files[0].items[0].text, 'one');
      for (const p of ['/api/vault-todos', '/api/vault-todos/add']) { const w = await s.post(p, { text: 'x' }); assert.ok(w.status >= 400, p); }
    }, { vaultTodos: createVaultTodos({ root: dir }) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  await withApi(async s => { assert.equal((await s.get('/api/features')).json.features.vaultTodos, false); const g = await s.get('/api/vault-todos'); assert.equal(g.json.enabled, false); assert.deepEqual(g.json.areas, []); });
});

test('VT06 the page: a separate "To-do" drawer next to History (own id, own script), plain text only, read only, and the app reads the vault only outside smoke runs', () => {
  const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(uiDir, 'vtodo.js'), 'utf8'), main = fs.readFileSync(path.join(root, 'electron/main.mjs'), 'utf8');
  assert.match(html, /<details class="phist vtodo" id="vtodo">/); assert.match(html, /<details class="phist" id="phist">/);
  assert.match(html, /<script src="\/vtodo\.js"><\/script>/);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(js)); assert.ok(!/method:\s*'POST'/.test(js));
  assert.match(main, /\.\.\.\(!SMOKE && \{ vaultTodos: createVaultTodos/);
});
