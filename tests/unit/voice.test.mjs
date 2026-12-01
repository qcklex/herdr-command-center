// N4: voice process manager with a fake child process and a fake clock. No audio, no real helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createVoice, permissionHint, cleanVocab, VOCAB_MAX, MAX_BAD_LINES, MAX_LINE_BYTES } from '../../core/voice.mjs';
import { createVoiceRules } from '../../core/voice_rules.mjs';
import { createBridge } from '../../core/server.mjs';

function fakeClock() {
  let t = 1000, nextId = 1; const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) { const end = t + ms; for (;;) { const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; t = due[1].at; timers.delete(due[0]); due[1].fn(); } t = end; },
    pending: () => timers.size,
  };
}
class FakeChild extends EventEmitter {
  constructor() { super(); this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.stdin = new PassThrough(); this.written = ''; this.signals = []; this.stdin.on('data', d => { this.written += d; }); }
  kill(sig = 'SIGTERM') { this.signals.push(sig); return true; }
  say(obj) { this.stdout.write(JSON.stringify(obj) + '\n'); }
  raw(s) { this.stdout.write(s); }
  exit(code, signal = null) { this.emit('close', code, signal); }
}
const BIN = process.execPath;   // any file that exists
function setup(opts = {}) {
  const clock = fakeClock(); const spawned = []; const sent = []; const events = [];
  const spawn = (bin, args, o) => { const c = new FakeChild(); spawned.push({ bin, args, env: o.env, child: c }); return c; };
  const voice = createVoice({ bin: BIN, clock, spawn, allowStub: true, onSend: c => { sent.push(c); }, ...opts });   // 14 Nov (builder): stub mode needs allowStub since VA26
  voice.subscribe(e => events.push(e));
  return { voice, clock, spawned, sent, events, child: () => spawned.at(-1)?.child };
}
const tick = () => new Promise(r => setImmediate(r));

test('M01 start spawns the helper with fixed arguments and a minimal environment (no prompt opt-in, no secrets)', () => {
  const optIn = ['CC_LISTEN', 'ALLOW', 'PROMPT'].join('_');   // the parent environment offers it; the child must not get it
  const { voice, spawned } = setup({ env: { PATH: '/x', HOME: '/h', LANG: 'en_GB.UTF-8', [optIn]: '1', SECRET_TOKEN: 'x' } });
  assert.equal(voice.start({ locale: 'en-GB', maxSeconds: 30 }), true);
  const s = spawned[0];
  assert.deepEqual(s.args, ['--locale', 'en-GB', '--max-seconds', '30']);
  assert.deepEqual(Object.keys(s.env).sort(), ['HOME', 'LANG', 'PATH']);
  assert.equal(s.env.PATH, '/usr/bin:/bin');
  assert.equal(voice.snapshot().state, 'listening');
});

test('M02 partials and a final drive the rules; Ask sends after the pause; the helper exit is clean', () => {
  const { voice, clock, sent, child } = setup();
  voice.start();
  const c = child();
  c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
  c.say({ type: 'partial', seq: 1, text: 'what is' });
  assert.equal(voice.snapshot().state, 'hearing');
  assert.equal(voice.snapshot().text, 'what is');
  voice.stop();
  assert.equal(c.written, 'stop\n');
  assert.equal(voice.snapshot().state, 'processing');
  c.say({ type: 'final', text: 'what is the builder doing', confidence: 0.9 });
  c.say({ type: 'end' });
  c.exit(0);
  assert.equal(voice.snapshot().state, 'heard');
  clock.advance(1500);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].text, sent[0].kind], ['what is the builder doing', 'ask']);
  assert.equal(voice.isRunning(), false);
});

test('M03 lines split across chunks and several lines in one chunk are both handled', async () => {
  const { voice, child, clock } = setup();
  voice.start(); const c = child();
  c.raw('{"type":"ready","mode":"li'); c.raw('ve"}\n{"type":"partial","seq":1,"text":"one"}\n{"type":"par');
  c.raw('tial","seq":2,"text":"one two"}\n');
  await tick();
  assert.equal(voice.snapshot().text, 'one');
  clock.advance(50);
  assert.equal(voice.snapshot().text, 'one two');
});

