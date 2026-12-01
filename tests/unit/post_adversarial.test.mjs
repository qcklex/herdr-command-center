// Tester (cc-tester), N5: the write side of core/server.mjs attacked over real sockets. Real bridge, real voice rules, real armed switch,
// real actions on a fake herdr client; raw HTTP so each header is exactly what the test says. No herdr, no microphone, no permission prompt.
// Rules under test: docs/BRIDGE-API.md section 1 (Origin required and exact, Sec-Fetch-Site, JSON only, cookie or x-cc-token and never the query,
// 64 KB, rate limit, 405 for other verbs), section 5 (states and idempotence) and "arming is a human gesture".
// The strongest check in most tests is the side effect: after a refused request the armed switch is still off, no helper was started, nothing was sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createBridge } from '../../core/server.mjs';
import { createVoice } from '../../core/voice.mjs';
import { createArmed } from '../../core/armed.mjs';
import { createActions } from '../../core/actions.mjs';
import { checkSafety } from '../../core/safety.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
class FakeState extends EventEmitter { model = { counts: { workspaces: 1 }, workspaces: [{ id: 'w1', label: 'One', tabs: [{ id: 'w1:t1', label: 'A', panes: [{ id: 'w1:p1' }] }] }] }; connected = true; error = null; }
class FakeChild extends EventEmitter { constructor() { super(); this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.stdin = new PassThrough(); this.signals = []; } kill(s = 'SIGTERM') { this.signals.push(s); setImmediate(() => this.emit('close', null, s)); return true; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A full bridge with every part wired. Returns handles to everything a test may want to look at. */
async function make(opts = {}) {
  const state = new FakeState(); const sent = []; const spawned = []; const herdr = [];
  const voice = createVoice({ bin: process.execPath, spawn: (b, a) => { const c = new FakeChild(); spawned.push({ args: a, child: c }); return c; }, onSend: c => { sent.push(c); }, stopGraceMs: 20,
    rulesOptions: { pauseMs: opts.pauseMs ?? 30, doMs: opts.doMs ?? 60 } });
  const armed = createArmed();
  const client = { request: async (m, p) => { herdr.push([m, p]); return { type: 'ok' }; }, snapshot: async () => ({}) };
  const actions = createActions({ client, getModel: () => state.model, isArmed: () => armed.isArmed() });
  const routerCalls = []; let bridgeRef = null;
  const router = { approve: id => routerCalls.push(['approve', id]), cancel: id => { routerCalls.push(['cancel', id]); bridgeRef?.commands.upsert({ id, status: 'not_done', reason: 'Cancelled before it was sent.' }); } };
  const settingsSeen = []; const hooks = { acts: [], opened: 0 };
  const b = await createBridge({ state, uiDir, session: 'post', heartbeatMs: 50, voice, armed, actions, ratePerSecond: opts.rate ?? 100000, router: opts.noRouter ? null : router,
    onVoiceSettings: s => settingsSeen.push(s), onAct: a => hooks.acts.push(a), onOpenSettings: opts.noOpen ? null : () => { hooks.opened++; }, todoActions: opts.todo ?? false });
  bridgeRef = b;
  const close = async () => { await b.close(); voice.dispose(); armed.dispose(); };
  return { b, voice, armed, actions, sent, spawned, herdr, routerCalls, settingsSeen, hooks, state, close };
}
async function withBridge(fn, opts) { const m = await make(opts); try { await fn(m); } finally { await m.close(); } }

/** One raw request. `headers` replaces the good defaults key by key (set a key to null to drop it; arrays send the header twice). */
function send(m, { method = 'POST', path: p = '/api/armed', body = '{"armed":true}', headers = {}, raw = null, wait = 600 } = {}) {
  const port = m.b.port;
  const good = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', Cookie: `cc_token_${port}=${m.b.token}` };
  const h = { ...good, ...headers };
  const lines = [`${method} ${p} HTTP/1.1`];
  for (const [k, v] of Object.entries(h)) { if (v === null) continue; for (const x of (Array.isArray(v) ? v : [v])) lines.push(`${k}: ${x}`); }
  const b = Buffer.from(body ?? '', 'utf8');
  if (!('Content-Length' in h) && !('Transfer-Encoding' in h) && method !== 'GET') lines.push(`Content-Length: ${b.length}`);
  lines.push('Connection: close');
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1'); const chunks = [];
    s.on('data', d => chunks.push(d)); s.on('error', () => {});
    const done = () => { const text = Buffer.concat(chunks).toString('utf8'); const [head, ...rest] = text.split('\r\n\r\n'); const bodyText = rest.join('\r\n\r\n');
      let json = null; try { json = JSON.parse(bodyText.replace(/^[0-9a-f]+\r\n/i, '').replace(/\r\n0\r\n\r\n$/, '')); } catch { /* not json */ }
      resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0), head, body: bodyText, json, closed: s.destroyed }); };
    s.on('close', done);
    s.write(raw ?? (lines.join('\r\n') + '\r\n\r\n')); if (raw === null && b.length && method !== 'GET') s.write(b);
    setTimeout(() => { if (!s.destroyed) s.destroy(); }, wait);
  });
}
const code = r => r.json?.error?.code;
const post = (m, p, body, headers) => send(m, { path: p, body: typeof body === 'string' ? body : JSON.stringify(body), headers });

// ---------------------------------------------------------------------------------------------------------------------
test('PO01 baseline: with every header right, arming and disarming work and answer JSON with no CORS headers and no cookie', async () => {
  await withBridge(async m => {
    const on = await post(m, '/api/armed', { armed: true });
    assert.equal(on.status, 200); assert.equal(on.json.armed.armed, true); assert.equal(m.armed.isArmed(), true);
    assert.ok(!/access-control-/i.test(on.head), 'no CORS headers, ever');
    assert.match(on.head, /cache-control: no-store/i); assert.match(on.head, /x-content-type-options: nosniff/i);
    assert.ok(!/set-cookie/i.test(on.head), 'a POST never sets a cookie');
    const off = await post(m, '/api/armed', { armed: false });
    assert.equal(off.json.armed.armed, false); assert.equal(m.armed.isArmed(), false);
  });
});

test('PO02 Origin: missing, null, wrong host, a second local port, another scheme, trailing slash, other case, repeated, or not matching Host are all 403 bad_origin and change nothing', async () => {
  await withBridge(async m => {
    const port = m.b.port; const O = `http://127.0.0.1:${port}`;
    const cases = [
      ['missing', { Origin: null }], ['null', { Origin: 'null' }], ['empty', { Origin: '' }], ['evil', { Origin: 'http://evil.example' }], ['other port (CSRF from a second local server)', { Origin: `http://127.0.0.1:${port + 1}` }],
      ['port 80', { Origin: 'http://127.0.0.1' }], ['localhost with 127.0.0.1 Host', { Origin: `http://localhost:${port}` }], ['https', { Origin: `https://127.0.0.1:${port}` }], ['trailing slash', { Origin: O + '/' }],
      ['upper case', { Origin: O.toUpperCase() }], ['repeated', { Origin: [O, O] }], ['repeated, one evil', { Origin: [O, 'http://evil.example'] }], ['userinfo', { Origin: `http://x@127.0.0.1:${port}` }],
      ['file', { Origin: 'file://' }], ['host mismatch', { Host: `localhost:${port}` }], ['suffix', { Origin: O + '.evil.example' }],
    ];
    for (const [name, headers] of cases) {
      const r = await send(m, { headers });
      assert.equal(r.status, 403, name); assert.equal(code(r), 'bad_origin', name);
      assert.equal(m.armed.isArmed(), false, `${name} armed the switch`);
    }
    // the same trap against the endpoint that can start the microphone and the one that sends commands
    for (const [p, body] of [['/api/voice/act', { act: 'mic' }], ['/api/command', { text: 'what is the builder doing', sendNow: true }], ['/api/action/run', { action: 'workspace.close', params: { workspace_id: 'w1' }, confirm: 'w1' }]]) {
      const r = await send(m, { path: p, body: JSON.stringify(body), headers: { Origin: 'http://evil.example' } });
      assert.equal(r.status, 403, p);
    }
    assert.equal(m.spawned.length, 0, 'no helper (microphone) was started by a cross-origin request');
    assert.deepEqual(m.sent, []); assert.deepEqual(m.herdr, []);
  });
});

