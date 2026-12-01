import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { HerdrClient, HerdrError, socketPath } from '../../core/herdr_client.mjs';

const TMP = fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp';

// A fake herdr: handler(req, write, sock) per request line.
function fake(handler) {
  const dir = fs.mkdtempSync(path.join(TMP, 'cc-fake.'));
  const sock = path.join(dir, 'h.sock');
  const conns = new Set();
  const server = net.createServer(c => {
    conns.add(c); c.on('close', () => conns.delete(c)); c.on('error', () => {});
    let buf = '';
    c.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); handler(JSON.parse(l), o => c.write(JSON.stringify(o) + '\n'), c); } });
  });
  return new Promise(r => server.listen(sock, () => r({
    sock, conns,
    close: () => { for (const c of conns) c.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  })));
}

test('socketPath resolution order', () => {
  const home = '/h';
  assert.equal(socketPath({ socket: '/x.sock', session: 's', env: {}, home }), '/x.sock');
  assert.equal(socketPath({ session: 'dragtest', env: {}, home }), '/h/.config/herdr/sessions/dragtest/herdr.sock');
  assert.equal(socketPath({ session: 'default', env: { HERDR_SOCKET_PATH: '/e' }, home }), '/h/.config/herdr/herdr.sock');
  assert.equal(socketPath({ env: { HERDR_SOCKET_PATH: '/e' }, home }), '/e');
  assert.equal(socketPath({ env: { HERDR_SESSION: 'abc' }, home }), '/h/.config/herdr/sessions/abc/herdr.sock');
  assert.equal(socketPath({ env: {}, home }), '/h/.config/herdr/herdr.sock');
});

test('request: resolves with result and echoes id', async () => {
  const f = await fake((req, w) => w({ id: req.id, result: { type: 'pong', method: req.method, params: req.params } }));
  try {
    const r = await new HerdrClient({ socket: f.sock }).request('ping', { a: 1 });
    assert.deepEqual(r, { type: 'pong', method: 'ping', params: { a: 1 } });
  } finally { f.close(); }
});

test('request: herdr error becomes HerdrError with code', async () => {
  const f = await fake((req, w) => w({ id: req.id, error: { code: 'pane_not_found', message: 'nope' } }));
  try {
    await assert.rejects(new HerdrClient({ socket: f.sock }).request('pane.get', { pane_id: 'x' }),
      e => e instanceof HerdrError && e.code === 'pane_not_found' && e.method === 'pane.get');
  } finally { f.close(); }
});

test('request: ignores replies with another id, accepts empty-id-free match', async () => {
  const f = await fake((req, w) => { w({ id: 'other', result: { type: 'x' } }); w({ id: req.id, result: { type: 'ok' } }); });
  try { assert.equal((await new HerdrClient({ socket: f.sock }).request('ping')).type, 'ok'); } finally { f.close(); }
});

test('request: reply split across chunks', async () => {
  const f = await fake((req, _w, c) => { const s = JSON.stringify({ id: req.id, result: { type: 'big', n: 'x'.repeat(50000) } }) + '\n'; c.write(s.slice(0, 7)); setTimeout(() => c.write(s.slice(7)), 20); });
  try { assert.equal((await new HerdrClient({ socket: f.sock }).request('ping')).n.length, 50000); } finally { f.close(); }
});

test('request: connect_failed, timeout, closed, bad_json', async () => {
  await assert.rejects(new HerdrClient({ socket: path.join(TMP, 'cc-nope.sock') }).request('ping'), e => e.code === 'connect_failed');
  let f = await fake(() => {});
  await assert.rejects(new HerdrClient({ socket: f.sock, timeoutMs: 100 }).request('ping'), e => e.code === 'timeout'); f.close();
  f = await fake((_r, _w, c) => c.destroy());
  await assert.rejects(new HerdrClient({ socket: f.sock }).request('ping'), e => e.code === 'closed'); f.close();
  f = await fake((_r, _w, c) => c.write('not json\n'));
  await assert.rejects(new HerdrClient({ socket: f.sock }).request('ping'), e => e.code === 'bad_json'); f.close();
});

test('subscribe: ack, then events in order, close() ends it', async () => {
  const f = await fake((req, w) => {
    w({ id: req.id, result: { type: 'subscription_started' } });
    setTimeout(() => { w({ event: 'a', n: 1 }); w({ event: 'b', n: 2 }); }, 10);
  });
  try {
    const got = []; let closed = 0;
    const s = await new HerdrClient({ socket: f.sock }).subscribe([{ type: 'tab.created' }], { onEvent: e => got.push(e.n), onClose: () => closed++ });
    assert.equal(s.ack.type, 'subscription_started');
    await new Promise(r => setTimeout(r, 80));
    assert.deepEqual(got, [1, 2]);
    s.close(); await new Promise(r => setTimeout(r, 30));
    assert.equal(closed, 1);
  } finally { f.close(); }
});

test('subscribe: events_lost arrives via onClose with code', async () => {
  const f = await fake((req, w, c) => { w({ id: req.id, result: { type: 'subscription_started' } }); setTimeout(() => { w({ id: req.id, error: { code: 'events_lost', message: 'behind' } }); c.destroy(); }, 10); });
  try {
    const err = await new Promise((res, rej) => { new HerdrClient({ socket: f.sock }).subscribe([{ type: 'pane.created' }], { onEvent() {}, onClose: res }).catch(rej); });
    assert.equal(err.code, 'events_lost');
  } finally { f.close(); }
});

test('subscribe: rejected request rejects the promise; throwing handler does not kill stream', async () => {
  let f = await fake((req, w, c) => { w({ id: req.id, error: { code: 'pane_not_found', message: 'x' } }); c.destroy(); });
  await assert.rejects(new HerdrClient({ socket: f.sock }).subscribe([{ type: 'pane.focused', pane_id: 'zz' }], { onEvent() {} }), e => e.code === 'pane_not_found'); f.close();
  f = await fake((req, w) => { w({ id: req.id, result: {} }); setTimeout(() => { w({ n: 1 }); w({ n: 2 }); }, 10); });
  const got = [];
  await new HerdrClient({ socket: f.sock }).subscribe([], { onEvent: e => { got.push(e.n); throw new Error('boom'); } });
  await new Promise(r => setTimeout(r, 60)); f.close();
  assert.deepEqual(got, [1, 2]);
});
