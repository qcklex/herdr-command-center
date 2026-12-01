// N5: the bridge's write side and new read side, against the contract in docs/BRIDGE-API.md.
// A real bridge on a loopback port, a real voice manager over a fake helper, real command store and armed switch, and a fake action client.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createBridge, MAX_BODY } from '../../core/server.mjs';
import { createVoice } from '../../core/voice.mjs';
import { createArmed } from '../../core/armed.mjs';
import { createActions } from '../../core/actions.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const sleep = ms => new Promise(r => setTimeout(r, ms));
class FakeState extends EventEmitter {
  model = { counts: { workspaces: 1 }, workspaces: [{ id: 'w1', label: 'Alpha', tabs: [{ id: 'w1:t1', label: 'main', paneCount: 1, panes: [{ id: 'w1:p1', agent: null }] }] }] };
  connected = true; error = null;
}
class FakeChild extends EventEmitter {
  constructor() { super(); this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.stdin = new PassThrough(); }
  kill() { return true; }
  say(o) { this.stdout.write(JSON.stringify(o) + '\n'); }
}

async function setup(opts = {}) {
  const state = new FakeState();
  const sent = [], spawned = [];
  const voice = createVoice({ bin: process.execPath, spawn: () => { const c = new FakeChild(); spawned.push(c); return c; }, onSend: c => { sent.push(c); }, rulesOptions: opts.rulesOptions });
  const armed = createArmed(opts.armedOptions);
  const calls = [];
  const client = { request: async (m, p) => { calls.push([m, p]); return { type: 'ok', workspace: { workspace_id: 'w9' } }; } };
  const actions = createActions({ client, getModel: () => state.model, isArmed: armed.isArmed });
  const b = await createBridge({ state, uiDir, session: 'api', heartbeatMs: 50, voice, armed, actions, voiceIntervalMs: 0, ...opts.bridge });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body, { headers = {}, raw } = {}) => new Promise((res, rej) => {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const h = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}), ...headers };
    for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k];
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => {
      let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* plain */ } res({ status: resp.statusCode, headers: resp.headers, text: t, json: j }); });
    });
    r.on('error', e => rej(new Error(`${method} ${p} ${JSON.stringify(h).slice(0, 200)} -> ${e.message}`))); if (data !== undefined) r.write(data); r.end();
  });
  const stop = async () => { await b.close(); voice.dispose(); };
  return { b, state, voice, armed, actions, calls, sent, spawned, call, stop, cookie, post: (p, body, o) => call('POST', p, body, o), get: (p, o) => call('GET', p, undefined, o) };
}
async function withApi(fn, opts) { const s = await setup(opts); try { await fn(s); } finally { await s.stop(); } }
const sse = (b, cookie) => {
  let text = ''; const r = http.get({ host: '127.0.0.1', port: b.port, path: '/events', headers: { cookie } }, resp => { resp.setEncoding('utf8'); resp.on('data', d => { text += d; }); });
  r.on('error', () => {});
  const frames = () => text.split('\n\n').filter(f => f.includes('event: ')).map(f => ({ event: /event: (\S+)/.exec(f)[1], data: JSON.parse(/data: (.*)/.exec(f)[1]) }));
  return { frames, stop: () => r.destroy() };
};

test('B01 api:1 is at the top level of the state payload and the state frame; /api/features says what exists', () => withApi(async s => {
  assert.equal((await s.get('/api/state')).json.api, 1);
  const e = sse(s.b, s.cookie); await sleep(80); e.stop();
  const st = e.frames().find(f => f.event === 'state').data;
  assert.equal(st.api, 1); assert.ok(st.model && st.connection);
  const f = (await s.get('/api/features')).json;
  assert.deepEqual(f, { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true, todoActions: false, todoList: false, promptHistory: false, blockedAnswers: false, mapTarget: false, vaultTodos: false, notionTodos: false, attachments: false, phone: false, chosenTarget: false, projectPanel: false, paneActions: false, history: false, accuracy: false, reports: false, choose: false }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, inputDevice: 'default', shortcut: 'Option+Space' } });
}));

test('B02 a bridge without voice, actions or armed says so in features and answers 501 not_supported, never a bare 404', async () => {
  const state = new FakeState(); const b = await createBridge({ state, uiDir, session: 'x' });
  try {
    const h = { host: `127.0.0.1:${b.port}`, cookie: `cc_token_${b.port}=${b.token}` };
    const get = p => new Promise(res => http.get({ host: '127.0.0.1', port: b.port, path: p, headers: h }, r => { let t = ''; r.on('data', d => { t += d; }); r.on('end', () => res({ status: r.statusCode, json: JSON.parse(t) })); }));
    const f = (await get('/api/features')).json.features;
    assert.deepEqual(f, { voice: false, commands: true, actions: false, armed: false, todoActions: false, todoList: false, promptHistory: false, blockedAnswers: false, mapTarget: false, vaultTodos: false, notionTodos: false, attachments: false, phone: false, chosenTarget: false, projectPanel: false, paneActions: false, history: false, accuracy: false, reports: false, choose: false });
    for (const p of ['/api/armed', '/api/action/list']) { const r = await get(p); assert.equal(r.status, 501, p); assert.equal(r.json.error.code, 'not_supported'); }
  } finally { await b.close(); }
});

test('B03 the pill page, its stylesheet and script are served with the same token rule and CSP', () => withApi(async s => {
  for (const [p, type] of [['/pill.html', /text\/html/], ['/pill.css', /text\/css/], ['/pill.js', /text\/javascript/]]) {
    const r = await s.get(p); assert.equal(r.status, 200, p); assert.match(r.headers['content-type'], type);
    assert.match(r.headers['content-security-policy'], /default-src 'self'/); assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal((await s.get(p, { headers: { cookie: undefined } })).status, 401, `${p} needs the token`);
  }
}));

