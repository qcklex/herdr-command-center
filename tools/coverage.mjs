import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActions } from '../core/actions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HERDR = process.env.HERDR_BIN_PATH || 'herdr';

const E = (action, socket, test, note = '') => ({ status: 'exposed', action, socket, test, note });
const R = (action, socket, test, note = '') => ({ status: 'exposed-read', action, socket, test, note });
const S = (socket, note = 'the session cache already has it') => ({ status: 'covered-by-state', action: '', socket, test: 'W02', note });
const N = (socket, note) => ({ status: 'not-yet', action: '', socket, test: '', note });
const X = (socket, note) => ({ status: 'not-exposed', action: '', socket, test: '', note });

export const CLI_MAP = {
  'workspace list': S('workspace.list'), 'workspace get': S('workspace.get'),
  'workspace create': E('workspace.create', 'workspace.create', 'AI01'), 'workspace focus': E('workspace.focus', 'workspace.focus', 'A02'),
  'workspace rename': E('workspace.rename', 'workspace.rename', 'A02'), 'workspace close': E('workspace.close', 'workspace.close', 'A19'),
  'workspace report-metadata': X('workspace.report_metadata', 'display-only data that integrations set; the app has no use for writing it'),
  'worktree list': R('worktree.list', 'worktree.list', 'SA03'),
  'worktree create': E('worktree.create', 'worktree.create', 'SY05', 'typed branch name; makes a branch and a folder'),
  'worktree open': X('worktree.open', 'opens an existing checkout, which could be one of the user\'s real working copies; only create is offered'),
  'worktree remove': E('worktree.remove', 'worktree.remove', 'SA11', 'only a worktree this app created in this run; no force option'),
  'tab list': S('tab.list'), 'tab get': S('tab.get'),
  'tab create': E('tab.create', 'tab.create', 'A02'), 'tab focus': E('tab.focus', 'tab.focus', 'A02'), 'tab rename': E('tab.rename', 'tab.rename', 'A02'), 'tab close': E('tab.close', 'tab.close', 'A19'),
  'notification show': E('notification.show', 'notification.show', 'SA12'),
  'agent list': S('agent.list'), 'agent get': S('agent.get'),
  'agent read': R('pane.read', 'agent.read', 'PA15', 'pane.read answers with the same shape'),
  'agent send-keys': E('pane.send_keys', 'agent.send_keys', 'PA11'),
  'agent prompt': E('agent.prompt', 'agent.prompt', 'PA13'), 'agent rename': E('agent.rename', 'agent.rename', 'PN04'),
  'agent focus': E('pane.focus', 'agent.focus', 'PA02'), 'agent wait': R('agent.wait', 'agent.wait', 'PN05'),
  'agent attach': X('', 'an interactive terminal attach that needs a real terminal; the app is a window next to herdr, not a terminal'),
  'agent start': E('agent.start', 'agent.start', 'PN04', 'typed pane id; starts a real program'), 'agent explain': R('agent.explain', 'agent.explain', 'PN04'),
  'pane list': S('pane.list'), 'pane current': S('pane.current', 'the session cache knows the focused pane'), 'pane get': S('pane.get'),
  'pane layout': S('pane.layout', 'layouts are in the session snapshot'), 'pane process-info': N('pane.process_info', 'no screen needs it yet'),
  'pane neighbor': N('pane.neighbor', 'no screen needs it yet'), 'pane edges': N('pane.edges', 'no screen needs it yet'),
  'pane focus': E('pane.focus', 'pane.focus', 'PN01', 'the app focuses a pane by id; the CLI form moves to a neighbour'),
  'pane resize': E('pane.resize', 'pane.resize', 'PN01'), 'pane zoom': E('pane.zoom', 'pane.zoom', 'PN01'),
  'pane read': R('pane.read', 'pane.read', 'PN02'), 'pane rename': E('pane.rename', 'pane.rename', 'PN01'),
  'pane input': X('pane.input.set', 'changes where a pane\'s keystrokes go; a mistake would make a pane silently ignore the user'),
  'pane split': E('pane.split', 'pane.split', 'PN01'), 'pane swap': E('pane.swap', 'pane.swap', 'PN01'), 'pane move': E('pane.move', 'pane.move', 'PN06'),
  'pane close': E('pane.close', 'pane.close', 'PN07', 'typed pane id; a pane with an agent also needs a second yes'),
  'pane send-text': E('pane.send_text', 'pane.send_text', 'PN02', 'typed pane id for a shell, a blocked agent, or a line break'),
  'pane send-keys': E('pane.send_keys', 'pane.send_keys', 'PN03', 'typed pane id for Escape, Ctrl, a shell or a blocked agent'),
  'pane wait-output': N('pane.wait_for_output', 'agent.wait covers the common case'),
  'pane run': X('pane.send_input', 'runs a command in a pane; pane.send_text with a line break does the same with the typed confirm'),
  'pane report-agent': X('pane.report_agent', 'tells herdr what an agent is doing; the app must never fake agent state (only tests do, in the throwaway)'),
  'pane report-agent-session': X('pane.report_agent_session', 'same: integrations report agent identity, the app does not'),
  'pane release-agent': X('pane.release_agent', 'same: it changes who decides an agent\'s state'),
  'pane report-metadata': X('pane.report_metadata', 'display-only metadata that integrations set'),
  'session list': N('', 'sessions are not shown anywhere yet'),
  'session attach': X('', 'an interactive terminal attach'),
  'session stop': X('', 'stops a whole herdr session and every agent in it'),
  'session delete': X('', 'deletes a stopped session and its saved state'),
  'integration install': X('integration.install', 'writes hook files into other programs\' config folders'),
  'integration uninstall': X('integration.uninstall', 'removes hook files from other programs\' config folders'),
  'integration status': R('integration.list', 'integration.list', 'SY01'),
  'machine list': R('machine.list', '', 'SA03', 'runs `herdr machine list --json`, fixed arguments'),
  'machine status': R('machine.status', '', 'SA03', 'runs `herdr machine status --json`, fixed arguments, 20 s limit'),
  'machine reconnect': X('', 'asks for a password or key passphrase in a terminal'),
  'machine add': X('', 'saves SSH credentials and installs software on a remote machine'),
  'machine rename': X('', 'edits the saved machine list; not needed by any screen'),
  'machine remove': X('', 'deletes a saved machine and its credentials'),
  'machine enable': X('', 'edits the saved machine list; not needed by any screen'),
  'machine disable': X('', 'edits the saved machine list; not needed by any screen'),
  'api snapshot': S('session.snapshot', 'the app\'s own state cache reads this'), 'api schema': N('', 'used by this tool to list the socket methods; not an action'),
  'server stop': X('server.stop', 'stops herdr and every agent in it; no button in this app can do that'),
  'server reload-config': E('server.reload_config', 'server.reload_config', 'SA05', 'typed "reload"'),
  'server agent-manifests': R('server.agent_manifests', 'server.agent_manifests', 'SY01'),
  'server update-agent-manifests': X('', 'downloads detection rules from the network and replaces the active ones'),
  'server reload-agent-manifests': N('server.reload_agent_manifests', 'harmless but nothing needs it'),
  'config check': N('', 'local file check; nothing needs it'), 'config reset-keys': X('', 'backs up config.toml and removes the user\'s custom keybindings'),
  'channel show': N('', 'nothing needs it'), 'channel set': X('', 'switches the update channel'),
  'status server': R('server.status', 'ping', 'SA03', 'answered by the socket ping (version, protocol, capabilities)'), 'status client': N('', 'nothing needs it'),
  'update': X('', 'downloads and installs a new herdr, and may restart the server'),
  'completion': X('', 'prints shell completions; not an app function'),
};