test('M04 helper missing: a typed error, nothing spawned, no throw', () => {
  const { voice, spawned } = setup({ bin: '/nonexistent/cc-listen' });
  assert.equal(voice.start(), false);
  assert.equal(spawned.length, 0);
  assert.equal(voice.snapshot().state, 'error');
  assert.equal(voice.snapshot().error.code, 'helper_missing');
  assert.match(voice.snapshot().error.message, /build\.sh/);
});

test('M05 spawn error (ENOENT or EACCES at launch) is a typed error', () => {
  const { voice, child } = setup();
  voice.start();
  child().emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }));
  assert.equal(voice.snapshot().error.code, 'helper_missing');
  assert.equal(voice.isRunning(), false);
});

test('M06 no "ready" in time: the child is killed and the error is start_timeout', () => {
  const { voice, clock, child } = setup({ startTimeoutMs: 1000 });
  voice.start();
  clock.advance(999);
  assert.equal(voice.snapshot().state, 'listening');
  clock.advance(1);
  assert.equal(voice.snapshot().error.code, 'start_timeout');
  assert.deepEqual(child().signals, ['SIGKILL']);
});

test('M07 "ready" cancels the start timeout', () => {
  const { voice, clock, child } = setup({ startTimeoutMs: 1000 });
  voice.start(); child().say({ type: 'ready', mode: 'live' });
  clock.advance(5000);
  assert.equal(voice.snapshot().state, 'listening');
  assert.deepEqual(child().signals, []);
});

test('M08 crash while listening: helper_crashed with the stderr tail; text heard so far is kept', async () => {
  const { voice, child } = setup();
  voice.start(); const c = child();
  c.say({ type: 'ready' }); c.say({ type: 'partial', seq: 1, text: 'restart the buil' });
  c.stderr.write('Fatal error: boom\n'); await tick();
  c.exit(null, 'SIGSEGV');
  const s = voice.snapshot();
  assert.equal(s.state, 'error');
  assert.equal(s.error.code, 'helper_crashed');
  assert.match(s.error.message, /SIGSEGV/); assert.match(s.error.message, /boom/);
  assert.equal(s.text, 'restart the buil');
  assert.equal(voice.isRunning(), false);
});

test('M09 non-zero exit with no output at all is helper_crashed; exit 0 without a final is no_final', () => {
  let x = setup(); x.voice.start(); x.child().exit(7);
  assert.equal(x.voice.snapshot().error.code, 'helper_crashed');
  x = setup(); x.voice.start(); x.child().say({ type: 'ready' }); x.child().exit(0);
  assert.equal(x.voice.snapshot().error.code, 'no_final');
});

test('M10 not_authorized becomes the blocked state with a fix hint; on-device refusal too', () => {
  const x = setup(); x.voice.start();
  x.child().say({ type: 'error', code: 'not_authorized', message: 'x', speech: 'denied', microphone: 'authorized' });
  x.child().exit(3);
  const s = x.voice.snapshot();
  assert.equal(s.state, 'blocked');
  assert.equal(s.blocked.reason, 'not_authorized');
  assert.match(s.blocked.hint, /Speech Recognition/);
  const y = setup(); y.voice.start();
  y.child().say({ type: 'error', code: 'on_device_unavailable', message: 'x' }); y.child().exit(5);
  assert.equal(y.voice.snapshot().state, 'blocked');
});

test('M11 other helper errors keep the partial text and become typed errors', () => {
  const x = setup(); x.voice.start(); const c = x.child();
  c.say({ type: 'partial', seq: 1, text: 'restart the' });
  c.say({ type: 'error', code: 'recognition_failed', message: 'network gone' });
  c.exit(1);
  assert.equal(x.voice.snapshot().error.code, 'recognition_failed');
  assert.equal(x.voice.snapshot().text, 'restart the');
});

test('M12 garbage output: bad lines are ignored, too many kill the helper', () => {
  const { voice, child } = setup(); voice.start(); const c = child();
  for (let i = 0; i < MAX_BAD_LINES; i++) c.raw('not json\n');
  assert.equal(voice.snapshot().state, 'listening');
  c.raw('not json\n');
  assert.equal(voice.snapshot().error.code, 'bad_output');
  assert.deepEqual(c.signals, ['SIGKILL']);
});

