import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';

const IMG = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif']]);
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__', 'dist', 'build', 'vendor', 'coverage', '.turbo', 'Pods', 'target', '.svn', '.hg', 'Library', '.Trash']);
const RENDERISH = /(screenshot|screen-?shot|shots?|render|preview|snapshot|e2e|test-results|playwright|visual|artifact|captures?)/i;
const NOT_RENDER = /(^|[/_. -])(icons?|favicons?|logos?|sprites?|avatars?|brands?|og-image|apple-touch|thumbs?|emoji|badges?)([/_. -]|\d|$)/i;
const NOT_APP = /^(\d[\d.]*|claude.*|electron.*|herdr.*|codex.*|node-gyp|ssh|mcp.*|rapportd|ControlCenter|Code Helper.*|Cursor.*)$/i;
const BRIEF = /^(fix-brief|brief|task|qa-brief|qa-plan)\.md$/i;
const BRIEF_LATER = /^(plan|build)\.md$/i;
export const LIMITS = { depth: 7, entries: 15000, scanMs: 2500, minBytes: 4096, maxImage: 15 * 1024 * 1024, items: 14, briefBytes: 200 * 1024, servers: 6, cacheMs: 20000 };

const strip = s => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
const inside = (p, root) => p === root || p.startsWith(root + path.sep);
const run = (file, args, timeoutMs = 4000) => new Promise(res => execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { PATH: '/usr/sbin:/usr/bin:/bin', HOME: os.homedir() } }, (e, out) => res(e && !out ? '' : String(out))));

export function parseBrief(md) {
  const text = String(md ?? '').slice(0, LIMITS.briefBytes); let title = ''; const items = []; let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const h = /^#{1,3}\s+(.+)$/.exec(line); if (h && !title) { title = strip(h[1].replace(/[*_`]/g, '')).slice(0, 140); continue; }
    const li = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (li && items.length < LIMITS.items) { const t = strip(li[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '')).slice(0, 220); if (t.length >= 4) items.push(t); }
  }
  return { title, items };
}

export function projectRoots(cwds, { home = os.homedir(), exists = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }, real = p => { try { return fs.realpathSync(p); } catch { return null; } } } = {}) {
  const out = [];
  const h = real(home) ?? home;
  for (const c of cwds) {
    if (typeof c !== 'string' || !c.startsWith('/') || c.length > 1024) continue;
    const r = real(c); if (!r || !exists(r) || !inside(r, h) || r === h) continue;
    const rel = path.relative(h, r).split(path.sep);
    if (/^(Library|\.Trash|\.config|\.cache|\.npm|\.local)$/.test(rel[0]) || rel.some(s => s === '.Trash')) continue;
    if (rel.length < 2 && /^(Desktop|Documents|Downloads|Movies|Music|Pictures|Public|Applications)$/.test(rel[0])) continue;
    if (!out.some(o => o === r)) out.push(r);
  }
  return out.filter(a => !out.some(b => b !== a && inside(a, b)));
}

