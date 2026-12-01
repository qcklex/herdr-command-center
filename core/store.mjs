import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 1;
export const APP_DIR_NAME = 'Herdr Command Center';
export const DB_NAME = 'commands.sqlite';

const RATINGS = ['right', 'wrong', 'misheard'];
const STATUS = ['queued', 'seen', 'needs_ok', 'sent', 'done', 'not_done', 'todo'];

export function defaultDataDir({ home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_DIR_NAME);
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), APP_DIR_NAME);
}

const MIGRATIONS = [
  `CREATE TABLE sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     app_version TEXT
   );
   CREATE TABLE commands (
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     id INTEGER NOT NULL,
     text TEXT NOT NULL DEFAULT '',
     heard TEXT,
     via TEXT NOT NULL DEFAULT 'typed',
     kind TEXT NOT NULL DEFAULT 'do',
     kind_source TEXT NOT NULL DEFAULT 'guess',
     target TEXT NOT NULL DEFAULT '{"scope":"any"}',
     status TEXT NOT NULL,
     reason TEXT,
     reply TEXT,
     routed_pane TEXT,
     routed_name TEXT,
     edited INTEGER NOT NULL DEFAULT 0,
     rating TEXT CHECK (rating IS NULL OR rating IN ('right','wrong','misheard')),
     safety TEXT NOT NULL DEFAULT '{"categories":[],"explain":""}',
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     hidden INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (session_id, id)
   );
   CREATE TABLE steps (
     session_id INTEGER NOT NULL,
     command_id INTEGER NOT NULL,
     idx INTEGER NOT NULL,
     key TEXT NOT NULL,
     state TEXT NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     PRIMARY KEY (session_id, command_id, idx),
     FOREIGN KEY (session_id, command_id) REFERENCES commands(session_id, id) ON DELETE CASCADE
   );
   CREATE INDEX commands_created ON commands(created_at);
   CREATE INDEX commands_rating ON commands(rating) WHERE rating IS NOT NULL;`,
];

const jsonOr = (s, fallback) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : fallback; } catch { return fallback; } };

/**
 * @param {{file?: string, clock?: {now():number}, appVersion?: string}} o  `file` is an absolute path, or ':memory:' for tests.
 */