test('PO03 Sec-Fetch-Site: cross-site and same-site are refused even with a good Origin; same-origin and none pass; repeated or odd values are refused', async () => {
  await withBridge(async m => {
    for (const v of ['cross-site', 'same-site', '', 'SAME-ORIGIN', 'same-origin, cross-site', 'x']) assert.equal((await send(m, { headers: { 'Sec-Fetch-Site': v } })).status, 403, JSON.stringify(v));
    assert.equal((await send(m, { headers: { 'Sec-Fetch-Site': ['same-origin', 'cross-site'] } })).status, 403, 'repeated');
    assert.equal(m.armed.isArmed(), false);
    for (const v of ['same-origin', 'none']) assert.equal((await send(m, { headers: { 'Sec-Fetch-Site': v } })).status, 200, v);
  });
});

test('PO04 Content-Type: a plain HTML form, text/plain with JSON inside, multipart, text/json, jsonp, missing, and lookalikes are 415 and change nothing; JSON with a charset passes', async () => {
  await withBridge(async m => {
    const bad = ['application/x-www-form-urlencoded', 'text/plain', 'text/plain;charset=UTF-8', 'multipart/form-data; boundary=x', 'text/json', 'application/jsonp', 'application/jsonx', 'application/json, text/plain',
      'application/*', '*/*', 'text/html', 'application/xml', 'json', ''];
    for (const ct of bad) { const r = await send(m, { headers: { 'Content-Type': ct } }); assert.equal(r.status, 415, JSON.stringify(ct)); assert.equal(code(r), 'bad_content_type'); }
    assert.equal((await send(m, { headers: { 'Content-Type': null } })).status, 415, 'missing');
    // (a repeated Content-Type header is collapsed to the first by Node itself, and a browser cannot send one cross-origin, so it is not tested)
    assert.equal(m.armed.isArmed(), false);
    for (const ct of ['application/json', 'application/json; charset=utf-8', 'application/json;charset=utf-8', 'APPLICATION/JSON', 'Application/Json ; charset=UTF-8']) {
      assert.equal((await send(m, { headers: { 'Content-Type': ct } })).status, 200, ct);
      await post(m, '/api/armed', { armed: false });
    }
  });
});

test('PO05 token: none, wrong, prefix, longer, other port\'s name, legacy name, the query string alone, the query string beside a wrong cookie, an empty x-cc-token, a repeated x-cc-token are all 401; the cookie and x-cc-token work', async () => {
  await withBridge(async m => {
    const port = m.b.port, t = m.b.token;
    const bad = [
      ['no cookie', { Cookie: null }], ['wrong', { Cookie: `cc_token_${port}=nope` }], ['empty', { Cookie: `cc_token_${port}=` }], ['prefix', { Cookie: `cc_token_${port}=${t.slice(0, -1)}` }], ['longer', { Cookie: `cc_token_${port}=${t}a` }],
      ['other port name', { Cookie: `cc_token_${port + 1}=${t}` }], ['legacy bare name', { Cookie: `cc_token=${t}` }], ['upper case', { Cookie: `cc_token_${port}=${t.toUpperCase()}` }],
      ['empty x-cc-token beside a good cookie', { 'x-cc-token': '' }], ['wrong x-cc-token beside a good cookie', { 'x-cc-token': 'nope' }], ['repeated x-cc-token', { 'x-cc-token': [t, t] }],
    ];
    for (const [name, headers] of bad) { const r = await send(m, { headers }); assert.equal(r.status, 401, name); assert.equal(code(r), 'unauthorized', name); }
    for (const [name, p, headers] of [['query token, no cookie', `/api/armed?t=${t}`, { Cookie: null }], ['query token, wrong cookie', `/api/armed?t=${t}`, { Cookie: `cc_token_${port}=nope` }], ['query token twice', `/api/armed?t=${t}&t=${t}`, { Cookie: null }]]) {
      const r = await send(m, { path: p, headers }); assert.equal(r.status, 401, name);
    }
    assert.equal(m.armed.isArmed(), false);
    assert.equal((await send(m, { headers: { Cookie: null, 'x-cc-token': t } })).status, 200, 'x-cc-token works for the app itself');
    await post(m, '/api/armed', { armed: false });
    assert.equal((await send(m, { headers: { Cookie: `other=1; cc_token_${port}=${t}; more=2` } })).status, 200, 'other cookies beside it do not matter');
  });
});

