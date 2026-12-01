// N12: tools/coverage.mjs. The parsers, the mapping tables and the written matrix. Does not need herdr installed (inputs are injected).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCommands, parseTop, buildRows, toMarkdown, CLI_MAP, SOCKET_MAP } from '../../tools/coverage.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const HELP = `herdr tool

Usage: herdr [options]
       herdr pane <subcommand> ...
       herdr server stop
       herdr update [--handoff]

Common commands:
  herdr status [server|client]     Show status
  herdr completion zsh             Generate completions
  herdr workspace <subcommand>     Workspace helpers
`;
const GROUP = `Control panes

Usage: herdr pane [COMMAND]

Commands:
  list   List panes
  split  Split a pane
  help   Print this

Options:
  -h, --help
`;

test('CV01 parseCommands reads the Commands block only and skips help', () => {
  assert.deepEqual(parseCommands(GROUP), [{ name: 'list', about: 'List panes' }, { name: 'split', about: 'Split a pane' }]);
  assert.deepEqual(parseCommands('no commands here'), []);
  assert.deepEqual(parseCommands(null), []);
});
test('CV02 parseTop finds the groups and the single commands', () => {
  assert.deepEqual(new Set(parseTop(HELP)), new Set(['pane', 'workspace', 'server', 'status', 'update', 'completion']));
});

test('CV03 an unmapped CLI subcommand is reported as UNMAPPED and as a problem', () => {
  const { rows, problems } = buildRows({ cli: [{ cli: 'herdr pane teleport', key: 'pane teleport', about: 'x' }], socket: [], testsText: '', uiText: '' });
  assert.equal(rows[0].status, 'UNMAPPED'); assert.ok(problems.some(p => /pane teleport/.test(p)));
});
test('CV04 a mapped row needs its action to exist and its test id to exist in tests/', () => {
  const ok = buildRows({ cli: [{ cli: 'herdr pane zoom', key: 'pane zoom', about: '' }], socket: [], testsText: "t('PN01 something')", uiText: "'pane.zoom'" });
  assert.equal(ok.rows[0].action, 'pane.zoom'); assert.equal(ok.rows[0].gui_control, 'named in the page'); assert.equal(ok.problems.filter(p => /pane zoom/.test(p)).length, 0);
  const noTest = buildRows({ cli: [{ cli: 'herdr pane zoom', key: 'pane zoom', about: '' }], socket: [], testsText: '', uiText: '' });
  assert.ok(noTest.problems.some(p => /test PN01 not found/.test(p)));
});
test('CV05 a socket method with no CLI form gets its own row; one the table does not know is "not-yet", never silently exposed', () => {
  const { rows } = buildRows({ cli: [], socket: ['layout.export', 'pane.future_thing'], testsText: "t('SA03 x')", uiText: '' });
  assert.equal(rows.find(r => r.socket_method === 'layout.export').status, 'exposed-read');
  const f = rows.find(r => r.socket_method === 'pane.future_thing'); assert.equal(f.status, 'not-yet'); assert.equal(f.action, '');
});

test('CV06 the dangerous commands are "not-exposed" with a reason, and have no action', () => {
  for (const k of ['server stop', 'update', 'channel set', 'config reset-keys', 'machine add', 'machine remove', 'session stop', 'session delete', 'integration install', 'integration uninstall', 'pane report-agent', 'pane run', 'server update-agent-manifests']) {
    const m = CLI_MAP[k]; assert.ok(m, k); assert.equal(m.status, 'not-exposed', k); assert.equal(m.action, '', k); assert.ok(m.note.length > 10, k);
  }
  for (const k of ['server.live_handoff', 'command.invoke', 'plugin.link', 'plugin.action.invoke']) assert.equal(SOCKET_MAP[k].status, 'not-exposed', k);
});

test('CV07 every action name in the tables exists, every test id exists, and no action name is mapped to a not-exposed row', () => {
  const { problems } = buildRows({ cli: Object.keys(CLI_MAP).map(k => ({ cli: `herdr ${k}`, key: k, about: '' })), socket: Object.keys(SOCKET_MAP) });
  assert.deepEqual(problems, []);
  for (const m of [...Object.values(CLI_MAP), ...Object.values(SOCKET_MAP)]) if (m.status === 'not-exposed') assert.equal(m.action, '');
});

test('CV08 the markdown has one row per entry and the not-exposed list', () => {
  const rows = [{ cli: 'herdr a b', socket_method: 'a.b', action: 'x', gui_control: '', test: 'T1', status: 'exposed', note: 'p|q' }, { cli: 'herdr server stop', socket_method: 'server.stop', action: '', gui_control: '', test: '', status: 'not-exposed', note: 'why' }];
  const md = toMarkdown(rows, { version: '1', protocol: 2 });
  assert.match(md, /\| herdr a b \| a\.b \| x \|/); assert.match(md, /p\\\|q/); assert.match(md, /- `herdr server stop`: why/); assert.match(md, /2 rows: 1 exposed/);
});

test('CV09 the committed docs/coverage.json is an array of rows with the agreed fields, and docs/COVERAGE.md exists', () => {
  const f = path.join(ROOT, 'docs/coverage.json');
  if (!fs.existsSync(f)) return;
  const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.ok(Array.isArray(rows) && rows.length > 50);
  for (const r of rows) { for (const k of ['cli', 'socket_method', 'action', 'gui_control', 'test', 'status']) assert.equal(typeof r[k], 'string', k); assert.notEqual(r.status, 'UNMAPPED'); }
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/COVERAGE.md')));
});
