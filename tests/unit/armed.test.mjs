import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createArmed, ARMED_MS } from '../../core/armed.mjs';

function fakeClock() {
  let t = 1000, nextId = 1; const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        t = due[1].at; timers.delete(due[0]); due[1].fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

test('AR01 it starts unarmed, arms for five minutes, and says how long is left', () => {
  const clock = fakeClock(); const a = createArmed({ clock });
  assert.equal(a.isArmed(), false);
  assert.deepEqual(a.snapshot(), { armed: false, totalMs: ARMED_MS, remainingMs: 0, reason: null });
  assert.equal(ARMED_MS, 5 * 60 * 1000);
  a.arm(); clock.advance(60_000);
  assert.deepEqual(a.snapshot(), { armed: true, totalMs: ARMED_MS, remainingMs: ARMED_MS - 60_000, reason: null });
});

test('AR02 it disarms by itself when the time is up, tells the listeners once, and gives the reason', () => {
  const clock = fakeClock(); const a = createArmed({ clock }); const seen = [];
  a.subscribe(s => seen.push(`${s.armed}:${s.reason}`));
  a.arm(); clock.advance(ARMED_MS - 1);
  assert.equal(a.isArmed(), true);
  clock.advance(1);
  assert.equal(a.isArmed(), false);
  assert.deepEqual(seen, ['true:null', 'false:timeout']);
  assert.equal(clock.pending(), 0);
});

test('AR03 arming again restarts the full time; disarming by hand stops the timer and says user', () => {
  const clock = fakeClock(); const a = createArmed({ clock });
  a.arm(); clock.advance(ARMED_MS - 10); a.arm(); clock.advance(ARMED_MS - 10);
  assert.equal(a.isArmed(), true);
  assert.equal(a.disarm().reason, 'user');
  assert.equal(clock.pending(), 0);
  assert.equal(a.disarm().armed, false);
});

test('AR04 a bad total time falls back to five minutes; a throwing listener does not break the switch; dispose disarms', () => {
  for (const totalMs of [0, -1, NaN, Infinity, 3600001, '300']) assert.equal(createArmed({ totalMs: /** @type {any} */ (totalMs) }).totalMs, ARMED_MS);
  const clock = fakeClock(); const a = createArmed({ clock, totalMs: 1000 });
  a.subscribe(() => { throw new Error('boom'); });
  a.arm(); assert.equal(a.isArmed(), true);
  a.dispose(); assert.equal(a.isArmed(), false); assert.equal(a.snapshot().reason, 'shutdown');
});

test('AR05 whatever the order of arm, disarm and waiting, it is never armed more than the total time after the last arm', () => {
  const step = fc.oneof(fc.constant({ op: 'arm' }), fc.constant({ op: 'disarm' }), fc.record({ op: fc.constant('wait'), ms: fc.integer({ min: 0, max: 400_000 }) }));
  fc.assert(fc.property(fc.array(step, { maxLength: 40 }), steps => {
    const clock = fakeClock(); const a = createArmed({ clock });
    let lastArm = null;
    for (const s of steps) {
      if (s.op === 'arm') { a.arm(); lastArm = clock.now(); } else if (s.op === 'disarm') { a.disarm(); lastArm = null; } else clock.advance(s.ms);
      const expected = lastArm !== null && clock.now() - lastArm < ARMED_MS;
      assert.equal(a.isArmed(), expected);
      assert.ok(a.snapshot().remainingMs <= ARMED_MS);
    }
  }), { numRuns: 300 });
});

test('AR06 a timer that fires a moment early or late still ends with the reason and one message to the listeners', () => {
  let t = 1000; /** @type {(() => void)[]} */ const fns = [];
  const clock = { now: () => t, setTimeout: fn => { fns.push(fn); return fns.length; }, clearTimeout: () => {} };
  const early = createArmed({ clock, totalMs: 400 }); const seen = []; early.subscribe(s => seen.push([s.armed, s.reason]));
  early.arm(); t += 399; fns.shift()();
  assert.equal(early.isArmed(), true); assert.equal(fns.length, 1);
  t += 1; fns.shift()();
  assert.deepEqual(early.snapshot(), { armed: false, totalMs: 400, remainingMs: 0, reason: 'timeout' });
  assert.deepEqual(seen, [[true, null], [false, 'timeout']]);

  const late = createArmed({ clock, totalMs: 400 }); const seen2 = []; late.subscribe(s => seen2.push([s.armed, s.reason]));
  late.arm(); t += 450;
  assert.deepEqual(late.snapshot(), { armed: false, totalMs: 400, remainingMs: 0, reason: 'timeout' });
  fns.shift()();
  assert.deepEqual(seen2, [[true, null], [false, 'timeout']]);
});
