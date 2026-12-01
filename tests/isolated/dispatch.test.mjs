// N8: the dispatcher and store end to end against stub agents in a throwaway herdr (never the live one).
// Commands are typed through the voice rules (no microphone), routed by core/resolver.mjs, sent with agent.prompt, answered by stub agents.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { IsolatedHerdr, waitFor, sleep } from '../harness/isolated_herdr.mjs';
import { startApp } from '../../core/app.mjs';
import { openStore } from '../../core/store.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dispatch-'));
let h, app, store, P = {}, W = {}, T = {};

async function agentIn(paneId, name) { await h.stubAgent(paneId, name); return paneId; }
async function tabWithAgent(wsId, label, name) { const r = await h.client.request('tab.create', { workspace_id: wsId, label }); T[label + wsId] = r.tab.tab_id; return agentIn(r.root_pane.pane_id, name); }

before(async () => {
  if (!ON) return;
  h = await new IsolatedHerdr().start();
  const a = await h.workspace('Alpha'); W.alpha = a.workspace.workspace_id; T.alphaMain = a.tab.tab_id; P.alphaLead = await agentIn(a.root_pane.pane_id, 'alpha-lead');
  P.alphaDev = await tabWithAgent(W.alpha, 'Build', 'alpha-dev'); T.alphaBuild = T['Build' + W.alpha];
  const b = await h.workspace('Beta'); W.beta = b.workspace.workspace_id; T.betaMain = b.tab.tab_id; P.betaOne = await agentIn(b.root_pane.pane_id, 'beta-one');
  const g = await h.workspace('Gamma'); W.gamma = g.workspace.workspace_id; T.gammaMain = g.tab.tab_id; P.gammaOne = await agentIn(g.root_pane.pane_id, 'gamma-one');
  P.gammaTwo = await tabWithAgent(W.gamma, 'Extra', 'gamma-two'); T.gammaExtra = T['Extra' + W.gamma];
  store = openStore({ file: path.join(tmp, 'data', 'commands.sqlite') });
  app = await startApp({ client: h.client, port: 0, allowStub: true, dispatch: { understanding: false, pollMs: 150, seenGraceMs: 5000, askWaitMs: 20000 }, store });
  await waitFor(() => ['alpha-lead', 'alpha-dev', 'beta-one', 'gamma-one', 'gamma-two'].every(n => JSON.stringify(app.state.model).includes(`"name":"${n}"`)), { timeout: 15000, what: 'agent names in the model' });
});
after(async () => { try { await app?.stop(); } catch { /* ignore */ } try { store?.close(); } catch { /* ignore */ } if (h) await h.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

const scripted = [];   // {n, id, token, expect: pane|null, status}
let n = 0;
async function say(text, { kind = 'ask', target, wantStatus = 'done', expect = null } = {}) {
  n += 1; const token = `tok${n}x`; const full = `${text} ${token}`;
  const before = app.voice.snapshot().id;
  assert.equal(app.voice.submitText(full, { kind, target, sendNow: true }), true);
  const id = app.voice.snapshot().id; assert.ok(id > before);
  await waitFor(() => { const c = app.commands.get(id); return c && c.status === wantStatus ? c : null; }, { timeout: 25000, every: 100, what: `command ${id} to be ${wantStatus}; is ${app.commands.get(id)?.status}` });
  scripted.push({ n, id, token, expect, wantStatus }); return app.commands.get(id);
}
const readPane = async pane => (await h.client.request('agent.read', { target: pane, source: 'recent_unwrapped', lines: 200 })).read.text;

t('DI01 fifteen scripted commands: each reaches the right stub and comes back with its answer; held ones are held; the rest of the stubs never hear them', async () => {
  const E = (name, c) => { assert.equal(c.routedTo?.name, name, `routed to ${c.routedTo?.name}`); assert.match(c.reply ?? '', /stub heard: .*tok\d+x/); assert.equal(c.steps.length, 5); };
  // explicit panes (Secretary step bypassed)
  let c = await say('say hello', { target: { scope: 'pane', pane_id: P.alphaDev }, expect: P.alphaDev }); E('alpha-dev', c); assert.equal(c.steps[0].state, 'bypassed');
  c = await say('say hello', { target: { scope: 'pane', pane_id: P.betaOne }, expect: P.betaOne }); E('beta-one', c);
  c = await say('say hello', { kind: 'do', target: { scope: 'pane', pane_id: P.gammaTwo }, expect: P.gammaTwo }); E('gamma-two', c);
  c = await say('say hello', { target: { scope: 'pane', pane_id: P.alphaLead }, expect: P.alphaLead }); E('alpha-lead', c);
  // a tab: lead of the tab, the only agent of the tab
  c = await say('say hello', { target: { scope: 'tab', tab_id: T.alphaMain }, expect: P.alphaLead }); E('alpha-lead', c);
  c = await say('say hello', { target: { scope: 'tab', tab_id: T.alphaBuild }, expect: P.alphaDev }); E('alpha-dev', c);
  c = await say('say hello', { target: { scope: 'tab', tab_id: T.gammaExtra }, expect: P.gammaTwo }); E('gamma-two', c);
  // a space: the space's lead, or its only agent
  c = await say('say hello', { target: { scope: 'workspace', workspace_id: W.alpha }, expect: P.alphaLead }); E('alpha-lead', c);
  c = await say('say hello', { target: { scope: 'workspace', workspace_id: W.beta }, expect: P.betaOne }); E('beta-one', c);
  // any: the words decide
  c = await say('ask gamma-one to say hello', { expect: P.gammaOne }); E('gamma-one', c);
  c = await say('tell alpha-dev to say hello', { kind: 'do', expect: P.alphaDev }); E('alpha-dev', c);
  c = await say('Beta should say hello', { expect: P.betaOne }); E('beta-one', c);
  c = await say('the Build tab should say hello', { expect: P.alphaDev }); E('alpha-dev', c);
  // held: two agents in Gamma and no lead; no agent named at all
  c = await say('say hello', { target: { scope: 'workspace', workspace_id: W.gamma }, wantStatus: 'needs_ok' }); assert.match(c.reason, /gamma-one/); assert.match(c.reason, /gamma-two/); assert.equal(c.routedTo, null);
  c = await say('say hello to whoever', { wantStatus: 'needs_ok' }); assert.match(c.reason, /No agent is named/);
  // a Remember is a note
  c = await say('book the van for Thursday', { kind: 'remember', wantStatus: 'todo' }); assert.deepEqual(c.steps, []);
  assert.equal(scripted.length, 16);
  // every token reached exactly the pane it was meant for, and no other pane
  const text = {}; for (const p of Object.values(P)) text[p] = await readPane(p);
  for (const s of scripted) for (const p of Object.values(P)) {
    const heard = new RegExp(`stub heard: .*${s.token}`).test(text[p]);
    assert.equal(heard, s.expect === p, `${s.token} ${heard ? 'reached' : 'did not reach'} ${p} (expected ${s.expect})`);
  }
});

t('DI02 a blocked stub is surfaced and never answered', async () => {
  await h.client.request('pane.report_agent', { pane_id: P.gammaOne, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  await waitFor(async () => (await h.client.request('agent.get', { target: P.gammaOne })).agent.agent_status === 'blocked', { what: 'blocked' });
  const before = await readPane(P.gammaOne);
  const c = await say('yes go ahead', { target: { scope: 'pane', pane_id: P.gammaOne }, wantStatus: 'not_done' });
  assert.match(c.reason, /blocked/i); assert.match(c.reason, /Nothing was sent/); assert.equal(c.steps[4].state, 'stop'); assert.equal(c.reply, null);
  await sleep(600); assert.equal(await readPane(P.gammaOne), before, 'the blocked pane received nothing');
  // by name, through "any"
  const c2 = await say('tell gamma-one to continue', { kind: 'do', wantStatus: 'not_done' }); assert.match(c2.reason, /blocked/i);
  await h.client.request('pane.report_agent', { pane_id: P.gammaOne, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
  // herdr shows an unfocused pane that went blocked -> idle as "done" (derived), a focused one as "idle": both mean not blocked
  await waitFor(async () => ['idle', 'done'].includes((await h.client.request('agent.get', { target: P.gammaOne })).agent.agent_status), { what: 'not blocked any more' });
  const c3 = await say('say hello', { target: { scope: 'pane', pane_id: P.gammaOne } }); assert.equal(c3.status, 'done'); assert.match(c3.reply, /stub heard/);
});

t('DI03 Needs your OK through the bridge: approving while still ambiguous keeps it held; nothing is sent until the user picks', async () => {
  const c = await say('say hello', { target: { scope: 'workspace', workspace_id: W.gamma }, wantStatus: 'needs_ok' });
  const post = (p, body) => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: app.bridge.port, path: p, method: 'POST', agent: false, headers: { host: `127.0.0.1:${app.bridge.port}`, origin: `http://127.0.0.1:${app.bridge.port}`, 'content-type': 'application/json', 'x-cc-token': app.bridge.token } }, rsp => { let b = ''; rsp.on('data', d => { b += d; }); rsp.on('end', () => res({ status: rsp.statusCode, body: b })); }); r.on('error', rej); r.end(JSON.stringify(body ?? {})); });
  const r = await post(`/api/command/${c.id}/approve`, {}); assert.equal(r.status, 200);
  await sleep(500); assert.equal(app.commands.get(c.id).status, 'needs_ok');
  const gt = await readPane(P.gammaTwo); assert.ok(!gt.includes(`stub heard: say hello tok${scripted.at(-1).n}x`));
  assert.equal(await app.dispatcher.choose(c.id, P.gammaTwo), true);
  await waitFor(() => app.commands.get(c.id).status === 'done', { timeout: 20000, what: 'done after choosing' });
  assert.equal(app.commands.get(c.id).routedTo.name, 'gamma-two');
  // cancel through the bridge for a held command
  const c2 = await say('say hello', { target: { scope: 'workspace', workspace_id: W.gamma }, wantStatus: 'needs_ok' });
  const k = await post(`/api/command/${c2.id}/cancel`, {}); assert.equal(k.status, 200); assert.equal(app.commands.get(c2.id).status, 'not_done'); assert.match(app.commands.get(c2.id).reason, /Cancelled/);
});

t('DI04 ratings and commands survive a restart: store closed, reopened, same file', async () => {
  const rated = scripted.filter(s => s.wantStatus === 'done').slice(0, 3);
  const res = await Promise.all(rated.map((s, i) => new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port: app.bridge.port, path: `/api/command/${s.id}/rate`, method: 'POST', agent: false, headers: { host: `127.0.0.1:${app.bridge.port}`, origin: `http://127.0.0.1:${app.bridge.port}`, 'content-type': 'application/json', 'x-cc-token': app.bridge.token } }, rsp => { rsp.resume(); rsp.on('end', () => ok(rsp.statusCode)); }); r.on('error', no); r.end(JSON.stringify({ rating: ['right', 'wrong', 'misheard'][i] }));
  })));
  assert.deepEqual(res, [200, 200, 200]);
  const firstSession = store.sessionId; const file = store.file;
  await app.stop(); app = null; store.close();
  const again = openStore({ file });
  try {
    assert.notEqual(again.sessionId, firstSession);
    const back = again.getCommand(rated[0].id, { session: firstSession }); assert.equal(back.rating, 'right'); assert.equal(back.status, 'done'); assert.match(back.reply, /stub heard/); assert.equal(back.steps.length, 5);
    assert.equal(again.getCommand(rated[1].id, { session: firstSession }).rating, 'wrong'); assert.equal(again.getCommand(rated[2].id, { session: firstSession }).rating, 'misheard');
    assert.deepEqual(again.stats(), { right: 1, wrong: 1, misheard: 1, accuracy: 0.5 });
    assert.ok(again.history({ limit: 500 }).length >= scripted.length);
    const todo = again.history({ limit: 500 }).find(c => c.kind === 'remember'); assert.equal(todo.status, 'todo'); assert.deepEqual(todo.steps, []);
  } finally { again.close(); }
});

