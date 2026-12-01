// LA11/LA12 follow-up (builder): the helper must not outlive its parent. Stub mode only, no microphone.
// The parent is a small node process that starts the helper; the test kills the parent with SIGKILL while a FIFO held by the test keeps the
// helper's stdin open, so only the "parent changed" check can stop it (end of input is covered by LA11 in listen_adversarial).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BIN, ensureBuilt } from '../harness/cc_listen.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 60000 }, fn);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-parent-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const words = n => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

async function startUnderParent({ fifo }) {
  ensureBuilt();
  const wordsFile = path.join(tmp, `words-${Math.random().toString(36).slice(2)}.txt`); fs.writeFileSync(wordsFile, words(3000));
  const parentJs = path.join(tmp, 'parent.mjs');
  fs.writeFileSync(parentJs, `import { spawn } from 'node:child_process';
const c = spawn('sh', ['-c', 'f="$1"; shift; exec "$0" "$@" < "$f"', ${JSON.stringify(BIN)}, ${JSON.stringify(fifo)}, '--stub', ${JSON.stringify(wordsFile)}, '--stub-delay-ms', '50'], { stdio: ['ignore', 'pipe', 'ignore'] });
c.stdout.on('data', () => {});
console.log('CHILD ' + c.pid);
setInterval(() => {}, 1000);
`);
  const parent = spawn(process.execPath, [parentJs], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = await new Promise((res, rej) => { let b = ''; parent.stdout.on('data', d => { b += d; const m = /CHILD (\d+)/.exec(b); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error('no child pid')), 8000); });
  return { parent, pid };
}

t('LP01 killing the parent (SIGKILL) stops the helper within about a second, even though its stdin is still open', async () => {
  const fifo = path.join(tmp, 'in.fifo'); assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  const hold = fs.openSync(fifo, fs.constants.O_RDWR);             // the test keeps the write end open: no end of input for the helper
  let parentProc = null;
  try {
    const { parent, pid } = await startUnderParent({ fifo }); parentProc = parent;
    await sleep(600); assert.ok(alive(pid), 'the helper is running while its parent lives');
    const t0 = Date.now(); parent.kill('SIGKILL');
    while (alive(pid) && Date.now() - t0 < 5000) await sleep(50);
    const took = Date.now() - t0;
    if (alive(pid)) { process.kill(pid, 'SIGKILL'); assert.fail('the helper was still running 5 s after its parent died'); }
    assert.ok(took < 1500, `the helper took ${took} ms to leave after its parent died`);
  } finally { parentProc?.kill('SIGKILL'); fs.closeSync(hold); }
});

t('LP02 an app that closes the helper\'s stdin (end of input) stops it within a second', async () => {
  ensureBuilt();
  const wordsFile = path.join(tmp, 'w2.txt'); fs.writeFileSync(wordsFile, words(3000));
  const p = spawn(BIN, ['--stub', wordsFile, '--stub-delay-ms', '50'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise(r => p.on('exit', r)); let out = ''; p.stdout.on('data', d => { out += d; });
  await sleep(500); const t0 = Date.now(); p.stdin.end();
  const r = await Promise.race([exited, sleep(5000).then(() => 'TIMEOUT')]);
  if (r === 'TIMEOUT') { p.kill('SIGKILL'); assert.fail('still running 5 s after stdin closed'); }
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`); assert.match(out, /"type":"final"/); assert.match(out.trim().split('\n').at(-1), /"type":"end"/);
});

t('LP03 a helper whose reader closed its end of the pipe leaves instead of listening on', async () => {
  ensureBuilt();
  const wordsFile = path.join(tmp, 'w3.txt'); fs.writeFileSync(wordsFile, words(3000));
  const p = spawn(BIN, ['--stub', wordsFile, '--stub-delay-ms', '50'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise(r => p.on('exit', r)); p.stdin.on('error', () => {});
  await new Promise(r => p.stdout.once('data', r)); const t0 = Date.now(); p.stdout.destroy();
  const r = await Promise.race([exited, sleep(5000).then(() => 'TIMEOUT')]);
  if (r === 'TIMEOUT') { p.kill('SIGKILL'); assert.fail('still running 5 s after the reader went away'); }
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});
