import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../core/model.mjs';

const snap = {
  version: '0.9.3', protocol: 22, focused_workspace_id: 'w2', focused_tab_id: 'w2:t1', focused_pane_id: 'w2:p2',
  workspaces: [
    { workspace_id: 'w2', number: 2, label: 'Two', agent_status: 'working', focused: true, pane_count: 2, tab_count: 1 },
    { workspace_id: 'w1', number: 1, label: 'One', agent_status: 'unknown', focused: false, pane_count: 1, tab_count: 2 },
  ],
  tabs: [
    { tab_id: 'w2:t1', workspace_id: 'w2', number: 1, label: 'Main', agent_status: 'working', focused: true, pane_count: 2 },
    { tab_id: 'w1:t2', workspace_id: 'w1', number: 2, label: 'B', agent_status: 'unknown', focused: false, pane_count: 0 },
    { tab_id: 'w1:t1', workspace_id: 'w1', number: 1, label: 'A', agent_status: 'unknown', focused: false, pane_count: 1 },
  ],
  panes: [
    { pane_id: 'w2:p1', workspace_id: 'w2', tab_id: 'w2:t1', agent: 'claude', agent_status: 'working', foreground_cwd: '/x' },
    { pane_id: 'w2:p2', workspace_id: 'w2', tab_id: 'w2:t1', agent_status: 'unknown', focused: true, cwd: '/y' },
    { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t1', agent_status: 'unknown' },
  ],
  agents: [{ pane_id: 'w2:p1', name: 'lead', agent: 'claude', agent_status: 'working' }],
  layouts: [],
};

test('workspaces ordered by number, tabs keep snapshot order (tab.move does not renumber), panes grouped under their tab', () => {
  const m = buildModel(snap);
  assert.deepEqual(m.workspaces.map(w => w.id), ['w1', 'w2']);
  assert.deepEqual(m.workspaces[0].tabs.map(t => t.id), ['w1:t2', 'w1:t1']);
  assert.equal(m.workspaces[1].tabs[0].panes.length, 2);
});

test('agent name joins from agents by pane id; cwd prefers foreground_cwd', () => {
  const p = buildModel(snap).workspaces[1].tabs[0].panes[0];
  assert.equal(p.name, 'lead'); assert.equal(p.agent, 'claude'); assert.equal(p.cwd, '/x');
  assert.equal(buildModel(snap).workspaces[1].tabs[0].panes[1].cwd, '/y');
});

test('counts: only panes with an agent count as agents, grouped by status', () => {
  const c = buildModel(snap).counts;
  assert.deepEqual(c, { workspaces: 2, tabs: 3, panes: 3, agents: 1, byStatus: { working: 1 } });
});

test('focus ids and version carry through; empty snapshot is an empty model', () => {
  assert.equal(buildModel(snap).focused.pane, 'w2:p2');
  const e = buildModel({ version: '0.9.3', protocol: 22, workspaces: [], tabs: [], panes: [], layouts: [], agents: [] });
  assert.equal(e.counts.workspaces, 0); assert.deepEqual(e.workspaces, []); assert.equal(e.focused.workspace, null);
});

test('same snapshot gives identical JSON (change detection relies on it)', () => {
  assert.equal(JSON.stringify(buildModel(snap)), JSON.stringify(buildModel(structuredClone(snap))));
});