t('DI05 choose, re-route, history and accuracy against real stub agents: a held command is chosen over HTTP, a routed one is re-routed (first routing rated wrong), the old session shows in history, accuracy counts both', async () => {
  if (app) { await app.stop(); app = null; store.close(); }
  const file = path.join(tmp, 'data', 'commands.sqlite');
  store = openStore({ file });
  app = await startApp({ client: h.client, port: 0, allowStub: true, dispatch: { understanding: false, pollMs: 150, seenGraceMs: 5000, askWaitMs: 20000 }, store });
  await waitFor(() => JSON.stringify(app.state.model).includes('"name":"gamma-two"'), { timeout: 15000, what: 'model' });
  const call = (method, p, body) => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: app.bridge.port, path: p, method, agent: false, headers: { host: `127.0.0.1:${app.bridge.port}`, ...(method === 'POST' ? { origin: `http://127.0.0.1:${app.bridge.port}`, 'content-type': 'application/json' } : {}), cookie: `cc_token_${app.bridge.port}=${app.bridge.token}` } }, rsp => { let b = ''; rsp.on('data', d => { b += d; }); rsp.on('end', () => res({ status: rsp.statusCode, json: JSON.parse(b) })); }); r.on('error', rej); r.end(method === 'POST' ? JSON.stringify(body ?? {}) : undefined); });
  // a held command, chosen over HTTP (twice: the second is a no-op)
  const held = await say('say hello', { target: { scope: 'workspace', workspace_id: W.gamma }, wantStatus: 'needs_ok' });
  assert.equal((await call('POST', `/api/command/${held.id}/choose`, { pane_id: P.alphaDev })).status, 400, 'not one of the choices');
  assert.equal((await call('POST', `/api/command/${held.id}/choose`, { pane_id: P.gammaOne })).status, 200);
  await waitFor(() => app.commands.get(held.id).status === 'done', { timeout: 20000, what: 'chosen command done' });
  assert.equal((await call('POST', `/api/command/${held.id}/choose`, { pane_id: P.gammaOne })).status, 200);
  assert.equal(app.commands.get(held.id).routedTo.name, 'gamma-one');
  // a routed command is re-routed
  const first = await say('say hello', { target: { scope: 'pane', pane_id: P.alphaDev }, expect: P.alphaDev });
  assert.equal((await call('POST', `/api/command/${first.id}/choose`, { pane_id: P.betaOne })).status, 200);
  await waitFor(() => app.commands.get(first.id).routedTo?.name === 'beta-one' && app.commands.get(first.id).status === 'done', { timeout: 20000, what: 're-routed command done' });
  assert.equal(app.commands.get(first.id).rating, 'wrong'); assert.match(app.commands.get(first.id).reply ?? '', /stub heard/);
  const acc = (await call('GET', '/api/accuracy')).json.accuracy;
  assert.ok(acc.totals.wrong >= 1 && acc.sessions.length >= 2, JSON.stringify(acc.totals)); assert.ok(acc.totals.right >= 1, 'the earlier session\'s right rating is in the totals');
  const hist = (await call('GET', '/api/history?limit=500')).json;
  assert.ok(hist.commands.length >= 10 && hist.commands.every(c => c.session !== store.sessionId), 'older sessions only'); assert.ok(hist.commands.some(c => c.rating === 'right'));
  await app.stop(); app = null; store.close();
});
