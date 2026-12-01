export class ActionError extends Error {
  /** @param {string} code  not_armed | unknown_action | bad_params | unknown_target | no_model |
   *                        confirm_required | confirm_group_required | foreign_confirm_required | herdr_error | internal */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
    if (extra.herdrCode) this.herdrCode = extra.herdrCode;
    if (extra.field) this.field = extra.field;
  }
}

const MAX_LABEL = 80;
const MAX_CWD = 1024;
const MAX_INDEX = 10000;
const WS_ID = /^w[A-Za-z0-9_-]{1,32}$/;
const TAB_ID = /^w[A-Za-z0-9_-]{1,32}:t[A-Za-z0-9_-]{1,32}$/;
const PANE_ID = /^w[A-Za-z0-9_-]{1,32}:p[A-Za-z0-9_-]{1,32}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SPOOF = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0\u2800]|(?! )\p{Zs}/u;

const bad = (field, message) => new ActionError('bad_params', `${field}: ${message}`, { field });
const oneOf = (v, f, list) => { if (typeof v !== 'string' || !list.includes(v)) throw bad(f, `must be one of ${list.slice(0, 8).join(', ')}${list.length > 8 ? ', ...' : ''}`); return v; };
const textOf = (v, f, max) => {
  if (typeof v !== 'string') throw bad(f, 'must be a string');
  if (!v.length) throw bad(f, 'must not be empty');
  if (v.length > max) throw bad(f, `must be at most ${max} characters`);
  if (/[\p{Cc}]/u.test(v.replace(/[\n\t]/g, ''))) throw bad(f, 'must not contain control characters other than tab and line break');
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(v)) throw bad(f, 'must not contain invisible or direction-changing characters');
  return v;
};
export const AGENT_KINDS = ['pi', 'claude', 'codex', 'gemini', 'cursor', 'devin', 'agy', 'cline', 'omp', 'mastracode', 'opencode', 'copilot', 'kimi', 'kiro', 'droid', 'amp', 'grok', 'hermes', 'kilo', 'qodercli', 'qwen', 'letta', 'maki', 'muse'];
const NAMED_KEY = /^(?:enter|return|tab|space|backspace|delete|insert|up|down|left|right|home|end|pageup|pagedown|f(?:[1-9]|1[0-2]))$/i;
const MOD_KEY = /^(?:[CM]-|(?:ctrl|alt|meta)\+)([A-Za-z0-9]|[A-Za-z]{2,9})$/;
/** @returns {{danger:boolean}|null} null when the name is not one the app sends. */
export function keyInfo(k) {
  if (typeof k !== 'string' || !k || k.length > 16) return null;
  if (/^(?:esc|escape)$/i.test(k)) return { danger: true };
  if (NAMED_KEY.test(k)) return { danger: false };
  if (k.length === 1 && /[\x21-\x7e]/.test(k)) return { danger: false };
  const m = MOD_KEY.exec(k);
  if (m && (m[1].length === 1 || NAMED_KEY.test(m[1]))) return { danger: true };
  return null;
}