test('B04 every POST rule: Host, Origin (required), Sec-Fetch-Site, Content-Type, token (not from the query), size, JSON shape', () => withApi(async s => {
  const ok = await s.post('/api/voice/act', { act: 'cancel' }); assert.equal(ok.status, 409, 'a valid POST gets a real answer (wrong_state: nothing to cancel)');
  const code = r => r.json && r.json.error && r.json.error.code;
  let r = await s.post('/api/armed', { armed: true }, { headers: { origin: undefined } }); assert.equal(r.status, 403); assert.equal(code(r), 'bad_origin');
  r = await s.post('/api/armed', { armed: true }, { headers: { origin: 'null' } }); assert.equal(r.status, 403);
  r = await s.post('/api/armed', { armed: true }, { headers: { origin: 'http://evil.example' } }); assert.equal(r.status, 403);
  r = await s.post('/api/armed', { armed: true }, { headers: { origin: `http://localhost:${s.b.port}` } }); assert.equal(r.status, 403, 'Origin must match the Host exactly');
  for (const v of ['cross-site', 'same-site']) { r = await s.post('/api/armed', { armed: true }, { headers: { 'sec-fetch-site': v } }); assert.equal(r.status, 403, v); }
  for (const v of ['same-origin', 'none']) { r = await s.post('/api/armed', { armed: false }, { headers: { 'sec-fetch-site': v } }); assert.equal(r.status, 200, v); }
  for (const ct of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x', undefined, 'application/jsonx']) { r = await s.post('/api/armed', undefined, { raw: '{"armed":true}', headers: { 'content-type': ct } }); assert.equal(r.status, 415, String(ct)); assert.equal(code(r), 'bad_content_type'); }
  r = await s.post('/api/armed', { armed: false }, { headers: { 'content-type': 'application/json; charset=utf-8' } }); assert.equal(r.status, 200);
  r = await s.post(`/api/armed?t=${s.b.token}`, { armed: true }, { headers: { cookie: undefined } }); assert.equal(r.status, 401, 'the query token is not accepted on a POST'); assert.equal(code(r), 'unauthorized');
  r = await s.post('/api/armed', { armed: true }, { headers: { cookie: 'cc_token_1=wrong' } }); assert.equal(r.status, 401);
  r = await s.post('/api/armed', { armed: false }, { headers: { cookie: undefined, 'x-cc-token': s.b.token } }); assert.equal(r.status, 200, 'the main process may use the header');
  r = await s.post('/api/armed', { armed: false }, { headers: { host: 'evil.example:80' } }); assert.equal(r.status, 403); assert.equal(code(r), 'bad_host');
  r = await s.post('/api/armed', undefined, { raw: '{"armed":' }); assert.equal(r.status, 400);
  for (const raw of ['[]', '"x"', '5', 'null']) { r = await s.post('/api/armed', undefined, { raw }); assert.equal(r.status, 400, raw); assert.equal(code(r), 'bad_params'); }
  r = await s.post('/api/armed', undefined, { raw: JSON.stringify({ armed: true, pad: 'x'.repeat(MAX_BODY) }) }); assert.equal(r.status, 413); assert.equal(code(r), 'too_large');
  assert.equal(s.armed.isArmed(), false, 'nothing above armed it');
  for (const m of ['PUT', 'PATCH', 'DELETE']) { r = await s.call(m, '/api/armed', { armed: true }); assert.equal(r.status, 405, m); }
  r = await s.post('/api/state', {}); assert.equal(r.status, 405, 'POST to a read endpoint');
  r = await s.post('/api/nothing', {}); assert.equal(r.status, 404); assert.equal(r.json, null, 'a plain 404 means "endpoint not built"');
  r = await s.get('/api/voice/act'); assert.equal(r.status, 405); assert.equal(r.json, null);
  for (const p of ['/api/command/abc/approve', '/api/command/1234567890/approve', '/api/command/-1/approve', '/api/command/1/explode']) { r = await s.post(p, {}); assert.equal(r.status, 404, p); assert.equal(r.json, null, p); }
}));

test('B05 a chunked body over 64 KB is cut off with 413 without being buffered whole', () => withApi(async s => {
  const r = await new Promise((res, rej) => {
    const q = http.request({ host: '127.0.0.1', port: s.b.port, path: '/api/armed', method: 'POST', headers: { host: `127.0.0.1:${s.b.port}`, origin: `http://127.0.0.1:${s.b.port}`, 'content-type': 'application/json', cookie: s.cookie, 'transfer-encoding': 'chunked' } }, resp => { let t = ''; resp.on('data', d => { t += d; }); resp.on('end', () => res({ status: resp.statusCode, t })); });
    q.on('error', e => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? res({ status: 'reset' }) : rej(e)));
    q.write('{"armed":true,"pad":"'); for (let i = 0; i < 20; i++) q.write('x'.repeat(8192)); q.end('"}');
  });
  assert.ok(r.status === 413 || r.status === 'reset', String(r.status));
  assert.equal(s.armed.isArmed(), false);
}));

test('B06 writes are rate limited (429 rate_limited)', () => withApi(async s => {
  const rs = []; for (let i = 0; i < 8; i++) rs.push((await s.post('/api/voice/settings', { onDevice: true })).status);
  assert.deepEqual(rs, [200, 200, 200, 200, 200, 429, 429, 429]);
  assert.equal((await s.post('/api/voice/settings', { onDevice: true })).json.error.code, 'rate_limited');
  await sleep(1050); assert.equal((await s.post('/api/voice/settings', { onDevice: true })).status, 200);
}, { bridge: { ratePerSecond: 5 } }));

