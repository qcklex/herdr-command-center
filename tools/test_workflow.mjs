import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createGate } from './heavy_gate.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const gate = createGate({ label: 'herdr-command-center test workflow' });
const withIsolated = !process.argv.includes('--unit-only');
const hold = process.argv.includes('--hold');

if (gate.stopped()) { console.log('STOP file present; not running.'); process.exit(3); }
let child = null;
gate.installHandlers(() => child?.kill('SIGTERM'));

if (withIsolated || hold) {
  const why = gate.refusal();
  if (why) { console.log(why); process.exit(3); }
  gate.take();
}
if (hold) { console.log('LOCKED'); setInterval(() => {}, 1000); }
else await main();

async function main() {
  let status = 0;
  const run = (label, args, env = {}) => new Promise(resolve => {
    child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; process.stdout.write(d); });
    child.stderr.on('data', d => process.stderr.write(d));
    child.on('close', code => {
      child = null;
      const pass = +(out.match(/^# pass (\d+)/m)?.[1] ?? 0), fail = +(out.match(/^# fail (\d+)/m)?.[1] ?? 0), skip = +(out.match(/^# skipped (\d+)/m)?.[1] ?? 0), todo = +(out.match(/^# todo (\d+)/m)?.[1] ?? 0);
      if (code !== 0 || fail) status = 1;
      resolve(`| ${label} | ${fail ? 'FAIL' : pass ? 'PASS' : 'SKIP'} | ${pass} passed, ${fail} failed, ${skip} skipped${todo ? `, ${todo} known bugs (todo)` : ''} |`);
    });
  });
  const rows = [await run('Unit (fake socket server)', ['tests/unit/*.test.mjs'])];
  if (withIsolated) rows.push(await run('Isolated herdr (wire, board, actions, resilience, Electron)', ['--test-concurrency=1', 'tests/isolated/*.test.mjs'], { HERDR_TEST_ISOLATED: '1' }));
  const herdr = spawnSync('herdr', ['--version'], { encoding: 'utf8' }).stdout.trim();
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() || 'uncommitted';
  const stamp = new Date().toLocaleString('sv').slice(0, 16);
  const block = `\n## ${stamp} — ${herdr}, node ${process.version}, load ${os.loadavg()[0].toFixed(1)}, ${head}\n\n| Suite | Result | Detail |\n|---|---|---|\n${rows.join('\n')}\n`;
  const file = path.join(ROOT, 'docs/TEST-RESULTS.md');
  if (!fs.existsSync(file)) fs.writeFileSync(file, '# Test results\n\nNewest run last. Isolated tests use a throwaway herdr; the live session is never touched.\n');
  fs.appendFileSync(file, block);
  gate.release();
  process.exit(status);
}
