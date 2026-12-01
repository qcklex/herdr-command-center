import { execFile } from 'node:child_process';
import fs from 'node:fs';

export const BINS = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'];
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/;

/** @typedef {{installed: boolean, running: boolean, name: string|null, https: boolean, serving: boolean, public: boolean}} TailscaleInfo */

/** @param {unknown} v @returns {string|null} this Mac's Tailscale name, only if it is a ts.net name */
export function nameOf(v) {
  const n = typeof v === 'string' ? v.toLowerCase().replace(/\.$/, '') : '';
  return n.length <= 253 && NAME_RE.test(n) ? n : null;
}

/**
 * @param {unknown} serve the JSON of `tailscale serve status --json` @param {string|null} name @param {number} port
 * @returns {{serving: boolean, public: boolean}} serving: the Mac's https address is forwarded to the phone door. public: Funnel is on for it.
 */
export function serveOf(serve, name, port) {
  const out = { serving: false, public: false };
  if (!name || !serve || typeof serve !== 'object') return out;
  const s = /** @type {Record<string, any>} */ (serve);
  const key = `${name}:443`;
  const handlers = s.Web?.[key]?.Handlers;
  if (handlers && typeof handlers === 'object') {
    for (const h of Object.values(handlers)) { if (h && typeof h === 'object' && /** @type {any} */ (h).Proxy === `http://127.0.0.1:${port}`) out.serving = true; }
  }
  out.public = out.serving && s.AllowFunnel?.[key] === true;
  return out;
}

/**
 * Reads Tailscale's state. It only ever runs `status --json` and `serve status --json`; it changes nothing.
 * @param {{port: number, bins?: string[], exec?: typeof execFile, exists?: (p: string) => boolean, timeoutMs?: number}} o
 * @returns {() => Promise<TailscaleInfo>}
 */
export function createTailscaleReader({ port, bins = BINS, exec = execFile, exists = p => fs.existsSync(p), timeoutMs = 3000 }) {
  /** @param {string} bin @param {string[]} args @returns {Promise<unknown>} */
  const read = (bin, args) => new Promise(resolve => {
    try {
      exec(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (err) return resolve(null);
        try { resolve(JSON.parse(String(stdout))); } catch { resolve(null); }
      });
    } catch { resolve(null); }
  });
  return async () => {
    const bin = bins.find(exists);
    if (!bin) return { installed: false, running: false, name: null, https: false, serving: false, public: false };
    const status = /** @type {Record<string, any>|null} */ (await read(bin, ['status', '--json']));
    const running = status?.BackendState === 'Running';
    const name = running ? nameOf(status?.Self?.DNSName) : null;
    if (!name) return { installed: true, running, name: null, https: false, serving: false, public: false };
    const https = Array.isArray(status?.CertDomains) && status.CertDomains.some((/** @type {unknown} */ d) => nameOf(d) === name);
    return { installed: true, running, name, https, ...serveOf(await read(bin, ['serve', 'status', '--json']), name, port) };
  };
}
