import { execFile } from 'node:child_process';

const ALLOWED = new Map([['machine list --json', 10_000], ['machine status --json', 20_000]]);
const MAX_OUT = 1024 * 1024;

export function createCli({ bin = process.env.HERDR_BIN_PATH || 'herdr', env = process.env, exec = execFile } = {}) {
  /** @param {string[]} args */
  return function run(args) {
    const key = Array.isArray(args) ? args.join(' ') : '';
    const timeout = ALLOWED.get(key);
    if (!timeout) return Promise.reject(Object.assign(new Error('that command line call is not allowed'), { code: 'cli_not_allowed' }));
    return new Promise((resolve, reject) => {
      exec(bin, args, { timeout, maxBuffer: MAX_OUT, env, windowsHide: true }, (err, stdout) => {
        if (err) return reject(Object.assign(new Error(String(err.killed ? `timed out after ${timeout} ms` : err.message).slice(0, 300)), { code: 'cli_failed' }));
        try { resolve(JSON.parse(String(stdout))); } catch { reject(Object.assign(new Error('the herdr command did not answer with JSON'), { code: 'cli_failed' })); }
      });
    });
  };
}
