import { createDevices } from './devices.mjs';
import { createPhoneGate, DEFAULT_PORT } from './gate.mjs';

/** @typedef {import('./tailscale.mjs').TailscaleInfo} TailscaleInfo */
/** @type {TailscaleInfo} */
const UNKNOWN = { installed: false, running: false, name: null, https: false, serving: false, public: false };

/**
 * Turns the phone door on and off and tells the desktop page what it needs to show: the address, the pairing code, the paired phones.
 * @param {{
 *   file?: string|null, port?: number, enabled?: () => boolean, setEnabled?: (on: boolean) => void,
 *   tailscale?: () => Promise<TailscaleInfo>, now?: () => number, refreshMs?: number,
 *   gate: Omit<Parameters<typeof createPhoneGate>[0], 'devices'|'port'|'hosts'>,
 * }} o
 */
export function createPhoneControl({ file = null, port = DEFAULT_PORT, enabled = () => false, setEnabled = () => {}, tailscale = async () => UNKNOWN, now = () => Date.now(), refreshMs = 10000, gate: gateOptions }) {
  const devices = createDevices({ file, now });
  /** @type {Awaited<ReturnType<typeof createPhoneGate>>|null} */
  let gate = null;
  /** @type {Promise<void>} */
  let busy = Promise.resolve();
  let problem = '', ts = UNKNOWN, tsAt = -Infinity;
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => { for (const f of [...listeners]) { try { f(); } catch { /* a bad listener must not stop the door */ } } };
  const offDevices = devices.subscribe(changed);

  const refresh = async () => {
    if (now() - tsAt < refreshMs) return;
    tsAt = now();
    try { ts = await tailscale(); } catch { ts = UNKNOWN; }
  };
  /** @param {() => Promise<void>} step */
  const queue = step => { busy = busy.then(step, step); return busy; };
  const open = () => queue(async () => {
    if (gate) return;
    try { gate = await createPhoneGate({ ...gateOptions, devices, port, hosts: () => (ts.name && ts.serving && !ts.public ? [ts.name] : []) }); problem = ''; }
    catch (e) { problem = /** @type {any} */ (e)?.code === 'EADDRINUSE' ? `Port ${port} on this Mac is in use by something else.` : 'The phone door could not start.'; }
  });
  const shut = () => queue(async () => { const g = gate; gate = null; devices.cancelCode(); if (g) await g.close(); });

  const info = async () => {
    await refresh();
    return {
      enabled: enabled(), running: !!gate, port: gate ? gate.port : port, problem,
      tailscale: ts, address: ts.name && ts.serving && !ts.public ? `https://${ts.name}/` : null,
      setup: `tailscale serve --bg --https=443 http://127.0.0.1:${port}`,
      devices: devices.list(), max: devices.max, code: devices.codeStatus(),
    };
  };

  return {
    info,
    /** @param {() => void} fn */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async start() { if (enabled()) await open(); },
    /** @param {boolean} on */
    async turn(on) { setEnabled(on); if (on) { tsAt = -Infinity; await open(); } else await shut(); changed(); return info(); },
    /** @returns {Promise<{ok: true, code: string, until: number}|{ok: false, message: string}>} */
    async newCode() {
      tsAt = -Infinity;
      await refresh();
      if (!gate) return { ok: false, message: 'Turn the phone door on first.' };
      if (ts.public) return { ok: false, message: 'Tailscale Funnel is on for the phone door, which makes it public. Turn Funnel off first.' };
      return { ok: true, ...devices.newCode() };
    },
    cancelCode() { devices.cancelCode(); },
    /** @param {unknown} id */
    revoke: id => devices.revoke(id),
    async stop() { offDevices(); await shut(); },
  };
}