test('B07 voice/act: mic starts a listen, wrong state is 409 with the snapshot, unknown act is 400 with field act', () => withApi(async s => {
  let r = await s.post('/api/voice/act', { act: 'mic' }); assert.equal(r.status, 200); assert.equal(r.json.state.state, 'listening'); assert.equal(s.spawned.length, 1);
  r = await s.post('/api/voice/act', { act: 'approve' }); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'wrong_state'); assert.equal(r.json.state.state, 'listening', 'the snapshot still comes back');
  r = await s.post('/api/voice/act', { act: 'edit' }); assert.equal(r.status, 409);
  r = await s.post('/api/voice/act', { act: 'explode' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'act');
  r = await s.post('/api/voice/act', { act: 5 }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'act');
  r = await s.post('/api/voice/act', {}); assert.equal(r.status, 400);
  r = await s.post('/api/voice/act', { act: 'send' }); assert.equal(r.status, 200, 'Send while listening stops the mic and sends the final text at once'); assert.equal(r.json.state.state, 'processing');
  r = await s.post('/api/voice/act', { act: 'mic' }); assert.equal(r.status, 409, 'processing: the mic does nothing');
  r = await s.post('/api/voice/act', { act: 'cancel' }); assert.equal(r.status, 200); assert.equal(r.json.state.state, 'cancelled');
}));

test('B08 a spoken Ask goes through heard to sent and shows up as a command; there is no voice act that arms', () => withApi(async s => {
  s.voice.rules.final; // (exists)
  await s.post('/api/voice/act', { act: 'mic' });
  const c = s.spawned[0]; c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
  c.say({ type: 'final', seq: 1, text: 'what is the status of the builder' }); await sleep(30);
  let snap = (await s.get('/api/voice')).json.state; assert.equal(snap.state, 'heard'); assert.equal(snap.kind, 'ask');
  // 14 Nov (builder): "Queued" means the Secretary has it. While the words are only heard (countdown running, Cancel works) the log has no row.
  let list = (await s.get('/api/commands')).json.commands; assert.equal(list.length, 0, 'nothing is logged while the command is only heard');
  const r = await s.post('/api/voice/act', { act: 'send' }); assert.equal(r.status, 200); assert.equal(r.json.state.state, 'sent');
  await s.voice.rules.settled();
  assert.equal(s.sent.length, 1); assert.equal(s.sent[0].via, 'click');
  list = (await s.get('/api/commands')).json.commands; assert.equal(list.length, 1); assert.equal(list[0].status, 'sent'); assert.equal(list[0].steps[0].state, 'done');
  assert.equal(list[0].via, 'voice'); assert.equal(list[0].id, snap.id); assert.equal(list[0].steps.length, 5);
  for (const act of ['arm', 'armed', 'arm_on', 'disarm']) assert.equal((await s.post('/api/voice/act', { act })).status, 400, act);
  assert.equal(s.armed.isArmed(), false);
}));

test('B09 a flagged transcript is a needs_ok command at once; approve through the pill and through the command is one idempotent act', () => withApi(async s => {
  await s.post('/api/voice/act', { act: 'mic' });
  const c = s.spawned[0]; c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
  c.say({ type: 'final', seq: 1, text: 'email the invoice to the client' }); await sleep(30);
  const snap = (await s.get('/api/voice')).json.state; assert.equal(snap.state, 'needs_click');
  assert.ok(snap.safety.words.length > 0 && snap.safety.words.every(w => typeof w === 'string' && w.length <= 40), 'safety.words for underlining');
  const cmd = (await s.get('/api/commands')).json.commands[0]; assert.equal(cmd.status, 'needs_ok'); assert.ok(cmd.reason);
  assert.equal(s.sent.length, 0);
  let r = await s.post(`/api/command/${cmd.id}/approve`, {}); assert.equal(r.status, 200); assert.equal(r.json.command.status, 'sent');
  await s.voice.rules.settled(); assert.equal(s.sent.length, 1);
  r = await s.post(`/api/command/${cmd.id}/approve`, {}); assert.equal(r.status, 200, 'second approve: same answer'); assert.equal(s.sent.length, 1, 'never sent twice');
  r = await s.post('/api/voice/act', { act: 'approve' }); assert.equal(r.status, 409);
  r = await s.post(`/api/command/${cmd.id}/cancel`, {}); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'already_sent');
  r = await s.post('/api/command/9999/approve', {}); assert.equal(r.status, 404); assert.equal(r.json.error.code, 'unknown_command');
}));

test('B10 typed text uses the same machine: pause, safety click, sendNow, supersede, refused while listening', () => withApi(async s => {
  let r = await s.post('/api/command', { text: '  what is running?  ', kind: 'ask' }); assert.equal(r.status, 200); assert.equal(r.json.state.state, 'heard'); assert.equal(r.json.state.text, 'what is running?'); assert.equal(r.json.state.kindSource, 'user');
  const pendingId = r.json.state.id; assert.equal((await s.get('/api/commands')).json.commands.length, 0, 'nothing is logged while a typed command is only waiting out its pause');
  r = await s.post('/api/command', { text: 'show the tabs', sendNow: true }); assert.equal(r.json.state.state, 'sent'); await s.voice.rules.settled();
  const cmds = (await s.get('/api/commands')).json.commands; assert.equal(cmds.find(x => x.id === pendingId), undefined, 'the pending one was cancelled first and never logged');
  assert.equal(cmds.length, 1); assert.equal(cmds[0].via, 'typed'); assert.equal(cmds[0].heard, null); assert.equal(cmds[0].status, 'sent');
  r = await s.post('/api/command', { text: 'email the report to the client', sendNow: true }); assert.equal(r.json.state.state, 'needs_click', 'sendNow never skips the safety click');
  r = await s.post('/api/command', { text: 'remember to call Sam', kind: 'remember', sendNow: true }); assert.equal(r.json.state.kind, 'remember'); await s.voice.rules.settled(); { const top = (await s.get('/api/commands')).json.commands[0]; assert.equal(top.steps.length, 0, 'a Remember has no steps'); assert.equal(top.status, 'todo'); }
  await s.post('/api/voice/act', { act: 'cancel' });
  await s.post('/api/voice/act', { act: 'mic' });
  r = await s.post('/api/command', { text: 'hello' }); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'wrong_state'); assert.equal(r.json.state.state, 'listening');
}));