test('M13 JSON that is not an object, or has no type, counts as garbage and changes nothing', () => {
  const { voice, child } = setup(); voice.start(); const c = child();
  for (const l of ['null', '5', '"x"', '[1]', '{"text":"hello"}', '{"type":5}']) c.raw(l + '\n');
  assert.equal(voice.snapshot().state, 'listening');
  assert.equal(voice.snapshot().text, '');
});

test('M14 an endless line without a newline kills the helper', () => {
  const { voice, child } = setup(); voice.start(); const c = child();
  c.raw('x'.repeat(MAX_LINE_BYTES + 10));
  assert.equal(voice.snapshot().error.code, 'bad_output');
  assert.deepEqual(c.signals, ['SIGKILL']);
});

test('M15 non-string text fields are ignored, not coerced into commands', () => {
  const { voice, child } = setup(); voice.start(); const c = child();
  c.say({ type: 'partial', seq: 1, text: { toString: 'x' } });
  c.say({ type: 'final', text: ['delete everything'] });
  assert.notEqual(voice.snapshot().text, 'delete everything');
});

test('M16 stop escalates: "stop" line, then SIGTERM after the grace, then SIGKILL and a hung error', () => {
  const { voice, clock, child } = setup({ stopGraceMs: 1000 });
  voice.start(); const c = child(); c.say({ type: 'ready' });
  voice.stop();
  assert.equal(c.written, 'stop\n');
  clock.advance(999); assert.deepEqual(c.signals, []);
  clock.advance(1); assert.deepEqual(c.signals, ['SIGTERM']);
  clock.advance(1000); assert.deepEqual(c.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(voice.snapshot().error.code, 'helper_hung');
});

test('M17 a helper that finishes in time is never signalled', () => {
  const { voice, clock, sent, child } = setup({ stopGraceMs: 1000 });
  voice.start(); const c = child(); c.say({ type: 'ready' });
  voice.stop(); c.say({ type: 'final', text: 'what is up' }); c.exit(0);
  assert.equal(clock.pending(), 1);   // only the rules' send timer is left; the stop and watchdog timers are gone
  clock.advance(10000);
  assert.deepEqual(c.signals, []);
  assert.equal(sent.length, 1);
});

test('M18 total runtime watchdog: a helper that outlives maxSeconds by 10 seconds is killed', () => {
  const { voice, clock, child } = setup();
  voice.start({ maxSeconds: 5 }); child().say({ type: 'ready' });
  clock.advance(14999); assert.deepEqual(child().signals, []);
  clock.advance(1);
  assert.equal(voice.snapshot().error.code, 'helper_hung');
  assert.deepEqual(child().signals, ['SIGKILL']);
});

test('M19 cancel while listening kills the helper and sends nothing, even if a final arrives late', () => {
  const { voice, clock, sent, child } = setup();
  voice.start(); const c = child(); c.say({ type: 'ready' }); c.say({ type: 'partial', seq: 1, text: 'delete the logs' });
  voice.cancel();
  assert.deepEqual(c.signals, ['SIGKILL']);
  c.say({ type: 'final', text: 'delete the logs' });
  c.exit(null, 'SIGKILL');
  clock.advance(60000);
  assert.equal(sent.length, 0);
  assert.equal(voice.snapshot().state, 'cancelled');
});

test('M20 a second start while running is ignored; after the run ends a new start works', () => {
  const { voice, spawned, child } = setup();
  assert.equal(voice.start(), true);
  assert.equal(voice.start(), false);
  assert.equal(spawned.length, 1);
  child().say({ type: 'final', text: 'what is up' }); child().exit(0);
  voice.rules.cancel();
  assert.equal(voice.start(), true);
  assert.equal(spawned.length, 2);
});

test('M21 level events are throttled and clamped; they are not part of state', () => {
  const { voice, clock, events, child } = setup({ levelIntervalMs: 100 });
  voice.start(); const c = child();
  for (let i = 0; i < 10; i++) { c.say({ type: 'level', value: 0.5 }); clock.advance(10); }
  c.say({ type: 'level', value: 5 }); c.say({ type: 'level', value: 'loud' });
  clock.advance(200); c.say({ type: 'level', value: -3 });
  const levels = events.filter(e => e.type === 'level').map(e => e.value);
  assert.deepEqual(levels, [0.5, 1, 0]);   // 10 per second at most; 5 is clamped to 1, 'loud' is ignored, -3 is clamped to 0
});

test('M22 bad options are refused with a typed error and nothing is spawned', () => {
  for (const o of [{ mode: 'rm' }, { locale: 'en-GB; rm -rf /' }, { locale: 5 }, { mode: 'file', file: 'relative.wav' }, { mode: 'file' }, { maxSeconds: 0 }, { maxSeconds: 9999 }, { mode: 'stub' }, { mode: 'stub', stubText: 'x', stubDelayMs: -1 }]) {
    const x = setup();
    assert.equal(x.voice.start(o), false, JSON.stringify(o));
    assert.equal(x.spawned.length, 0);
    assert.equal(x.voice.snapshot().error.code, 'bad_options');
  }
});

test('M23 stub mode writes the text to a private temp file, passes only its path, and removes it afterwards', () => {
  const { voice, spawned, child } = setup();
  voice.start({ mode: 'stub', stubText: 'restart the builder', stubDelayMs: 5 });
  const args = spawned[0].args;
  assert.equal(args[0], '--stub');
  const p = args[1];
  assert.ok(p.startsWith(os.tmpdir()) || p.startsWith('/private/'), p);
  assert.equal(fs.readFileSync(p, 'utf8'), 'restart the builder');
  assert.ok(!args.includes('restart the builder'), 'transcript text must never be an argument');
  child().say({ type: 'final', text: 'restart the builder' }); child().exit(0);
  assert.equal(fs.existsSync(p), false);
});

test('M24 hostile transcript text is never passed on the command line or as an environment variable', () => {
  const { voice, spawned } = setup();
  voice.start({ mode: 'stub', stubText: '$(touch /tmp/pwned); rm -rf ~' });
  const s = spawned[0];
  assert.ok(![...s.args, ...Object.values(s.env)].some(v => /pwned|rm -rf/.test(v)));
});

test('M25 file mode passes an absolute path', () => {
  const { voice, spawned } = setup();
  voice.start({ mode: 'file', file: '/tmp/clip.wav' });
  assert.deepEqual(spawned[0].args.slice(0, 2), ['--file', '/tmp/clip.wav']);
});

test('M26 toggle: start, stop, cancel a pending command, ignore while processing', () => {
  const { voice, clock, sent, child } = setup();
  assert.equal(voice.toggle(), true);
  assert.equal(voice.snapshot().state, 'listening');
  child().say({ type: 'ready' });
  assert.equal(voice.toggle(), true);
  assert.equal(voice.snapshot().state, 'processing');
  assert.equal(voice.toggle(), false);
  child().say({ type: 'final', text: 'restart the builder' }); child().exit(0);
  assert.equal(voice.snapshot().state, 'heard');
  voice.toggle();
  assert.equal(voice.snapshot().state, 'cancelled');
  clock.advance(10000);
  assert.equal(sent.length, 0);
});

test('M27 the whole path keeps the safety rule: a spoken risky command never sends without the click', () => {
  const { voice, clock, sent, child } = setup();
  voice.start(); child().say({ type: 'final', text: 'delete the old logs' }); child().exit(0);
  assert.equal(voice.snapshot().state, 'needs_click');
  clock.advance(10 * 60 * 1000);
  assert.equal(sent.length, 0);
  voice.approve();
  assert.equal(sent.length, 1);
});

test('M28 authStatus parses the helper probe, and reports errors as data', async () => {
  const { voice, spawned } = setup();
  const p = voice.authStatus();
  const c = spawned.at(-1).child;
  assert.deepEqual(spawned.at(-1).args, ['--auth-status']);
  c.say({ type: 'auth', speech: 'notDetermined', microphone: 'authorized', locale: 'en-GB', onDeviceSupported: true, recognizerAvailable: true }); c.say({ type: 'end' }); c.exit(0);
  assert.deepEqual(await p, { speech: 'notDetermined', microphone: 'authorized', locale: 'en-GB', speechNeeded: true, onDeviceSupported: true, recognizerAvailable: true });
  const q = voice.authStatus(); spawned.at(-1).child.say({ type: 'end' }); spawned.at(-1).child.exit(0);
  assert.deepEqual(await q, { error: 'bad_output' });
  const m = setup({ bin: '/nonexistent/x' });
  assert.deepEqual(await m.voice.authStatus(), { error: 'helper_missing' });
});

test('M29 authStatus times out and kills a stuck probe', async () => {
  const { voice, clock, spawned } = setup();
  const p = voice.authStatus({ timeoutMs: 1000 });
  clock.advance(1000);
  assert.deepEqual(await p, { error: 'timeout' });
  assert.deepEqual(spawned.at(-1).child.signals, ['SIGKILL']);
});

test('M30 permissionHint says what to do for each status', () => {
  assert.match(permissionHint({ speech: 'denied' }), /Speech Recognition/);
  assert.match(permissionHint({ microphone: 'restricted' }), /Microphone/);
  assert.match(permissionHint({ speech: 'notDetermined', microphone: 'authorized' }), /Allow microphone and speech/);
  assert.match(permissionHint({}), /System Settings/);
});

test('M31 dispose kills a running helper and clears timers; observers stop receiving events', () => {
  const { voice, clock, events, child } = setup();
  voice.start(); const c = child();
  voice.dispose();
  assert.deepEqual(c.signals, ['SIGKILL']);
  assert.equal(clock.pending(), 0);
  const n = events.length;
  c.say({ type: 'partial', seq: 1, text: 'late' });
  assert.equal(events.length, n);
});

test('M32 a throwing observer does not break the manager', () => {
  const { voice, child } = setup();
  voice.subscribe(() => { throw new Error('bad observer'); });
  voice.start(); child().say({ type: 'partial', seq: 1, text: 'still works' });
  assert.equal(voice.snapshot().text, 'still works');
});

test('M33 events from a finished run cannot touch the next run', () => {
  const { voice, spawned } = setup();
  voice.start(); const first = spawned[0].child; first.say({ type: 'final', text: 'what is up' }); first.exit(0);
  voice.rules.cancel();
  voice.start();
  first.say({ type: 'partial', seq: 9, text: 'ghost from the old run' });
  assert.notEqual(voice.snapshot().text, 'ghost from the old run');
  first.exit(1);
  assert.equal(voice.snapshot().state, 'listening');
});

// ---- bridge: SSE voice events
const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
function sse(bridge, p, onFrame) {
  const req = http.request({ host: '127.0.0.1', port: bridge.port, path: p }, resp => {
    let buf = ''; resp.setEncoding('utf8');
    resp.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const f = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.*)$/m.exec(f)?.[1]; const data = /^data: (.*)$/m.exec(f)?.[1]; if (ev) onFrame(ev, data ? JSON.parse(data) : null); } });
  });
  req.end();
  return () => req.destroy();
}
const waitUntil = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('timed out'); };
function getJson(bridge, p) {
  return new Promise((res, rej) => http.get({ host: '127.0.0.1', port: bridge.port, path: p }, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => res({ status: r.statusCode, body: b })); }).on('error', rej));
}