const T = {
  label(v, f) {
    if (typeof v !== 'string') throw bad(f, 'must be a string');
    const s = v.trim();
    if (!s) throw bad(f, 'must not be empty');
    if (s.length > MAX_LABEL) throw bad(f, `must be at most ${MAX_LABEL} characters`);
    if (CONTROL.test(s) || SPOOF.test(s)) throw bad(f, 'must not contain control, invisible or direction-changing characters');
    return s;
  },
  cwd(v, f) {
    if (typeof v !== 'string') throw bad(f, 'must be a string');
    if (!v.startsWith('/')) throw bad(f, 'must be an absolute path');
    if (v.length > MAX_CWD) throw bad(f, `must be at most ${MAX_CWD} characters`);
    if (CONTROL.test(v)) throw bad(f, 'must not contain control characters');
    return v;
  },
  bool(v, f) { if (typeof v !== 'boolean') throw bad(f, 'must be true or false'); return v; },
  index(v, f) {
    if (!Number.isInteger(v)) throw bad(f, 'must be an integer');
    if (v < 0 || v > MAX_INDEX) throw bad(f, `must be between 0 and ${MAX_INDEX}`);
    return v;
  },
  workspaceId(v, f) {
    if (typeof v !== 'string' || !WS_ID.test(v)) throw bad(f, 'is not a herdr workspace id');
    return v;
  },
  tabId(v, f) {
    if (typeof v !== 'string' || !TAB_ID.test(v)) throw bad(f, 'is not a herdr tab id');
    return v;
  },
  paneId(v, f) {
    if (typeof v !== 'string' || !PANE_ID.test(v)) throw bad(f, 'is not a herdr pane id');
    return v;
  },
  dir2: (v, f) => oneOf(v, f, ['right', 'down']),
  dir4: (v, f) => oneOf(v, f, ['left', 'right', 'up', 'down']),
  zoomMode: (v, f) => oneOf(v, f, ['on', 'off', 'toggle']),
  moveTo: (v, f) => oneOf(v, f, ['tab', 'new_tab', 'new_workspace']),
  readSource: (v, f) => oneOf(v, f, ['visible', 'recent', 'recent_unwrapped', 'detection']),
  agentKind: (v, f) => oneOf(v, f, AGENT_KINDS),
  ratio(v, f) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0.01 || v > 0.5) throw bad(f, 'must be a number from 0.01 to 0.5');
    return v;
  },
  lines(v, f) {
    if (!Number.isInteger(v) || v < 1 || v > 1000) throw bad(f, 'must be a whole number from 1 to 1000');
    return v;
  },
  waitMs(v, f) {
    if (!Number.isInteger(v) || v < 100 || v > 60000) throw bad(f, 'must be a whole number of milliseconds from 100 to 60000');
    return v;
  },
  states(v, f) {
    if (!Array.isArray(v) || v.length === 0 || v.length > 4) throw bad(f, 'must be a list of one to four states');
    const out = v.map(x => oneOf(x, f, ['idle', 'working', 'blocked', 'done']));
    if (new Set(out).size !== out.length) throw bad(f, 'must not repeat a state');
    return out;
  },
  text(v, f) { return textOf(v, f, 4000); },
  prompt(v, f) { return textOf(v, f, 8000); },
  keys(v, f) {
    if (!Array.isArray(v) || v.length === 0 || v.length > 16) throw bad(f, 'must be a list of one to sixteen keys');
    return v.map(k => { if (!keyInfo(k)) throw bad(f, `not a key name the app sends: ${typeof k === 'string' ? JSON.stringify(k.slice(0, 20)) : typeof k}`); return k; });
  },
  layout(v, f) {
    let panes = 0;
    const walk = (n, depth) => {
      if (!n || typeof n !== 'object' || Array.isArray(n)) throw bad(f, 'every layout node must be an object');
      if (depth > 6) throw bad(f, 'is nested more than 6 levels deep');
      if (n.type === 'pane') {
        for (const k of Object.keys(n)) if (!['type', 'label', 'cwd'].includes(k)) throw bad(f, `a pane node may only have label and cwd, not ${JSON.stringify(k.slice(0, 20))}`);
        if (++panes > 16) throw bad(f, 'has more than 16 panes');
        return { type: 'pane', ...(n.label !== undefined && { label: T.label(n.label, `${f}.label`) }), ...(n.cwd !== undefined && { cwd: T.cwd(n.cwd, `${f}.cwd`) }) };
      }
      if (n.type === 'split') {
        for (const k of Object.keys(n)) if (!['type', 'direction', 'ratio', 'first', 'second'].includes(k)) throw bad(f, `a split node may only have direction, ratio, first and second, not ${JSON.stringify(k.slice(0, 20))}`);
        if (typeof n.ratio !== 'number' || !Number.isFinite(n.ratio) || n.ratio < 0.1 || n.ratio > 0.9) throw bad(f, 'a split ratio must be a number from 0.1 to 0.9');
        return { type: 'split', direction: oneOf(n.direction, f, ['right', 'down']), ratio: n.ratio, first: walk(n.first, depth + 1), second: walk(n.second, depth + 1) };
      }
      throw bad(f, 'a node type must be pane or split');
    };
    const out = walk(v, 1);
    return out;
  },
  branch(v, f) {
    if (typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(v) || v.includes('..') || v.endsWith('/') || v.endsWith('.lock')) throw bad(f, 'is not a plain branch name');
    return v;
  },
  sound: (v, f) => oneOf(v, f, ['none', 'done', 'request']),
  toast: (v, f) => {
    if (typeof v !== 'string' || !v.trim() || v.length > 200 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)) throw bad(f, 'must be one line of text, at most 200 characters');
    return v.trim();
  },
  workspaceIdList(v, f) {
    if (!Array.isArray(v) || v.length === 0) throw bad(f, 'must be a non-empty list of workspace ids');
    if (v.length > 200) throw bad(f, 'too many ids');
    const out = v.map(x => T.workspaceId(x, f));
    if (new Set(out).size !== out.length) throw bad(f, 'must not repeat an id');
    return out;
  },
};
const TYPE_NAME = { layout: 'object', branch: 'string', sound: 'string', toast: 'string', label: 'string', cwd: 'string', bool: 'boolean', index: 'integer', workspaceId: 'string', tabId: 'string', workspaceIdList: 'string[]',
  paneId: 'string', dir2: 'string', dir4: 'string', zoomMode: 'string', moveTo: 'string', readSource: 'string', agentKind: 'string', ratio: 'number', lines: 'integer', waitMs: 'integer', states: 'string[]', text: 'string', prompt: 'string', keys: 'string[]' };

const findWorkspace = (m, id) => m?.workspaces?.find(w => w.id === id) ?? null;
const findTab = (m, id) => {
  for (const w of m?.workspaces ?? []) { const t = w.tabs?.find(x => x.id === id); if (t) return { ws: w, tab: t }; }
  return null;
};
const findPane = (m, id) => {
  for (const w of m?.workspaces ?? []) for (const t of w.tabs ?? []) { const p = t.panes?.find(x => x.id === id); if (p) return { ws: w, tab: t, pane: p }; }
  return null;
};
const paneCountOf = o => o.tabs ? o.tabs.reduce((n, t) => n + (t.panes?.length ?? t.paneCount ?? 0), 0) : (o.panes?.length ?? o.paneCount ?? 0);
const agentNamesOf = o => {
  const panes = o.tabs ? o.tabs.flatMap(t => t.panes ?? []) : (o.panes ?? []);
  return panes.filter(p => p.agent).map(p => p.name || p.agent);
};