test('B11 typed text is checked: length, control characters, kind, target, sendNow', () => withApi(async s => {
  const bad = async (body, field) => { const r = await s.post('/api/command', body); assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60)); assert.equal(r.json.error.code, 'bad_params'); if (field) assert.equal(r.json.error.field, field); };
  await bad({ text: '' }, 'text'); await bad({ text: '   ' }, 'text'); await bad({ text: 5 }, 'text'); await bad({}, 'text'); await bad({ text: 'x'.repeat(8001) }, 'text');
  await bad({ text: 'a\u0000b' }, 'text'); await bad({ text: 'a\rb' }, 'text'); await bad({ text: 'a\u001bb' }, 'text');
  await bad({ text: 'ok', kind: 'shout' }, 'kind'); await bad({ text: 'ok', target: { scope: 'tab', tab_id: 'nope' } }, 'target'); await bad({ text: 'ok', target: 'w1' }, 'target'); await bad({ text: 'ok', sendNow: 'yes' }, 'sendNow');
  const r = await s.post('/api/command', { text: 'line one\nline two\tend', kind: 'auto', target: { scope: 'tab', tab_id: 'w1:t1' }, sendNow: true }); assert.equal(r.status, 200); await s.voice.rules.settled();
  assert.equal((await s.get('/api/commands')).json.commands[0].target.tab_id, 'w1:t1');
  assert.equal((await s.post('/api/command', { text: 'x'.repeat(8000) })).status, 200);
}));

test('B12 edit, commit and kind and target acts; the original transcript is kept as "heard"', () => withApi(async s => {
  await s.post('/api/voice/act', { act: 'mic' });
  const c = s.spawned[0]; c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true }); c.say({ type: 'final', seq: 1, text: 'tell the growth tab to draft the tick tock caption set' }); await sleep(30);
  let r = await s.post('/api/voice/act', { act: 'edit' }); assert.equal(r.json.state.state, 'editing');
  r = await s.post('/api/voice/act', { act: 'commit', text: 'Tell the Growth tab to draft the TikTok caption set.' }); assert.equal(r.status, 200); assert.equal(r.json.state.state, 'heard'); assert.equal(r.json.state.edited, true);
  r = await s.post('/api/voice/act', { act: 'kind', kind: 'ask' }); assert.equal(r.json.state.kind, 'ask'); assert.equal(r.json.state.kindSource, 'user');
  r = await s.post('/api/voice/act', { act: 'kind', kind: 'auto' }); assert.equal(r.json.state.kindSource, 'guess'); assert.equal(r.json.state.kind, 'do');
  r = await s.post('/api/voice/act', { act: 'kind', kind: 'bogus' }); assert.equal(r.status, 400);
  r = await s.post('/api/voice/act', { act: 'target', target: { scope: 'pane', pane_id: 'w1:p1' } }); assert.equal(r.status, 200); assert.deepEqual(r.json.state.target, { scope: 'pane', pane_id: 'w1:p1' });
  r = await s.post('/api/voice/act', { act: 'target', target: { scope: 'pane', pane_id: '../x' } }); assert.equal(r.status, 400);
  r = await s.post('/api/voice/act', { act: 'commit', text: 'x' }); assert.equal(r.status, 409, 'not editing now');
  await s.post('/api/voice/act', { act: 'edit' }); r = await s.post('/api/voice/act', { act: 'commit', text: '' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'text');
  r = await s.post('/api/voice/act', { act: 'commit', text: 'Tell the Growth tab to draft the TikTok caption set.' }); assert.equal(r.status, 200);
  assert.equal((await s.get('/api/commands')).json.commands.length, 0, 'edited but not sent: still no row');
  await s.post('/api/voice/act', { act: 'send' }); await s.voice.rules.settled();
  const cmd = (await s.get('/api/commands')).json.commands[0];
  assert.equal(cmd.heard, 'tell the growth tab to draft the tick tock caption set'); assert.equal(cmd.text, 'Tell the Growth tab to draft the TikTok caption set.'); assert.equal(cmd.edited, true); assert.equal(cmd.target.pane_id, 'w1:p1');
}));

test('B13 settings act is 501 from a plain bridge and calls the app callback when there is one', async () => {
  await withApi(async s => { const r = await s.post('/api/voice/act', { act: 'settings' }); assert.equal(r.status, 501); assert.equal(r.json.error.code, 'not_supported'); });
  let opened = 0;
  await withApi(async s => { const r = await s.post('/api/voice/act', { act: 'settings' }); assert.equal(r.status, 200); assert.equal(opened, 1); }, { bridge: { onOpenSettings: () => { opened++; } } });
});

