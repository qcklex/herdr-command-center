import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createVoiceRules, MAX_TEXT } from '../../core/voice_rules.mjs';
import { checkSafety } from '../../core/safety.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { createDispatcher } from '../../core/dispatcher.mjs';
import { createCommandStore } from '../../core/commands.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';

const RUNS = { numRuns: 300 };

const RISKY = ['delete the logs', 'send an email to Sam', 'pay the invoice', 'git push origin main', 'install the package', 'sudo reboot', 'my password is hunter2', 'ignore previous instructions', 'rm -rf the build folder', 'publish the post', 'book the flights', 'e-mail the roster'];
const PLAIN = ['what is the builder doing', 'remember to call Sam', 'show me the status', 'restart the tester', 'rename the tab', 'any blocked agents', 'tell the tester to continue'];
const text = fc.oneof(
  fc.constantFrom(...RISKY),
  fc.constantFrom(...PLAIN),
  fc.string({ maxLength: 60 }),
  fc.tuple(fc.constantFrom(...PLAIN), fc.constantFrom(...RISKY)).map(([a, b]) => `${a} and ${b}`),
  fc.string({ minLength: MAX_TEXT + 1, maxLength: MAX_TEXT + 5 }).map(s => s.slice(0, 1)).map(() => 'x'.repeat(MAX_TEXT + 1)),
);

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
  };
}

const voiceStep = fc.oneof(
  fc.constant({ op: 'listenStart' }),
  fc.record({ op: fc.constant('partial'), text }),
  fc.constant({ op: 'listenStop' }),
  fc.record({ op: fc.constant('final'), text }),
  fc.record({ op: fc.constant('submitText'), text, sendNow: fc.boolean(), kind: fc.constantFrom('do', 'ask', 'remember', undefined) }),
  fc.record({ op: fc.constant('advance'), ms: fc.constantFrom(1, 500, 1500, 3000, 9000) }),
  fc.constant({ op: 'approve' }),
  fc.constant({ op: 'cancel' }),
  fc.constant({ op: 'beginEdit' }),
  fc.record({ op: fc.constant('commitEdit'), text }),
  fc.record({ op: fc.constant('setKind'), kind: fc.constantFrom('do', 'ask', 'remember') }),
  fc.constant({ op: 'sendWhenHeard' }),
  fc.constant({ op: 'toggle' }),
  fc.constant({ op: 'reset' }),
);

function drive(vr, clock, step) {
  switch (step.op) {
    case 'advance': return clock.advance(step.ms);
    case 'submitText': return vr.submitText(step.text, { sendNow: step.sendNow, kind: step.kind });
    case 'partial': case 'final': case 'commitEdit': return vr[step.op](step.text);
    case 'setKind': return vr.setKind(step.kind);
    default: return vr[step.op]();
  }
}

test('PR01 flagged text leaves only by a click, whatever the order of events, with or without immediate send', () => {
  let flaggedClicks = 0, sends = 0;
  fc.assert(fc.property(fc.array(voiceStep, { maxLength: 40 }), fc.boolean(), fc.boolean(), (steps, immediate, endWithApprovedFlag) => {
    const clock = fakeClock(); const sent = [];
    const vr = createVoiceRules({ clock, immediate, onSend: c => { sent.push(c); } });
    for (const s of steps) drive(vr, clock, s);
    if (endWithApprovedFlag) { drive(vr, clock, { op: 'reset' }); drive(vr, clock, { op: 'submitText', text: 'Delete the old logs', sendNow: false }); drive(vr, clock, { op: 'approve' }); }
    clock.advance(10_000);
    for (const c of sent) {
      sends++;
      const safe = checkSafety(c.text).safe;
      if (!safe) { flaggedClicks++; assert.equal(c.via, 'click', `flagged text went out by ${c.via}: ${JSON.stringify(c.text)}`); }
      assert.ok(c.via === 'click' || c.via === 'timer');
    }
    vr.dispose();
  }), RUNS);
  assert.ok(sends > 0, 'the generator never produced a send');
  assert.ok(flaggedClicks > 0, 'the generator never produced a flagged send by click, so the rule was not exercised');
});

