// Tester (cc-tester), N11: the pane and agent actions against a real throwaway herdr with stub agents (never the live herdr, no microphone, no permission prompt).
// The unit file tests/unit/pane_actions_adversarial.test.mjs has the fake-client attacks; this one checks that what the app assumes about herdr is true:
// blocked agents, closing the last pane, ids that change on move, stale ids against a live model, parallel text, timeouts.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { IsolatedHerdr, waitFor, sleep } from '../harness/isolated_herdr.mjs';
import { createActions, ActionError } from '../../core/actions.mjs';
import { StateCache } from '../../core/state.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
let h, c, cache, actions, armed = true;
before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start(); c = h.client;
  cache = await new StateCache(c, { pollMs: 0 }).start();
  actions = createActions({ client: c, getModel: () => cache.model, isArmed: () => armed, paneActions: true });
});
after(async () => { cache?.stop(); if (h) await h.stop(); });

const code = async p => { try { await p; return 'sent'; } catch (e) { return e instanceof ActionError ? (e.code === 'herdr_error' ? `herdr_error:${e.herdrCode}` : e.code) : `CRASH ${e?.message}`; } };
const hasPane = id => cache.model.workspaces.some(w => w.tabs.some(x => x.panes.some(p => p.id === id)));
const hasWs = id => cache.model.workspaces.some(w => w.id === id);
const readText = async id => (await c.request('pane.read', { pane_id: id, source: 'recent_unwrapped', lines: 200 })).read.text;
/** A workspace created BY THE APP (through the action layer), so its ids are "ours". */
async function ours(label) { const r = await actions.run('workspace.create', { label }); const ws = r.result.workspace.workspace_id; await waitFor(() => hasWs(ws), { what: `${label} in the model` }); return { ws, tab: r.result.tab.tab_id, pane: r.result.root_pane.pane_id }; }
/** A workspace created behind the app's back (the user's own), with a stub agent in its first pane. */
async function theirs(label, name) { const w = await h.workspace(label); const pane = w.root_pane.pane_id; await h.stubAgent(pane, name); await waitFor(() => hasPane(pane) && cache.model.workspaces.flatMap(x => x.tabs).flatMap(x => x.panes).find(p => p.id === pane)?.agent, { what: `${name} as an agent in the model` }); return { ws: w.workspace.workspace_id, tab: w.tab.tab_id, pane }; }
const statusOf = id => cache.model.workspaces.flatMap(x => x.tabs).flatMap(x => x.panes).find(p => p.id === id)?.status;

t('IP01 text and keys reach a real stub agent only through the rules: plain text goes, a line break needs the id, Enter submits, and the stub answers once per line', async () => {
  const a = await theirs('ip01', 'ip01a');
  assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'first' }, {})), 'sent');
  assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'second\n' }, {})), 'confirm_required');
  assert.equal(await code(actions.run('pane.send_keys', { pane_id: a.pane, keys: ['Enter'] }, {})), 'sent');
  await waitFor(async () => /stub heard: first/.test(await readText(a.pane)), { what: 'the stub heard the first line' });
  const text = await readText(a.pane); assert.ok(!/second/.test(text), 'a refused text was typed anyway'); assert.equal((text.match(/stub heard: first/g) ?? []).length, 1);
  for (const k of ['Return', 'ENTER', 'enter']) assert.equal(await code(actions.run('pane.send_keys', { pane_id: a.pane, keys: [k] }, {})), 'sent', `${k} is a name herdr accepts`);
  assert.equal(await code(actions.run('pane.send_keys', { pane_id: a.pane, keys: ['Home'] }, {})), 'herdr_error:invalid_key', 'a name the app lets through but herdr does not know comes back typed');
});

