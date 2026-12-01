import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOAD_GATE = 8;
export const LOCK_FRESH_S = 30 * 60;

export function gatePaths(env = process.env) {
  const sec = env.CC_SEC_DIR || path.join(os.tmpdir(), 'herdr-command-center-gate');
  return { stop: path.join(sec, 'STOP'), lock: path.join(sec, 'state/heavy.lock') };
}

/**
 * The heavy-job gate: STOP file, load below 8, heavy.lock. take() writes our own lock text; release() removes the lock only when it still has that text.
 * @param {{env?: NodeJS.ProcessEnv, label?: string}} [o]
 */
export function createGate({ env = process.env, label = 'herdr-command-center' } = {}) {
  const { stop, lock } = gatePaths(env);
  let mine = null;
  const release = () => {
    if (mine === null) return;
    try { if (fs.readFileSync(lock, 'utf8') === mine) fs.rmSync(lock); } catch { /* already gone */ }
    mine = null;
  };
  return {
    stop, lock,
    stopped: () => fs.existsSync(stop),
    /** @returns {string|null} why the run must not start, or null */
    refusal() {
      const load = os.loadavg()[0];
      if (load >= LOAD_GATE) return `load ${load.toFixed(1)} >= ${LOAD_GATE}; not running.`;
      if (fs.existsSync(lock) && (Date.now() - fs.statSync(lock).mtimeMs) / 1000 < LOCK_FRESH_S) return `heavy.lock held: ${fs.readFileSync(lock, 'utf8').trim()}; not running.`;
      return null;
    },
    take() {
      fs.mkdirSync(path.dirname(lock), { recursive: true });
      mine = `${env.HERDR_PANE_ID || 'herdr-command-center'} (${label}) ${new Date().toISOString()}\n`;
      fs.writeFileSync(lock, mine);
    },
    release,
    installHandlers(onSignal = () => {}) {
      process.on('exit', release);
      for (const [sig, code] of /** @type {[NodeJS.Signals, number][]} */ ([['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]])) {
        process.on(sig, () => { try { onSignal(); } catch { /* ignore */ } release(); process.exit(code); });
      }
    },
  };
}
