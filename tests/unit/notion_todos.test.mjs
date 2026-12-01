// The to-do drawer, Notion part: read only, token from the Keychain, only GET requests to api.notion.com.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createNotionTodos, keychainToken, pagesFromFile, pageId, LIMITS, KEYCHAIN, NOTION_API } from '../../core/notion_todos.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const uiDir = path.join(root, 'ui');
const TOKEN = 'ntn_' + 'a'.repeat(40);
const P1 = '3d42d9b07c84816ba271f85a3932ed11', C1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', C2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', SUB = 'cccccccccccccccccccccccccccccccc';
const rt = t => [{ plain_text: t }];
const todo = (t, checked, extra = {}) => ({ id: extra.id ?? 'dddddddddddddddddddddddddddddddd', type: 'to_do', has_children: !!extra.kids, to_do: { rich_text: rt(t), checked } });

function fakeNotion(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const rel = String(url).slice(NOTION_API.length);
    const hit = routes[rel];
    if (hit === undefined) return { ok: false, status: 404, json: async () => ({}) };
    if (typeof hit === 'number') return { ok: false, status: hit, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => hit };
  };
  return { fetch, calls };
}

test('NT01 pageId: a bare id, an id with dashes and a page link give the id; anything else is refused', () => {
  assert.equal(pageId(P1), P1);
  assert.equal(pageId('3d42d9b0-7c84-816b-a271-f85a3932ed11'), P1);
  assert.equal(pageId(`https://app.notion.com/p/HW-To-Do-${P1}?pvs=204`), P1);
  for (const bad of [null, 42, '', 'abc', '../../etc/passwd', 'x'.repeat(500), `${P1}/../x`]) assert.equal(pageId(bad), null, String(bad));
});