/** @param {{getModel?:()=>any, home?:string, now?:()=>number, listServers?:()=>Promise<any[]>, probe?:(port:any)=>Promise<any>, selfPorts?:()=>any[]}} [o] */
export function createPreview({ getModel, home = os.homedir(), now = () => Date.now(), listServers = defaultListServers, probe = defaultProbe, selfPorts = () => [] } = {}) {
  const cache = new Map();
  const memo = (key, fn) => {
    const c = cache.get(key); if (c && now() - c.at < LIMITS.cacheMs) return c.value;
    const value = Promise.resolve().then(fn).catch(() => null); cache.set(key, { at: now(), value }); if (cache.size > 200) cache.delete(cache.keys().next().value); return value;
  };

  const find = tabId => { const m = getModel?.(); for (const w of m?.workspaces ?? []) for (const t of w.tabs ?? []) if (t.id === tabId) return { m, w, t }; return null; };
  const rootsOfTab = t => projectRoots((t.panes ?? []).map(p => p.cwd).filter(Boolean), { home });
  const shownPath = p => ['~', ...path.relative(home, p).split(path.sep)].join('/');

  const renderRoots = roots => {
    const out = new Set(roots);
    for (const r of roots) { let d = path.dirname(r); for (let i = 0; i < 5 && inside(d, home) && d !== home && path.relative(home, d).split(path.sep).length >= 2; i++) { for (const n of ['screenshots', 'screenshot', 'shots', 'renders', 'artifacts']) { const c = path.join(d, n); try { if (fs.lstatSync(c).isDirectory()) out.add(fs.realpathSync(c)); } catch { /* not there */ } } d = path.dirname(d); } }
    return [...out];
  };

  async function newestRender(tabRoots) {
    const roots = renderRoots(tabRoots);
    const end = Date.now() + LIMITS.scanMs; let seen = 0; const cands = [];
    for (const root of roots) {
      const queue = [[root, 0]];
      while (queue.length && seen < LIMITS.entries && Date.now() < end) {
        const [dir, depth] = queue.shift(); let d;
        try { d = await fs.promises.opendir(dir); } catch { continue; }
        for await (const e of d) {
          if (++seen > LIMITS.entries || Date.now() > end) break;
          if (e.isSymbolicLink()) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) { if (depth < LIMITS.depth && !SKIP_DIRS.has(e.name)) queue.push([full, depth + 1]); continue; }
          const type = IMG.get(path.extname(e.name).toLowerCase()); if (!e.isFile() || !type) continue;
          let st; try { st = await fs.promises.stat(full); } catch { continue; }
          if (st.size < LIMITS.minBytes || st.size > LIMITS.maxImage) continue;
          const rel = path.relative(root, full);
          if (NOT_RENDER.test(rel)) continue;
          cands.push({ full, type, mtime: st.mtimeMs, size: st.size, renderish: RENDERISH.test(rel) || /(^|\/)(screenshots?|shots|renders|artifacts)$/i.test(root), root });
        }
      }
    }
    const pool = cands.some(c => c.renderish) ? cands.filter(c => c.renderish) : cands;
    pool.sort((a, b) => b.mtime - a.mtime);
    return pool[0] ?? null;
  }

  async function newestBrief(roots) {
    const dirs = new Set(); const h = home;
    for (const r of roots) { let d = r; for (let i = 0; i < 5 && inside(d, h) && d !== h; i++) { if (path.relative(h, d).split(path.sep).length >= 2) dirs.add(d); d = path.dirname(d); } }
    const pick = async re => {
      let best = null;
      for (const d of dirs) {
        let names; try { names = await fs.promises.readdir(d); } catch { continue; }
        for (const n of names) {
          if (!re.test(n)) continue;
          const f = path.join(d, n); let st; try { st = await fs.promises.stat(f); } catch { continue; }
          if (!st.isFile() || st.size > LIMITS.briefBytes * 4) continue;
          if (!best || st.mtimeMs > best.mtime) best = { file: f, mtime: st.mtimeMs };
        }
      }
      return best;
    };
    const best = (await pick(BRIEF)) ?? (await pick(BRIEF_LATER));
    if (!best) return null;
    let md; try { md = await fs.promises.readFile(best.file, 'utf8'); } catch { return null; }
    return { ...parseBrief(md), file: shownPath(best.file), mtime: best.mtime };
  }

  async function liveApps(roots) {
    if (!roots.length) return [];
    const listening = await listServers(); const mine = new Set(selfPorts());
    const out = [];
    for (const s of listening) {
      if (mine.has(s.port) || !s.cwd || NOT_APP.test(s.command ?? '')) continue;
      let cwd = s.cwd; try { cwd = fs.realpathSync(s.cwd); } catch { /* keep as is */ }
      const root = roots.find(r => inside(cwd, r)); if (!root) continue;
      if (out.some(o => o.port === s.port)) continue;
      const p = await probe(s.port);
      if (!p.http || p.status < 200 || p.status >= 400) continue;
      out.push({ port: s.port, command: strip(s.command).slice(0, 40), title: strip(p.title).slice(0, 80), status: p.status, frameable: p.frameable, folder: shownPath(cwd) });
      if (out.length >= LIMITS.servers) break;
    }
    return out;
  }

  /** Everything for one tab. @returns {Promise<Record<string, any>>} */
  async function tab(tabId) {
    const f = find(tabId); if (!f) return { ok: false, found: false, note: 'That tab is not there any more.' };
    const roots = rootsOfTab(f.t);
    const base = { ok: true, kind: 'tab', tab: { id: f.t.id, label: strip(f.t.label ?? f.t.id).slice(0, 80) }, space: { id: f.w.id, label: strip(f.w.label ?? f.w.id).slice(0, 80) }, folders: roots.map(shownPath) };
    if (!roots.length) return { ...base, hasProject: false, note: 'The agents in this tab are not working in a project folder (they run from your home folder), so there is nothing to show.' };
    const key = roots.join('|');
    const [render, brief, apps] = await Promise.all([memo('r:' + key, () => newestRender(roots)), memo('b:' + key, () => newestBrief(roots)), memo('a:' + key, () => liveApps(roots))]);
    return {
      ...base, hasProject: true,
      render: render ? { name: path.basename(render.full).slice(0, 120), where: shownPath(path.dirname(render.full)), mtime: Math.round(render.mtime), size: render.size, url: `/api/preview/image?tab_id=${encodeURIComponent(f.t.id)}&v=${Math.round(render.mtime)}` } : null,
      apps: apps ?? [], brief: brief ?? null,
    };
  }

  async function space(wsId) {
    const m = getModel?.(); const w = (m?.workspaces ?? []).find(x => x.id === wsId);
    if (!w) return { ok: false, found: false, note: 'That space is not there any more.' };
    const rows = [];
    for (const t of w.tabs ?? []) {
      const x = await tab(t.id);
      const agents = (t.panes ?? []).filter(p => p.agent);
      rows.push({
        id: t.id, label: strip(t.label ?? t.id).slice(0, 80), status: t.status ?? 'unknown', panes: (t.panes ?? []).length,
        agents: agents.slice(0, 8).map(p => strip(p.name ?? p.agent).slice(0, 40)),
        hasProject: !!x.hasProject, folders: x.folders ?? [], render: x.render ?? null, apps: (x.apps ?? []).length, brief: x.brief ? { title: x.brief.title, file: x.brief.file, mtime: x.brief.mtime } : null,
      });
    }
    return { ok: true, kind: 'space', space: { id: w.id, label: strip(w.label ?? w.id).slice(0, 80), status: w.status ?? 'unknown', tabs: rows.length, panes: rows.reduce((n, r) => n + r.panes, 0) }, tabs: rows };
  }

  async function image(tabId) {
    const f = find(tabId); if (!f) return null;
    const roots = rootsOfTab(f.t); if (!roots.length) return null;
    const r = await memo('r:' + roots.join('|'), () => newestRender(roots)); if (!r) return null;
    let real; try { real = fs.realpathSync(r.full); } catch { return null; }
    if (!renderRoots(roots).some(x => inside(real, x))) return null;
    return { file: real, type: r.type, size: r.size };
  }

  return { tab, space, image, clear: () => cache.clear() };
}

