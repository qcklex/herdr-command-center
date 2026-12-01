import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LIMITS = Object.freeze({ files: 10, path: 1024, name: 120, copyBytes: 200 * 1024 * 1024, saveBytes: 50 * 1024 * 1024, keepDays: 30 });
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const IMAGE = /\.(?:png|jpe?g|gif|webp|heic|heif|tiff?|bmp|svg)$/i;

export class AttachError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}

/** @param {string} p */
const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
export const defaultTempRoots = () => [...new Set([os.tmpdir(), real(os.tmpdir()), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'])];
/** @param {string} p @param {string} root */
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** @param {unknown} v @returns {string} a file name that is safe to write */
export function safeName(v) {
  const base = path.basename(String(v ?? '').replace(/\\/g, '/')).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/:]/gu, '_').replace(/^\.+/, '').trim();
  if (!base) return 'file';
  const ext = path.extname(base).slice(0, 12);
  return base.length <= LIMITS.name ? base : base.slice(0, LIMITS.name - ext.length) + ext;
}

/**
 * The files the user dropped on the command box. They wait here until the next command is sent, then leave with it.
 * A file that sits in a temporary folder (a dragged screenshot does) is copied into `dir`, because macOS removes the original.
 * @param {{dir: string, tempRoots?: string[], now?: () => number}} o
 */
export function createAttachments({ dir, tempRoots = defaultTempRoots(), now = () => Date.now() }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('createAttachments needs an absolute folder');
  /** @type {{id: string, name: string, path: string, size: number, kind: 'image'|'folder'|'file'}[]} */
  let items = [];
  const listeners = new Set();
  const list = () => items.map(i => ({ ...i }));
  const changed = () => { const snap = list(); for (const f of [...listeners]) { try { f(snap); } catch { /* a bad listener must not lose a file */ } } };
  /** @param {string} p */
  const idOf = p => crypto.createHash('sha1').update(p).digest('hex').slice(0, 10);
  /** @param {unknown} name */
  const ownFile = name => path.join(dir, `${new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}-${safeName(name)}`);
  const ensureDir = () => fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const room = () => { if (items.length >= LIMITS.files) throw new AttachError('too_many', `At most ${LIMITS.files} files go with one command. Remove one first.`); };
  /** @param {string} p @param {number} size @param {boolean} folder */
  const push = (p, size, folder) => {
    const item = { id: idOf(p), name: path.basename(p).slice(0, LIMITS.name) || p, path: p, size, kind: /** @type {'image'|'folder'|'file'} */ (folder ? 'folder' : IMAGE.test(p) ? 'image' : 'file') };
    items.push(item); changed();
    return { ...item };
  };

  return {
    list,
    max: LIMITS.files,
    /** @param {(items: ReturnType<typeof list>) => void} fn */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** @param {unknown} given an absolute path on this Mac */
    async addPath(given) {
      if (typeof given !== 'string' || !given || given.length > LIMITS.path || !path.isAbsolute(given)) throw new AttachError('bad_path', 'That is not a file path this app can pass on.');
      if (UNSAFE.test(given)) throw new AttachError('bad_path', 'That file name has characters the app cannot pass on. Rename the file and drop it again.');
      const p = path.normalize(given);
      const hit = items.find(i => i.path === p);
      if (hit) return { ...hit };
      let st;
      try { st = await fs.promises.stat(p); } catch { throw new AttachError('not_found', 'That file is not there any more.'); }
      if (!st.isFile() && !st.isDirectory()) throw new AttachError('bad_path', 'Only files and folders can be attached.');
      room();
      const temporary = st.isFile() && tempRoots.some(r => inside(p, r)) && !inside(p, dir);
      if (!temporary) return push(p, st.isFile() ? st.size : 0, st.isDirectory());
      if (st.size > LIMITS.copyBytes) throw new AttachError('too_large', 'That file is in a temporary folder and is too big to keep a copy of. Save it somewhere first.');
      await ensureDir();
      const to = ownFile(p);
      try { await fs.promises.copyFile(p, to, fs.constants.COPYFILE_EXCL); await fs.promises.chmod(to, 0o600); } catch { throw new AttachError('not_saved', 'The file could not be copied out of its temporary folder.'); }
      room();
      return push(to, st.size, false);
    },

    /** @param {unknown} name @param {unknown} bytes file content that has no path (pasted from the clipboard, dragged out of a web page) */
    async addBytes(name, bytes) {
      const buf = bytes instanceof ArrayBuffer ? Buffer.from(bytes) : ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
      if (!buf || !buf.length) throw new AttachError('bad_file', 'That file is empty.');
      if (buf.length > LIMITS.saveBytes) throw new AttachError('too_large', `That is bigger than ${Math.round(LIMITS.saveBytes / 1024 / 1024)} MB. Save it as a file and drop the file.`);
      room();
      await ensureDir();
      const to = ownFile(name);
      try { await fs.promises.writeFile(to, buf, { flag: 'wx', mode: 0o600 }); } catch { throw new AttachError('not_saved', 'The file could not be saved.'); }
      room();
      return push(to, buf.length, false);
    },

    /** @param {unknown} id */
    remove(id) { const n = items.length; items = items.filter(i => i.id !== id); if (items.length === n) return false; changed(); return true; },
    clear() { if (!items.length) return; items = []; changed(); },
    /** The files leave with a command: returns them and empties the list. */
    take() { const out = list(); if (out.length) { items = []; changed(); } return out; },

    /** Removes this app's own copies that are older than LIMITS.keepDays. Never looks outside `dir`. */
    async prune() {
      let names;
      try { names = await fs.promises.readdir(dir); } catch { return 0; }
      const cutoff = now() - LIMITS.keepDays * 86400000;
      let gone = 0;
      for (const n of names) {
        const f = path.join(dir, n);
        if (items.some(i => i.path === f)) continue;
        try { const st = await fs.promises.lstat(f); if (st.isFile() && st.mtimeMs < cutoff) { await fs.promises.unlink(f); gone++; } } catch { /* a file that cannot be read stays */ }
      }
      return gone;
    },
  };
}

/** @param {unknown} v @returns {{name: string, path: string}[]} the files of a command, as the dispatcher and the log keep them */
export function cleanFiles(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const f of v) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path || f.path.length > LIMITS.path || !path.isAbsolute(f.path) || UNSAFE.test(f.path)) continue;
    out.push({ name: (typeof f.name === 'string' && f.name && !UNSAFE.test(f.name) ? f.name : path.basename(f.path)).slice(0, LIMITS.name), path: f.path });
    if (out.length >= LIMITS.files) break;
  }
  return out;
}
