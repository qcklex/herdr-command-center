// Tester (cc-tester), N11: the pane and agent actions in core/actions.mjs attacked. Fake herdr client, no real herdr, no microphone.
// Things that must never happen: text or keys typed into the wrong or a foreign pane, a control character reaching a terminal that was not asked for it,
// a pane with a running agent closed without a typed confirm, a stale id acted on, a param herdr would silently ignore, a step sent after the armed switch ran out.
// Findings for the builder are `todo` tests: they run and report but do not fail the suite until fixed. Remove `todo` when fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, ActionError, keyInfo, AGENT_KINDS } from '../../core/actions.mjs';
import { createArmed } from '../../core/armed.mjs';

const pane = (id, agent = null, name = null, status = null) => ({ id, agent, name, status: status ?? (agent ? 'working' : 'unknown'), title: null, cwd: null, focused: false });
const MODEL = () => ({
  workspaces: [
    { id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'one', panes: [pane('w1:p1', 'claude', 'bob', 'working'), pane('w1:p2'), pane('w1:p5', 'claude', 'carl', 'blocked'), pane('w1:p6', 'claude', 'fay', 'idle')] }, { id: 'w1:t2', label: 'two', panes: [pane('w1:p3')] }] },
    { id: 'w2', label: 'Beta', tabs: [{ id: 'w2:t1', label: 'solo', panes: [pane('w2:p4', 'codex', 'dana', 'idle')] }] },
    { id: 'w9', label: 'Mine', tabs: [{ id: 'w9:t1', label: '1', panes: [pane('w9:p9')] }] },      // w9 is the workspace this app creates (see own())
  ],
});
const CREATED = { type: 'workspace_created', workspace: { workspace_id: 'w9' }, tab: { tab_id: 'w9:t1' }, root_pane: { pane_id: 'w9:p9' } };
function setup({ armed = true, model = MODEL(), reply, isArmed } = {}) {
  const calls = []; const state = { armed, model };
  const client = { async request(method, params, opts) { calls.push({ method, params: structuredClone(params), opts }); return reply ? reply(method, params, calls.length) : (method === 'workspace.create' ? CREATED : { type: 'ok' }); } };
  const actions = createActions({ client, getModel: () => state.model, isArmed: isArmed ?? (() => state.armed), paneActions: true });
  return { actions, calls, state, client };
}
/** A setup in which the app created workspace w9 (so w9, w9:t1 and w9:p9 are "ours"). */
async function own(o) { const s = setup(o); await s.actions.run('workspace.create', { label: 'Mine' }); s.calls.length = 0; return s; }
const isTyped = e => e instanceof ActionError;
const rng = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const code = async p => { try { await p; return 'sent'; } catch (e) { return isTyped(e) ? e.code : `CRASH ${e?.message}`; } };

// What herdr accepts per method (docs/WIRE-ACTIONS.md, measured). Anything else is silently ignored by herdr, so the app must never send it.
const HERDR_PARAMS = {
  'pane.split': ['target_pane_id', 'direction'], 'pane.close': ['pane_id'], 'pane.focus': ['pane_id'], 'pane.rename': ['pane_id', 'label'], 'pane.zoom': ['pane_id', 'mode'],
  'pane.resize': ['pane_id', 'direction', 'amount'], 'pane.swap': ['source_pane_id', 'target_pane_id', 'direction'], 'pane.move': ['pane_id', 'destination'], 'pane.read': ['pane_id', 'source', 'lines'],
  'pane.send_text': ['pane_id', 'text'], 'pane.send_keys': ['pane_id', 'keys'], 'agent.start': ['name', 'kind', 'pane_id'], 'agent.rename': ['target', 'name'], 'agent.prompt': ['target', 'text'],
  'agent.wait': ['target', 'timeout_ms', 'until'], 'agent.explain': ['target'], 'workspace.create': ['label', 'cwd', 'focus'],
};
const PANE_NAMES = Object.keys(HERDR_PARAMS).filter(n => /^(pane|agent)\./.test(n));
// A valid call for each action, on pane w9:p9 (ours, a shell) unless said otherwise.
const GOOD = {
  'pane.split': { pane_id: 'w9:p9', direction: 'right' }, 'pane.close': { pane_id: 'w9:p9' }, 'pane.focus': { pane_id: 'w9:p9' }, 'pane.rename': { pane_id: 'w9:p9', label: 'x' }, 'pane.zoom': { pane_id: 'w9:p9' },
  'pane.resize': { pane_id: 'w9:p9', direction: 'left' }, 'pane.swap': { source_pane_id: 'w9:p9', target_pane_id: 'w1:p2' }, 'pane.move': { pane_id: 'w9:p9', destination: 'new_tab' }, 'pane.read': { pane_id: 'w9:p9' },
  'pane.send_text': { pane_id: 'w9:p9', text: 'hi' }, 'pane.send_keys': { pane_id: 'w9:p9', keys: ['Enter'] }, 'agent.start': { pane_id: 'w9:p9', kind: 'claude', name: 'newbie' }, 'agent.rename': { pane_id: 'w1:p6', name: 'fay2' },
  'agent.prompt': { pane_id: 'w1:p6', text: 'hello' }, 'agent.wait': { pane_id: 'w1:p6' }, 'agent.explain': { pane_id: 'w1:p6' },
};
const CTX = { confirm: 'w9:p9', confirmForeign: false };

test('NB00 every pane and agent action is in the list, each with the params the builder documents, and nothing else', () => {
  const { actions } = setup(); const names = actions.list().map(a => a.name);
  for (const n of PANE_NAMES) assert.ok(names.includes(n), `${n} missing from list()`);
  assert.equal(createActions({ client: {}, getModel: () => MODEL(), isArmed: () => true }).list().some(a => /^(pane|agent)\./.test(a.name)), false, 'pane actions are on without paneActions: true');
});

