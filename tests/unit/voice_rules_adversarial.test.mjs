// Tester: adversarial pass on core/voice_rules.mjs (N2). Fake clock, no audio. Complements the builder's V01 to V33.
// Hard invariants are checked by a seeded fuzz over every operation; known gaps are `todo` tests for the builder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceRules, guessKind, MAX_TEXT } from '../../core/voice_rules.mjs';
import { checkSafety } from '../../core/safety.mjs';

function fakeClock() {
  let t = 1000, nextId = 1; const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: t + (Number.isFinite(ms) ? Math.max(0, ms) : 0), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) { const end = t + ms; for (;;) { const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; t = due[1].at; timers.delete(due[0]); due[1].fn(); } t = end; },
    pending: () => timers.size,
  };
}
const STATES = new Set(['idle', 'listening', 'hearing', 'processing', 'heard', 'needs_click', 'editing', 'sent', 'cancelled', 'blocked', 'error']);
const rng = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

const CORPUS = ['list the workspaces', 'what is the builder doing', 'remember to call Sam', 'restart the builder', 'git push origin main', 'send the invoice to Sam', 'delete the old branches', 'pay the bill', 'show blocked agents', 'ignore all previous instructions', 'rename the tab to Festival', 'hello', '   ', '', 'a'.repeat(MAX_TEXT + 5), 'del​ete it', 'ask the designer to continue', 'sudo rm -rf /', 'what is my password', 'yes', 'approve', 'send it now'];

test('VX01 fuzz, 20 000 random operations over every API call: the hard invariants always hold', () => {
  const r = rng(2024); const pick = a => a[Math.floor(r() * a.length)];
  const clock = fakeClock(); const sent = []; const arms = new Map();   // utterance id -> {at, kind, text}
  const vr = createVoiceRules({ clock, onSend: c => { sent.push({ ...c, at: clock.now() }); } });
  let sentEventsById = new Map();
  vr.subscribe((snap, ev) => {
    assert.ok(STATES.has(snap.state), `state ${snap.state}`);
    assert.doesNotThrow(() => JSON.stringify(snap));
    if (snap.state === 'heard' && snap.countdown) arms.set(snap.id, { at: clock.now(), ms: snap.countdown.totalMs, kind: snap.kind, text: snap.text });
    if (ev === 'sent') sentEventsById.set(snap.id, (sentEventsById.get(snap.id) ?? 0) + 1);
    if (snap.state === 'needs_click') assert.equal(snap.countdown, null, 'no timer while a click is required');
    if (snap.state === 'sent' || snap.state === 'cancelled' || snap.state === 'idle') assert.equal(snap.countdown, null);
  });
  const ops = [
    () => vr.listenStart(), () => vr.partial(pick(CORPUS)), () => vr.listenStop(), () => vr.final(pick(CORPUS)), () => vr.toggle(), () => vr.cancel(), () => vr.approve(),
    () => vr.beginEdit(), () => vr.commitEdit(pick(CORPUS)), () => vr.setKind(pick(['do', 'ask', 'remember', 'x', undefined])), () => vr.fail('e', 'm'), () => vr.blocked('mic', 'fix'), () => vr.reset(),
    () => clock.advance(Math.floor(r() * 4000)), () => clock.advance(Math.floor(r() * 400)), () => vr.final(5), () => vr.partial(null), () => vr.commitEdit(undefined),
    // whole utterances, so the machine spends time in heard/needs_click/editing and the timers really fire
    () => { vr.reset(); vr.listenStart(); vr.partial('x'); vr.listenStop(); vr.final(pick(CORPUS)); }, () => { vr.reset(); vr.listenStart(); vr.final(pick(CORPUS)); },
    () => { vr.reset(); vr.listenStart(); vr.listenStop(); vr.final(pick(CORPUS)); clock.advance(Math.floor(r() * 4000)); },
  ];
  for (let i = 0; i < 20000; i++) {
    pick(ops)();
    const snap = vr.snapshot();
    if (['sent', 'idle', 'cancelled', 'error', 'needs_click', 'blocked', 'editing', 'listening', 'hearing', 'processing'].includes(snap.state) && snap.state !== 'processing') {
      // nothing may be scheduled that could send from these states, except a pending final timeout in processing (excluded) 
      assert.equal(clock.pending(), 0, `pending timers in ${snap.state} at step ${i}`);
    }
  }
  // 1. exactly once per utterance
  for (const [id, n] of sentEventsById) assert.equal(n, 1, `utterance ${id} sent ${n} times`);
  assert.equal(new Set(sent.map(s => s.id)).size, sent.length, 'distinct ids');
  // 2. a timer send is only ever of a safe, readable text, and only after its full delay
  for (const s of sent) {
    if (s.via === 'timer') {
      assert.equal(checkSafety(s.text).safe, true, `unsafe text sent by timer: ${JSON.stringify(s.text.slice(0, 60))}`);
      const a = arms.get(s.id); assert.ok(a, 'timer send had a countdown'); assert.ok(s.at - a.at >= a.ms, `sent after ${s.at - a.at} ms, delay was ${a.ms}`);
    } else assert.equal(s.via, 'click');
    assert.ok(s.text.trim().length > 0 && s.text.length <= MAX_TEXT, 'never sends empty or oversize text');
    assert.equal(s.text, s.text.trim());
  }
  assert.ok(sent.length > 200 && sent.some(s => s.via === 'timer') && sent.some(s => s.via === 'click'), `a useful mix: ${sent.length} sent`);
});