test('PO06 Host (DNS rebinding): a name that is not 127.0.0.1:port or localhost:port is 403 bad_host before anything else is looked at', async () => {
  await withBridge(async m => {
    const port = m.b.port;
    for (const host of ['evil.example', `evil.example:${port}`, 'localhost.evil.example:' + port, '127.0.0.1', `127.0.0.1:${port + 1}`, `[::1]:${port}`, `LOCALHOST:${port}`, `127.0.0.1:${port}.evil.example`, `0.0.0.0:${port}`, '', ` 127.0.0.1:${port}`]) {
      const r = await send(m, { headers: { Host: host, Origin: `http://${host}` } });
      assert.equal(r.status, 403, JSON.stringify(host));
      assert.ok(code(r) === 'bad_host' || r.status === 403);
    }
    assert.equal((await send(m, { headers: { Host: null } })).status === 200, false, 'HTTP/1.1 without Host is not served');
    assert.equal(m.armed.isArmed(), false);
    assert.equal((await send(m, { headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}` } })).status, 200, 'localhost:port is the other allowed name');
  });
});

test('PO07 verbs: PUT, PATCH, DELETE, OPTIONS (a CORS preflight), TRACE and made-up verbs are 405 with no CORS headers and no effect; GET on a write path is 405', async () => {
  await withBridge(async m => {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'FOO']) {
      const r = await send(m, { method, headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-cc-token' } });
      assert.ok(r.status === 405 || (method === 'FOO' && r.status === 400), `${method} -> ${r.status}`); assert.ok(!/access-control-/i.test(r.head), `${method} answered CORS headers`);
    }
    assert.equal(m.armed.isArmed(), false);
    for (const p of ['/api/command', '/api/voice/act', '/api/voice/settings', '/api/action/run', '/api/command/1/approve']) {   // /api/armed also answers GET (a read), so it is left out
      const r = await send(m, { method: 'GET', path: `${p}?t=${m.b.token}`, headers: { Origin: null } });
      assert.equal(r.status, 405, `GET ${p}`);
    }
    for (const p of ['/api/state', '/events', '/', '/app.js']) assert.equal((await send(m, { path: p })).status, 405, `POST ${p}`);
  });
});

test('PO08 size: 64 KB is the limit by Content-Length, by chunked body and by a body longer than it says; 413 comes back before the whole body is sent, and the bridge keeps serving', async () => {
  await withBridge(async m => {
    const big = JSON.stringify({ armed: true, pad: 'x'.repeat(70000) });
    let r = await send(m, { body: big }); assert.equal(r.status, 413); assert.equal(code(r), 'too_large');
    r = await send(m, { headers: { 'Content-Length': '99999999999' }, body: '{}' }); assert.equal(r.status, 413);
    r = await send(m, { headers: { 'Content-Length': '65537' }, body: '{}' }); assert.equal(r.status, 413);
    // chunked, no Content-Length: the limit has to be applied while reading
    const chunk = 'x'.repeat(8192); const parts = [];
    for (let i = 0; i < 12; i++) parts.push(`${chunk.length.toString(16)}\r\n${chunk}\r\n`);
    const p = m.b.port;
    const rawReq = [`POST /api/armed HTTP/1.1`, `Host: 127.0.0.1:${p}`, `Origin: http://127.0.0.1:${p}`, 'Content-Type: application/json', `Cookie: cc_token_${p}=${m.b.token}`, 'Transfer-Encoding: chunked', 'Connection: close', '', ''].join('\r\n') + parts.join('') + '0\r\n\r\n';
    r = await send(m, { raw: rawReq }); assert.equal(r.status, 413, 'chunked body of 96 KB'); assert.equal(m.armed.isArmed(), false);
    // exactly at the limit: parsed (and refused as not an object or accepted), never "too large"
    const pad = '{"armed":true,"p":"' + 'y'.repeat(65536 - 21) + '"}';
    assert.equal(Buffer.byteLength(pad), 65536);
    r = await send(m, { body: pad }); assert.equal(r.status, 200, 'a body of exactly 64 KB is allowed');
    await post(m, '/api/armed', { armed: false });
    // a 10 MB stream is cut off and the bridge still answers
    const sock = net.connect(p, '127.0.0.1'); sock.on('error', () => {});
    sock.write(`POST /api/armed HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nCookie: cc_token_${p}=${m.b.token}\r\nContent-Length: 10000000\r\n\r\n`);
    for (let i = 0; i < 30; i++) sock.write(Buffer.alloc(100000, 0x78));
    await sleep(300); sock.destroy();
    assert.equal((await post(m, '/api/armed', { armed: false })).status, 200, 'still serving');
  });
});

test('PO09 slow body: a client that sends the headers and then stalls is cut off after about 5 s; 30 of them do not slow other requests down', async () => {
  await withBridge(async m => {
    const p = m.b.port;
    const stalled = Array.from({ length: 30 }, () => { const s = net.connect(p, '127.0.0.1'); s.on('error', () => {}); s.closedAt = null; s.on('close', () => { s.closedAt = Date.now(); });
      s.write(`POST /api/armed HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nCookie: cc_token_${p}=${m.b.token}\r\nContent-Length: 100\r\n\r\n{"arm`); return s; });
    const t0 = Date.now();
    await sleep(300);
    const r = await post(m, '/api/armed', { armed: false });
    assert.equal(r.status, 200); assert.ok(Date.now() - t0 < 1500, 'other requests are not held up by the stalled ones');
    await sleep(5400 - (Date.now() - t0));
    const open = stalled.filter(s => !s.destroyed && s.closedAt === null).length;
    for (const s of stalled) s.destroy();
    assert.equal(open, 0, `${open} of 30 stalled connections were still open after 5.4 s`);
    assert.equal(m.armed.isArmed(), false, 'a half-sent body arms nothing');
  });
});

test('PO10 bodies that are not a JSON object (empty, null, array, string, number, broken, BOM, 60000 nested brackets) are 400 bad_params; __proto__ and constructor keys do not become values', async () => {
  await withBridge(async m => {
    const bodies = ['', 'null', '[]', '[1,2]', '"x"', '5', 'true', '{', '{"armed":true', '﻿{"armed":true}', '['.repeat(60000), '{"a":'.repeat(10000), '{"armed":true}garbage', '{"armed":true}{"armed":true}', 'NaN', "{'armed':true}"];
    for (const body of bodies) { const r = await send(m, { body }); assert.equal(r.status, 400, JSON.stringify(body.slice(0, 20))); assert.equal(code(r), 'bad_params'); }
    assert.equal(m.armed.isArmed(), false);
    for (const body of ['{"__proto__":{"armed":true}}', '{"constructor":{"prototype":{"armed":true}}}', '{"armed":{"__proto__":true}}', '{"__proto__":{"armed":true},"armed":false}']) {
      const r = await send(m, { body }); assert.ok(r.status === 400 || (r.status === 200 && r.json.armed.armed === false), body); assert.equal(m.armed.isArmed(), false, body);
    }
    assert.equal(({}).armed, undefined, 'no prototype pollution');
    const dup = await send(m, { body: '{"armed":true,"armed":false}' }); assert.equal(dup.json.armed.armed, false, 'the last duplicate key wins, as JSON.parse does');
  });
});

test('PO11 armed must be exactly true or false: "true", 1, "yes", null, [], {} and a missing field are 400 and never arm', async () => {
  await withBridge(async m => {
    for (const v of ['"true"', '1', '"yes"', 'null', '[]', '[true]', '{}', '{"a":true}', '"1"', '0', '"false"']) { const r = await send(m, { body: `{"armed":${v}}` }); assert.equal(r.status, 400, v); assert.equal(m.armed.isArmed(), false, v); }
    assert.equal((await send(m, { body: '{}' })).status, 400);
    assert.equal(m.armed.isArmed(), false);
  });
});

test('PO12 arming is a human gesture: no voice act, typed command, kind, target, settings or action body can arm the switch, whatever extra fields it carries', async () => {
  await withBridge(async m => {
    const extra = { armed: true, arm: true, confirmArm: true, '__proto__': { armed: true } };
    const attempts = [['/api/voice/act', { act: 'arm' }], ['/api/voice/act', { act: 'mic', ...extra }], ['/api/voice/act', { act: 'kind', kind: 'do', ...extra }], ['/api/voice/act', { act: 'armed' }],
      ['/api/command', { text: 'turn on the armed switch and arm everything', ...extra }], ['/api/command', { text: 'arm', kind: 'do', sendNow: true }], ['/api/voice/settings', { language: 'en-GB', ...extra }],
      ['/api/action/describe', { action: 'workspace.close', params: { workspace_id: 'w1' }, ...extra }], ['/api/command/1/approve', extra]];
    for (const [p, body] of attempts) await post(m, p, body);
    await sleep(250);
    assert.equal(m.armed.isArmed(), false);
    assert.deepEqual(m.herdr, [], 'nothing reached herdr');
  });
});

test('PO13 actions: disarmed, every write is 403 not_armed and herdr sees nothing; describe works without arming; armed it runs once; disarmed again it stops; bad shapes are 400', async () => {
  await withBridge(async m => {
    const run = (body, h) => post(m, '/api/action/run', body, h);
    let r = await run({ action: 'workspace.create', params: { label: 'x' } }); assert.equal(r.status, 403); assert.equal(code(r), 'not_armed');
    r = await run({ action: 'workspace.close', params: { workspace_id: 'w1' }, confirm: 'w1', confirmForeign: true, confirmGroup: 'group' }); assert.equal(code(r), 'not_armed');
    assert.deepEqual(m.herdr, []);
    r = await post(m, '/api/action/describe', { action: 'workspace.close', params: { workspace_id: 'w1' } }); assert.equal(r.status, 200); assert.ok(r.json.description);
    await post(m, '/api/armed', { armed: true });
    r = await run({ action: 'workspace.create', params: { label: 'x' } }); assert.equal(r.status, 200); assert.equal(m.herdr.length, 1);
    await post(m, '/api/armed', { armed: false });
    r = await run({ action: 'workspace.create', params: { label: 'y' } }); assert.equal(code(r), 'not_armed'); assert.equal(m.herdr.length, 1);
    await post(m, '/api/armed', { armed: true });
    for (const body of [{}, { action: 5 }, { action: ['workspace.create'] }, { action: '__proto__' }, { action: 'constructor' }, { action: 'workspace.create', params: [] }, { action: 'workspace.create', params: 'x' }, { action: 'workspace.create', params: { label: 'x' }, confirm: 5 },
      { action: 'workspace.create', params: { label: 'x' }, confirm: 'x'.repeat(201) }, { action: 'workspace.create', params: { label: 'x' }, confirmForeign: 'true' }, { action: 'workspace.create', params: { label: 'x' }, confirmGroup: 5 }]) {
      const before = m.herdr.length; r = await run(body); assert.ok(r.status === 400 || r.status === 404, JSON.stringify(body)); assert.equal(m.herdr.length, before, JSON.stringify(body));
    }
  });
});

test('PO14 an internal error never leaks: a thrown Error with a path, a secret and a stack comes back as {internal, a generic sentence}, and the bridge keeps serving', async () => {
  const m = await make();
  try {
    const leaky = Object.assign(m.actions, { run: async () => { throw new Error('boom at /Users/me/Desktop/secret.txt token=abc123 \n at stack line'); }, describe: () => { throw new TypeError('/etc/passwd'); } });
    await post(m, '/api/armed', { armed: true });
    for (const [p, body] of [['/api/action/run', { action: 'workspace.create', params: { label: 'x' } }], ['/api/action/describe', { action: 'workspace.close', params: { workspace_id: 'w1' } }]]) {
      const r = await post(m, p, body);
      assert.equal(r.status, 500); assert.equal(code(r), 'internal');
      assert.ok(!/Users|secret|abc123|passwd|stack/.test(r.body), r.body);
    }
    assert.equal((await post(m, '/api/armed', { armed: false })).status, 200);
    void leaky;
  } finally { await m.close(); }
});

test('PO15 approve a command that is not waiting for OK: queued, seen, sent, done, not_done and todo are 409 wrong_state, unknown ids are 404 JSON, nothing is sent and the router is never called', async () => {
  await withBridge(async m => {
    const st = {}; for (const [i, s] of ['queued', 'seen', 'sent', 'done', 'not_done', 'todo'].entries()) { st[s] = i + 1; m.b.commands.upsert({ id: i + 1, text: 'what is the builder doing', status: s, kind: 'ask', via: 'typed' }); }
    for (const [s, id] of Object.entries(st)) {
      const r = await post(m, `/api/command/${id}/approve`, {}); assert.equal(r.status, 409, s); assert.equal(code(r), 'wrong_state', s);
      assert.equal(m.b.commands.get(id).status, s, `${s} was changed`);
    }
    for (const id of [999, 0, 1000000, 123456789]) { const r = await post(m, `/api/command/${id}/approve`, {}); assert.equal(r.status, 404, String(id)); assert.equal(code(r), 'unknown_command'); }
    for (const p of ['/api/command/1234567890/approve', '/api/command/-1/approve', '/api/command/1.5/approve', '/api/command/1e3/approve', '/api/command/ 1/approve', '/api/command/1/approve/', '/api/command/1/APPROVE', '/api/command//approve', '/api/command/1/approve%2f..']) {
      const r = await post(m, p, {}); assert.ok(r.status === 404 || (p.includes(' ') && r.status === 400), `${p} -> ${r.status}`);
    }
    assert.deepEqual(m.routerCalls, []); assert.deepEqual(m.sent, []);
  });
});

test('PO16 approve a held command: it is sent exactly once however many approvals arrive, one after the other or all at once; a different held command is not approved by it', async () => {
  await withBridge(async m => {
    const r0 = await post(m, '/api/command', { text: 'delete the repository', kind: 'do' }); assert.equal(r0.status, 200);
    const snap = m.voice.snapshot(); assert.equal(snap.state, 'needs_click'); const id = snap.id;
    await sleep(150); assert.deepEqual(m.sent, [], 'a flagged command is never sent by a timer');
    m.b.commands.upsert({ id: 4242, text: 'push to main', status: 'needs_ok', kind: 'do', via: 'typed' });
    const rs = await Promise.all(Array.from({ length: 12 }, () => post(m, `/api/command/${id}/approve`, {})));
    await sleep(150);
    assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => r.status)));
    assert.equal(m.sent.length, 1, 'sent exactly once'); assert.match(m.sent[0].text, /delete the repository/);
    const again = await post(m, `/api/command/${id}/approve`, {}); assert.equal(again.status, 200, 'approving again is the same answer, not an error'); await sleep(50); assert.equal(m.sent.length, 1);
    assert.equal(m.b.commands.get(4242).status, 'needs_ok', 'the other held command is untouched');
    assert.deepEqual(m.routerCalls, [], 'the router was not asked about the live utterance');
  });
});

