// Session finder and Ghostty opener. Nothing real is started: spawn, list and the file checks are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGhosttyHerdr, parseSessions, pickLatest, freshName, herdrArgs, ghosttyLaunch, createSessionLauncher, NAME_RE } from '../../core/herdr_session.mjs';

const JSON_TWO = JSON.stringify({ sessions: [
  { default: true, name: 'default', running: true, session_dir: '/h/.config/herdr', socket_path: '/h/.config/herdr/herdr.sock' },
  { default: false, name: 'dragtest', running: false, session_dir: '/h/s/dragtest', socket_path: '/h/s/dragtest/herdr.sock' },
] });

test('SS01 parseSessions reads the herdr JSON and drops anything odd', () => {
  const s = parseSessions(JSON_TWO);
  assert.deepEqual(s.map(x => [x.name, x.running, x.isDefault]), [['default', true, true], ['dragtest', false, false]]);
  assert.deepEqual(parseSessions('nope'), []);
  assert.deepEqual(parseSessions('{"sessions":[{"name":"a b; rm -rf /","socket_path":"/x"},{"name":"ok","socket_path":"/ok"},null,5]}').map(x => x.name), ['ok']);
});

test('SS02 pickLatest: the default session wins if it runs, else the newest socket, else nothing', () => {
  const s = parseSessions(JSON_TWO);
  assert.equal(pickLatest(s).name, 'default');
  assert.equal(pickLatest(s.map(x => ({ ...x, running: false }))), null);
  const two = [{ name: 'a', running: true, isDefault: false, socket: '/a' }, { name: 'b', running: true, isDefault: false, socket: '/b' }];
  assert.equal(pickLatest(two, { mtimeOf: p => (p === '/b' ? 20 : 10) }).name, 'b');
});

test('SS03 freshName never clashes with an existing session', () => {
  const d = new Date(2026, 10, 14, 9, 5);
  assert.equal(freshName([], d), 'cc-261114-0905');
  assert.equal(freshName([{ name: 'cc-261114-0905' }], d), 'cc-261114-0905-2');
  assert.match(freshName([], d), NAME_RE);
});

test('SS04 herdrArgs and ghosttyLaunch build one fixed command; bad names are refused', () => {
  assert.deepEqual(herdrArgs('default'), []);
  assert.deepEqual(herdrArgs('attach', 'work'), ['session', 'attach', 'work']);
  assert.deepEqual(herdrArgs('new', 'cc-1'), ['--session', 'cc-1']);
  for (const bad of ['', 'a b', '-x', 'a;b', '../x', 'x'.repeat(65), '$(id)']) assert.throws(() => herdrArgs('attach', bad), /bad session name/, bad);
  assert.throws(() => herdrArgs('other', 'x'), /bad mode/);
  const l = ghosttyLaunch('/opt/homebrew/bin/herdr', 'attach', 'work', {});
  assert.equal(l.file, '/usr/bin/open');
  assert.deepEqual(l.args, ['-na', '/Applications/Ghostty.app', '--args', '-e', '/usr/bin/env', '/opt/homebrew/bin/herdr', 'session', 'attach', 'work']);
  const inside = ghosttyLaunch('/h/herdr', 'default', undefined, { HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', PATH: '/x', 'HERDR_bad name': '1' });
  assert.deepEqual(inside.args.slice(5), ['-u', 'HERDR_ENV', '-u', 'HERDR_PANE_ID', '/h/herdr'], 'only well-formed HERDR_* names are removed');
});

function fakeLauncher({ sessions, exists = () => true, socketAfter = 0, ps = async () => '' } = {}) {
  const spawned = []; let polls = 0;
  const l = createSessionLauncher({
    list: async () => sessions, herdr: '/h/herdr', ps,
    spawn: (f, a) => { spawned.push([f, ...a]); return { on() {}, unref() {} }; },
    exists: p => (String(p).endsWith('herdr.sock') ? ++polls > socketAfter : exists(p)),
    sleep: async () => {}, now: () => new Date(2026, 10, 14, 9, 5), env: {},
  });
  return { l, spawned };
}

test('SS05 prepare attaches to the latest running session and opens Ghostty on it', async () => {
  const { l, spawned } = fakeLauncher({ sessions: parseSessions(JSON_TWO) });
  const info = await l.prepare();
  assert.equal(info.mode, 'attached'); assert.equal(info.session, 'default');
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0], ['/usr/bin/open', '-na', '/Applications/Ghostty.app', '--args', '-e', '/usr/bin/env', '/h/herdr']);
});

test('SS06 prepare with no running session creates a fresh one from scratch and waits for its socket', async () => {
  const { l, spawned } = fakeLauncher({ sessions: parseSessions(JSON_TWO).map(s => ({ ...s, running: false })), socketAfter: 3 });
  const info = await l.prepare();
  assert.equal(info.mode, 'created'); assert.equal(info.session, 'cc-261114-0905');
  assert.match(info.socket, /sessions\/cc-261114-0905\/herdr\.sock$/);
  assert.deepEqual(spawned[0].slice(-2), ['--session', 'cc-261114-0905']);
  assert.equal(info.note, '');
});