async function defaultListServers() {
  const out = await run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']);
  const socks = []; let pid = null, cmd = '';
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1)); else if (line[0] === 'c') cmd = line.slice(1);
    else if (line[0] === 'n') { const m = /^(?:127\.0\.0\.1|\[::1\]|\*|localhost):(\d{2,5})$/.exec(line.slice(1)); if (m && pid) socks.push({ pid, command: cmd, port: Number(m[1]) }); }
  }
  const uniq = [...new Set(socks.map(s => s.pid))].slice(0, 80); if (!uniq.length) return [];
  const cw = await run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', uniq.join(','), '-F', 'pn']);
  const cwd = new Map(); let p2 = null;
  for (const line of cw.split('\n')) { if (line[0] === 'p') p2 = Number(line.slice(1)); else if (line[0] === 'n' && p2) cwd.set(p2, line.slice(1)); }
  return socks.filter(s => s.port > 1024).map(s => ({ ...s, cwd: cwd.get(s.pid) ?? null }));
}

function defaultProbe(port) {
  return new Promise(resolve => {
    const done = v => resolve(v);
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1200, headers: { accept: 'text/html', 'user-agent': 'herdr-command-center-preview' } }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { if (body.length < 6000) body += d; else res.destroy(); });
      const finish = () => {
        const xfo = String(res.headers['x-frame-options'] ?? ''), csp = String(res.headers['content-security-policy'] ?? '');
        const fa = /frame-ancestors\s+([^;]*)/i.exec(csp);
        const blocked = /deny|sameorigin/i.test(xfo) || (fa && !/(^|\s)(\*|http:\/\/127\.0\.0\.1:\*|http:\/\/localhost:\*)(\s|$)/.test(fa[1]));
        done({ http: true, status: res.statusCode, title: (/<title[^>]*>([^<]*)/i.exec(body) ?? [])[1] ?? '', frameable: !blocked });
      };
      res.on('end', finish); res.on('close', finish);
    });
    req.on('timeout', () => { req.destroy(); done({ http: false }); });
    req.on('error', () => done({ http: false }));
  });
}