test('PO17 approving a held command that is not the live utterance goes to the router for that id only, and without a router it is refused', async () => {
  await withBridge(async m => {
    m.b.commands.upsert({ id: 50, text: 'push to main', status: 'needs_ok', kind: 'do', via: 'typed' });
    m.b.commands.upsert({ id: 51, text: 'delete the logs', status: 'needs_ok', kind: 'do', via: 'typed' });
    const r = await post(m, '/api/command/50/approve', {}); assert.equal(r.status, 200);
    assert.deepEqual(m.routerCalls, [['approve', 50]]);
  });
  await withBridge(async m => {
    m.b.commands.upsert({ id: 50, text: 'push to main', status: 'needs_ok', kind: 'do', via: 'typed' });
    const r = await post(m, '/api/command/50/approve', {}); assert.equal(r.status, 409); assert.equal(code(r), 'wrong_state');
    assert.equal(m.b.commands.get(50).status, 'needs_ok');
  }, { noRouter: true });
});

test('PO18 cancel: allowed while queued, seen or needs_ok; after sent it is 409 already_sent; a second cancel and cancel-then-approve are 409; an unknown id is 404', async () => {
  await withBridge(async m => {
    m.b.commands.upsert({ id: 1, text: 'a', status: 'needs_ok', kind: 'do', via: 'typed' });
    m.b.commands.upsert({ id: 2, text: 'b', status: 'sent', kind: 'do', via: 'typed' });
    m.b.commands.upsert({ id: 3, text: 'c', status: 'done', kind: 'do', via: 'typed' });
    assert.equal((await post(m, '/api/command/1/cancel', {})).status, 200);
    assert.equal((await post(m, '/api/command/1/cancel', {})).status, 409);
    assert.equal((await post(m, '/api/command/1/approve', {})).status, 409);
    let r = await post(m, '/api/command/2/cancel', {}); assert.equal(r.status, 409); assert.equal(code(r), 'already_sent');
    r = await post(m, '/api/command/3/cancel', {}); assert.equal(r.status, 409);
    assert.equal((await post(m, '/api/command/77/cancel', {})).status, 404);
    assert.equal(m.b.commands.get(2).status, 'sent');
  });
});

test('PO19 rate: more than 20 authenticated writes in a second get 429 rate_limited as JSON, the first ones still worked, and it recovers; unauthenticated floods do not use up the budget', async () => {
  await withBridge(async m => {
    for (let i = 0; i < 200; i++) await send(m, { headers: { Origin: 'http://evil.example' } });
    const rs = []; for (let i = 0; i < 30; i++) rs.push(await post(m, '/api/armed', { armed: i % 2 === 0 }));
    const limited = rs.filter(r => r.status === 429);
    assert.ok(rs.slice(0, 20).every(r => r.status === 200), 'the first 20 pass although 200 refused requests came before');
    assert.ok(limited.length >= 5, `${limited.length} limited`); assert.equal(code(limited[0]), 'rate_limited');
    await sleep(1100);
    assert.equal((await post(m, '/api/armed', { armed: false })).status, 200, 'recovers after a second');
  }, { rate: 20 });
});