test('M34 bridge: new SSE clients get the voice snapshot first, then every state and level event as `event: voice`', async () => {
  const x = setup();
  const bridge = await createBridge({ state: new FakeState(), uiDir, voice: x.voice, heartbeatMs: 1000 });
  const frames = [];
  const close = sse(bridge, `/events?t=${bridge.token}`, (ev, data) => frames.push([ev, data]));
  try {
    await waitUntil(() => frames.some(f => f[0] === 'voice'));
    assert.equal(frames.find(f => f[0] === 'voice')[1].type, 'state');
    assert.equal(frames.find(f => f[0] === 'voice')[1].state.state, 'idle');
    x.voice.start(); x.child().say({ type: 'ready' }); x.child().say({ type: 'level', value: 0.4 }); x.child().say({ type: 'partial', seq: 1, text: 'what is' });
    await waitUntil(() => frames.some(f => f[0] === 'voice' && f[1].type === 'state' && f[1].state.text === 'what is'));
    assert.ok(frames.some(f => f[0] === 'voice' && f[1].type === 'level' && f[1].value === 0.4));
    assert.ok(frames.some(f => f[0] === 'voice' && f[1].type === 'helper' && f[1].ready));
    const r = await getJson(bridge, `/api/voice?t=${bridge.token}`);
    assert.equal(JSON.parse(r.body).state.state, 'hearing');
  } finally { close(); await bridge.close(); }
});

