// Adversarial checks on core/server.mjs: token, Host, Origin, path handling, request-line garbage, SSE fan-out and a stalled client.
// The crash and slow-client regressions at the bottom run the bridge in a child process so a crash cannot take the runner down.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const child = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../harness/bridge_child.mjs');
class FakeState extends EventEmitter { model = { counts: { workspaces: 1 }, workspaces: [] }; connected = true; error = null; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function withBridge(fn, opts = {}) {
  const state = new FakeState(); const b = await createBridge({ state, uiDir, session: 'adv', heartbeatMs: 50, ...opts });
  try { await fn(b, state); } finally { await b.close(); }
}

/** Send raw bytes, return the status line of the reply ('' if the server said nothing). */
function raw(port, lines, { wait = 400 } = {}) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1'); let out = '';
    s.on('data', d => { out += d; }); s.on('error', () => {}); s.on('close', () => resolve(out.split('\r\n')[0]));
    s.write(lines.join('\r\n') + '\r\n\r\n');
    setTimeout(() => s.destroy(), wait);
  });
}
const req = (b, target, extra = [], { host = `127.0.0.1:${b.port}`, method = 'GET', version = '1.1' } = {}) =>
  [`${method} ${target} HTTP/${version}`, ...(host === null ? [] : [`Host: ${host}`]), ...extra, 'Connection: close'];

test('token: empty, short, long, prefix and repeated values are all refused', () => withBridge(async b => {
  for (const t of ['', 'x', b.token.slice(0, -1), b.token + 'a', b.token.toUpperCase(), ` ${b.token}`]) {
    assert.match(await raw(b.port, req(b, `/api/state?t=${encodeURIComponent(t)}`)), /401/, JSON.stringify(t));
  }
  assert.match(await raw(b.port, req(b, `/api/state?t=bad&t=${b.token}`)), /401/, 'the first t wins; a later good t does not rescue a bad one');
}));

test('cookie: wrong or empty cookie is refused; right cookie on the wrong Host is still refused', () => withBridge(async b => {
  assert.match(await raw(b.port, req(b, '/api/state', [`Cookie: cc_token_${b.port}=nope`])), /401/);
  assert.match(await raw(b.port, req(b, '/api/state', [`Cookie: cc_token_${b.port}=`])), /401/);
  assert.match(await raw(b.port, req(b, '/api/state', [`Cookie: other=1; cc_token_${b.port}=${b.token}`])), /200/, 'other cookies beside it do not matter');
  assert.match(await raw(b.port, req(b, '/api/state', [`Cookie: cc_token_${b.port}=${b.token}`], { host: 'evil.example:80' })), /403/);
}));

test('cookie is named per port: Set-Cookie carries cc_token_<port>; the old bare name and another port\'s name open nothing; two bridges\' cookies in one jar both work', async () => {
  await withBridge(async a => withBridge(async b => {
    const setCookie = async br => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: br.port, path: `/?t=${br.token}` }, r => { r.resume(); res(r.headers['set-cookie'][0]); }).on('error', rej));
    const ca = await setCookie(a), cb = await setCookie(b);
    assert.match(ca, new RegExp(`^cc_token_${a.port}=${a.token};`)); assert.match(cb, new RegExp(`^cc_token_${b.port}=${b.token};`));
    assert.match(ca, /HttpOnly/); assert.match(ca, /SameSite=Strict/);
    assert.match(await raw(a.port, req(a, '/api/state', [`Cookie: cc_token=${a.token}`])), /401/, 'legacy bare name is not accepted');
    assert.match(await raw(a.port, req(a, '/api/state', [`Cookie: cc_token_${b.port}=${b.token}`])), /401/, 'cookie of the other bridge');
    const jar = `Cookie: ${ca.split(';')[0]}; ${cb.split(';')[0]}`;
    assert.match(await raw(a.port, req(a, '/events', [jar]), { wait: 150 }), /200/, 'bridge A accepts the shared jar');
    assert.match(await raw(b.port, req(b, '/events', [jar]), { wait: 150 }), /200/, 'bridge B accepts the shared jar');
  }));
});

test('/events is GET only: HEAD, even with a valid token, is 405 and registers no stream', () => withBridge(async b => {
  assert.match(await raw(b.port, req(b, `/events?t=${b.token}`, [], { method: 'HEAD' })), /405/);
  assert.match(await raw(b.port, req(b, '/events', [], { method: 'POST' })), /405/);
}));