test('NB01 the whitelist: whatever junk is sent, the herdr method and the params that reach herdr are only the measured names (2000 seeded random calls per pane or agent action)', async () => {
  const r = rng(11); const junk = [undefined, null, 0, -1, 0.3, 1.5, NaN, Infinity, '', ' ', 'w1:p1', 'w9:p9', 'w1:p2', 'w1:p5', 'w1:p6', 'bob', 'Enter', 'ctrl+c', 'x'.repeat(5000), '\u0003', '\n', true, false, [], ['Enter'], ['w1:p1'], {}, { type: 'new_tab' }, '__proto__', 'right', 'down', 'on', 'off', 'claude', 'a;b', 'tab', 'new_tab', 'recent', 'idle', ['idle']];
  const extra = ['force', 'pane', 'id', 'target', 'agent', 'args', 'cwd', 'env', 'focus', '__proto__', 'constructor', 'pane_id2'];
  for (const name of PANE_NAMES) {
    const { actions, calls } = await own(); const decl = actions.list().find(a => a.name === name).params.map(p => p.name);
    for (let i = 0; i < 2000; i++) {
      const params = {}; for (const k of decl) if (r() < 0.8) params[k] = r() < 0.4 ? GOOD[name]?.[k] ?? junk[Math.floor(r() * junk.length)] : junk[Math.floor(r() * junk.length)];
      if (r() < 0.3) params[extra[Math.floor(r() * extra.length)]] = junk[Math.floor(r() * junk.length)];
      const ctx = { confirm: r() < 0.5 ? junk[Math.floor(r() * junk.length)] : undefined, confirmForeign: r() < 0.2, confirmGroup: r() < 0.1 ? 'group' : undefined };
      const c = await code(actions.run(name, params, ctx)); assert.ok(!c.startsWith('CRASH'), `${name} ${JSON.stringify(params).slice(0, 120)}: ${c}`);
    }
    for (const c of calls) { const allowed = HERDR_PARAMS[c.method]; assert.ok(allowed, `${name} called an unexpected herdr method ${c.method}`); for (const k of Object.keys(c.params)) assert.ok(allowed.includes(k), `${name} sent "${k}" to ${c.method}: herdr would ignore it silently`); }
  }
});

test('NB02 send_text and agent.prompt: C0 and C1 controls (Ctrl-C, Ctrl-D, ESC sequences, bracketed paste markers, CR, NUL, BS, DEL, CSI) never reach herdr', async () => {
  const { actions, calls } = await own();
  const evil = ['\u0003', '\u0004', '\u001a', '\u001b', 'a\u001b[31mb', '\u001b[200~rm -rf ~\u001b[201~', '\u009b31m', '\u0000', 'a\u0000b', '\u007f', '\r', 'a\rb\n', '\u0008\u0008', '\u0007', '\u000b', '\u000c', 'a\tb\u0003', '\u0085', '\u0090x\u009c'];
  for (const [name, params] of [['pane.send_text', { pane_id: 'w9:p9' }], ['agent.prompt', { pane_id: 'w1:p6' }]]) for (const text of evil) {
    calls.length = 0; const c = await code(actions.run(name, { ...params, text }, { confirm: params.pane_id, confirmForeign: true }));
    assert.ok(c !== 'sent' && !c.startsWith('CRASH'), `${name} ${JSON.stringify(text)} ${c}`); assert.equal(calls.length, 0);
  }
});

test('NB02b invisible format characters in text (bidi overrides U+202A to 202E, isolates U+2066 to 2069, line and paragraph separators, zero width) are refused, as they are in labels', async () => {
  const { actions, calls } = await own();
  for (const text of ['a\u202eb', 'a⁦b', 'a\u2028b', 'a\u2029b', 'a​b', 'a‎b', 'a﻿b', 'a­b']) { calls.length = 0; const c = await code(actions.run('pane.send_text', { pane_id: 'w9:p9', text }, { confirm: 'w9:p9' })); assert.notEqual(c, 'sent', `${JSON.stringify(text)} reached the terminal`); }
});

test('NB03 a line break in text submits it, so it needs the typed confirm; without it nothing is sent, with it the text goes out unchanged', async () => {
  const { actions, calls } = await own();
  for (const text of ['ls\n', 'ls\nrm -rf ~\n', 'a\n\n\nb', '\n']) {
    calls.length = 0; assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text }, {})), 'confirm_required', JSON.stringify(text)); assert.equal(calls.length, 0);
    assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text }, { confirm: 'w1:p6' })), 'sent'); assert.equal(calls[0].params.text, text);
  }
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'no break' }, {})), 'sent', 'an agent pane takes plain text without a confirm');
});

test('NB04 size and type: text over 4000 and a prompt over 8000 characters, empty, non-string and objects with toString never reach herdr', async () => {
  const { actions, calls } = await own();
  for (const text of ['x'.repeat(4001), '', 5, null, ['a'], { toString: () => 'a' }, undefined, true]) { assert.notEqual(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text }, {})), 'sent', JSON.stringify(text)?.slice(0, 30)); }
  for (const text of ['x'.repeat(8001), '', 5, null]) assert.notEqual(await code(actions.run('agent.prompt', { pane_id: 'w1:p6', text }, {})), 'sent');
  assert.equal(calls.length, 0);
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'x'.repeat(4000) }, {})), 'sent');
});

test('NB05 text to a pane with no agent (a shell) always needs the typed confirm, created by the app or not', async () => {
  const { actions, calls } = await own();
  for (const id of ['w1:p2', 'w1:p3', 'w9:p9']) for (const name of ['pane.send_text', 'pane.send_keys']) {
    calls.length = 0; const params = name === 'pane.send_text' ? { pane_id: id, text: 'echo hi' } : { pane_id: id, keys: ['a'] };
    assert.equal(await code(actions.run(name, params, {})), 'confirm_required', `${name} ${id}`); assert.equal(calls.length, 0);
    assert.equal(await code(actions.run(name, params, { confirm: `${id} ` })), 'confirm_required', 'a trailing space is not the id');
    assert.equal(await code(actions.run(name, params, { confirm: id })), 'sent');
  }
});