test('M35 bridge: voice endpoints keep the token rule and the read-only rule; no voice means null state and no frames', async () => {
  const bridge = await createBridge({ state: new FakeState(), uiDir, heartbeatMs: 1000 });
  const frames = [];
  const close = sse(bridge, `/events?t=${bridge.token}`, (ev) => frames.push(ev));
  try {
    assert.equal((await getJson(bridge, '/api/voice')).status, 401);
    assert.equal(JSON.parse((await getJson(bridge, `/api/voice?t=${bridge.token}`)).body).state, null);
    await waitUntil(() => frames.includes('state'));
    assert.ok(!frames.includes('voice'));
    const post = await new Promise(res => { const r = http.request({ host: '127.0.0.1', port: bridge.port, path: `/api/voice?t=${bridge.token}`, method: 'POST' }, resp => res(resp.statusCode)); r.end(); });
    assert.equal(post, 405);
  } finally { close(); await bridge.close(); }
});

test('M36 bridge close unsubscribes from the voice manager', async () => {
  const x = setup();
  const bridge = await createBridge({ state: new FakeState(), uiDir, voice: x.voice, heartbeatMs: 1000 });
  await bridge.close();
  assert.doesNotThrow(() => { x.voice.start(); x.child().say({ type: 'partial', seq: 1, text: 'after close' }); });
});

