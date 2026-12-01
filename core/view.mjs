export const DIVIDER_RE = /^[\s\-–—_=.~*]{3,}$/;
/** @param {unknown} name */
export const isDivider = name => DIVIDER_RE.test(String(name ?? ''));
export const MAX_HIDDEN = 200;
export const DEFAULT_VIEW = Object.freeze({ showDividers: false, hiddenSpaces: Object.freeze([]) });

/** @param {unknown} v */
const label = v => String(v ?? '').trim().slice(0, 80);

/** @param {*} v @param {{showDividers:boolean, hiddenSpaces:readonly string[]}} [base] */
export function cleanView(v, base = DEFAULT_VIEW) {
  const out = { showDividers: base.showDividers === true, hiddenSpaces: [...(base.hiddenSpaces ?? [])] };
  if (v && typeof v === 'object') {
    if (typeof v.showDividers === 'boolean') out.showDividers = v.showDividers;
    if (Array.isArray(v.hiddenSpaces)) out.hiddenSpaces = [...new Set(v.hiddenSpaces.filter((/** @type {unknown} */ x) => typeof x === 'string').map(label).filter(Boolean))].slice(0, MAX_HIDDEN);
  }
  return out;
}

/** @param {*} view @param {*} req */
export function changeView(view, req) {
  const next = cleanView(view);
  if (req && typeof req === 'object') {
    if (typeof req.showDividers === 'boolean') next.showDividers = req.showDividers;
    if (typeof req.hide === 'string' && label(req.hide) && !next.hiddenSpaces.includes(label(req.hide))) next.hiddenSpaces = [...next.hiddenSpaces, label(req.hide)].slice(0, MAX_HIDDEN);
    if (typeof req.show === 'string') next.hiddenSpaces = next.hiddenSpaces.filter(n => n !== label(req.show));
  }
  return next;
}

/** @param {Record<string, any>[]} workspaces @param {Record<string, any>} base */
function recount(workspaces, base) {
  /** @type {Record<string, number>} */
  const byStatus = {}; let tabs = 0, panes = 0, agents = 0;
  for (const w of workspaces) for (const t of w.tabs ?? []) { tabs++; for (const p of t.panes ?? []) { panes++; if (p.agent) { agents++; byStatus[p.status] = (byStatus[p.status] ?? 0) + 1; } } }
  return { ...base, workspaces: workspaces.length, tabs, panes, agents, byStatus };
}

/**
 * @param {Record<string, any>|null|undefined} model @param {*} view
 * @returns the model without the spaces the view hides, plus `hidden: [{id, label, divider, why}]` and `view`. A missing model stays missing.
 */
export function applyView(model, view) {
  if (!model || !Array.isArray(model.workspaces)) return model;
  const v = cleanView(view);
  const hiddenNames = new Set(v.hiddenSpaces);
  const shown = [], hidden = [];
  for (const w of model.workspaces) {
    const divider = isDivider(w.label);
    if (divider && !v.showDividers) hidden.push({ id: w.id, label: w.label ?? '', divider: true, why: 'divider' });
    else if (hiddenNames.has(label(w.label))) hidden.push({ id: w.id, label: w.label ?? '', divider, why: 'hidden' });
    else shown.push(w);
  }
  return { ...model, counts: recount(shown, model.counts), workspaces: shown, hidden, view: v };
}
