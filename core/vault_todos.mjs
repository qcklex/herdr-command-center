import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_ROOT = path.join(os.homedir(), 'Desktop', 'second-brain');
export const DEFAULT_SOURCES = Object.freeze([
  { area: 'Projects', dir: 'projects' },
  { area: 'Tasks', file: 'tasks.md' },
  { area: 'Tasks', dir: 'notes', prefix: 'todo-' },
]);
export const LIMITS = Object.freeze({ files: 300, fileBytes: 600 * 1024, perFile: 200, total: 800, text: 300, heading: 120 });
const BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+(.*\S)\s*$/;
const HEAD = /^\s{0,3}#{1,6}\s+(.*\S)\s*$/;

const plain = (s, max) => String(s ?? '')
  .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2').replace(/!?\[\[([^\]]*)\]\]/g, '$1')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/<[^>]*>/g, ' ').replace(/[*_`~]{1,3}/g, '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function parseChecklist(text) {
  const out = []; let heading = '';
  const lines = String(text ?? '').split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = HEAD.exec(l); if (h) { heading = plain(h[1], LIMITS.heading); continue; }
    const m = BOX.exec(l); if (!m) continue;
    const t = plain(m[2], LIMITS.text); if (!t) continue;
    out.push({ done: m[1] !== ' ', text: t, heading, line: i + 1 });
  }
  return out;
}

export function createVaultTodos({ root = DEFAULT_ROOT, sources = DEFAULT_SOURCES, now = () => Date.now(), ttlMs = 4000 } = {}) {
  let cache = null;
  const inside = (base, p) => { const r = path.relative(base, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
  function listFiles(realRoot, src) {
    const out = [];
    const add = p => { if (out.length >= LIMITS.files) return; try { const real = fs.realpathSync(p); if (!inside(realRoot, real)) return; const st = fs.statSync(real); if (st.isFile() && st.size <= LIMITS.fileBytes && real.endsWith('.md')) out.push({ real, rel: path.relative(realRoot, real), mtime: st.mtimeMs }); } catch { /* unreadable: skipped */ } };
    if (src.file) { add(path.join(realRoot, src.file)); return out; }
    const walk = (dir, depth) => {
      if (depth > 8 || out.length >= LIMITS.files) return;
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!src.prefix) walk(p, depth + 1); } else if (e.name.endsWith('.md') && (!src.prefix || e.name.startsWith(src.prefix))) add(p);
      }
    };
    walk(path.join(realRoot, src.dir), 0);
    return out;
  }
  function scan() {
    let realRoot;
    try { realRoot = fs.realpathSync(root); if (!fs.statSync(realRoot).isDirectory()) throw new Error('not a folder'); } catch { return { ok: true, enabled: true, found: false, root: path.basename(root), areas: [], open: 0, done: 0, truncated: false, at: now() }; }
    const seen = new Set(); const areas = new Map(); let total = 0, doneTotal = 0, truncated = false;
    for (const src of sources) {
      for (const f of listFiles(realRoot, src)) {
        if (seen.has(f.real)) continue; seen.add(f.real);
        let text; try { text = fs.readFileSync(f.real, 'utf8'); } catch { continue; }
        const all = parseChecklist(text); if (!all.length) continue;
        const open = all.filter(x => !x.done), done = all.length - open.length; doneTotal += done;
        if (!open.length) continue;
        let items = open.slice(0, LIMITS.perFile); if (open.length > items.length) truncated = true;
        if (total + items.length > LIMITS.total) { items = items.slice(0, Math.max(0, LIMITS.total - total)); truncated = true; }
        total += items.length;
        if (!items.length) continue;
        const a = areas.get(src.area) ?? { area: src.area, files: [] }; areas.set(src.area, a);
        a.files.push({ file: f.rel, title: path.basename(f.rel, '.md'), updated: f.mtime, open: open.length, done, items: items.map(x => ({ id: crypto.createHash('sha1').update(`${f.rel}\n${x.text}`).digest('hex').slice(0, 10), text: x.text, heading: x.heading, line: x.line })) });
      }
    }
    for (const a of areas.values()) a.files.sort((x, y) => y.updated - x.updated);
    return { ok: true, enabled: true, found: true, root: path.basename(realRoot), areas: [...areas.values()], open: total, done: doneTotal, truncated, at: now() };
  }
  return {  read() { if (!cache || now() - cache.at > ttlMs) cache = scan(); return cache; } };
}
