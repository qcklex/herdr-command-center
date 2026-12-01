// Tester (cc-tester): the voice parts of core/server.mjs (GET /api/voice, `event: voice` frames) under hostile input.
// The voice object here is a fake with exactly the two methods the bridge may use; any other access fails the test.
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

/** A voice object that records what the bridge touches, and refuses everything except snapshot() and subscribe(). */
function spyVoice(initial = { state: 'idle' }) {
  const touched = []; const subs = new Set(); let snap = initial;
  const base = { snapshot: () => snap, subscribe: fn => { subs.add(fn); return () => subs.delete(fn); } };
  const voice = new Proxy(base, { get(t, k) { touched.push(String(k)); if (k in t) return t[k]; throw new Error(`the bridge touched voice.${String(k)}`); }, has: (t, k) => k in t });
  return { voice, touched, emit: ev => { for (const f of [...subs]) f(ev); }, setSnap: s => { snap = s; }, subs };
}
async function withBridge(fn, voice) {
  const state = new FakeState(); const b = await createBridge({ state, uiDir, session: 'vb', heartbeatMs: 50, voice, voiceIntervalMs: 0 });   // 14 Nov (builder): 0 turns off the partial-flood coalescing so these tests see every frame
  try { await fn(b, state); } finally { await b.close(); }
}
function raw(port, lines, { wait = 300 } = {}) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1'); let out = '';
    s.on('data', d => { out += d; }); s.on('error', () => {}); s.on('close', () => resolve(out));
    s.write(lines.join('\r\n') + '\r\n\r\n');
    setTimeout(() => s.destroy(), wait);
  });
}
const status = out => out.split('\r\n')[0];
const getJson = (b, target) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: b.port, path: target }, r => { let t = ''; r.setEncoding('utf8'); r.on('data', d => { t += d; }); r.on('end', () => res({ status: r.statusCode, headers: r.headers, json: JSON.parse(t) })); }).on('error', rej));
const reqLines = (b, target, extra = [], { method = 'GET', host = `127.0.0.1:${b.port}` } = {}) => [`${method} ${target} HTTP/1.1`, `Host: ${host}`, ...extra, 'Connection: close'];

/** Open /events and collect the raw text until `stop()`. */
function openEvents(b, { path: p = `/events?t=${b.token}` } = {}) {
  let text = '';
  const req = http.get({ host: '127.0.0.1', port: b.port, path: p }, res => { res.setEncoding('utf8'); res.on('data', d => { text += d; }); });
  req.on('error', () => {});
  return { text: () => text, stop: () => req.destroy() };
}
function frames(text) {
  return text.split('\n\n').filter(Boolean).map(f => { const o = { event: null, data: [], other: [] }; for (const l of f.split('\n')) { if (l.startsWith('event: ')) o.event = l.slice(7); else if (l.startsWith('data: ')) o.data.push(l.slice(6)); else o.other.push(l); } return o; });
}

test('VB01 the voice surface is read-only: only snapshot() and subscribe() are ever touched, whatever is requested, and POST on it is 405', async () => {
  const sp = spyVoice();
  await withBridge(async b => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.match(status(await raw(b.port, reqLines(b, `/api/voice?t=${b.token}`, ['Content-Length: 0'], { method: m }))), /405/, m);
    }
    for (const target of ['/api/voice/start', '/api/voice/toggle', '/api/voice/stop', '/api/voice/cancel', '/api/voice/approve']) {
      assert.match(status(await raw(b.port, reqLines(b, `${target}?t=${b.token}`))), /404/, target);
    }
    for (const q of ['start=1', 'action=toggle', 'cmd=stop', 'mode=stub&stubPath=/etc/hosts', 'locale=en-GB&maxSeconds=600']) {
      assert.match(status(await raw(b.port, reqLines(b, `/api/voice?${q}&t=${b.token}`))), /200/, q);
      const e = openEvents(b, { path: `/events?${q}&t=${b.token}` }); await sleep(60); e.stop();
    }
    assert.ok(sp.touched.length > 0);
    assert.deepEqual([...new Set(sp.touched)].filter(k => !['snapshot', 'subscribe'].includes(k)), [], 'the bridge may only read a snapshot and subscribe');
  }, sp.voice);
});

