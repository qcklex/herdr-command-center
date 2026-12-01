import test from 'node:test';
import assert from 'node:assert/strict';
import { StateCache } from '../../core/state.mjs';
import { HerdrError } from '../../core/herdr_client.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const snapOf = (panes) => ({
  version: 'x', protocol: 22, workspaces: [{ workspace_id: 'w1', number: 1, label: 'A', pane_count: panes.length, tab_count: 1, agent_status: 'unknown' }],
  tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', number: 1, label: '1', agent_status: 'unknown', pane_count: panes.length }],
  panes: panes.map(id => ({ pane_id: id, workspace_id: 'w1', tab_id: 'w1:t1', agent_status: 'unknown' })), agents: [], layouts: [],
});

// A client whose snapshot and subscription we control.
function fake(panes = ['w1:p1']) {
  const f = { panes, fail: false, snapshots: 0, subs: [], delay: 0 };
  f.snapshot = async () => { f.snapshots++; if (f.delay) await sleep(f.delay); if (f.fail) throw new HerdrError('session.snapshot', 'connect_failed', 'down'); return snapOf(f.panes); };
  f.subscribe = async (subs, h) => {
    if (f.fail) throw new HerdrError('events.subscribe', 'connect_failed', 'down');
    const sub = { subs, h, closed: false, close() { this.closed = true; } };
    f.subs.push(sub); return sub;
  };
  f.emit = () => f.subs.filter(s => !s.closed).forEach(s => s.h.onEvent({ event: 'x', data: {} }));
  return f;
}
const mk = (f, o = {}) => new StateCache(f, { pollMs: 0, settleMs: 5, ...o });

test('start loads the first snapshot and reports connected', async () => {
  const f = fake(); const s = mk(f); await s.start();
  assert.equal(s.connected, true); assert.equal(s.model.counts.panes, 1); s.stop();
});

test('subscription carries lifecycle events plus one pane.agent_status_changed per pane', async () => {
  const f = fake(['w1:p1', 'w1:p2']); const s = mk(f); await s.start(); await sleep(30);
  const types = f.subs[0].subs;
  assert.ok(types.some(x => x.type === 'tab.created') && types.some(x => x.type === 'layout.updated'));
  assert.deepEqual(types.filter(x => x.type === 'pane.agent_status_changed').map(x => x.pane_id).sort(), ['w1:p1', 'w1:p2']);
  s.stop();
});

test('an event triggers a re-read and a change event; an unchanged snapshot emits nothing', async () => {
  const f = fake(); const s = mk(f); await s.start(); await sleep(30);
  let changes = 0; s.on('change', () => changes++);
  f.emit(); await sleep(40); assert.equal(changes, 0, 'nothing changed');
  f.panes = ['w1:p1', 'w1:p2']; f.emit(); await sleep(40); assert.equal(changes, 1); assert.equal(s.model.counts.panes, 2);
  s.stop();
});

test('a burst of 50 events is coalesced into a handful of snapshots', async () => {
  const f = fake(); f.delay = 10; const s = mk(f); await s.start(); await sleep(40);
  const before = f.snapshots;
  for (let i = 0; i < 50; i++) f.emit();
  await sleep(150);
  assert.ok(f.snapshots - before <= 3, `used ${f.snapshots - before} snapshots`);
  s.stop();
});

test('a new pane re-opens the subscription with that pane included; the old one is closed', async () => {
  const f = fake(); const s = mk(f); await s.start(); await sleep(30);
  f.panes = ['w1:p1', 'w1:p2']; f.emit(); await sleep(80);
  const live = f.subs.filter(x => !x.closed);
  assert.equal(live.length, 1);
  assert.ok(live[0].subs.some(x => x.pane_id === 'w1:p2'));
  assert.equal(f.subs[0].closed, true);
  s.stop();
});

test('events_lost closes the subscription: the cache re-reads and subscribes again', async () => {
  const f = fake(); const s = mk(f); await s.start(); await sleep(30);
  let lost = 0; s.on('subscription-lost', () => lost++);
  f.panes = ['w1:p1', 'w1:p2'];
  f.subs[0].closed = true;                    // the real client closes its socket before calling onClose
  f.subs[0].h.onClose(new HerdrError('events.subscribe', 'events_lost', 'behind'));
  await sleep(100);
  assert.equal(lost, 1); assert.equal(s.model.counts.panes, 2);
  assert.equal(f.subs.filter(x => !x.closed).length, 1);
  s.stop();
});

test('herdr going away flips connected false and keeps the last model; recovery flips it back', async () => {
  const f = fake(); const s = mk(f, { pollMs: 20 }); await s.start(); await sleep(30);
  const seen = []; s.on('status', x => seen.push(x.connected));
  f.fail = true; await sleep(80);
  assert.equal(s.connected, false); assert.equal(s.model.counts.panes, 1); assert.match(s.error, /down/);
  f.fail = false; await sleep(400);
  assert.equal(s.connected, true); assert.deepEqual(seen.slice(0, 2), [false, true]);
  assert.equal(f.subs.filter(x => !x.closed).length, 1, 'resubscribed after recovery');
  s.stop();
});

test('a pane that vanishes before subscribing does not wedge the cache', async () => {
  const f = fake(['w1:p1', 'w1:p2']); let first = true; const orig = f.subscribe;
  f.subscribe = async (subs, h) => { if (first) { first = false; throw new HerdrError('events.subscribe', 'pane_not_found', 'gone'); } return orig(subs, h); };
  const s = mk(f); await s.start(); f.panes = ['w1:p1']; await sleep(500);
  assert.equal(f.subs.filter(x => !x.closed).length, 1);
  assert.deepEqual(f.subs.at(-1).subs.filter(x => x.pane_id).map(x => x.pane_id), ['w1:p1']);
  s.stop();
});

test('stop closes the subscription and stops reading', async () => {
  const f = fake(); const s = mk(f, { pollMs: 10 }); await s.start(); await sleep(30); s.stop();
  const n = f.snapshots; await sleep(60);
  assert.equal(f.snapshots, n); assert.equal(f.subs.every(x => x.closed), true);
});
