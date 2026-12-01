// tools/test_workflow.mjs must give the heavy lock back on SIGINT, SIGTERM and SIGHUP, must never remove a lock it does not own,
// and must refuse to start on a fresh lock or a STOP file. Runs against a scratch dir (CC_SEC_DIR), never the real lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TOOL = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../tools/test_workflow.mjs');
const busy = os.loadavg()[0] >= 8 && 'machine load is 8 or more, the workflow would refuse to start';
const scratch = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wf.')); fs.mkdirSync(path.join(d, 'state')); return d; };

function launch(sec, args = ['--hold']) {
  const p = spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, CC_SEC_DIR: sec }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  const exited = new Promise(r => p.on('exit', (code, sig) => r({ code, sig, out })));
  const locked = new Promise(r => { const iv = setInterval(() => { if (out.includes('LOCKED') || p.exitCode !== null) { clearInterval(iv); r(); } }, 20); });
  return { p, exited, locked };
}

for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  test(`${sig} releases the heavy lock and exits ${code}`, { skip: busy }, async () => {
    const sec = scratch(); const lock = path.join(sec, 'state/heavy.lock');
    try {
      const w = launch(sec); await w.locked;
      assert.ok(fs.existsSync(lock), 'lock taken');
      assert.match(fs.readFileSync(lock, 'utf8'), /test workflow/);
      w.p.kill(sig);
      const r = await w.exited;
      assert.equal(r.code, code, r.out);
      assert.ok(!fs.existsSync(lock), 'lock released');
    } finally { fs.rmSync(sec, { recursive: true, force: true }); }
  });
}

test('a lock that someone else took over is left alone on exit', { skip: busy }, async () => {
  const sec = scratch(); const lock = path.join(sec, 'state/heavy.lock');
  try {
    const w = launch(sec); await w.locked;
    fs.writeFileSync(lock, 'designer pane (demo run)\n');   // another agent replaced it, as after a stale takeover
    w.p.kill('SIGTERM'); await w.exited;
    assert.equal(fs.readFileSync(lock, 'utf8'), 'designer pane (demo run)\n');
  } finally { fs.rmSync(sec, { recursive: true, force: true }); }
});

test('a fresh lock held by someone else: refuses (exit 3) and leaves it in place', { skip: busy }, async () => {
  const sec = scratch(); const lock = path.join(sec, 'state/heavy.lock');
  try {
    fs.writeFileSync(lock, 'designer pane\n');
    const w = launch(sec); const r = await w.exited;
    assert.equal(r.code, 3); assert.match(r.out, /heavy\.lock held: designer pane/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'designer pane\n');
  } finally { fs.rmSync(sec, { recursive: true, force: true }); }
});

test('a lock older than 30 minutes is taken over, then released', { skip: busy }, async () => {
  const sec = scratch(); const lock = path.join(sec, 'state/heavy.lock');
  try {
    fs.writeFileSync(lock, 'dead run\n'); const old = new Date(Date.now() - 31 * 60 * 1000); fs.utimesSync(lock, old, old);
    const w = launch(sec); await w.locked;
    assert.notEqual(fs.readFileSync(lock, 'utf8'), 'dead run\n');
    w.p.kill('SIGINT'); await w.exited; assert.ok(!fs.existsSync(lock));
  } finally { fs.rmSync(sec, { recursive: true, force: true }); }
});

test('STOP file: refuses (exit 3) and takes no lock', async () => {
  const sec = scratch();
  try {
    fs.writeFileSync(path.join(sec, 'STOP'), '');
    const r = await launch(sec).exited;
    assert.equal(r.code, 3); assert.match(r.out, /STOP file present/);
    assert.ok(!fs.existsSync(path.join(sec, 'state/heavy.lock')));
  } finally { fs.rmSync(sec, { recursive: true, force: true }); }
});
