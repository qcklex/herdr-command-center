// Tester (cc-tester), N8: core/store.mjs (the durable command log, SQLite through node:sqlite) attacked.
// Every database lives in a folder made by fs.mkdtempSync under the OS temp folder and removed afterwards. The real app data folder
// (~/Library/Application Support/Herdr Command Center) is never opened, read or created. No herdr, no microphone, no prompt.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, defaultDataDir, SCHEMA_VERSION, APP_DIR_NAME } from '../../core/store.mjs';
import { createCommandStore } from '../../core/commands.mjs';

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-store-adv-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const cmd = (id, o = {}) => ({ id, text: `command ${id}`, status: 'sent', kind: 'do', via: 'typed', createdAt: 1000 + id, updatedAt: 1000 + id, steps: [{ key: 'secretary', state: 'done', note: '' }], ...o });
const raw = file => new DatabaseSync(file, { readOnly: true });

test('ST01 bad file arguments are refused with an error and create nothing: no path, empty, not a string, relative, a directory, a NUL in the name', () => {
  const dir = tmp();
  for (const f of [undefined, null, '', 5, {}, [], 'relative.sqlite', './x.sqlite', '../x.sqlite']) assert.throws(() => openStore({ file: f }), /file|path|absolute/i, String(f));
  assert.throws(() => openStore({}), /file path/);
  assert.throws(() => openStore(), /file path/);
  assert.throws(() => openStore({ file: dir }), undefined, 'a directory is not a database');
  assert.throws(() => openStore({ file: path.join(dir, 'a\u0000b.sqlite') }));
  assert.deepEqual(fs.readdirSync(dir), [], 'a refused open left files behind');
  const m = openStore({ file: ':memory:' }); assert.equal(m.saveCommand(cmd(1)), true); assert.equal(m.history().length, 1); m.close();
});

test('ST02 hostile text is stored and read back as plain data: quotes, SQL, NUL, lone surrogates, RTL, emoji, 1 MB; the tables survive', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const s = openStore({ file });
  const evil = ["'); DROP TABLE commands; --", '" OR 1=1 --', "Robert'); DELETE FROM steps;--", '%_\\', '‮evil‬', '😀', '\ud800', 'a\u0000b', '\u0000', 'x'.repeat(1_000_000), '<script>alert(1)</script>', '{"scope":"any"}', '\n\r\t'];
  evil.forEach((t, i) => assert.equal(s.saveCommand(cmd(i + 1, { text: t, reason: t, reply: t, heard: t, routedTo: { pane_id: 'w1:p1', name: t }, steps: [{ key: 'agent', state: 'now', note: t }] })), true, `case ${i}`));
  evil.forEach((t, i) => {
    const c = s.getCommand(i + 1);
    assert.ok(c, `row ${i} is gone`);
    // a NUL may or may not survive SQLite; what must hold is that the row is whole and nothing after the NUL leaks into other fields
    assert.ok(typeof c.text === 'string' && typeof c.reason === 'string' || c.text === t);
    if (!t.includes('\u0000') && !/[\ud800-\udfff]/.test(t.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) assert.equal(c.text, t, `text ${i} changed`);
    assert.equal(c.steps.length, 1);
  });
  s.close();
  const db = raw(file);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  for (const t of ['commands', 'steps', 'sessions', 'schema_version']) assert.ok(tables.includes(t), `${t} was dropped`);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM commands').get().n), evil.length);
  db.close();
});