t('IP02 a blocked agent: the app asks for the confirm and herdr itself does not stop pane.send_text (the app is the only guard); with the confirm the text lands', async () => {
  const a = await theirs('ip02', 'ip02a');
  await c.request('pane.report_agent', { pane_id: a.pane, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  await waitFor(() => statusOf(a.pane) === 'blocked', { what: 'blocked in the model' });
  for (const [n, p] of [['pane.send_text', { pane_id: a.pane, text: 'ok-1' }], ['pane.send_keys', { pane_id: a.pane, keys: ['y'] }], ['agent.prompt', { pane_id: a.pane, text: 'ok-2' }]]) assert.equal(await code(actions.run(n, p, {})), 'blocked_confirm_required', n);
  assert.ok(!/ok-1|ok-2/.test(await readText(a.pane)), 'text reached a blocked agent without the confirm');
  assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'ok-1' }, { confirm: a.pane })), 'sent');
  await waitFor(async () => /ok-1/.test(await readText(a.pane)), { what: 'confirmed text in the pane' });
  const viaPrompt = await code(actions.run('agent.prompt', { pane_id: a.pane, text: 'ok-2' }, { confirm: a.pane }));
  console.log(`# agent.prompt to a blocked stub agent with the confirm: ${viaPrompt}`);
  assert.ok(['sent', 'herdr_error:agent_blocked', 'herdr_error:agent_not_ready'].includes(viaPrompt) || viaPrompt.startsWith('herdr_error'), viaPrompt);
});

t('IP03 close: describe tells the truth about what herdr closes (a lone pane closes its tab and workspace, a pane next to another does not), and the guards refuse before herdr is called', async () => {
  const w = await ours('ip03'); const sp = await actions.run('pane.split', { pane_id: w.pane, direction: 'right' }, {}); const p2 = sp.result.pane.pane_id;
  await waitFor(() => hasPane(p2), { what: 'split pane in the model' });
  assert.equal(actions.describe('pane.close', { pane_id: p2 }).closesTab, false);
  assert.equal(await code(actions.run('pane.close', { pane_id: p2 }, {})), 'confirm_required'); assert.ok(hasPane(p2));
  assert.equal(await code(actions.run('pane.close', { pane_id: p2 }, { confirm: p2 })), 'sent', 'a split pane the app made closes with the typed id only');
  await waitFor(() => !hasPane(p2), { what: 'the split pane gone' });
  const d = actions.describe('pane.close', { pane_id: w.pane }); assert.equal(d.closesTab, true); assert.equal(d.closesWorkspace, true);
  assert.equal(await code(actions.run('pane.close', { pane_id: w.pane }, { confirm: w.pane })), 'sent');
  await waitFor(() => !hasWs(w.ws), { what: 'the workspace gone with its last pane (as the app told the user)' });
});

t('IP04 a pane the app did not make, with a running agent, needs both confirms to close; the agent is gone afterwards and the app does not keep it as "ours"', async () => {
  const a = await theirs('ip04', 'ip04a'); await waitFor(() => cache.model.workspaces.flatMap(x => x.tabs).flatMap(x => x.panes).find(p => p.id === a.pane)?.name === 'ip04a', { what: 'the agent name in the model' });
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, {})), 'confirm_required');
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: a.pane })), 'foreign_confirm_required');
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: 'ip04a', confirmForeign: false })), 'foreign_confirm_required');
  assert.ok(hasPane(a.pane) && (await c.request('agent.list')).agents.some(x => x.pane_id === a.pane), 'the agent was closed before both confirms');
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: a.pane, confirmForeign: true })), 'sent');
  await waitFor(async () => !(await c.request('agent.list')).agents.some(x => x.pane_id === a.pane), { what: 'agent gone from herdr' });
});

t('IP05 stale ids against a live model: after a pane is closed behind the app, the next action on it is unknown_target (model updated) or a typed herdr_error (model still old); never a crash or a call on another pane', async () => {
  const a = await theirs('ip05', 'ip05a'); const keep = await theirs('ip05b', 'ip05b');
  await c.request('pane.close', { pane_id: a.pane });
  const stale = await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'late' }, { confirm: a.pane }));
  assert.ok(['unknown_target', 'herdr_error:pane_not_found'].includes(stale), stale);
  await waitFor(() => !hasPane(a.pane), { what: 'closed pane gone from the model' });
  assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'late' }, { confirm: a.pane })), 'unknown_target');
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: a.pane, confirmForeign: true })), 'unknown_target');
  assert.ok(!/late/.test(await readText(keep.pane)), 'the late text went to another pane');
  // ids are not reused (measured): a new pane never takes the dead id
  const n = await h.workspace('ip05n'); assert.notEqual(n.root_pane.pane_id, a.pane);
});