test('VB02 /api/voice needs the token and the right Host and Origin like every other route; the answer is no-store JSON', async () => {
  const sp = spyVoice({ state: 'listening', text: 'hello' });
  await withBridge(async b => {
    assert.match(status(await raw(b.port, reqLines(b, '/api/voice'))), /401/);
    assert.match(status(await raw(b.port, reqLines(b, '/api/voice?t=nope'))), /401/);
    assert.match(status(await raw(b.port, reqLines(b, `/api/voice?t=${b.token}`, [], { host: 'evil.example:80' }))), /403/);
    assert.match(status(await raw(b.port, reqLines(b, `/api/voice?t=${b.token}`, ['Origin: http://evil.example']))), /403/);
    assert.match(status(await raw(b.port, reqLines(b, `/api/voice?t=${b.token}`, ['Origin: null']))), /403/);
    assert.match(status(await raw(b.port, reqLines(b, `/api/voice?t=${b.token}`, [`Origin: http://127.0.0.1:${b.port}`]))), /200/);
    const ok = await getJson(b, `/api/voice?t=${b.token}`);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.match(ok.headers['content-type'], /^application\/json/);
    assert.deepEqual(ok.json, { state: { state: 'listening', text: 'hello' } });
    const events = await raw(b.port, reqLines(b, '/events'), {}); assert.match(status(events), /401/);
    assert.ok(!/listening/.test(events), 'nothing about the voice state leaks to an unauthenticated client');
  }, sp.voice);
});

test('VB03 spoken text cannot break the SSE framing: newlines, "event:" and "data:" lines, CR, U+2028 stay inside one JSON string on one data line', async () => {
  const sp = spyVoice({ state: 'idle' });
  const nasty = ['a\n\nevent: state\ndata: {"x":1}\n\nretry: 0\r\n', 'data: {"type":"state"}\n\n', '  \r\r\n\n:comment\n', '</script><img src=x onerror=1>', '\u0000\u0007\ud800', 'x'.repeat(5000)];
  await withBridge(async b => {
    const e = openEvents(b); await sleep(100);
    for (const t of nasty) sp.emit({ type: 'state', state: { state: 'hearing', partial: t } });
    await sleep(150); e.stop();
    const fs = frames(e.text());
    for (const f of fs) { assert.ok(f.event === null || ['state', 'voice', 'command', 'armed'].includes(f.event), `unexpected event name ${f.event}`); assert.ok(f.other.every(l => l.startsWith('retry: ') || l.startsWith(':') || l === ''), `stray lines ${JSON.stringify(f.other)}`); assert.ok(f.data.length <= 1, 'one data line per frame'); }
    const voiceFrames = fs.filter(f => f.event === 'voice').map(f => JSON.parse(f.data[0]));
    assert.equal(voiceFrames.length, 1 + nasty.length, 'the connect snapshot plus one frame per event, no extras injected');
    assert.deepEqual(voiceFrames.slice(1).map(v => v.state.partial), nasty, 'every text comes back byte for byte');
    assert.equal(fs.filter(f => f.other.some(l => l === 'retry: 0')).length, 0, 'no injected retry');
  }, sp.voice);
});

test('VB04 the voice snapshot is the second frame on every connect, and a reconnect gets the current one, not a stale one', async () => {
  const sp = spyVoice({ state: 'idle', n: 1 });
  await withBridge(async b => {
    const a = openEvents(b); await sleep(80); a.stop();
    sp.setSnap({ state: 'sent', n: 2 });
    const c = openEvents(b); await sleep(80); c.stop();
    const first = frames(a.text()), second = frames(c.text());
    assert.deepEqual(first.slice(0, 2).map(f => f.event), ['state', 'voice']);
    assert.equal(JSON.parse(first[1].data[0]).state.n, 1);
    assert.equal(JSON.parse(second[1].data[0]).state.n, 2);
    assert.equal(sp.subs.size, 1, 'one subscription for the bridge, not one per client');
  }, sp.voice);
});

