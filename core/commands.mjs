import { cleanFiles } from './attachments.mjs';

const STATUS = ['queued', 'seen', 'needs_ok', 'sent', 'done', 'not_done', 'todo'];
const KINDS = ['do', 'ask', 'remember'];
const STEP_KEYS = ['secretary', 'space', 'tab', 'orchestrator', 'agent'];
const STEP_STATES = ['done', 'now', 'todo', 'bypassed', 'stop'];
const RATINGS = ['right', 'wrong', 'misheard'];
const WS_ID = /^w[A-Za-z0-9_-]{1,32}$/;
const TAB_ID = /^w[A-Za-z0-9_-]{1,32}:t[A-Za-z0-9_-]{1,32}$/;
const PANE_ID = /^w[A-Za-z0-9_-]{1,32}:p[A-Za-z0-9_-]{1,32}$/;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
export const MAX_STORED = 500;

const cut = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

export function cleanTarget(t) {
  if (t === undefined || t === null) return { scope: 'any' };
  if (typeof t !== 'object' || Array.isArray(t)) return null;
  const label = t.label === undefined || t.label === null ? undefined : (typeof t.label === 'string' && t.label.length <= 80 && !CONTROL.test(t.label) ? t.label : null);
  if (label === null) return null;
  const withLabel = o => (label ? { ...o, label } : o);
  switch (t.scope) {
    case 'any': return withLabel({ scope: 'any' });
    case 'workspace': return typeof t.workspace_id === 'string' && WS_ID.test(t.workspace_id) ? withLabel({ scope: 'workspace', workspace_id: t.workspace_id }) : null;
    case 'tab': return typeof t.tab_id === 'string' && TAB_ID.test(t.tab_id) ? withLabel({ scope: 'tab', tab_id: t.tab_id }) : null;
    case 'pane': return typeof t.pane_id === 'string' && PANE_ID.test(t.pane_id) ? withLabel({ scope: 'pane', pane_id: t.pane_id }) : null;
    default: return null;
  }
}

