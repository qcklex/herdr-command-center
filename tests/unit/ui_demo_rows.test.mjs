// The six sample rows of `npm run app:demo` (tools/demo.mjs). Pure: a command store with a fake clock, nothing starts herdr or Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommandStore } from '../../core/commands.mjs';
import { sampleRows, STUB_PHRASE } from '../../tools/demo.mjs';

const PANES = { 'growth-pm': { id: 'w1:p3' }, 'web-lead': { id: 'w2:p1' } };
const seed = (panes = PANES) => {
  const fake = { at: null };
  const store = createCommandStore({ clock: { now: () => fake.at ?? Date.now() } });
  const base = Date.now();
  const rows = sampleRows(panes);
  for (const { minutesAgo, row } of rows) { fake.at = base - minutesAgo * 60000; assert.ok(store.upsert(row), 'row ' + row.id + ' was accepted'); }
  fake.at = null;
  return { store, rows };
};

test('importing the demo does not start anything', () => { assert.equal(typeof sampleRows, 'function'); assert.ok(STUB_PHRASE.length > 10); });

test('six rows, one per status pill, none of them a to-do', () => {
  const { store } = seed();
  const list = store.list();
  assert.equal(list.length, 6);
  assert.deepEqual(list.map(c => c.status).sort(), ['done', 'needs_ok', 'not_done', 'queued', 'seen', 'sent']);
});

test('the log is newest first, and the Needs your OK row is on top', () => {
  const { store } = seed();
  const list = store.list();
  assert.equal(list[0].status, 'needs_ok');
  assert.equal(list.at(-1).status, 'not_done');
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].createdAt >= list[i].createdAt);
});

test('every row has a full five-step chain and the ids stay out of the live voice range', () => {
  const { store } = seed();
  for (const c of store.list()) {
    assert.equal(c.steps.length, 5, c.id + ' has five steps');
    assert.deepEqual(c.steps.map(s => s.key), ['secretary', 'space', 'tab', 'orchestrator', 'agent']);
    assert.ok(c.id >= 801 && c.id <= 806);
  }
});

test('the Needs your OK row carries its safety words, the Done row its reply, the Not done row its reason', () => {
  const { store } = seed();
  const by = s => store.list().find(c => c.status === s);
  assert.deepEqual(by('needs_ok').safety.categories, ['mail', 'pay']);
  assert.match(by('needs_ok').text, /email/i);
  assert.ok(by('done').reply.length > 20);
  assert.ok(by('not_done').reason.length > 20);
});

test('Sent and Done rows can be rated: they carry a real pane id and a name', () => {
  const { store } = seed();
  for (const s of ['sent', 'done']) {
    const c = store.list().find(x => x.status === s);
    assert.match(c.routedTo.pane_id, /^w\d+:p\d+$/);
    assert.ok(c.routedTo.name);
  }
});

test('without panes the rows still load, they just have no agent to rate', () => {
  const { store } = seed({});
  assert.equal(store.list().length, 6);
});

test('no sample text is a command that could harm if it were ever sent', () => {
  for (const { row } of sampleRows(PANES)) assert.doesNotMatch(row.text, /\brm\b|sudo|password|\bkey\b/i);
});

// ---- the made-up history, accuracy, report sections and the candidates stand-in ----
import http from 'node:http';
import { sampleHistory, sampleAccuracy, sampleSections, addCandidatesRoute, withNewServer } from '../../tools/demo.mjs';

test('DM01 the made-up history is older runs only, newest first, and each row is a valid command', () => {
  const h = sampleHistory();
  assert.ok(h.length >= 5);
  for (let i = 1; i < h.length; i++) assert.ok(h[i - 1].createdAt >= h[i].createdAt);
  const store = createCommandStore();
  for (const c of h) { const { session, ...row } = c; assert.ok(Number.isInteger(session) && session >= 1 && session < 4); assert.ok(store.upsert({ ...row, id: row.id }), 'row ' + row.id + ' fits the command log shape'); }
  assert.ok(h.some(c => c.rating === 'wrong') && h.some(c => c.rating === 'right') && h.some(c => c.routedTo && !c.rating));
});

test('DM02 the made-up accuracy has the app\'s export shape, counts this run from the log, and the totals add up', () => {
  const { store } = seed();
  const a = sampleAccuracy(store.list(500));
  assert.equal(a.schema, 'cc-accuracy/1');
  assert.deepEqual(a.sessions.map(s => s.session), [1, 2, 3, 4], 'oldest first');
  assert.equal(a.sessions.at(-1).endedAt, null);
  const cur = a.sessions.at(-1);
  assert.deepEqual([cur.right, cur.wrong, cur.misheard, cur.unrated], [1, 0, 0, 2], 'this run: one rated right, the other routed rows not rated');
  for (const k of ['right', 'wrong', 'misheard', 'unrated']) assert.equal(a.totals[k], a.sessions.reduce((n, s) => n + s[k], 0));
  assert.equal(a.totals.rate, a.totals.right / (a.totals.right + a.totals.wrong));
  for (const s of a.sessions) assert.equal(s.routed, s.right + s.wrong + s.misheard + s.unrated);
});

