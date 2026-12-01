const LEAD = /^(orchestrator|lead|chief|pm)([-_. ]|$)|([-_. ])(orchestrator|lead|chief|pm)$/i;
export const isLeadName = name => typeof name === 'string' && LEAD.test(name.trim());

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function mentions(text, word) {
  if (typeof text !== 'string' || typeof word !== 'string') return false;
  const w = word.trim();
  if (w.length < 3 || w.length > 200) return false;      // a name that long is not a name (and would make V8 refuse the pattern)
  return new RegExp(`(?<![a-z0-9_-])${escapeRe(w)}(?![a-z0-9_-])`, 'i').test(text);
}

const cand = (p, w, t) => ({ pane_id: p.id, name: p.name ?? null, agent: p.agent ?? null, workspace: w.label ?? w.id, tab: t.label ?? t.id });

export function agentsOf(model) {
  const out = [];
  for (const w of model?.workspaces ?? []) for (const t of w.tabs ?? []) for (const p of t.panes ?? []) if (p.agent) out.push({ p, w, t });
  return out;
}

const addrOf = ({ p, w, t }) => ({ pane_id: p.id, name: p.name ?? null, agent: p.agent ?? null, workspace_id: w.id, workspace: w.label ?? w.id, tab_id: t.id, tab: t.label ?? t.id, status: p.status ?? 'unknown' });

const pick = (hit, how, extra = {}) => ({ ok: true, how, pane: addrOf(hit), ...extra });
const hold = (reason, stop, candidates = [], extra = {}) => ({ ok: false, kind: 'ambiguous', reason, stop, candidates, ...extra });
const fail = (reason, stop, extra = {}) => ({ ok: false, kind: 'missing', reason, stop, candidates: [], ...extra });

function spans(text, word) {
  if (typeof text !== 'string' || typeof word !== 'string' || word.trim().length < 3 || word.trim().length > 200) return [];
  let re; try { re = new RegExp(`(?<![a-z0-9_-])${escapeRe(word.trim())}(?![a-z0-9_-])`, 'gi'); } catch { return []; }
  const out = []; let m;
  while ((m = re.exec(text))) { out.push([m.index, m.index + m[0].length]); if (m[0].length === 0) re.lastIndex++; }
  return out;
}

/**
 * Agents whose names the text mentions. A shorter name is dropped only when every place it matches sits inside a match of a longer
 * matched name (so "ops" inside "sound ops" is one agent), never merely because it is a substring: "builder and builder-2" names two.
 */
const EVERYDAY = new Set(('all any run fix new old test tests status build check stop start help show list send make get set go do done work plan review merge ship open close push pull ' +
  'next last first now today later main base core main app web api dev prod live back front up down in out on off one two three agent agents tab tabs space spaces pane panes ' +
  'the and for with this that what who how why when where here there it me you we them they please yes no ok okay hello hi hey thanks thank all everything something nothing').split(/\s+/));
const isEveryday = name => EVERYDAY.has(String(name).trim().toLowerCase());
function addressed(text, word) {
  if (typeof text !== 'string' || typeof word !== 'string' || word.trim().length > 200) return [];
  let re; try { re = new RegExp(`(?<![a-z0-9_-])(?:tell|ask|to|hey|ping|message|msg|@)\\s*(?:the\\s+)?(${escapeRe(word.trim())})(?![a-z0-9_-])`, 'gi'); } catch { return []; }
  const out = []; let m;
  while ((m = re.exec(text))) { const s0 = m.index + m[0].length - m[1].length; out.push([s0, s0 + m[1].length]); }
  return out;
}
const spansFor = (text, name) => (isEveryday(name) ? addressed(text, name) : spans(text, name));

function named(list, text) {
  let hits = list.filter(x => x.p.name).map(x => ({ x, at: spansFor(text, x.p.name) })).filter(h => h.at.length);
  if (hits.some(h => !isEveryday(h.x.p.name))) hits = hits.filter(h => !isEveryday(h.x.p.name));
  return hits.filter(a => !hits.some(b => b !== a && b.x.p.name.length > a.x.p.name.length
    && a.at.every(([s0, e0]) => b.at.some(([s1, e1]) => s0 >= s1 && e0 <= e1)))).map(h => h.x);
}