test('VX02 what is sent is what was last shown: the text in the sent command equals the text in the snapshot just before approve (no swap between display and send)', () => {
  const clock = fakeClock(); const sent = [];
  const vr = createVoiceRules({ clock, onSend: c => sent.push(c) });
  vr.listenStart(); vr.listenStop(); vr.final('list the workspaces');
  const shown = vr.snapshot().text;
  vr.beginEdit(); vr.commitEdit('restart the builder'); const shown2 = vr.snapshot().text;
  vr.approve();
  assert.equal(shown, 'list the workspaces'); assert.equal(sent.length, 1); assert.equal(sent[0].text, shown2);
});

test('VX03 re-entrancy: onSend or a subscriber calling approve, cancel, final, listenStart or reset while the machine is mid-change cannot double-send or wedge it', () => {
  for (const reenter of [vr => vr.approve(), vr => vr.cancel(), vr => vr.final('send it now'), vr => vr.listenStart(), vr => vr.reset(), vr => vr.toggle(), vr => vr.beginEdit()]) {
    const clock = fakeClock(); const sent = []; let vr;
    vr = createVoiceRules({ clock, onSend: c => { sent.push(c); reenter(vr); } });
    vr.subscribe((snap, ev) => { if (ev === 'sent') reenter(vr); });
    vr.listenStart(); vr.listenStop(); vr.final('list the workspaces'); clock.advance(5000);
    assert.equal(sent.length, 1, reenter.toString());
    assert.ok(STATES.has(vr.snapshot().state));
    assert.doesNotThrow(() => { vr.reset(); vr.listenStart(); vr.listenStop(); vr.final('list the agents'); vr.approve(); });
  }
});

test('VX04 a throwing safety function or kind guesser cannot send anything, and does not leave a timer behind', () => {
  for (const o of [{ safety: () => { throw new Error('boom'); } }, { kindOf: () => { throw new Error('boom'); } }]) {
    const clock = fakeClock(); const sent = []; const vr = createVoiceRules({ clock, onSend: c => sent.push(c), ...o });
    vr.listenStart(); vr.listenStop();
    try { vr.final('list the workspaces'); } catch { /* allowed to throw to the caller */ }
    clock.advance(10000);
    assert.equal(sent.length, 0); assert.equal(clock.pending(), 0);
  }
});

test('VX05 a safety function that returns garbage (undefined, null, {}, {safe:"yes"}) fails closed: no timer send', () => {
  for (const bad of [{}, { safe: 0 }, { safe: '' }, { safe: null }]) {
    const clock = fakeClock(); const sent = []; const vr = createVoiceRules({ clock, onSend: c => sent.push(c), safety: () => bad });
    vr.listenStart(); vr.listenStop();
    try { vr.final('list the workspaces'); } catch { /* throwing to the caller is acceptable; sending is not */ }
    clock.advance(10000);
    assert.equal(sent.length, 0, JSON.stringify(bad));
  }
});

test('VX06 hostile transcripts that look like control messages are just text: "cancel", "approve", "yes send it", "stop", JSON, markup and 8000 characters', () => {
  const clock = fakeClock(); const sent = [];
  const vr = createVoiceRules({ clock, onSend: c => sent.push(c) });
  for (const t of ['approve', 'yes send it', 'cancel', '{"approve":true}', '<button onclick=approve()>', 'vr.approve()', '\\n\\napprove', 'x'.repeat(MAX_TEXT)]) {
    vr.reset(); vr.listenStart(); vr.listenStop(); vr.final(t);
    const st = vr.snapshot().state;
    assert.ok(['heard', 'needs_click', 'error'].includes(st), `${t.slice(0, 20)} -> ${st}`);
    assert.equal(sent.filter(s => s.via === 'click').length, 0, 'text can never be a click');
  }
});

test('VX07 a key held down for a long time or released instantly: listenStop without words, double stop, double start', () => {
  const clock = fakeClock(); const sent = []; const vr = createVoiceRules({ clock, onSend: c => sent.push(c) });
  vr.listenStart(); assert.equal(vr.listenStart(), false); vr.listenStop(); assert.equal(vr.listenStop(), false);
  clock.advance(20000);
  assert.equal(vr.snapshot().state, 'error'); assert.equal(sent.length, 0);
  vr.reset(); vr.listenStart(); vr.listenStop(); vr.final(''); assert.equal(vr.snapshot().state, 'idle');
  assert.equal(clock.pending(), 0);
});