const ACTIONS = {
  'workspace.create': {
    label: 'New workspace', group: 'workspace', destructive: false,
    params: [['label', 'label', true], ['cwd', 'cwd', false], ['focus', 'bool', false]],
    method: 'workspace.create', call: p => ({ label: p.label, ...(p.cwd !== undefined && { cwd: p.cwd }), ...(p.focus !== undefined && { focus: p.focus }) }),
  },
  'workspace.rename': {
    label: 'Rename workspace', group: 'workspace', destructive: false,
    params: [['workspace_id', 'workspaceId', true], ['label', 'label', true]],
    target: { param: 'workspace_id', kind: 'workspace' },
    method: 'workspace.rename', call: p => ({ workspace_id: p.workspace_id, label: p.label }),
  },
  'workspace.focus': {
    label: 'Focus workspace', group: 'workspace', destructive: false,
    params: [['workspace_id', 'workspaceId', true]],
    target: { param: 'workspace_id', kind: 'workspace' },
    method: 'workspace.focus', call: p => ({ workspace_id: p.workspace_id }),
  },
  'workspace.move': {
    label: 'Move workspace', group: 'workspace', destructive: false,
    params: [['workspace_id', 'workspaceId', true], ['insert_index', 'index', true]],
    target: { param: 'workspace_id', kind: 'workspace' },
    method: 'workspace.move', call: p => ({ workspace_id: p.workspace_id, insert_index: p.insert_index }),
  },
  'workspace.move_block': {
    label: 'Move workspaces as a block', group: 'workspace', destructive: false,
    params: [['workspace_ids', 'workspaceIdList', true], ['before_workspace_id', 'workspaceId', false]],
    targets: [{ param: 'workspace_ids', kind: 'workspace', list: true }, { param: 'before_workspace_id', kind: 'workspace' }],
    method: 'workspace.move_block', call: p => ({ workspace_ids: p.workspace_ids, ...(p.before_workspace_id !== undefined && { before_workspace_id: p.before_workspace_id }) }),
  },
  'workspace.close': {
    label: 'Close workspace', group: 'workspace', destructive: true, notes: 'close_group needs a second typed confirm: ctx.confirmGroup === "group"',
    params: [['workspace_id', 'workspaceId', true], ['close_group', 'bool', false]],
    target: { param: 'workspace_id', kind: 'workspace' },
    method: 'workspace.close', call: p => ({ workspace_id: p.workspace_id, ...(p.close_group !== undefined && { close_group: p.close_group }) }),
  },
  'tab.create': {
    label: 'New tab', group: 'tab', destructive: false,
    params: [['workspace_id', 'workspaceId', true], ['label', 'label', true], ['cwd', 'cwd', false], ['focus', 'bool', false]],
    target: { param: 'workspace_id', kind: 'workspace' },
    method: 'tab.create', call: p => ({ workspace_id: p.workspace_id, label: p.label, ...(p.cwd !== undefined && { cwd: p.cwd }), ...(p.focus !== undefined && { focus: p.focus }) }),
  },
  'tab.rename': {
    label: 'Rename tab', group: 'tab', destructive: false,
    params: [['tab_id', 'tabId', true], ['label', 'label', true]],
    target: { param: 'tab_id', kind: 'tab' },
    method: 'tab.rename', call: p => ({ tab_id: p.tab_id, label: p.label }),
  },
  'tab.focus': {
    label: 'Focus tab', group: 'tab', destructive: false,
    params: [['tab_id', 'tabId', true]],
    target: { param: 'tab_id', kind: 'tab' },
    method: 'tab.focus', call: p => ({ tab_id: p.tab_id }),
  },
  'tab.move': {
    label: 'Move tab', group: 'tab', destructive: false,
    params: [['tab_id', 'tabId', true], ['insert_index', 'index', true]],
    target: { param: 'tab_id', kind: 'tab' },
    method: 'tab.move', call: p => ({ tab_id: p.tab_id, insert_index: p.insert_index }),
  },
  'tab.close': {
    label: 'Close tab', group: 'tab', destructive: true,
    params: [['tab_id', 'tabId', true]],
    target: { param: 'tab_id', kind: 'tab' },
    method: 'tab.close', call: p => ({ tab_id: p.tab_id }),
  },
};

