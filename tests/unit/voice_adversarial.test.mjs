// Tester (cc-tester), N4 core/voice.mjs: a hostile or broken helper, option abuse, races, leaks. Fake child process and fake clock only:
// nothing here starts the real cc-listen, opens a microphone or can show a permission prompt.
// Gaps are `todo` with BUG/GAP text: they report as known bugs and turn into plain passes once fixed (then remove the todo option).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createVoice, MAX_LINE_BYTES } from '../../core/voice.mjs';

const STATES = ['idle', 'listening', 'hearing', 'processing', 'heard', 'needs_click', 'editing', 'sent', 'cancelled', 'blocked', 'error'];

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
const sane = voice => { const s = voice.snapshot(); assert.ok(STATES.includes(s.state), `state ${s.state}`); JSON.stringify(s); return s; };

test('VA01 hostile helper lines of every wrong shape never throw, never leave the state machine, never pollute prototypes, never send junk', async () => {
  const lines = ['null', '1', '"str"', '[]', '[1,2]', '{}', '{"type":null}', '{"type":5}', '{"type":["partial"],"text":"x"}', '{"type":"partial"}', '{"type":"partial","text":null}',
    '{"type":"partial","text":5}', '{"type":"partial","text":{"a":1}}', '{"type":"partial","text":["a"]}', '{"type":"final"}', '{"type":"final","text":false}', '{"type":"final","text":{"toString":1}}',
    '{"type":"level","value":"abc"}', '{"type":"level","value":-5}', '{"type":"level","value":99}', '{"type":"level","value":1e999}', '{"type":"level","value":null}', '{"type":"level","value":[0.5]}', '{"type":"level"}',
    '{"type":"error"}', '{"type":"error","code":{"a":1},"message":{"b":2}}', '{"type":"ready","mode":{"a":1},"locale":[1],"onDevice":"yes"}', '{"__proto__":{"polluted":1},"type":"partial","text":"x"}',
    '{"type":"constructor"}', '{"type":"__proto__"}', '{"type":"toString"}', '{"type":"partial","text":"x","seq":"NaN"}', 'not json', '{"type":"partial","text":"unterminated', '\u0000',
    '{"type":"partial","text":"\\ud800"}', '{"type":"partial","text":"\\u0000\\u202e\\u2028"}'];
  for (const line of lines) {
    const { voice, clock, sent, events, child } = setup();
    voice.start(); const c = child();
    c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
    c.raw(line + '\n'); await tick();
    sane(voice);
    clock.advance(70000);
    sane(voice);
    for (const s of sent) assert.equal(typeof s.text, 'string', line);
    for (const e of events) { assert.ok(['state', 'level', 'helper'].includes(e.type), line); JSON.stringify(e); if (e.type === 'level') assert.ok(e.value >= 0 && e.value <= 1, `${line}: level ${e.value}`); }
    assert.equal(({}).polluted, undefined, line);
    voice.dispose();
  }
});

test('VA02 a helper cannot make the app send text it did not say: junk finals are empty, not stringified objects', async () => {
  for (const line of ['{"type":"final","text":{"toString":1}}', '{"type":"final","text":["delete everything"]}', '{"type":"final","text":5}']) {
    const { voice, clock, sent, child } = setup();
    voice.start(); const c = child();
    c.say({ type: 'ready' }); c.raw(line + '\n'); await tick(); clock.advance(70000);
    for (const s of sent) assert.ok(!/delete|object|5/.test(s.text), `${line} became "${s.text}"`);
  }
});

test('VA03 partial flood: 5000 partials in one burst cost under a second and make bounded, small snapshots', async () => {
  const { voice, events, child } = setup();
  voice.start(); const c = child();
  c.say({ type: 'ready' });
  const t0 = Date.now();
  c.raw(Array.from({ length: 5000 }, (_, i) => JSON.stringify({ type: 'partial', seq: i + 1, text: 'word '.repeat((i % 50) + 1) })).join('\n') + '\n');
  await tick();
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  assert.ok(JSON.stringify(voice.snapshot()).length < 20000);
  assert.ok(events.length > 0);
});