export const SOCKET_MAP = {
  'workspace.move': E('workspace.move', 'workspace.move', 'A02'), 'workspace.move_block': E('workspace.move_block', 'workspace.move_block', 'A02'), 'tab.move': E('tab.move', 'tab.move', 'A02'),
  'layout.export': R('layout.export', 'layout.export', 'SA03'),
  'layout.apply': E('layout.apply', 'layout.apply', 'SA07', 'a new tab is one click; replacing a tab needs the typed tab id; panes get label and cwd only, never commands'),
  'layout.set_split_ratio': N('layout.set_split_ratio', 'pane.resize covers it'),
  'session.snapshot': { status: 'used-internally', action: '', socket: 'session.snapshot', test: 'W02', note: 'the state cache' },
  'events.subscribe': { status: 'used-internally', action: '', socket: 'events.subscribe', test: 'W11', note: 'the state cache' }, 'events.wait': N('events.wait', 'the app subscribes instead'),
  'ping': R('server.status', 'ping', 'SA03'),
  'server.live_handoff': X('server.live_handoff', 'part of herdr updating itself'), 'server.ssh_agent.register': X('server.ssh_agent.register', 'hands SSH agent access to the server'),
  'command.invoke': X('command.invoke', 'runs a command configured in herdr by name'),
  'plugin.link': X('plugin.link', 'plugins run code inside herdr'), 'plugin.list': N('plugin.list', 'nothing needs it'), 'plugin.unlink': X('plugin.unlink', 'plugins run code inside herdr'),
  'plugin.enable': X('plugin.enable', 'plugins run code inside herdr'), 'plugin.disable': X('plugin.disable', 'plugins run code inside herdr'),
  'plugin.action.list': N('plugin.action.list', 'nothing needs it'), 'plugin.action.invoke': X('plugin.action.invoke', 'plugins run code inside herdr'),
  'plugin.log.list': N('plugin.log.list', 'nothing needs it'), 'plugin.pane.open': X('plugin.pane.open', 'plugins run code inside herdr'), 'plugin.pane.focus': X('plugin.pane.focus', 'plugins run code inside herdr'), 'plugin.pane.close': X('plugin.pane.close', 'plugins run code inside herdr'),
  'popup.close': N('popup.close', 'herdr\'s own popups'), 'product_announcement.dismiss': X('product_announcement.dismiss', 'herdr\'s own UI state'), 'release_notes.dismiss': X('release_notes.dismiss', 'herdr\'s own UI state'),
  'client.window_title.set': X('client.window_title.set', 'herdr\'s own terminal client'), 'client.window_title.clear': X('client.window_title.clear', 'herdr\'s own terminal client'), 'client_shell.surface.set': X('client_shell.surface.set', 'herdr\'s own terminal client'),
  'agent.view.set': N('agent.view.set', 'herdr\'s own view state'), 'agent.view.clear': N('agent.view.clear', 'herdr\'s own view state'),
  'pane.scroll': N('pane.scroll', 'the app reads text instead'), 'pane.clear': N('pane.clear', 'nothing needs it'), 'pane.edit_scrollback': X('pane.edit_scrollback', 'opens scrollback in an editor'),
  'pane.selection.read': N('pane.selection.read', 'nothing needs it'), 'pane.copy_motion': N('pane.copy_motion', 'herdr\'s own copy mode'), 'pane.copy_search': N('pane.copy_search', 'herdr\'s own copy mode'),
  'pane.link.activate': X('pane.link.activate', 'opens links found in terminal output'), 'pane.link.resolve': N('pane.link.resolve', 'nothing needs it'),
  'pane.focus_direction': N('pane.focus_direction', 'the app focuses by id'), 'pane.clear_agent_authority': X('pane.clear_agent_authority', 'changes who decides an agent\'s state'),
  'worktree.open': X('worktree.open', 'could open one of the user\'s real checkouts'),
};