const PANE = { param: 'pane_id', kind: 'pane' };
const PANE_ACTIONS = {
  'pane.split': {
    label: 'Split pane', group: 'pane', destructive: false,
    params: [['pane_id', 'paneId', true], ['direction', 'dir2', true]], target: PANE,
    method: 'pane.split', call: p => ({ target_pane_id: p.pane_id, direction: p.direction }),
  },
  'pane.close': {
    label: 'Close pane', group: 'pane', destructive: true,
    params: [['pane_id', 'paneId', true]], target: PANE,
    method: 'pane.close', call: p => ({ pane_id: p.pane_id }),
  },
  'pane.focus': {
    label: 'Focus pane', group: 'pane', destructive: false,
    params: [['pane_id', 'paneId', true]], target: PANE,
    method: 'pane.focus', call: p => ({ pane_id: p.pane_id }),
  },
  'pane.rename': {
    label: 'Rename pane', group: 'pane', destructive: false, notes: 'give label, or clear: true to remove the label',
    params: [['pane_id', 'paneId', true], ['label', 'label', false], ['clear', 'bool', false]], target: PANE,
    check: p => { if ((p.label === undefined) === (p.clear !== true)) throw bad('label', 'give either a label or clear: true'); if (p.label !== undefined && p.clear === true) throw bad('clear', 'cannot be used with a label'); },
    method: 'pane.rename', call: p => ({ pane_id: p.pane_id, label: p.clear === true ? null : p.label }),
  },
  'pane.zoom': {
    label: 'Zoom pane', group: 'pane', destructive: false, notes: 'mode on, off or toggle (default toggle)',
    params: [['pane_id', 'paneId', true], ['mode', 'zoomMode', false]], target: PANE,
    method: 'pane.zoom', call: p => ({ pane_id: p.pane_id, ...(p.mode && p.mode !== 'toggle' && { mode: p.mode }) }),
  },
  'pane.resize': {
    label: 'Resize pane', group: 'pane', destructive: false,
    params: [['pane_id', 'paneId', true], ['direction', 'dir4', true], ['amount', 'ratio', false]], target: PANE,
    method: 'pane.resize', call: p => ({ pane_id: p.pane_id, direction: p.direction, ...(p.amount !== undefined && { amount: p.amount }) }),
  },
  'pane.swap': {
    label: 'Swap panes', group: 'pane', destructive: false, notes: 'give target_pane_id or direction, not both',
    params: [['source_pane_id', 'paneId', true], ['target_pane_id', 'paneId', false], ['direction', 'dir4', false]],
    targets: [{ param: 'source_pane_id', kind: 'pane' }, { param: 'target_pane_id', kind: 'pane' }],
    check: p => { if ((p.target_pane_id === undefined) === (p.direction === undefined)) throw bad('target_pane_id', 'give either target_pane_id or direction'); if (p.target_pane_id === p.source_pane_id) throw bad('target_pane_id', 'must be a different pane'); },
    method: 'pane.swap', call: p => ({ source_pane_id: p.source_pane_id, ...(p.target_pane_id !== undefined && { target_pane_id: p.target_pane_id }), ...(p.direction !== undefined && { direction: p.direction }) }),
  },
  'pane.move': {
    label: 'Move pane', group: 'pane', destructive: false, notes: 'destination tab needs tab_id (and split, default right); new_tab takes an optional label; new_workspace takes nothing',
    params: [['pane_id', 'paneId', true], ['destination', 'moveTo', true], ['tab_id', 'tabId', false], ['split', 'dir2', false], ['label', 'label', false]],
    targets: [{ param: 'pane_id', kind: 'pane' }, { param: 'tab_id', kind: 'tab' }],
    check: p => {
      if (p.destination === 'tab' && p.tab_id === undefined) throw bad('tab_id', 'is required to move into a tab');
      if (p.destination !== 'tab' && (p.tab_id !== undefined || p.split !== undefined)) throw bad(p.tab_id !== undefined ? 'tab_id' : 'split', 'only applies when destination is tab');
      if (p.destination === 'new_workspace' && p.label !== undefined) throw bad('label', 'does not apply to a new workspace');
    },
    method: 'pane.move',
    call: p => ({ pane_id: p.pane_id, destination: p.destination === 'tab' ? { type: 'tab', tab_id: p.tab_id, split: p.split ?? 'right' } : p.destination === 'new_tab' ? { type: 'new_tab', ...(p.label !== undefined && { label: p.label }) } : { type: 'new_workspace' } }),
  },
  'pane.read': {
    label: 'Read pane', group: 'pane', destructive: false, readOnly: true, notes: 'source defaults to recent_unwrapped, lines to 50; the text is capped at 100000 characters',
    params: [['pane_id', 'paneId', true], ['source', 'readSource', false], ['lines', 'lines', false]], target: PANE,
    method: 'pane.read', call: p => ({ pane_id: p.pane_id, source: p.source ?? 'recent_unwrapped', lines: p.lines ?? 50 }),
    shape: r => capText(r),
  },
  'pane.send_text': {
    label: 'Type into pane', group: 'pane', destructive: false, sends: true, notes: 'a line break submits the text; that, a pane with no agent, and a blocked agent all need the pane id typed as confirm',
    params: [['pane_id', 'paneId', true], ['text', 'text', true]], target: PANE,
    method: 'pane.send_text', call: p => ({ pane_id: p.pane_id, text: p.text }),
  },
  'pane.send_keys': {
    label: 'Press keys in pane', group: 'pane', destructive: false, sends: true, notes: 'Escape and Ctrl or Alt keys, a pane with no agent, and a blocked agent all need the pane id typed as confirm',
    params: [['pane_id', 'paneId', true], ['keys', 'keys', true]], target: PANE,
    method: 'pane.send_keys', call: p => ({ pane_id: p.pane_id, keys: p.keys }),
  },
  'agent.start': {
    label: 'Start agent', group: 'agent', destructive: false, confirmAlways: 'This starts a program in the pane.', noAgent: true,
    params: [['pane_id', 'paneId', true], ['kind', 'agentKind', true], ['name', 'label', true]], target: PANE,
    method: 'agent.start', call: p => ({ name: p.name, kind: p.kind, pane_id: p.pane_id }),
  },
  'agent.rename': {
    label: 'Rename agent', group: 'agent', destructive: false, needsAgent: true,
    params: [['pane_id', 'paneId', true], ['name', 'label', true]], target: PANE,
    method: 'agent.rename', call: p => ({ target: p.pane_id, name: p.name }),
  },
  'agent.prompt': {
    label: 'Send prompt to agent', group: 'agent', destructive: false, sends: true, needsAgent: true, notes: 'a blocked agent needs the pane id typed as confirm; herdr refuses it anyway when the prompt would answer an approval',
    params: [['pane_id', 'paneId', true], ['text', 'prompt', true]], target: PANE,
    method: 'agent.prompt', call: p => ({ target: p.pane_id, text: p.text }),
  },
  'agent.wait': {
    label: 'Wait for agent', group: 'agent', destructive: false, readOnly: true, needsAgent: true, notes: 'waits up to timeout_ms (default 10000, at most 60000); until defaults to blocked or idle',
    params: [['pane_id', 'paneId', true], ['timeout_ms', 'waitMs', false], ['until', 'states', false]], target: PANE,
    method: 'agent.wait', call: p => ({ target: p.pane_id, timeout_ms: p.timeout_ms ?? 10000, ...(p.until !== undefined && { until: p.until }) }),
    timeoutMs: p => (p.timeout_ms ?? 10000) + 4000,
  },
  'agent.explain': {
    label: 'Explain agent state', group: 'agent', destructive: false, readOnly: true, needsAgent: true,
    params: [['pane_id', 'paneId', true]], target: PANE,
    method: 'agent.explain', call: p => ({ target: p.pane_id }),
  },
};
const capText = r => { const t = r?.read?.text; return typeof t === 'string' && t.length > 100000 ? { ...r, read: { ...r.read, text: t.slice(-100000), cut: true } } : r; };