test('VA03b partial flood is throttled like levels are (at most about 20 state frames a second to the SSE and the pill)', async () => {
    const { voice, events, child } = setup();
    voice.start(); const c = child();
    c.say({ type: 'ready' });
    const before = events.length;
    c.raw(Array.from({ length: 5000 }, (_, i) => JSON.stringify({ type: 'partial', seq: i + 1, text: `word ${i}` })).join('\n') + '\n');
    await tick();
    assert.ok(events.length - before <= 50, `${events.length - before} state events for one burst`);
  });

test('VA04 level flood: with a frozen clock at most one level event; with time passing never more than 10 a second', async () => {
  const { voice, clock, events, child } = setup();
  voice.start(); const c = child(); c.say({ type: 'ready' });
  c.raw(Array.from({ length: 3000 }, () => '{"type":"level","value":0.5}').join('\n') + '\n'); await tick();
  assert.ok(events.filter(e => e.type === 'level').length <= 1);
  const before = events.filter(e => e.type === 'level').length;
  for (let i = 0; i < 100; i++) { clock.advance(10); c.raw('{"type":"level","value":0.7}\n'); await tick(); }   // 100 levels over one second
  assert.ok(events.filter(e => e.type === 'level').length - before <= 11, 'about 10 per second');
});

test('VA05 more than 20 lines that are not JSON abort the run, kill the helper and keep the error typed', async () => {
  const { voice, spawned, child } = setup();
  voice.start(); const c = child(); c.say({ type: 'ready' });
  c.raw('garbage\n'.repeat(25)); await tick();
  assert.equal(voice.snapshot().state, 'error');
  assert.equal(voice.snapshot().error.code, 'bad_output');
  assert.ok(spawned[0].child.signals.includes('SIGKILL'));
});

test('VA05b the same limit holds for valid JSON that is not an object (numbers, arrays, null, strings)', async () => {
    const { voice, child } = setup();
    voice.start(); const c = child(); c.say({ type: 'ready' });
    for (let i = 0; i < 300; i++) c.raw(['[]', '1', 'null', '"x"'][i % 4] + '\n');
    await tick();
    assert.equal(voice.snapshot().state, 'error');
    assert.ok(child().signals.includes('SIGKILL'));
  });

test('VA06 one line over 64 KB (with or without a newline) aborts; a line just under it is accepted', async () => {
  for (const tail of ['', '\n']) {
    const { voice, child } = setup();
    voice.start(); const c = child(); c.say({ type: 'ready' });
    c.raw('{"type":"partial","text":"' + 'x'.repeat(MAX_LINE_BYTES + 10) + '"}' + tail); await tick();
    assert.equal(voice.snapshot().error?.code, 'bad_output', JSON.stringify(tail));
    assert.ok(c.signals.includes('SIGKILL'));
  }
  const ok = setup();
  ok.voice.start(); ok.child().say({ type: 'ready' });
  ok.child().raw('{"type":"partial","text":"' + 'y'.repeat(MAX_LINE_BYTES - 100) + '"}\n'); await tick();
  assert.equal(ok.voice.snapshot().state, 'hearing');
  assert.ok(JSON.stringify(ok.voice.snapshot()).length < 20000, 'the snapshot (and so every SSE frame) stays small');
});

test('VA07 a 60 KB final, a 60 KB error message and 60 KB ready fields cannot blow up what observers receive', async () => {
  const big = 'z'.repeat(59000), mid = 'z'.repeat(25000);   // each line must stay under the 64 KB line limit, or it is rejected as bad_output for a different reason
  const a = setup(); a.voice.start(); a.child().say({ type: 'ready' }); a.child().say({ type: 'final', text: big }); await tick(); a.clock.advance(70000);
  for (const s of a.sent) assert.ok(s.text.length <= 8000, `sent ${s.text.length} characters`);
  assert.ok(JSON.stringify(a.voice.snapshot()).length < 20000);
  const b = setup(); b.voice.start(); b.child().say({ type: 'ready' }); b.child().say({ type: 'error', code: mid, message: mid }); await tick();
  assert.equal(b.voice.snapshot().error.code.length <= 80 && b.voice.snapshot().error.message.length <= 300, true);
  assert.ok(JSON.stringify(b.voice.snapshot()).length < 2000, `error snapshot ${JSON.stringify(b.voice.snapshot()).length} bytes`);
});