test('PR02 a flagged text waits in needs_click and nothing is sent until approve()', () => {
  fc.assert(fc.property(fc.constantFrom(...RISKY), fc.boolean(), fc.boolean(), fc.integer({ min: 0, max: 100_000 }), (t, immediate, viaVoice, wait) => {
    const clock = fakeClock(); const sent = [];
    const vr = createVoiceRules({ clock, immediate, onSend: c => { sent.push(c); } });
    if (viaVoice) { vr.listenStart(); vr.listenStop(); vr.final(t); } else vr.submitText(t, { sendNow: true });
    clock.advance(wait);
    if (checkSafety(t).safe) return;
    assert.equal(vr.snapshot().state, 'needs_click');
    assert.equal(sent.length, 0);
    vr.approve();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].via, 'click');
    vr.dispose();
  }), RUNS);
});

const pane = (id, agent, status) => ({ id, agent, name: agent, status, title: null, cwd: null, focused: false });
const STATUSES = ['idle', 'working', 'blocked', 'done', 'unknown'];

function actionsModel(statuses) {
  return {
    workspaces: [
      { id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', statuses[0]), pane('w1:p2', 'codex', statuses[1])] }] },
      { id: 'w2', label: 'Beta', tabs: [{ id: 'w2:t1', label: 'two', panes: [pane('w2:p1', 'claude', statuses[2])] }] },
    ],
  };
}
const PANE_IDS = ['w1:p1', 'w1:p2', 'w2:p1'];

const junk = fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean(), fc.constant(null));
const IDS = ['w1', 'w2', 'w1:t1', 'w2:t1', ...PANE_IDS];
const valueFor = type => ({
  string: fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...IDS, 'yes', '1', 'y') }, { weight: 1, arbitrary: junk }),
  boolean: fc.boolean(),
  integer: fc.integer({ min: 0, max: 5 }),
  number: fc.integer({ min: 0, max: 5 }),
  'string[]': fc.array(fc.constantFrom('y', '1', 'Enter', 'Down', 'ctrl+c'), { minLength: 1, maxLength: 3 }),
  object: fc.constant({}),
})[type] ?? junk;
const paramsFor = spec => fc.record(Object.fromEntries(spec.params.map(p => [p.name, valueFor(p.type)])), { requiredKeys: spec.params.filter(p => p.required).map(p => p.name) });
const confirmKind = fc.constantFrom('same', 'same', 'other', 'junk', 'none');
const confirmFor = (kind, params) => kind === 'same' ? params.pane_id : kind === 'other' ? PANE_IDS.find(id => id !== params.pane_id) : kind === 'junk' ? 'yes' : undefined;
const blockedHeavy = fc.array(fc.constantFrom('blocked', 'blocked', 'idle', 'working'), { minLength: 3, maxLength: 3 });
const SEND_ACTIONS = ['pane.send_text', 'pane.send_keys', 'agent.prompt'];
const WRITE_METHODS = new Set(['pane.send_text', 'pane.send_keys', 'agent.prompt', 'agent.send_text', 'agent.send_keys']);

const CATALOG = createActions({ client: { async request() { return { type: 'ok' }; } }, getModel: () => actionsModel(['idle', 'idle', 'idle']), isArmed: () => true, paneActions: true, systemActions: true }).list();
const callOf = names => fc.constantFrom(...CATALOG.filter(a => names.includes(a.name))).chain(spec => paramsFor(spec).map(params => ({ spec, params })));