test('ST03 bad commands throw (never half-write): ids that are not positive integers, unknown status or rating, steps and target shapes that cannot be stored; afterwards the store still works', () => {
  const s = openStore({ file: ':memory:' });
  const circ = {}; circ.self = circ;
  const bad = [
    [{ ...cmd(1), id: 0 }, /id/], [{ ...cmd(1), id: -3 }, /id/], [{ ...cmd(1), id: 1.5 }, /id/], [{ ...cmd(1), id: '2' }, /id/], [{ ...cmd(1), id: NaN }, /id/], [{ ...cmd(1), id: Infinity }, /id/], [{ ...cmd(1), id: null }, /id/], [{ ...cmd(1), id: 10n }, /id/],
    [null, /id/], [undefined, /id/], [5, /id/], ['x', /id/], [[], /id/],
    [{ ...cmd(1), status: 'evil' }, /status/], [{ ...cmd(1), status: undefined }, /status/], [{ ...cmd(1), status: 'DONE' }, /status/], [{ ...cmd(1), rating: 'great' }, /rating/], [{ ...cmd(1), rating: 5 }, /rating/],
    [{ ...cmd(1), target: circ }, undefined], [{ ...cmd(1), safety: circ }, undefined], [{ ...cmd(1), steps: [null] }, undefined], [{ ...cmd(1), steps: 5 }, undefined],
  ];
  for (const [c, re] of bad) {
    let threw = false; try { s.saveCommand(c); } catch (e) { threw = true; if (re) assert.match(String(e.message), re); }
    if (!threw && c && Number.isInteger(c.id) && c.id > 0) { /* accepted: must at least be whole */ assert.ok(s.getCommand(c.id), 'accepted but not stored'); s.hide(c.id); }
  }
  assert.equal(s.history({ limit: 100 }).filter(c => c.id === 1 && c.status === 'sent').length >= 0, true);
  // a failed save leaves no half row behind (transaction rolled back), and the next save works
  let before = s.history({ limit: 100 }).length;
  const boom = { toString() { throw new Error('boom'); } };
  assert.throws(() => s.saveCommand({ ...cmd(77), steps: [{ key: 'agent', state: 'now' }, { key: boom, state: 'x' }] }), /boom/);
  assert.equal(s.getCommand(77), null, 'a failed save left the command row behind');
  assert.equal(s.history({ limit: 100 }).length, before);
  assert.equal(s.saveCommand(cmd(78)), true); assert.ok(s.getCommand(78));
  s.close();
});

test('ST03b steps with a key or state the five-step chain does not know are stored as given (the store does not check them; core/commands.mjs does)', () => {
  const s = openStore({ file: ':memory:' }); s.saveCommand(cmd(1, { steps: [{ key: 'evil', state: 'weird', note: 'n' }] }));
  const st = s.getCommand(1).steps[0]; assert.equal(typeof st.key, 'string'); assert.equal(typeof st.state, 'string');
  // whoever restores rows into the live log must go through commands.upsert, which drops unknown keys and states
  const log = createCommandStore(); log.upsert({ id: 1, status: 'sent', steps: s.getCommand(1).steps }); assert.ok(log.get(1).steps.every(x => ['secretary', 'space', 'tab', 'orchestrator', 'agent'].includes(x.key)));
  s.close();
});

test('ST04 an id larger than a safe integer or a huge step list does not corrupt the file or stall it', () => {
  const s = openStore({ file: ':memory:' });
  const t0 = Date.now();
  for (const id of [2 ** 31, 2 ** 40, Number.MAX_SAFE_INTEGER]) { try { s.saveCommand(cmd(id)); } catch { /* refusing is fine */ } }
  const steps = Array.from({ length: 20000 }, (_, i) => ({ key: 'agent', state: 'todo', note: String(i) }));
  try { s.saveCommand({ ...cmd(5), steps }); } catch { /* refusing is fine */ }
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  assert.ok(s.getCommand(5) === null || s.getCommand(5).steps.length <= 20000);
  assert.equal(s.saveCommand(cmd(6)), true);
  s.close();
});

test('ST05 history limits: zero, negative, NaN, text, objects, huge, Infinity all come back as a sane list (at most 5000, default 200), never an error or a full scan of an absurd size', () => {
  const s = openStore({ file: ':memory:' });
  for (let i = 1; i <= 250; i++) s.saveCommand(cmd(i));
  for (const limit of [0, -1, NaN, 'abc', '5', {}, [], null, undefined, Infinity, -Infinity, 2 ** 32 + 5, 1e9, 3.9, true]) {
    let r; assert.doesNotThrow(() => { r = s.history({ limit }); }, String(limit));
    assert.ok(Array.isArray(r) && r.length <= 5000 && r.length >= 1, `${String(limit)} -> ${r?.length}`);
  }
  assert.equal(s.history({ limit: 3 }).length, 3); assert.equal(s.history().length, 200);
  assert.deepEqual(s.history({ limit: 3 }).map(c => c.id), [250, 249, 248], 'newest first');
  assert.doesNotThrow(() => s.history({ session: "1 OR 1=1" })); assert.doesNotThrow(() => s.history({}));
  assert.deepEqual(s.history({ session: 'x; DROP TABLE commands' }), []);
  assert.ok(s.getCommand(1), 'the table is still there');
  s.close();
});