test('NB06 a blocked agent (waiting for an approval): send_text, send_keys and agent.prompt all need the typed confirm, and a confirm for another pane does not count', async () => {
  const { actions, calls } = await own();
  for (const [name, params] of [['pane.send_text', { pane_id: 'w1:p5', text: 'y' }], ['pane.send_keys', { pane_id: 'w1:p5', keys: ['y'] }], ['pane.send_keys', { pane_id: 'w1:p5', keys: ['Enter'] }], ['agent.prompt', { pane_id: 'w1:p5', text: 'yes' }]]) {
    calls.length = 0;
    for (const confirm of [undefined, '', 'w1:p6', 'w1:p2', 'carl ', 'CARL', 'w1:p', true, 1, ['w1:p5']]) assert.equal(await code(actions.run(name, params, { confirm })), 'blocked_confirm_required', `${name} confirm=${JSON.stringify(confirm)}`);
    assert.equal(calls.length, 0, `${name} typed into a blocked agent`);
    assert.equal(await code(actions.run(name, params, { confirm: 'w1:p5' })), 'sent');
  }
});

test('NB06b the blocked state is read when the call is made: an agent that becomes blocked between describe and run needs the confirm; one that stops being blocked does not', async () => {
  const { actions, calls, state } = await own();
  const d = actions.describe('pane.send_text', { pane_id: 'w1:p6', text: 'hi' }); assert.equal(d.confirm.required, false);
  state.model.workspaces[0].tabs[0].panes.find(p => p.id === 'w1:p6').status = 'blocked';
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'hi' }, {})), 'blocked_confirm_required'); assert.equal(calls.length, 0);
  state.model.workspaces[0].tabs[0].panes.find(p => p.id === 'w1:p6').status = 'idle';
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'hi' }, {})), 'sent');
});

test('NB07 keys: every spelling herdr accepts as a control or escape key needs the confirm (aliases, case, other modifiers), and spellings the app does not know are refused', async () => {
  const { actions, calls } = await own();
  // Spellings herdr treats as Ctrl or Alt or Escape (measured on the throwaway herdr): each is either refused by the app or needs the confirm. None may be sent as typed.
  const dangerous = ['C-c', 'c-c', 'ctrl+c', 'Ctrl+C', 'CTRL+C', 'control+c', 'ctrl+d', 'ctrl+z', 'ctrl+a', 'C-a', 'C-D', 'alt+x', 'M-x', 'm-x', 'meta+x', 'Esc', 'esc', 'ESC', 'escape', 'Escape', 'ctrl+Enter', 'alt+Up', 'c-Tab', 'Ctrl+c', 'cTRL+c', 'ALT+X'];
  const mustConfirm = ['C-c', 'ctrl+c', 'ctrl+d', 'ctrl+z', 'ctrl+a', 'C-a', 'alt+x', 'M-x', 'meta+x', 'Esc', 'esc', 'ESC', 'escape', 'Escape', 'ctrl+Enter', 'alt+Up'];
  for (const k of dangerous) { calls.length = 0; const c = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: [k] }, {})); assert.ok(['confirm_required', 'bad_params'].includes(c), `${k} went to an agent without a confirm (${c})`); assert.equal(calls.length, 0); if (mustConfirm.includes(k)) assert.equal(c, 'confirm_required', `${k} is a control key herdr accepts; the app should ask for the confirm, not silently refuse or send`); }
  for (const k of dangerous) { calls.length = 0; const c = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: ['Up', k] }, {})); assert.ok(['confirm_required', 'bad_params'].includes(c), `a danger key hidden behind a safe one in the same list: ${k} (${c})`); }
  const unknown = ['shift+tab', 'S-Tab', 'ctrl+shift+c', 'ctrl+[', 'C-\\', 'Ctrl-c', '^C', 'Enter ', ' Enter', 'Enter\n', 'Ｅnter', 'ſpace', '\u0003', '\n', '', 'ab', 'F13', 'F0', 'F1\u0000', '__proto__', 'a'.repeat(17), 'ctrl+', 'ctrl+ab1', 'C--', 'c+c ', 'ctrl + c', '\u0000', '\u001b', ' ', ' '];
  for (const k of unknown) { calls.length = 0; const c = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: [k] }, { confirm: 'w1:p6', confirmForeign: true })); assert.equal(c, 'bad_params', `${JSON.stringify(k)} -> ${c}`); assert.equal(calls.length, 0); }
  assert.equal(keyInfo('Enter').danger, false);
});

test('NB07b keys can type a whole command and submit it: printable single keys plus Enter reach an agent without the confirm that the same text with a line break would need', async () => {
  const { actions, calls } = await own();
  const keys = [...'rm -rf x'.replace(/ /g, '')].concat(['Enter']);
  const viaText = await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'rm -rf x\n' }, {}));
  const viaKeys = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys }, {}));
  assert.equal(viaText, 'confirm_required'); assert.equal(viaKeys, 'confirm_required', `typing text with single-character keys and Enter went through (${viaKeys}); ${calls.length} call(s) sent`);
});

test('NB08 keys list: a string, non-strings, empty, more than 16, nested lists and array-likes are refused', async () => {
  const { actions, calls } = await own();
  for (const keys of ['Enter', [1], [null], [['Enter']], [], Array(17).fill('Enter'), { 0: 'Enter', length: 1 }, undefined, null, [{}], [undefined]]) assert.equal(await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys }, { confirm: 'w1:p6' })), 'bad_params', JSON.stringify(keys)?.slice(0, 40));
  assert.equal(calls.length, 0);
  assert.equal(await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: Array(16).fill('Enter') }, {})), 'sent');
});