test('M37 createVoice can wrap an existing rules machine (the Electron main process shares one)', () => {
  const clock = fakeClock(); const sent = [];
  const rules = createVoiceRules({ clock, onSend: c => sent.push(c) });
  const spawn = () => new FakeChild();
  const voice = createVoice({ bin: BIN, rules, clock, spawn });
  assert.equal(voice.rules, rules);
  voice.start();
  assert.equal(rules.snapshot().state, 'listening');
});

test('M40 requestPermission is the only path that gives the helper the prompt opt-in, and a grant clears a blocked mic', async () => {
  const { voice, spawned, events } = setup();
  const optIn = ['CC_LISTEN', 'ALLOW', 'PROMPT'].join('_');
  voice.start(); const first = spawned[0].child;
  first.say({ type: 'error', code: 'not_authorized', message: 'no', speech: 'notDetermined', microphone: 'authorized' }); first.exit(3);
  await tick();
  assert.equal(voice.snapshot().state, 'blocked');
  const p = voice.requestPermission();
  const s = spawned.at(-1);
  assert.deepEqual(s.args, ['--request-auth']);
  assert.equal(s.env[optIn], '1');
  s.child.say({ type: 'auth', speech: 'authorized', microphone: 'authorized', locale: 'en-GB' }); s.child.exit(0);
  const auth = await p;
  assert.deepEqual([auth.speech, auth.microphone], ['authorized', 'authorized']);
  assert.equal(voice.snapshot().state, 'idle');
  assert.ok(events.some(e => e.type === 'permission'));
  voice.start();   // a normal start never carries the opt-in
  assert.equal(spawned.at(-1).env[optIn], undefined);
});

test('M41 requestPermission refuses while a run is live and survives a denial and garbage', async () => {
  const { voice, spawned } = setup();
  voice.start();
  assert.deepEqual(await voice.requestPermission(), { error: 'busy' });
  voice.cancel();
  const p = voice.requestPermission(); const s = spawned.at(-1);
  s.child.say({ type: 'auth', speech: 'denied', microphone: 'bogus' }); s.child.exit(0);
  const a = await p;
  assert.deepEqual([a.speech, a.microphone], ['denied', 'unknown']);
  const q = voice.requestPermission(); spawned.at(-1).child.raw('not json\n'); spawned.at(-1).child.exit(0);
  assert.deepEqual(await q, { error: 'bad_output' });
});

test('M42 listInputs parses the helper list, drops bad ids, and reports errors as data', async () => {
  const { voice, spawned } = setup();
  const p = voice.listInputs(); const s = spawned.at(-1);
  assert.deepEqual(s.args, ['--list-inputs']);
  s.child.say({ type: 'inputs', default: 'BuiltInMicrophoneDevice', devices: [{ uid: 'BuiltInMicrophoneDevice', name: 'MacBook Pro Microphone' }, { uid: '-rm -rf /', name: 'bad' }, { uid: 'x;y', name: 'bad2' }, { name: 'no uid' }] });
  s.child.exit(0);
  assert.deepEqual(await p, { devices: [{ uid: 'BuiltInMicrophoneDevice', name: 'MacBook Pro Microphone' }], default: 'BuiltInMicrophoneDevice' });
  const q = voice.listInputs(); spawned.at(-1).child.raw('nope\n'); spawned.at(-1).child.exit(0);
  assert.deepEqual(await q, { error: 'bad_output' });
});