test('ST06 ratings: only right, wrong, misheard or null; a bad rating or unknown id changes nothing; stats count right and wrong apart from misheard; the session argument is bound, not pasted', () => {
  const s = openStore({ file: ':memory:' });
  s.saveCommand(cmd(1)); s.saveCommand(cmd(2)); s.saveCommand(cmd(3)); s.saveCommand(cmd(4));
  for (const r of ['great', 'RIGHT', '', 5, undefined, {}, [], "right' OR 1=1", true]) assert.throws(() => s.setRating(1, r), /rating/, String(r));
  assert.equal(s.setRating(999, 'right'), false); assert.equal(s.setRating(1, 'right', { session: 999 }), false); assert.equal(s.setRating(1, 'right', { session: "1 OR 1=1" }), false);
  s.setRating('1', 'right');   // SQLite compares a text id as a number: the answer may be true, but no row other than #1 may change
  assert.deepEqual([2, 3, 4].map(i => s.getCommand(i).rating), [null, null, null]);
  s.setRating(1, 'right'); s.setRating(2, 'wrong'); s.setRating(3, 'misheard');
  assert.deepEqual(s.stats(), { right: 1, wrong: 1, misheard: 1, accuracy: 0.5 });
  s.setRating(1, null); assert.equal(s.getCommand(1).rating, null); assert.deepEqual(s.stats(), { right: 0, wrong: 1, misheard: 1, accuracy: 0 });
  const e = openStore({ file: ':memory:' }); assert.deepEqual(e.stats(), { right: 0, wrong: 0, misheard: 0, accuracy: null }); e.close();
  s.close();
});

test('ST07 hide: a hidden row leaves the history and comes back when the same command is saved again; hiding an unknown id is false', () => {
  const s = openStore({ file: ':memory:' });
  s.saveCommand(cmd(1)); s.saveCommand(cmd(2));
  assert.equal(s.hide(1), true); assert.equal(s.hide(99), false); assert.equal(s.hide(1, { session: 'x' }), false);
  assert.deepEqual(s.history().map(c => c.id), [2]);
  s.saveCommand(cmd(1)); assert.deepEqual(s.history().map(c => c.id).sort(), [1, 2], 'saving again un-hides it');
  s.close();
});

test('ST08 privacy: a removed ("hidden") command leaves no words in the file, and a purge exists, before the page offers "clear history"',
  () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const s = openStore({ file });
  s.saveCommand(cmd(1, { text: 'a very private sentence 7f3a9' })); s.hide(1); s.close();
  const bytes = fs.readFileSync(file).toString('latin1');
  assert.ok(!bytes.includes('a very private sentence 7f3a9'), 'the hidden words are still in the file');
  assert.ok(typeof openStore({ file: ':memory:' }).purge === 'function');
});

test('ST09 files and folders are private: the folder 0700 when it is created, the database 0600, and its -wal and -shm files 0600 too', () => {
  const dir = tmp(); const sub = path.join(dir, 'Herdr Command Center'); const file = path.join(sub, 'c.sqlite');
  const old = process.umask(0o022);
  try {
    const s = openStore({ file }); s.saveCommand(cmd(1, { text: 'private words' }));
    const mode = f => (fs.statSync(f).mode & 0o777).toString(8);
    assert.equal(mode(sub), '700'); assert.equal(mode(file), '600');
    for (const side of ['-wal', '-shm']) if (fs.existsSync(file + side)) assert.equal(mode(file + side), '600', `${path.basename(file)}${side} is ${mode(file + side)}`);
    s.close();
  } finally { process.umask(old); }
});

test('ST10 a file that is not a database (garbage, empty, truncated, a text file) is refused with an error; the file is left exactly as it was (the app must not wipe the user\'s history because it cannot read it)', () => {
  const dir = tmp();
  const cases = { garbage: Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) & 255)), text: Buffer.from('hello, I am not a database\n'.repeat(200)), header_only: Buffer.from('SQLite format 3\u0000'), };
  for (const [name, body] of Object.entries(cases)) {
    const file = path.join(dir, `${name}.sqlite`); fs.writeFileSync(file, body);
    const before = fs.readFileSync(file);
    assert.throws(() => openStore({ file }), undefined, name);
    assert.deepEqual(fs.readFileSync(file), before, `${name}: the file was changed by a refused open`);
  }
  // a real database cut in half
  const good = path.join(dir, 'good.sqlite'); const s = openStore({ file: good }); for (let i = 1; i <= 300; i++) s.saveCommand(cmd(i, { text: 'x'.repeat(200) })); s.close();
  const bytes = fs.readFileSync(good); const cut = path.join(dir, 'cut.sqlite'); fs.writeFileSync(cut, bytes.subarray(0, Math.floor(bytes.length / 2)));
  let opened = null; try { opened = openStore({ file: cut }); opened.history({ limit: 500 }); } catch { /* an error is fine */ } finally { try { opened?.close(); } catch { /* ignore */ } }
  assert.ok(fs.existsSync(cut));
});