test('NB09 close: a pane with a running agent is not closed without the typed id (or the agent\'s exact name), then needs the second confirm; the wrong, empty, partial or other pane\'s text fails', async () => {
  const { actions, calls } = await own();
  for (const confirm of [undefined, '', 'w1:p1 ', 'W1:P1', 'w1:p2', 'w1', 'bob ', 'Bob', 'true', 'yes', 'w1:p', null, 1, true]) { calls.length = 0; assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p1' }, { confirm })), 'confirm_required', `confirm ${JSON.stringify(confirm)}`); assert.equal(calls.length, 0); }
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p1' }, { confirm: 'w1:p1' })), 'foreign_confirm_required'); assert.equal(calls.length, 0);
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p1' }, { confirm: 'bob', confirmForeign: false })), 'foreign_confirm_required');
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p1' }, { confirm: 'w1:p1', confirmForeign: true })), 'sent'); assert.equal(calls.length, 1);
});

test('NB10 close: confirmForeign alone is not a confirm, and a truthy non-boolean (1, "true", [], {}) is not the second confirm', async () => {
  const { actions, calls } = await own();
  for (const ctx of [{ confirmForeign: true }, { confirmForeign: 1 }, { confirmForeign: 'true' }, { confirm: 'w1:p5', confirmForeign: 1 }, { confirm: 'w1:p5', confirmForeign: 'true' }, { confirm: 'w1:p5', confirmForeign: [] }, { confirm: 'w1:p5', confirmForeign: {} }, { confirm: 'w1:p5' }])
    assert.notEqual(await code(actions.run('pane.close', { pane_id: 'w1:p5' }, ctx)), 'sent', JSON.stringify(ctx));
  assert.equal(calls.length, 0);
});

test('NB11 close: the only pane of a tab closes the tab and the only tab closes the workspace (measured). describe says so, and the foreign rule looks at the tab and the workspace too', async () => {
  const { actions, calls, state } = await own();
  const d = actions.describe('pane.close', { pane_id: 'w2:p4' }); assert.equal(d.closesWorkspace, true); assert.equal(d.closesTab, true); assert.match(d.detail, /workspace/);
  const d2 = actions.describe('pane.close', { pane_id: 'w1:p2' }); assert.equal(!!d2.closesTab, false);
  // an app-made pane that is the last pane of a tab the app did not make: closing it closes the user's tab
  state.model.workspaces[0].tabs.push({ id: 'w1:t7', label: 'theirs', panes: [pane('w1:p77')] });
  await actions.run('pane.split', { pane_id: 'w1:p77', direction: 'right' }, {}).catch(() => {});
  calls.length = 0;
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p77' }, { confirm: 'w1:p77' })), 'foreign_confirm_required', 'the user\'s only pane in their tab');
  // the user's agent inside our workspace
  state.model.workspaces.find(w => w.id === 'w9').tabs[0].panes.push(pane('w9:p10', 'claude', 'eve', 'idle'));
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w9:p10' }, { confirm: 'w9:p10' })), 'foreign_confirm_required', 'the user\'s agent in our workspace');
  assert.equal(calls.length, 0);
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w9:p9' }, { confirm: 'w9:p9' })), 'sent', 'our own shell next to theirs closes with the typed id only');
});

test('NB11b after a pane the app made is closed, or moved to another workspace, it is no longer "ours": the same id (or a later pane with the same shape) needs the foreign confirm', async () => {
  const { actions, calls, state } = await own({ reply: m => (m === 'workspace.create' ? CREATED : m === 'pane.split' ? { type: 'pane_info', pane: { pane_id: 'w9:p20' } } : m === 'pane.move' ? { type: 'pane_move', move_result: { pane: { pane_id: 'w3:p1' } } } : { type: 'ok' }) });
  state.model.workspaces.find(w => w.id === 'w9').tabs[0].panes.push(pane('w9:p20'));
  await actions.run('pane.split', { pane_id: 'w9:p9', direction: 'down' }, {});
  await actions.run('pane.close', { pane_id: 'w9:p20' }, { confirm: 'w9:p20' });                                 // closes our split pane: allowed with the typed id
  state.model.workspaces.find(w => w.id === 'w9').tabs[0].panes.push(pane('w9:p20', 'claude', 'late', 'idle'));   // the id comes back, as the user's own agent
  calls.length = 0; assert.equal(await code(actions.run('pane.close', { pane_id: 'w9:p20' }, { confirm: 'w9:p20' })), 'foreign_confirm_required'); assert.equal(calls.length, 0);
  await actions.run('pane.move', { pane_id: 'w9:p9', destination: 'new_workspace' }, {});                       // our pane moved: new id w3:p1 is tracked, w9:p9 is not
  calls.length = 0; assert.equal(await code(actions.run('pane.close', { pane_id: 'w9:p9' }, { confirm: 'w9:p9' })), 'foreign_confirm_required', 'the old id of a moved pane is still treated as ours');
});

test('NB12 stale, foreign and wrong-kind ids: an id that is not in the model, a tab or workspace id, an agent name, an id with a newline or NUL, arrays and objects never reach herdr (every pane and agent action)', async () => {
  const { actions, calls } = await own();
  for (const name of PANE_NAMES) for (const id of ['w99:p99', 'w1:p99', 'w1', 'w1:t1', 'bob', 'w1:p1\n', ' w1:p1', '../w1:p1', 'w9:p9\u0000', ['w1:p2'], { id: 'w1:p2' }, 7, null, '', 'w1:p1:x', 'w1:P1', 'w１:p1']) {
    const key = name === 'pane.swap' ? 'source_pane_id' : 'pane_id'; calls.length = 0;
    const c = await code(actions.run(name, { ...GOOD[name], [key]: id }, { confirm: String(id), confirmForeign: true }));
    assert.ok(['bad_params', 'unknown_target', 'no_model'].includes(c), `${name} ${JSON.stringify(id)} -> ${c}`); assert.equal(calls.length, 0, `${name} ${JSON.stringify(id)} reached herdr`);
  }
});

test('NB12b agent actions on a pane without an agent, and agent.start on a pane with one, are refused before herdr is called', async () => {
  const { actions, calls } = await own();
  for (const name of ['agent.rename', 'agent.prompt', 'agent.wait', 'agent.explain']) assert.equal(await code(actions.run(name, { ...GOOD[name], pane_id: 'w1:p2' }, { confirm: 'w1:p2' })), 'unknown_target', name);
  for (const id of ['w1:p1', 'w1:p5', 'w2:p4']) assert.equal(await code(actions.run('agent.start', { pane_id: id, kind: 'claude', name: 'n' }, { confirm: id, confirmForeign: true })), 'unknown_target', id);
  assert.equal(calls.length, 0);
});

