import fs from 'node:fs';
import path from 'node:path';

export const MAX_FILES = 50;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_SUMMARY = 1200;
export const MAX_MOVES = 10;
export const MAX_MOVE = 300;
export const POLL_MS = 1000;
export const MAX_LINE = 2000;
export const MAX_PARSE_BYTES = 64 * 1024;
export const MAX_PARSE_LINES = 600;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

const cut = (s, n) => (typeof s === 'string' ? s.replace(/\p{Cc}/gu, ch => (ch === '\n' || ch === '\t' ? ch : '')).slice(0, n) : '');
const stripMd = s => s.slice(0, MAX_LINE * 2).replace(/!?\[([^\]\n]{0,200})\]\([^)\n]{0,500}\)/g, '$1').replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim();

export function parseSection(text, fallbackTitle = '') {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').slice(0, MAX_PARSE_BYTES).replace(/\r\n?/g, '\n').split('\n').slice(0, MAX_PARSE_LINES).map(l => l.slice(0, MAX_LINE));
  let title = '', i = 0;
  const heading = l => {
    const m = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/.exec(l); if (!m) return null;
    let t = m[2].trimEnd(); let e = t.length; while (e > 0 && t[e - 1] === '#') e--; if (e > 0 && e < t.length && /\s/.test(t[e - 1])) t = t.slice(0, e).trimEnd(); else if (e === 0) t = '';
    return [m[0], t];
  };
  for (; i < lines.length; i++) { const h = heading(lines[i]); if (h && /^\s{0,3}#\s/.test(lines[i])) { title = stripMd(h[1]); i++; break; } if (lines[i].trim() && !h) break; }
  if (!title) { i = 0; title = fallbackTitle; }
  const paragraphAfter = (start) => {
    const out = [];
    for (let k = start; k < lines.length; k++) {
      const l = lines[k];
      if (heading(l)) { if (out.length) break; continue; }
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l) && !out.length) continue;
      if (!l.trim()) { if (out.length) break; continue; }
      out.push(l.trim());
    }
    return stripMd(out.join(' '));
  };
  const summaryAt = lines.findIndex(l => { const h = heading(l); return h && /^summary$/i.test(stripMd(h[1])); });
  const summary = cut(paragraphAfter(summaryAt >= 0 ? summaryAt + 1 : i), MAX_SUMMARY);
  const nextMoves = [];
  const at = lines.findIndex(l => { const h = heading(l); const t = h ? stripMd(h[1]) : stripMd(l).replace(/:$/, ''); return /^next moves?$/i.test(t); });
  if (at >= 0) {
    for (let k = at + 1; k < lines.length && nextMoves.length < MAX_MOVES; k++) {
      const l = lines[k];
      if (heading(l)) break;
      const m = /^\s*\d+[.)]\s+(.*)$/.exec(l);
      if (m) nextMoves.push(cut(stripMd(m[1]), MAX_MOVE));
      else if (nextMoves.length && /^\s{2,}\S/.test(l)) nextMoves[nextMoves.length - 1] = cut(`${nextMoves[nextMoves.length - 1]} ${stripMd(l)}`, MAX_MOVE);
    }
  }
  return { title: cut(title, 120), summary, nextMoves };
}

/**
 * @param {{dir?:string|null, pollMs?:number, clock?:{now():number}}} [o]
 *   dir: absolute path of the sections folder; null or missing means "off": nothing is ever read.
 */
export function createReports({ dir = null, pollMs = POLL_MS, clock = { now: () => Date.now() } } = {}) {
  const enabled = typeof dir === 'string' && path.isAbsolute(dir);
  const listeners = new Set();
  let timer = null, sig = '', snap = base();

  function base() { return { enabled, state: enabled ? 'none' : 'off', message: enabled ? 'No report yet.' : 'Reports are not switched on.', sections: [], checkedAt: 0, changedAt: 0 }; }

  function scan() {
    const found = [];
    let names;
    try { names = fs.readdirSync(dir); } catch { return found; }
    for (const name of names.sort()) {
      if (found.length >= MAX_FILES) break;
      if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}\.md$/.test(name)) continue;
      const f = path.join(dir, name);
      let st; try { st = fs.lstatSync(f); } catch { continue; }
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      found.push({ name, f, size: st.size, mtimeMs: st.mtimeMs });
    }
    return found;
  }

  function publish(sections, now) {
    snap = { enabled, state: sections.length ? 'ok' : 'none', message: sections.length ? '' : 'No report yet.', sections, checkedAt: now, changedAt: now };
    for (const fn of [...listeners]) { try { fn(snap); } catch { /* a bad listener must not stop the reader */ } }
    return snap;
  }
  const keyOf = files => files.map(x => `${x.name}|${x.size}|${x.mtimeMs}`).join('\n');
  const within = files => { let total = 0; return files.filter(x => (total += x.size) <= MAX_TOTAL_BYTES); };
  function parseOne(x) {
    let text; try { text = fs.readFileSync(x.f, 'utf8'); } catch { return null; }
    const id = x.name.replace(/\.md$/, '');
    return { id, ...parseSection(text, id), updatedAt: Math.round(x.mtimeMs) };
  }

  function refresh() {
    if (!enabled) return snap;
    const now = clock.now();
    const files = within(scan());
    const key = keyOf(files);
    if (key === sig && snap.checkedAt) { snap = { ...snap, checkedAt: now }; return snap; }
    sig = key;
    return publish(files.map(parseOne).filter(Boolean), now);
  }
  let busy = false;
  async function refreshSoon() {
    if (!enabled || busy) return snap;
    busy = true;
    try {
      const now = clock.now();
      const files = within(scan());
      const key = keyOf(files);
      if (key === sig && snap.checkedAt) { snap = { ...snap, checkedAt: now }; return snap; }
      const sections = [];
      for (const x of files) { const r = parseOne(x); if (r) sections.push(r); await new Promise(res => setImmediate(res)); }
      sig = key;
      return publish(sections, clock.now());
    } finally { busy = false; }
  }

  const api = {
    enabled,
    snapshot: () => snap,
    refresh,
    refreshSoon,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    start() { if (!enabled || timer) return api; refresh(); timer = setInterval(() => { refreshSoon().catch(() => { /* keep polling */ }); }, Math.max(100, Math.min(pollMs, 2000))); timer.unref?.(); return api; },
    stop() { if (timer) { clearInterval(timer); timer = null; } listeners.clear(); },
  };
  return api;
}
