import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LIMITS = Object.freeze({ devices: 5, name: 40, codeMs: 5 * 60 * 1000, codeTries: 5, pairPerMinute: 10 });
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const CODE_LENGTH = 8;
const ID_RE = /^[a-f0-9]{12}$/;
const SECRET_RE = /^[a-f0-9]{64}$/;

/** @typedef {{id: string, name: string, hash: string, login: string, createdAt: number, seenAt: number}} Device */

/** @param {string} v */
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
/** @param {string} a @param {string} b */
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
/** @param {unknown} v */
export const cleanName = v => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/g, ' ').trim().slice(0, LIMITS.name) : '') || 'iPhone';
/** @param {unknown} v */
/** @param {unknown} v @returns {string} the Tailscale account a request came from, or '' */
export const cleanLogin = v => (typeof v === 'string' && v.length <= 254 && /^[^\s\p{Cc}\p{Cf}]+@[^\s\p{Cc}\p{Cf}]+$/u.test(v) ? v.toLowerCase() : '');
/** @param {unknown} v */
export const cleanCode = v => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32) : '');

/**
 * The phones that may use the phone door. A phone gets in once with a one-time code shown on the Mac, then holds its own key.
 * Only a hash of the key is written to `file`.
 * @param {{file?: string|null, now?: () => number, random?: (n: number) => Buffer}} [o]
 */
export function createDevices({ file = null, now = () => Date.now(), random = n => crypto.randomBytes(n) } = {}) {
  /** @type {Device[]} */
  let devices = [];
  /** @type {{hash: string, until: number, tries: number}|null} */
  let code = null;
  /** @type {number[]} */
  let attempts = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => { for (const f of [...listeners]) { try { f(); } catch { /* a bad listener must not lose a phone */ } } };

  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const d of Array.isArray(j?.devices) ? j.devices : []) {
        if (!d || typeof d.id !== 'string' || !ID_RE.test(d.id) || typeof d.hash !== 'string' || !SECRET_RE.test(d.hash) || devices.some(x => x.id === d.id)) continue;
        devices.push({ id: d.id, name: cleanName(d.name), hash: d.hash, login: cleanLogin(d.login), createdAt: Number.isFinite(d.createdAt) ? d.createdAt : 0, seenAt: Number.isFinite(d.seenAt) ? d.seenAt : 0 });
        if (devices.length >= LIMITS.devices) break;
      }
    } catch { /* no file yet, or unreadable: no phone is paired */ }
  }
  const save = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ devices }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  /** @param {Device} d */
  const shown = d => ({ id: d.id, name: d.name, login: d.login, createdAt: d.createdAt, seenAt: d.seenAt });

  return {
    max: LIMITS.devices,
    list: () => devices.map(shown),
    /** @param {() => void} fn */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    codeStatus: () => (code && code.until > now() ? { active: true, until: code.until } : { active: false, until: 0 }),

    /** Makes the one code a new phone can pair with. A new code replaces the old one. */
    newCode() {
      const bytes = random(CODE_LENGTH * 2);
      let text = '';
      for (let i = 0; i < bytes.length && text.length < CODE_LENGTH; i++) { if (bytes[i] < 240) text += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]; }
      if (text.length < CODE_LENGTH) throw new Error('could not make a pairing code');
      code = { hash: sha(text), until: now() + LIMITS.codeMs, tries: 0 };
      changed();
      return { code: text, until: code.until };
    },
    cancelCode() { if (!code) return; code = null; changed(); },

    /**
     * @param {unknown} given the code typed on the phone @param {unknown} name @param {unknown} [login] the Tailscale account the request came from
     * @returns {{ok: true, id: string, name: string, key: string}|{ok: false, why: 'rate'|'no_code'|'wrong'|'full'}}
     */
    pair(given, name, login) {
      const t = now();
      attempts = attempts.filter(a => a > t - 60000);
      if (attempts.length >= LIMITS.pairPerMinute) return { ok: false, why: 'rate' };
      attempts.push(t);
      if (!code || code.until <= t) { code = null; return { ok: false, why: 'no_code' }; }
      const text = cleanCode(given);
      if (text.length !== CODE_LENGTH || !same(sha(text), code.hash)) {
        code.tries++;
        if (code.tries >= LIMITS.codeTries) { code = null; changed(); }
        return { ok: false, why: 'wrong' };
      }
      if (devices.length >= LIMITS.devices) return { ok: false, why: 'full' };
      code = null;
      const id = random(6).toString('hex'), secret = random(32).toString('hex');
      const d = { id, name: cleanName(name), hash: sha(secret), login: cleanLogin(login), createdAt: t, seenAt: t };
      devices.push(d); save(); changed();
      return { ok: true, id, name: d.name, key: `${id}.${secret}` };
    },

    /** @param {unknown} key the phone's key, as `pair` returned it @returns {{id: string, name: string, login: string}|null} */
    check(key) {
      if (typeof key !== 'string' || key.length !== 77) return null;
      const id = key.slice(0, 12), secret = key.slice(13);
      if (key[12] !== '.' || !ID_RE.test(id) || !SECRET_RE.test(secret)) return null;
      const d = devices.find(x => x.id === id);
      if (!d || !same(sha(secret), d.hash)) return null;
      const t = now();
      if (t - d.seenAt > 60000) { d.seenAt = t; try { save(); } catch { /* the phone still works; only the "last seen" time is stale */ } }
      return { id: d.id, name: d.name, login: d.login };
    },

    /** @param {unknown} id */
    revoke(id) { const n = devices.length; devices = devices.filter(d => d.id !== id); if (devices.length === n) return false; save(); changed(); return true; },
  };
}