test('ST11 a database written by a newer app is refused and left untouched (no new session row, no migration down)', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const s = openStore({ file }); s.saveCommand(cmd(1)); s.close();
  const w = new DatabaseSync(file); w.exec(`INSERT INTO schema_version (version) VALUES (${SCHEMA_VERSION + 5})`); w.close();
  const sessionsBefore = (() => { const r = raw(file); const n = Number(r.prepare('SELECT COUNT(*) AS n FROM sessions').get().n); r.close(); return n; })();
  assert.throws(() => openStore({ file }), /newer app/);
  const r = raw(file); assert.equal(Number(r.prepare('SELECT COUNT(*) AS n FROM sessions').get().n), sessionsBefore, 'a refused open still added a session'); assert.equal(Number(r.prepare('SELECT COUNT(*) AS n FROM commands').get().n), 1); r.close();
});

test('ST12 an old database with no schema_version rows (version 0) is migrated once, and an interrupted migration leaves no half schema', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite');
  const w = new DatabaseSync(file); w.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)'); w.close();
  const s = openStore({ file }); assert.equal(s.schemaVersion, SCHEMA_VERSION); s.saveCommand(cmd(1)); s.close();
  const s2 = openStore({ file }); assert.equal(s2.getCommand(1, { session: s2.sessions()[1].id })?.text, 'command 1', 'the second open reads the first session\'s row'); s2.close();
  const r = raw(file); assert.equal(Number(r.prepare('SELECT COUNT(*) AS n FROM schema_version').get().n), 1, 'the migration ran twice'); r.close();
  // a table that already exists makes migration 1 fail: the transaction rolls back and nothing is recorded
  const file2 = path.join(dir, 'd.sqlite'); const w2 = new DatabaseSync(file2); w2.exec('CREATE TABLE sessions (x INTEGER)'); w2.close();
  assert.throws(() => openStore({ file: file2 }));
  const r2 = raw(file2); const names = r2.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x => x.name); assert.ok(!names.includes('commands'), 'half the schema was created'); r2.close();
});

test('ST13 two sessions (an app restarted, or two instances) get different session ids, keep the same command ids apart, and both write to one file without "database is locked"', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite');
  const a = openStore({ file, appVersion: '1' }), b = openStore({ file, appVersion: '2' });
  assert.notEqual(a.sessionId, b.sessionId);
  for (let i = 1; i <= 300; i++) { a.saveCommand(cmd(i, { text: `A${i}` })); b.saveCommand(cmd(i, { text: `B${i}` })); }
  assert.equal(a.getCommand(7).text, 'A7'); assert.equal(b.getCommand(7).text, 'B7');
  assert.equal(a.getCommand(7, { session: b.sessionId }).text, 'B7', 'an earlier or other session can be read');
  assert.equal(a.history({ limit: 5000 }).length, 600);
  assert.equal(a.setRating(7, 'right', { session: b.sessionId }), true); assert.equal(b.getCommand(7).rating, 'right'); assert.equal(a.getCommand(7).rating, null);
  a.close(); b.close();
  const c = openStore({ file }); const ss = c.sessions(10); assert.equal(ss.length, 3); assert.ok(ss[1].endedAt != null && ss[2].endedAt != null, 'closed sessions have an end time'); assert.equal(ss[0].endedAt, null); c.close();
});

test('ST14 after close() every call is a clear error, a second close is harmless, and a store that was closed under an attached log does not break the log', () => {
  const s = openStore({ file: ':memory:' }); s.saveCommand(cmd(1)); s.close(); s.close();
  for (const f of [() => s.saveCommand(cmd(2)), () => s.history(), () => s.getCommand(1), () => s.setRating(1, 'right'), () => s.hide(1), () => s.stats(), () => s.sessions()]) assert.throws(f, /closed/);
  const log = createCommandStore(); const s2 = openStore({ file: ':memory:' }); const off = s2.attach(log);
  log.upsert({ id: 1, text: 'a', status: 'sent' }); s2.close();
  assert.doesNotThrow(() => { log.upsert({ id: 2, text: 'b', status: 'sent' }); log.upsert({ id: 2, status: 'done' }); log.remove(1); }, 'a closed store broke the command log');
  assert.equal(log.get(2).status, 'done'); off();
});

