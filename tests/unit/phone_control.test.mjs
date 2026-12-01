import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fc from 'fast-check';
import { createPhoneControl } from '../../phone/control.mjs';
import { createTailscaleReader, nameOf, serveOf } from '../../phone/tailscale.mjs';

const NAME = 'mac.tail1234.ts.net';
const serveJson = (port, funnel = false) => ({ TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } }, ...(funnel && { AllowFunnel: { [`${NAME}:443`]: true } }) });
const get = (port, host) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: '/api/session', headers: { host, 'tailscale-user-login': 'alex@example.com' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject); });

function control(o = {}) {
  let on = o.on ?? false, ts = o.ts ?? { installed: true, running: true, name: NAME, serving: true, public: false };
  const c = createPhoneControl({
    port: 0, enabled: () => on, setEnabled: v => { on = v; }, tailscale: async () => ts, refreshMs: 0,
    gate: { getModel: () => ({ workspaces: [] }), commands: { list: () => [], subscribe: () => () => {} }, submit: () => ({ ok: true }) },
  });
  return { c, setTs: v => { ts = v; }, isOn: () => on };
}

test('PC01 off by default: nothing listens, no address, no code can be made', async () => {
  const { c } = control();
  await c.start();
  const i = await c.info();
  assert.equal(i.enabled, false); assert.equal(i.running, false);
  assert.deepEqual(await c.newCode(), { ok: false, message: 'Turn the phone door on first.' });
  await c.stop();
});

test('PC02 turned on: the door runs, the address is the Tailscale name over https, the setting is kept; off closes it and ends the code', async () => {
  const { c, isOn } = control();
  const i = await c.turn(true);
  assert.equal(isOn(), true); assert.equal(i.running, true);
  assert.equal(i.address, `https://${NAME}/`);
  assert.match(i.setup, /^tailscale serve --bg --https=443 http:\/\/127\.0\.0\.1:\d+$/);
  assert.doesNotMatch(i.setup, /funnel/i);
  const code = await c.newCode();
  assert.equal(code.ok, true);
  assert.equal((await c.info()).code.active, true);
  const off = await c.turn(false);
  assert.equal(isOn(), false); assert.equal(off.running, false); assert.equal(off.code.active, false);
  await c.stop();
});

test('PC03 the Tailscale name is answered only while Tailscale forwards to the door and Funnel is off', async () => {
  const t = control({ on: true, ts: { installed: true, running: true, name: NAME, serving: false, public: false } });
  await t.c.start();
  const src = fs.readFileSync(new URL('../../phone/control.mjs', import.meta.url), 'utf8');
  assert.match(src, /hosts: \(\) => \(ts\.name && ts\.serving && !ts\.public \? \[ts\.name\] : \[\]\)/);
  assert.equal((await t.c.info()).address, null);
  t.setTs({ installed: true, running: true, name: NAME, serving: true, public: true });
  assert.equal((await t.c.info()).address, null);
  assert.deepEqual(await t.c.newCode(), { ok: false, message: 'Tailscale Funnel is on for the phone door, which makes it public. Turn Funnel off first.' });
  await t.c.stop();
});

test('PC04 a real door: the Tailscale name gets 403 until Tailscale forwards to it, 200 after, 403 again with Funnel on', async () => {
  let ts = { installed: true, running: true, name: NAME, serving: false, public: false }, on = true;
  const probe = http.createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
  const c = createPhoneControl({ port, enabled: () => on, setEnabled: v => { on = v; }, tailscale: async () => ts, refreshMs: 0, gate: { getModel: () => null, commands: { list: () => [], subscribe: () => () => {} }, submit: () => ({ ok: true }) } });
  await c.start();
  await c.info();
  assert.equal(await get(port, NAME), 403);
  ts = { ...ts, serving: true }; await c.info();
  assert.equal(await get(port, NAME), 200);
  ts = { ...ts, public: true }; await c.info();
  assert.equal(await get(port, NAME), 403);
  const second = createPhoneControl({ port, enabled: () => true, tailscale: async () => ts, gate: { getModel: () => null, commands: { list: () => [], subscribe: () => () => {} }, submit: () => ({ ok: true }) } });
  await second.start();
  assert.equal((await second.info()).problem, `Port ${port} on this Mac is in use by something else.`);
  await second.stop(); await c.stop();
});

test('PT01 the reader runs only two read-only Tailscale calls and reads name, running, serving and Funnel from them', async () => {
  const calls = [];
  const exec = (bin, args, _o, cb) => { calls.push([bin, ...args].join(' ')); cb(null, JSON.stringify(args[0] === 'status' ? { BackendState: 'Running', CertDomains: [NAME], Self: { DNSName: `${NAME}.` } } : serveJson(47650))); };
  const read = createTailscaleReader({ port: 47650, bins: ['/x/tailscale'], exec, exists: () => true });
  assert.deepEqual(await read(), { installed: true, running: true, name: NAME, https: true, serving: true, public: false });
  assert.deepEqual(calls, ['/x/tailscale status --json', '/x/tailscale serve status --json']);
  const src = fs.readFileSync(new URL('../../phone/tailscale.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/read\(bin, (\[[^\]]+\])\)/g)].map(m => m[1]), ["['status', '--json']", "['serve', 'status', '--json']"]);
  assert.doesNotMatch(src, /'funnel'|'up'|'set'|'--bg'|shell: true|execSync|spawn/);
});

test('PT02 not installed, not running, a hung or failing call, and bad output all read as "not reachable", never a throw', async () => {
  const none = { installed: false, running: false, name: null, https: false, serving: false, public: false };
  assert.deepEqual(await createTailscaleReader({ port: 1, exists: () => false })(), none);
  for (const exec of [(_b, _a, _o, cb) => cb(new Error('timeout')), (_b, _a, _o, cb) => cb(null, 'not json'), (_b, _a, _o, cb) => cb(null, '{"BackendState":"Stopped"}'), () => { throw new Error('spawn failed'); }, (_b, _a, _o, cb) => cb(null, JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'evil.example.' } }))]) {
    const r = await createTailscaleReader({ port: 1, bins: ['/x'], exec, exists: () => true })();
    assert.equal(r.name, null); assert.equal(r.serving, false);
  }
});

test('PT03 serving means: this name on 443 is proxied to exactly the door port; Funnel on that name is reported', () => {
  assert.deepEqual(serveOf(serveJson(47650), NAME, 47650), { serving: true, public: false });
  assert.deepEqual(serveOf(serveJson(47650, true), NAME, 47650), { serving: true, public: true });
  assert.deepEqual(serveOf(serveJson(8080), NAME, 47650), { serving: false, public: false });
  assert.deepEqual(serveOf(serveJson(47650), 'other.tail1234.ts.net', 47650), { serving: false, public: false });
  fc.assert(fc.property(fc.anything(), fc.anything(), (j, n) => { const r = serveOf(j, typeof n === 'string' ? n : null, 47650); return r.serving === false && r.public === false; }));
});

test('PT04 property: only a ts.net name is ever accepted as this Mac\'s name', () => {
  assert.equal(nameOf('Mac.Tail1234.ts.net.'), NAME);
  for (const bad of ['ts.net', 'evil.example', 'mac.ts.net.evil.example', 'mac .ts.net', 'mac.ts.net:443', 'mac/.ts.net', '', null, 7]) assert.equal(nameOf(bad), null, String(bad));
  fc.assert(fc.property(fc.anything(), v => { const n = nameOf(v); return n === null || /^[a-z0-9.-]+\.ts\.net$/.test(n); }));
});
