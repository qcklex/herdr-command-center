// A fixed model snapshot (the shape core/model.mjs buildModel() returns) for resolver and dispatcher tests. No herdr involved.
const pane = (id, name, agent = 'claude', status = 'idle') => ({ id, name, agent: name === null && agent === 'claude' ? null : agent, status, title: null, cwd: null, focused: false });
const tab = (id, label, panes) => ({ id, label, number: 1, status: 'idle', focused: false, paneCount: panes.length, panes });
const ws = (id, label, tabs) => ({ id, label, number: 1, status: 'idle', focused: false, paneCount: 0, tabCount: tabs.length, worktree: null, tabs });

export function fixtureModel() {
  return {
    version: 'test', protocol: 1, focused: { workspace: null, tab: null, pane: null }, counts: {},
    workspaces: [
      ws('w1', 'Acme', [
        tab('w1:t1', 'Growth', [pane('w1:p1', 'growth-pm'), pane('w1:p2', 'growth-writer')]),
        tab('w1:t2', 'Design', [pane('w1:p3', 'design-a'), pane('w1:p4', null, null)]),
      ]),
      ws('w2', 'Festival', [
        tab('w2:t1', 'Tech', [pane('w2:p1', 'festival-lead'), pane('w2:p2', 'sound-ops')]),
        tab('w2:t2', 'Admin', [pane('w2:p3', 'admin-a'), pane('w2:p4', 'admin-b')]),
      ]),
      ws('w3', 'Solo', [tab('w3:t1', 'Main', [pane('w3:p1', 'solo-agent')])]),
    ],
  };
}
export const paneOf = (model, id) => { for (const w of model.workspaces) for (const t of w.tabs) for (const p of t.panes) if (p.id === id) return p; return null; };