function withinList(list, text, where) {
  const leads = list.filter(x => isLeadName(x.p.name));
  if (leads.length === 1) return pick(leads[0], 'lead');
  if (leads.length > 1) return hold(`There is more than one lead in ${where}.`, 'orchestrator', leads.map(x => cand(x.p, x.w, x.t)));
  const names = named(list, text);
  if (names.length === 1) return pick(names[0], 'named');
  if (names.length > 1) return hold(`The command names more than one agent in ${where}.`, 'agent', names.map(x => cand(x.p, x.w, x.t)));
  if (list.length === 1) return pick(list[0], 'single');
  if (list.length === 0) return fail(`There is no agent in ${where}.`, 'agent');
  return hold(`There are ${list.length} agents in ${where} and none is the lead. Say which one.`, 'orchestrator', list.map(x => cand(x.p, x.w, x.t)));
}

/**
 * @param {Record<string, any>} model buildModel() output
 * @param {{text?:string, target?:{scope:string, pane_id?:string, tab_id?:string, workspace_id?:string}}} cmd
 * @returns {{ok:boolean, how?:string, pane?:Record<string, any>, via?:string, kind?:string, reason?:string, stop?:string, candidates?:Record<string, any>[], bypassed?:boolean, scope?:string}}
 *   how: explicit (a pane id was given), lead, named, single, text
 */
export function resolve(model, cmd = {}) {
  const text = typeof cmd.text === 'string' ? cmd.text : '';
  const target = cmd.target && typeof cmd.target === 'object' ? cmd.target : { scope: 'any' };
  const all = agentsOf(model);

  if (target.scope === 'pane') {
    const hit = all.find(x => x.p.id === target.pane_id);
    if (hit) return pick(hit, 'explicit', { bypassed: true });
    for (const w of model?.workspaces ?? []) for (const t of w.tabs ?? []) if ((t.panes ?? []).some(p => p.id === target.pane_id)) return fail('That pane is not running an agent.', 'agent', { bypassed: true });
    return fail('That pane is not there any more.', 'agent', { bypassed: true });
  }
  if (target.scope === 'tab') {
    const tab = (model?.workspaces ?? []).flatMap(w => (w.tabs ?? []).map(t => ({ w, t }))).find(x => x.t.id === target.tab_id);
    if (!tab) return fail('That tab is not there any more.', 'tab', { bypassed: true });
    const list = all.filter(x => x.t.id === tab.t.id);
    const r = withinList(list, text, `the ${tab.t.label ?? tab.t.id} tab`);
    return { ...r, bypassed: true, scope: 'tab' };
  }
  if (target.scope === 'workspace') {
    const ws = (model?.workspaces ?? []).find(w => w.id === target.workspace_id);
    if (!ws) return fail('That space is not there any more.', 'space', { bypassed: true });
    const list = all.filter(x => x.w.id === ws.id);
    const leads = list.filter(x => isLeadName(x.p.name));
    if (leads.length === 1) return { ...pick(leads[0], 'lead'), bypassed: true, scope: 'workspace' };
    if (leads.length > 1) return { ...hold(`There is more than one lead in the ${ws.label ?? ws.id} space.`, 'orchestrator', leads.map(x => cand(x.p, x.w, x.t))), bypassed: true, scope: 'workspace' };
    if (list.length === 1) return { ...pick(list[0], 'single'), bypassed: true, scope: 'workspace' };
    if (list.length === 0) return { ...fail(`There is no agent in the ${ws.label ?? ws.id} space.`, 'space'), bypassed: true, scope: 'workspace' };
    return { ...hold(`The ${ws.label ?? ws.id} space has ${list.length} agents and no lead. Say which one.`, 'orchestrator', list.map(x => cand(x.p, x.w, x.t))), bypassed: true, scope: 'workspace' };
  }

  const byName = named(all, text);
  if (byName.length === 1) return pick(byName[0], 'text', { scope: 'any' });
  if (byName.length > 1) return hold('The command names more than one agent.', 'agent', byName.map(x => cand(x.p, x.w, x.t)), { scope: 'any' });

  const tabs = [];
  const spaces = [];
  for (const w of model?.workspaces ?? []) {
    if (mentions(text, w.label)) spaces.push(w);
    for (const t of w.tabs ?? []) if (mentions(text, t.label)) tabs.push({ w, t });
  }
  if (tabs.length > 1) return hold('More than one tab matches the words.', 'tab', tabs.map(x => ({ tab_id: x.t.id, tab: x.t.label, workspace: x.w.label ?? x.w.id })), { scope: 'any' });
  if (tabs.length === 1) {
    if (spaces.length && !spaces.some(w => w.id === tabs[0].w.id)) return hold('The tab and the space in the words do not go together.', 'space', [{ tab_id: tabs[0].t.id, tab: tabs[0].t.label, workspace: tabs[0].w.label ?? tabs[0].w.id }, ...spaces.map(w => ({ workspace_id: w.id, workspace: w.label ?? w.id }))], { scope: 'any' });
    const r = withinList(all.filter(x => x.t.id === tabs[0].t.id), text, `the ${tabs[0].t.label ?? tabs[0].t.id} tab`);
    return { ...r, scope: 'any' };
  }
  if (spaces.length > 1) return hold('More than one space matches the words.', 'space', spaces.map(w => ({ workspace_id: w.id, workspace: w.label ?? w.id })), { scope: 'any' });
  if (spaces.length === 1) {
    const list = all.filter(x => x.w.id === spaces[0].id);
    const leads = list.filter(x => isLeadName(x.p.name));
    if (leads.length === 1) return { ...pick(leads[0], 'lead'), scope: 'any' };
    if (leads.length > 1) return { ...hold(`There is more than one lead in the ${spaces[0].label ?? spaces[0].id} space.`, 'orchestrator', leads.map(x => cand(x.p, x.w, x.t))), scope: 'any' };
    if (list.length === 1) return { ...pick(list[0], 'single'), scope: 'any' };
    return { ...hold(`The ${spaces[0].label ?? spaces[0].id} space has no lead. Say which agent.`, 'orchestrator', list.map(x => cand(x.p, x.w, x.t))), scope: 'any' };
  }
  return { ok: false, kind: 'undecided', reason: 'The words do not name an agent, a tab or a space.', stop: 'secretary', candidates: [], scope: 'any' };
}