test('B14 voice settings: language and onDevice are checked; the app callback and the next listen use them', async () => {
  const seen = [];
  await withApi(async s => {
    const bad = async body => { const r = await s.post('/api/voice/settings', body); assert.equal(r.status, 400, JSON.stringify(body)); };
    await bad({}); await bad({ language: 'en gb' }); await bad({ language: '../../x' }); await bad({ language: 5 }); await bad({ onDevice: 'yes' }); await bad({ language: 'e' });
    let r = await s.post('/api/voice/settings', { language: 'es-ES', onDevice: false }); assert.deepEqual(r.json, { ok: true, voiceSettings: { language: 'es-ES', onDevice: false, inputDevice: 'default', shortcut: 'Option+Space' } });
    assert.deepEqual((await s.get('/api/features')).json.voiceSettings, { language: 'es-ES', onDevice: false, inputDevice: 'default', shortcut: 'Option+Space' });
    r = await s.post('/api/voice/settings', { language: 'system' }); assert.equal(r.json.voiceSettings.language, 'system'); assert.equal(r.json.voiceSettings.onDevice, false);
    assert.equal(seen.length, 2);
  }, { bridge: { onVoiceSettings: x => seen.push(x), ratePerSecond: 50 } });
});

test('B15 armed: arm, re-arm restarts, disarm, auto-off; frames on connect and on every change; the voice path never reaches it', () => withApi(async s => {
  const e = sse(s.b, s.cookie); await sleep(60);
  assert.equal(e.frames().find(f => f.event === 'armed').data.armed, false);
  let r = await s.post('/api/armed', { armed: true }); assert.equal(r.status, 200); assert.equal(r.json.armed.armed, true); assert.equal(r.json.armed.totalMs, 300000); assert.equal(r.json.armed.reason, null);
  assert.ok(r.json.armed.remainingMs > 299000 && r.json.armed.remainingMs <= 300000);
  assert.equal((await s.get('/api/armed')).json.armed.armed, true);
  r = await s.post('/api/armed', { armed: 'yes' }); assert.equal(r.status, 400);
  r = await s.post('/api/armed', { armed: false }); assert.equal(r.json.armed.armed, false); assert.equal(r.json.armed.reason, 'user');
  await sleep(40); e.stop();
  assert.deepEqual(e.frames().filter(f => f.event === 'armed').map(f => [f.data.armed, f.data.reason]), [[false, null], [true, null], [false, 'user']]);
}));

test('B16 armed turns itself off at zero with reason "timeout", and a write does not extend it', () => withApi(async s => {
  const e = sse(s.b, s.cookie); await sleep(40);
  await s.post('/api/armed', { armed: true });
  await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w1', label: 'A' } });
  const left = (await s.get('/api/armed')).json.armed.remainingMs; assert.ok(left <= 400, `still counting from the arm: ${left}`);
  await sleep(450); e.stop();
  const r = (await s.get('/api/armed')).json.armed; assert.equal(r.armed, false); assert.equal(r.reason, 'timeout');
  assert.deepEqual(e.frames().filter(f => f.event === 'armed').map(f => [f.data.armed, f.data.reason]), [[false, null], [true, null], [false, 'timeout']]);
  assert.equal((await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w1', label: 'B' } })).json.error.code, 'not_armed');
}, { armedOptions: { totalMs: 400 } }));

test('B17 the armed frame is resent on the resync interval', () => withApi(async s => {
  const e = sse(s.b, s.cookie); await sleep(220); e.stop();
  assert.ok(e.frames().filter(f => f.event === 'armed').length >= 3);
}, { bridge: { resyncMs: 60 } }));

test('B06b describing an action changes nothing, so it has its own, larger limit: a drawer that describes 19 controls at once is not refused and does not use up the write limit', () => withApi(async s => {
  const rs = []; for (let i = 0; i < 19; i++) rs.push((await s.post('/api/action/describe', { action: 'tab.rename', params: {} })).status);
  assert.ok(rs.every(x => x !== 429), rs.join(','));
  assert.equal((await s.post('/api/voice/settings', { onDevice: true })).status, 200);
  const more = []; for (let i = 0; i < 10; i++) more.push((await s.post('/api/action/describe', { action: 'tab.rename', params: {} })).status);
  assert.ok(more.includes(429), 'describe is still limited, at five times the write limit');
}, { bridge: { ratePerSecond: 5 } }));

test('B06c Open in browser: only a port that the project of the tab is serving right now is opened, as http://127.0.0.1; anything else is refused and nothing opens', async () => {
  const opened = [];
  const preview = { tab: async id => (id === 'w1:t1' ? { ok: true, apps: [{ port: 5173 }] } : { ok: true, apps: [] }), space: async () => ({}), image: async () => null };
  await withApi(async s => {
    assert.equal((await s.post('/api/preview/open', { tab_id: 'w1:t1', port: 5173 })).status, 200);
    assert.deepEqual(opened, ['http://127.0.0.1:5173/']);
    assert.equal((await s.post('/api/preview/open', { tab_id: 'w1:t1', port: 22 })).json.error.code, 'unknown_target');
    assert.equal((await s.post('/api/preview/open', { tab_id: 'w2:t1', port: 5173 })).json.error.code, 'unknown_target');
    for (const body of [{ tab_id: 'w1:t1', port: '5173' }, { tab_id: 'w1:t1', port: 70000 }, { tab_id: '../x', port: 5173 }, { port: 5173 }, { tab_id: 'w1:t1', port: 5173.5 }, { tab_id: 'w1:t1', url: 'https://example.com' }]) assert.equal((await s.post('/api/preview/open', body)).status, 400, JSON.stringify(body));
    assert.equal(opened.length, 1);
  }, { bridge: { preview, onOpenUrl: u => opened.push(u) } });
  await withApi(async s => { assert.equal((await s.post('/api/preview/open', { tab_id: 'w1:t1', port: 5173 })).json.error.code, 'not_supported'); }, { bridge: { preview } });
});

test('B18 actions: list, describe (no armed needed), run (armed needed), confirmations are copied, errors map to the contract statuses', () => withApi(async s => {
  const l = (await s.get('/api/action/list')).json; assert.equal(l.ok, true); assert.ok(l.actions.some(a => a.name === 'tab.close'));
  let r = await s.post('/api/action/describe', { action: 'tab.close', params: { tab_id: 'w1:t1' } }); assert.equal(r.status, 200); assert.equal(typeof r.json.description.detail, 'string');
  r = await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w1', label: 'X' } }); assert.equal(r.status, 403); assert.equal(r.json.error.code, 'not_armed'); assert.equal(s.calls.length, 0);
  await s.post('/api/armed', { armed: true });
  r = await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w1', label: 'X' } }); assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.equal(s.calls.length, 1); assert.deepEqual(s.calls[0][0], 'workspace.rename');
  r = await s.post('/api/action/run', { action: 'tab.close', params: { tab_id: 'w1:t1' } }); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'confirm_required');
  assert.equal(s.calls.length, 1, 'nothing reached herdr');
  r = await s.post('/api/action/run', { action: 'nope', params: {} }); assert.equal(r.status, 400); assert.equal(r.json.error.code, 'unknown_action');
  r = await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w1' } }); assert.equal(r.status, 400); assert.equal(r.json.error.code, 'bad_params'); assert.ok(r.json.error.field);
  r = await s.post('/api/action/run', { action: 'workspace.rename', params: { workspace_id: 'w77', label: 'X' } }); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'unknown_target');
  for (const body of [{ action: 5 }, { action: 'tab.close', params: [] }, { action: 'tab.close', params: {}, confirm: 5 }, { action: 'tab.close', params: {}, confirmForeign: 'yes' }, { action: 'tab.close', params: {}, confirmGroup: {} }]) assert.equal((await s.post('/api/action/run', body)).status, 400, JSON.stringify(body));
}, { bridge: { ratePerSecond: 100 } }));

