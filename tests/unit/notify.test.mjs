// When macOS notifications are shown. A fake send and a fake clock: nothing real is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier, cleanSettings, DEFAULTS } from '../../core/notify.mjs';

function mk(settings = DEFAULTS, o = {}) {
  const out = []; let t = 1000;
  const n = createNotifier({ send: x => out.push(x), settings: () => settings, now: () => t, ...o });
  return { n, out, tick: ms => { t += ms; } };
}
const model = (...panes) => ({ workspaces: [{ id: 'w1', label: 'Growth', tabs: [{ id: 't1', label: 'Captions', panes: panes.map(([id, status, name]) => ({ id, status, name, agent: 'claude' })) }] }] });
const cmd = (id, status, extra = {}) => ({ type: 'upsert', command: { id, text: 'tell growth to draft captions', status, ...extra } });

test('N01 commands: needs_ok, done and not_done are announced once each; queued, seen and sent are not', () => {
  const { n, out } = mk();
  for (const s of ['queued', 'seen', 'sent']) n.command(cmd(1, s));
  assert.equal(out.length, 0);
  n.command(cmd(1, 'needs_ok', { reason: 'It is on the safety list.' })); n.command(cmd(1, 'needs_ok'));
  n.command(cmd(1, 'done', { reply: 'Drafted six captions.' }));
  n.command(cmd(2, 'not_done', { reason: 'No agent answered.' }));
  assert.deepEqual(out.map(x => x.title), ['Needs your OK', 'Done', 'Not done']);
  assert.match(out[1].body, /Drafted six captions/);
  n.command({ type: 'remove', id: 1 }); n.command(null); n.command({ type: 'upsert' });   // odd input is ignored
  assert.equal(out.length, 3);
});

test('N02 agents: the first snapshot is only a baseline; later blocked is announced, finished only when switched on', () => {
  const { n, out, tick } = mk();
  n.model(model(['p1', 'working', 'builder'], ['p2', 'working', 'tester']));
  assert.equal(out.length, 0, 'starting the app never floods you');
  tick(5000);
  n.model(model(['p1', 'blocked', 'builder'], ['p2', 'done', 'tester']));
  assert.deepEqual(out.map(x => x.title), ['builder is waiting for you']);
  assert.equal(out[0].body, 'Growth › Captions');
  const on = mk({ ...DEFAULTS, finished: true });
  on.n.model(model(['p2', 'working', 'tester'])); on.tick(5000); on.n.model(model(['p2', 'done', 'tester']));
  assert.deepEqual(on.out.map(x => x.title), ['tester finished']);
});

test('N03 a burst becomes one notification, and the same thing twice inside the gap is dropped', () => {
  const { n, out, tick } = mk();
  const ids = ['a', 'b', 'c', 'd', 'e'];
  n.model(model(...ids.map(i => [i, 'working', 'agent-' + i])));
  tick(5000); n.model(model(...ids.map(i => [i, 'blocked', 'agent-' + i])));
  assert.equal(out.length, 1); assert.equal(out[0].title, '5 agents are waiting for you');
  const x = mk(); x.n.command(cmd(9, 'done')); x.n.command({ type: 'upsert', command: { id: 9, text: 't', status: 'queued' } }); x.n.command(cmd(9, 'done'));
  assert.equal(x.out.length, 1);
});

test('N04 each group can be switched off, and settings are cleaned', () => {
  const off = mk({ commands: false, blocked: false, finished: false, problems: false });
  off.n.command(cmd(1, 'done')); off.n.connection({ connected: true }); off.n.connection({ connected: false });
  assert.equal(off.out.length, 0);
  assert.deepEqual(cleanSettings({ commands: 'yes', blocked: false, x: 1 }), { ...DEFAULTS, blocked: false });
  assert.deepEqual(cleanSettings(null), DEFAULTS);
  assert.equal(off.n.test(), true); assert.equal(off.out[0].title, 'Command Center', 'the test notification ignores the switches');
});

test('N05 problems: the connection (change only), and the microphone', () => {
  const { n, out, tick } = mk();
  n.connection({ connected: false });           // first reading: silent
  tick(5000); n.connection({ connected: true });
  tick(5000); n.connection({ connected: false });
  assert.deepEqual(out.map(x => x.title), ['herdr is back', 'herdr is not answering']);
  n.voice({ type: 'state', state: { state: 'blocked' } }); n.voice({ type: 'state', state: { state: 'blocked' } });
  n.voice({ type: 'state', state: { state: 'idle' } });
  n.voice({ type: 'permission', auth: { speech: 'authorized', microphone: 'authorized' } });
  n.voice({ type: 'permission', auth: { speech: 'denied', microphone: 'authorized' } });
  assert.deepEqual(out.slice(2).map(x => x.title), ['Microphone is blocked', 'Microphone is ready']);
});

test('N06 a throwing sender never breaks the app, and long text is cut', () => {
  const n = createNotifier({ send: () => { throw new Error('no centre'); } });
  assert.doesNotThrow(() => n.command(cmd(1, 'done')));
  const { n: m, out } = mk(); m.command({ type: 'upsert', command: { id: 3, status: 'done', text: 'x'.repeat(500), reply: 'y'.repeat(500) } });
  assert.ok(out[0].body.length <= 180);
});