const tame = v => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '');
const LAYOUT_PANES = n => (n.type === 'pane' ? 1 : LAYOUT_PANES(n.first) + LAYOUT_PANES(n.second));
const trackLayout = (n, out = []) => { if (n?.pane_id) out.push(n.pane_id); if (n?.first) trackLayout(n.first, out); if (n?.second) trackLayout(n.second, out); return out; };
const SYSTEM_ACTIONS = {
  'server.status': {
    label: 'Server status', group: 'server', system: true, destructive: false, readOnly: true,
    params: [], method: 'ping', call: () => ({}),
    shape: r => ({ type: 'server_status', version: r?.version ?? null, protocol: r?.protocol ?? null, capabilities: r?.capabilities ?? {} }),
  },
  'server.agent_manifests': {
    label: 'Agent detection manifests', group: 'server', system: true, destructive: false, readOnly: true,
    params: [], method: 'server.agent_manifests', call: () => ({}),
  },
  'server.reload_config': {
    label: 'Reload herdr config', group: 'server', system: true, destructive: false,
    params: [], method: 'server.reload_config', call: () => ({}),
    describe: () => 'Makes the running herdr server read its config file again. Nothing is closed.',
    needConfirm: () => ({ expect: ['reload'], reason: 'This changes how the running herdr behaves. Type "reload" to confirm.' }),
  },
  'integration.list': {
    label: 'List integrations', group: 'integration', system: true, destructive: false, readOnly: true,
    params: [], method: 'integration.list', call: () => ({}),
  },
  'machine.list': {
    label: 'List saved machines', group: 'machine', system: true, destructive: false, readOnly: true,
    params: [], cliArgs: () => ['machine', 'list', '--json'],
  },
  'machine.status': {
    label: 'Check saved machines', group: 'machine', system: true, destructive: false, readOnly: true, notes: 'checks each saved machine without asking for a password; can take up to 20 seconds',
    params: [], cliArgs: () => ['machine', 'status', '--json'],
  },
  'layout.export': {
    label: 'Export layout', group: 'layout', system: true, destructive: false, readOnly: true, notes: 'give tab_id or pane_id, or neither for the focused tab',
    params: [['tab_id', 'tabId', false], ['pane_id', 'paneId', false]],
    targets: [{ param: 'tab_id', kind: 'tab' }, { param: 'pane_id', kind: 'pane' }],
    check: p => { if (p.tab_id !== undefined && p.pane_id !== undefined) throw bad('pane_id', 'give tab_id or pane_id, not both'); },
    method: 'layout.export', call: p => ({ ...(p.tab_id !== undefined && { tab_id: p.tab_id }), ...(p.pane_id !== undefined && { pane_id: p.pane_id }) }),
  },
  'layout.apply': {
    label: 'Apply layout', group: 'layout', system: true, destructive: false,
    notes: 'with tab_id the tab is REPLACED (its panes close, typed confirm); with workspace_id a new tab is opened and nothing is lost. Panes get a label and cwd only: no commands.',
    params: [['root', 'layout', true], ['tab_id', 'tabId', false], ['workspace_id', 'workspaceId', false], ['tab_label', 'label', false], ['focus', 'bool', false]],
    targets: [{ param: 'tab_id', kind: 'tab' }, { param: 'workspace_id', kind: 'workspace' }],
    check: p => {
      if (p.tab_id !== undefined && (p.workspace_id !== undefined || p.tab_label !== undefined)) throw bad('tab_id', 'cannot be combined with workspace_id or tab_label');
      if (p.tab_id === undefined && p.workspace_id === undefined) throw bad('workspace_id', 'is required when tab_id is not given');
    },
    method: 'layout.apply', call: p => ({ root: p.root, ...(p.tab_id !== undefined && { tab_id: p.tab_id }), ...(p.workspace_id !== undefined && { workspace_id: p.workspace_id }), ...(p.tab_label !== undefined && { tab_label: p.tab_label }), ...(p.focus !== undefined && { focus: p.focus }) }),
    describe: (p, objects) => {
      const n = LAYOUT_PANES(p.root);
      if (p.tab_id === undefined) return `Opens a new tab in workspace "${tame(objects.workspace_id?.label) || p.workspace_id}" with ${n} pane${n === 1 ? '' : 's'}. Nothing existing is closed.`;
      const tab = objects.tab_id; const panes = tab ? paneCountOf(tab) : 0; const agents = tab ? agentNamesOf(tab) : [];
      return `Replaces tab "${tame(tab?.label) || p.tab_id}": its ${panes} pane${panes === 1 ? '' : 's'} close${agents.length ? ` (running agents: ${agents.map(tame).join(', ')})` : ''} and ${n} new pane${n === 1 ? '' : 's'} open${n === 1 ? 's' : ''}. The new tab gets a new id.`;
    },
    needConfirm: (p, objects) => (p.tab_id === undefined ? null : { expect: [p.tab_id, objects.tab_id?.label], reason: 'This replaces a tab: its panes and any agents in them are closed.', foreignCheck: 'tab' }),
  },
  'worktree.list': {
    label: 'List worktrees', group: 'worktree', system: true, destructive: false, readOnly: true,
    params: [['cwd', 'cwd', false], ['workspace_id', 'workspaceId', false]], target: { param: 'workspace_id', kind: 'workspace' },
    check: p => { if ((p.cwd === undefined) === (p.workspace_id === undefined)) throw bad('cwd', 'give cwd or workspace_id'); },
    method: 'worktree.list', call: p => ({ ...(p.cwd !== undefined && { cwd: p.cwd }), ...(p.workspace_id !== undefined && { workspace_id: p.workspace_id }) }),
  },
  'worktree.create': {
    label: 'Create worktree', group: 'worktree', system: true, destructive: false, notes: 'makes a git branch and a checkout folder, and opens it as a workspace; typed confirm is the branch name',
    params: [['cwd', 'cwd', true], ['branch', 'branch', true], ['base', 'branch', false], ['path', 'cwd', false], ['label', 'label', false], ['focus', 'bool', false]],
    method: 'worktree.create', call: p => ({ cwd: p.cwd, branch: p.branch, ...(p.base !== undefined && { base: p.base }), ...(p.path !== undefined && { path: p.path }), ...(p.label !== undefined && { label: p.label }), ...(p.focus !== undefined && { focus: p.focus }) }),
    describe: p => `Creates git branch "${p.branch}"${p.base ? ` from "${p.base}"` : ''} in the repository at ${p.cwd}, checks it out in ${p.path ?? 'the default folder'}, and opens it as a workspace. herdr may also open the source repository as a workspace.`,
    needConfirm: p => ({ expect: [p.branch], reason: 'This creates a branch and a folder in a git repository. Type the branch name to confirm.' }),
  },
  'worktree.remove': {
    label: 'Remove worktree', group: 'worktree', system: true, destructive: false, ownedOnly: true, notes: 'only a worktree this app created in this run; the checkout folder is deleted; no force option',
    params: [['workspace_id', 'workspaceId', true]], target: { param: 'workspace_id', kind: 'workspace' },
    method: 'worktree.remove', call: p => ({ workspace_id: p.workspace_id }),
    describe: (p, objects) => `Closes workspace "${tame(objects.workspace_id?.label) || p.workspace_id}" and deletes its git checkout folder. The branch stays. Only a worktree this app created can be removed.`,
    needConfirm: (p, objects) => ({ expect: [p.workspace_id, objects.workspace_id?.label], reason: 'This deletes the checkout folder of a worktree.' }),
  },
  'notification.show': {
    label: 'Show notification', group: 'notification', system: true, destructive: false,
    params: [['title', 'toast', true], ['body', 'toast', false], ['sound', 'sound', false]],
    method: 'notification.show', call: p => ({ title: p.title, ...(p.body !== undefined && { body: p.body }), ...(p.sound !== undefined && { sound: p.sound }) }),
  },
};