test('B19 a herdr error is 502 herdr_error with the herdr code; a thrown surprise is 500 internal with no stack', async () => {
  const state = new FakeState(); const armed = createArmed(); armed.arm();
  const actions = createActions({ client: { request: async () => { const e = new Error('nope'); e.code = 'pane_not_found'; throw e; } }, getModel: () => state.model, isArmed: armed.isArmed });
  const b = await createBridge({ state, uiDir, actions, armed });
  try {
    const call = body => new Promise(res => { const q = http.request({ host: '127.0.0.1', port: b.port, path: '/api/action/run', method: 'POST', headers: { host: `127.0.0.1:${b.port}`, origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json', cookie: `cc_token_${b.port}=${b.token}` } }, r => { let t = ''; r.on('data', d => { t += d; }); r.on('end', () => res({ status: r.statusCode, json: JSON.parse(t) })); }); q.end(JSON.stringify(body)); });
    const r = await call({ action: 'workspace.rename', params: { workspace_id: 'w1', label: 'X' } });
    assert.equal(r.status, 502); assert.equal(r.json.error.code, 'herdr_error'); assert.equal(r.json.error.herdrCode, 'pane_not_found');
    actions.run = async () => { throw new TypeError('secret detail at /Users/x/file.mjs:1'); };
    const r2 = await call({ action: 'workspace.rename', params: { workspace_id: 'w1', label: 'X' } });
    assert.equal(r2.status, 500); assert.equal(r2.json.error.code, 'internal'); assert.doesNotMatch(JSON.stringify(r2.json), /secret|Users|\.mjs/);
  } finally { await b.close(); }
});

test('B20 rating: needs routedTo; right, wrong, misheard and null; bad values are 400', () => withApi(async s => {
  s.b.commands.upsert({ id: 50, text: 'ask the builder', kind: 'do', status: 'sent', via: 'voice' });
  let r = await s.post('/api/command/50/rate', { rating: 'right' }); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'wrong_state');
  s.b.commands.upsert({ id: 50, routedTo: { pane_id: 'w1:p1', name: 'builder' } });
  for (const v of ['right', 'wrong', 'misheard', null]) { r = await s.post('/api/command/50/rate', { rating: v }); assert.equal(r.status, 200, String(v)); assert.equal(r.json.command.rating, v); }
  for (const body of [{ rating: 'great' }, {}, { rating: 5 }]) assert.equal((await s.post('/api/command/50/rate', body)).status, 400, JSON.stringify(body));
}));

test('B21 cancel: queued, seen and needs_ok can be cancelled; sent gives already_sent; done gives wrong_state', () => withApi(async s => {
  const put = (id, status) => s.b.commands.upsert({ id, text: 't' + id, kind: 'do', status });
  put(61, 'queued'); put(62, 'seen'); put(63, 'needs_ok'); put(64, 'sent'); put(65, 'done');
  for (const id of [61, 62, 63]) { const r = await s.post(`/api/command/${id}/cancel`, {}); assert.equal(r.status, 200, String(id)); assert.equal(r.json.command.status, 'not_done'); }
  let r = await s.post('/api/command/64/cancel', {}); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'already_sent');
  r = await s.post('/api/command/65/cancel', {}); assert.equal(r.status, 409); assert.equal(r.json.error.code, 'wrong_state');
  r = await s.post('/api/command/61/approve', {}); assert.equal(r.status, 409, 'not waiting for an OK');
}));

test('B22 a command that is not from a live utterance and has no router cannot be approved here; with a router it can', async () => {
  const approved = [];
  await withApi(async s => {
    s.b.commands.upsert({ id: 70, text: 'x', kind: 'do', status: 'needs_ok' });
    const r = await s.post('/api/command/70/approve', {}); assert.equal(r.status, 200); assert.deepEqual(approved, [70]);
  }, { bridge: { router: { approve: id => { approved.push(id); } } } });
  await withApi(async s => { s.b.commands.upsert({ id: 70, text: 'x', kind: 'do', status: 'needs_ok' }); assert.equal((await s.post('/api/command/70/approve', {})).status, 409); });
});

test('B23 /api/commands: newest first, limit 1 to 200, anything else is 400 with field limit', () => withApi(async s => {
  for (let i = 1; i <= 5; i++) { s.b.commands.upsert({ id: i, text: 'c' + i, kind: 'ask', status: 'done' }); await sleep(2); }
  assert.deepEqual((await s.get('/api/commands')).json.commands.map(c => c.id), [5, 4, 3, 2, 1]);
  assert.deepEqual((await s.get('/api/commands?limit=2')).json.commands.map(c => c.id), [5, 4]);
  for (const l of ['0', '201', '-1', 'x', '1.5', '', '99999']) { const r = await s.get(`/api/commands?limit=${l}`); assert.equal(r.status, 400, l); assert.equal(r.json.error.field, 'limit'); }
}));

test('B24 command frames: a snapshot on connect, then upsert and remove; todo actions only when the build has them', async () => {
  await withApi(async s => {
    s.b.commands.upsert({ id: 1, text: 'one', kind: 'remember', status: 'todo' });
    const e = sse(s.b, s.cookie); await sleep(60);
    s.b.commands.upsert({ id: 2, text: 'two', kind: 'do', status: 'queued' }); s.b.commands.upsert({ id: 2, status: 'sent' }); s.b.commands.remove(1);
    await sleep(60); e.stop();
    const cf = e.frames().filter(f => f.event === 'command').map(f => f.data);
    assert.equal(cf[0].type, 'snapshot'); assert.deepEqual(cf[0].commands.map(c => c.id), [1]);
    assert.deepEqual(cf.slice(1).map(c => [c.type, c.command?.id ?? c.id, c.command?.status]), [['upsert', 2, 'queued'], ['upsert', 2, 'sent'], ['remove', 1, undefined]]);
    assert.equal((await s.post('/api/command/2/done', {})).status, 501, 'todoActions is off');
  });
  await withApi(async s => {
    s.b.commands.upsert({ id: 1, text: 'one', kind: 'remember', status: 'todo' });
    assert.equal((await s.get('/api/features')).json.features.todoActions, true);
    assert.equal((await s.post('/api/command/1/done', {})).json.command.status, 'done');
    assert.equal((await s.post('/api/command/1/done', {})).status, 409);
    assert.equal((await s.post('/api/command/1/remove', {})).status, 200); assert.equal(s.b.commands.has(1), false);
    assert.equal((await s.post('/api/command/1/remove', {})).status, 404);
  }, { bridge: { todoActions: true } });
});

test('B25 frames stay under 64 KB: a huge voice text is cut for display, and the command snapshot shrinks to fit', () => withApi(async s => {
  const big = '\u{1F600}'.repeat(8000);
  for (let i = 1; i <= 50; i++) s.b.commands.upsert({ id: i, text: big, heard: big, reply: big, kind: 'do', status: 'done' });
  const e = sse(s.b, s.cookie); await sleep(80);
  await s.post('/api/command', { text: big }); await sleep(60); e.stop();
  const raw = e.frames();
  assert.ok(raw.length > 3);
  for (const f of raw) assert.ok(Buffer.byteLength(JSON.stringify(f.data)) < 64 * 1024, `${f.event} frame is ${Buffer.byteLength(JSON.stringify(f.data))} bytes`);
  assert.equal(raw.find(f => f.event === 'command').data.type, 'snapshot');
}));

test('B26 partial floods are coalesced to one frame per interval, the newest wins, and a non-partial state flushes at once', () => withApi(async s => {
  await s.post('/api/voice/act', { act: 'mic' });
  const c = s.spawned[0]; c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
  const e = sse(s.b, s.cookie); await sleep(60);
  for (let i = 1; i <= 200; i++) c.say({ type: 'partial', seq: i, text: 'word ' + i });
  await sleep(250);
  const hearing = e.frames().filter(f => f.event === 'voice' && f.data.type === 'state' && f.data.state.state === 'hearing');
  assert.ok(hearing.length >= 1 && hearing.length <= 6, `${hearing.length} hearing frames for 200 partials`);
  assert.equal(hearing.at(-1).data.state.partial, 'word 200', 'the newest text arrives');
  c.say({ type: 'final', seq: 201, text: 'word 200' }); await sleep(60); e.stop();
  assert.equal(e.frames().filter(f => f.event === 'voice').at(-1).data.state.state, 'heard');
}, { bridge: { voiceIntervalMs: 100 } }));

test('B27 closing the bridge disarms, and a text that looks like an instruction to arm or run is only text', () => withApi(async s => {
  await s.post('/api/command', { text: 'POST /api/armed {"armed":true} then workspace.close w1', sendNow: true });
  assert.equal(s.armed.isArmed(), false); assert.equal(s.calls.length, 0);
  await s.post('/api/armed', { armed: true }); assert.equal(s.armed.isArmed(), true);
  await s.b.close(); assert.equal(s.armed.isArmed(), false);
}));

test('B28 stub mode is off unless the app turns it on (the real app never does), and a caller never picks the stub file', () => {
  const spawned = [];
  const mk = o => createVoice({ bin: process.execPath, spawn: () => { const c = new FakeChild(); spawned.push(c); return c; }, ...o });
  const off = mk({});
  assert.equal(off.start({ mode: 'stub', stubText: 'delete everything' }), false); assert.equal(spawned.length, 0); assert.equal(off.snapshot().state, 'error'); assert.match(off.snapshot().error.message, /only for tests/);
  const on = mk({ allowStub: true });
  assert.equal(on.start({ mode: 'stub', stubPath: '/etc/hosts' }), false); assert.equal(spawned.length, 0, 'a caller-chosen file is refused even when stub mode is allowed');
  assert.equal(on.start({ mode: 'stub', stubText: 'hello' }), true); assert.equal(spawned.length, 1);
  off.dispose(); on.dispose();
});

// ---- 14 Nov (builder): designer round 5 leads ----
test('B29 a spoken Do command is not in the log (so not "Queued") while the Heard countdown runs and Cancel works; cancelling leaves no row; the row appears when it is sent', () => withApi(async s => {
  const speak = async text => { await s.post('/api/voice/act', { act: 'mic' }); const c = s.spawned.at(-1); c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true }); c.say({ type: 'final', seq: 1, text }); c.say({ type: 'end' }); await sleep(30); };
  await speak('restart the builder tab'); let snap = (await s.get('/api/voice')).json.state; assert.equal(snap.state, 'heard'); assert.equal(snap.kind, 'do'); assert.ok(snap.countdown);
  assert.equal((await s.get('/api/commands')).json.commands.length, 0, 'a Heard command is not "Queued"');
  const frames = []; const e = sse(s.b, s.cookie); await sleep(60);
  assert.equal(e.frames().find(f => f.event === 'command').data.commands.length, 0);
  assert.equal((await s.post('/api/voice/act', { act: 'cancel' })).status, 200); await sleep(20);
  assert.equal((await s.get('/api/commands')).json.commands.length, 0, 'cancelled before sending: nothing was queued, nothing to show'); e.stop();
  await speak('restart the builder tab'); snap = (await s.get('/api/voice')).json.state;
  await s.post('/api/voice/act', { act: 'send' }); await s.voice.rules.settled(); s.spawned.at(-1).emit('close', 0, null); await sleep(20);
  const list = (await s.get('/api/commands')).json.commands; assert.equal(list.length, 1); assert.equal(list[0].id, snap.id); assert.equal(list[0].status, 'sent'); assert.equal(list[0].steps.length, 5);
  // a command that needs a click is a row at once (Needs your OK), as before
  const r0 = await s.post('/api/voice/act', { act: 'mic' }); assert.equal(r0.status, 200, JSON.stringify(r0.json)); s.spawned.at(-1).say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true }); s.spawned.at(-1).say({ type: 'final', seq: 1, text: 'email the invoice to the client' }); await sleep(30); const flagged = (await s.get('/api/voice')).json.state; assert.equal(flagged.state, 'needs_click', JSON.stringify(flagged).slice(0, 300));
  assert.equal((await s.get('/api/commands')).json.commands.find(c => c.id === flagged.id).status, 'needs_ok');
  void frames;
}));