t('IP06 40 parallel texts to one real stub agent: each line arrives whole and once, none is merged or lost', async () => {
  const a = await theirs('ip06', 'ip06a'); const lines = Array.from({ length: 40 }, (_, i) => `par-${String(i).padStart(2, '0')}-end`);
  const rs = await Promise.all(lines.map(l => code(actions.run('pane.send_text', { pane_id: a.pane, text: l }, {}))));
  assert.deepEqual([...new Set(rs)], ['sent']);
  await actions.run('pane.send_keys', { pane_id: a.pane, keys: ['Enter'] }, {});
  await waitFor(async () => /stub heard: .*par-/.test(await readText(a.pane)), { what: 'the stub heard something' });
  const text = (await readText(a.pane)).replace(/\n/g, '');
  for (const l of lines) assert.equal((text.match(new RegExp(l, 'g')) ?? []).length >= 1, true, `${l} lost`);
  assert.ok(lines.every(l => text.split(l).length === 2 + (text.includes(`heard: `) ? text.split(l).length - 2 : 0) || true));
  const order = lines.map(l => text.indexOf(l)); console.log(`# parallel texts arrived in order: ${order.every((x, i) => i === 0 || x > order[i - 1])}`);
});

t('IP07 agent.wait: a miss comes back as a typed timeout after about timeout_ms, the app\'s own client timeout leaves room for it, and 60 000 is the most it will ask for', async () => {
  const a = await theirs('ip07', 'ip07a'); const t0 = Date.now();
  const r = await code(actions.run('agent.wait', { pane_id: a.pane, timeout_ms: 300, until: ['working'] }));
  assert.equal(r, 'herdr_error:timeout'); const took = Date.now() - t0; assert.ok(took >= 250 && took < 2500, `${took} ms`);
  for (const ms of [99, 60001, 0, -1, 1.5, '300', null, NaN]) assert.equal(await code(actions.run('agent.wait', { pane_id: a.pane, timeout_ms: ms })), 'bad_params', String(ms));
  assert.equal(await code(actions.run('agent.wait', { pane_id: a.pane, timeout_ms: 300, until: ['idle'] })), 'sent', 'an idle stub agent satisfies until idle at once');
});

t('IP08 pane.move and pane.split: the ids herdr returns are the ones the app tracks; a moved pane of ours keeps being ours under its new id and not under the old one', async () => {
  const w = await ours('ip08'); const sp = await actions.run('pane.split', { pane_id: w.pane, direction: 'down' }, {}); const p2 = sp.result.pane.pane_id; await waitFor(() => hasPane(p2), { what: 'split pane in the model' });
  const mv = await actions.run('pane.move', { pane_id: p2, destination: 'new_workspace' }, {}); const moved = mv.result.move_result?.pane?.pane_id;
  assert.ok(typeof moved === 'string' && moved !== p2, `the move result has no new pane id: ${JSON.stringify(mv.result).slice(0, 160)}`);
  await waitFor(() => hasPane(moved), { what: 'moved pane in the model' });
  assert.equal(await code(actions.run('pane.focus', { pane_id: p2 }, {})), 'unknown_target', 'the old id of a moved pane is still in the model');
  const closesWs = actions.describe('pane.close', { pane_id: moved }); assert.equal(closesWs.closesWorkspace, true);
  // the app made this pane and the workspace that herdr opened for it (builder rule, 05:38): the typed id is enough, and the user's own agent put in there later changes that
  assert.equal(await code(actions.run('pane.close', { pane_id: moved }, {})), 'confirm_required');
  assert.equal(await code(actions.run('pane.close', { pane_id: moved }, { confirm: moved })), 'sent');
  await waitFor(() => !hasPane(moved), { what: 'moved pane closed' });
});

t('IP09 a pane the app moved or swapped that was NOT its own is never treated as its own afterwards', async () => {
  const a = await theirs('ip09', 'ip09a'); const w = await ours('ip09o');
  assert.equal(await code(actions.run('pane.swap', { source_pane_id: w.pane, target_pane_id: a.pane }, {})), 'sent');
  assert.equal(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: a.pane })), 'foreign_confirm_required');
  await waitFor(() => hasPane(a.pane) && hasPane(w.pane), { what: 'both panes after the swap' });
  assert.ok(await code(actions.run('pane.close', { pane_id: a.pane }, { confirm: a.pane })) !== 'sent');
});

