import fs from 'node:fs';
import path from 'node:path';

export const MAX_ITEMS = 200;
export const MAX_TEXT = 8000;
const KINDS = ['do', 'ask', 'remember'];

/** @typedef {{id: string, text: string, kind: string|null, at: number}} Prompt */

/** @param {{file?: string|null, clock?: {now: () => number}}} [o] */
export function createPrompts({ file = null, clock = { now: () => Date.now() } } = {}) {
  /** @type {Prompt[]} */
  let items = [];
  let seq = 0;
  /** @param {unknown} t */
  const clean = t => (typeof t === 'string' ? t.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/ {2,}/g, ' ').trim().slice(0, MAX_TEXT) : '');
  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const x of (Array.isArray(j?.items) ? j.items : []).slice(-MAX_ITEMS)) {
        const text = clean(x?.text); if (!text) continue;
        items.push({ id: `p${++seq}`, text, kind: KINDS.includes(x.kind) ? x.kind : null, at: Number.isFinite(x.at) ? x.at : 0 });
      }
    } catch { /* no file yet, or unreadable: start empty */ }
  }
  const save = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ items: items.map(({ text, kind, at }) => ({ text, kind, at })) })); fs.renameSync(tmp, file); } catch { /* not saved: the list still works until the app closes */ }
  };
  return {
    persistent: !!file,
    list: () => items.slice().reverse().map(x => ({ ...x })),
    /** @param {{text?:string, kind?:string}} [o] */
    add({ text, kind } = {}) {
      const t = clean(text); if (!t) return null;
      const item = { id: `p${++seq}`, text: t, kind: kind && KINDS.includes(kind) ? kind : null, at: clock.now() };
      items.push(item); if (items.length > MAX_ITEMS) items = items.slice(-MAX_ITEMS); save(); return { ...item };
    },
    /** @param {unknown} id */
    remove(id) { const i = items.findIndex(x => x.id === id); if (i < 0) return false; items.splice(i, 1); save(); return true; },
    clear() { const n = items.length; items = []; save(); return n; },
  };
}
