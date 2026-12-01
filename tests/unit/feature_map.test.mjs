// docs/feature-map.json and tools/feature_map.mjs: the map is sound, the check catches what it must, and proofs run as the map says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMap, proofCommand, AREAS } from '../../tools/feature_map.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'docs/feature-map.json'), 'utf8'));

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fm.'));
  for (const f of ['core/a.mjs', 'core/b.mjs', 'tests/unit/a.test.mjs', 'tests/unit/orphan.test.mjs', 'docs/coverage.json']) fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, 'core/a.mjs'), ''); fs.writeFileSync(path.join(dir, 'core/b.mjs'), '');
  fs.writeFileSync(path.join(dir, 'tests/unit/a.test.mjs'), "test('A01 first', () => {});\n"); fs.writeFileSync(path.join(dir, 'tests/unit/orphan.test.mjs'), '');
  fs.writeFileSync(path.join(dir, 'docs/coverage.json'), JSON.stringify([{ cli: 'x', status: 'exposed', test: 'A01' }]));
  const ok = { herdr_commands: { source: 'docs/coverage.json', proof: { files: ['tests/unit/a.test.mjs'] } }, features: [{ id: 'view.a', area: 'view', name: 'A', reach: 'click', code: ['core/a.mjs', 'core/b.mjs'], proof: [{ kind: 'unit', files: ['tests/unit/a.test.mjs', 'tests/unit/orphan.test.mjs'], ids: ['A01'] }] }] };
  return { dir, ok };
}

test('FM01 the real feature map is sound: every file exists, every cited test id exists, no module or test is left out', () => {
  assert.deepEqual(checkMap(map, root), []);
  assert.ok(map.features.length >= 30);
  for (const area of ['voice', 'routing', 'dispatch', 'reports']) assert.ok(map.features.some(f => f.area === area), `area ${area} has a feature`);
  assert.ok(AREAS.every(a => map.features.some(f => f.area === a)), 'every area has at least one feature');
});
test('FM02 the check reports each kind of hole: missing file, unknown test id, orphan test, module without a feature, empty proof, wrong area', () => {
  const { dir, ok } = scratch();
  try {
    assert.deepEqual(checkMap(ok, dir), []);
    const bad = structuredClone(ok);
    bad.features[0].code = ['core/a.mjs', 'core/missing.mjs'];
    bad.features[0].proof = [{ kind: 'unit', files: ['tests/unit/a.test.mjs'], ids: ['A01', 'Z99'] }];
    const p = checkMap(bad, dir).join('\n');
    assert.match(p, /core\/missing\.mjs does not exist/); assert.match(p, /no test named Z99/);
    assert.match(p, /module core\/b\.mjs belongs to no feature/); assert.match(p, /test tests\/unit\/orphan\.test\.mjs proves no feature/);
    const empty = structuredClone(ok); empty.features[0].proof = []; empty.features[0].area = 'voice';
    const q = checkMap(empty, dir).join('\n'); assert.match(q, /no proof/); assert.match(q, /area must be/);
    const noCov = structuredClone(ok); noCov.herdr_commands.source = 'elsewhere.json'; assert.match(checkMap(noCov, dir).join('\n'), /herdr_commands must point at docs\/coverage\.json/);
    fs.writeFileSync(path.join(dir, 'docs/coverage.json'), JSON.stringify([{ cli: 'x', status: 'exposed', test: '' }]));
    assert.match(checkMap(ok, dir).join('\n'), /exposed with no test/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('FM03 a proof becomes a node --test run narrowed to its ids; isolated proofs set the isolation switch and are heavy; commands run in a shell', () => {
  const u = proofCommand({ kind: 'unit', files: ['tests/unit/a.test.mjs'], ids: ['P01', 'P02'] });
  assert.equal(u.heavy, false); assert.ok(u.args.includes('--test-name-pattern=^(P01|P02)\\b')); assert.equal(u.args.at(-1), 'tests/unit/a.test.mjs');
  const i = proofCommand({ kind: 'isolated', files: ['tests/isolated/x.test.mjs'] });
  assert.equal(i.heavy, true); assert.equal(i.env.HERDR_TEST_ISOLATED, '1'); assert.ok(i.args.includes('--test-concurrency=1'));
  const c = proofCommand({ kind: 'command', cmd: 'npm run lint', heavy: true });
  assert.deepEqual([c.cmd, c.args, c.heavy], ['/bin/sh', ['-c', 'npm run lint'], true]);
});
test('FM04 npm test runs the static feature map check', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /featuremap/); assert.equal(pkg.scripts.featuremap, 'node tools/feature_map.mjs');
});