export function parseCommands(help) {
  const out = [];
  const lines = String(help).split('\n');
  let on = false;
  for (const l of lines) {
    if (/^Commands:\s*$/.test(l)) { on = true; continue; }
    if (on) {
      if (!l.trim()) break;
      const m = /^ {2}([a-z][a-z0-9-]*)\s{2,}(.*)$/.exec(l) || /^ {2}([a-z][a-z0-9-]*)\s*$/.exec(l);
      if (m && m[1] !== 'help') out.push({ name: m[1], about: (m[2] ?? '').trim() });
    }
  }
  return out;
}
export function parseTop(help) {
  const groups = new Set();
  for (const m of String(help).matchAll(/^\s+herdr\s+([a-z][a-z-]*)\s+<subcommand>/gm)) groups.add(m[1]);
  for (const m of String(help).matchAll(/^\s+herdr\s+(server|status|update|completion)\b/gm)) groups.add(m[1]);
  return [...groups];
}

const run = (...args) => execFileSync(HERDR, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 });

export function listCli() {
  const top = run('--help');
  const rows = [];
  for (const g of parseTop(top)) {
    const subs = parseCommands(run(g, '--help'));
    if (subs.length) for (const s of subs) rows.push({ cli: `herdr ${g} ${s.name}`, key: `${g} ${s.name}`, about: s.about });
    else rows.push({ cli: `herdr ${g}`, key: g, about: '' });
  }
  return rows;
}
export function listSocket() {
  const schema = JSON.parse(run('api', 'schema', '--json'));
  const req = schema.schemas.request; const defs = req.$defs;
  const out = [];
  for (const o of req.oneOf) {
    const t = o.$ref ? defs[o.$ref.split('/').pop()] : o;
    const m = t?.properties?.method; const v = m?.const ?? m?.enum?.[0];
    if (typeof v === 'string') out.push(v);
  }
  return out;
}

const allFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? allFiles(path.join(dir, d.name)) : [path.join(dir, d.name)]));
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

