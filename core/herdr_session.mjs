import { execFile, spawn as realSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const GHOSTTY_APP = '/Applications/Ghostty.app';
const HERDR_CANDIDATES = ['/opt/homebrew/bin/herdr', '/usr/local/bin/herdr', path.join(os.homedir(), '.local/bin/herdr')];

const run = (file, args, { timeoutMs = 8000 } = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: os.homedir() } }, (err, stdout) => err ? reject(err) : resolve(String(stdout)));
});

export function findHerdr({ exists = fs.existsSync } = {}) { return HERDR_CANDIDATES.find(p => exists(p)) ?? null; }
export function findGhostty({ exists = fs.existsSync } = {}) { return exists(GHOSTTY_APP) ? GHOSTTY_APP : null; }

export function parseSessions(text) {
  let j; try { j = JSON.parse(text); } catch { return []; }
  const list = Array.isArray(j?.sessions) ? j.sessions : [];
  return list.filter(s => s && typeof s.name === 'string' && NAME_RE.test(s.name) && typeof s.socket_path === 'string')
    .map(s => ({ name: s.name, running: s.running === true, isDefault: s.default === true, dir: String(s.session_dir ?? ''), socket: s.socket_path }));
}

export function pickLatest(sessions, { mtimeOf = s => { try { return fs.statSync(s).mtimeMs; } catch { return 0; } } } = {}) {
  const running = sessions.filter(s => s.running);
  if (!running.length) return null;
  const d = running.find(s => s.isDefault);
  if (d) return d;
  return [...running].sort((a, b) => mtimeOf(b.socket) - mtimeOf(a.socket))[0];
}

export function freshName(sessions, now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const base = `cc-${String(now.getFullYear()).slice(2)}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  const taken = new Set(sessions.map(s => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now() % 100000}`;
}

export function parseGhosttyHerdr(psText) {
  const procs = new Map();
  for (const line of String(psText ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
  }
  const isGhostty = c => /\/Ghostty\.app\/Contents\/MacOS\/ghostty(\s|$)/.test(c);
  const clientOf = c => {
    const t = c.trim().split(/\s+/); const bin = t[0] ?? '';
    if (!/(^|\/)herdr$/.test(bin) || t[1] === 'server') return undefined;
    const i = t.indexOf('--session'); if (i > 0 && NAME_RE.test(t[i + 1] ?? '')) return t[i + 1];
    if (t[1] === 'session' && t[2] === 'attach' && NAME_RE.test(t[3] ?? '')) return t[3];
    return t.length === 1 ? null : undefined;
  };
  for (const [pid, p] of procs) {
    const session = clientOf(p.cmd); if (session === undefined) continue;
    for (let q = p.ppid, hops = 0; q > 1 && hops < 12; hops++) { const a = procs.get(q); if (!a) break; if (isGhostty(a.cmd)) return { pid, session }; q = a.ppid; }
  }
  return null;
}

export function herdrArgs(mode, name) {
  if (mode === 'default') return [];
  if (!NAME_RE.test(String(name))) throw new Error('bad session name');
  if (mode === 'attach') return ['session', 'attach', name];
  if (mode === 'new') return ['--session', name];
  throw new Error('bad mode');
}

export function ghosttyLaunch(herdrBin, mode, name, env = process.env) {
  const strip = Object.keys(env).filter(k => /^HERDR_[A-Z0-9_]{1,60}$/.test(k)).flatMap(k => ['-u', k]);
  return { file: '/usr/bin/open', args: ['-na', GHOSTTY_APP, '--args', '-e', '/usr/bin/env', ...strip, herdrBin, ...herdrArgs(mode, name)] };
}

/**
 * @param {{ list?: (...args: any[]) => any, spawn?: (...args: any[]) => any, exists?: (...args: any[]) => any, herdr?: string|null, sleep?: (...args: any[]) => any, now?: (...args: any[]) => any, mtimeOf?: (...args: any[]) => any, ps?: (...args: any[]) => any, env?: Record<string, any> }} o  everything injectable for tests
 */
export function createSessionLauncher({ list, ps, spawn = realSpawn, exists = fs.existsSync, herdr = findHerdr({ exists }), sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => new Date(), mtimeOf, env = process.env } = {}) {
  const listSessions = list ?? (async () => { if (!herdr) return []; return parseSessions(await run(herdr, ['session', 'list', '--json'])); });
  const ghostty = findGhostty({ exists });
  const readPs = ps ?? (() => run('/bin/ps', ['-axo', 'pid=,ppid=,command=']));
  const showing = async () => { try { return parseGhosttyHerdr(await readPs()); } catch { return null; } };
  let info = { mode: 'none', session: null, socket: null, ghostty: !!ghostty, ghosttyOpened: false, herdr: !!herdr, note: '' };

  function openGhostty(mode, name) {
    if (!ghostty) throw Object.assign(new Error('Ghostty is not installed in /Applications.'), { code: 'no_ghostty' });
    if (!herdr) throw Object.assign(new Error('herdr was not found.'), { code: 'no_herdr' });
    const { file, args } = ghosttyLaunch(herdr, mode, name, env);
    const c = spawn(file, args, { stdio: 'ignore', detached: true });
    c.on?.('error', () => {}); c.unref?.();
    info = { ...info, ghosttyOpened: true };
  }

  return {
    herdrPath: () => herdr,
    info: () => ({ ...info }),
    listSessions,
    async prepare({ openWindow = true, waitMs = 20000 } = {}) {
      if (!herdr) { info = { ...info, mode: 'none', note: 'herdr was not found on this Mac.' }; return info; }
      const sessions = await listSessions();
      const latest = pickLatest(sessions, { mtimeOf });
      if (latest) {
        info = { ...info, mode: 'attached', session: latest.name, socket: latest.socket, existing: sessions.filter(s => s.running).map(s => s.name), note: '' };
        const open = openWindow ? await showing() : null;
        if (open) info = { ...info, ghosttyAlreadyOpen: true, note: 'A Ghostty window already shows herdr, so no new one was opened.' };
        else if (openWindow) { try { openGhostty(latest.isDefault ? 'default' : 'attach', latest.name); } catch (e) { info.note = e.message; } }
        return info;
      }
      const name = freshName(sessions, now());
      const socket = path.join(os.homedir(), '.config/herdr/sessions', name, 'herdr.sock');
      info = { ...info, mode: 'created', session: name, socket, existing: [], note: '' };
      if (!openWindow) return info;
      try { openGhostty('new', name); } catch (e) { info.note = e.message; return info; }
      const end = Date.now() + waitMs;
      while (Date.now() < end) { if (exists(socket)) return info; await sleep(250); }
      info.note = 'The new herdr session did not answer in time. Look at the Ghostty window.';
      return info;
    },
    openCurrent() {
      if (!info.session) throw Object.assign(new Error('No herdr session is chosen yet.'), { code: 'no_session' });
      const isDefault = info.session === 'default';
      openGhostty(info.mode === 'created' ? 'attach' : (isDefault ? 'default' : 'attach'), info.session);
      return info;
    },
  };
}