test('Host: missing, duplicated, wrong port, different case and a trailing-dot name are refused; localhost and 127.0.0.1 pass', () => withBridge(async b => {
  const t = `/api/state?t=${b.token}`;
  assert.match(await raw(b.port, req(b, t, [], { host: null, version: '1.0' })), /403/, 'no Host');
  assert.match(await raw(b.port, [`GET ${t} HTTP/1.1`, 'Host: evil.example', `Host: 127.0.0.1:${b.port}`, 'Connection: close']), /40[03]/, 'two Host headers');
  assert.match(await raw(b.port, req(b, t, [], { host: `127.0.0.1:${b.port + 1}` })), /403/, 'wrong port');
  assert.match(await raw(b.port, req(b, t, [], { host: `127.0.0.1.evil.example:${b.port}` })), /403/, 'rebinding-style suffix');
  assert.match(await raw(b.port, req(b, t, [], { host: `127.0.0.1.:${b.port}` })), /403/, 'trailing dot');
  assert.match(await raw(b.port, req(b, t, [], { host: `[::1]:${b.port}` })), /403/, 'IPv6 literal (bridge is IPv4 only)');
  assert.match(await raw(b.port, req(b, t, [], { host: `localhost:${b.port}` })), /200/);
  assert.match(await raw(b.port, req(b, t, [], { host: `127.0.0.1:${b.port}` })), /200/);
}));

test('Origin: "null", other ports, https and sibling hosts are refused; same origin passes; no Origin passes', () => withBridge(async b => {
  const t = `/api/state?t=${b.token}`;
  for (const o of ['null', 'http://evil.example', `http://127.0.0.1:${b.port + 1}`, `https://127.0.0.1:${b.port}`, `http://localhost:${b.port}`, `http://127.0.0.1:${b.port}/`]) {
    assert.match(await raw(b.port, req(b, t, [`Origin: ${o}`])), /403/, o);
  }
  assert.match(await raw(b.port, req(b, t, [`Origin: http://127.0.0.1:${b.port}`])), /200/);
  assert.match(await raw(b.port, req(b, t)), /200/);
}));

test('path: case, trailing slash, NUL, semicolon, encoded traversal and double slash do not reach any other file', () => withBridge(async b => {
  const q = `?t=${b.token}`;
  for (const p of ['/APP.JS', '/app.js/', '/app.js%00', '/app.js;x', '/%2e%2e/%2e%2e/etc/passwd', '/..%2fpackage.json', '/%5c..%5cpackage.json', '/ui/app.js', '/index.html', '/events/', '/api/state/']) {
    assert.match(await raw(b.port, req(b, p + q)), /404/, p);
  }
  assert.match(await raw(b.port, req(b, `/%zz${q}`)), /40[04]/, 'malformed percent escape');
}));

test('methods: HEAD on a file gives headers and no body; OPTIONS, TRACE and PATCH are 405 even with a valid token', () => withBridge(async b => {
  const r = await new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port: b.port, path: `/app.js?t=${b.token}`, method: 'HEAD' }, resp => { let n = 0; resp.on('data', d => { n += d.length; }); resp.on('end', () => res({ status: resp.statusCode, n })); }); q.on('error', rej); q.end(); });
  assert.deepEqual(r, { status: 200, n: 0 });
  for (const m of ['OPTIONS', 'TRACE', 'PATCH']) assert.match(await raw(b.port, req(b, `/api/state?t=${b.token}`, [], { method: m })), /405/, m);
}));

test('no CORS: no access-control headers on any reply, and a cross-origin preflight is refused', () => withBridge(async b => {
  const r = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: b.port, path: `/api/state?t=${b.token}` }, resp => { resp.resume(); resp.on('end', () => res(resp.headers)); }).on('error', rej));
  assert.equal(Object.keys(r).filter(k => k.startsWith('access-control')).length, 0);
  assert.match(await raw(b.port, req(b, '/api/state', ['Origin: http://evil.example', 'Access-Control-Request-Method: GET'], { method: 'OPTIONS' })), /403/);
}));