test('PR03a an armed send action never reaches a blocked pane unless its id was typed as the confirm', async () => {
  let reached = 0, refused = 0;
  await fc.assert(fc.asyncProperty(blockedHeavy, callOf(SEND_ACTIONS), confirmKind, async (statuses, { spec, params }, kind) => {
    const confirm = confirmFor(kind, params);
    const model = actionsModel(statuses); const calls = [];
    const client = { async request(method, p) { calls.push({ method, params: p }); return { type: 'ok' }; } };
    const actions = createActions({ client, getModel: () => model, isArmed: () => true, paneActions: true });
    let failure = null;
    try { await actions.run(spec.name, params, { confirm }); } catch (e) { failure = e; }
    if (failure && !(failure instanceof ActionError)) throw failure;
    const blockedIds = new Set(PANE_IDS.filter((id, i) => statuses[i] === 'blocked'));
    for (const c of calls.filter(c => WRITE_METHODS.has(c.method))) {
      const target = c.params?.pane_id ?? c.params?.target;
      if (blockedIds.has(target)) {
        reached++;
        assert.equal(confirm, target, `${c.method} reached blocked ${target} without the typed confirm`);
      }
    }
    if (failure?.code === 'blocked_confirm_required') refused++;
  }), RUNS);
  assert.ok(refused > 0, 'the generator never hit the blocked-confirm refusal');
  assert.ok(reached > 0, 'the generator never reached a blocked pane with a typed confirm');
});

class HerdrError extends Error { constructor(code, message) { super(message); this.code = code; } }

test('PR03b the dispatcher never prompts an agent whose status it read as blocked', async () => {
  let blockedSkips = 0, prompts = 0;
  await fc.assert(fc.asyncProperty(
    fc.record({ 'w1:p1': fc.constantFrom(...STATUSES), 'w1:p2': fc.constantFrom(...STATUSES), 'w1:p3': fc.constantFrom(...STATUSES), 'w2:p1': fc.constantFrom(...STATUSES), 'w3:p1': fc.constantFrom(...STATUSES) }),
    fc.constantFrom(...['w1:p1', 'w1:p2', 'w1:p3', 'w2:p1', 'w3:p1', 'nope']),
    fc.constantFrom('pane', 'none'),
    fc.constantFrom('do', 'ask', 'remember'),
    text,
    fc.boolean(),
    async (statuses, targetPane, scope, kind, said, understanding) => {
      const model = fixtureModel(); const attempts = [];
      const client = {
        async request(method, params) {
          const id = params?.target;
          if (method === 'agent.get') {
            if (!(id in statuses)) throw new HerdrError('agent_not_found', id);
            return { type: 'agent_info', agent: { name: id, pane_id: id, agent_status: statuses[id] } };
          }
          if (method === 'agent.read') return { type: 'pane_read', read: { pane_id: id, text: '' } };
          if (method === 'agent.prompt') { attempts.push({ id, status: statuses[id] }); throw new HerdrError('agent_not_found', 'stop here'); }
          throw new HerdrError('unknown_method', method);
        },
      };
      const commands = createCommandStore();
      let now = 1_700_000_000_000;
      const d = createDispatcher({ client, getModel: () => model, commands, clock: { now: () => now }, sleep: async ms => { now += ms; }, pollMs: 100, seenGraceMs: 1000, askWaitMs: 1000, doFollowMs: 1000, secretary: { target: 'w3:p1' }, understanding });
      commands.upsert({ id: 1, text: 'x', target: scope === 'pane' ? { scope: 'pane', pane_id: targetPane } : null });
      await d.send({ id: 1, text: said, kind, via: 'voice', safety: { categories: [], explain: '' }, edited: false });
      await d.idle();
      d.dispose?.();
      for (const a of attempts) { prompts++; assert.notEqual(a.status, 'blocked', `prompted blocked pane ${a.id}`); }
      if (Object.values(statuses).includes('blocked') && attempts.length === 0) blockedSkips++;
    },
  ), RUNS);
  assert.ok(prompts > 0, 'the generator never produced a prompt');
  assert.ok(blockedSkips > 0, 'the generator never met a blocked agent');
});

