// N8: core/ledger.mjs. Only temp files, never the real ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLedger, readLedger, lookup, MAX_LEDGER_BYTES } from '../../core/ledger.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ledger-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('LG01 the usual line: id, routed_to (pane id or name) and chain', () => {
  const m = parseLedger('{"id":12,"routed_to":"w1:p2","chain":["Acme","Growth","growth-writer"]}\n{"id":13,"routed_to":"growth-pm","chain":"secretary > growth-pm"}\n');
  assert.deepEqual(m.get(12), { id: 12, routed_to: { pane_id: 'w1:p2', name: null }, chain: ['Acme', 'Growth', 'growth-writer'] });
  assert.deepEqual(m.get(13), { id: 13, routed_to: { pane_id: null, name: 'growth-pm' }, chain: ['secretary', 'growth-pm'] });
});
test('LG02 other key names and id shapes are accepted; later lines win', () => {
  const m = parseLedger('{"command_id":"#7","to":{"pane_id":"w2:p1","name":"festival-lead"}}\n{"cmd":"8","routedTo":"w2:p2","route":["a","b"]}\n{"id":8,"routed_to":"w2:p3"}\n');
  assert.equal(m.get(7).routed_to.pane_id, 'w2:p1'); assert.equal(m.get(7).routed_to.name, 'festival-lead');
  assert.equal(m.get(8).routed_to.pane_id, 'w2:p3'); assert.deepEqual(m.get(8).chain, []);
});
test('LG03 bad lines are skipped, never thrown on', () => {
  const bad = ['', 'not json', '[1,2]', '{"id":0,"routed_to":"w1:p1"}', '{"id":-3,"routed_to":"w1:p1"}', '{"id":1.5,"routed_to":"w1:p1"}', '{"id":"abc","routed_to":"w1:p1"}', '{"id":2}', '{"id":3,"routed_to":""}', '{"id":4,"routed_to":5}', '{"id":99999999999,"routed_to":"x"}', '{"id":5,"routed_to":{"pane_id":"../etc"}}', '{broken', 'null', '"str"'];
  const m = parseLedger(bad.join('\n') + '\n{"id":9,"routed_to":"ok-name"}');
  assert.deepEqual([...m.keys()], [9]);
  assert.equal(parseLedger(undefined).size, 0); assert.equal(parseLedger(5).size, 0);
});
test('LG04 text in the ledger is data: long names are cut, chain is capped, __proto__ keys do nothing', () => {
  const m = parseLedger(JSON.stringify({ id: 1, routed_to: 'n'.repeat(500), chain: Array.from({ length: 50 }, (_, i) => 'x'.repeat(200) + i) }) + '\n{"__proto__":{"polluted":1},"id":2,"routed_to":"abc"}');
  assert.equal(m.get(1).routed_to.name.length, 80); assert.equal(m.get(1).chain.length, 8); assert.ok(m.get(1).chain.every(x => x.length <= 60));
  assert.equal({}.polluted, undefined); assert.equal(m.get(2).routed_to.name, 'abc');
});
test('LG05 readLedger: a missing file, a directory, and a path that is not a string are empty ledgers; it never writes', () => {
  assert.equal(readLedger(path.join(tmp, 'nope.jsonl')).size, 0); assert.equal(readLedger(tmp).size, 0);
  assert.equal(readLedger(null).size, 0); assert.equal(readLedger('').size, 0);
  const f = path.join(tmp, 'l.jsonl'); fs.writeFileSync(f, '{"id":1,"routed_to":"abc"}\n'); const before = fs.statSync(f);
  assert.equal(readLedger(f).size, 1);
  const after = fs.statSync(f); assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.size, before.size);
});
test('LG06 a huge ledger is read from its tail (the newest lines), the cut line is dropped', () => {
  const f = path.join(tmp, 'big.jsonl');
  const filler = '{"id":1,"routed_to":"old","pad":"' + 'x'.repeat(1000) + '"}\n';
  const n = Math.ceil(MAX_LEDGER_BYTES / filler.length) + 5;
  fs.writeFileSync(f, filler.repeat(n) + '{"id":777,"routed_to":"newest"}\n');
  const m = readLedger(f); assert.equal(m.get(777).routed_to.name, 'newest');
});
test('LG07 lookup turns a name into a pane of the model, and leaves an unknown name as a name', () => {
  const model = fixtureModel();
  const m = parseLedger('{"id":1,"routed_to":"sound-ops"}\n{"id":2,"routed_to":"w1:p2"}\n{"id":3,"routed_to":"someone-else"}\n');
  assert.equal(lookup(m, 1, model).pane_id, 'w2:p2'); assert.equal(lookup(m, 2, model).name, 'growth-writer');
  const u = lookup(m, 3, model); assert.equal(u.pane_id, null); assert.equal(u.name, 'someone-else');
  assert.equal(lookup(m, 4, model), null);
});
import { readLedgerCached } from '../../core/ledger.mjs';
test('LG08 the cached reader parses again only when the file changed', () => {
  const f = path.join(tmp, 'c.jsonl'); fs.writeFileSync(f, '{"id":1,"routed_to":"abc"}\n');
  const a = readLedgerCached(f), b = readLedgerCached(f); assert.equal(a, b, 'same parsed map while the file is unchanged');
  fs.appendFileSync(f, '{"id":2,"routed_to":"def"}\n'); const c = readLedgerCached(f); assert.notEqual(c, a); assert.equal(c.size, 2);
  assert.equal(readLedgerCached(path.join(tmp, 'nope')).size, 0); assert.equal(readLedgerCached(null).size, 0);
});
