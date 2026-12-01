import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
class FakeState extends EventEmitter { model = { counts: { workspaces: 1 }, workspaces: [] }; connected = true; error = null; }

function get(bridge, p, { headers = {}, method = 'GET', host } = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: bridge.port, path: p, method, headers: { ...(host ? { host } : {}), ...headers } }, resp => {
      let body = ''; resp.setEncoding('utf8'); resp.on('data', d => { body += d; }); resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body }));
    });
    r.on('error', rej); r.end();
  });
}
async function withBridge(fn) {
  const state = new FakeState(); const b = await createBridge({ state, uiDir, session: 'unit', heartbeatMs: 50 });
  try { await fn(b, state); } finally { await b.close(); }
}

test('no token: 401 on every route', () => withBridge(async b => {
  for (const p of ['/', '/api/state', '/events', '/app.js']) assert.equal((await get(b, p)).status, 401, p);
}));

test('token in the query serves the page, sets an HttpOnly SameSite cookie, then the cookie alone works', () => withBridge(async b => {
  const r = await get(b, `/?t=${b.token}`);
  assert.equal(r.status, 200); assert.match(r.body, /herdr Command Center/);
  const cookie = r.headers['set-cookie'][0]; assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/);
  assert.equal((await get(b, '/app.js', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await get(b, '/?t=wrong')).status, 401);
}));

test('wrong Host header (DNS rebinding) and foreign Origin are refused even with a valid token', () => withBridge(async b => {
  assert.equal((await get(b, `/api/state?t=${b.token}`, { host: 'evil.example.com' })).status, 403);
  assert.equal((await get(b, `/api/state?t=${b.token}`, { headers: { origin: 'http://evil.example.com' } })).status, 403);
}));

test('read-only: POST, PUT and DELETE are 405', () => withBridge(async b => {
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await get(b, `/api/state?t=${b.token}`, { method })).status, 405, method);
}));

test('only the three UI files are served; traversal and unknown paths are 404', () => withBridge(async b => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/core/server.mjs', '/index.html']) assert.equal((await get(b, `${p}${p.includes('?') ? '&' : '?'}t=${b.token}`)).status, 404, p);
}));

test('security headers: CSP without inline script or external hosts, no-store', () => withBridge(async b => {
  const r = await get(b, `/?t=${b.token}`);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.doesNotMatch(r.headers['content-security-policy'].replace(/frame-src http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*;/, ''), /unsafe-inline|https?:/);      // the only web address allowed is this Mac, for the project panel's live app frame
  assert.equal(r.headers['cache-control'], 'no-store');
}));

test('/api/state returns the model and connection', () => withBridge(async b => {
  const j = JSON.parse((await get(b, `/api/state?t=${b.token}`)).body);
  assert.equal(j.model.counts.workspaces, 1); assert.deepEqual(j.connection, { connected: true, error: null, session: 'unit' });
}));

test('/events sends the state at once, then again on every change and status event', () => withBridge(async (b, state) => {
  const frames = [];
  await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: b.port, path: `/events?t=${b.token}` }, resp => {
      assert.equal(resp.headers['content-type'], 'text/event-stream');
      resp.setEncoding('utf8'); let buf = '';
      resp.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n\n')) >= 0) { const f = buf.slice(0, i); buf = buf.slice(i + 2); if (f.includes('event: state')) frames.push(JSON.parse(f.split('data: ')[1])); }
        if (frames.length === 1) { state.model = { counts: { workspaces: 2 }, workspaces: [] }; state.emit('change'); }
        if (frames.length === 2) { state.connected = false; state.error = 'down'; state.emit('status'); }
        if (frames.length === 3) { r.destroy(); resolve(); }
      });
    });
    r.on('error', e => (e.code === 'ECONNRESET' ? resolve() : reject(e))); r.end();
  });
  assert.deepEqual(frames.map(f => f.model.counts.workspaces), [1, 2, 2]);
  assert.equal(frames[2].connection.connected, false); assert.equal(frames[2].connection.error, 'down');
}));

test('binds to loopback only', () => withBridge(async b => { assert.match(b.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{48}$/); }));