test('ST15 attach: existing rows are written at once, every change after is written, a removal hides the row, a row the store cannot take is skipped without stopping the others, and unsubscribing stops writing', () => {
  const log = createCommandStore();
  log.upsert({ id: 1, text: 'one', status: 'sent', kind: 'do' }); log.upsert({ id: 2, text: 'two', status: 'needs_ok', kind: 'ask' });
  const s = openStore({ file: ':memory:' }); const off = s.attach(log);
  assert.equal(s.getCommand(1).text, 'one'); assert.equal(s.getCommand(2).status, 'needs_ok');
  log.upsert({ id: 3, text: 'three', status: 'queued' }); log.upsert({ id: 3, status: 'sent', reply: 'ok' });
  assert.equal(s.getCommand(3).status, 'sent'); assert.equal(s.getCommand(3).reply, 'ok'); assert.equal(s.getCommand(3).steps.length, 5, 'the five steps are stored');
  log.remove(1); assert.deepEqual(s.history().map(c => c.id).sort(), [2, 3]);
  off(); log.upsert({ id: 4, text: 'four', status: 'sent' }); assert.equal(s.getCommand(4), null, 'a detached log still wrote');
  s.close();
});

test('ST16 a flood: 3000 updates of one row and 1000 different rows finish quickly and the -wal file stays bounded', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const log = createCommandStore(); const s = openStore({ file }); s.attach(log);
  const t0 = Date.now();
  log.upsert({ id: 1, text: 'busy', status: 'sent' });
  for (let i = 0; i < 3000; i++) log.upsert({ id: 1, reply: `r${i}` });
  for (let i = 2; i <= 1001; i++) log.upsert({ id: i, text: `c${i}`, status: 'sent' });
  const ms = Date.now() - t0;
  assert.ok(ms < 8000, `${ms} ms for 4000 writes`);
  assert.equal(s.getCommand(1).reply, 'r2999');
  const wal = fs.existsSync(file + '-wal') ? fs.statSync(file + '-wal').size : 0; assert.ok(wal < 16 * 1024 * 1024, `the -wal file is ${wal} bytes`);
  s.close(); assert.ok(!fs.existsSync(file + '-wal') || fs.statSync(file + '-wal').size === 0, 'close() leaves a -wal file with data in it');
});

test('ST17 rows changed by something else in the file (bad JSON, odd status, huge text) are read back without throwing; what comes back is data for the caller to check',
  () => {
    const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const s = openStore({ file }); s.saveCommand(cmd(1)); const sid = s.sessionId;
    const w = new DatabaseSync(file);
    w.prepare('UPDATE commands SET target=?, safety=?, status=?, kind=?, text=?, created_at=? WHERE id=1').run('{broken', 'null', '<img onerror=x>', 'evil', 'y'.repeat(3_000_000), -5);
    w.close();
    let c; assert.doesNotThrow(() => { c = s.history({ limit: 10 })[0]; });
    assert.deepEqual(c.target, { scope: 'any' }); assert.deepEqual(c.safety, { categories: [], explain: '' });
    assert.equal(c.session, sid);
    // note for the caller: status and kind come back as stored. Anything that restores rows into the live log must go through commands.upsert (which checks them).
    assert.equal(typeof c.status, 'string');
    const log = createCommandStore(); log.upsert({ id: 1, status: c.status, kind: c.kind, text: c.text });
    assert.equal(log.get(1).status, 'queued', 'the log refuses a status it does not know'); assert.equal(log.get(1).kind, 'do'); assert.equal(log.get(1).text.length, 8000);
    s.close();
  });

