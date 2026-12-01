// The bridge parts added for the welcome tour and the Ghostty launch: /api/launch, /api/launch/ghostty, /api/prefs,
// /api/voice/auth and the voice "permission" act. Plus source checks on the two new page scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }

function call(b, method, p, body, { origin = true, token = true } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { ...(data !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...(origin && method === 'POST' && { origin: `http://127.0.0.1:${b.port}` }), ...(token && { 'x-cc-token': b.token }) };
    const url = method === 'GET' && token ? `${p}${p.includes('?') ? '&' : '?'}t=${b.token}` : p;
    const req = http.request({ host: '127.0.0.1', port: b.port, path: url, method, headers }, res => { let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* not json */ } resolve({ status: res.statusCode, json: j }); }); });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
}
const mk = async (o = {}) => createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), ...o });

test('LP01 /api/launch tells the page how the app got its session, and what a no-launcher build says', async () => {
  const none = await mk();
  try { const r = await call(none, 'GET', '/api/launch'); assert.equal(r.json.launch.mode, 'none'); } finally { await none.close(); }
  const b = await mk({ launch: { info: () => ({ mode: 'attached', session: 'default', ghostty: true, ghosttyOpened: true }), openCurrent: () => ({ mode: 'attached', session: 'default', ghosttyOpened: true }) } });
  try {
    assert.equal((await call(b, 'GET', '/api/launch')).json.launch.session, 'default');
    const open = await call(b, 'POST', '/api/launch/ghostty', {});
    assert.equal(open.status, 200); assert.equal(open.json.launch.ghosttyOpened, true);
    assert.equal((await call(b, 'GET', '/api/launch/ghostty')).status, 405);                       // GET-only is refused: opening a window is a write
    assert.equal((await call(b, 'POST', '/api/launch/ghostty', {}, { origin: false })).status, 403);   // no Origin, no go
    assert.equal((await call(b, 'POST', '/api/launch/ghostty', {}, { token: false })).status, 401);
  } finally { await b.close(); }
});

test('LP02 opening Ghostty without a launcher, or when the launcher refuses, is a plain error', async () => {
  const none = await mk();
  try { const r = await call(none, 'POST', '/api/launch/ghostty', {}); assert.equal(r.json.ok, false); assert.notEqual(r.status, 200); } finally { await none.close(); }
  const b = await mk({ launch: { info: () => ({}), openCurrent: () => { throw new Error('Ghostty is not installed in /Applications.'); } } });
  try { const r = await call(b, 'POST', '/api/launch/ghostty', {}); assert.equal(r.json.ok, false); assert.match(r.json.error.message, /Ghostty/); } finally { await b.close(); }
});

test('LP03 /api/prefs reads and writes only the welcomeSeen flag, and only as a boolean', async () => {
  let saved = { welcomeSeen: false };
  const b = await mk({ prefs: { get: () => saved, set: p => { saved = { ...saved, ...p }; return saved; } } });
  try {
    assert.equal((await call(b, 'GET', '/api/prefs')).json.prefs.welcomeSeen, false);
    assert.equal((await call(b, 'POST', '/api/prefs', { welcomeSeen: true })).json.prefs.welcomeSeen, true);
    assert.equal(saved.welcomeSeen, true);
    const bad = await call(b, 'POST', '/api/prefs', { welcomeSeen: 'yes' }); assert.equal(bad.json.ok, false);
    await call(b, 'POST', '/api/prefs', { evil: 1, welcomeSeen: false }); assert.deepEqual(Object.keys(saved), ['welcomeSeen']);
  } finally { await b.close(); }
  const none = await mk();
  try { assert.equal((await call(none, 'GET', '/api/prefs')).json.prefs.welcomeSeen, true, 'a build without prefs never shows the tour'); } finally { await none.close(); }
});

test('LP04 /api/voice/auth reports the permission state; the permission act goes to requestPermission', async () => {
  const calls = [];
  const voice = {
    subscribe: () => () => {}, snapshot: () => ({ state: 'idle', rev: 1 }), dispose() {},
    authStatus: async () => ({ speech: 'notDetermined', microphone: 'authorized' }),
    requestPermission: async () => { calls.push('ask'); return { speech: 'authorized', microphone: 'authorized' }; },
  };
  const b = await mk({ voice });
  try {
    assert.equal((await call(b, 'GET', '/api/voice/auth')).json.auth.speech, 'notDetermined');
    const r = await call(b, 'POST', '/api/voice/act', { act: 'permission' });
    assert.equal(r.status, 200); assert.equal(r.json.auth.speech, 'authorized'); assert.deepEqual(calls, ['ask']);
    assert.equal((await call(b, 'POST', '/api/voice/act', { act: 'permission' }, { origin: false })).status, 403);
    assert.deepEqual(calls, ['ask'], 'a request without the page origin never reaches the prompt');
  } finally { await b.close(); }
});