test('NT02 the list: open to-dos with their heading, nested ones included, done ones counted, sub-pages not opened', async () => {
  const n = fakeNotion({
    [`/pages/${P1}`]: { properties: { title: { type: 'title', title: rt('HW To-Do List') } } },
    [`/blocks/${P1}/children?page_size=100`]: { results: [
      { id: C1, type: 'callout', has_children: true, callout: { rich_text: [] } },
      { id: SUB, type: 'child_page', has_children: true, child_page: { title: 'Sub' } },
    ], has_more: true, next_cursor: 'cur 1' },
    [`/blocks/${P1}/children?page_size=100&start_cursor=cur%201`]: { results: [{ id: 'e'.repeat(32), type: 'heading_2', heading_2: { rich_text: rt('Later') } }, todo('Second page item', false)], has_more: false },
    [`/blocks/${C1}/children?page_size=100`]: { results: [{ id: 'f'.repeat(32), type: 'heading_2', heading_2: { rich_text: rt('Do now') } }, todo('Week 8 lab‮\u0007', false, { id: C2, kids: true }), todo('Old thing', true), todo('', false)] },
    [`/blocks/${C2}/children?page_size=100`]: { results: [todo('Nested exercise', false)] },
    [`/blocks/${SUB}/children?page_size=100`]: { results: [todo('inside a sub-page', false)] },
  });
  const r = await createNotionTodos({ token: () => TOKEN, pages: () => [P1, P1, 'not a page'], fetch: n.fetch }).read();
  assert.equal(r.connected, true); assert.equal(r.configured, true); assert.equal(r.open, 3); assert.equal(r.done, 1); assert.equal(r.problem, null);
  assert.equal(r.pages.length, 1); assert.equal(r.pages[0].title, 'HW To-Do List');
  assert.deepEqual(r.pages[0].items.map(i => [i.text, i.heading]), [['Week 8 lab', 'Do now'], ['Nested exercise', 'Do now'], ['Second page item', 'Later']]);
  for (const c of n.calls) {
    assert.equal(c.init.method, 'GET'); assert.equal(c.init.redirect, 'error'); assert.ok(c.url.startsWith('https://api.notion.com/v1/'));
    assert.equal(c.init.headers.authorization, `Bearer ${TOKEN}`); assert.equal(c.init.body, undefined);
  }
  assert.ok(!n.calls.some(c => c.url.includes(SUB)));
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('NT03 no token, a malformed token or no page: nothing is requested and the list says which one is missing', async () => {
  for (const [token, pages, want] of [[() => null, [P1], { connected: false, configured: true }], [() => 'short', [P1], { connected: false, configured: true }], [() => { throw new Error('x'); }, [P1], { connected: false, configured: true }], [() => TOKEN, [], { connected: true, configured: false }]]) {
    const n = fakeNotion({});
    const r = await createNotionTodos({ token, pages: () => pages, fetch: n.fetch }).read();
    assert.equal(r.connected, want.connected); assert.equal(r.configured, want.configured); assert.equal(n.calls.length, 0); assert.deepEqual(r.pages, []);
  }
});

test('NT04 problems are named in plain words: a refused token stops at once, an unshared page is marked and the others still load', async () => {
  const refused = fakeNotion({ [`/pages/${P1}`]: 401 });
  const r1 = await createNotionTodos({ token: () => TOKEN, pages: () => [P1, C1], fetch: refused.fetch }).read();
  assert.equal(r1.connected, false); assert.match(r1.problem, /refused the token/); assert.equal(refused.calls.length, 1);
  const mixed = fakeNotion({ [`/pages/${C1}`]: { properties: {} }, [`/blocks/${C1}/children?page_size=100`]: { results: [todo('ok item', false)] } });
  const r2 = await createNotionTodos({ token: () => TOKEN, pages: () => [P1, C1], fetch: mixed.fetch }).read();
  assert.equal(r2.connected, true); assert.match(r2.pages[0].problem, /not shared/); assert.equal(r2.pages[1].items[0].text, 'ok item'); assert.equal(r2.open, 1);
  const down = await createNotionTodos({ token: () => TOKEN, pages: () => [P1], fetch: async () => { throw new Error('offline'); } }).read();
  assert.match(down.pages[0].problem, /could not be reached/);
});

test('NT05 limits: the number of requests is capped, a long list is cut, and a second read inside a minute asks Notion nothing', async () => {
  const deep = {}; deep[`/pages/${P1}`] = { properties: {} };
  const many = Array.from({ length: LIMITS.perPage + 20 }, (_, i) => todo(`item ${i}`, false));
  deep[`/blocks/${P1}/children?page_size=100`] = { results: many };
  const n = fakeNotion(deep); let t = 1000;
  const reader = createNotionTodos({ token: () => TOKEN, pages: () => [P1], fetch: n.fetch, now: () => t });
  const r = await reader.read();
  assert.equal(r.pages[0].items.length, LIMITS.perPage); assert.equal(r.pages[0].open, LIMITS.perPage + 20); assert.equal(r.truncated, true);
  const before = n.calls.length; t += 30000; await reader.read(); assert.equal(n.calls.length, before);
  t += 60001; await reader.read(); assert.ok(n.calls.length > before);
  const loop = { [`/pages/${P1}`]: { properties: {} }, [`/blocks/${P1}/children?page_size=100`]: { results: [], has_more: true, next_cursor: '' } };
  loop[`/blocks/${P1}/children?page_size=100`].next_cursor = 'again';
  loop[`/blocks/${P1}/children?page_size=100&start_cursor=again`] = { results: [], has_more: true, next_cursor: 'again' };
  const l = fakeNotion(loop);
  const r3 = await createNotionTodos({ token: () => TOKEN, pages: () => [P1], fetch: l.fetch }).read();
  assert.equal(l.calls.length, LIMITS.requests); assert.equal(r3.truncated, true);
});

test('NT06 the token comes from the macOS Keychain by a fixed command and the pages from a small file', async () => {
  const seen = [];
  const run = (cmd, args, opts, cb) => { seen.push([cmd, args]); cb(null, `${TOKEN}\n`); };
  assert.equal(await keychainToken({ run })(), TOKEN);
  assert.deepEqual(seen[0], ['/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN.service, '-a', KEYCHAIN.account, '-w']]);
  assert.equal(await keychainToken({ run: (c, a, o, cb) => cb(new Error('not found'), '') })(), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-notion.'));
  try {
    const f = path.join(dir, 'notion.json');
    assert.deepEqual(pagesFromFile(f)(), []);
    fs.writeFileSync(f, JSON.stringify({ pages: [P1] })); assert.deepEqual(pagesFromFile(f)(), [P1]);
    fs.writeFileSync(f, 'not json'); assert.deepEqual(pagesFromFile(f)(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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

test('NT07 route GET /api/notion-todos serves the list without the token; there is no write route; a build without it says off', async () => {
  const n = fakeNotion({ [`/pages/${P1}`]: { properties: {} }, [`/blocks/${P1}/children?page_size=100`]: { results: [todo('one', false)] } });
  await withApi(async s => {
    assert.equal((await s.get('/api/features')).json.features.notionTodos, true);
    const g = await s.get('/api/notion-todos'); assert.equal(g.status, 200); assert.equal(g.json.open, 1); assert.equal(g.json.pages[0].items[0].text, 'one'); assert.ok(!JSON.stringify(g.json).includes(TOKEN));
    for (const p of ['/api/notion-todos', '/api/notion-todos/connect']) { const w = await s.post(p, { token: 'x' }); assert.ok(w.status >= 400, p); }
  }, { notionTodos: createNotionTodos({ token: () => TOKEN, pages: () => [P1], fetch: n.fetch }) });
  await withApi(async s => { assert.equal((await s.get('/api/features')).json.features.notionTodos, false); const g = await s.get('/api/notion-todos'); assert.equal(g.json.enabled, false); assert.deepEqual(g.json.pages, []); });
});

test('NT08 the page: the drawer names its three sources, stays read only, and the app reads Notion only outside smoke runs', () => {
  const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(uiDir, 'vtodo.js'), 'utf8'), main = fs.readFileSync(path.join(root, 'electron/main.mjs'), 'utf8'), core = fs.readFileSync(path.join(root, 'core/notion_todos.mjs'), 'utf8');
  assert.match(html, /id="vtodo-n">Second brain, Notion and tabs</);
  for (const name of ["'Second brain'", "'Notion'", "'Your tabs'"]) assert.ok(js.includes(`source(${name}`), name);
  assert.match(js, /sec\.open = .*n > 0 && n <= 12/);
  for (const api of ['/api/vault-todos', '/api/notion-todos', '/api/todos']) assert.ok(js.includes(`getJson('${api}')`), api);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(js)); assert.ok(!/method:\s*'POST'/.test(js));
  assert.match(main, /\.\.\.\(!SMOKE && \{ notionTodos: createNotionTodos\(\{ token: keychainToken\(\), pages: pagesFromFile\(/);
  assert.deepEqual([...core.matchAll(/method: '([A-Z]+)'/g)].map(m => m[1]), ['GET']);
  assert.ok(!/writeFile|appendFile|localStorage/.test(core));
});
