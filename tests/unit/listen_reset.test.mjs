// The helper must not overwrite earlier words when the recogniser starts its transcript again after a pause.
// This compiles only the reset-detection block of main.swift with a tiny test program and runs it (skipped when swiftc is not there).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = fs.readFileSync(path.join(root, 'native/cc-listen/main.swift'), 'utf8');
const block = src.slice(src.indexOf('// BEGIN reset-detection'), src.indexOf('// END reset-detection'));
const have = spawnSync('swiftc', ['--version'], { encoding: 'utf8' }).status === 0;

test('RS01 transcriptRestarted: growing and revised transcripts are kept, a restarted one is detected', { skip: !have && 'swiftc is not available', timeout: 120000 }, () => {
  assert.ok(block.includes('func transcriptRestarted'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-reset.'));
  try {
    const W = (...a) => a.map(x => Array.isArray(x) ? `(word: "${x[0]}", at: ${x[1]})` : `(word: "${x}", at: 0.0)`).join(', ');
    const cases = [
      // [name, prev, next, expected]
      ['grows', W('tell', 'the', 'builder'), W('tell', 'the', 'builder', 'to', 'build'), false],
      ['same', W('tell', 'the'), W('tell', 'the'), false],
      ['revised last word', W('tell', 'the', 'build'), W('tell', 'the', 'builder'), false],
      ['revised first word, same length', W('hey', 'the', 'builder'), W('tell', 'the', 'builder'), false],
      ['restart, new words after the old ones', W(['tell', 0.0], ['the', 0.4], ['builder', 0.9]), W(['and', 3.2], ['then', 3.5]), true],
      ['restart, time starts again from zero, fewer words', W('tell', 'the', 'builder', 'to', 'build'), W('and', 'then'), true],
      ['restart that begins with the same word', W('i', 'want', 'the', 'blog', 'post', 'finished'), W('i', 'think'), true],
      ['empty before', '', W('hello'), false],
      ['empty after', W('hello'), '', false],
    ];
    const body = cases.map(([n, p, q, e]) => `check("${n}", transcriptRestarted(prev: [${p}], next: [${q}]), ${e})`).join('\n');
    fs.writeFileSync(path.join(dir, 'main.swift'), `import Foundation\n${block}\nvar bad = 0\nfunc check(_ n: String, _ got: Bool, _ want: Bool) { if got != want { print("FAIL \\(n): got \\(got), want \\(want)"); bad += 1 } }\n${body}\nprint(bad == 0 ? "ALL_OK" : "FAILED")\nexit(bad == 0 ? 0 : 1)\n`);
    const c = spawnSync('swiftc', ['-swift-version', '5', path.join(dir, 'main.swift'), '-o', path.join(dir, 't')], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    const r = spawnSync(path.join(dir, 't'), { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'ALL_OK', r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('RS02 the live loop uses it: a restarted transcript is committed before the new words are shown, and a final does not add the kept words twice', () => {
  assert.match(src, /transcriptRestarted\(prev: segWords, next: words\) \{ committed = join\(committed, segmentText\)/);
  assert.match(src, /hasPrefix\(restartedPart\.lowercased\(\)\)/);
});