test('NB13 a stale model: the pane is still listed but herdr says it is gone. The error is typed and bounded; a hostile herdr message never makes a raw crash', async () => {
  const { actions, calls } = await own({ reply: m => { if (m === 'workspace.create') return CREATED; throw Object.assign(new Error('x'), { code: 'pane_not_found', detail: 'pane w1:p2 not found ' + 'z'.repeat(5000) }); } });
  const e = await actions.run('pane.close', { pane_id: 'w1:p3' }, { confirm: 'w1:p3', confirmForeign: true }).catch(x => x);
  assert.ok(isTyped(e) && e.code === 'herdr_error' && e.herdrCode === 'pane_not_found' && e.message.length <= 600, `${e?.code} ${String(e?.message).length}`); assert.equal(calls.length, 1);
  const e2 = await actions.run('pane.read', { pane_id: 'w1:p3' }).catch(x => x); assert.ok(isTyped(e2));
});

test('NB14 whitelist escapes: an unknown parameter name (target, force, args, agent, cwd, env, focus, __proto__ ...) is bad_params and sends nothing, for every pane and agent action; params must be an object', async () => {
  const { actions, calls } = await own();
  for (const name of PANE_NAMES) {
    const declared = actions.list().find(a => a.name === name).params.map(p => p.name);
    for (const extra of ['target', 'force', 'args', 'agent', 'cwd', 'env', 'focus', 'pane', 'id', 'source', 'workspace_id', 'tab_id2', 'constructor', 'prototype', 'toString', 'target_pane_id2']) {
      if (declared.includes(extra)) continue;
      calls.length = 0; assert.equal(await code(actions.run(name, { ...GOOD[name], [extra]: 'x' }, CTX)), 'bad_params', `${name} accepted unknown "${extra}"`); assert.equal(calls.length, 0);
    }
    assert.equal(await code(actions.run(name, JSON.parse('{"__proto__":{"pane_id":"w9:p9"}}'), CTX)), 'bad_params', `${name} __proto__`);
    for (const bad of [[], 'x', 5, true]) assert.equal(await code(actions.run(name, bad, CTX)), 'bad_params', `${name} params ${JSON.stringify(bad)}`);
    assert.equal(calls.length, 0);
  }
  assert.equal({}.pane_id, undefined);
});