export function buildRows({ cli = listCli(), socket = listSocket(), testsText = null, uiText = null } = {}) {
  const tests = testsText ?? allFiles(path.join(ROOT, 'tests')).filter(f => f.endsWith('.mjs')).map(read).join('\n');
  const ui = uiText ?? [path.join(ROOT, 'ui/app.js'), path.join(ROOT, 'ui/index.html')].map(read).join('\n');
  const actionNames = new Set(createActions({ client: { request: async () => ({}) }, getModel: () => null, isArmed: () => false, paneActions: true, systemActions: true }).list().map(a => a.name));
  const testExists = id => !id || new RegExp(`\\b(?:test|t)\\(\\s*['"\`]${id}\\b`).test(tests);
  const problems = [];
  const rows = [];
  const usedSocket = new Set();
  const make = (cliName, key, m, socketName) => {
    const action = m.action ?? '';
    if (action && !actionNames.has(action)) problems.push(`${cliName || socketName}: action ${action} is not in core/actions.mjs`);
    if (!testExists(m.test)) problems.push(`${cliName || socketName}: test ${m.test} not found in tests/`);
    const gui = action ? (ui.includes(`'${action}'`) || ui.includes(`"${action}"`) ? 'named in the page' : 'none named (the page may draw it from the action list)') : '';
    return { cli: cliName, socket_method: socketName ?? '', action, gui_control: gui, test: m.test ?? '', status: m.status, note: m.note ?? '' };
  };
  for (const c of cli) {
    const m = CLI_MAP[c.key];
    if (!m) { problems.push(`${c.cli}: not in CLI_MAP (map it to an action, a test or "not exposed: reason")`); rows.push({ cli: c.cli, socket_method: '', action: '', gui_control: '', test: '', status: 'UNMAPPED', note: c.about }); continue; }
    if (m.socket) usedSocket.add(m.socket);
    rows.push(make(c.cli, c.key, m, m.socket));
  }
  for (const key of Object.keys(CLI_MAP)) if (!cli.some(c => c.key === key) && cli.length) problems.push(`CLI_MAP has "${key}", which herdr --help no longer lists`);
  for (const s of socket) {
    if (usedSocket.has(s)) continue;
    const m = SOCKET_MAP[s] ?? N(s, 'no command line form; not offered yet');
    if (!SOCKET_MAP[s]) m.status = 'not-yet';
    rows.push(make('', s, m, s));
  }
  for (const key of Object.keys(SOCKET_MAP)) if (socket.length && !socket.includes(key)) problems.push(`SOCKET_MAP has ${key}, which the herdr schema no longer lists`);
  return { rows, problems };
}

export function toMarkdown(rows, meta) {
  const count = s => rows.filter(r => r.status === s).length;
  const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const out = [];
  out.push('# herdr coverage matrix', '', `Generated by \`node tools/coverage.mjs\` (herdr ${meta.version}, protocol ${meta.protocol}). Read only: it reads \`herdr --help\`, each group's help and \`herdr api schema --json\`.`, '');
  out.push(`${rows.length} rows: ${count('exposed')} exposed, ${count('exposed-read')} exposed read-only, ${count('covered-by-state')} covered by the session cache, ${count('used-internally')} used internally, ${count('not-yet')} not offered yet, ${count('not-exposed')} intentionally not exposed, ${count('UNMAPPED')} unmapped.`, '');
  out.push('Writes need the armed switch; the ones marked in the note also need a typed confirm. Reads work while the app is locked.', '');
  out.push('| herdr command line | socket method | app action | page control | test | status | note |', '|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${esc(r.cli)} | ${esc(r.socket_method)} | ${esc(r.action)} | ${esc(r.gui_control)} | ${esc(r.test)} | ${esc(r.status)} | ${esc(r.note)} |`);
  out.push('', '## Intentionally not exposed', '');
  for (const r of rows.filter(x => x.status === 'not-exposed')) out.push(`- \`${r.cli || r.socket_method}\`: ${r.note}`);
  out.push('', '## Options of the herdr command itself', '', '`--session`, `--machine`, `--remote`, `--remote-keybindings`, `--handoff`, `--default-config`, `--skill`, `--version` are options, not subcommands. The app does not use them: it talks to one socket, and it never attaches to a remote machine.', '');
  return out.join('\n');
}

export function main(argv = process.argv.slice(2)) {
  const check = argv.includes('--check');
  const { rows, problems } = buildRows();
  let version = '?', protocol = '?';
  try { const s = JSON.parse(run('status', 'server', '--json')); version = s.version; protocol = s.protocol; } catch { /* a server may not be running */ }
  if (version === '?') { try { version = run('--version').trim().split(/\s+/).pop(); } catch { /* ignore */ } try { protocol = JSON.parse(run('api', 'schema', '--json')).protocol; } catch { /* ignore */ } }
  if (problems.length) { console.error(problems.map(p => `coverage: ${p}`).join('\n')); }
  if (!check) {
    fs.writeFileSync(path.join(ROOT, 'docs/coverage.json'), JSON.stringify(rows.map(({ cli, socket_method, action, gui_control, test, status, note }) => ({ cli, socket_method, action, gui_control, test, status, note })), null, 2) + '\n');
    fs.writeFileSync(path.join(ROOT, 'docs/COVERAGE.md'), toMarkdown(rows, { version, protocol }));
    console.log(`coverage: ${rows.length} rows written to docs/COVERAGE.md and docs/coverage.json`);
  }
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