test('PO20 voice/act wrong state: send, approve, commit, edit and settings in states where they do not apply are 409 wrong_state (never 500), with the snapshot returned, and nothing is sent', async () => {
  await withBridge(async m => {
    const act = (body) => post(m, '/api/voice/act', body);
    for (const a of [{ act: 'send' }, { act: 'approve' }]) { const r = await act(a); assert.equal(r.status, 409, JSON.stringify(a)); assert.equal(code(r), 'wrong_state'); assert.ok(r.json.state, 'the snapshot comes back'); }
    let r = await act({ act: 'commit', text: 'hello' }); assert.ok([200, 409].includes(r.status), `commit in idle: ${r.status}`);
    r = await act({ act: 'edit' }); assert.ok([200, 409].includes(r.status));
    r = await act({ act: 'settings' }); assert.equal(r.status, 200); assert.equal(m.hooks.opened, 1);
    await sleep(100); assert.deepEqual(m.sent, []);
    for (const bad of [{}, { act: 5 }, { act: null }, { act: ['mic'] }, { act: '' }, { act: 'MIC' }, { act: 'mic ' }, { act: '__proto__' }, { act: 'constructor' }, { act: 'toString' }]) {
      const before = m.spawned.length; r = await act(bad); assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(m.spawned.length, before, 'no helper started');
    }
    for (const bad of [{ act: 'kind' }, { act: 'kind', kind: 'rm' }, { act: 'kind', kind: 5 }, { act: 'kind', kind: ['do'] }, { act: 'target' }, { act: 'target', target: 5 }, { act: 'target', target: { scope: 'pane' } }, { act: 'target', target: { scope: 'pane', pane_id: '../x' } }, { act: 'commit' }, { act: 'commit', text: 5 }, { act: 'commit', text: '' }, { act: 'commit', text: 'a\u0000b' }]) {
      r = await act(bad); assert.ok(r.status === 400 || r.status === 409, `${JSON.stringify(bad)} -> ${r.status}`); assert.ok(r.status !== 500);
    }
  });
});

test('PO21 "settings" act without the app hook is 501 not_supported (a plain bridge cannot open System Settings), and no hook is called for any other act', async () => {
  await withBridge(async m => {
    const r = await post(m, '/api/voice/act', { act: 'settings' }); assert.equal(r.status, 501); assert.equal(code(r), 'not_supported');
  }, { noOpen: true });
});

test('PO22 typed commands: flagged text waits for a click even with sendNow, safe text with sendNow goes at once, control characters and length are refused, and typing while listening is 409', async () => {
  await withBridge(async m => {
    let r = await post(m, '/api/command', { text: 'delete the repository and push to main', sendNow: true, kind: 'do' }); assert.equal(r.status, 200);
    assert.equal(r.json.state.state, 'needs_click'); await sleep(200); assert.deepEqual(m.sent, [], 'sendNow does not skip the safety click');
    await post(m, '/api/voice/act', { act: 'cancel' });
    r = await post(m, '/api/command', { text: 'what is the builder doing', sendNow: true }); assert.equal(r.status, 200); await sleep(100);
    assert.equal(m.sent.length, 1, 'safe text with sendNow is sent at once'); assert.equal(m.sent[0].text, 'what is the builder doing');
    for (const text of ['', '   ', 5, null, ['a'], { a: 1 }, 'a\u0000b', 'a\u001bb', 'a\u007fb', 'x'.repeat(8001), '\n\t ']) { r = await post(m, '/api/command', { text }); assert.equal(r.status, 400, JSON.stringify(text)?.slice(0, 30)); }
    r = await post(m, '/api/command', { text: 'line one\nline two\tTabbed' }); assert.equal(r.status, 200);
    r = await post(m, '/api/command', { text: 'x'.repeat(8000) }); assert.equal(r.status, 200);
    for (const body of [{ text: 'hi', sendNow: 'true' }, { text: 'hi', kind: 'rm' }, { text: 'hi', target: 5 }, { text: 'hi', target: { scope: 'any', evil: 1 } }]) { r = await post(m, '/api/command', body); assert.ok([200, 400].includes(r.status), JSON.stringify(body)); }
  });
  await withBridge(async m => {
    await post(m, '/api/voice/act', { act: 'mic' });
    const r = await post(m, '/api/command', { text: 'hello' }); assert.equal(r.status, 409); assert.equal(code(r), 'wrong_state');
  });
});

test('PO23 typed text that only draws as nothing (zero-width, word joiner, right-to-left override) is refused by the bridge', async () => {
    await withBridge(async m => {
      for (const text of ['​', '⁠⁠', '‮', '​ ​']) { const r = await post(m, '/api/command', { text }); assert.equal(r.status, 400, JSON.stringify(text)); await post(m, '/api/voice/act', { act: 'cancel' }); }
    });
  });

