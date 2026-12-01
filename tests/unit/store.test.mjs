// N8: core/store.mjs (node:sqlite). Files in a temp folder only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, defaultDataDir, SCHEMA_VERSION } from '../../core/store.mjs';
import { createCommandStore } from '../../core/commands.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-store-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const fileOf = n => path.join(tmp, n, 'commands.sqlite');
const row = (id, extra = {}) => ({ id, text: `command ${id}`, via: 'voice', kind: 'do', kindSource: 'guess', target: { scope: 'any' }, status: 'sent', createdAt: 1000 + id, updatedAt: 2000 + id, steps: [], safety: { categories: [], explain: '' }, reason: null, reply: null, routedTo: null, edited: false, rating: null, ...extra });
const STEPS = ['secretary', 'space', 'tab', 'orchestrator', 'agent'].map((key, i) => ({ key, state: i < 3 ? 'done' : 'todo', note: `n${i}` }));

test('ST01 opening makes the folder and the file (0600), WAL mode, a schema version table, one session', () => {
  const f = fileOf('a'); const s = openStore({ file: f });
  assert.ok(fs.existsSync(f)); assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  assert.equal(s.schemaVersion, SCHEMA_VERSION); assert.equal(s.sessions().length, 1); assert.equal(s.sessions()[0].endedAt, null);
  s.close(); assert.ok(fs.existsSync(f));
  const s2 = openStore({ file: f }); assert.equal(s2.sessions().length, 2); assert.notEqual(s2.sessionId, s.sessionId); assert.ok(s2.sessions()[1].endedAt > 0); s2.close();
});
test('ST02 a command with five steps round-trips exactly', () => {
  const s = openStore({ file: fileOf('b') });
  const c = row(5, { text: 'Tell the Growth tab to draft', heard: 'tell the growth tab', target: { scope: 'tab', tab_id: 'w1:t1', label: 'Growth' }, steps: STEPS, status: 'done', reply: 'line one\nline two', reason: null, routedTo: { pane_id: 'w1:p2', name: 'growth-writer' }, edited: true, safety: { categories: ['delete'], explain: 'x' } });
  s.saveCommand(c); const back = s.getCommand(5);
  assert.deepEqual({ ...back, session: undefined }, { ...c, session: undefined });
  assert.equal(back.session, s.sessionId); s.close();
});
test('ST03 saving again replaces the row and the steps; a Remember keeps no steps', () => {
  const s = openStore({ file: fileOf('c') });
  s.saveCommand(row(1, { steps: STEPS })); s.saveCommand(row(1, { status: 'done', steps: STEPS.map(x => ({ ...x, state: 'done' })) }));
  assert.equal(s.history().length, 1); assert.ok(s.getCommand(1).steps.every(x => x.state === 'done'));
  s.saveCommand(row(2, { kind: 'remember', status: 'todo', steps: [] })); assert.deepEqual(s.getCommand(2).steps, []); s.close();
});
test('ST04 ratings survive a restart, and so do the earlier session\'s commands (same id in a new session does not collide)', () => {
  const f = fileOf('d'); const a = openStore({ file: f });
  a.saveCommand(row(1, { routedTo: { pane_id: 'w1:p1', name: 'x' } })); a.saveCommand(row(2));
  assert.equal(a.setRating(1, 'right'), true); assert.equal(a.setRating(2, 'misheard'), true); a.close();
  const b = openStore({ file: f });
  assert.equal(b.getCommand(1), null, 'ids are per session');
  const old = b.getCommand(1, { session: a.sessionId }); assert.equal(old.rating, 'right');
  b.saveCommand(row(1, { text: 'new session one' })); assert.equal(b.getCommand(1).rating, null);
  const h = b.history(); assert.equal(h.length, 3);
  assert.deepEqual(b.stats(), { right: 1, wrong: 0, misheard: 1, accuracy: 1 });
  assert.equal(b.setRating(1, 'wrong', { session: a.sessionId }), true); assert.deepEqual(b.stats(), { right: 0, wrong: 1, misheard: 1, accuracy: 0 });
  assert.equal(b.setRating(1, null, { session: a.sessionId }), true); assert.equal(b.stats().accuracy, null); b.close();
});
test('ST05 bad input is refused before it is written: ids, statuses, ratings', () => {
  const s = openStore({ file: fileOf('e') });
  for (const bad of [null, {}, row(0), row(-1), row(1.5), row('1'), row(1, { status: 'weird' }), row(1, { rating: 'maybe' })]) assert.throws(() => s.saveCommand(bad));
  assert.throws(() => s.setRating(1, 'maybe')); assert.equal(s.history().length, 0);
  assert.equal(s.setRating(404, 'right'), false); s.close();
});
test('ST06 text is stored as data: quotes, SQL, emoji, newlines and long text come back unchanged', () => {
  const s = openStore({ file: fileOf('f') });
  const evil = `x'); DROP TABLE commands; -- "quoted" \\ 日本語 🚀\nline2\ttab`;
  s.saveCommand(row(1, { text: evil, reply: evil.repeat(50), reason: evil })); const c = s.getCommand(1);
  assert.equal(c.text, evil); assert.equal(c.reply, evil.repeat(50)); assert.equal(s.history().length, 1); s.close();
});
test('ST07 attach: every change to the command log is written, a removal hides the row, history stays newest first', () => {
  const s = openStore({ file: fileOf('g') }); const log = createCommandStore();
  log.upsert({ id: 1, text: 'before attach', kind: 'ask' });
  const off = s.attach(log);
  assert.equal(s.getCommand(1).text, 'before attach');
  log.upsert({ id: 2, text: 'two', status: 'sent' }); log.upsert({ id: 2, status: 'done', reply: 'answer' }); log.upsert({ id: 2, rating: 'right', routedTo: { pane_id: 'w1:p1', name: 'a' } });
  assert.equal(s.getCommand(2).status, 'done'); assert.equal(s.getCommand(2).reply, 'answer'); assert.equal(s.getCommand(2).rating, 'right'); assert.equal(s.getCommand(2).routedTo.pane_id, 'w1:p1');
  log.remove(2); assert.equal(s.history().some(c => c.id === 2), false); assert.equal(s.stats().right, 1, 'a removed row still counts in the ratings');
  off(); log.upsert({ id: 3, text: 'after detach' }); assert.equal(s.getCommand(3), null); s.close();
});
test('ST08 after close nothing is written and nothing throws from a late command event', () => {
  const s = openStore({ file: fileOf('h') }); const log = createCommandStore(); s.attach(log); s.close();
  assert.doesNotThrow(() => log.upsert({ id: 1, text: 'late' })); assert.throws(() => s.history(), /closed/); assert.doesNotThrow(() => s.close());
});
test('ST09 a file from a newer schema, a file that is not a database, and a relative path are refused and left alone', () => {
  const f = fileOf('i'); const s = openStore({ file: f }); s.close();
  const { DatabaseSync } = require_sqlite(); const db = new DatabaseSync(f); db.exec('INSERT INTO schema_version (version) VALUES (99)'); db.close();
  assert.throws(() => openStore({ file: f }), /newer app/);
  const junk = path.join(tmp, 'junk.sqlite'); fs.writeFileSync(junk, 'this is not a database, it is a note from the user'); 
  assert.throws(() => openStore({ file: junk })); assert.equal(fs.readFileSync(junk, 'utf8'), 'this is not a database, it is a note from the user');
  assert.throws(() => openStore({ file: 'relative/commands.sqlite' }), /absolute/); assert.throws(() => openStore({}), /file path/);
});
test('ST10 two stores on one file at once do not corrupt each other (WAL, busy timeout)', () => {
  const f = fileOf('j'); const a = openStore({ file: f }), b = openStore({ file: f });
  for (let i = 1; i <= 20; i++) { (i % 2 ? a : b).saveCommand(row(i)); }
  assert.equal(a.history().length, 20); assert.equal(b.history().length, 20); a.close(); b.close();
});
test('ST11 the data folder is under Application Support on a Mac and never inside the project', () => {
  assert.equal(defaultDataDir({ home: '/h', platform: 'darwin' }), '/h/Library/Application Support/Herdr Command Center');
  assert.equal(defaultDataDir({ home: '/h', platform: 'linux', env: {} }), '/h/.local/share/Herdr Command Center');
  assert.equal(defaultDataDir({ home: '/h', platform: 'linux', env: { XDG_DATA_HOME: '/x' } }), '/x/Herdr Command Center');
});
test('ST12 history limit is bounded and an in-memory store works', () => {
  const s = openStore({ file: ':memory:' }); for (let i = 1; i <= 30; i++) s.saveCommand(row(i));
  assert.equal(s.history({ limit: 5 }).length, 5); assert.equal(s.history({ limit: 5 })[0].id, 30); assert.equal(s.history({ limit: -9 }).length, 30); assert.equal(s.history({ limit: 'x' }).length, 30); s.close();
});
import { createRequire } from 'node:module';
function require_sqlite() { return createRequire(import.meta.url)('node:sqlite'); }
test('ST13 removing a command erases its words from the file (the rating still counts); purge deletes the row; a file never holds the words after close', () => {
  const f = fileOf('k'); const s = openStore({ file: f }); const log = createCommandStore(); s.attach(log);
  log.upsert({ id: 1, text: 'tell the secret 7f3a9 to nobody', kind: 'ask', status: 'done', reply: 'reply 7f3a9', routedTo: { pane_id: 'w1:p1', name: 'a' } }); log.upsert({ id: 1, rating: 'right' });
  log.upsert({ id: 2, text: 'second 7f3a9', status: 'sent' });
  log.remove(1); assert.equal(s.stats().right, 1); assert.equal(s.getCommand(1).text, '');
  assert.equal(s.purge(2), true); assert.equal(s.getCommand(2), null); s.close();
  assert.ok(!fs.readFileSync(f).toString('latin1').includes('7f3a9'), 'the words are still in the file');
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(f + sfx)) assert.ok(!fs.readFileSync(f + sfx).toString('latin1').includes('7f3a9'), sfx);
});
test('ST14 rows dropped from the 500-row memory log are kept in the file (only the user\'s removal erases)', () => {
  const s = openStore({ file: fileOf('l') }); const log = createCommandStore({ max: 5 }); s.attach(log);
  for (let i = 1; i <= 12; i++) log.upsert({ id: i, text: `row ${i}`, status: 'done' });
  assert.equal(log.size(), 5); assert.equal(s.history({ limit: 50 }).length, 12); assert.equal(s.getCommand(1).text, 'row 1'); s.close();
});
test('ST15 the main file and its -wal and -shm are 0600 from the start', () => {
  const f = fileOf('m'); const s = openStore({ file: f }); s.saveCommand(row(1));
  for (const sfx of ['', '-wal', '-shm']) if (fs.existsSync(f + sfx)) assert.equal(fs.statSync(f + sfx).mode & 0o777, 0o600, sfx); s.close();
});