export function openStore({ file, clock = { now: () => Date.now() }, appVersion = null } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('openStore needs a file path');
  const memory = file === ':memory:';
  if (!memory) {
    if (!path.isAbsolute(file)) throw new Error('the database file must be an absolute path');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const sfx of ['', '-wal', '-shm']) { try { fs.writeFileSync(file + sfx, '', { flag: 'a', mode: 0o600 }); fs.chmodSync(file + sfx, 0o600); } catch { /* the open below reports a real problem */ } }
  }
  const db = new DatabaseSync(file);
  let closed = false;
  try {
    if (!memory) db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
    db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
    const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
    let version = row && row.v ? Number(row.v) : 0;
    if (version > SCHEMA_VERSION) throw new Error(`the database was written by a newer app (schema ${version}, this app knows ${SCHEMA_VERSION})`);
    while (version < SCHEMA_VERSION) {
      db.exec('BEGIN');
      try { db.exec(MIGRATIONS[version]); version += 1; db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    if (!memory) { try { fs.chmodSync(file, 0o600); } catch { /* best effort */ } }
  } catch (e) { try { db.close(); } catch { /* ignore */ } throw e; }

  const sessionId = Number(db.prepare('INSERT INTO sessions (started_at, app_version) VALUES (?, ?)').run(clock.now(), appVersion).lastInsertRowid);

  const q = {
    upsert: db.prepare(`INSERT INTO commands (session_id,id,text,heard,via,kind,kind_source,target,status,reason,reply,routed_pane,routed_name,edited,rating,safety,created_at,updated_at,hidden)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
      ON CONFLICT(session_id,id) DO UPDATE SET text=excluded.text, heard=excluded.heard, via=excluded.via, kind=excluded.kind, kind_source=excluded.kind_source, target=excluded.target,
        status=excluded.status, reason=excluded.reason, reply=excluded.reply, routed_pane=excluded.routed_pane, routed_name=excluded.routed_name, edited=excluded.edited,
        rating=excluded.rating, safety=excluded.safety, updated_at=excluded.updated_at, hidden=0`),
    delSteps: db.prepare('DELETE FROM steps WHERE session_id=? AND command_id=?'),
    insStep: db.prepare('INSERT INTO steps (session_id,command_id,idx,key,state,note) VALUES (?,?,?,?,?,?)'),
    get: db.prepare('SELECT * FROM commands WHERE session_id=? AND id=?'),
    steps: db.prepare('SELECT key,state,note FROM steps WHERE session_id=? AND command_id=? ORDER BY idx'),
    list: db.prepare('SELECT * FROM commands WHERE hidden=0 ORDER BY created_at DESC, session_id DESC, id DESC LIMIT ?'),
    listExcept: db.prepare('SELECT * FROM commands WHERE hidden=0 AND session_id<>? ORDER BY created_at DESC, session_id DESC, id DESC LIMIT ?'),
    accBySession: db.prepare("SELECT session_id AS session, SUM(rating='right') AS r, SUM(rating='wrong') AS w, SUM(rating='misheard') AS m, SUM(rating IS NULL) AS u FROM commands WHERE routed_pane IS NOT NULL GROUP BY session_id"),
    listSession: db.prepare('SELECT * FROM commands WHERE hidden=0 AND session_id=? ORDER BY created_at DESC, id DESC LIMIT ?'),
    rate: db.prepare('UPDATE commands SET rating=?, updated_at=? WHERE session_id=? AND id=?'),
    purgeOne: db.prepare('DELETE FROM commands WHERE session_id=? AND id=?'),
    purgeAll: db.prepare('DELETE FROM commands'),
    hide: db.prepare("UPDATE commands SET hidden=1, text='', heard=NULL, reply=NULL, reason=NULL, updated_at=? WHERE session_id=? AND id=?"),
    hideSteps: db.prepare('DELETE FROM steps WHERE session_id=? AND command_id=?'),
    stats: db.prepare('SELECT rating, COUNT(*) AS n FROM commands WHERE rating IS NOT NULL GROUP BY rating'),
    sessions: db.prepare('SELECT id, started_at, ended_at, app_version FROM sessions ORDER BY id DESC LIMIT ?'),
    endSession: db.prepare('UPDATE sessions SET ended_at=? WHERE id=?'),
  };

  const inTx = fn => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; } };
  const rowToCommand = (r, session = r.session_id) => ({
    session, id: Number(r.id), text: r.text, heard: r.heard, via: r.via, kind: r.kind, kindSource: r.kind_source,
    target: jsonOr(r.target, { scope: 'any' }), status: r.status, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
    steps: q.steps.all(r.session_id, r.id).map(s => ({ key: s.key, state: s.state, note: s.note })),
    safety: jsonOr(r.safety, { categories: [], explain: '' }), reason: r.reason, reply: r.reply,
    routedTo: r.routed_pane ? { pane_id: r.routed_pane, name: r.routed_name ?? '' } : null, edited: !!r.edited, rating: r.rating,
  });
  const live = () => { if (closed) throw new Error('the store is closed'); };

  const api = {
    file, sessionId, schemaVersion: SCHEMA_VERSION,

    saveCommand(c) {
      live();
      if (!c || !Number.isInteger(c.id) || c.id <= 0) throw new Error('a command needs a positive integer id');
      if (!STATUS.includes(c.status)) throw new Error('unknown status');
      if (c.rating != null && !RATINGS.includes(c.rating)) throw new Error('unknown rating');
      inTx(() => {
        q.upsert.run(sessionId, c.id, String(c.text ?? ''), c.heard ?? null, c.via === 'voice' ? 'voice' : 'typed', String(c.kind ?? 'do'), c.kindSource === 'user' ? 'user' : 'guess',
          JSON.stringify(c.target ?? { scope: 'any' }), c.status, c.reason ?? null, c.reply ?? null, c.routedTo?.pane_id ?? null, c.routedTo?.name ?? null, c.edited ? 1 : 0,
          c.rating ?? null, JSON.stringify(c.safety ?? { categories: [], explain: '' }), Number(c.createdAt ?? clock.now()), Number(c.updatedAt ?? clock.now()));
        q.delSteps.run(sessionId, c.id);
        (c.steps ?? []).forEach((s, i) => q.insStep.run(sessionId, c.id, i, String(s.key), String(s.state), String(s.note ?? '')));
      });
      return true;
    },
    getCommand(id, { session = sessionId } = {}) { live(); const r = q.get.get(session, id); return r ? rowToCommand(r) : null; },
    history({ limit = 200, session = null, exceptSession = null } = {}) {
      live(); const n0 = Number(limit) | 0; const n = n0 >= 1 ? Math.min(5000, n0) : 200;
      if (exceptSession != null) return q.listExcept.all(exceptSession, n).map(r => rowToCommand(r));
      return (session == null ? q.list.all(n) : q.listSession.all(session, n)).map(r => rowToCommand(r));
    },
    setRating(id, rating, { session = sessionId } = {}) {
      live(); if (rating !== null && !RATINGS.includes(rating)) throw new Error('unknown rating');
      return Number(q.rate.run(rating, clock.now(), session, id).changes) === 1;
    },
    hide(id, { session = sessionId } = {}) {
      live(); const n = inTx(() => { const c = Number(q.hide.run(clock.now(), session, id).changes); q.hideSteps.run(session, id); return c; });
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
      return n === 1;
    },
    purge(id, { session = sessionId } = {}) {
      live(); const n = Number(q.purgeOne.run(session, id).changes); try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } return n === 1;
    },
    purgeAllCommands() { live(); const n = Number(q.purgeAll.run().changes); try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } return n; },
    stats() {
      live(); const out = { right: 0, wrong: 0, misheard: 0 };
      for (const r of q.stats.all()) out[r.rating] = Number(r.n);
      const rated = out.right + out.wrong;
      return { ...out, accuracy: rated ? out.right / rated : null };
    },
    accuracy() {
      live();
      const rate = (r, w) => (r + w ? r / (r + w) : null);
      const by = new Map(q.accBySession.all().map(x => [Number(x.session), x]));
      const sessions = q.sessions.all(1000).map(x => {
        const a = by.get(Number(x.id)); const right = Number(a?.r ?? 0), wrong = Number(a?.w ?? 0), misheard = Number(a?.m ?? 0), unrated = Number(a?.u ?? 0);
        return { session: Number(x.id), startedAt: Number(x.started_at), endedAt: x.ended_at == null ? null : Number(x.ended_at), right, wrong, misheard, unrated, routed: right + wrong + misheard + unrated, rate: rate(right, wrong) };
      }).reverse();
      const totals = sessions.reduce((t, x) => ({ right: t.right + x.right, wrong: t.wrong + x.wrong, misheard: t.misheard + x.misheard, unrated: t.unrated + x.unrated }), { right: 0, wrong: 0, misheard: 0, unrated: 0 });
      const routed = totals.right + totals.wrong + totals.misheard + totals.unrated;
      return { schema: 'cc-accuracy/1', generatedAt: clock.now(), rate: rate(totals.right, totals.wrong), totals: { ...totals, routed, rate: rate(totals.right, totals.wrong) }, sessions };
    },
    sessions(limit = 20) { live(); return q.sessions.all(limit).map(s => ({ id: Number(s.id), startedAt: Number(s.started_at), endedAt: s.ended_at == null ? null : Number(s.ended_at), appVersion: s.app_version })); },

    attach(commands) {
      for (const c of commands.list(10000)) { try { api.saveCommand(c); } catch { /* skip a row that does not fit */ } }
      return commands.subscribe(ev => {
        if (closed) return;
        try {
          if (ev.type === 'upsert') api.saveCommand(ev.command);
          else if (ev.type === 'remove' && !ev.evicted) api.hide(ev.id);
        } catch { /* a failed write must not stop the app; the log in memory stays right */ }
      });
    },
    close() {
      if (closed) return; closed = true;
      try { q.endSession.run(clock.now(), sessionId); } catch { /* ignore */ }
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
      try { db.close(); } catch { /* ignore */ }
    },
  };
  return api;
}
