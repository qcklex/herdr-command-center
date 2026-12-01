// Tester (cc-tester), N10 attacks: choose / re-route, history, accuracy and the reports reader, through a real bridge over a fake herdr (temp folders only, no real herdr, no mic).
// Invariants: a cancelled or blocked command is never sent by a later pick, one pick sends once, hostile bodies change nothing, a report file can never hang or stall the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createBridge } from '../../core/server.mjs';
import { createCommandStore } from '../../core/commands.mjs';
import { createDispatcher } from '../../core/dispatcher.mjs';
import { openStore } from '../../core/store.mjs';
import { createReports } from '../../core/reports.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p3adv-'));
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



test('PX01 a command that the user cancelled is not sent by a pick that arrives afterwards (a late click, a second page)', () => withRig(async r => {
  await r.send(1, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  assert.equal(r.commands.get(1).status, 'needs_ok');
  assert.equal((await r.post('/api/command/1/cancel', {})).status, 200); await r.d.idle();
  assert.equal(r.commands.get(1).status, 'not_done');
  const x = await r.post('/api/command/1/choose', { pane_id: 'w2:p3' }); await r.d.idle();
  assert.equal(r.h.prompts().length, 0, `a cancelled command was sent anyway (choose answered ${x.status})`);
}));

test('PX02 a re-route to an agent that is blocked or gone sends nothing and says so', () => withRig(async r => {
  await r.send(2, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); assert.equal(r.h.prompts().length, 1);
  r.h.panes.get('w1:p2').status = 'blocked';
  const x = await r.post('/api/command/2/choose', { pane_id: 'w1:p2' }); await r.d.idle();
  assert.equal(r.h.prompts().filter(c => c.params.target === 'w1:p2').length, 0, `text was typed into a blocked agent (choose answered ${x.status})`);
  r.h.panes.delete('w1:p1');
  const y = await r.post('/api/command/2/choose', { pane_id: 'w1:p1' }); await r.d.idle();
  assert.equal(r.h.prompts().filter(c => c.params.target === 'w1:p1').length, 0, `sent to an agent that is gone (choose answered ${y.status})`);
}));

test('PX03 two different picks at the same moment for one held command send once, to one agent', () => withRig(async r => {
  await r.send(3, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  const rs = await Promise.all([r.post('/api/command/3/choose', { pane_id: 'w2:p3' }), r.post('/api/command/3/choose', { pane_id: 'w2:p4' }), r.post('/api/command/3/choose', { agent: 'admin-a' })]);
  await r.d.idle();
  const targets = r.h.prompts().map(c => c.params.target);
  assert.ok(targets.length <= 2, `${targets.length} prompts: ${targets}`);
  assert.equal(new Set(targets).size, targets.length, 'the same agent got it twice');
  assert.ok(rs.every(x => [200, 400, 409].includes(x.status)), rs.map(x => x.status).join());
  assert.equal(r.commands.get(3).rating === 'wrong' && targets.length === 1, false, 'rated wrong without a re-route');
}));

test('PX04 a burst of picks on a routed command (A, B, A, B, ... 30 times, half of them at once) ends in a sane state: no crash, no endless sending, one agent at the end', () => withRig(async r => {
  await r.send(4, 'say hello', { scope: 'pane', pane_id: 'w2:p2' });
  const panes = ['w1:p2', 'w2:p3', 'w2:p4', 'w2:p2'];
  const rs = []; for (let i = 0; i < 30; i++) rs.push(r.post('/api/command/4/choose', { pane_id: panes[i % 4] }));
  await Promise.all(rs); await r.d.idle(); await sleep(100);
  const n = r.h.prompts().length; assert.ok(n <= 32, `${n} prompts for 30 picks`);
  const before = r.h.calls.length; await sleep(200); assert.ok(r.h.calls.length - before <= 6, `${r.h.calls.length - before} requests after everything settled (polling does not stop)`);
  assert.ok(panes.includes(r.commands.get(4).routedTo.pane_id)); assert.equal(r.commands.get(4).rating, 'wrong');
  assert.equal((await r.get('/api/features')).status, 200);
}));

test('PX05 hostile pick bodies change nothing: prototype names, control characters, 81 characters, arrays, null, both fields, a pane id that merely looks right', () => withRig(async r => {
  await r.send(5, 'check the invoices', { scope: 'tab', tab_id: 'w2:t2' });
  const bodies = [{ agent: '__proto__' }, { agent: 'constructor' }, { agent: 'toString' }, { agent: 'admin-a\n' }, { agent: 'admin-a\u0000' }, { agent: 'x'.repeat(81) }, { agent: ['admin-a'] }, { agent: null }, { pane_id: null }, { pane_id: ['w2:p3'] },
    { pane_id: 'w2:p3 ' }, { pane_id: 'w2:p3\n' }, { pane_id: 'W2:P3' }, { pane_id: 'w2:p99' }, { pane_id: '../w2:p3' }, { pane_id: 'w1:p2', agent: 'admin-a' }, { pane_id: { toString: 'w2:p3' } }, { '__proto__': { pane_id: 'w2:p3' } }, { pane_id: '' }, { agent: '' }];
  for (const b of bodies) {
    const x = await r.post('/api/command/5/choose', b);
    assert.ok([400, 409, 429].includes(x.status), `${JSON.stringify(b)} answered ${x.status}`);
    assert.equal(r.h.prompts().length, 0, `${JSON.stringify(b)} sent something`); assert.equal(r.commands.get(5).status, 'needs_ok', `${JSON.stringify(b)} changed the command`);
  }
  for (const raw of ['{"pane_id":"w2:p3","pane_id":"w2:p4"}', '{"pane_id":"w2:p3"}garbage', '']) { const x = await r.post('/api/command/5/choose', undefined, { raw }); assert.ok([200, 400, 429].includes(x.status), `${raw} answered ${x.status}`); if (x.status === 200) await r.d.idle(); }
  assert.ok(r.h.prompts().length <= 1, `${r.h.prompts().length} prompts`);
}));

test('PX06 picking for a to-do (remember), for a removed row and for an id that is not a number never sends', () => withRig(async r => {
  r.commands.upsert({ id: 6, text: 'remember to call', status: 'todo', kind: 'remember' }); await r.d.send({ id: 6, text: 'remember to call', kind: 'remember', via: 'typed' });
  const a = await r.post('/api/command/6/choose', { pane_id: 'w2:p3' }); assert.ok([404, 409, 400].includes(a.status), `${a.status}`);
  await r.send(7, 'say hello', { scope: 'pane', pane_id: 'w2:p2' }); r.commands.remove(7);
  const b = await r.post('/api/command/7/choose', { pane_id: 'w1:p2' }); await r.d.idle();
  assert.ok([404, 409].includes(b.status), `${b.status}`);
  for (const id of ['x', '-1', '1.5', '0', '1e3', '99999999999', '%37', '7/../7']) { const c = await r.post(`/api/command/${id}/choose`, { pane_id: 'w2:p3' }); assert.ok([400, 404, 405].includes(c.status), `${id}: ${c.status}`); }
  assert.equal(r.h.prompts().filter(c => c.params.target !== 'w2:p2').length, 0, 'something was sent to another agent');
}));

test('PX07 history: odd limits are refused, never turn into a huge read; no words of a removed row, no other session leaks into the answer by a query trick', () => withRig(async r => {
  for (const q of ['limit=0', 'limit=501', 'limit=-1', 'limit=1e2', 'limit=%205', 'limit=5%20', 'limit=0x10', 'limit=', 'limit=99999', 'limit=1&limit=2', 'limit[]=3', 'limit=%D9%A1%D9%A2']) {
    const x = await r.get(`/api/history?${q}`); assert.ok([200, 400].includes(x.status), `${q}: ${x.status}`);
    if (x.status === 200) assert.ok(x.json.commands.length <= 500, q);
  }
  assert.equal((await r.get('/api/history?limit=0005')).status, 200);
  for (const q of ['session=1', 'exceptSession=0', 'all=1', 'limit=5;drop%20table%20commands']) { const x = await r.get(`/api/history?${q}`); assert.ok([200, 400].includes(x.status)); if (x.status === 200) assert.ok(x.json.commands.every(c => c.session !== r.store.sessionId), `${q} showed this session`); }
  assert.equal((await r.post('/api/history', {})).status, 405);
}));

test('PX08 accuracy: hostile text never reaches the export; rates stay between 0 and 1 or null; clearing history leaves zeros, not errors; a rating other than right/wrong/misheard is refused', () => withRig(async r => {
  for (let i = 1; i <= 6; i++) { await r.send(10 + i, `<script>alert(${i})</script> ';--`, { scope: 'pane', pane_id: 'w2:p2' }); }
  await r.post('/api/command/11/rate', { rating: 'right' }); await r.post('/api/command/12/rate', { rating: 'wrong' }); await r.post('/api/command/13/rate', { rating: 'misheard' });
  for (const bad of ['good', 'RIGHT', '', null, 1, ['right'], { a: 1 }]) assert.equal((await r.post('/api/command/14/rate', { rating: bad })).status === 200 && bad !== null, false, `rating ${JSON.stringify(bad)} accepted`);
  const a = (await r.get('/api/accuracy')).json.accuracy; const txt = JSON.stringify(a);
  assert.ok(!/script|alert|drop/.test(txt), 'command text in the accuracy export');
  for (const x of [a.rate, a.totals.rate, ...a.sessions.map(s => s.rate)]) assert.ok(x === null || (x >= 0 && x <= 1), `rate ${x}`);
  assert.equal(a.totals.right + a.totals.wrong + a.totals.misheard + a.totals.unrated, a.totals.routed);
  r.store.purgeAllCommands(); const z = (await r.get('/api/accuracy')); assert.equal(z.status, 200); assert.equal(z.json.accuracy.totals.routed, 0); assert.equal(z.json.accuracy.rate, null);
}));

// ---- reports reader -------------------------------------------------------------------------------------------------------------------------
const mk = name => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };

test('PX09 reports: a FIFO, a folder, a dangling symlink and a file named like a section never hang or crash the reader; only real small .md files count', () => {
  const dir = mk('rp09'); fs.writeFileSync(path.join(dir, 'ok.md'), '# Fine\n\nA summary.\n');
  const fifo = path.join(dir, 'pipe.md'); assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  fs.mkdirSync(path.join(dir, 'dir.md')); fs.symlinkSync('/nonexistent/x', path.join(dir, 'dangling.md')); fs.symlinkSync('/etc/hosts', path.join(dir, 'hosts.md'));
  for (const n of ['.hidden.md', '-dash.md', 'a/b.md', 'a\nb.md', 'no-ext', 'x.md.txt', 'caps.MD']) { try { fs.writeFileSync(path.join(dir, n), '# Hidden\n'); } catch { /* name not allowed on this system */ } }
  const t0 = Date.now(); const rep = createReports({ dir }); const s = rep.refresh();
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms: the reader waited on something`);
  assert.deepEqual(s.sections.map(x => x.id), ['ok']);
});

test('PX10 reports: bytes that are not text (invalid UTF-8, NUL, a BOM, lone surrogates, 256 KB of one character) come out as clean strings of bounded size', () => {
  const dir = mk('rp10');
  fs.writeFileSync(path.join(dir, 'bin.md'), Buffer.concat([Buffer.from('# T\n\n'), Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28, 0xe2, 0x82]), Buffer.from('\n\nNext moves\n1. \u0000x‮ y\n')]));
  fs.writeFileSync(path.join(dir, 'bom.md'), '﻿# With BOM\n\nsummary\n'); fs.writeFileSync(path.join(dir, 'big.md'), 'a'.repeat(256 * 1024));
  fs.writeFileSync(path.join(dir, 'over.md'), 'a'.repeat(256 * 1024 + 1));
  const s = createReports({ dir }).refresh();
  assert.deepEqual(s.sections.map(x => x.id).sort(), ['big', 'bin', 'bom']);
  for (const x of s.sections) { assert.ok(x.title.length <= 120 && x.summary.length <= 1200 && x.nextMoves.length <= 10); assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(JSON.stringify(x).replace(/\\u00[01][0-9a-f]/g, '')), 'control character kept'); assert.doesNotThrow(() => JSON.stringify(s)); }
  assert.equal(s.sections.find(x => x.id === 'bom').title, 'With BOM', 'a BOM before the first heading hides the title');
});

/** Time parseSection on one hostile file in a child process (so a stall cannot hang the test run). Returns ms, or Infinity when it did not finish. */
function parseMs(text, limit = 3000) {
  const f = path.join(tmp, `in-${Math.random().toString(36).slice(2)}.txt`); fs.writeFileSync(f, text);
  const code = `import fs from 'node:fs'; import { parseSection } from ${JSON.stringify(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../core/reports.mjs'))}; const t=fs.readFileSync(${JSON.stringify(f)},'utf8'); const t0=performance.now(); parseSection(t,'x'); console.log(performance.now()-t0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: limit, encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.trim()) : Infinity;
}
const MAXF = 256 * 1024;
const shapes = {
  'a heading line that is mostly spaces': () => '# ' + ' '.repeat(MAXF - 10) + 'x',
  'a heading with a long run of #': () => '# a ' + '#'.repeat(MAXF - 10) + ' b',
  'a heading with spaces between hashes': () => '# a' + ' #'.repeat((MAXF - 10) / 2) + 'x',
  'one summary of open brackets': () => '# T\n\n' + '['.repeat(MAXF - 10),
  'one summary of "[a](" pieces': () => '# T\n\n' + '[a]('.repeat((MAXF - 10) / 4),
  'one summary of "![" pieces': () => '# T\n\n' + '!['.repeat((MAXF - 10) / 2),
  'a summary of stars and backticks': () => '# T\n\n' + '*`'.repeat((MAXF - 10) / 2),
  'a summary of whitespace and words': () => '# T\n\n' + 'a \t'.repeat((MAXF - 10) / 3),
  'a "Next moves" list of 80 000 items': () => '# T\n\nNext moves\n' + '1. x\n'.repeat(Math.floor((MAXF - 20) / 5)),
  'a "Next moves" item with 250 000 wrapped lines': () => '# T\n\nNext moves\n1. a\n' + '  b\n'.repeat(Math.floor((MAXF - 30) / 5)),
  'a "Next moves" item that is one long line of brackets': () => '# T\n\nNext moves\n1. ' + '['.repeat(MAXF - 30),
  'a file of 120 000 empty headings': () => '#\n'.repeat(MAXF / 2),
  'a file of only newlines': () => '\n'.repeat(MAXF),
};
for (const [name, make] of Object.entries(shapes)) {
  test(`PX11 reports: ${name} is parsed in under 1.5 s`, {}, () => { const ms = parseMs(make()); assert.ok(ms < 1500, `parseSection took ${ms === Infinity ? 'more than 3 s (it did not finish)' : Math.round(ms) + ' ms'}; the reader runs inside the app's event loop, once a second`); });
}

test('PX12 reports: a flood of changes (60 files rewritten in a loop) is read at most once a second and the folder is never read when switched off; a path that is not absolute is refused', async () => {
  const off = createReports({ dir: null }); assert.equal(off.start().enabled, false); assert.equal(off.refresh().state, 'off');
  assert.equal(createReports({ dir: 'relative/dir' }).enabled, false); assert.equal(createReports({ dir: '' }).enabled, false); assert.equal(createReports({ dir: 5 }).enabled, false);
  const dir = mk('rp12'); for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(dir, `s${i}.md`), `# S${i}\n\nx\n`);
  const rep = createReports({ dir, pollMs: 100 }); let frames = 0; rep.subscribe(() => { frames++; }); rep.start();
  for (let i = 0; i < 40; i++) { fs.writeFileSync(path.join(dir, `s${i % 60}.md`), `# S${i}\n\nround ${i}\n`); await sleep(10); }
  await sleep(250); rep.stop();
  const s = rep.snapshot(); assert.ok(s.sections.length <= 50, `${s.sections.length} sections`); assert.ok(frames <= 12, `${frames} frames for 0.65 s of changes`);
});