test('VB05 a reader that stops reading is dropped during a voice flood, and a healthy reader keeps getting frames', async () => {
  const sp = spyVoice();
  await withBridge(async b => {
    const s = net.connect(b.port, '127.0.0.1'); await new Promise(r => s.once('connect', r));
    s.pause(); s.write(`GET /events?t=${b.token} HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n\r\n`); await sleep(100);
    let dropped = false; s.on('close', () => { dropped = true; }); s.on('error', () => {});
    const good = openEvents(b); await sleep(100);
    const big = 'v'.repeat(50000);
    for (let i = 0; i < 400; i++) { sp.emit({ type: 'state', state: { state: 'hearing', partial: big, i } }); await new Promise(r => setImmediate(r)); }   // one frame per turn of the loop: a healthy reader keeps up
    await sleep(200); s.resume(); await sleep(300);
    assert.equal(dropped, true, 'the stalled reader was cut (20 MB of voice frames were queued for it)');
    sp.emit({ type: 'level', value: 0.5 }); await sleep(80); good.stop();
    assert.ok(good.text().includes('"type":"level"'), 'the healthy reader still gets the next frame');
    const t0 = Date.now();
    assert.match(status(await raw(b.port, reqLines(b, `/api/state?t=${b.token}`))), /200/);
    assert.ok(Date.now() - t0 < 1000, 'the bridge still answers quickly');
  }, sp.voice);
});

test('VB06 an event the bridge cannot serialise (BigInt, circular) does not stop later frames or kill the bridge', async () => {
  const sp = spyVoice();
  await withBridge(async b => {
    const e = openEvents(b); await sleep(100);
    const circ = { type: 'state' }; circ.self = circ;
    for (const bad of [{ type: 'state', n: 10n }, circ]) { try { sp.emit(bad); } catch { /* a throwing subscriber is the manager's problem (it catches); the bridge must stay up */ } }
    sp.emit({ type: 'level', value: 0.25 }); await sleep(80); e.stop();
    assert.ok(e.text().includes('"value":0.25'), 'a good frame after the bad ones is delivered');
    assert.match(status(await raw(b.port, reqLines(b, `/api/state?t=${b.token}`))), /200/);
  }, sp.voice);
});

test('VB07 no voice manager: /api/voice answers {state:null}, /events has no voice frame, and nothing breaks', async () => {
  await withBridge(async b => {
    assert.deepEqual((await getJson(b, `/api/voice?t=${b.token}`)).json, { state: null });
    const e = openEvents(b); await sleep(100); e.stop();
    assert.ok(!frames(e.text()).some(f => f.event === 'voice'));
  }, null);
});

function startChild(env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [child], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    let buf = '', err = '';
    p.stderr.on('data', d => { err += d; });
    p.stdout.on('data', d => { buf += d; if (buf.includes('\n')) { const j = JSON.parse(buf.split('\n')[0]); resolve({ p, ...j, err: () => err }); } });
    p.on('exit', code => reject(new Error(`bridge child exited early (${code}): ${err.slice(0, 300)}`)));
    setTimeout(() => reject(new Error('bridge child did not start')), 5000);
  });
}

test('VB08 a bug in voice.snapshot() (it throws) costs one request at most, not the whole bridge process', async () => {
    const c = await startChild({ CC_TEST_VOICE: 'throwing' });
    try {
      await raw(c.port, [`GET /api/voice?t=${c.token} HTTP/1.1`, `Host: 127.0.0.1:${c.port}`, 'Connection: close']);
      await sleep(150);
      assert.equal(c.p.exitCode, null, `the bridge died: ${c.err().split('\n').find(l => /^\w*Error:/.test(l)) ?? ''}`);
      assert.match(status(await raw(c.port, [`GET /api/state?t=${c.token} HTTP/1.1`, `Host: 127.0.0.1:${c.port}`, 'Connection: close'])), /200/);
    } finally { c.p.kill('SIGKILL'); }
  });
