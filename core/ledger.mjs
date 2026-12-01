import fs from 'node:fs';

export const MAX_LEDGER_BYTES = 8 * 1024 * 1024;
const PANE_ID = /^w[A-Za-z0-9_-]{1,32}:p[A-Za-z0-9_-]{1,32}$/;

const pickKey = (o, keys) => { for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k) && o[k] != null) return o[k]; return undefined; };
const cut = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');

function toId(v) {
  if (Number.isInteger(v) && v > 0 && v <= 1e9) return v;
  if (typeof v === 'string' && /^#?\d{1,9}$/.test(v.trim())) { const n = Number(v.trim().replace('#', '')); return n > 0 ? n : null; }
  return null;
}
function toDest(v) {
  if (typeof v === 'string' && v.trim()) { const s = v.trim().slice(0, 80); return PANE_ID.test(s) ? { pane_id: s, name: null } : { pane_id: null, name: s }; }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const pane = typeof v.pane_id === 'string' && PANE_ID.test(v.pane_id) ? v.pane_id : null;
    const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 80) : null;
    return pane || name ? { pane_id: pane, name } : null;
  }
  return null;
}
function toChain(v) {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s*(?:>|->|→|\/)\s*/) : [];
  return arr.filter(x => typeof x === 'string' && x.trim()).slice(0, 8).map(x => cut(x.trim(), 60));
}

export function parseLedger(text) {
  const out = new Map();
  if (typeof text !== 'string') return out;
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s[0] !== '{') continue;
    let o; try { o = JSON.parse(s); } catch { continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
    const id = toId(pickKey(o, ['command_id', 'id', 'cmd', 'command']));
    const dest = toDest(pickKey(o, ['routed_to', 'routedTo', 'to', 'agent', 'pane']));
    if (!id || !dest) continue;
    const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : undefined;
    out.set(id, { id, routed_to: dest, chain: toChain(pickKey(o, ['chain', 'path', 'route'])), ...(at !== undefined && { at }) });
  }
  return out;
}

export function readLedger(file) {
  if (typeof file !== 'string' || !file) return new Map();
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const len = Math.min(size, MAX_LEDGER_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (size > len) text = text.slice(text.indexOf('\n') + 1);
    return parseLedger(text);
  } catch { return new Map(); } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
}

export function lookup(entries, id, model) {
  const e = entries.get(id);
  if (!e) return null;
  let { pane_id, name } = e.routed_to;
  if (model) for (const w of model.workspaces ?? []) for (const t of w.tabs ?? []) for (const p of t.panes ?? []) {
    if (!p.agent) continue;
    if ((pane_id && p.id === pane_id) || (!pane_id && name && p.name === name)) { pane_id = p.id; name = p.name ?? name; }
  }
  return { id, pane_id, name, chain: e.chain };
}

const cache = new Map();
export function readLedgerCached(file) {
  if (typeof file !== 'string' || !file) return new Map();
  let st; try { st = fs.statSync(file); } catch { cache.delete(file); return new Map(); }
  const hit = cache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.entries;
  const entries = readLedger(file);
  cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, entries });
  if (cache.size > 20) cache.delete(cache.keys().next().value);
  return entries;
}