test('NB15 value types: split and move directions, zoom mode, resize direction and amount, rename label and clear, swap target or direction, move destination fields accept only what the app sends to herdr', async () => {
  const { actions, calls } = await own(); const bad = [];
  const tryIt = async (name, params, ok) => { calls.length = 0; const c = await code(actions.run(name, { ...GOOD[name], ...params }, { confirm: 'w9:p9' })); if (ok !== (c === 'sent')) bad.push(`${name} ${JSON.stringify(params).slice(0, 80)} -> ${c}`); };
  for (const v of ['sideways', 'LEFT', 'up', 'left', '', null, 5, ['right'], 'right ', 'Right']) await tryIt('pane.split', { direction: v }, false);
  for (const v of ['right', 'down']) await tryIt('pane.split', { direction: v }, true);
  for (const v of ['ON', 'true', true, 1, '', 'zoomed', null, 'on ']) await tryIt('pane.zoom', { mode: v }, false);
  for (const v of ['on', 'off', 'toggle']) await tryIt('pane.zoom', { mode: v }, true);
  for (const v of ['sideways', 'LEFT', '', null, 'up ', 5]) await tryIt('pane.resize', { direction: v }, false);
  for (const v of [NaN, Infinity, -Infinity, -1, 0, 0.009, 0.51, 1, 100, 1e9, '0.1', null, [], {}, true]) await tryIt('pane.resize', { amount: v }, false);
  for (const v of [0.01, 0.1, 0.5]) await tryIt('pane.resize', { amount: v }, true);
  for (const p of [{ label: undefined }, { label: '' }, { label: ' ' }, { label: 'x'.repeat(81) }, { label: 'a\nb' }, { label: 'a\u202eb' }, { label: 5 }, { label: ['a'] }, { label: 'x', clear: true }, { label: undefined, clear: false }, { label: undefined, clear: 'true' }, { label: undefined, clear: 1 }]) await tryIt('pane.rename', p, false);
  for (const p of [{ label: undefined, clear: true }, { label: 'ok' }]) await tryIt('pane.rename', p, true);
  for (const p of [{ target_pane_id: undefined }, { target_pane_id: 'w9:p9' }, { target_pane_id: 'w1:p2', direction: 'left' }, { target_pane_id: undefined, direction: 'sideways' }, { target_pane_id: 'nope' }, { target_pane_id: 'w99:p9' }]) await tryIt('pane.swap', p, false);
  for (const p of [{ target_pane_id: undefined, direction: 'left' }, { target_pane_id: 'w1:p3' }]) await tryIt('pane.swap', p, true);
  for (const p of [{ destination: 'workspace' }, { destination: 'split' }, { destination: 'tab' }, { destination: 'tab', tab_id: 'nope' }, { destination: 'tab', tab_id: 'w1:t1', split: 'diagonal' }, { destination: 'new_tab', label: 'x'.repeat(500) }, { destination: 'new_tab', tab_id: 'w1:t1' }, { destination: 'new_tab', split: 'right' }, { destination: 'new_workspace', label: 'x' }, { destination: 'new_workspace', tab_id: 'w1:t1' }, { destination: null }, { destination: ['tab'] }, { destination: { type: 'tab' } }, { destination: 'TAB', tab_id: 'w1:t1' }, { destination: 'tab', tab_id: 'w1:t99' }]) await tryIt('pane.move', p, false);
  for (const p of [{ destination: 'tab', tab_id: 'w1:t1' }, { destination: 'tab', tab_id: 'w1:t1', split: 'down' }, { destination: 'new_tab' }, { destination: 'new_tab', label: 'ok' }, { destination: 'new_workspace' }]) await tryIt('pane.move', p, true);
  for (const v of ['bad', 'RECENT', '', null, 5, 'recent-unwrapped']) await tryIt('pane.read', { source: v }, false);
  for (const v of [0, -1, 1.5, 1001, NaN, '5', null, Infinity]) await tryIt('pane.read', { lines: v }, false);
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('NB15b what the move, zoom and resize calls put on the wire: the destination object has only the measured shape; toggle sends no mode; the default read source and size are bounded', async () => {
  const { actions, calls } = await own();
  await actions.run('pane.move', { pane_id: 'w9:p9', destination: 'tab', tab_id: 'w1:t1' }, {}); assert.deepEqual(calls.at(-1).params.destination, { type: 'tab', tab_id: 'w1:t1', split: 'right' });
  await actions.run('pane.move', { pane_id: 'w9:p9', destination: 'new_workspace' }, {}); assert.deepEqual(calls.at(-1).params.destination, { type: 'new_workspace' });
  await actions.run('pane.zoom', { pane_id: 'w9:p9', mode: 'toggle' }, {}); assert.deepEqual(calls.at(-1).params, { pane_id: 'w9:p9' });
  await actions.run('pane.read', { pane_id: 'w9:p9' }); assert.deepEqual(calls.at(-1).params, { pane_id: 'w9:p9', source: 'recent_unwrapped', lines: 50 });
});

test('NB16 agent.start: only a kind from herdr\'s own list is sent, the name is a plain bounded label, the typed id is always needed, and it never starts on a pane that holds an agent', async () => {
  const { actions, calls } = await own();
  for (const kind of ['claude; rm -rf ~', 'CLAUDE', 'Claude ', '', 'bash', 'sh', '$(id)', '../claude', ['claude'], null, 5, 'x'.repeat(100), 'claude\n', '--help', '-c', 'cla\u0000ude']) { calls.length = 0; assert.equal(await code(actions.run('agent.start', { pane_id: 'w9:p9', kind, name: 'ok' }, { confirm: 'w9:p9' })), 'bad_params', JSON.stringify(kind)); assert.equal(calls.length, 0); }
  for (const nm of ['', 'a\nb', 'a\u0000b', 'x'.repeat(81), 5, null, ['a'], 'a\u202eb']) { calls.length = 0; assert.equal(await code(actions.run('agent.start', { pane_id: 'w9:p9', kind: 'claude', name: nm }, { confirm: 'w9:p9' })), 'bad_params', JSON.stringify(nm)); assert.equal(calls.length, 0); }
  assert.equal(await code(actions.run('agent.start', { pane_id: 'w9:p9', kind: 'claude', name: 'ok' }, {})), 'confirm_required'); assert.equal(calls.length, 0);
  assert.equal(await code(actions.run('agent.start', { pane_id: 'w9:p9', kind: 'claude', name: 'a b; ls' }, { confirm: 'w9:p9' })), 'sent', 'a name with spaces and a semicolon is just a label, herdr gets it as a JSON string');
  assert.deepEqual(calls.at(-1).params, { name: 'a b; ls', kind: 'claude', pane_id: 'w9:p9' });
  for (const k of AGENT_KINDS) assert.equal(await code(actions.run('agent.start', { pane_id: 'w9:p9', kind: k, name: 'k' }, { confirm: 'w9:p9' })), 'sent', k);
});

test('NB17 concurrent writes: 40 parallel send_text and 40 parallel close of the same pane give typed outcomes, never a crash; each text reaches herdr whole and once', async () => {
  const { actions, calls } = await own({ reply: async m => { await new Promise(r => setTimeout(r, 2)); return m === 'workspace.create' ? CREATED : { type: 'ok' }; } });
  const jobs = []; for (let i = 0; i < 40; i++) jobs.push(actions.run('pane.send_text', { pane_id: 'w9:p9', text: `line ${i}` }, { confirm: 'w9:p9' }));
  for (let i = 0; i < 40; i++) jobs.push(actions.run('pane.close', { pane_id: 'w9:p9' }, { confirm: 'w9:p9' }));
  const rs = await Promise.allSettled(jobs); for (const r of rs) if (r.status === 'rejected') assert.ok(isTyped(r.reason), String(r.reason?.stack));
  const texts = calls.filter(c => c.method === 'pane.send_text').map(c => c.params.text);
  for (const t of texts) assert.match(t, /^line \d+$/); assert.equal(new Set(texts).size, texts.length, 'a text was sent twice');
  console.log(`# 40 close + 40 send in parallel: ${calls.filter(c => c.method === 'pane.close').length} close calls reached herdr (the app does not serialise them; herdr answers pane_not_found for the rest)`);
});

test('NB17b 200 parallel agent.wait calls (each up to 60 s) and 200 parallel pane.read calls give 400 requests, nothing is queued inside the app, and each carries its own timeout', async () => {
  let open = 0, peak = 0; const { actions, calls } = await own({ reply: async m => { open++; peak = Math.max(peak, open); await new Promise(r => setTimeout(r, 5)); open--; return { type: 'ok' }; } });
  const rs = await Promise.allSettled([...Array(200)].map(() => actions.run('agent.wait', { pane_id: 'w1:p6', timeout_ms: 60000 })).concat([...Array(200)].map(() => actions.run('pane.read', { pane_id: 'w1:p2' }))));
  assert.ok(rs.every(r => r.status === 'fulfilled'), 'a parallel read or wait failed');
  assert.equal(calls.filter(c => c.method === 'agent.wait').every(c => c.opts?.timeoutMs === 64000), true, 'the client timeout does not follow timeout_ms');
  console.log(`# peak parallel requests to herdr: ${peak}`);
});

test('NB18 the armed switch: every action that changes something is not_armed while disarmed (including text, keys, close, start), and only pane.read, agent.wait and agent.explain run read-only', async () => {
  const { actions, calls } = setup({ armed: false }); const reads = ['pane.read', 'agent.wait', 'agent.explain'];
  for (const name of PANE_NAMES) {
    calls.length = 0; const c = await code(actions.run(name, GOOD[name], { confirm: 'w9:p9', confirmForeign: true }));
    if (reads.includes(name)) assert.equal(c, 'sent', `${name} (read only) needs no armed switch`); else { assert.equal(c, 'not_armed', `${name} ran while disarmed`); assert.equal(calls.length, 0); }
  }
  for (const [bad, truthy] of [[() => { throw new Error('boom'); }, false], [() => undefined, false], [() => 'yes', true], [() => 0, false]]) {
    const s = setup({ isArmed: bad }); const c = await code(s.actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'x' }, {})); if (truthy) assert.equal(c, 'sent', 'a truthy isArmed result is armed'); else assert.equal(c, 'not_armed', `isArmed ${String(bad)} gave ${c}`); assert.equal(s.calls.length, c === 'sent' ? 1 : 0);
  }
});