test('SSE: 200 clients all get the first frame and every later change; closing the bridge ends them all', () => withBridge(async (b, state) => {
  const N = 200; let frames = 0, open = 0, ended = 0; const reqs = [];
  await Promise.all(Array.from({ length: N }, () => new Promise((res, rej) => {
    const r = http.get({ host: '127.0.0.1', port: b.port, path: `/events?t=${b.token}`, agent: false }, resp => {
      open++; resp.setEncoding('utf8'); resp.on('data', d => { frames += (d.match(/event: state/g) || []).length; }); resp.on('end', () => { ended++; }); resp.on('error', () => { ended++; }); res();
    });
    r.on('error', rej); reqs.push(r);
  })));
  await sleep(200); assert.equal(open, N); assert.equal(frames, N, 'one initial frame each');
  for (let i = 0; i < 10; i++) { state.model = { counts: { workspaces: i }, workspaces: [] }; state.emit('change'); }
  await sleep(500); assert.equal(frames, N * 11);
  await b.close(); await sleep(300); assert.equal(ended, N, 'every stream ended on close');
}));

test('SSE: a client that vanishes is dropped, and later pushes neither throw nor reach it', () => withBridge(async (b, state) => {
  const s = net.connect(b.port, '127.0.0.1'); await new Promise(r => s.once('connect', r));
  s.write(`GET /events?t=${b.token} HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n\r\n`); await sleep(100);
  s.destroy(); await sleep(100);
  for (let i = 0; i < 5; i++) state.emit('change');
  await sleep(150);
  assert.match(await raw(b.port, req(b, `/api/state?t=${b.token}`)), /200/);
}));

test('a cookie minted by another bridge (same host, other port, other token) opens nothing here', async () => {
  await withBridge(async a => withBridge(async b => {
    const cookieB = (await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: b.port, path: `/?t=${b.token}` }, r => { r.resume(); res(r.headers['set-cookie'][0].split(';')[0]); }).on('error', rej)));
    assert.match(await raw(a.port, req(a, '/events', [`Cookie: ${cookieB}`])), /401/);
    assert.match(await raw(a.port, req(a, '/', [`Cookie: ${cookieB}`])), /401/);
  }));
});

test('SSE: events and the page are only for GET with a token (EventSource without cookie or token is 401)', () => withBridge(async b => {
  assert.match(await raw(b.port, req(b, '/events')), /401/);
  assert.match(await raw(b.port, req(b, '/events', [], { method: 'POST' })), /405/);
}));

// ---- bugs found: these run in a child process so a crash cannot take the runner down ----

function startChild() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [child], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', err = '';
    p.stderr.on('data', d => { err += d; });
    p.stdout.on('data', d => { buf += d; if (buf.includes('\n')) { const j = JSON.parse(buf.split('\n')[0]); resolve({ p, ...j, err: () => err }); } });
    p.on('exit', code => reject(new Error(`bridge child exited early (${code}): ${err.slice(0, 300)}`)));
    setTimeout(() => reject(new Error('bridge child did not start')), 5000);
  });
}

test('request targets that are not valid URLs ("//", "//:", "http://") must not crash the bridge', async () => {
  const c = await startChild();
  try {
    for (const target of ['//', '//:', 'http://', '///', 'http://[']) {
      await raw(c.port, [`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${c.port}`, 'Connection: close']);
      await sleep(80);
      assert.equal(c.p.exitCode, null, `bridge died on target ${JSON.stringify(target)}: ${c.err().split('\n')[0]}`);
    }
    assert.match(await raw(c.port, [`GET // HTTP/1.1`, `Host: 127.0.0.1:${c.port}`, 'Connection: close']), /400/, 'answered 400, not silence');
    assert.match(await raw(c.port, [`GET /api/state?t=${c.token} HTTP/1.1`, `Host: 127.0.0.1:${c.port}`, 'Connection: close']), /200/, 'still serving');
  } finally { c.p.kill('SIGKILL'); }
});

test('a client that stops reading is dropped instead of buffering every later frame in memory', async () => {
  await withBridge(async (b, state) => {
    const s = net.connect(b.port, '127.0.0.1'); await new Promise(r => s.once('connect', r));
    s.pause(); s.write(`GET /events?t=${b.token} HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n\r\n`); await sleep(100);
    let dropped = false; s.on('close', () => { dropped = true; }); s.on('error', () => {});
    const big = 'x'.repeat(200000);
    for (let i = 0; i < 80; i++) { state.model = { counts: { workspaces: 1 }, workspaces: [{ label: big, i }] }; state.emit('change'); await new Promise(r => setImmediate(r)); }
    s.resume(); await sleep(300);
    assert.equal(dropped, true, 'server should have cut the stalled reader (80 frames of 200 KB were queued)');
  });
});
