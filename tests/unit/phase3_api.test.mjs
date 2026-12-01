// N8 follow-ups and N10: choose, history, accuracy, reports through a real bridge, a real dispatcher over a fake herdr, a real store and reports reader (temp folders only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';
import { createCommandStore } from '../../core/commands.mjs';
import { createDispatcher } from '../../core/dispatcher.mjs';
import { openStore } from '../../core/store.mjs';
import { createReports, parseSection } from '../../core/reports.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p3-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
class FakeState extends EventEmitter { constructor(model) { super(); this.model = model; this.connected = true; this.error = null; } }

function fakeHerdr(model) {
  const panes = new Map(); const calls = [];
  for (const w of model.workspaces) for (const t of w.tabs) for (const p of t.panes) if (p.agent) panes.set(p.id, { id: p.id, name: p.name, status: 'idle', text: ['$ claude'] });
  return {
    panes, calls, prompts: () => calls.filter(c => c.method === 'agent.prompt'),
    client: { async request(method, params) {
      calls.push({ method, params }); const p = panes.get(params?.target) ?? [...panes.values()].find(x => x.name === params?.target);
      const err = (code, m) => Object.assign(new Error(m), { code });
      if (!p) throw err('agent_not_found', 'x');
      if (method === 'agent.get') return { agent: { name: p.name, pane_id: p.id, agent_status: p.status } };
      if (method === 'agent.read') return { read: { text: p.text.join('\n') } };
      if (method === 'agent.prompt') { p.text.push(params.text, `stub heard: ${params.text}`); return { agent: { name: p.name, pane_id: p.id } }; }
      throw err('unknown', method);
    } },
  };
}

async function rig(opts = {}) {
  const model = fixtureModel(); const h = fakeHerdr(model); const commands = createCommandStore();
  const store = openStore({ file: path.join(tmp, `s-${Math.random().toString(36).slice(2)}`, 'c.sqlite') }); store.attach(commands);
  const d = createDispatcher({ client: h.client, getModel: () => model, commands, pollMs: 20, seenGraceMs: 200, askWaitMs: 3000 });
  const reports = opts.reportsDir ? createReports({ dir: opts.reportsDir, pollMs: 100 }).start() : null;
  const b = await createBridge({ state: new FakeState(model), uiDir, session: 'p3', commands, router: d.router, voiceIntervalMs: 0,
    history: ({ limit }) => ({ commands: store.history({ limit, exceptSession: store.sessionId }), sessions: store.sessions(50) }), accuracy: () => store.accuracy(), ...(reports && { reports }) });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body, { headers = {}, raw } = {}) => new Promise((res, rej) => {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const hd = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}), ...headers };
    for (const k of Object.keys(hd)) if (hd[k] === undefined) delete hd[k];
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: hd, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', x => { t += x; }); resp.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* plain */ } res({ status: resp.statusCode, text: t, json: j }); }); });
    r.on('error', rej); if (data !== undefined) r.write(data); r.end();
  });
  const sse = () => { let text = ''; const r = http.get({ host: '127.0.0.1', port: b.port, path: '/events', headers: { cookie } }, resp => { resp.setEncoding('utf8'); resp.on('data', x => { text += x; }); }); r.on('error', () => {});
    return { frames: () => text.split('\n\n').filter(f => f.includes('event: ')).map(f => ({ event: /event: (\S+)/.exec(f)[1], data: JSON.parse(/data: (.*)/.exec(f)[1]) })), stop: () => r.destroy() }; };
  const stop = async () => { d.dispose(); reports?.stop(); await b.close(); store.close(); };
  return { model, h, commands, store, d, b, reports, post: (p, body, o) => call('POST', p, body, o), get: (p, o) => call('GET', p, undefined, o), sse, stop,
    send: async (id, text, target, kind = 'ask') => { commands.upsert({ id, text, target }); await d.send({ id, text, kind, via: 'typed' }); await d.idle(); } };
}
async function withRig(fn, opts) { const r = await rig(opts); try { await fn(r); } finally { await r.stop(); } }