test('LP05 the new page scripts: no innerHTML, no eval, every id they ask for exists, and the server serves them', async () => {
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const have = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  for (const f of ['welcome.js', 'spaces.js', 'notify.js', 'sendto.js', 'phone.js', 'waiting.js', 'selection.js', 'preview.js', 'vtodo.js', 'attach.js', 'audio.js', 'map.js', 'tips.js']) {
    const js = fs.readFileSync(path.join(root, 'ui', f), 'utf8');
    assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function|document\.write/, f);
    for (const m of js.matchAll(/(?:\$|getElementById)\(\s*'([a-z0-9-]+)'\s*\)/g)) assert.ok(have.has(m[1]), `${f} wants #${m[1]}`);
  }
  const b = await mk();
  try { for (const f of ['welcome.js', 'spaces.js', 'notify.js', 'sendto.js', 'phone.js', 'waiting.js', 'selection.js', 'preview.js', 'vtodo.js', 'attach.js', 'audio.js', 'map.js', 'tips.js']) { const r = await call(b, 'GET', `/${f}`); assert.equal(r.status, 200, f); } } finally { await b.close(); }
});

test('LP06 /api/notify reads and writes the four switches only, and the test route needs a notifier', async () => {
  let s = { commands: true, blocked: true, finished: false, problems: true }; let shown = 0;
  const b = await mk({ notify: { supported: true, get: () => s, set: p => { s = { ...s, ...p }; return s; }, test: () => { shown++; return true; } } });
  try {
    assert.equal((await call(b, 'GET', '/api/notify')).json.notify.settings.finished, false);
    assert.equal((await call(b, 'POST', '/api/notify', { finished: true, evil: 1 })).json.notify.settings.finished, true);
    assert.equal((await call(b, 'POST', '/api/notify', { blocked: 'no' })).json.ok, false);
    assert.equal((await call(b, 'POST', '/api/notify/test', {})).json.shown, true); assert.equal(shown, 1);
    assert.equal((await call(b, 'POST', '/api/notify/test', {}, { origin: false })).status, 403); assert.equal(shown, 1);
  } finally { await b.close(); }
  const none = await mk();
  try { assert.equal((await call(none, 'GET', '/api/notify')).json.notify.supported, false); assert.equal((await call(none, 'POST', '/api/notify/test', {})).json.ok, false); } finally { await none.close(); }
});

test('LP-DISPATCH /api/dispatch says whether prompts are sent and whether the target agent exists; /api/prefs takes sendTo as a short plain string', async () => {
  const state = new FakeState(); state.model = { counts: {}, workspaces: [{ id: 'w1', label: 'Secretary', tabs: [{ id: 'w1:t1', label: 'Spaces Orchestrator', panes: [{ id: 'w1:p9', name: 'spaces-orchestrator', agent: 'claude', status: 'idle' }] }] }] };
  let saved = { welcomeSeen: true, sendTo: 'spaces-orchestrator' };
  const b = await mk({ state, router: {}, dispatchTarget: () => saved.sendTo, prefs: { get: () => saved, set: p => { saved = { ...saved, ...p }; return saved; } } });
  try {
    let r = await call(b, 'GET', '/api/dispatch'); assert.deepEqual([r.json.enabled, r.json.target, r.json.found], [true, 'spaces-orchestrator', true]);
    r = await call(b, 'POST', '/api/prefs', { sendTo: '  nobody-here ' }); assert.equal(r.json.ok, true); assert.equal(saved.sendTo, 'nobody-here');
    r = await call(b, 'GET', '/api/dispatch'); assert.deepEqual([r.json.enabled, r.json.found], [true, false]);
    r = await call(b, 'POST', '/api/prefs', { sendTo: 'w1:p9' }); r = await call(b, 'GET', '/api/dispatch'); assert.equal(r.json.found, true, 'a pane id works as well as a name');
    for (const bad of ['', '   ', 5, null, 'x'.repeat(81), 'a\nb', 'a\u202eb']) { const x = await call(b, 'POST', '/api/prefs', { sendTo: bad }); assert.equal(x.json.ok, false, JSON.stringify(bad)); }
    assert.equal(saved.sendTo, 'w1:p9');
  } finally { await b.close(); }
  const off = await mk();
  try { const r = await call(off, 'GET', '/api/dispatch'); assert.deepEqual([r.json.enabled, r.json.target, r.json.found], [false, null, null]); } finally { await off.close(); }
});