test('M43 a chosen microphone is passed to the helper as --input; a bad id is refused', () => {
  const { voice, spawned } = setup();
  assert.equal(voice.start({ inputDevice: 'AppleUSBAudioEngine:Focusrite:Scarlett 2i2:123:1,2' }), true);
  assert.deepEqual(spawned[0].args.slice(0, 2), ['--input', 'AppleUSBAudioEngine:Focusrite:Scarlett 2i2:123:1,2']);
  voice.cancel();
  for (const bad of ['-x', '../x', 'a;b', '', 'x'.repeat(201)]) assert.equal(voice.start({ inputDevice: bad }), false, bad);
});

test('M29 when the helper says speech permission is not needed, the hint asks only for the microphone, and a blocked state clears once the microphone is allowed', async () => {
  const { permissionHint } = await import('../../core/voice.mjs');
  assert.match(permissionHint({ speech: 'notDetermined', microphone: 'denied', speechNeeded: false }), /Turn on the microphone/);
  assert.doesNotMatch(permissionHint({ speech: 'notDetermined', microphone: 'denied', speechNeeded: false }), /Turn on Speech Recognition/);
  assert.match(permissionHint({ speech: 'denied', microphone: 'authorized' }), /Turn on Speech Recognition/);
  const { voice, spawned } = setup();
  const p = voice.authStatus();
  const c = spawned.at(-1).child;
  c.say({ type: 'auth', speech: 'notDetermined', microphone: 'authorized', locale: 'en-GB', speechNeeded: false }); c.exit(0);
  assert.equal((await p).speechNeeded, false);
});

test('M38 names for the recogniser: cleaned to one safe argument (no separator, control or direction characters, no leading dash, no doubles, bounded), and never sent in stub mode', () => {
  assert.deepEqual(cleanVocab(['herdr', ' Herdr ', 'cx|chief', '--engine', 'a\u202eb\u0007', '', 42, null, 'x'.repeat(61), 'web-lead']), ['herdr', 'cx chief', 'a b', 'web-lead']);
  assert.equal(cleanVocab(Array.from({ length: 300 }, (_, i) => `name ${i}`)).length, VOCAB_MAX);
  assert.deepEqual(cleanVocab('herdr'), []); assert.deepEqual(cleanVocab(null), []);
  const a = setup(); assert.equal(a.voice.start({ locale: 'es-ES', vocab: ['uni-chief', 'Acme', 'uni-chief'] }), true);
  assert.deepEqual(a.spawned[0].args.slice(0, 4), ['--locale', 'es-ES', '--vocab', 'uni-chief|Acme']);
  const b = setup(); assert.equal(b.voice.start({ vocab: [] }), true); assert.ok(!b.spawned[0].args.includes('--vocab'));
  const c = setup(); assert.equal(c.voice.start({ vocab: 'uni-chief' }), false); assert.equal(c.spawned.length, 0);
});

test('M39 bridge: starting to listen passes the names of the spaces, tabs and agents on the board, plus herdr and Spaces Orchestrator', async () => {
  const x = setup(); const state = new FakeState();
  state.model = { counts: {}, workspaces: [{ id: 'w1', label: 'University', tabs: [{ id: 't1', label: 'study', panes: [{ id: 'p1', name: 'uni-chief' }, { id: 'p2', name: null }] }] }, { id: 'w2', label: 'Acme|x', tabs: [] }] };
  const bridge = await createBridge({ state, uiDir, voice: x.voice, heartbeatMs: 1000 });
  try {
    bridge.voiceAct({ act: 'mic' });
    const args = x.spawned.at(-1).args;
    assert.equal(args[args.indexOf('--vocab') + 1], 'herdr|Spaces Orchestrator|University|study|uni-chief|Acme x');
  } finally { await bridge.close(); }
});