test('P01 features name what exists, and history, accuracy, reports answer 501 when a build has none of them', async () => {
  const state = new FakeState(fixtureModel()); const b = await createBridge({ state, uiDir, session: 'x' });
  try {
    const hd = { host: `127.0.0.1:${b.port}`, cookie: `cc_token_${b.port}=${b.token}` };
    for (const p of ['/api/history', '/api/accuracy', '/api/reports']) { const r = await new Promise(res => http.get({ host: '127.0.0.1', port: b.port, path: p, headers: hd }, x => { let t = ''; x.on('data', d => { t += d; }); x.on('end', () => res({ status: x.statusCode, json: JSON.parse(t) })); })); assert.equal(r.status, 501, p); assert.equal(r.json.error.code, 'not_supported'); }
  } finally { await b.close(); }
  await withRig(async r => { const f = (await r.get('/api/features')).json.features; assert.deepEqual([f.history, f.accuracy, f.reports, f.choose], [true, true, false, true]); });
});

test('P02 choose: a held command goes to the chosen agent; the same choice again is a no-op; a pane that was not a candidate is refused', () => withRig(async r => {
  await r.send(1, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  assert.equal(r.commands.get(1).status, 'needs_ok'); assert.equal(r.h.prompts().length, 0);
  assert.equal((await r.post('/api/command/1/choose', { pane_id: 'w1:p1' })).json.error.code, 'bad_params', 'a pane that is not one of the choices');
  assert.equal((await r.post('/api/command/1/choose', { pane_id: 'nope' })).status, 400);
  assert.equal((await r.post('/api/command/1/choose', {})).status, 400); assert.equal((await r.post('/api/command/1/choose', { pane_id: 5 })).status, 400);
  assert.equal((await r.post('/api/command/1/choose', { agent: 'sound-ops' })).status, 400, 'a name that is not a candidate');
  assert.equal(r.h.prompts().length, 0, 'nothing was sent by a refused choice');
  const [a, b] = await Promise.all([r.post('/api/command/1/choose', { pane_id: 'w2:p4' }), r.post('/api/command/1/choose', { pane_id: 'w2:p4' })]);
  assert.equal(a.status, 200); assert.equal(b.status, 200); await r.d.idle();
  assert.equal(r.h.prompts().length, 1, 'two identical choices send once'); assert.equal(r.h.prompts()[0].params.target, 'w2:p4');
  const again = await r.post('/api/command/1/choose', { pane_id: 'w2:p4' }); assert.equal(again.status, 200); assert.equal(r.h.prompts().length, 1);
  assert.equal(r.commands.get(1).routedTo.name, 'admin-b'); assert.equal(r.commands.get(1).rating, null, 'a first choice is not a re-route');
  assert.equal((await r.post('/api/command/404/choose', { pane_id: 'w2:p4' })).json.error.code, 'unknown_command');
}));

test('P03 choose by agent name (one of the candidates) works; no command id outside the log, no wrong state', () => withRig(async r => {
  await r.send(2, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  const x = await r.post('/api/command/2/choose', { agent: 'admin-a' }); assert.equal(x.status, 200); await r.d.idle();
  assert.equal(r.commands.get(2).routedTo.pane_id, 'w2:p3');
  r.commands.upsert({ id: 3, text: 'never held', status: 'queued' });
  assert.equal((await r.post('/api/command/3/choose', { pane_id: 'w2:p3' })).status, 409);
}));

test('P04 choose follows the same rules as every write: token, Origin, JSON, size', () => withRig(async r => {
  await r.send(4, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  assert.equal((await r.post('/api/command/4/choose', { pane_id: 'w2:p3' }, { headers: { cookie: undefined } })).status, 401);
  assert.equal((await r.post('/api/command/4/choose', { pane_id: 'w2:p3' }, { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await r.post('/api/command/4/choose', { pane_id: 'w2:p3' }, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await r.post('/api/command/4/choose', undefined, { raw: '[1]' })).status, 400);
  assert.equal((await r.get('/api/command/4/choose')).status, 405);
  assert.equal(r.h.prompts().length, 0); assert.equal(r.commands.get(4).status, 'needs_ok');
}));

test('P05 choosing another agent for a command that was already routed is a re-route: the first routing is rated wrong, the same text goes to the new agent; an the user rating is not overwritten', () => withRig(async r => {
  await r.send(5, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); assert.equal(r.commands.get(5).routedTo.name, 'sound-ops');
  const x = await r.post('/api/command/5/choose', { pane_id: 'w1:p2' }); assert.equal(x.status, 200); await r.d.idle();
  const c = r.commands.get(5); assert.equal(c.routedTo.name, 'growth-writer'); assert.equal(c.rating, 'wrong'); assert.equal(r.h.prompts().length, 2); assert.equal(r.h.prompts()[1].params.target, 'w1:p2');
  assert.equal((await r.post('/api/command/5/choose', { pane_id: 'w1:p2' })).status, 200); assert.equal(r.h.prompts().length, 2, 'the same agent again is a no-op');
  assert.equal(r.store.getCommand(5).rating, 'wrong');
  await r.send(6, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); r.commands.upsert({ id: 6, rating: 'right' });
  await r.post('/api/command/6/choose', { pane_id: 'w1:p2' }); await r.d.idle(); assert.equal(r.commands.get(6).rating, 'right', 'the user\'s own rating stays');
  assert.equal((await r.post('/api/command/5/choose', { pane_id: 'w1:p4' })).status, 409, 'a pane without an agent cannot be chosen');
}));

test('P06 history: older sessions only, newest first, read only; words are gone once a command was removed; limit is checked', async () => {
  const file = path.join(tmp, 'hist', 'c.sqlite'); const old = openStore({ file }); const log = createCommandStore(); old.attach(log);
  log.upsert({ id: 1, text: 'first thing', status: 'done', reply: 'answer one', routedTo: { pane_id: 'w1:p1', name: 'a' } }); log.upsert({ id: 2, text: 'private thing 7f3a9', status: 'done' }); log.remove(2); old.close();
  const store = openStore({ file }); const commands = createCommandStore(); store.attach(commands); commands.upsert({ id: 1, text: 'this session', status: 'sent' });
  const b = await createBridge({ state: new FakeState(fixtureModel()), uiDir, session: 'h', commands, history: ({ limit }) => ({ commands: store.history({ limit, exceptSession: store.sessionId }), sessions: store.sessions(50) }) });
  try {
    const get = p => new Promise(res => http.get({ host: '127.0.0.1', port: b.port, path: p, headers: { host: `127.0.0.1:${b.port}`, cookie: `cc_token_${b.port}=${b.token}` } }, x => { let t = ''; x.on('data', d => { t += d; }); x.on('end', () => res({ status: x.statusCode, json: JSON.parse(t), text: t })); }));
    const r = await get('/api/history'); assert.equal(r.status, 200); assert.deepEqual(r.json.commands.map(c => c.text), ['first thing']); assert.equal(r.json.commands[0].session, old.sessionId);
    assert.ok(!r.text.includes('7f3a9') && !r.text.includes('this session')); assert.ok(r.json.sessions.length >= 2);
    for (const q of ['limit=0', 'limit=501', 'limit=x', 'limit=-1', 'limit=1.5']) assert.equal((await get(`/api/history?${q}`)).status, 400, q);
    assert.equal((await get('/api/history?limit=1')).json.commands.length, 1);
    const post = await new Promise(res => { const q = http.request({ host: '127.0.0.1', port: b.port, path: '/api/history', method: 'POST', agent: false, headers: { host: `127.0.0.1:${b.port}`, origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json', 'x-cc-token': b.token } }, x => { x.resume(); x.on('end', () => res(x.statusCode)); }); q.end('{}'); });
    assert.equal(post, 405, 'history is read only');
  } finally { await b.close(); store.close(); }
});

test('P07 accuracy: per session right / wrong / misheard / unrated, misheard out of the rate, totals and rate, no text in the export', () => {
  const file = path.join(tmp, 'acc', 'c.sqlite'); const row = (id, extra) => ({ id, text: `secret words ${id}`, status: 'done', routedTo: { pane_id: 'w1:p1', name: 'a' }, ...extra });
  const a = openStore({ file }); const l1 = createCommandStore(); a.attach(l1);
  l1.upsert(row(1, { rating: 'right' })); l1.upsert(row(2, { rating: 'right' })); l1.upsert(row(3, { rating: 'wrong' })); l1.upsert(row(4, { rating: 'misheard' })); l1.upsert(row(5, {})); l1.upsert({ id: 6, text: 'never routed', status: 'todo' }); a.close();
  const b = openStore({ file }); const l2 = createCommandStore(); b.attach(l2); l2.upsert(row(1, { rating: 'wrong' })); l2.upsert(row(2, {}));
  const x = b.accuracy();
  assert.equal(x.schema, 'cc-accuracy/1'); assert.equal(x.sessions.length, 2); assert.ok(x.sessions[0].session < x.sessions[1].session, 'oldest first');
  assert.deepEqual({ ...x.sessions[0], startedAt: 0, endedAt: 0 }, { session: a.sessionId, startedAt: 0, endedAt: 0, right: 2, wrong: 1, misheard: 1, unrated: 1, routed: 5, rate: 2 / 3 });
  assert.deepEqual({ ...x.sessions[1], startedAt: 0, endedAt: 0 }, { session: b.sessionId, startedAt: 0, endedAt: 0, right: 0, wrong: 1, misheard: 0, unrated: 1, routed: 2, rate: 0 });
  assert.deepEqual(x.totals, { right: 2, wrong: 2, misheard: 1, unrated: 2, routed: 7, rate: 0.5 }); assert.equal(x.rate, 0.5);
  assert.ok(!JSON.stringify(x).includes('secret words'), 'the export holds no command text'); assert.equal(typeof x.generatedAt, 'number');
  assert.equal(JSON.parse(JSON.stringify(x)).totals.routed, 7, 'plain JSON');
  const empty = openStore({ file: ':memory:' }).accuracy(); assert.equal(empty.rate, null); assert.equal(empty.totals.routed, 0); b.close();
});

test('P08 the accuracy endpoint serves the same export', () => withRig(async r => {
  await r.send(1, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); assert.equal((await r.post('/api/command/1/rate', { rating: 'right' })).status, 200);
  const a = (await r.get('/api/accuracy')).json; assert.equal(a.ok, true); assert.equal(a.accuracy.totals.right, 1); assert.equal(a.accuracy.rate, 1); assert.equal(a.accuracy.sessions.at(-1).session, r.store.sessionId);
}));

const SAMPLE = `# Growth report

Growth is up 12 percent this week. **Two** campaigns ran; one needs a decision.

## Detail
More text here that is not the summary.

## Next moves
1. Approve the Friday email draft.
2. Pause the weak ad set
   until Monday.
3) [Read the numbers](http://example.com/x)

## Later
1. not a next move
`;
test('P09 parseSection: title, summary paragraph and the numbered Next moves; markdown marks are removed; other numbered lists are ignored', () => {
  const p = parseSection(SAMPLE, 'growth'); assert.equal(p.title, 'Growth report');
  assert.equal(p.summary, 'Growth is up 12 percent this week. Two campaigns ran; one needs a decision.');
  assert.deepEqual(p.nextMoves, ['Approve the Friday email draft.', 'Pause the weak ad set until Monday.', 'Read the numbers']);
  assert.deepEqual(parseSection('', 'x'), { title: 'x', summary: '', nextMoves: [] });
  assert.equal(parseSection('## Summary\nThe real summary.\n\n# T\n', 'x').summary, 'The real summary.');
  const hostile = parseSection(`# <script>alert(1)</script>\n\n${'x'.repeat(5000)}\u0000\u001b[31m\n\n## Next moves\n${Array.from({ length: 30 }, (_, i) => `${i + 1}. ${'m'.repeat(900)}`).join('\n')}`, 'x');
  assert.ok(hostile.summary.length <= 1200 && hostile.nextMoves.length === 10 && hostile.nextMoves.every(m => m.length <= 300)); assert.ok(!/[\u0000\u001b]/.test(hostile.summary)); assert.match(hostile.title, /<script>/, 'markup stays text');
});

test('P10 reports: off with no folder (never reads), "no report yet" for an empty or missing folder, then the sections; a change shows up within 2 s; removing the files goes back to none', async () => {
  const off = createReports(); assert.equal(off.enabled, false); assert.equal(off.snapshot().state, 'off'); off.start(); off.refresh(); assert.equal(off.snapshot().sections.length, 0); off.stop();
  assert.equal(createReports({ dir: 'relative/dir' }).enabled, false, 'only an absolute folder is ever read');
  const dir = path.join(tmp, 'rep', 'sections'); const r = createReports({ dir, pollMs: 100 }); const seen = []; r.subscribe(s => seen.push(s));
  r.start(); assert.equal(r.snapshot().state, 'none'); assert.match(r.snapshot().message, /No report yet/);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'growth.md'), SAMPLE); fs.writeFileSync(path.join(dir, 'notes.txt'), 'not markdown'); fs.writeFileSync(path.join(dir, '.hidden.md'), '# no');
  const t0 = Date.now(); while (r.snapshot().state !== 'ok' && Date.now() - t0 < 2000) await sleep(25);
  assert.equal(r.snapshot().state, 'ok'); assert.ok(Date.now() - t0 < 2000); assert.deepEqual(r.snapshot().sections.map(s => s.id), ['growth']); assert.equal(r.snapshot().sections[0].nextMoves.length, 3);
  const n = seen.length; fs.writeFileSync(path.join(dir, 'growth.md'), SAMPLE.replace('12 percent', '15 percent')); const t1 = Date.now();
  while (!/15 percent/.test(r.snapshot().sections[0].summary) && Date.now() - t1 < 2000) await sleep(25);
  assert.match(r.snapshot().sections[0].summary, /15 percent/); assert.ok(Date.now() - t1 < 2000, 'a change is noticed within 2 s'); assert.ok(seen.length > n);
  const quiet = seen.length; await sleep(350); assert.equal(seen.length, quiet, 'no change, no event');
  fs.rmSync(path.join(dir, 'growth.md')); const t2 = Date.now(); while (r.snapshot().state !== 'none' && Date.now() - t2 < 2000) await sleep(25); assert.equal(r.snapshot().state, 'none');
  r.stop();
});

test('P11 reports: symlinks, folders, huge files and odd names are skipped; at most 50 files; text from the files is never executed', () => {
  const dir = path.join(tmp, 'rep2'); fs.mkdirSync(dir); fs.writeFileSync(path.join(tmp, 'outside.md'), '# outside\n\nsecret outside the folder');
  fs.symlinkSync(path.join(tmp, 'outside.md'), path.join(dir, 'link.md')); fs.mkdirSync(path.join(dir, 'dir.md')); fs.writeFileSync(path.join(dir, 'big.md'), 'x'.repeat(300 * 1024)); fs.writeFileSync(path.join(dir, 'a b.md'), '# spaced\n\nok');
  fs.writeFileSync(path.join(dir, 'bad;name.md'), '# no'); for (let i = 0; i < 70; i++) fs.writeFileSync(path.join(dir, `s${String(i).padStart(2, '0')}.md`), `# S${i}\n\nsummary ${i}\n\n## Next moves\n1. do ${i}\n`);
  const r = createReports({ dir }); const s = r.refresh(); const ids = s.sections.map(x => x.id);
  assert.equal(s.sections.length, 50); assert.ok(!ids.includes('link') && !ids.includes('dir') && !ids.includes('big') && !ids.includes('bad;name')); assert.ok(!JSON.stringify(s).includes('secret outside'));
});

test('P12 the bridge serves reports and pushes a reports frame: first on connect, then on each change', async () => {
  const dir = path.join(tmp, 'rep3'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'one.md'), '# One\n\nfirst summary\n');
  await withRig(async r => {
    assert.equal((await r.get('/api/features')).json.features.reports, true);
    const e = r.sse(); await sleep(150);
    const first = e.frames().filter(f => f.event === 'reports'); assert.equal(first.length, 1); assert.equal(first[0].data.sections[0].summary, 'first summary');
    fs.writeFileSync(path.join(dir, 'two.md'), '# Two\n\nsecond summary\n'); const t0 = Date.now(); while (e.frames().filter(f => f.event === 'reports').length < 2 && Date.now() - t0 < 2500) await sleep(25);
    const all = e.frames().filter(f => f.event === 'reports'); e.stop(); assert.ok(all.length >= 2, 'a frame after the change'); assert.deepEqual(all.at(-1).data.sections.map(s => s.id), ['one', 'two']);
    const got = (await r.get('/api/reports')).json; assert.equal(got.ok, true); assert.equal(got.reports.sections.length, 2);
  }, { reportsDir: dir });
});

test('P13 a command the user cancelled, or one that was refused before any prompt, cannot be re-routed by a late pick', () => withRig(async r => {
  await r.send(20, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' }); assert.equal((await r.post('/api/command/20/cancel', {})).status, 200);
  assert.equal(r.commands.get(20).status, 'not_done');
  assert.equal((await r.post('/api/command/20/choose', { pane_id: 'w2:p3' })).status, 409); assert.equal(r.h.prompts().length, 0);
  r.h.panes.get('w2:p2').status = 'blocked'; await r.send(21, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); assert.equal(r.commands.get(21).status, 'not_done');
  assert.equal((await r.post('/api/command/21/choose', { pane_id: 'w2:p3' })).status, 409, 'never sent, so nothing to re-route'); assert.equal(r.h.prompts().length, 0);
}));
