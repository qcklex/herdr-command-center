/** @typedef {Record<string, any>} Raw one herdr record, as the socket sends it */

/** @param {Raw[]|undefined} list @param {string} key @returns {Map<any, Raw[]>} */
const group = (list, key) => {
  const m = new Map();
  for (const x of list ?? []) { const k = x[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
};
/** @param {Raw} a @param {Raw} b */
const byNumber = (a, b) => (a.number ?? 0) - (b.number ?? 0);

/** @param {Raw} p @param {Raw} [agent] */
export function paneView(p, agent) {
  return {
    id: p.pane_id,
    status: p.agent_status ?? 'unknown',
    agent: p.agent ?? null,
    name: agent?.name ?? null,
    title: p.title ?? p.terminal_title_stripped ?? p.label ?? null,
    cwd: p.foreground_cwd ?? p.cwd ?? null,
    focused: !!p.focused,
  };
}

/** @param {Raw} s a herdr snapshot */
export function buildModel(s) {
  /** @type {Map<any, Raw>} */
  const agents = new Map((s.agents ?? []).map((/** @type {Raw} */ a) => [a.pane_id, a]));
  const panesByTab = group(s.panes, 'tab_id');
  const tabsByWs = group(s.tabs, 'workspace_id');
  /** @type {Record<string, number>} */
  const byStatus = {};
  let paneTotal = 0, agentTotal = 0, tabTotal = 0;
  const workspaces = [...(s.workspaces ?? [])].sort(byNumber).map(w => {
    const tabs = [...(tabsByWs.get(w.workspace_id) ?? [])].map(t => {
      const panes = (panesByTab.get(t.tab_id) ?? []).map(p => paneView(p, agents.get(p.pane_id)));
      for (const p of panes) { paneTotal++; if (p.agent) { agentTotal++; byStatus[p.status] = (byStatus[p.status] ?? 0) + 1; } }
      tabTotal++;
      return { id: t.tab_id, label: t.label, number: t.number, status: t.agent_status ?? 'unknown', focused: !!t.focused, paneCount: t.pane_count ?? panes.length, panes };
    });
    return { id: w.workspace_id, label: w.label, number: w.number, status: w.agent_status ?? 'unknown', focused: !!w.focused, paneCount: w.pane_count ?? 0, tabCount: w.tab_count ?? tabs.length, worktree: w.worktree ?? null, tabs };
  });
  return {
    version: s.version ?? null,
    protocol: s.protocol ?? null,
    focused: { workspace: s.focused_workspace_id ?? null, tab: s.focused_tab_id ?? null, pane: s.focused_pane_id ?? null },
    counts: { workspaces: workspaces.length, tabs: tabTotal, panes: paneTotal, agents: agentTotal, byStatus },
    workspaces,
  };
}