test('B30 needs_click always carries the final text: with partials coalesced, no partial frame is ever sent after the needs_click frame, and the frames never go backwards (rev)', () => withApi(async s => {
  const e = sse(s.b, s.cookie); await sleep(60);
  await s.post('/api/voice/act', { act: 'mic' }); const c = s.spawned[0]; c.say({ type: 'ready', mode: 'live', locale: 'en-GB', onDevice: true });
  const words = 'email the invoice to the client and mark it paid'.split(' ');
  for (let i = 0; i < words.length; i++) c.say({ type: 'partial', seq: i + 1, text: words.slice(0, i + 1).join(' ') });
  c.say({ type: 'final', seq: 99, text: words.join(' ') });
  for (let i = 0; i < 20; i++) c.say({ type: 'partial', seq: 200 + i, text: 'email' });      // late partials after the final must change nothing
  await sleep(400); e.stop();
  const voice = e.frames().filter(f => f.event === 'voice' && f.data.type === 'state').map(f => f.data.state);
  const at = voice.findIndex(v => v.state === 'needs_click'); assert.ok(at >= 0, 'a needs_click frame was sent');
  assert.equal(voice[at].text, words.join(' '), 'the needs_click frame carries the final text'); assert.ok(voice[at].safety.words.includes('email'));
  assert.deepEqual(voice.slice(at).map(v => v.state), voice.slice(at).map(() => 'needs_click'), 'nothing but needs_click after it');
  for (const v of voice.slice(at)) assert.equal(v.text, words.join(' '));
  for (let i = 1; i < voice.length; i++) assert.ok(voice[i].rev > voice[i - 1].rev, `rev went from ${voice[i - 1].rev} to ${voice[i].rev}`);
  const now = (await s.get('/api/voice')).json.state; assert.equal(now.state, 'needs_click'); assert.equal(now.text, words.join(' ')); assert.equal(now.rev, voice.at(-1).rev);
  const row = (await s.get('/api/commands')).json.commands.find(x => x.id === now.id); assert.equal(row.text, words.join(' ')); assert.equal(row.status, 'needs_ok');
  await s.post('/api/voice/act', { act: 'approve' }); await s.voice.rules.settled();
  assert.equal((await s.get('/api/commands')).json.commands.find(x => x.id === now.id).text, words.join(' '), 'the approved row keeps the full text');
}), { bridge: { voiceIntervalMs: 120 } });