export function stepsFor(r, { at = '', phase = 'routing' } = {}) {
  const cut = s => (typeof s === 'string' ? s.slice(0, 120) : '');
  const S = (key, state, note = '') => ({ key, state, note: cut(note) });
  const t = at ? `, ${at}` : '';
  const phaseAgent = { routing: 'now', sent: 'now', done: 'done', stop: 'stop' }[phase] ?? 'now';
  if (!r.ok) {
    const order = ['secretary', 'space', 'tab', 'orchestrator', 'agent'];
    const stopAt = order.includes(r.stop) ? r.stop : 'secretary';
    const bypass = r.bypassed;
    return order.map(k => {
      const i = order.indexOf(k), j = order.indexOf(stopAt);
      if (k === 'secretary' && bypass) return S(k, 'bypassed', 'Bypassed by explicit target');
      if (i < j) return S(k, bypass && k !== 'secretary' ? 'bypassed' : 'done', '');
      if (i === j) return S(k, 'stop', r.kind === 'ambiguous' ? 'Needs your OK' : r.reason);
      return S(k, 'todo', '');
    });
  }
  const p = r.pane;
  const secretary = r.how === 'explicit' || r.bypassed ? S('secretary', 'bypassed', 'Bypassed by explicit target') : S('secretary', 'done', `Read it${t}`);
  const space = S('space', 'done', p.workspace);
  const tab = S('tab', 'done', p.tab);
  if (r.how === 'explicit') return [secretary, S('space', 'bypassed', p.workspace), S('tab', 'bypassed', p.tab), S('orchestrator', 'bypassed', ''), S('agent', phaseAgent, `${p.name ?? p.pane_id}${phase === 'done' ? ', answered' : ''}`)];
  if (r.how === 'lead') return [secretary, space, tab, S('orchestrator', phaseAgent, `${p.name ?? p.pane_id}${phase === 'done' ? ', answered' : ''}`), S('agent', 'bypassed', 'The lead handles it')];
  return [secretary, space, tab, S('orchestrator', 'bypassed', ''), S('agent', phaseAgent, `${p.name ?? p.pane_id}${phase === 'done' ? ', answered' : ''}`)];
}