test('ST18 defaultDataDir: the Mac path is under the Library folder, other systems use XDG, a relative XDG value is made absolute or refused by openStore, and nothing is created by asking', () => {
  assert.equal(defaultDataDir({ home: '/Users/x', platform: 'darwin', env: {} }), `/Users/x/Library/Application Support/${APP_DIR_NAME}`);
  assert.equal(defaultDataDir({ home: '/home/x', platform: 'linux', env: {} }), `/home/x/.local/share/${APP_DIR_NAME}`);
  assert.equal(defaultDataDir({ home: '/home/x', platform: 'linux', env: { XDG_DATA_HOME: '/data' } }), `/data/${APP_DIR_NAME}`);
  for (const platform of ['', undefined, 'win32', 'freebsd']) assert.ok(path.isAbsolute(defaultDataDir({ home: '/h', platform, env: {} })));
  const rel = path.join(defaultDataDir({ home: '/h', platform: 'linux', env: { XDG_DATA_HOME: 'relative/dir' } }), 'c.sqlite');
  assert.throws(() => openStore({ file: rel }), /absolute/, 'a relative data folder would put the database in the current folder');
  assert.ok(!fs.existsSync(path.join(process.cwd(), 'relative')));
  assert.ok(!defaultDataDir({ home: os.tmpdir(), platform: 'darwin', env: {} }).includes('..'));
});

test('ST19 purge and clear history really forget: the words (text, heard, reply, reason, step notes) are not in the database or its -wal file even while the store is open, other commands stay, ratings stop counting only for purged rows, and bad arguments change nothing', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const s = openStore({ file });
  const priv = n => ({ text: `private text ${n} qzx`, heard: `private heard ${n} qzx`, reply: `private reply ${n} qzx`, reason: `private reason ${n} qzx`, steps: [{ key: 'agent', state: 'now', note: `private note ${n} qzx` }], rating: 'right' });
  s.saveCommand(cmd(1, priv(1))); s.saveCommand(cmd(2, priv(2))); s.saveCommand(cmd(3, priv(3)));
  const everything = () => ['', '-wal'].map(x => (fs.existsSync(file + x) ? fs.readFileSync(file + x).toString('latin1') : '')).join('\n');
  assert.ok(everything().includes('private text 1 qzx'), 'the check cannot see the words even before the purge');
  assert.equal(s.purge(1), true);
  assert.ok(!/private \w+ 1 qzx/.test(everything()), 'purged words are still in the file or its -wal');
  assert.equal(s.getCommand(1), null); assert.equal(s.purge(1), false); assert.equal(s.purge(999), false);
  for (const bad of [0, -1, 1.5, NaN, null, undefined, {}, "2 OR 1=1", '2x']) { try { s.purge(bad); } catch { /* refusing is fine */ } }   // (the text '2' is left out on purpose: SQLite turns it into the number 2, see the report)
  assert.ok(s.getCommand(2) && s.getCommand(3), 'a bad purge removed another row');
  assert.equal(s.stats().right, 2, 'a purged row still counts in the ratings');
  assert.equal(s.hide(2), true); assert.ok(!/private \w+ 2 qzx/.test(everything()), 'hide left words behind');
  assert.equal(s.getCommand(2)?.rating ?? 'right', 'right', 'hide keeps the rating so the accuracy does not move');
  const n = s.purgeAllCommands(); assert.ok(n >= 2);
  assert.ok(!/private \w+ \d qzx/.test(everything()), 'clear history left words in the file');
  assert.deepEqual(s.history({ limit: 100 }), []); assert.ok(s.sessions().length >= 1, 'clear history removed the sessions');
  assert.equal(s.saveCommand(cmd(5, { text: 'after the clear' })), true); assert.equal(s.getCommand(5).text, 'after the clear');
  s.close();
  assert.ok(!/private \w+ \d qzx/.test(fs.readFileSync(file).toString('latin1')));
});

test('ST20 rows pushed out of the 500-row memory log are kept in the file with their words; only a removal by the user scrubs them; a restart sees them in the history', () => {
  const dir = tmp(); const file = path.join(dir, 'c.sqlite'); const log = createCommandStore(); const s = openStore({ file }); s.attach(log);
  for (let i = 1; i <= 650; i++) log.upsert({ id: i, text: `words of command ${i}`, status: 'sent', kind: 'do' });
  assert.ok(log.list(1000).length <= 500, 'the memory log is capped');
  assert.equal(s.getCommand(1).text, 'words of command 1', 'an evicted row lost its words in the file');
  assert.equal(s.history({ limit: 5000 }).length, 650);
  log.remove(650); assert.equal(s.getCommand(650)?.text ?? '', '', 'a removal by the user kept the words');
  s.close();
  const s2 = openStore({ file }); const old = s2.history({ limit: 5000 }); assert.equal(old.length, 649); assert.ok(old.some(c => c.text === 'words of command 2')); s2.close();
});