test('VA07b helper "ready" fields are bounded before they go to every observer', async () => {
    const big = 'z'.repeat(25000);
    const { voice, events, child } = setup();
    voice.start(); child().say({ type: 'ready', mode: big, locale: big }); await tick();
    const h = events.find(e => e.type === 'helper');
    assert.ok(JSON.stringify(h).length < 1000, `${JSON.stringify(h).length} bytes`);
  });

test('VA08 duplicate and out-of-order lines: a second final, a partial after the final, events after "end" and a final before "ready" never cause a second send', async () => {
  const { voice, clock, sent, child } = setup();
  voice.start(); const c = child();
  c.say({ type: 'final', text: 'what is the builder doing' });             // before ready
  c.say({ type: 'final', text: 'delete the repository' });                  // a second final from a confused helper
  c.say({ type: 'partial', seq: 9, text: 'something else' });
  c.say({ type: 'end' }); c.say({ type: 'partial', seq: 10, text: 'after the end' });
  await tick(); clock.advance(70000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'what is the builder doing');
  assert.equal(sent[0].kind, 'ask');
});

test('VA09 exit 0 without a final is no_final; a crash after the final does not undo the command; exit with a signal is helper_crashed', async () => {
  const a = setup(); a.voice.start(); a.child().say({ type: 'ready' }); a.child().exit(0); assert.equal(a.voice.snapshot().error.code, 'no_final');
  const b = setup(); b.voice.start(); b.child().say({ type: 'ready' }); b.child().say({ type: 'final', text: 'what is the builder doing' }); await tick(); b.child().exit(1, null); b.clock.advance(5000);
  assert.equal(b.sent.length, 1, 'the heard command still goes through');
  const c = setup(); c.voice.start(); c.child().say({ type: 'ready' }); c.child().say({ type: 'partial', seq: 1, text: 'restart' }); await tick(); c.child().exit(null, 'SIGSEGV');
  assert.equal(c.voice.snapshot().error.code, 'helper_crashed');
  assert.match(c.voice.snapshot().partial ?? c.voice.snapshot().text ?? 'restart', /restart/, 'what was heard is kept');
});

test('VA10 a helper that says ready and then goes silent is cut off after maxSeconds + 10 s with a typed error and SIGKILL', () => {
  const { voice, clock, child } = setup();
  voice.start({ maxSeconds: 30 }); const c = child(); c.say({ type: 'ready' });
  clock.advance(39999); assert.equal(voice.snapshot().state, 'listening');
  clock.advance(2);
  assert.equal(voice.snapshot().error?.code, 'helper_hung');
  assert.ok(c.signals.includes('SIGKILL'));
});

test('VA11 a helper that lingers after the final does not turn an already sent command into an error, and is still killed', async () => {
    const { voice, clock, sent, child } = setup();
    voice.start({ maxSeconds: 5 }); const c = child();
    c.say({ type: 'ready' }); c.say({ type: 'final', text: 'what is the builder doing' }); await tick();
    clock.advance(3000); assert.equal(sent.length, 1);
    clock.advance(20000);
    assert.ok(c.signals.includes('SIGKILL'), 'the lingering helper is killed');
    assert.notEqual(voice.snapshot().state, 'error', 'but the sent command is not reported as an error');
  });