test('SS07 openWindow:false never starts anything; missing Ghostty or herdr is reported, not thrown', async () => {
  const a = fakeLauncher({ sessions: parseSessions(JSON_TWO) });
  await a.l.prepare({ openWindow: false }); assert.equal(a.spawned.length, 0);
  const none = createSessionLauncher({ list: async () => [], herdr: null, exists: () => false });
  const info = await none.prepare(); assert.equal(info.mode, 'none'); assert.match(info.note, /herdr/);
  const noGhost = createSessionLauncher({ list: async () => parseSessions(JSON_TWO), herdr: '/h/herdr', exists: () => false, spawn: () => { throw new Error('must not spawn'); } });
  const i2 = await noGhost.prepare(); assert.equal(i2.mode, 'attached'); assert.match(i2.note, /Ghostty/);
});

test('SS08 openCurrent only ever opens the chosen session', async () => {
  const { l, spawned } = fakeLauncher({ sessions: parseSessions(JSON_TWO).map(s => ({ ...s, running: false })) });
  assert.throws(() => l.openCurrent(), /No herdr session is chosen/);
  await l.prepare({ openWindow: false });
  l.openCurrent();
  assert.deepEqual(spawned[0].slice(-3), ['session', 'attach', 'cc-261114-0905']);
});

const G = '/Applications/Ghostty.app/Contents/MacOS/ghostty';
const PS_WINDOW = [` 89103     1 ${G} -e /usr/bin/env -u HERDR_ENV /opt/homebrew/bin/herdr`, ' 89105 89103 /usr/bin/login -flp alex /usr/bin/env /opt/homebrew/bin/herdr', ' 89106 89105 /opt/homebrew/bin/herdr', ' 81235     1 /opt/homebrew/bin/herdr server'].join('\n');

test('SS09 parseGhosttyHerdr: a herdr client under Ghostty counts, a server, a lone client, other tools and junk do not', () => {
  assert.deepEqual(parseGhosttyHerdr(PS_WINDOW), { pid: 89106, session: null });
  const shell = [` 10     1 ${G}`, ' 11 10 /usr/bin/login -flp a', ' 12 11 -zsh', ' 13 12 /opt/homebrew/bin/herdr session attach work'].join('\n');
  assert.deepEqual(parseGhosttyHerdr(shell), { pid: 13, session: 'work' });
  assert.deepEqual(parseGhosttyHerdr(shell.replace('session attach work', '--session cc-1')), { pid: 13, session: 'cc-1' });
  assert.equal(parseGhosttyHerdr(' 81235     1 /opt/homebrew/bin/herdr server'), null);
  assert.equal(parseGhosttyHerdr([` 10     1 ${G}`, ' 11 10 /opt/homebrew/bin/herdr server'].join('\n')), null, 'a server under Ghostty is not a window');
  assert.equal(parseGhosttyHerdr(' 5 1 /usr/bin/terminal\n 6 5 /opt/homebrew/bin/herdr'), null, 'a client in another terminal is not Ghostty');
  assert.equal(parseGhosttyHerdr(` 10     1 ${G}\n 11 10 /usr/bin/vim herdr`), null);
  for (const bad of [null, undefined, '', 42, 'garbage\n\n 1 2', ' 1 1 /opt/homebrew/bin/herdr']) assert.equal(parseGhosttyHerdr(bad), null);
});

test('SS10 prepare opens no second Ghostty when one already shows herdr; says so; still opens one when none does; ps failing opens one', async () => {
  const sessions = parseSessions(JSON_TWO);
  const a = fakeLauncher({ sessions, ps: async () => PS_WINDOW });
  const info = await a.l.prepare();
  assert.equal(info.mode, 'attached'); assert.equal(info.ghosttyAlreadyOpen, true); assert.equal(info.ghosttyOpened, false); assert.equal(a.spawned.length, 0); assert.match(info.note, /already shows herdr/);
  const b = fakeLauncher({ sessions, ps: async () => ' 1 0 /sbin/launchd' }); await b.l.prepare(); assert.equal(b.spawned.length, 1);
  const c = fakeLauncher({ sessions, ps: async () => { throw new Error('ps failed'); } }); await c.l.prepare(); assert.equal(c.spawned.length, 1);
  const d = fakeLauncher({ sessions: [], ps: async () => PS_WINDOW }); await d.l.prepare(); assert.equal(d.spawned.length, 1, 'no running session: a fresh one is still started');
  const e = fakeLauncher({ sessions, ps: async () => PS_WINDOW }); await e.l.prepare({ openWindow: false }); e.l.openCurrent(); assert.equal(e.spawned.length, 1, 'the menu item and button are an explicit request and still open one');
});