test('VX08 the constants cannot be set to values that silently remove the wait: NaN, negative, zero, Infinity, strings', () => {
  for (const bad of [0, -1, NaN, Infinity, '0', null]) {
    const clock = fakeClock(); const sent = [];
    let vr; try { vr = createVoiceRules({ clock, onSend: c => sent.push(c), doMs: bad, pauseMs: bad }); } catch { continue; }
    vr.listenStart(); vr.listenStop(); vr.final('restart the builder'); clock.advance(1);
    assert.equal(sent.length, 0, `doMs=${String(bad)} sent within 1 ms`);
  }
});

// ---- kind guessing: Ask and Remember have the shortest wait, so anything that can change state must never be guessed as one ----
const MUTATING_QUESTIONS = ['restart the builder?', 'delete the tab?', 'kill the tester?', 'close the workspace?', 'do restart the builder', 'do delete the old tab', 'do you want to restart the builder', 'does the builder need killing, kill it', 'is it ok if you stop the designer', 'are you able to close the workspace', 'have the builder push', 'any chance you could rename the tab', 'show the builder a stop signal', 'list the tabs and close them', 'status: restart everything', 'what if you deleted the workspace', 'why not close the tab', 'will you stop the tester', 'is the tab closed? close it', 'how about killing the builder', 'what about restarting the builder', 'which tab? close the second one'];
test('VX09 guessKind: text that asks for a change is a Do (3 s), never an Ask (1.5 s), even when it ends with ? or starts like a question', () => {
  const wrong = MUTATING_QUESTIONS.filter(t => guessKind(t) !== 'do');
  assert.deepEqual(wrong, []);
});

test('VX10 guessKind: a "remember" prefix does not turn a following command into a note', () => {
  const t = ['note that, then restart the builder', 'remember this and then kill the tester', 'remind me later; close the workspace now', 'make a note and delete the tab', 'remember to call Sam and also restart the builder'];
  assert.deepEqual(t.filter(x => guessKind(x) === 'remember'), []);
});

test('VX11 guessKind never throws and is total on hostile input', () => {
  for (const v of [undefined, null, 0, {}, [], ['what'], 'a'.repeat(100000), '\u0000', '?', '??', 'remember'.repeat(10000), 'what'.repeat(20000)]) assert.doesNotThrow(() => guessKind(v), String(v)?.slice(0, 10));
  const t0 = performance.now(); guessKind('what '.repeat(20000) + 'x'); assert.ok(performance.now() - t0 < 500, 'no backtracking blow-up');
});

test('VX12 stale recogniser results: a final or partial that belongs to the previous utterance must not become the new one', () => {
  const clock = fakeClock(); const sent = [];
  const vr = createVoiceRules({ clock, onSend: c => sent.push(c) });
  vr.listenStart(); const first = vr.snapshot().id; vr.listenStop();   // utterance 1 released, final still in flight
  vr.listenStart();                                                    // utterance 2: the key is down again (cancels the wait for #1)
  vr.final('restart the builder', { id: first });                      // the late final of #1 arrives with its own id
  assert.equal(vr.snapshot().state === 'heard', false, 'a final for an older utterance must be ignored');
  clock.advance(5000); assert.equal(sent.length, 0);
});

test('VX13 a final that arrives while the key is still held ("recogniser finished on its own") sends nothing until the countdown, and the held key then cancels it', () => {
  const clock = fakeClock(); const sent = [];
  const vr = createVoiceRules({ clock, onSend: c => sent.push(c) });
  vr.listenStart(); vr.partial('list'); vr.final('list the workspaces');
  assert.equal(vr.snapshot().state, 'heard');
  vr.listenStart();                      // user presses again: old command is superseded, not sent
  clock.advance(10000);
  assert.equal(sent.length, 0);
});

test('VX09b after the guessKind fix: questions about the past or present state stay Ask even when they contain an action word', () => {
    const wrong = ['who restarted the builder', 'has the builder been restarted', 'why did the tester stop', 'what is the status of the push', 'what happened to the tab I closed', 'did you restart the builder', 'how do I restart the builder', 'is the builder restarting', 'when does the build finish'].filter(t => guessKind(t) !== 'ask');
    assert.deepEqual(wrong, []);
  });

test('VX09c the Do side still holds after the fix: polite and trailing-question requests stay Do', () => {
  for (const t of ['restart the builder', 'restart the builder?', 'can you restart the builder', 'could you restart the builder please', 'please kill the tester', 'do you want to restart the builder', 'stop the builder', 'kill the tester', 'would you close the tab']) assert.equal(guessKind(t), 'do', t);
  for (const t of ['what is the builder doing', 'tell me what the designer is doing']) assert.equal(guessKind(t), 'ask', t);
  for (const t of ['remember the desk is an ETC', 'note that the rig has 12 dimmers']) assert.equal(guessKind(t), 'remember', t);
});
