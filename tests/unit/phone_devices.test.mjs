import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { createDevices, cleanName, cleanCode, LIMITS, CODE_LENGTH } from '../../phone/devices.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phone-')), 'phone.json');
const clock = (t = 1_700_000_000_000) => ({ now: () => t, add: ms => { t += ms; } });

test('PD01 a code pairs one phone once; the key works; the file holds a hash, never the key or the code', () => {
  const file = tmp(), d = createDevices({ file });
  const { code } = d.newCode();
  assert.match(code, new RegExp(`^[A-Z2-9]{${CODE_LENGTH}}$`));
  const r = d.pair(code.toLowerCase(), '  the user\u0000 phone  ');
  assert.equal(r.ok, true);
  assert.equal(r.name, 'the user phone');
  assert.deepEqual(d.check(r.key), { id: r.id, name: 'the user phone', login: '' });
  assert.equal(d.pair(code, 'second').ok, false);
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.includes(r.key.slice(13)), false);
  assert.equal(raw.includes(code), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(d.list()[0]).sort(), ['createdAt', 'id', 'login', 'name', 'seenAt']);
});

test('PD02 a paired phone survives a restart; a revoked one does not get in again', () => {
  const file = tmp(), a = createDevices({ file });
  const r = a.pair(a.newCode().code, 'iPhone');
  const b = createDevices({ file });
  assert.equal(b.check(r.key)?.id, r.id);
  assert.equal(b.revoke(r.id), true);
  assert.equal(b.revoke(r.id), false);
  assert.equal(b.check(r.key), null);
  assert.equal(createDevices({ file }).check(r.key), null);
});

test('PD03 a code ends after 5 minutes, after 5 wrong tries, and when a new one is made', () => {
  const c = clock(), d = createDevices({ now: c.now });
  const first = d.newCode().code;
  c.add(LIMITS.codeMs + 1);
  assert.deepEqual(d.pair(first, 'x'), { ok: false, why: 'no_code' });
  const second = d.newCode().code;
  for (let i = 0; i < LIMITS.codeTries; i++) assert.equal(d.pair('WRONGCDE', 'x').why, 'wrong');
  assert.deepEqual(d.pair(second, 'x'), { ok: false, why: 'no_code' });
  c.add(61000);
  const third = d.newCode().code, fourth = d.newCode().code;
  assert.equal(d.pair(third, 'x').ok, false);
  assert.equal(d.pair(fourth, 'x').ok, true);
  assert.equal(d.codeStatus().active, false);
});

test('PD04 pairing is rate limited per minute, even with the right code', () => {
  const c = clock(), d = createDevices({ now: c.now });
  for (let i = 0; i < LIMITS.pairPerMinute; i++) d.pair('nope', 'x');
  const code = d.newCode().code;
  assert.deepEqual(d.pair(code, 'x'), { ok: false, why: 'rate' });
  c.add(61000);
  assert.equal(d.pair(code, 'x').ok, true);
});

test('PD05 at most 5 phones; the sixth is refused and its code is still good after one is removed', () => {
  const c = clock(), d = createDevices({ now: c.now });
  for (let i = 0; i < LIMITS.devices; i++) { assert.equal(d.pair(d.newCode().code, `p${i}`).ok, true); c.add(7000); }
  const code = d.newCode().code;
  assert.deepEqual(d.pair(code, 'six'), { ok: false, why: 'full' });
  d.revoke(d.list()[0].id);
  assert.equal(d.pair(code, 'six').ok, true);
});

test('PD06 a damaged or hostile file pairs nobody and does not throw', () => {
  for (const body of ['', '{', '[]', '{"devices":"x"}', '{"devices":[{"id":"../../x","hash":"1"},null,{"id":"aaaaaaaaaaaa","hash":"zz"}]}']) {
    const file = tmp(); fs.writeFileSync(file, body);
    assert.deepEqual(createDevices({ file }).list(), []);
  }
});

test('PD07 property: nothing but the exact key gets in', () => {
  const d = createDevices();
  const r = d.pair(d.newCode().code, 'iPhone');
  fc.assert(fc.property(fc.oneof(fc.string(), fc.anything(), fc.constant(r.key.slice(0, -1) + (r.key.endsWith('0') ? '1' : '0')), fc.constant(`${r.id}.${crypto.randomBytes(32).toString('hex')}`), fc.constant(r.key + ' '), fc.constant(r.key.toUpperCase())), k => k === r.key || d.check(k) === null));
  assert.equal(d.check(r.key)?.id, r.id);
});

test('PD08 property: names and codes are cleaned to safe, bounded text', () => {
  fc.assert(fc.property(fc.anything(), v => { const n = cleanName(v); return n.length > 0 && n.length <= LIMITS.name && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(n); }));
  fc.assert(fc.property(fc.anything(), v => /^[A-Z0-9]{0,32}$/.test(cleanCode(v))));
});

test('PD09 codes do not repeat and use only characters that are hard to misread', () => {
  const d = createDevices(), seen = new Set();
  for (let i = 0; i < 200; i++) { const { code } = d.newCode(); assert.doesNotMatch(code, /[01ILOU]/); seen.add(code); }
  assert.equal(seen.size, 200);
});