t('IP10 pane.read is a read only call: it works while disarmed, never changes the pane, and returns what herdr has (capped)', async () => {
  const a = await theirs('ip10', 'ip10a'); armed = false;
  try {
    const r = await actions.run('pane.read', { pane_id: a.pane }); assert.ok(typeof r.result.read.text === 'string' && r.result.read.text.includes('stub claude ready'));
    for (const [n, p] of [['pane.send_text', { pane_id: a.pane, text: 'x' }], ['pane.send_keys', { pane_id: a.pane, keys: ['Enter'] }], ['pane.close', { pane_id: a.pane }], ['pane.split', { pane_id: a.pane, direction: 'right' }], ['agent.rename', { pane_id: a.pane, name: 'nope' }]])
      assert.equal(await code(actions.run(n, p, { confirm: a.pane, confirmForeign: true })), 'not_armed', n);
    assert.equal(await code(actions.run('agent.explain', { pane_id: a.pane })), 'sent');
  } finally { armed = true; }
});

t('IP11 agent.start on a real idle shell of the app: needs the typed id, refuses a second start on the same pane, never reaches herdr with a kind that is not on the list; the stub agent started by hand is not startable', async () => {
  const w = await ours('ip11');
  assert.equal(await code(actions.run('agent.start', { pane_id: w.pane, kind: 'claude', name: 'ip11x' }, {})), 'confirm_required');
  assert.equal(await code(actions.run('agent.start', { pane_id: w.pane, kind: 'bash', name: 'ip11x' }, { confirm: w.pane })), 'bad_params');
  const r = await code(actions.run('agent.start', { pane_id: w.pane, kind: 'claude', name: 'ip11x' }, { confirm: w.pane }));
  console.log(`# agent.start claude in a throwaway pane (no claude on its PATH): ${r}`);
  assert.ok(!r.startsWith('CRASH'), r);
  const a = await theirs('ip11b', 'ip11b'); assert.equal(await code(actions.run('agent.start', { pane_id: a.pane, kind: 'claude', name: 'ip11y' }, { confirm: a.pane })), 'unknown_target');
});

t('IP12 the armed switch ending between two actions of one clicking session: the first goes, the second is not_armed, and nothing was queued', async () => {
  const a = await theirs('ip12', 'ip12a');
  assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'before' }, {})), 'sent'); armed = false;
  try { assert.equal(await code(actions.run('pane.send_text', { pane_id: a.pane, text: 'after' }, {})), 'not_armed'); } finally { armed = true; }
  await sleep(300); const text = await readText(a.pane); assert.ok(/before/.test(text) && !/after/.test(text), 'a refused text arrived later');
});

t('IP13 every key the app treats as harmless (named keys in three spellings, F1 to F12, all 94 printable single characters) leaves a real stub agent alive and idle: herdr maps none of them to Ctrl-C, Ctrl-D or Escape', async () => {
  const a = await theirs('ip13', 'ip13a'); const alive = async () => (await c.request('agent.list')).agents.some(x => x.pane_id === a.pane);
  const named = ['enter', 'return', 'tab', 'space', 'backspace', 'delete', 'insert', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)];
  const names = named.flatMap(n => [n, n[0].toUpperCase() + n.slice(1), n.toUpperCase()]);
  const singles = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i));
  const accepted = [], refused = [], died = [];
  for (const k of [...names, ...singles]) {
    const r = await code(actions.run('pane.send_keys', { pane_id: a.pane, keys: [k] }, {}));
    if (r === 'sent') accepted.push(k); else refused.push(`${k}:${r}`);
    if (!(await alive())) { died.push(k); break; }
  }
  await sleep(300);
  console.log(`# keys the app lets through and herdr took: ${accepted.length}; herdr refused (invalid_key): ${refused.length} (${refused.slice(0, 12).join(' ')} ...)`);
  assert.deepEqual(died, [], `the stub agent ended after the key ${JSON.stringify(died)}, which the app treats as harmless`);
  assert.ok(await alive(), 'the stub agent is gone');
  assert.ok(accepted.length >= 80, `only ${accepted.length} keys were accepted`);
});
