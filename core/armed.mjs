// Nothing in the voice path may call arm(): the bridge exposes it only on POST /api/armed.
export const ARMED_MS = 5 * 60 * 1000;

/** @typedef {{armed: boolean, totalMs: number, remainingMs: number, reason: string|null}} ArmedSnapshot */
/** @type {{now: () => number, setTimeout: (f: () => void, ms: number) => any, clearTimeout: (h: any) => void}} */
const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: h => clearTimeout(h) };

/** @param {{clock?:Record<string, any>, totalMs?:number}} [o] */
export function createArmed({ clock = realClock, totalMs = ARMED_MS } = {}) {
  if (!(typeof totalMs === 'number' && Number.isFinite(totalMs) && totalMs > 0 && totalMs <= 3600000)) totalMs = ARMED_MS;
  /** @type {Set<(s: ArmedSnapshot) => void>} */
  const listeners = new Set();
  let until = 0;
  /** @type {any} */
  let timer = null;
  /** @type {string|null} */
  let reason = null;
  const on = () => until > clock.now();
  const read = () => ({ armed: on(), totalMs, remainingMs: on() ? Math.max(0, until - clock.now()) : 0, reason: on() ? null : reason });
  const emit = () => { const s = read(); for (const f of [...listeners]) { try { f(s); } catch { /* a bad listener must not break the switch */ } } };
  const stop = () => { if (timer !== null) { clock.clearTimeout(timer); timer = null; } };
  const settle = () => { if (until > 0 && !on()) { stop(); until = 0; reason = 'timeout'; emit(); } };
  const snapshot = () => { settle(); return read(); };
  const tick = () => { timer = null; settle(); if (on()) { timer = clock.setTimeout(tick, Math.max(1, until - clock.now())); timer?.unref?.(); } };
  return {
    totalMs,
    isArmed: on,
    snapshot,
    /** @param {(s: ArmedSnapshot) => void} fn */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    arm() {
      stop(); reason = null; until = clock.now() + totalMs;
      timer = clock.setTimeout(tick, totalMs);
      timer?.unref?.();
      emit(); return snapshot();
    },
    disarm(why = 'user') {
      const was = on(); stop(); until = 0;
      if (!was) return snapshot();
      reason = why === 'shutdown' ? 'shutdown' : 'user'; emit(); return snapshot();
    },
    dispose() { this.disarm('shutdown'); listeners.clear(); },
  };
}