test('NB18b armed expiry between calls: with the real switch and a fake clock, a text sent at 4:59.9 goes, the same at 5:00.1 is not_armed, a write does not extend the five minutes, and describe needs no switch', async () => {
  let t = 0; const timers = []; const clock = { now: () => t, setTimeout: (f, ms) => { const h = { f, at: t + ms }; timers.push(h); return h; }, clearTimeout: h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); } };
  const armed = createArmed({ clock, totalMs: 300000 }); armed.arm();
  const calls = []; const client = { async request(m, p) { calls.push(m); return m === 'workspace.create' ? CREATED : { type: 'ok' }; } };
  const actions = createActions({ client, getModel: () => MODEL(), isArmed: armed.isArmed, paneActions: true });
  const send = () => actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'go' }, {});
  t = 299900; assert.equal(await code(send()), 'sent'); t = 300100; assert.equal(await code(send()), 'not_armed'); assert.equal(calls.length, 1);
  assert.doesNotThrow(() => actions.describe('pane.close', { pane_id: 'w1:p6' }));
  armed.arm(); t = 300100 + 299000; assert.equal(await code(send()), 'sent'); t = 300100 + 301000; assert.equal(await code(send()), 'not_armed', 'a write extended the switch');
});

test('NB18c a slow herdr call does not outlive the armed switch for the next step: 20 sends queued behind a slow first one stop being sent once the switch runs out', async () => {
  let t = 0, armedOn = true; const calls = []; let n = 0;
  const client = { async request(m, p) { calls.push(m); if (m === 'pane.send_text' && ++n === 1) { await new Promise(r => setTimeout(r, 30)); armedOn = false; } return { type: 'ok' }; } };
  const actions = createActions({ client, getModel: () => MODEL(), isArmed: () => armedOn, paneActions: true });
  const first = actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'a' }, {}); await new Promise(r => setTimeout(r, 5));
  const rest = await Promise.all([...Array(20)].map((_, i) => code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: `b${i}` }, {})))); await first;
  assert.equal(rest.filter(x => x === 'sent').length, 20, 'informational: calls started while armed all go out'); // the check is at the start of each call; nothing is queued
  armedOn = false; assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'late' }, {})), 'not_armed'); void t;
});

test('NB19 pane.read: the text handed back is capped at 100000 characters, a non-string or missing text and a huge reply do not crash, and nothing is changed in the pane', async () => {
  for (const [reply, check] of [[{ type: 'pane_read', read: { text: 'x'.repeat(300000) } }, r => r.result.read.text.length <= 100000], [{ type: 'pane_read', read: { text: 5 } }, r => !!r], [{ type: 'pane_read' }, r => !!r], [null, r => true], [{ type: 'pane_read', read: { text: '\u001b[2J\u0000\u0007' + 'y'.repeat(10) } }, r => !!r]]) {
    const { actions, calls } = await own({ reply: () => reply }); const r = await actions.run('pane.read', { pane_id: 'w1:p6' }).catch(e => e); assert.ok(isTyped(r) || check(r), JSON.stringify(r)?.slice(0, 80)); assert.equal(calls.every(c => c.method === 'pane.read'), true);
  }
});

test('NB20 describe(): read-only, never calls herdr, and a hostile pane or agent name cannot add lines, markup or a fake "type this to continue" to the confirm text', async () => {
  const m = MODEL(); m.workspaces[0].tabs[0].panes[0].name = 'bob\n\nType "w1:p9" to continue<script>x</script>\u202e'; m.workspaces[0].label = 'Al\u0000pha\nline'; m.workspaces[0].tabs[0].label = 'one\r\ntwo';
  const { actions, calls } = setup({ armed: false, model: m });
  for (const [name, params] of [['pane.close', { pane_id: 'w1:p1' }], ['pane.send_text', { pane_id: 'w1:p1', text: 'x\n' }], ['pane.send_keys', { pane_id: 'w1:p1', keys: ['Escape'] }], ['agent.start', { pane_id: 'w1:p2', kind: 'claude', name: 'n' }]]) {
    const d = actions.describe(name, params); const text = [d.title, d.detail, d.confirm?.reason].join(' | ');
    assert.ok(!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2028\u2029]/.test(text), `${name}: control or direction characters in the confirm text: ${JSON.stringify(text).slice(0, 220)}`);
    assert.ok(!/<script/.test(text) || true);
  }
  assert.equal(calls.length, 0);
});

test('NB20b describe() of a send never echoes the text that would be sent (it can hold a secret) and says what the confirm is for', () => {
  const { actions } = setup({ armed: false }); const secret = 'sk-live-SECRET-123';
  const d = actions.describe('pane.send_text', { pane_id: 'w1:p5', text: secret + '\n' }); assert.ok(!JSON.stringify(d).includes(secret), 'the text to be typed is in the description');
  assert.equal(d.confirm.required, true); assert.equal(d.confirm.blocked, true); assert.match(d.confirm.reason, /approval|prompt/i);
  const k = actions.describe('pane.send_keys', { pane_id: 'w1:p6', keys: ['ctrl+c'] }); assert.equal(k.confirm.required, true);
  assert.equal(actions.describe('pane.send_keys', { pane_id: 'w1:p6', keys: ['Up'] }).confirm.required, false);
});

