import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { startApp } from '../../core/app.mjs';
import { createBridge } from '../../core/server.mjs';
import { createAttachments } from '../../core/attachments.mjs';
import { createPhoneControl } from '../../phone/control.mjs';

const client = { snapshot: async () => ({ workspaces: [], tabs: [], panes: [], agents: [] }), subscribe: async () => ({ close() {} }), request: async () => ({ type: 'ok' }) };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function app(o = {}) {
  const sent = [];
  const a = await startApp({ client, port: 0, immediate: true, blocked: false, onSend: c => sent.push(c), ...o });
  return { a, sent };
}

test('PA01 a plain command from the phone is sent at once, like a typed one', async () => {
  const { a, sent } = await app();
  try {
    assert.deepEqual(a.phoneSubmit('what is the status of the builder'), { ok: true });
    await sleep(30);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, 'what is the status of the builder');
    assert.equal(sent[0].via, 'click');
  } finally { await a.stop(); }
});

test('PA02 a flagged command from the phone is held for a click on the Mac: nothing is sent, and the phone has no call that approves it', async () => {
  const { a, sent } = await app();
  try {
    for (const text of ['Delete the old logs', 'Send an email to Sam about the invoice', 'git push origin main', 'Pay the electricity bill']) {
      a.voice.reset();
      assert.deepEqual(a.phoneSubmit(text), { ok: true }, text);
      await sleep(20);
      assert.equal(a.voice.snapshot().state, 'needs_click', text);
    }
    await sleep(50);
    assert.deepEqual(sent, []);
    const again = a.phoneSubmit('status of the builder');
    assert.equal(again.ok, false);
    assert.match(again.message, /middle of another command/);
    assert.equal(a.voice.snapshot().state, 'needs_click', 'the held command is not replaced by a new one from the phone');
    assert.deepEqual(sent, []);
  } finally { await a.stop(); }
});

test('PA03 a phone command does not take the files waiting on the Mac for the next desktop command', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phone-att-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phone-home-'));
  try {
    const file = path.join(home, 'note.txt'); fs.writeFileSync(file, 'x');
    const attachments = createAttachments({ dir, tempRoots: [] });
    await attachments.addPath(file);
    const { a } = await app({ attachments });
    try {
      a.phoneSubmit('status of the builder'); await sleep(30);
      assert.equal(attachments.list().length, 1);
    } finally { await a.stop(); }
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); }
});

class FakeState extends EventEmitter { model = { workspaces: [] }; connected = true; error = null; }
async function bridge(phone) {
  const b = await createBridge({ state: new FakeState(), uiDir: path.resolve('ui'), session: 'p', ...(phone && { phone }) });
  const call = (method, p, body) => new Promise((res, rej) => {
    const h = { host: `127.0.0.1:${b.port}`, cookie: `cc_token_${b.port}=${b.token}`, ...(method === 'POST' && { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' }) };
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => res({ status: resp.statusCode, json: JSON.parse(t) })); });
    r.on('error', rej); if (body) r.write(JSON.stringify(body)); r.end();
  });
  return { b, call };
}
const NAME = 'mac.tail1234.ts.net';
const control = () => { let on = false; return createPhoneControl({ port: 0, enabled: () => on, setEnabled: v => { on = v; }, tailscale: async () => ({ installed: true, running: true, name: NAME, serving: true, public: false }), gate: { getModel: () => null, commands: { list: () => [], subscribe: () => () => {} }, submit: () => ({ ok: true }) } }); };

test('PA04 desktop API: without the phone part the feature is off and a write is 501', async () => {
  const { b, call } = await bridge(null);
  try {
    assert.equal((await call('GET', '/api/features')).json.features.phone, false);
    assert.deepEqual((await call('GET', '/api/phone')).json, { ok: true, supported: false, enabled: false, running: false, devices: [] });
    assert.equal((await call('POST', '/api/phone', { act: 'on' })).status, 501);
  } finally { await b.close(); }
});

test('PA05 desktop API: on, a code only in the answer to the click that asked for it, remove a phone, off', async () => {
  const phone = control();
  const { b, call } = await bridge(phone);
  try {
    assert.equal((await call('GET', '/api/features')).json.features.phone, true);
    assert.equal((await call('POST', '/api/phone', { act: 'code' })).status, 409);
    const on = (await call('POST', '/api/phone', { act: 'on' })).json;
    assert.equal(on.enabled, true); assert.equal(on.running, true); assert.equal(on.address, `https://${NAME}/`);
    const code = (await call('POST', '/api/phone', { act: 'code' })).json;
    assert.match(code.pairing.code, /^[A-Z2-9]{8}$/);
    const seen = (await call('GET', '/api/phone')).json;
    assert.equal(seen.code.active, true);
    assert.equal(JSON.stringify(seen).includes(code.pairing.code), false);
    assert.equal((await call('POST', '/api/phone', { act: 'cancel' })).json.code.active, false);
    assert.equal((await call('POST', '/api/phone', { act: 'remove', id: 'aaaaaaaaaaaa' })).status, 409);
    assert.equal((await call('POST', '/api/phone', { act: 'remove' })).status, 400);
    assert.equal((await call('POST', '/api/phone', { act: 'funnel' })).status, 400);
    assert.equal((await call('POST', '/api/phone', { act: 'off' })).json.running, false);
  } finally { await b.close(); await phone.stop(); }
});

test('PA06 the desktop page has the Phone drawer and its script; the app starts the door only from the saved setting and never in a smoke run', () => {
  const html = fs.readFileSync('ui/index.html', 'utf8'), main = fs.readFileSync('electron/main.mjs', 'utf8'), js = fs.readFileSync('ui/phone.js', 'utf8');
  assert.match(html, /<details class="phist phone" id="phone" hidden>/);
  assert.match(html, /<script src="\/phone\.js"><\/script>/);
  assert.match(main, /phone = SMOKE \? null : createPhoneControl\(/);
  assert.match(main, /enabled: \(\) => prefs\.get\(\)\.phoneDoor === true/);
  assert.match(main, /phoneDoor: false/);
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|eval\(/);
  assert.doesNotMatch(main + fs.readFileSync('phone/control.mjs', 'utf8') + fs.readFileSync('phone/gate.mjs', 'utf8'), /0\.0\.0\.0|'::'|funnel'/);
});
