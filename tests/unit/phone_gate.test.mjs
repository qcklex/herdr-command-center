import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fc from 'fast-check';
import { createPhoneGate, boardOf, rowOf, LIMITS } from '../../phone/gate.mjs';
import { createDevices } from '../../phone/devices.mjs';

const MODEL = { workspaces: [{ label: 'Dev', status: 'working', tabs: [{ label: 'app', panes: [{ agent: 'claude', name: 'builder', status: 'blocked', cwd: '/Users/x/secret', id: 'w1:p1' }, { agent: null, status: 'idle' }] }] }] };
const ROW = { id: 7, text: 'status of the builder', status: 'done', kind: 'ask', via: 'typed', reason: null, reply: 'builder: all green', routedTo: { pane_id: 'w1:p1', name: 'builder' }, createdAt: 5, safety: { categories: [], explain: '' }, steps: [{ key: 'agent' }], candidates: [{ pane_id: 'w1:p2' }], target: { scope: 'any' } };

const gates = [];
after(() => Promise.all(gates.map(g => g.close())));

async function up(o = {}) {
  const devices = o.devices ?? createDevices();
  const sent = [], subs = new Set(), boardSubs = new Set();
  const rows = o.rows ?? [ROW];
  const gate = await createPhoneGate({
    devices, port: 0, hosts: () => o.hosts ?? [], heartbeatMs: 1e6,
    getModel: () => MODEL, onBoard: fn => { boardSubs.add(fn); return () => boardSubs.delete(fn); },
    commands: { list: n => rows.slice(0, n), subscribe: fn => { subs.add(fn); return () => subs.delete(fn); } },
    submit: o.submit ?? (text => { sent.push(text); return { ok: true }; }),
  });
  gates.push(gate);
  const origin = `http://127.0.0.1:${gate.port}`;
  const req = (method, path, { body, headers = {}, raw } = {}) => new Promise((resolve, reject) => {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port: gate.port, method, path, headers: { host: `127.0.0.1:${gate.port}`, ...(method === 'POST' && { origin, 'content-type': 'application/json' }), ...headers } }, res => {
      let out = ''; res.setEncoding('utf8'); res.on('data', d => { out += d; if (res.headers['content-type']?.startsWith('text/event-stream')) { res.destroy(); resolve({ status: res.statusCode, headers: res.headers, text: out }); } });
      res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, text: out, json }); });
    });
    r.on('error', reject); r.end(data);
  });
  const pair = async (name = 'iPhone') => { const r = await req('POST', '/api/pair', { body: { code: devices.newCode().code, name } }); return String(r.headers['set-cookie']?.[0] ?? '').split(';')[0]; };
  return { gate, devices, sent, subs, boardSubs, req, pair, origin, rows };
}