const clockTime = at => { const d = new Date(at); const p = n => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

export function baseSteps(kind, status, reason, at) {
  if (kind === 'remember') return [];
  const secretary = {
    queued: ['now', reason || 'Waiting to send'],
    needs_ok: ['stop', 'Needs your OK'],
    sent: ['done', `Sent, ${clockTime(at)}`],
    not_done: ['stop', reason || 'Not sent'],
  }[status] ?? ['now', ''];
  return STEP_KEYS.map((key, i) => ({ key, state: i === 0 ? secretary[0] : 'todo', note: cut(i === 0 ? secretary[1] : '', 120) }));
}

function cleanSteps(steps) {
  if (!Array.isArray(steps)) return null;
  if (steps.length === 0) return [];
  if (steps.length !== 5) return null;
  const out = [];
  for (let i = 0; i < 5; i++) {
    const s = steps[i];
    if (!s || typeof s !== 'object' || s.key !== STEP_KEYS[i] || !STEP_STATES.includes(s.state)) return null;
    out.push({ key: s.key, state: s.state, note: cut(s.note, 120) });
  }
  return out;
}

/** @param {{clock?:{now():number}, max?:number}} [o] */
export function createCommandStore({ clock = { now: () => Date.now() }, max = MAX_STORED } = {}) {
  const rows = new Map();
  const listeners = new Set();
  const emit = ev => { for (const f of [...listeners]) { try { f(ev); } catch { /* a bad listener must not break the log */ } } };
  const copy = c => JSON.parse(JSON.stringify(c));

  function trim() {
    while (rows.size > max) {
      let victim = null;
      for (const c of rows.values()) { if (['done', 'not_done', 'todo', 'sent'].includes(c.status)) { victim = c; break; } }
      victim ??= rows.values().next().value;
      rows.delete(victim.id); emit({ type: 'remove', id: victim.id, evicted: true });
    }
  }

  const api = {
    get: id => (rows.has(id) ? copy(rows.get(id)) : null),
    has: id => rows.has(id),
    list(limit = 50) { return [...rows.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id).slice(0, limit).map(copy); },
    size: () => rows.size,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    upsert(patch) {
      if (!patch || typeof patch !== 'object' || !Number.isInteger(patch.id) || patch.id <= 0 || patch.id > 1e9) return null;
      const now = clock.now();
      const old = rows.get(patch.id);
      const c = old ?? { id: patch.id, text: '', heard: null, via: 'typed', kind: 'do', kindSource: 'guess', target: { scope: 'any' }, status: 'queued', createdAt: now, updatedAt: now, steps: [], safety: { categories: [], explain: '' }, reason: null, reply: null, routedTo: null, edited: false, rating: null, candidates: [] };
      const before = old ? JSON.stringify(old) : '';
      if (typeof patch.text === 'string') c.text = patch.text.slice(0, 8000);
      if (patch.heard === null || typeof patch.heard === 'string') c.heard = patch.heard === null ? null : patch.heard.slice(0, 8000);
      if (patch.via === 'voice' || patch.via === 'typed') c.via = patch.via;
      if (KINDS.includes(patch.kind)) c.kind = patch.kind;
      if (patch.kindSource === 'guess' || patch.kindSource === 'user') c.kindSource = patch.kindSource;
      if (patch.target !== undefined) { const t = cleanTarget(patch.target); if (t) c.target = t; }
      if (STATUS.includes(patch.status)) c.status = patch.status;
      if (patch.safety && typeof patch.safety === 'object') c.safety = { categories: (Array.isArray(patch.safety.categories) ? patch.safety.categories : []).filter(x => typeof x === 'string').slice(0, 12).map(x => x.slice(0, 40)), explain: cut(patch.safety.explain, 400) };
      if (patch.reason === null || typeof patch.reason === 'string') c.reason = patch.reason === null ? null : patch.reason.slice(0, 600);
      if (patch.reply === null || typeof patch.reply === 'string') c.reply = patch.reply === null ? null : patch.reply.slice(0, 4000);
      if (patch.routedTo === null) c.routedTo = null;
      else if (patch.routedTo && typeof patch.routedTo === 'object' && typeof patch.routedTo.pane_id === 'string' && PANE_ID.test(patch.routedTo.pane_id)) c.routedTo = { pane_id: patch.routedTo.pane_id, name: cut(patch.routedTo.name, 80) };
      if (Array.isArray(patch.candidates)) c.candidates = patch.candidates.filter(x => x && typeof x === 'object' && typeof x.pane_id === 'string' && PANE_ID.test(x.pane_id)).slice(0, 50).map(x => ({ pane_id: x.pane_id, name: x.name == null ? null : cut(x.name, 80) }));
      else if (patch.status !== undefined && c.status !== 'needs_ok') c.candidates = [];
      if (typeof patch.edited === 'boolean') c.edited = patch.edited;
      if (Array.isArray(patch.files)) { const files = cleanFiles(patch.files); if (files.length) c.files = files; else delete c.files; }
      if (patch.rating === null || RATINGS.includes(patch.rating)) c.rating = patch.rating;
      const steps = patch.steps === undefined ? undefined : cleanSteps(patch.steps);
      if (steps) c.steps = steps; else if (patch.steps === undefined && !old) c.steps = baseSteps(c.kind, c.status, c.reason, now);
      if (c.kind === 'remember' && patch.steps === undefined) c.steps = [];
      if (JSON.stringify({ ...c, updatedAt: 0 }) === (before ? JSON.stringify({ ...JSON.parse(before), updatedAt: 0 }) : null)) return copy(c);
      c.updatedAt = Math.max(now, old ? old.updatedAt : 0);
      rows.set(c.id, c);
      emit({ type: 'upsert', command: copy(c) });
      trim();
      return copy(c);
    },
    remove(id) { if (!rows.delete(id)) return false; emit({ type: 'remove', id }); return true; },
    dispose() { listeners.clear(); },
  };
  return api;
}

export function fromVoiceSnapshot(snap, { exists, now }) {
  if (!snap || !(snap.id > 0)) return null;
  const kind = KINDS.includes(snap.kind) ? snap.kind : 'do';
  const base = {
    id: snap.id, text: typeof snap.text === 'string' ? snap.text : '', via: snap.source === 'typed' ? 'typed' : 'voice',
    kind, kindSource: snap.kindSource === 'user' ? 'user' : 'guess', edited: snap.edited === true, heard: snap.edited === true && typeof snap.heard === 'string' && snap.heard !== snap.text ? snap.heard : null,
    target: snap.target ?? { scope: 'any' },
    safety: { categories: snap.safety?.categories ?? [], explain: snap.safety?.explain ?? '' },
  };
  switch (snap.state) {
    case 'heard': return exists ? { ...base, status: 'queued', reason: null, steps: baseSteps(kind, 'queued', null, now) } : null;
    case 'editing': return exists ? { ...base, status: 'queued', reason: 'Being edited.', steps: baseSteps(kind, 'queued', 'Being edited', now) } : null;
    case 'needs_click': { const why = snap.safety?.explain || 'It is on the safety list.'; return { ...base, status: 'needs_ok', reason: why, steps: baseSteps(kind, 'needs_ok', why, now) }; }
    case 'sent': return { ...base, status: kind === 'remember' ? 'todo' : 'sent', reason: null, steps: baseSteps(kind, 'sent', null, now) };
    case 'cancelled': return exists ? { ...base, status: 'not_done', reason: 'Cancelled before it was sent.', steps: baseSteps(kind, 'not_done', 'Cancelled', now) } : null;
    case 'error': { if (!exists) return null; const msg = snap.error?.message || 'It could not be sent.'; return { ...base, status: 'not_done', reason: msg, steps: baseSteps(kind, 'not_done', msg, now) }; }
    default: return null;
  }
}