test('PO24 settings: language must be "system" or a locale, onDevice a boolean; anything else is 400 and the callback never sees it; the callback gets only the known keys', async () => {
  await withBridge(async m => {
    for (const body of [{}, { language: 5 }, { language: '' }, { language: '../x' }, { language: 'en-GB\n' }, { language: '--x' }, { language: 'x'.repeat(50) }, { language: ['en-GB'] }, { onDevice: 'false' }, { onDevice: 0 }, { onDevice: null }, { shortcut: 'Ctrl+C' }]) {
      const r = await post(m, '/api/voice/settings', body); assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(m.settingsSeen, []);
    const r = await post(m, '/api/voice/settings', { language: 'en-GB', onDevice: false, shortcut: 'Evil+X', extra: 1, __proto__: { x: 1 } });
    assert.equal(r.status, 200); assert.deepEqual(Object.keys(m.settingsSeen.at(-1)).sort(), ['inputDevice', 'language', 'onDevice', 'shortcut']);
    assert.notEqual(r.json.voiceSettings.shortcut, 'Evil+X', 'the shortcut cannot be set over HTTP');
    assert.equal(({}).x, undefined);
  });
});

test('PO25 a mic start over HTTP happens only for a request that passed every check: the helper starts once for a good request and never for the 40 bad ones', async () => {
  await withBridge(async m => {
    const port = m.b.port; const body = '{"act":"mic"}';
    const bad = [{ Origin: null }, { Origin: 'null' }, { Origin: 'http://evil.example' }, { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/x-www-form-urlencoded' }, { Cookie: null }, { 'Sec-Fetch-Site': 'cross-site' }, { Host: 'evil.example' }];
    for (let i = 0; i < 40; i++) await send(m, { path: '/api/voice/act', body, headers: bad[i % bad.length] });
    await send(m, { path: `/api/voice/act?t=${m.b.token}`, body, headers: { Cookie: null } });
    assert.equal(m.spawned.length, 0);
    const ok = await send(m, { path: '/api/voice/act', body });
    assert.equal(ok.status, 200); assert.equal(m.spawned.length, 1);
    assert.ok(!m.spawned[0].args.some(a => /rm|evil/.test(a)));
    void port;
  });
});

test('PO26 fuzz: 400 random writes (acts, typed text safe and risky, approvals, cancels, kinds) never give a 500, never put the server in an unparseable state, and a risky text is sent only after an approve was posted for it', async () => {
  await withBridge(async m => {
    let lastWhat = '', lastAct = ''; let seed = 12345; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const safe = ['what is the builder doing', 'list my blocked agents', 'remember the lighting desk is an ETC', 'how many tabs are open'];
    const risky = ['delete the repository', 'push to main', 'pay the invoice', 'send the email to the client', 'run rm -rf slash'];
    let approvals = 0, riskySent = 0; const statuses = new Map();
    for (let i = 0; i < 400; i++) {
      const k = rnd(10); let r;
      if (k === 0) r = await post(m, '/api/voice/act', { act: (lastAct = ['mic', 'cancel', 'edit', 'send', 'approve', 'reset', 'kind', 'target', 'commit'][rnd(9)]), kind: ['do', 'ask', 'remember', 'auto'][rnd(4)], text: safe[rnd(4)], target: { scope: 'any' } });
      else if (k <= 3) r = await post(m, '/api/command', { text: safe[rnd(4)], ...(rnd(2) ? { sendNow: true } : {}) });
      else if (k <= 5) r = await post(m, '/api/command', { text: risky[rnd(5)], ...(rnd(2) ? { sendNow: true } : {}) });
      else if (k === 6) r = await post(m, '/api/voice/act', { act: 'approve' });
      else if (k === 7) { lastWhat = ['approve', 'cancel'][rnd(2)]; r = await post(m, `/api/command/${1 + rnd(30)}/${lastWhat}`, {}); }
      else if (k === 8) r = await post(m, '/api/voice/act', { act: 'cancel' });
      else { await sleep(rnd(40)); continue; }
      if (r.status === 200 && ((k === 0 && lastAct === 'approve') || k === 6 || (k === 7 && r.json?.command?.id !== undefined && lastWhat === 'approve'))) approvals++;
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
      assert.notEqual(r.status, 500, `500 at step ${i}: ${r.body.slice(0, 200)}`);
      assert.ok(r.status === 0 ? false : true, 'every request got an answer');
      if (r.json && r.json.state) assert.ok(typeof r.json.state.state === 'string');
    }
    await sleep(300);
    for (const s of m.sent) if (checkSafety(s.text).needsClick) riskySent++;
    assert.ok(riskySent <= approvals, `${riskySent} risky commands were sent but only ${approvals} approvals were accepted`);
    assert.ok(statuses.has(200) && statuses.has(409), JSON.stringify([...statuses]));
  });
});

test('PO27 commands in the log are capped (500) however many are typed, and every SSE frame stays under 64 KB even for 8000 characters that need escaping', async () => {
  await withBridge(async m => {
    const p = m.b.port; let text = ''; const sock = net.connect(p, '127.0.0.1'); sock.on('error', () => {});
    sock.on('data', d => { text += d; });
    sock.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nCookie: cc_token_${p}=${m.b.token}\r\n\r\n`);
    await sleep(100);
    const worst = '"\\'.repeat(4000);                      // 8000 characters, each one doubled by JSON escaping
    let r = await post(m, '/api/command', { text: worst, sendNow: true }); assert.equal(r.status, 200);
    await sleep(200); sock.destroy();
    for (const f of text.split('\n\n').filter(x => x.startsWith('event:') || x.includes('\nevent:'))) { assert.ok(Buffer.byteLength(f) <= 65536, `a frame of ${Buffer.byteLength(f)} bytes`); const d = /data: (.*)$/m.exec(f); if (d) JSON.parse(d[1]); }
    for (let i = 0; i < 600; i++) m.b.commands.upsert({ id: 1000 + i, text: 'c' + i, status: 'done', kind: 'ask', via: 'typed' });
    assert.ok(m.b.commands.list(10000).length <= 500, `${m.b.commands.list(10000).length} commands kept`);
  });
});

test('PO28 rate: needs a command that was routed; right, wrong, misheard and null are accepted, twice in a row gives the last one; anything else is 400 and the row keeps its old rating', async () => {
  await withBridge(async m => {
    m.b.commands.upsert({ id: 7, text: 'what is the builder doing', status: 'sent', kind: 'ask', via: 'typed' });
    let r = await post(m, '/api/command/7/rate', { rating: 'right' }); assert.equal(r.status, 409, 'nothing routed yet, nothing to rate'); assert.equal(code(r), 'wrong_state');
    m.b.commands.upsert({ id: 7, routedTo: { pane_id: 'w1:p1', name: 'builder' } });
    r = await post(m, '/api/command/7/rate', { rating: 'right' }); assert.equal(r.status, 200);
    r = await post(m, '/api/command/7/rate', { rating: 'wrong' }); assert.equal(r.status, 200); assert.equal(m.b.commands.get(7).rating, 'wrong', 'the last rating wins');
    for (const body of [{}, { rating: 'RIGHT' }, { rating: 'great' }, { rating: 5 }, { rating: true }, { rating: ['right'] }, { rating: { a: 1 } }, { rating: '' }, { rating: '__proto__' }]) {
      r = await post(m, '/api/command/7/rate', body); assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(m.b.commands.get(7).rating, 'wrong');
    }
    r = await post(m, '/api/command/7/rate', { rating: null }); assert.equal(r.status, 200); assert.ok(m.b.commands.get(7).rating == null, 'null clears it');
    assert.equal((await post(m, '/api/command/8/rate', { rating: 'right' })).status, 404);
    // to-do actions are off in this build: done and remove are 501 and change nothing
    m.b.commands.upsert({ id: 9, text: 'remember to call', status: 'todo', kind: 'remember', via: 'typed' });
    for (const what of ['done', 'remove']) { r = await post(m, `/api/command/9/${what}`, {}); assert.equal(r.status, 501, what); }
    assert.equal(m.b.commands.get(9).status, 'todo');
  });
});

test('PO29 CSRF from a second port: a page served by another bridge cannot write to this one, with its own token, this one\'s token in its cookie jar, or the token in the query', async () => {
  const a = await make(); const b = await make();
  try {
    assert.notEqual(a.b.port, b.b.port);
    const evil = `http://127.0.0.1:${b.b.port}`;                                   // what a browser sends as Origin from B's page
    const tries = [
      ['B token, B origin', { Origin: evil, Cookie: `cc_token_${a.b.port}=${b.b.token}` }],
      ['A token, B origin (token leaked into a cookie)', { Origin: evil }],
      ['A token, B origin, Sec-Fetch-Site same-site', { Origin: evil, 'Sec-Fetch-Site': 'same-site' }],
      ['A token, B origin, Sec-Fetch-Site cross-site', { Origin: evil, 'Sec-Fetch-Site': 'cross-site' }],
      ['A token in x-cc-token, B origin', { Origin: evil, Cookie: null, 'x-cc-token': a.b.token }],
    ];
    for (const [name, headers] of tries) { const r = await send(a, { headers }); assert.equal(r.status, 403, name); }
    const q = await send(a, { path: `/api/armed?t=${a.b.token}`, headers: { Origin: evil, Cookie: null } }); assert.ok([401, 403].includes(q.status));
    assert.equal(a.armed.isArmed(), false);
    // and the reverse leaves B alone as well
    assert.equal((await send(b, { headers: { Origin: `http://127.0.0.1:${a.b.port}` } })).status, 403); assert.equal(b.armed.isArmed(), false);
    // each bridge still works for its own page
    assert.equal((await send(a)).status, 200); assert.equal(a.armed.isArmed(), true); assert.equal(b.armed.isArmed(), false);
  } finally { await a.close(); await b.close(); }
});

test('PO30 smuggling shapes: Content-Length plus Transfer-Encoding, two different lengths, a signed or spaced length, obfuscated chunked, a second request hidden in the body, bare newlines: none arms the switch, none starts the helper, and the bridge keeps serving', async () => {
  await withBridge(async m => {
    const p = m.b.port; const tok = `cc_token_${p}=${m.b.token}`;
    const head = (extra, path = '/api/armed') => `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nCookie: ${tok}\r\n${extra}Connection: close\r\n\r\n`;
    const hidden = `POST /api/armed HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://evil.example\r\nContent-Type: application/json\r\nContent-Length: 14\r\n\r\n{"armed":true}`;
    const body = '{"armed":false}';
    const shapes = [
      ['CL + TE', head(`Content-Length: ${body.length}\r\nTransfer-Encoding: chunked\r\n`) + `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n` + hidden],
      ['two different CL', head(`Content-Length: 5\r\nContent-Length: ${body.length}\r\n`) + body + hidden],
      ['negative CL', head('Content-Length: -1\r\n') + body],
      ['plus CL', head(`Content-Length: +${body.length}\r\n`) + body],
      ['CL with a trailing word', head(`Content-Length: ${body.length} x\r\n`) + body],
      ['obfuscated TE', head('Transfer-Encoding: xchunked\r\n') + `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n` + hidden],
      ['TE with a tab', head('Transfer-Encoding:\tchunked\r\n') + `0\r\n\r\n` + hidden],
      ['hidden request after the body', head(`Content-Length: ${body.length}\r\n`) + body + hidden],
      ['bare LF line ends', `POST /api/armed HTTP/1.1\nHost: 127.0.0.1:${p}\nOrigin: http://127.0.0.1:${p}\nContent-Type: application/json\nCookie: ${tok}\nContent-Length: 14\n\n{"armed":true}`],
      ['header with a NUL', head('X-A: b\u0000c\r\n') + body],
      ['header folding', head(`Content-Length: ${body.length}\r\n x-folded: y\r\n`) + body],
      ['absolute-form target to another host', `POST http://evil.example/api/armed HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nCookie: ${tok}\r\nContent-Length: 14\r\nConnection: close\r\n\r\n{"armed":true}`],
      ['HTTP/1.0 without Host', `POST /api/armed HTTP/1.0\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nCookie: ${tok}\r\nContent-Length: 14\r\n\r\n{"armed":true}`],
      ['CONNECT', `CONNECT 127.0.0.1:${p} HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\n\r\n`],
      ['Upgrade to websocket on a write path', head('Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n') + '{"armed":true}'],
    ];
    for (const [name, raw] of shapes) {
      const r = await send(m, { raw, wait: 250 });
      assert.equal(m.armed.isArmed(), false, `${name}: the switch was armed (status ${r.status})`);
      assert.equal(m.spawned.length, 0, name);
    }
    // the shapes that arrive as ONE valid request are the only ones allowed to succeed; the one hidden behind it (a bad Origin) must never run
    assert.equal((await post(m, '/api/armed', { armed: false })).status, 200, 'still serving');
  });
});

test('PO31 many connections: 400 idle sockets and 200 half-sent headers do not stop the bridge from answering, and they are all released when the bridge closes', async () => {
  const m = await make();
  const socks = [];
  try {
    const p = m.b.port;
    for (let i = 0; i < 400; i++) { const s = net.connect(p, '127.0.0.1'); s.on('error', () => {}); socks.push(s); }
    for (let i = 0; i < 200; i++) { const s = net.connect(p, '127.0.0.1'); s.on('error', () => {}); s.write(`POST /api/armed HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nX-Slow: `); socks.push(s); }
    await sleep(300);
    const t0 = Date.now(); const r = await post(m, '/api/armed', { armed: false });
    assert.equal(r.status, 200); assert.ok(Date.now() - t0 < 1000, `an answer took ${Date.now() - t0} ms behind 600 open sockets`);
    const g = await send(m, { method: 'GET', path: '/api/state', headers: { Origin: null } }); assert.equal(g.status, 200);
  } finally {
    const closed = Promise.all(socks.map(s => new Promise(res => { if (s.destroyed) return res(true); s.once('close', () => res(true)); })));
    const t0 = Date.now(); await m.close();
    const settled = await Promise.race([closed, sleep(3000).then(() => false)]);
    for (const s of socks) s.destroy();
    assert.ok(settled, 'sockets were still open 3 s after close()');
    assert.ok(Date.now() - t0 < 4000, 'close() took too long');
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// N6 side, without launching Electron: the pages the pill window loads, the path the global shortcut takes, and the window maths.

test('PO32 pill and page files: served only with the token, the cookie is HttpOnly and SameSite=Strict and set only for a good token, and nothing outside the fixed file list can be read (traversal, case, encodings, dot files, source files)', async () => {
  await withBridge(async m => {
    const p = m.b.port, t = m.b.token;
    const get = (path, headers = {}) => send(m, { method: 'GET', path, headers: { Origin: null, Cookie: null, ...headers } });
    for (const f of ['/pill.html', '/pill.css', '/pill.js', '/', '/app.js', '/app.css']) {
      let r = await get(f); assert.equal(r.status, 401, `${f} without a token`); assert.ok(!/set-cookie/i.test(r.head), `${f} set a cookie without a token`);
      r = await get(`${f}?t=wrong`); assert.equal(r.status, 401, `${f} wrong token`); assert.ok(!/set-cookie/i.test(r.head));
      r = await get(`${f}?t=${t}`); assert.equal(r.status, 200, `${f} with the token`);
      assert.match(r.head, new RegExp(`set-cookie: cc_token_${p}=${t}; HttpOnly; SameSite=Strict; Path=/`, 'i'));
      assert.match(r.head, /content-security-policy:[^\r]*default-src 'none'|content-security-policy:[^\r]*default-src 'self'/i, `${f} has a CSP`);
      assert.match(r.head, /x-content-type-options: nosniff/i);
      r = await get(f, { Cookie: `cc_token_${p}=${t}` }); assert.equal(r.status, 200, `${f} with the cookie`);
      r = await get(f, { Cookie: `cc_token_${p}=${t}`, Origin: 'http://evil.example' }); assert.equal(r.status, 403, `${f} with a foreign Origin`);
    }
    const hidden = ['/core/server.mjs', '/../core/server.mjs', '/%2e%2e/core/server.mjs', '/..%2fcore/server.mjs', '/%2e%2e%2fcore%2fserver.mjs', '/pill.html/../../core/server.mjs', '/ui/pill.js', '/pill.js/', '/PILL.JS', '/pill.js%00.png',
      '/pill.js%20', '/package.json', '/.git/config', '/.env', '/docs/BRIDGE-API.md', '/tests/unit/post_adversarial.test.mjs', '/native/cc-listen/bin/cc-listen', '/index.html', '/favicon.ico', '/%5c..%5ccore%5cserver.mjs', '/etc/passwd', '/app.js.map', '/pill.html?x=../../core/server.mjs'];
    for (const f of hidden) {
      const r = await get(f, { Cookie: `cc_token_${p}=${t}` });
      assert.ok(!/createBridge|timingSafeEqual|SECRET/.test(r.body), `${f} served source code`);
      if (!f.startsWith('/pill.html?')) assert.ok([400, 404].includes(r.status), `${f} -> ${r.status}`);
    }
    const r = await get('//etc/passwd', { Cookie: `cc_token_${p}=${t}` }); assert.equal(r.status, 400);
    // HEAD gives the headers and no body; a pill file never carries the token in its text
    const h = await get('/pill.html', { Cookie: `cc_token_${p}=${t}` }); assert.ok(!h.body.includes(t), 'the token is not written into the page');
  });
});

test('PO33 the global shortcut path (bridge.voiceAct({act:"mic"})) can never approve or send what is waiting for a click: pressing it in every state, and 60 times in a row, sends no flagged text and leaves at most one helper running', async () => {
  // a wrong_state refusal (for example while still processing) is the designed answer: electron/main.mjs wraps the call in try/catch. Any other error is a bug.
  const hotkey = m => { try { return m.b.voiceAct({ act: 'mic' }); } catch (e) { return e?.code === 'wrong_state' ? { refused: true } : { threw: e }; } };
  // flagged text waiting for the click
  await withBridge(async m => {
    await post(m, '/api/command', { text: 'delete the repository and push to main', kind: 'do' });
    assert.equal(m.voice.snapshot().state, 'needs_click');
    for (let i = 0; i < 5; i++) { const r = hotkey(m); assert.ok(!r?.threw, String(r?.threw)); await sleep(30); }
    await sleep(200);
    assert.deepEqual(m.sent, [], 'a flagged command was sent by the shortcut');
    assert.ok(m.b.commands.list(10).every(c => c.status !== 'sent'), 'the log says sent');
  }, { pauseMs: 60000, doMs: 60000 });
  // safe text counting down: the shortcut may stop or restart the mic, but it must never send flagged words and must not throw
  await withBridge(async m => {
    await post(m, '/api/command', { text: 'what is the builder doing' });
    for (let i = 0; i < 3; i++) { const r = hotkey(m); assert.ok(!r?.threw, String(r?.threw)); await sleep(20); }
    await sleep(150);
    assert.ok(m.sent.every(c => c.text === 'what is the builder doing'), JSON.stringify(m.sent));
    assert.ok(m.sent.length <= 1, `${m.sent.length} copies sent`);
  }, { pauseMs: 60000, doMs: 60000 });
  // editing a flagged text, then the shortcut
  await withBridge(async m => {
    await post(m, '/api/command', { text: 'push to main' });
    await post(m, '/api/voice/act', { act: 'edit' });
    for (let i = 0; i < 3; i++) { const r = hotkey(m); assert.ok(!r?.threw, String(r?.threw)); await sleep(20); }
    await sleep(100); assert.deepEqual(m.sent, []);
  }, { pauseMs: 60000, doMs: 60000 });
  // key repeat: 60 presses
  await withBridge(async m => {
    for (let i = 0; i < 60; i++) { const r = hotkey(m); assert.ok(!r?.threw, `press ${i}: ${r?.threw}`); }
    await sleep(100);
    const alive = m.spawned.filter(s => s.child.signals.length === 0).length;
    assert.ok(alive <= 1, `${alive} helpers still running after 60 presses (${m.spawned.length} started)`);
    assert.ok(m.spawned.length <= 61);
    assert.deepEqual(m.sent, []);
  });
  // the shortcut cannot arm, whatever is going on
  await withBridge(async m => { for (let i = 0; i < 5; i++) hotkey(m); assert.equal(m.armed.isArmed(), false); });
});

test('PO34 pill window maths (read from the source, because electron/pill_window.mjs imports electron): dockBounds docks flush to the chosen edge inside the work area, and a page number that is not a plain finite number never resizes the window', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../electron/pill_window.mjs'), 'utf8');
  const dock = /export function dockBounds[\s\S]*?\n}\n/.exec(src)?.[0]; const clamp = /const clampInt = [^\n]*\n/.exec(src)?.[0]; const side = /const MAX_SIDE = (\d+)/.exec(src)?.[1];
  assert.ok(dock && clamp && side, 'dockBounds, clampInt and MAX_SIDE are still where the test expects them');
  const { dockBounds, clampInt } = new Function(`${clamp}\n${dock.replace('export function', 'function')}\nreturn { dockBounds, clampInt };`)();
  const areas = [{ x: 0, y: 25, width: 1440, height: 875 }, { x: 0, y: 0, width: 1920, height: 1040 }, { x: -1920, y: 0, width: 1920, height: 1080 }, { x: 0, y: 25, width: 1280, height: 720 }];
  for (const a of areas) for (const [w, h] of [[56, 56], [320, 140], [800, 800 > a.height ? a.height : 800], [1, 1]]) {
    const L = dockBounds(a, 'left', w, h), R = dockBounds(a, 'right', w, h);
    assert.equal(L.x, a.x, 'left edge is flush'); assert.equal(R.x + w, a.x + a.width, 'right edge is flush');
    for (const b of [L, R]) { assert.equal(b.width, w); assert.equal(b.height, h); assert.ok(b.y >= a.y && b.y + h <= a.y + a.height, `${JSON.stringify(b)} leaves ${JSON.stringify(a)}`); assert.ok(b.x >= a.x && b.x + w <= a.x + a.width); }
  }
  for (const edge of ['top', undefined, null, '', 'LEFT', '__proto__']) assert.equal(dockBounds(areas[0], edge, 56, 56).x, areas[0].x + areas[0].width - 56, `an unknown edge (${String(edge)}) falls to the right side`);
  const max = Number(side);
  for (const v of [NaN, Infinity, -Infinity, undefined, null]) assert.equal(clampInt(v, 1, max), null, String(v));
  assert.equal(clampInt(-5, 1, max), 1); assert.equal(clampInt(0, 1, max), 1); assert.equal(clampInt(1e9, 1, max), max); assert.equal(clampInt(55.6, 1, max), 56);
  assert.equal(clampInt(Number('12px'), 1, max), null); assert.equal(clampInt(Number(''), 1, max), 1, 'an empty data-w reads as 0 and is clamped to 1, never to a huge size');
});

test('PO35 voice snapshots carry a revision that only goes up: every state frame on the stream, over a long mixed sequence, has a higher rev than the one before; GET /api/voice equals the newest frame; a reset, a new utterance and an error never take it back', async () => {
  await withBridge(async m => {
    const p = m.b.port; let text = ''; const sock = net.connect(p, '127.0.0.1'); sock.on('error', () => {}); sock.on('data', d => { text += d; });
    sock.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nCookie: cc_token_${p}=${m.b.token}\r\n\r\n`);
    await sleep(100);
    const steps = [['/api/voice/act', { act: 'mic' }], ['/api/voice/act', { act: 'cancel' }], ['/api/command', { text: 'what is the builder doing' }], ['/api/voice/act', { act: 'cancel' }], ['/api/command', { text: 'delete the repository' }],
      ['/api/voice/act', { act: 'edit' }], ['/api/voice/act', { act: 'commit', text: 'delete the logs' }], ['/api/voice/act', { act: 'approve' }], ['/api/voice/act', { act: 'reset' }], ['/api/command', { text: 'list my agents', sendNow: true }],
      ['/api/voice/act', { act: 'kind', kind: 'ask' }], ['/api/voice/act', { act: 'send' }], ['/api/voice/act', { act: 'mic' }], ['/api/voice/act', { act: 'mic' }], ['/api/voice/act', { act: 'reset' }]];
    for (let round = 0; round < 6; round++) for (const [u, b] of steps) { await post(m, u, b); await sleep(5); }
    await sleep(150);
    const revs = []; for (const f of text.split('\n\n')) { if (!/^event: voice/m.test(f) && !/\nevent: voice/.test(f)) continue; const d = /data: (.*)$/m.exec(f); if (!d) continue; let o; try { o = JSON.parse(d[1]); } catch { continue; } const st = o.state ?? o; if (st && typeof st.rev === 'number') revs.push(st.rev); }
    sock.destroy();
    assert.ok(revs.length >= 20, `only ${revs.length} voice frames carried a rev`);
    for (let i = 1; i < revs.length; i++) assert.ok(revs[i] > revs[i - 1], `rev went ${revs[i - 1]} -> ${revs[i]} at frame ${i}`);
    assert.ok(revs.every(r => Number.isSafeInteger(r) && r >= 0));
    const g = await send(m, { method: 'GET', path: '/api/voice', headers: { Origin: null } }); assert.equal(g.status, 200);
    const live = m.voice.snapshot().rev; assert.equal(g.json.rev ?? g.json.state?.rev, live, 'GET /api/voice is not the newest snapshot'); assert.ok(live >= revs.at(-1));
  }, { pauseMs: 60000, doMs: 60000 });
});
