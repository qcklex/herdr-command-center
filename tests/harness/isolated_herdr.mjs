// A throwaway herdr server: scratch HOME and XDG dirs, its own socket, no TUI client.
// Never touches ~/.config/herdr. Measured: `herdr server` runs headless with no PTY (herdr 0.9.3).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HerdrClient } from '../../core/herdr_client.mjs';
import { OwnedGuard, assertIsolatedSocket } from './owned_guard.mjs';

const CONFIG = 'onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 8000, every = 50, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (last error: ${last.message})` : ''}`);
}

export class IsolatedHerdr {
  async start() {
    this.dir = fs.mkdtempSync('/private/tmp/cc-iso.');
    const cfg = path.join(this.dir, 'c/herdr');
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'config.toml'), CONFIG);
    this.socket = path.join(cfg, 'herdr.sock');
    this.bin = path.join(this.dir, 'bin');
    fs.mkdirSync(this.bin);
    // Stub "agent": herdr detects the foreground process named `claude`; it just echoes what it hears.
    fs.writeFileSync(path.join(this.bin, 'claude'), '#!/bin/sh\necho "stub claude ready"\nwhile IFS= read -r l; do echo "stub heard: $l"; done\n', { mode: 0o755 });
    this.env = { HOME: this.dir, XDG_CONFIG_HOME: path.join(this.dir, 'c'), XDG_STATE_HOME: path.join(this.dir, 's'),
      PATH: '/usr/bin:/bin', TERM: 'xterm-256color', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: this.dir };
    this.out = '';
    assertIsolatedSocket(this.socket);
    this.client = new HerdrClient({ socket: this.socket, timeoutMs: 8000 });
    // `h.client` is the raw client (existing tests). `h.safe` refuses to change anything this test did not create: use it for every Phase 2 action test.
    this.safe = new OwnedGuard(this.client);
    await this._spawn();
    return this;
  }

  async _spawn() {
    this.proc = spawn(process.env.HERDR_BIN_PATH || '/opt/homebrew/bin/herdr', ['server'], { env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc.stdout.on('data', d => { this.out += d; });
    this.proc.stderr.on('data', d => { this.out += d; });
    await waitFor(() => this.client.ping(), { what: 'throwaway herdr to answer ping' });
  }

  /** Stop the server (socket disappears), keep the scratch dir. Pair with start_again(). */
  async halt() {
    try { await this.client.request('server.stop'); } catch { /* already gone */ }
    await Promise.race([new Promise(r => this.proc.once('exit', r)), sleep(3000)]);
    if (this.proc.exitCode === null) this.proc.kill('SIGKILL');
    await waitFor(async () => { try { await this.client.ping(); return false; } catch { return true; } }, { what: 'socket to go away' });
  }

  /** Start a new server on the same socket path (what a herdr upgrade or crash-and-relaunch looks like to the app). */
  async start_again() { await this._spawn(); }

  /** Graceful stop via the API, then SIGKILL as a backstop, then remove the scratch dir. */
  async stop() {
    try { await this.client.request('server.stop'); } catch { /* already gone */ }
    const exited = new Promise(r => this.proc.once('exit', r));
    await Promise.race([exited, sleep(3000)]);
    if (this.proc.exitCode === null) this.proc.kill('SIGKILL');
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** Make a workspace and return {workspace, tab, root_pane}. */
  async workspace(label = 'test') { return this.safe.request('workspace.create', { label }); }

  /** Run the stub agent in a pane and return once herdr sees agent "claude" there. */
  async stubAgent(paneId, name) {
    await this.client.request('pane.send_text', { pane_id: paneId, text: `PATH=${this.bin}:$PATH claude\n` });
    await waitFor(async () => (await this.client.request('agent.list')).agents.some(a => a.pane_id === paneId), { what: 'stub agent detected' });
    await this.client.request('pane.report_agent', { pane_id: paneId, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
    if (name) await this.client.request('agent.rename', { target: paneId, name });
    return paneId;
  }
}
