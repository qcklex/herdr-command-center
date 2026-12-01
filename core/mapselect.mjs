import { resolve } from './resolver.mjs';

export const SELECT_TTL_MS = 10 * 60 * 1000;
const clean = (v, n) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export class SelectError extends Error { constructor(message, field) { super(message); this.code = 'bad_params'; this.field = field; } }

export function createMapSelect({ getModel, now = () => Date.now() }) {
  let sel = null;
  const live = () => (sel && now() - sel.at <= SELECT_TTL_MS ? sel : null);
  const api = {
    /** @param {{workspace_id:string}|{tab_id:string}|{pane_id:string}|null} t what the user selected on the map: a space, a tab or an agent */
    set(t) {
      if (!t) { sel = null; return null; }
      const given = ['workspace_id', 'tab_id', 'pane_id'].filter(k => t[k] !== undefined && t[k] !== null);
      if (given.length !== 1) throw new SelectError('give exactly one of workspace_id, tab_id or pane_id', 'workspace_id');
      const k = given[0], scope = k === 'workspace_id' ? 'workspace' : k === 'tab_id' ? 'tab' : 'pane';
      const c = cleanTarget({ scope, [k]: t[k] });
      if (!c) throw new SelectError(`${k} must be a ${scope === 'workspace' ? 'space' : scope === 'tab' ? 'tab' : 'pane'} id`, k);
      sel = { target: c, at: now() };
      return api.target();
    },
    target() {
      const s = live(); if (!s) return null;
      const d = api.describe();
      const label = d?.ok ? `${d.space} › ${d.orchestrator.name}` : d?.space ? `${d.space}` : null;
      return { ...s.target, ...(label && label.length <= 80 && { label }) };
    },
    /** @returns {Record<string, any>|null} */
    describe() {
      const s = live(); if (!s) return null;
      const model = getModel(); const t = s.target;
      const wsOf = (m => t.scope === 'workspace' ? (m?.workspaces ?? []).find(w => w.id === t.workspace_id)
        : (m?.workspaces ?? []).find(w => (w.tabs ?? []).some(tb => t.scope === 'tab' ? tb.id === t.tab_id : (tb.panes ?? []).some(p => p.id === t.pane_id))))(model);
      const id = t.workspace_id ?? t.tab_id ?? t.pane_id;
      if (!wsOf) return { scope: t.scope, id, space: null, ok: false, note: `That ${t.scope === 'workspace' ? 'space' : t.scope} is not there any more. Words go to the Spaces Orchestrator.` };
      const space = clean(wsOf.label ?? wsOf.id, 80);
      const r = resolve(model, { text: '', target: t });
      const base = { scope: t.scope, id, workspace_id: wsOf.id, space };
      if (r.ok) return { ...base, ok: true, orchestrator: { name: clean(r.pane.name ?? r.pane.pane_id, 80), pane_id: r.pane.pane_id, tab: clean(r.pane.tab, 80), status: r.pane.status ?? 'unknown' }, how: r.how };
      return { ...base, ok: false, note: clean(r.reason, 200) + (r.candidates?.length ? ' You will be asked which one.' : '') };
    },
  };
  return api;
}

import { cleanTarget } from './commands.mjs';
export function createChosenTarget({ now = () => Date.now() } = {}) {
  let sel = null;
  const live = () => (sel && now() - sel.at <= SELECT_TTL_MS ? sel : null);
  return {
    /** @param {Record<string, any>|null} t a command target ({scope:'any'} or null clears it) */
    set(t) {
      if (t === null || t === undefined) { sel = null; return null; }
      const c = cleanTarget(t);
      if (!c) throw new SelectError('target is not one the app understands', 'target');
      if (c.scope === 'any') { sel = null; return null; }
      sel = { target: c, at: now() }; return c;
    },
    target() { const s = live(); return s ? { ...s.target } : null; },
  };
}