export function createActions({ client, getModel, isArmed, paneActions = false, systemActions = false, cli = null }) {
  const TABLE = { ...ACTIONS, ...(paneActions && PANE_ACTIONS), ...(systemActions && SYSTEM_ACTIONS) };
  const created = new Map();
  const worktrees = new Set();
  const track = (id) => { if (typeof id === 'string') created.set(id, { seen: false }); };
  const refreshCreated = model => {
    for (const [id, st] of created) {
      if (findWorkspace(model, id) || findTab(model, id) || findPane(model, id)) st.seen = true;
      else if (st.seen) created.delete(id);
    }
  };

  const spec = name => {
    const s = typeof name === 'string' && Object.hasOwn(TABLE, name) ? TABLE[name] : null;
    if (!s) throw new ActionError('unknown_action', `unknown action: ${typeof name === 'string' ? name.slice(0, 60) : typeof name}`);
    return s;
  };

  function validate(s, params) {
    if (params === undefined || params === null) params = {};
    if (typeof params !== 'object' || Array.isArray(params)) throw new ActionError('bad_params', 'params must be an object');
    const known = new Set(s.params.map(p => p[0]));
    for (const k of Object.keys(params)) if (!known.has(k)) throw bad(k, 'unknown parameter');
    const out = {};
    for (const [name, type, required] of s.params) {
      const v = params[name];
      if (v === undefined) { if (required) throw bad(name, 'is required'); continue; }
      out[name] = T[type](v, name);
    }
    return out;
  }

  function resolve(s, p, { allowFreshCreated }) {
    const defs = s.targets ?? (s.target ? [s.target] : []);
    if (!defs.length) return { model: null, objects: {} };
    let model = null;
    try { model = getModel?.() ?? null; } catch { throw new ActionError('internal', 'the session model could not be read'); }
    if (model !== null && (typeof model !== 'object' || !Array.isArray(model.workspaces))) model = null;
    if (model) refreshCreated(model);
    const objects = {};
    for (const d of defs) {
      if (p[d.param] === undefined) continue;
      const ids = d.list ? p[d.param] : [p[d.param]];
      const found = ids.map(id => {
        const pf = d.kind === 'pane' ? findPane(model, id) : null;
        const hit = d.kind === 'workspace' ? findWorkspace(model, id) : d.kind === 'pane' ? pf?.pane ?? null : findTab(model, id)?.tab ?? null;
        const parent = d.kind === 'tab' ? findTab(model, id)?.ws ?? null : pf;
        if (hit) {
          if (d.kind === 'pane' && s.needsAgent && !hit.agent) throw new ActionError('unknown_target', `${d.param}: ${id} holds no agent`, { field: d.param });
          if (d.kind === 'pane' && s.noAgent && hit.agent) throw new ActionError('unknown_target', `${d.param}: ${id} already holds an agent`, { field: d.param });
          return { id, obj: hit, parent };
        }
        // The cache can lag a create by a moment: accept an id this app just made, but never for close.
        if (allowFreshCreated && created.has(id)) return { id, obj: null, parent: null };
        throw new ActionError(model ? 'unknown_target' : 'no_model', model ? `${d.param}: ${id} is not in the current session` : 'no session model yet; try again in a moment', { field: d.param });
      });
      objects[d.param] = d.list ? found.map(f => f.obj) : found[0].obj;
      if (!d.list) objects[`${d.param}:parent`] = found[0].parent;
    }
    return { model, objects };
  }

  function indexCheck(name, p, objects, model) {
    if (name === 'workspace.move' && model && p.insert_index > model.workspaces.length) throw bad('insert_index', `must be at most the workspace count (${model.workspaces.length})`);
    if (name === 'tab.move') {
      const ws = objects['tab_id:parent'];
      if (ws && p.insert_index > ws.tabs.length) throw bad('insert_index', `must be at most the tab count in that workspace (${ws.tabs.length})`);
    }
  }

  function hasForeignContents(obj) {
    if (!obj) return false;
    const tabs = obj.tabs ?? [obj];
    for (const t of tabs) {
      if (obj.tabs && !created.has(t.id)) return true;
      for (const p of t.panes ?? []) if (!created.has(p.id) || p.agent) return true;
    }
    return false;
  }

  const isPaneGroup = s => s.group === 'pane' || s.group === 'agent';
  const paneLabel = obj => obj?.name ?? obj?.label ?? null;
  function paneWords(id, obj, parent) {
    const where = parent?.tab ? ` in tab "${tame(parent.tab.label)}" of workspace "${tame(parent.ws.label)}"` : '';
    if (!obj) return `Pane ${id}${where} was just created.`;
    const who = obj.agent ? `a ${tame(obj.agent)} agent${obj.name ? ` named "${tame(obj.name)}"` : ''} (${tame(obj.status) || 'unknown'})` : null;
    return `Pane ${id}${where} ${who ? `holds ${who}.` : 'has no agent; it is a plain shell.'}`;
  }
  function confirmNeed(name, s, p, objects) {
    const obj = objects.pane_id;
    if (s.destructive) return { code: 'confirm_required', reason: 'Closing a pane ends whatever runs in it.' };
    if (s.confirmAlways) return { code: 'confirm_required', reason: s.confirmAlways };
    if (!s.sends) return null;
    if (obj?.agent && obj.status === 'blocked') return { code: 'blocked_confirm_required', reason: 'This agent is waiting for an approval. Anything sent now answers its prompt.' };
    if (s.group === 'pane' && !obj?.agent) return { code: 'confirm_required', reason: 'This pane has no agent, so what you send goes to a shell.' };
    if (name === 'pane.send_keys' && p.keys.some(k => keyInfo(k)?.danger)) return { code: 'confirm_required', reason: 'Escape and Ctrl or Alt keys can interrupt or stop what is running.' };
    if (name === 'pane.send_keys' && p.keys.some(k => /^(?:enter|return)$/i.test(k)) && p.keys.some(k => k.length === 1 || /^space$/i.test(k))) return { code: 'confirm_required', reason: 'These keys type text and then press Enter, so it is submitted.' };
    if (name === 'pane.send_text' && /\n/.test(p.text)) return { code: 'confirm_required', reason: 'The text has a line break, so it is submitted.' };
    return null;
  }
  function closeEffects(id, parent) {
    const tab = parent?.tab, ws = parent?.ws;
    const closesTab = !!tab && (tab.panes?.length ?? 0) === 1;
    const closesWorkspace = closesTab && (ws?.tabs?.length ?? 0) === 1;
    return { closesTab, closesWorkspace };
  }
  function describePane(name, s, p, objects) {
    const id = p.pane_id ?? p.source_pane_id;
    const obj = objects.pane_id ?? objects.source_pane_id;
    const parent = objects['pane_id:parent'] ?? objects['source_pane_id:parent'];
    let detail = paneWords(id, obj, parent);
    const out = { title: `${s.label}: ${tame(paneLabel(obj)) || id}`, willClose: { panes: 0, agents: [] } };
    if (name === 'pane.close') {
      const fx = closeEffects(id, parent);
      out.willClose = { panes: obj ? 1 : 0, agents: obj?.agent ? [tame(obj.name || obj.agent)] : [] };
      out.closesTab = fx.closesTab; out.closesWorkspace = fx.closesWorkspace;
      if (fx.closesWorkspace) detail += ' It is the only pane of the only tab, so herdr closes the workspace too.';
      else if (fx.closesTab) detail += ' It is the only pane of its tab, so herdr closes the tab too.';
    }
    if (name === 'pane.swap' || name === 'pane.move') detail = `${s.label}. ${detail}`;
    const need = confirmNeed(name, s, p, objects);
    out.detail = detail;
    out.confirm = need ? { required: true, reason: need.reason, type: id, blocked: need.code === 'blocked_confirm_required' } : { required: false };
    out.readOnly = s.readOnly === true;
    return out;
  }

  function describeSystem(name, s, p, objects) {
    const need = s.needConfirm?.(p, objects) ?? null;
    const out = { title: s.label, detail: s.describe ? s.describe(p, objects) : s.label, willClose: { panes: 0, agents: [] }, readOnly: s.readOnly === true };
    if (name === 'layout.apply') {
      out.willCreate = { panes: LAYOUT_PANES(p.root) };
      if (p.tab_id !== undefined) { const tab = objects.tab_id; out.replacesTab = true; out.willClose = { panes: tab ? paneCountOf(tab) : 0, agents: tab ? agentNamesOf(tab).map(tame) : [] }; }
    }
    if (name === 'worktree.remove') out.ours = worktrees.has(p.workspace_id);
    out.confirm = need ? { required: true, reason: need.reason, type: need.expect.find(x => typeof x === 'string' && x) ?? '' } : { required: false };
    return out;
  }
  function checkSystemGuards(name, s, p, objects, ctx) {
    if (s.ownedOnly && !worktrees.has(p[s.target.param])) throw new ActionError('not_allowed', `${p[s.target.param]} was not created by this app in this run, so it cannot be removed here`);
    const need = s.needConfirm?.(p, objects) ?? null;
    if (!need) return;
    const typed = ctx?.confirm;
    if (typeof typed !== 'string' || !typed || !need.expect.some(x => typeof x === 'string' && x === typed)) {
      throw new ActionError('confirm_required', `${need.reason} Type ${need.expect.filter(x => typeof x === 'string' && x).map(x => `"${tame(x)}"`).join(' or ')} to confirm.`);
    }
    if (need.foreignCheck === 'tab') {
      const tab = objects.tab_id;
      if ((!created.has(p.tab_id) || hasForeignContents(tab)) && ctx?.confirmForeign !== true) {
        throw new ActionError('foreign_confirm_required', `${p.tab_id} ${!created.has(p.tab_id) ? 'was not created by this app' : 'now holds panes or agents the app did not create'}; confirm explicitly (confirmForeign) to replace it`);
      }
    }
  }

  function describeFor(name, s, p, objects) {
    if (s.system) return describeSystem(name, s, p, objects);
    if (isPaneGroup(s)) return describePane(name, s, p, objects);
    const none = { panes: 0, agents: [] };
    if (!s.destructive) return { title: s.label, detail: s.label, willClose: none };
    const obj = objects[s.target.param];
    const kind = s.target.kind;
    const label = obj?.label ?? p[s.target.param];
    const panes = obj ? paneCountOf(obj) : 0;
    const agents = obj ? agentNamesOf(obj) : [];
    let detail = `${kind === 'workspace' ? 'Workspace' : 'Tab'} "${label}" (${p[s.target.param]}) holds ${panes} pane${panes === 1 ? '' : 's'}`;
    detail += agents.length ? ` and ${agents.length} agent${agents.length === 1 ? '' : 's'}: ${agents.join(', ')}.` : ' and no agents.';
    const parent = kind === 'tab' ? objects['tab_id:parent'] : null;
    const closesWorkspace = !!parent && parent.tabs.length === 1;
    if (parent) detail += ` It is in workspace "${parent.label}".`;
    if (closesWorkspace) detail += ' It is the only tab there, so herdr closes the workspace too.';
    if (p.close_group) detail += ' This also closes every other workspace in the same worktree group; their contents are not counted here.';
    return { title: `${s.label}: ${label}`, detail, willClose: { panes, agents }, closeGroup: !!p.close_group, closesWorkspace };
  }

  function checkGuards(name, s, p, objects, ctx) {
    if (s.system) return checkSystemGuards(name, s, p, objects, ctx);
    if (isPaneGroup(s)) return checkPaneGuards(name, s, p, objects, ctx);
    if (!s.destructive) return;
    const id = p[s.target.param];
    const obj = objects[s.target.param];
    const typed = ctx?.confirm;
    if (typeof typed !== 'string' || !typed || (typed !== id && typed !== obj?.label)) {
      throw new ActionError('confirm_required', `type the exact ${s.target.kind} id (${id})${obj?.label ? ` or label (${obj.label})` : ''} to confirm`);
    }
    if (name === 'workspace.close' && p.close_group === true && ctx?.confirmGroup !== 'group') {
      throw new ActionError('confirm_group_required', 'close_group also closes the rest of the worktree group; type "group" to confirm');
    }
    // Closing the only tab of a workspace closes the workspace (measured), so that counts as closing the workspace too.
    const parent = s.target.kind === 'tab' ? objects['tab_id:parent'] : null;
    const foreignParent = !!parent && parent.tabs.length === 1 && !created.has(parent.id);
    const foreignInside = hasForeignContents(obj);
    const foreign = !created.has(id) || foreignParent || foreignInside;
    if (foreign && ctx?.confirmForeign !== true) {
      const why = !created.has(id) ? 'was not created by this app' : foreignParent ? 'is the only tab of a workspace the app did not create' : 'now holds tabs, panes or agents the app did not create';
      throw new ActionError('foreign_confirm_required', `${id} ${why}; confirm explicitly (confirmForeign) to close it`);
    }
  }

  function checkPaneGuards(name, s, p, objects, ctx) {
    const need = confirmNeed(name, s, p, objects);
    if (!need) return;
    const id = p.pane_id, obj = objects.pane_id;
    const typed = ctx?.confirm;
    if (typeof typed !== 'string' || !typed || (typed !== id && typed !== paneLabel(obj))) {
      throw new ActionError(need.code, `${need.reason} Type the exact pane id (${id})${paneLabel(obj) ? ` or its name (${tame(paneLabel(obj))})` : ''} to confirm.`);
    }
    if (!s.destructive) return;
    const parent = objects['pane_id:parent'];
    const fx = closeEffects(id, parent);
    const foreign = !created.has(id) || !!obj?.agent || (fx.closesTab && !created.has(parent?.tab?.id)) || (fx.closesWorkspace && !created.has(parent?.ws?.id));
    if (foreign && ctx?.confirmForeign !== true) {
      const why = !created.has(id) ? 'was not created by this app' : obj?.agent ? 'holds a running agent' : 'is the last pane of a tab or workspace the app did not create';
      throw new ActionError('foreign_confirm_required', `${id} ${why}; confirm explicitly (confirmForeign) to close it`);
    }
  }

  function recordCreated(name, result, p = {}) {
    if (name === 'worktree.create') { if (typeof result?.workspace?.workspace_id === 'string') worktrees.add(result.workspace.workspace_id); track(result?.workspace?.workspace_id); track(result?.tab?.tab_id); track(result?.root_pane?.pane_id); return; }
    if (name === 'worktree.remove') { created.delete(p.workspace_id); worktrees.delete(p.workspace_id); return; }
    if (name === 'layout.apply') {
      const l = result?.layout;
      if (p.tab_id !== undefined) created.delete(p.tab_id);
      track(l?.tab_id); for (const id of trackLayout(l?.root)) track(id);
      return;
    }
    if (name === 'pane.split') { track(result?.pane?.pane_id); return; }
    if (name === 'pane.move') {
      if (created.has(p.pane_id)) {
        const np = result?.move_result?.pane;
        created.delete(p.pane_id); track(np?.pane_id);
        if (p.destination === 'new_tab' || p.destination === 'new_workspace') track(np?.tab_id);
        if (p.destination === 'new_workspace') track(np?.workspace_id);
      }
      return;
    }
    if (name === 'workspace.create') { track(result?.workspace?.workspace_id); track(result?.tab?.tab_id); track(result?.root_pane?.pane_id); }
    else if (name === 'tab.create') { track(result?.tab?.tab_id); track(result?.root_pane?.pane_id); }
  }

  return {
    list() {
      return Object.entries(TABLE).map(([name, s]) => ({
        name, label: s.label, group: s.group,
        params: s.params.map(([n, t, req]) => ({ name: n, type: TYPE_NAME[t], required: req })),
        destructive: s.destructive, needsConfirm: s.destructive,
        ...(s.system && { needsConfirm: !!s.needConfirm && name !== 'layout.apply', mayNeedConfirm: name === 'layout.apply', readOnly: s.readOnly === true }),
        ...(isPaneGroup(s) && { needsConfirm: s.destructive || !!s.confirmAlways, mayNeedConfirm: !!s.sends, readOnly: s.readOnly === true }),
        ...(s.notes && { notes: s.notes }),
      }));
    },

    describe(name, params) {
      const s = spec(name);
      const p = validate(s, params);
      s.check?.(p);
      const { objects } = resolve(s, p, { allowFreshCreated: false });
      return describeFor(name, s, p, objects);
    },

    paneActions, systemActions,

    async run(name, params, ctx = {}) {
      const s = spec(name);
      let armed;
      try { armed = !!isArmed?.(); } catch { armed = false; }
      if (!armed && !s.readOnly) throw new ActionError('not_armed', 'the app is read-only; arm it to make changes');
      const p = validate(s, params);
      s.check?.(p);
      const { model, objects } = resolve(s, p, { allowFreshCreated: !s.destructive && !s.readOnly });
      indexCheck(name, p, objects, model);
      checkGuards(name, s, p, objects, ctx);
      let result;
      try {
        if (s.cliArgs) {
          if (typeof cli !== 'function') throw new ActionError('no_cli', 'this build cannot run the herdr command line');
          result = { type: 'cli_result', value: await cli(s.cliArgs(p)) };
        } else result = await client.request(s.method, s.call(p), s.timeoutMs ? { timeoutMs: s.timeoutMs(p) } : undefined);
      } catch (e) {
        if (e instanceof ActionError) throw e;
        if (e && typeof e.code === 'string') throw new ActionError('herdr_error', String(e.detail ?? e.message ?? '').slice(0, 500), { herdrCode: e.code.slice(0, 60) });
        throw new ActionError('internal', String(e?.message ?? e).slice(0, 500));
      }
      recordCreated(name, result, p);
      if (s.destructive) created.delete(p[s.target.param]);
      return { ok: true, result: s.shape ? s.shape(result) : result };
    },
  };
}