test('DM03 report sections have the reader\'s shape, and step 1 changes the Secretary card only', () => {
  const a = sampleSections(1_700_000_000_000, 0), b = sampleSections(1_700_000_000_000, 1);
  assert.equal(a.length, 3);
  for (const x of a) { assert.match(x.id, /^[a-z0-9-]+$/); assert.ok(x.title && x.summary.length > 20 && x.nextMoves.length >= 2); }
  assert.notEqual(a[0].summary, b[0].summary);
  assert.deepEqual(a.slice(1).map(x => x.summary), b.slice(1).map(x => x.summary));
});

async function route(port, path, { cookie, host, origin } = {}) {
  return new Promise(res => {
    const req = http.request({ host: '127.0.0.1', port, path, agent: false, headers: { host: host ?? `127.0.0.1:${port}`, ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) } }, r => { let t = ''; r.on('data', d => { t += d; }); r.on('end', () => res({ status: r.statusCode, body: t })); });
    req.end();
  });
}
test('DM04 the candidates stand-in answers one path with the bridge\'s checks and hands every other request on', async () => {
  const { server } = await withNewServer(async () => {
    const s = http.createServer((req, res) => { res.writeHead(200); res.end('original:' + req.url); });
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    return s;
  });
  const real = http.createServer;
  assert.equal(http.createServer, real);
  const port = server.address().port, token = 'tok-123';
  addCandidatesRoute(server, { token, candidates: id => (id === 7 ? [{ pane_id: 'w1:p2', name: 'a', where: 'x / y' }] : null) });
  try {
    const ok = await route(port, '/api/command/7/candidates', { cookie: `cc_token_${port}=${token}` });
    assert.equal(ok.status, 200); assert.deepEqual(JSON.parse(ok.body), { ok: true, candidates: [{ pane_id: 'w1:p2', name: 'a', where: 'x / y' }] });
    assert.equal((await route(port, '/api/command/8/candidates', { cookie: `cc_token_${port}=${token}` })).status, 409, 'not held');
    assert.equal((await route(port, '/api/command/7/candidates')).status, 401, 'no token');
    assert.equal((await route(port, '/api/command/7/candidates', { cookie: `cc_token_${port}=wrong` })).status, 401);
    assert.equal((await route(port, '/api/command/7/candidates', { cookie: `cc_token_${port}=${token}`, host: 'evil.example' })).status, 403);
    assert.equal((await route(port, '/api/command/7/candidates', { cookie: `cc_token_${port}=${token}`, origin: 'http://evil.example' })).status, 403);
    assert.equal((await route(port, '/api/command/7/candidates?x=1', { cookie: `cc_token_${port}=${token}` })).status, 200);
    assert.deepEqual(await route(port, '/api/other'), { status: 200, body: 'original:/api/other' });
    assert.equal((await route(port, '/api/command/1234567890/candidates', { cookie: `cc_token_${port}=${token}` })).body, 'original:/api/command/1234567890/candidates', 'ids are 1 to 9 digits');
  } finally { server.close(); }
});

// ---- the demo router against the real bridge (no herdr, no Electron) ----
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge } from '../../core/server.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';
import { createDemoRouter } from '../../tools/demo.mjs';
const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui');
class FakeState extends EventEmitter { constructor(model) { super(); this.model = model; this.connected = true; this.error = null; } }

test('DM05 through the real bridge: Approve on the held row keeps it held and says so, choosing sends it to the demo (nothing real) and it ends Done', async () => {
  const model = fixtureModel();
  const agents = model.workspaces.flatMap(w => w.tabs.flatMap(t => t.panes.filter(p => p.agent).map(p => ({ pane_id: p.id, name: p.name ?? p.id, where: `${w.label} / ${t.label}` })))).slice(0, 2);
  assert.equal(agents.length, 2, 'the fixture has two agents');
  const store = createCommandStore();
  const panes = {}; for (const a of agents) panes[a.name] = { id: a.pane_id };
  for (const { row } of sampleRows({ 'growth-pm': { id: agents[1].pane_id }, 'web-lead': { id: agents[0].pane_id } })) store.upsert(row);
  const router = createDemoRouter({ store, choices: () => agents, doneAfterMs: 30 });
  const b = await createBridge({ state: new FakeState(model), uiDir: UI, session: 'dm', commands: store, router, voiceIntervalMs: 0 });
  const post = (p, body) => new Promise(res => {
    const data = JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method: 'POST', agent: false, headers: { host: `127.0.0.1:${b.port}`, origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json', 'x-cc-token': b.token, 'content-length': Buffer.byteLength(data) } }, x => { let t = ''; x.on('data', d => { t += d; }); x.on('end', () => res({ status: x.statusCode, json: JSON.parse(t) })); });
    r.end(data);
  });
  try {
    const a = await post('/api/command/806/approve', {});
    assert.equal(a.status, 200); assert.equal(store.get(806).status, 'needs_ok'); assert.match(store.get(806).reason, /Pick one of them below/);
    const bad = await post('/api/command/806/choose', { pane_id: 'w9:p9' });
    assert.equal(bad.status, 400, 'a pane that is not one of the two');
    const ok = await post('/api/command/806/choose', { pane_id: agents[1].pane_id });
    assert.equal(ok.status, 200); assert.equal(store.get(806).status, 'sent'); assert.equal(store.get(806).routedTo.pane_id, agents[1].pane_id);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(store.get(806).status, 'done'); assert.match(store.get(806).reply, /nothing was sent to any agent/);
    assert.equal(router.candidates(806), null, 'no longer held');
  } finally { await b.close(); }
});
