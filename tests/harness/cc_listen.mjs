// Helpers for tests that run native/cc-listen. Never sets the prompt opt-in variable, and strips it from the child's environment.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const BIN = path.join(ROOT, 'native/cc-listen/bin/cc-listen');
export const FIXTURES = path.join(ROOT, 'tests/fixtures/voice');

/** Build the helper if it is missing or older than its source. Takes about 6 seconds. */
export function ensureBuilt() {
  const dir = path.join(ROOT, 'native/cc-listen');
  const srcTime = Math.max(...['main.swift', 'Info.plist', 'build.sh'].map(f => fs.statSync(path.join(dir, f)).mtimeMs));
  if (fs.existsSync(BIN) && fs.statSync(BIN).mtimeMs >= srcTime) return BIN;
  const r = spawnSync(path.join(dir, 'build.sh'), { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`cc-listen build failed:\n${r.stdout}\n${r.stderr}`);
  return BIN;
}

const cleanEnv = () => { const e = { ...process.env }; delete e['CC_LISTEN_ALLOW_PROMPT']; return e; };

export function parseLines(out) {
  return out.split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
}

/** Run to completion. opts: {stdin, timeoutMs}. Resolves {code, signal, lines, stderr, raw}. */
export function run(args, { stdin = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`cc-listen ${args.join(' ')} timed out; output so far: ${out}`)); }, timeoutMs);
    p.on('close', (code, signal) => { clearTimeout(timer); try { resolve({ code, signal, lines: parseLines(out), stderr: err, raw: out }); } catch (e) { reject(new Error(`bad NDJSON: ${e.message}\n${out}`)); } });
    // 14 Nov (builder): the helper treats end of input as "stop" (LA11), so with no stdin given we leave the pipe open; the helper ends on its own.
    p.stdin.on('error', () => {});
    if (stdin !== null) p.stdin.end(stdin);
  });
}

/** Start and keep running (for stop tests). Returns {proc, lines (live array), done: Promise}. */
export function start(args) {
  const proc = spawn(BIN, args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = []; let buf = '';
  proc.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) lines.push(JSON.parse(l)); } });
  const done = new Promise(r => proc.on('close', (code, signal) => r({ code, signal })));
  return { proc, lines, done };
}

export async function authStatus() {
  const r = await run(['--auth-status']);
  return r.lines.find(l => l.type === 'auth');
}
