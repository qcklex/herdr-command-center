// Tester (cc-tester): the helper's new "do not outlive the app" rules (parent gone, end of input, reader gone) attacked from the other side:
// it must leave when it should (clean parent exit, stdin already closed) and must NOT leave when it should not (parent only suspended).
// Real native/cc-listen, stub mode only (--stub). Never --request-auth, never live mic, never --file. A guard refuses any other mode.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BIN, ensureBuilt } from '../harness/cc_listen.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 90000 }, fn);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lpa-'));
const started = new Set();
after(() => { for (const pid of started) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } fs.rmSync(tmp, { recursive: true, force: true }); });
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const words = n => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const wordsFile = name => { const f = path.join(tmp, name); fs.writeFileSync(f, words(4000)); return f; };
/** The only ways the helper may be started here. */
const stubArgs = (file, delay = 50) => { assert.ok(!/--request-auth|--file|--live|--auth-status/.test([file, delay].join(' '))); return ['--stub', file, '--stub-delay-ms', String(delay)]; };

async function underParent({ fifo, exitAfterMs = null, name }) {
  const parentJs = path.join(tmp, `parent-${name}.mjs`);
  fs.writeFileSync(parentJs, `import { spawn } from 'node:child_process';
const c = spawn('sh', ['-c', 'f="$1"; shift; exec "$0" "$@" < "$f"', ${JSON.stringify(BIN)}, ${JSON.stringify(fifo)}, ...${JSON.stringify(stubArgs(wordsFile(`w-${name}.txt`)))}], { stdio: ['ignore', 'pipe', 'ignore'] });
c.stdout.on('data', () => {});
console.log('CHILD ' + c.pid);
${exitAfterMs === null ? 'setInterval(() => {}, 1000);' : `setTimeout(() => process.exit(0), ${exitAfterMs});`}
`);
  const parent = spawn(process.execPath, [parentJs], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = await new Promise((res, rej) => { let b = ''; parent.stdout.on('data', d => { b += d; const m = /CHILD (\d+)/.exec(b); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error('no child pid')), 8000); });
  started.add(pid);
  return { parent, pid };
}
const fifoWithWriter = name => { const fifo = path.join(tmp, `${name}.fifo`); assert.equal(spawnSync('mkfifo', [fifo]).status, 0); return { fifo, hold: fs.openSync(fifo, fs.constants.O_RDWR) }; };
async function waitGone(pid, ms = 5000) { const t0 = Date.now(); while (alive(pid) && Date.now() - t0 < ms) await sleep(50); return Date.now() - t0; }

t('LA-P01 a parent that exits normally (not killed) also takes the helper with it, within about a second, while a FIFO keeps the helper\'s stdin open', async () => {
  ensureBuilt(); const { fifo, hold } = fifoWithWriter('p01');
  try {
    const { parent, pid } = await underParent({ fifo, exitAfterMs: 1200, name: 'p01' });
    assert.ok(alive(pid), 'the helper started');
    await new Promise(r => parent.once('exit', r)); const t0 = Date.now();
    const took = await waitGone(pid);
    if (alive(pid)) { process.kill(pid, 'SIGKILL'); assert.fail('the helper outlived a parent that exited normally'); }
    assert.ok(took < 1500, `the helper took ${took} ms after its parent exited (started ${t0})`);
  } finally { fs.closeSync(hold); }
});

t('LA-P02 a parent that is only suspended (SIGSTOP) does not make the helper leave; it goes on after SIGCONT, and leaves when the parent is killed afterwards', async () => {
  ensureBuilt(); const { fifo, hold } = fifoWithWriter('p02');
  let parentProc = null;
  try {
    const { parent, pid } = await underParent({ fifo, name: 'p02' }); parentProc = parent;
    await sleep(400); assert.ok(alive(pid));
    parent.kill('SIGSTOP'); await sleep(1800);
    assert.ok(alive(pid), 'the helper left because its parent was merely suspended (a false "parent gone")');
    parent.kill('SIGCONT'); await sleep(600); assert.ok(alive(pid));
    parent.kill('SIGKILL'); const took = await waitGone(pid);
    if (alive(pid)) { process.kill(pid, 'SIGKILL'); assert.fail('the helper outlived its parent after SIGCONT'); }
    assert.ok(took < 1500, `${took} ms`);
  } finally { parentProc?.kill('SIGCONT'); parentProc?.kill('SIGKILL'); fs.closeSync(hold); }
});

t('LA-P03 a helper started with its stdin already at end of input (/dev/null) ends by itself within 2 s with an "end" line and exit code 0 or a clean stop, and does not hang or crash', async () => {
  ensureBuilt();
  const p = spawn(BIN, stubArgs(wordsFile('w03.txt'), 200), { stdio: ['ignore', 'pipe', 'ignore'] }); started.add(p.pid);
  const exited = new Promise(r => p.on('exit', (code, sig) => r({ code, sig }))); let out = ''; p.stdout.on('data', d => { out += d; });
  const r = await Promise.race([exited, sleep(4000).then(() => 'TIMEOUT')]);
  if (r === 'TIMEOUT') { p.kill('SIGKILL'); assert.fail('a helper with no stdin kept running for 4 s'); }
  assert.equal(r.sig, null, `killed by ${r.sig}`); assert.ok([0, 1, 2].includes(r.code), `exit code ${r.code}`);
  assert.match(out.trim().split('\n').at(-1), /"type":"end"/, 'no end line');
  for (const line of out.trim().split('\n')) assert.doesNotThrow(() => JSON.parse(line), `a line that is not JSON: ${line.slice(0, 80)}`);
});

t('LA-P04 forty helpers started and stopped in a burst (stdin closed at random moments, readers destroyed, parents killed) leave no helper running 3 s later', async () => {
  ensureBuilt(); const pids = [];
  for (let i = 0; i < 40; i++) {
    const p = spawn(BIN, stubArgs(wordsFile(`w04-${i % 4}.txt`), 30), { stdio: ['pipe', 'pipe', 'ignore'] }); pids.push(p.pid); started.add(p.pid);
    p.stdin.on('error', () => {}); p.stdout.on('data', () => {}); p.stdout.on('error', () => {});
    const how = i % 4;
    setTimeout(() => { try { if (how === 0) p.stdin.end(); else if (how === 1) p.stdout.destroy(); else if (how === 2) p.stdin.write('stop\n'); else p.stdin.destroy(); } catch { /* gone */ } }, 20 + (i * 7) % 150);
  }
  await sleep(3500);
  const left = pids.filter(alive);
  for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  assert.deepEqual(left, [], `${left.length} of 40 helpers were still running 3.5 s later`);
});

t('LA-P05 the helper never reads a word from stdin that is not its own protocol: junk, huge lines, binary, a line without a newline and 5 MB of text on stdin do not crash it, do not change what it recognises, and "stop" still stops it', async () => {
  ensureBuilt();
  const p = spawn(BIN, stubArgs(wordsFile('w05.txt'), 40), { stdio: ['pipe', 'pipe', 'ignore'] }); started.add(p.pid);
  const exited = new Promise(r => p.on('exit', (code, sig) => r({ code, sig }))); let out = ''; p.stdout.on('data', d => { out += d; }); p.stdin.on('error', () => {});
  await sleep(150);
  for (const junk of ['\u0000\u0001\u0002\n', '{"type":"start","mode":"live"}\n', '--request-auth\n', 'x'.repeat(5_000_000) + '\n', 'no newline at all', '\n\n\n', '{"type":', 'ÿþ\n']) { try { p.stdin.write(junk); } catch { /* ignore */ } }
  await sleep(300);
  assert.ok(alive(p.pid), 'junk on stdin ended the helper'); assert.ok(!/"mode":"live"/.test(out), 'stdin switched the helper to live mode');
  p.stdin.write('\nstop\n');
  const r = await Promise.race([exited, sleep(5000).then(() => 'TIMEOUT')]);
  if (r === 'TIMEOUT') { p.kill('SIGKILL'); assert.fail('"stop" did not stop it after junk'); }
  assert.equal(r.sig, null, `crashed with ${r.sig}`);
});