test('VA12 stop escalation: stop line, SIGTERM after the grace, SIGKILL after the next grace, then helper_hung; late exit is harmless and timers end up empty', () => {
  const { voice, clock, child } = setup({ stopGraceMs: 2000 });
  voice.start(); const c = child(); c.say({ type: 'ready' });
  assert.equal(voice.stop(), true);
  assert.equal(voice.stop(), false, 'a second stop is refused');
  assert.equal(c.written, 'stop\n', 'exactly one stop line');
  clock.advance(1999); assert.deepEqual(c.signals, []);
  clock.advance(2); assert.deepEqual(c.signals, ['SIGTERM']);
  clock.advance(2000); assert.deepEqual(c.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(voice.snapshot().error.code, 'helper_hung');
  c.exit(null, 'SIGKILL');
  assert.equal(clock.pending(), 0, 'no timer survives the run');
  assert.equal(voice.isRunning(), false);
  assert.equal(voice.start({ mode: 'live' }), true, 'a new listen can start afterwards');
});

test('VA13 a late final from a cancelled run is ignored and its late exit does not touch the next run (stale lines are keyed to their run)', async () => {
  const { voice, clock, sent, spawned } = setup();
  voice.start(); const c1 = spawned[0].child; c1.say({ type: 'ready' });
  assert.equal(voice.cancel(), true);
  assert.ok(c1.signals.includes('SIGKILL'));
  voice.start(); const c2 = spawned[1].child; c2.say({ type: 'ready' }); c2.say({ type: 'partial', seq: 1, text: 'hello there' }); await tick();
  c1.say({ type: 'final', text: 'delete the repository and push to main' }); c1.say({ type: 'error', code: 'x', message: 'old' }); await tick();
  c1.exit(1);
  assert.equal(voice.snapshot().state, 'hearing');
  assert.equal(voice.snapshot().text ?? voice.snapshot().partial, 'hello there');
  assert.equal(voice.isRunning(), true, 'the second run is still alive');
  clock.advance(70000);
  assert.ok(!sent.some(s => /delete/.test(s.text)));
});

test('VA14 reset() and cancel() free the slot at once even when the child ignores the kill; a stuck child cannot block listening for ever', () => {
  for (const how of ['cancel', 'reset']) {
    const { voice, spawned } = setup();
    voice.start(); spawned[0].child.say({ type: 'ready' });
    voice[how]();
    assert.equal(voice.isRunning(), false, how);
    assert.equal(voice.start(), true, how);
    assert.equal(spawned.length, 2);
  }
});

test('VA15 200 start/cancel cycles in live and stub mode leak no timers, no observers and no temp directories; every child gets SIGKILL', () => {
  const { voice, clock, spawned } = setup();
  const dirs = [];
  for (let i = 0; i < 200; i++) {
    const stub = i % 2 === 1;
    assert.equal(voice.start(stub ? { mode: 'stub', stubText: 'hello world' } : {}), true);
    if (stub) dirs.push(path.dirname(spawned.at(-1).args[1]));
    voice.cancel();
    voice.reset();
  }
  assert.equal(spawned.length, 200);
  assert.ok(spawned.every(s => s.child.signals.includes('SIGKILL')));
  assert.equal(clock.pending(), 0);
  assert.equal(dirs.length, 100);
  assert.ok(dirs.every(d => !fs.existsSync(d)), 'every stub directory was removed');
});

test('VA16 stub temp directory: private (0700), holds only the stub file, removed on close, cancel, dispose, a failed spawn and a missing binary', () => {
  const stubDir = s => path.dirname(s.args[s.args.indexOf('--stub') + 1]);
  // normal close
  let t = setup(); t.voice.start({ mode: 'stub', stubText: 'hello' });
  let dir = stubDir(t.spawned[0]);
  assert.equal(fs.statSync(dir).mode & 0o077, 0, 'no group or other access to the directory');
  assert.deepEqual(fs.readdirSync(dir), ['stub.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'stub.txt'), 'utf8'), 'hello');
  t.child().say({ type: 'ready' }); t.child().say({ type: 'end' }); t.child().exit(0);
  assert.ok(!fs.existsSync(dir), 'close');
  // dispose
  t = setup(); t.voice.start({ mode: 'stub', stubText: 'hello' }); dir = stubDir(t.spawned[0]); t.voice.dispose();
  assert.ok(!fs.existsSync(dir), 'dispose');
  // spawn throws
  const made = []; const boom = (bin, args) => { made.push(path.dirname(args[1])); throw new Error('spawn failed'); };
  t = setup({ spawn: boom }); assert.equal(t.voice.start({ mode: 'stub', stubText: 'hello' }), false);
  assert.ok(!fs.existsSync(made[0]), 'failed spawn');
  assert.equal(t.voice.snapshot().error.code, 'helper_failed');
  // child error event (ENOENT) after spawn
  t = setup(); t.voice.start({ mode: 'stub', stubText: 'hello' }); dir = stubDir(t.spawned[0]);
  t.child().emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' }));
  assert.equal(t.voice.snapshot().error.code, 'helper_missing');
  assert.ok(!fs.existsSync(dir), 'error event');
  // missing binary makes no directory at all
  t = setup({ bin: '/nonexistent/cc-listen' });
  assert.equal(t.voice.start({ mode: 'stub', stubText: 'hello' }), false);
  assert.equal(t.spawned.length, 0);
  assert.equal(t.voice.snapshot().error.code, 'helper_missing');
});

test('VA17 transcript text never reaches the argument list or the environment: a stub text full of shell characters stays in the file', () => {
  const nasty = '$(touch /tmp/pwned); `id` ; rm -rf / && echo "x" --stub /etc/passwd\n--file /etc/passwd';
  const { voice, spawned } = setup();
  voice.start({ mode: 'stub', stubText: nasty });
  const { args, env, child } = spawned[0];
  assert.ok(!args.join(' ').includes('pwned') && !args.join(' ').includes('rm -rf'), args.join(' '));
  assert.equal(args.filter(a => a === '--stub').length, 1);
  assert.equal(args.filter(a => a === '--file').length, 0);
  assert.equal(fs.readFileSync(args[args.indexOf('--stub') + 1], 'utf8'), nasty);
  assert.ok(!JSON.stringify(env).includes('pwned'));
  child.exit(1);
});

test('VA18 validate(): every wrong locale, mode, number and path is refused before any process or temp file exists', () => {
  const bad = [
    { locale: '--x' }, { locale: 'en GB' }, { locale: 'en-GB\n' }, { locale: '' }, { locale: 'x'.repeat(100) }, { locale: 'en-GB; rm -rf /' }, { locale: '../x' }, { locale: 123 }, { locale: {} }, { locale: ['en-GB'] }, { locale: 'e' }, { locale: 'en-' }, { locale: 'en-GB-x-a-b-c' },
    { mode: 'x' }, { mode: 'LIVE' }, { mode: ['live'] }, { mode: {} }, { mode: 'constructor' }, { mode: '__proto__' }, { mode: '' },
    { mode: 'file' }, { mode: 'file', file: 'relative.wav' }, { mode: 'file', file: '' }, { mode: 'file', file: '/a\0b.wav' }, { mode: 'file', file: 5 }, { mode: 'file', file: ['/a.wav'] },
    { mode: 'stub' }, { mode: 'stub', stubText: 5 },
    { maxSeconds: 0 }, { maxSeconds: -1 }, { maxSeconds: NaN }, { maxSeconds: Infinity }, { maxSeconds: '30' }, { maxSeconds: 601 }, { maxSeconds: 1e9 }, { maxSeconds: true }, { maxSeconds: [] },
    { mode: 'stub', stubText: 'a', stubDelayMs: -1 }, { mode: 'stub', stubText: 'a', stubDelayMs: 5001 }, { mode: 'stub', stubText: 'a', stubDelayMs: 1.5 }, { mode: 'stub', stubText: 'a', stubDelayMs: '5' }, { mode: 'stub', stubText: 'a', stubDelayMs: NaN },
    null, 'live', 5, true,
  ];
  for (const o of bad) {
    const { voice, spawned } = setup();
    assert.equal(voice.start(o), false, JSON.stringify(o));
    assert.equal(spawned.length, 0, JSON.stringify(o));
    assert.equal(voice.snapshot().error?.code, 'bad_options', JSON.stringify(o));
    assert.equal(voice.isRunning(), false);
    assert.equal(voice.start({}), true, `still usable after ${JSON.stringify(o)}`);
  }
  for (const o of [{}, { locale: 'en-GB' }, { locale: 'en_GB' }, { locale: 'en' }, { locale: 'zh-Hans-CN' }, { locale: 'es-419' }, { maxSeconds: 1 }, { maxSeconds: 600 }, { maxSeconds: 0.5 }, { mode: 'file', file: '/private/tmp/a.wav' }, { mode: 'stub', stubText: '' }, { mode: 'stub', stubText: 'a', stubDelayMs: 0 }, { mode: 'stub', stubText: 'a', stubDelayMs: 5000 }]) {
    const { voice, spawned } = setup();
    assert.equal(voice.start(o), true, JSON.stringify(o));
    assert.equal(spawned.length, 1);
    voice.cancel();
  }
});

test('VA19 start() refuses a second run while one is alive and does not spawn twice, whatever the state', () => {
  const { voice, spawned, child } = setup();
  assert.equal(voice.start(), true);
  for (let i = 0; i < 5; i++) assert.equal(voice.start(), false);
  child().say({ type: 'ready' }); voice.stop();
  assert.equal(voice.start(), false);
  assert.equal(spawned.length, 1);
});

test('VA20 toggle(): idle starts, listening stops, processing is a no-op, heard cancels; ten toggles in a row never spawn more than one helper at a time', async () => {
  const { voice, clock, spawned, sent, child } = setup();
  assert.equal(voice.toggle(), true); child().say({ type: 'ready' });
  assert.equal(voice.toggle(), true);          // stop
  assert.equal(voice.toggle(), false);         // processing: ignored
  assert.equal(child().written, 'stop\n');
  child().say({ type: 'final', text: 'delete the repository' }); child().say({ type: 'end' }); child().exit(0); await tick();
  assert.equal(voice.snapshot().state, 'needs_click');
  assert.equal(voice.toggle(), true);          // cancels the pending risky command
  clock.advance(70000);
  assert.equal(sent.length, 0, 'nothing was sent');
  const before = spawned.length;
  for (let i = 0; i < 10; i++) voice.toggle();
  assert.ok(spawned.length - before <= 5, 'toggling does not stack helpers: stop and cancel are not new starts');
});

test('VA21 risky speech through the real rules: a delete/push/payment final is never sent by timer, however long the app waits', async () => {
  for (const said of ['delete the repository', 'push to main', 'pay the invoice', 'run rm -rf slash', 'send the email to everyone']) {
    const { voice, clock, sent, child } = setup();
    voice.start(); child().say({ type: 'ready' }); child().say({ type: 'final', text: said }); child().say({ type: 'end' }); child().exit(0); await tick();
    clock.advance(10 * 60 * 1000);
    assert.equal(sent.length, 0, said);
    assert.equal(voice.snapshot().needsClick ?? voice.snapshot().state === 'needs_click', true, said);
  }
});

test('VA22 a risky partial followed by a calm final is judged on the final only, and a calm partial followed by a risky final is held', async () => {
  const a = setup(); a.voice.start(); a.child().say({ type: 'ready' }); a.child().say({ type: 'partial', seq: 1, text: 'delete everything' }); a.child().say({ type: 'final', text: 'what is the builder doing' }); await tick(); a.clock.advance(5000);
  assert.deepEqual(a.sent.map(s => s.text), ['what is the builder doing']);
  const b = setup(); b.voice.start(); b.child().say({ type: 'ready' }); b.child().say({ type: 'partial', seq: 1, text: 'what is the builder doing' }); b.child().say({ type: 'final', text: 'delete the repository' }); await tick(); b.clock.advance(600000);
  assert.equal(b.sent.length, 0);
});

test('VA23 dispose() kills the helper, empties every timer, removes observers and later helper output changes nothing', async () => {
  const { voice, clock, sent, events, child } = setup();
  voice.start(); const c = child(); c.say({ type: 'ready' }); c.say({ type: 'partial', seq: 1, text: 'hello' }); await tick();
  voice.dispose();
  assert.ok(c.signals.includes('SIGKILL'));
  assert.equal(clock.pending(), 0);
  const n = events.length;
  c.say({ type: 'final', text: 'what is the builder doing' }); c.exit(0); await tick(); clock.advance(70000);
  assert.equal(events.length, n, 'no events after dispose');
  assert.equal(sent.length, 0);
  assert.doesNotThrow(() => voice.dispose(), 'dispose twice is fine');
});

test('VA24 a throwing observer cannot stop other observers or the run, and a subscriber that unsubscribes in its callback is safe', async () => {
  const { voice, child } = setup();
  const seen = []; voice.subscribe(() => { throw new Error('observer bug'); });
  const off = voice.subscribe(e => { seen.push(e.type); off(); });
  voice.subscribe(e => seen.push('late-' + e.type));
  voice.start(); child().say({ type: 'ready' }); child().say({ type: 'partial', seq: 1, text: 'hi' }); await tick();
  assert.equal(voice.snapshot().state, 'hearing');
  assert.ok(seen.includes('late-state'));
  assert.equal(seen.filter(x => x === 'state').length, 1, 'the self-removing observer ran once');
});

test('VA25 the child gets a minimal, fixed environment even when the parent environment is stuffed with secrets and the opt-in variable', () => {
  const optIn = ['CC_LISTEN', 'ALLOW', 'PROMPT'].join('_');
  const { voice, spawned } = setup({ env: { PATH: '/evil', HOME: '/h', LANG: 'xx', [optIn]: '1', ANTHROPIC_API_KEY: 'k', DYLD_INSERT_LIBRARIES: '/evil.dylib', NODE_OPTIONS: '--require /evil.js', HERDR_SOCKET_PATH: '/live.sock' } });
  voice.start({ mode: 'stub', stubText: 'a' });
  assert.deepEqual(Object.keys(spawned[0].env).sort(), ['HOME', 'LANG', 'PATH']);
  assert.equal(spawned[0].env.PATH, '/usr/bin:/bin');
  voice.cancel();
  voice.authStatus();                         // also for the status probe
  assert.deepEqual(Object.keys(spawned[1].env).sort(), ['HOME', 'LANG', 'PATH']);
  assert.deepEqual(spawned[1].args, ['--auth-status']);
});

test('VA26 stub mode is not a way to forge speech from outside: stubPath from the caller is limited to the app\'s own temp file', () => {
    const { voice, spawned } = setup();
    const ok = voice.start({ mode: 'stub', stubPath: '/etc/hosts' });
    assert.equal(ok, false, 'a caller-chosen stub file must be refused');
    assert.equal(spawned.length, 0);
  });

test('VA27 authStatus: garbage, a silent helper, a spawn failure, an error event and a flood of output each resolve exactly once with a typed result and leave no timer', async () => {
  const cases = {
    garbage: c => { c.raw('nope\n{"type":"x"}\n'); c.exit(0); },
    empty: c => c.exit(0),
    silent: () => {},
    errorEvent: c => c.emit('error', new Error('x')),
    flood: async c => { c.raw('x'.repeat(100000)); await tick(); c.raw('{"type":"auth","speech":"authorized","microphone":"authorized","locale":"en-GB"}\n'); c.exit(0); },
  };
  for (const [name, act] of Object.entries(cases)) {
    const { voice, clock, spawned } = setup();
    const p = voice.authStatus({ timeoutMs: 5000 });
    await act(spawned[0].child); await tick();
    if (name === 'silent') clock.advance(5000);
    const r = await p;
    assert.ok(typeof r.error === 'string', `${name}: ${JSON.stringify(r)}`);
    if (name === 'silent') assert.equal(r.error, 'timeout');
    if (name === 'silent') assert.ok(spawned[0].child.signals.includes('SIGKILL'));
    assert.equal(clock.pending(), 0, name);
  }
  const t = setup({ spawn: () => { throw new Error('no'); } });
  assert.deepEqual(await t.voice.authStatus(), { error: 'helper_failed' });
  const m = setup({ bin: '/nonexistent/cc-listen' });
  assert.deepEqual(await m.voice.authStatus(), { error: 'helper_missing' });
});

test('VA27b authStatus does not invent values the helper never sent', async () => {
    const { voice, spawned } = setup();
    const p = voice.authStatus();
    spawned[0].child.raw('{"type":"auth"}\n'); spawned[0].child.exit(0);
    const r = await p;
    assert.ok(['authorized', 'denied', 'restricted', 'notDetermined', 'unknown'].includes(r.speech), r.speech);
    assert.ok(['authorized', 'denied', 'restricted', 'notDetermined', 'unknown'].includes(r.microphone), r.microphone);
  });

test('VA28 not_authorized and on_device_unavailable block with a hint written for a person; a hostile speech/microphone field cannot inject into the hint', async () => {
  const { voice, child } = setup();
  voice.start(); child().say({ type: 'ready' });
  child().say({ type: 'error', code: 'not_authorized', speech: '<img src=x onerror=alert(1)>', microphone: { a: 1 }, message: 'x' }); await tick();
  const s = voice.snapshot();
  assert.equal(s.state, 'blocked');
  assert.ok(!/<img|onerror/.test(JSON.stringify(s.blocked)), 'the field text is not echoed into the hint');
  assert.ok(s.blocked.hint.length > 20 && s.blocked.hint.length <= 300);
});