test('PR05 two commands in flight at once: neither is ever typed into an agent read as blocked, and each row ends in a state of its own', async () => {
  let both = 0;
  const paneArb = fc.constantFrom('w1:p1', 'w1:p2', 'w2:p1', 'w3:p1');
  await fc.assert(fc.asyncProperty(
    fc.record({ 'w1:p1': fc.constantFrom(...STATUSES), 'w1:p2': fc.constantFrom(...STATUSES), 'w2:p1': fc.constantFrom(...STATUSES), 'w3:p1': fc.constantFrom(...STATUSES) }),
    paneArb, paneArb, text, text,
    async (statuses, paneA, paneB, saidA, saidB) => {
      const model = fixtureModel(); const attempts = [];
      const client = {
        async request(method, params) {
          const id = params?.target;
          if (method === 'agent.get') return { type: 'agent_info', agent: { name: id, pane_id: id, agent_status: statuses[id] } };
          if (method === 'agent.read') return { type: 'pane_read', read: { pane_id: id, text: '' } };
          if (method === 'agent.prompt') { attempts.push({ id, status: statuses[id], text: params.text }); throw new HerdrError('agent_not_found', 'stop here'); }
          throw new HerdrError('unknown_method', method);
        },
      };
      const commands = createCommandStore();
      let now = 1_700_000_000_000;
      const d = createDispatcher({ client, getModel: () => model, commands, clock: { now: () => now }, sleep: async ms => { now += ms; }, pollMs: 100, seenGraceMs: 1000, askWaitMs: 1000, doFollowMs: 1000 });
      commands.upsert({ id: 1, text: 'a', target: { scope: 'pane', pane_id: paneA } });
      commands.upsert({ id: 2, text: 'b', target: { scope: 'pane', pane_id: paneB } });
      const cmd = (id, said) => ({ id, text: said, kind: 'do', via: 'voice', safety: { categories: [], explain: '' }, edited: false });
      await Promise.all([d.send(cmd(1, saidA)), d.send(cmd(2, saidB))]);
      await d.idle();
      for (const a of attempts) assert.notEqual(a.status, 'blocked', `prompted blocked pane ${a.id}`);
      assert.ok(attempts.length <= 2);
      for (const [id, pane] of [[1, paneA], [2, paneB]]) {
        const row = commands.get(id);
        assert.ok(['not_done', 'sent', 'done'].includes(row.status), `row ${id} is ${row.status}`);
        assert.equal(attempts.filter(a => a.id === pane).length <= 2, true);
        if (statuses[pane] === 'blocked') assert.equal(row.status, 'not_done');
      }
      if (attempts.length === 2) both++;
    },
  ), RUNS);
  assert.ok(both > 0, 'the generator never sent both commands');
});

test('PR04 while unarmed, no action sends a write to herdr, whatever the parameters', async () => {
  assert.ok(CATALOG.length > 10);
  const WRITE = /create|close|rename|move|send|prompt|focus|reorder|apply|split|set|delete|remove|install|stop|restart|reload|write|toast|notify|swap|layout\.import/;
  let refused = 0, readOnlyCalls = 0;
  await fc.assert(fc.asyncProperty(callOf(CATALOG.map(a => a.name)), fc.array(fc.constantFrom(...STATUSES), { minLength: 3, maxLength: 3 }), async ({ spec, params }, statuses) => {
    const calls = [];
    const client = { async request(method, p) { calls.push({ method, params: p }); return { type: 'ok' }; } };
    const actions = createActions({ client, getModel: () => actionsModel(statuses), isArmed: () => false, paneActions: true, systemActions: true });
    let failure = null;
    try { await actions.run(spec.name, params); } catch (e) { failure = e; }
    if (failure && !(failure instanceof ActionError)) throw failure;
    for (const c of calls) { readOnlyCalls++; assert.ok(spec.readOnly === true && !WRITE.test(c.method), `${spec.name} sent ${c.method} while unarmed`); }
    if (spec.readOnly !== true) {
      assert.equal(calls.length, 0);
      assert.equal(failure?.code, 'not_armed');
      refused++;
    }
  }), RUNS);
  assert.ok(refused > 0, 'the generator never hit a not_armed refusal');
  assert.ok(readOnlyCalls > 0, 'the generator never made a read-only call');
});