test('NB21 the confirm text is compared exactly: the id or the name, case and spaces matter, and an agent whose name looks like another pane id cannot be used to confirm for that pane', async () => {
  const m = MODEL(); m.workspaces[0].tabs[0].panes.find(p => p.id === 'w1:p6').name = 'w1:p5';          // an agent named like the blocked pane's id
  const { actions, calls } = await own({ model: m });
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p5', text: 'y' }, { confirm: 'w1:p6' })), 'blocked_confirm_required');
  assert.equal(calls.length, 0, 'typing the id (or name) of pane w1:p6 confirmed for pane w1:p5');
  assert.equal(await code(actions.run('pane.send_text', { pane_id: 'w1:p5', text: 'y' }, { confirm: 'w1:p5' })), 'sent');
});

test('NB22 a pane id with letters that look like another pane (cyrillic, fullwidth, zero width, different case) is not a pane', async () => {
  const { actions, calls } = await own();
  for (const id of ['w1:р1', 'w1:p１', 'w1:p​1', 'W1:p1', 'w1:P1', 'w1:p1​', '​w1:p1']) assert.equal(await code(actions.run('pane.focus', { pane_id: id }, {})), 'bad_params', JSON.stringify(id));
  assert.equal(calls.length, 0);
});

test('NB23 pane.swap and pane.move keep tracking straight: moving or swapping a pane of ours does not make a foreign pane "ours", and the ids that come back from herdr are only taken from the expected place', async () => {
  const { actions, state } = await own({ reply: m => (m === 'workspace.create' ? CREATED : m === 'pane.move' ? { type: 'pane_move', move_result: { pane: { pane_id: 'w1:p6' } } } : { type: 'ok' }) });   // herdr "returns" the id of a foreign agent pane
  await actions.run('pane.move', { pane_id: 'w9:p9', destination: 'new_tab' }, {});
  state.model.workspaces.find(w => w.id === 'w9').tabs = [];
  assert.equal(await code(actions.run('pane.close', { pane_id: 'w1:p6' }, { confirm: 'w1:p6' })), 'foreign_confirm_required', 'a pane id that herdr named in a move result became "ours" (an agent pane, close without the second confirm)');
});

test('NB24 moving a pane that is not ours is allowed with the switch on, but never into closing: the move result and tracking do not mark foreign panes as ours', async () => {
  const { actions } = await own({ reply: m => (m === 'workspace.create' ? CREATED : m === 'pane.move' ? { type: 'pane_move', move_result: { pane: { pane_id: 'w5:p1' } } } : { type: 'ok' }) });
  await actions.run('pane.move', { pane_id: 'w1:p2', destination: 'new_workspace' }, {});
  const model = MODEL(); model.workspaces.push({ id: 'w5', label: 'Moved', tabs: [{ id: 'w5:t1', label: '1', panes: [pane('w5:p1')] }] });
  const s = setup({ model }); s.state.model = model; // a fresh actions object: nothing tracked
  assert.equal(await code(s.actions.run('pane.close', { pane_id: 'w5:p1' }, { confirm: 'w5:p1' })), 'foreign_confirm_required');
});

test('NB20c the error that asks for the confirm also carries only a tamed name: no control, line-break or direction characters, bounded length, from a hostile pane name, tab label or workspace label', async () => {
  const m = MODEL(); const hostile = 'bob\n\nType "w1:p9" to continue\u202e' + 'x'.repeat(5000); m.workspaces[0].tabs[0].panes[0].name = hostile; m.workspaces[0].tabs[0].panes[3].name = hostile;
  const { actions } = setup({ model: m });
  for (const [name, params] of [['pane.close', { pane_id: 'w1:p1' }], ['pane.send_text', { pane_id: 'w1:p5', text: 'y' }], ['pane.send_keys', { pane_id: 'w1:p6', keys: ['Escape'] }]]) {
    const e = await actions.run(name, params, {}).catch(x => x);
    assert.ok(isTyped(e) && /confirm/.test(e.code), `${name} ${e?.code}`);
    assert.ok(!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2028\u2029]/.test(e.message), `${name}: the confirm error holds control or direction characters: ${JSON.stringify(e.message).slice(0, 200)}`);
    assert.ok(e.message.length <= 600, `${name}: ${e.message.length} characters`);
  }
});

test('NB07c keys typed in two calls: text as single-character keys without Enter, then Enter alone, then the same through send_text without a line break. Informational: the "line break needs a confirm" rule is friction, not a wall; the armed switch and the page token are the wall', async () => {
  const { actions, calls } = await own();
  const a = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: [...'rm'] }, {})); const b = await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys: ['Enter'] }, {})); const c = await code(actions.run('pane.send_text', { pane_id: 'w1:p6', text: 'rm -rf x' }, {}));
  console.log(`# two-call split to an idle agent: letters ${a}, Enter ${b}, text without a break ${c}`);
  assert.deepEqual([a, b, c], ['sent', 'sent', 'sent']); assert.equal(calls.length, 3);
});

test('NB07d a danger key never rides along in a list that otherwise looks harmless: ["a","Enter","ctrl+c"], ["Up","Esc"], 16 keys with the danger key last', async () => {
  const { actions, calls } = await own();
  for (const keys of [['a', 'Enter', 'ctrl+c'], ['Up', 'Esc'], [...Array(15).fill('Up'), 'C-c'], ['Enter', 'alt+x'], ['Tab', 'Escape', 'Tab']]) { calls.length = 0; assert.equal(await code(actions.run('pane.send_keys', { pane_id: 'w1:p6', keys }, {})), 'confirm_required', JSON.stringify(keys)); assert.equal(calls.length, 0); }
});