test('PG01 the page and its files are served to anyone who can reach the door, with a strict content policy and no caching', async () => {
  const t = await up();
  for (const [p, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css'], ['/icon.svg', 'image/svg+xml'], ['/manifest.webmanifest', 'application/manifest+json']]) {
    const r = await t.req('GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers['content-type'], new RegExp('^' + type.replace('+', '\\+')));
    assert.match(r.headers['content-security-policy'], /default-src 'none'.*frame-ancestors 'none'/);
    assert.equal(r.headers['cache-control'], 'no-store');
  }
  await t.gate.close();
});

test('PG02 without pairing: the session says so and every data call is 401', async () => {
  const t = await up();
  assert.deepEqual((await t.req('GET', '/api/session')).json, { ok: true, paired: false, name: null });
  for (const p of ['/api/board', '/api/commands', '/events']) assert.equal((await t.req('GET', p)).status, 401, p);
  assert.equal((await t.req('POST', '/api/command', { body: { text: 'hello' } })).status, 401);
  assert.equal((await t.req('POST', '/api/forget', { body: {} })).status, 401);
  assert.deepEqual(t.sent, []);
  await t.gate.close();
});

test('PG03 pairing sets a cookie the page cannot read; with it the phone reads the board and the log and sends a command', async () => {
  const t = await up();
  const code = t.devices.newCode().code;
  const r = await t.req('POST', '/api/pair', { body: { code, name: 'the user phone' } });
  assert.equal(r.status, 200);
  assert.equal(JSON.stringify(r.json).includes('.'), false);
  const set = r.headers['set-cookie'][0];
  assert.match(set, /^cc_phone=[a-f0-9]{12}\.[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=31536000$/);
  const cookie = set.split(';')[0];
  assert.deepEqual((await t.req('GET', '/api/session', { headers: { cookie } })).json, { ok: true, paired: true, name: 'the user phone' });
  assert.deepEqual((await t.req('GET', '/api/board', { headers: { cookie } })).json, { ok: true, spaces: [{ label: 'Dev', status: 'working', tabs: [{ label: 'app', agents: [{ name: 'builder', status: 'blocked' }] }] }] });
  const rows = (await t.req('GET', '/api/commands', { headers: { cookie } })).json.commands;
  assert.deepEqual(rows, [{ id: 7, text: 'status of the builder', status: 'done', kind: 'ask', via: 'typed', reason: null, reply: 'builder: all green', to: 'builder', at: 5, why: '' }]);
  assert.equal((await t.req('POST', '/api/command', { body: { text: '  what is\nthe status  ' }, headers: { cookie } })).status, 200);
  assert.deepEqual(t.sent, ['what is the status']);
  await t.gate.close();
});

test('PG04 a wrong code is 403, no code is 409, and neither sets a cookie', async () => {
  const t = await up();
  const none = await t.req('POST', '/api/pair', { body: { code: 'ABCDEFGH' } });
  assert.equal(none.status, 409); assert.equal(none.json.error.code, 'no_code');
  t.devices.newCode();
  const wrong = await t.req('POST', '/api/pair', { body: { code: 'ABCDEFGH' } });
  assert.equal(wrong.status, 403); assert.equal(wrong.headers['set-cookie'], undefined);
  await t.gate.close();
});

test('PG05 only the loopback name and the listed Tailscale name are answered; a listed name gets a Secure cookie and needs an https origin', async () => {
  const t = await up({ hosts: ['mac.tail1234.ts.net'] });
  for (const host of ['evil.example', 'mac.tail1234.ts.net.evil.example', '127.0.0.1', `127.0.0.1:${t.gate.port + 1}`, 'mac.tail1234.ts.net:8443', 'mac.tail1234.ts.net.', ' ']) {
    assert.equal((await t.req('GET', '/', { headers: { host } })).status, 403, host);
  }
  assert.equal((await t.req('GET', '/', { headers: { host: 'MAC.tail1234.ts.net', 'tailscale-user-login': 'alex@example.com' } })).status, 200);
  const code = t.devices.newCode().code;
  const ts = { host: 'mac.tail1234.ts.net', 'tailscale-user-login': 'Alex@Example.com' };
  const bad = await t.req('POST', '/api/pair', { body: { code }, headers: { ...ts, origin: 'http://mac.tail1234.ts.net' } });
  assert.equal(bad.status, 403);
  const ok = await t.req('POST', '/api/pair', { body: { code }, headers: { ...ts, origin: 'https://mac.tail1234.ts.net' } });
  assert.equal(ok.status, 200);
  assert.match(ok.headers['set-cookie'][0], /; Secure$/);
  await t.gate.close();
});

test('PG15 through Tailscale a request must carry the signed-in account Tailscale adds, and a phone key only works for the account that paired it', async () => {
  const t = await up({ hosts: ['mac.tail1234.ts.net'] });
  const host = 'mac.tail1234.ts.net', origin = 'https://mac.tail1234.ts.net';
  for (const login of [undefined, '', 'nobody', 'a b@c']) {
    const r = await t.req('GET', '/', { headers: { host, ...(login !== undefined && { 'tailscale-user-login': login }) } });
    assert.equal(r.status, 403, String(login)); assert.equal(r.json.error.code, 'no_identity');
  }
  const paired = await t.req('POST', '/api/pair', { body: { code: t.devices.newCode().code }, headers: { host, origin, 'tailscale-user-login': 'alex@example.com' } });
  const cookie = paired.headers['set-cookie'][0].split(';')[0];
  assert.equal(t.devices.list()[0].login, 'alex@example.com');
  assert.equal((await t.req('GET', '/api/board', { headers: { host, cookie, 'tailscale-user-login': 'alex@example.com' } })).status, 200);
  assert.equal((await t.req('GET', '/api/board', { headers: { host, cookie, 'tailscale-user-login': 'guest@example.com' } })).status, 401);
  assert.equal((await t.req('POST', '/api/command', { body: { text: 'go' }, headers: { host, origin, cookie, 'tailscale-user-login': 'guest@example.com' } })).status, 401);
  assert.deepEqual(t.sent, []);
  await t.gate.close();
});

test('PG06 a write from another site, without an origin, or not as JSON is refused before anything is sent', async () => {
  const t = await up();
  const cookie = await t.pair();
  const body = { text: 'delete everything' };
  assert.equal((await t.req('POST', '/api/command', { body, headers: { cookie, origin: 'https://evil.example' } })).status, 403);
  assert.equal((await t.req('POST', '/api/command', { body, headers: { cookie, origin: '' } })).status, 403);
  assert.equal((await t.req('POST', '/api/command', { body, headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await t.req('POST', '/api/command', { body, headers: { cookie, 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await t.req('POST', '/api/command', { raw: '{nope', headers: { cookie } })).status, 400);
  assert.equal((await t.req('POST', '/api/command', { raw: '[]', headers: { cookie } })).status, 400);
  assert.equal((await t.req('PUT', '/api/command', { headers: { cookie } })).status, 405);
  assert.deepEqual(t.sent, []);
  await t.gate.close();
});

test('PG07 empty, too long and too large commands are refused with plain words; a busy Mac is 409 with its own message', async () => {
  const t = await up({ submit: () => ({ ok: false, message: 'The Mac is in the middle of another command.' }) });
  const cookie = await t.pair();
  assert.equal((await t.req('POST', '/api/command', { body: { text: ' \n ' }, headers: { cookie } })).status, 400);
  assert.equal((await t.req('POST', '/api/command', { body: { text: 7 }, headers: { cookie } })).status, 400);
  assert.equal((await t.req('POST', '/api/command', { body: { text: 'x'.repeat(LIMITS.text + 1) }, headers: { cookie } })).status, 413);
  await new Promise(r => setTimeout(r, 1100));
  assert.equal((await t.req('POST', '/api/command', { body: { text: 'x'.repeat(LIMITS.body) }, headers: { cookie } })).status, 413);
  const busy = await t.req('POST', '/api/command', { body: { text: 'go' }, headers: { cookie } });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.error.message, 'The Mac is in the middle of another command.');
  await t.gate.close();
});

test('PG08 the door has no way to approve, act, read a file or reach the desktop API', async () => {
  const t = await up();
  const cookie = await t.pair();
  for (const p of ['/api/voice/act', '/api/action/run', '/api/armed', '/api/attachments', '/api/command/7/ok', '/api/preview/image', '/api/features', '/../package.json', '/%2e%2e/package.json', '/app.js/../../gate.mjs', '/devices.mjs']) {
    assert.equal((await t.req('GET', p, { headers: { cookie } })).status, 404, p);
    assert.equal((await t.req('POST', p, { body: {}, headers: { cookie } })).status, 404, p);
    await new Promise(r => setTimeout(r, 420));
  }
  const src = fs.readFileSync(new URL('../../phone/gate.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/url\.pathname === '([^']+)'/g)].map(m => m[1]).sort(), ['/api/board', '/api/command', '/api/commands', '/api/forget', '/api/pair', '/api/session', '/events']);
  assert.match(src, /server\.listen\(port, '127\.0\.0\.1'/);
  assert.equal((src.match(/\.listen\(/g) || []).length, 1);
  assert.deepEqual([...src.matchAll(/^import .* from '([^']+)';$/gm)].map(m => m[1]), ['node:fs', 'node:http', 'node:path', 'node:url']);
  await t.gate.close();
});

test('PG09 more than 5 writes in a second from one phone are 429', async () => {
  const t = await up();
  const cookie = await t.pair();
  await new Promise(r => setTimeout(r, 1100));
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await t.req('POST', '/api/command', { body: { text: 'go' }, headers: { cookie } })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429, 429]);
  await t.gate.close();
});

test('PG10 the stream starts with the board and the log, and a removed phone is cut off and locked out', async () => {
  const t = await up();
  const cookie = await t.pair();
  const first = await t.req('GET', '/events', { headers: { cookie } });
  assert.match(first.text, /^event: board\ndata: \{"spaces":\[.*\n\nevent: commands\ndata: \{"commands":\[/);
  assert.equal((await t.req('GET', '/events', { headers: { cookie, origin: 'https://evil.example' } })).status, 403);
  const open = new Promise(resolve => {
    http.get({ host: '127.0.0.1', port: t.gate.port, path: '/events', headers: { cookie } }, res => { res.resume(); res.on('end', () => resolve('ended')); });
  });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(t.gate.streams() >= 1, true);
  t.devices.revoke(t.devices.list()[0].id);
  assert.equal(await open, 'ended');
  assert.equal((await t.req('GET', '/api/board', { headers: { cookie } })).status, 401);
  await t.gate.close();
});

test('PG11 unpairing from the phone removes the phone and clears the cookie', async () => {
  const t = await up();
  const cookie = await t.pair();
  const r = await t.req('POST', '/api/forget', { body: {}, headers: { cookie } });
  assert.equal(r.status, 200);
  assert.match(r.headers['set-cookie'][0], /^cc_phone=; .*Max-Age=0/);
  assert.deepEqual(t.devices.list(), []);
  await t.gate.close();
});

test('PG12 what leaves for the phone: no pane ids, folders, steps or candidates; a held command says why', () => {
  const out = JSON.stringify([boardOf(MODEL), rowOf(ROW)]);
  for (const hidden of ['w1:p1', 'w1:p2', '/Users/x/secret', 'steps', 'candidates', 'target']) assert.equal(out.includes(hidden), false, hidden);
  assert.equal(rowOf({ ...ROW, status: 'needs_ok', safety: { explain: 'This deletes files.' } }).why, 'This deletes files.');
});

test('PG13 property: any model and any row give bounded, plain output and never throw', () => {
  fc.assert(fc.property(fc.anything(), m => { const b = boardOf(m); return Array.isArray(b.spaces) && b.spaces.length <= 60; }));
  fc.assert(fc.property(fc.dictionary(fc.string(), fc.anything()), c => { const r = rowOf(c); return typeof r.text === 'string' && r.text.length <= 8000 && (r.reply === null || r.reply.length <= 4000); }));
});

test('PG14 the phone page writes text only, loads nothing from outside and has no inline script', () => {
  const dir = new URL('../../phone/ui/', import.meta.url);
  const js = fs.readFileSync(new URL('app.js', dir), 'utf8'), html = fs.readFileSync(new URL('index.html', dir), 'utf8');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(html + js, /https?:\/\//);
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map(m => m[0]), ['<script src="/app.js">']);
  assert.doesNotMatch(html, / on[a-z]+=| style=/);
  assert.deepEqual([...js.matchAll(/call\('(?:GET|POST)', '([^']+)'/g)].map(m => m[1]).sort(), ['/api/command', '/api/forget', '/api/pair', '/api/session', '/api/session']);
});
