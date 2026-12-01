import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(1);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const has = k => argv.includes(k);

export const STUB_PHRASE = 'Tell the Growth tab to draft the tick tock caption set for the launch.';

export function sampleRows(panes) {
  const P = name => panes[name] ?? null;
  const route = name => (P(name) ? { routedTo: { pane_id: P(name).id, name } } : {});
  const step = (...s) => ['secretary', 'space', 'tab', 'orchestrator', 'agent'].map((key, i) => ({ key, state: s[i][0], note: s[i][1] ?? '' }));
  return [
    { minutesAgo: 38, row: { id: 801, text: 'Run the weekly report now.', via: 'typed', kind: 'do', target: P('growth-pm') ? { scope: 'pane', pane_id: P('growth-pm').id, label: 'Agent: growth-pm' } : { scope: 'any' },
      status: 'not_done', reason: 'The agent is blocked on an approval, so herdr refused the prompt. The app never answers an approval for you.',
      steps: step(['done', 'Read it'], ['done', 'Acme'], ['done', 'Growth'], ['bypassed', 'Not needed'], ['stop', 'growth-pm is blocked']), ...route('growth-pm') } },
    { minutesAgo: 27, row: { id: 802, text: 'Where does the Gemini receipt switch stand?', via: 'voice', kind: 'ask', target: P('web-lead') ? { scope: 'pane', pane_id: P('web-lead').id, label: 'Agent: web-lead' } : { scope: 'any' },
      status: 'done', rating: 'right', reply: 'Receipt parsing now calls the Gemini model first.\nTests: 41 pass, 0 fail. Not merged: waiting on the key rotation.',
      steps: step(['done', 'Read it'], ['done', 'Acme'], ['done', 'Storefront'], ['done', 'web-lead'], ['done', 'Answered']), ...route('web-lead') } },
    { minutesAgo: 9, row: { id: 803, text: 'Tell the Growth tab to draft the tick tock caption set for the launch.', via: 'voice', kind: 'do', target: { scope: 'any' },
      status: 'sent', steps: step(['done', 'Read it'], ['done', 'Acme'], ['done', 'Growth'], ['done', 'growth-pm'], ['now', 'Working on it']), ...route('growth-pm') } },
    { minutesAgo: 3, row: { id: 804, text: 'Ask the web builder what is left before the portfolio deploy.', via: 'voice', kind: 'ask', target: { scope: 'any' },
      status: 'seen', steps: step(['done', 'Read it'], ['done', 'Web, Blog, Portfolio'], ['now', 'Finding the agent'], ['todo', ''], ['todo', '']) } },
    { minutesAgo: 1, row: { id: 805, text: 'Check the hosting refund and tell me when it lands.', via: 'typed', kind: 'do', target: { scope: 'any' },
      status: 'queued', steps: step(['now', 'Waiting to send'], ['todo', ''], ['todo', ''], ['todo', ''], ['todo', '']) } },
    { minutesAgo: 0, row: { id: 806, text: 'Email the client the new quote and mark the invoice paid.', via: 'voice', kind: 'do', target: { scope: 'any' },
      status: 'needs_ok', reason: 'Two agents fit (web-lead, growth-pm). Sends a message, email or public post; Pays, buys or books something',
      safety: { categories: ['mail', 'pay'], explain: 'Sends a message, email or public post; Pays, buys or books something' },
      steps: step(['stop', 'Needs your OK'], ['todo', ''], ['todo', ''], ['todo', ''], ['todo', ''])} },
  ];
}

const DAY = 86400000;
const KEYS5 = ['secretary', 'space', 'tab', 'orchestrator', 'agent'];
const chain = (...s) => KEYS5.map((key, i) => ({ key, state: s[i][0], note: s[i][1] ?? '' }));

export function sampleHistory(now = Date.now()) {
  const row = (session, id, daysAgo, o) => ({ session, id, via: 'voice', kind: 'ask', kindSource: 'guess', target: { scope: 'any' }, heard: null, edited: false, safety: { categories: [], explain: '' }, reply: null, reason: null, rating: null, routedTo: null, createdAt: now - daysAgo * DAY, updatedAt: now - daysAgo * DAY, ...o });
  const ok = (a, b, c, d, e) => chain(['done', 'Read it'], ['done', a], ['done', b], ['done', c], ['done', e ?? d]);
  return [
    row(3, 31, 0.8, { text: 'What is blocked right now?', status: 'done', rating: 'right', routedTo: { pane_id: 'w1:p1', name: 'sec-chief' }, reply: 'growth-pm is waiting on one approval.', steps: ok('Secretary', 'Chief', 'sec-chief', 'Answered') }),
    row(3, 28, 0.82, { text: 'Tell the web builder to rebuild the portfolio.', kind: 'do', status: 'done', rating: 'wrong', routedTo: { pane_id: 'w3:p1', name: 'blog-builder' }, reply: 'Rebuilt the blog instead.', steps: ok('Web, Blog, Portfolio', 'Main', 'blog-builder', 'Done') }),
    row(3, 24, 0.85, { text: 'Remember to check the hosting refund on Monday.', kind: 'remember', status: 'todo', steps: [] }),
    row(2, 17, 1.7, { text: 'Run the migration on the staging database.', kind: 'do', status: 'not_done', routedTo: { pane_id: 'w2:p3', name: 'web-lead' }, reason: 'The agent is blocked on an approval, so herdr refused the prompt.', steps: chain(['done', 'Read it'], ['done', 'Acme'], ['done', 'Storefront'], ['bypassed', ''], ['stop', 'web-lead is blocked']) }),
    row(2, 9, 1.75, { text: 'How many tests pass in the receipts package?', status: 'done', rating: 'right', routedTo: { pane_id: 'w2:p1', name: 'web-lead' }, reply: '41 pass, 0 fail.', steps: ok('Acme', 'Storefront', 'web-lead', 'Answered') }),
    row(1, 4, 3.2, { text: 'Tell the Growth tab to draft the launch captions.', kind: 'do', status: 'done', rating: null, routedTo: { pane_id: 'w2:p2', name: 'growth-pm' }, reply: 'Drafted 12 captions.', steps: ok('Acme', 'Growth', 'growth-pm', 'Done') }),
  ];
}

export function sampleAccuracy(rows, now = Date.now(), startedAt = now - 45 * 60000) {
  const part = o => ({ right: 0, wrong: 0, misheard: 0, unrated: 0, ...o });
  const withRate = x => { const routed = x.right + x.wrong + x.misheard + x.unrated; return { ...x, routed, rate: x.right + x.wrong ? x.right / (x.right + x.wrong) : null }; };
  const mine = { right: 0, wrong: 0, misheard: 0, unrated: 0 };
  for (const c of rows) if (c.routedTo) mine[c.rating ?? 'unrated']++;
  const sessions = [
    withRate({ session: 1, startedAt: now - 3.4 * DAY, endedAt: now - 3.3 * DAY, ...part({ right: 2, wrong: 2, unrated: 2 }) }),
    withRate({ session: 2, startedAt: now - 1.8 * DAY, endedAt: now - 1.7 * DAY, ...part({ right: 4, wrong: 3 }) }),
    withRate({ session: 3, startedAt: now - 0.9 * DAY, endedAt: now - 0.8 * DAY, ...part({ right: 7, wrong: 2, misheard: 1, unrated: 1 }) }),
    withRate({ session: 4, startedAt, endedAt: null, ...mine }),
  ];
  const t = sessions.reduce((a, x) => ({ right: a.right + x.right, wrong: a.wrong + x.wrong, misheard: a.misheard + x.misheard, unrated: a.unrated + x.unrated }), part({}));
  return { schema: 'cc-accuracy/1', generatedAt: now, rate: t.right + t.wrong ? t.right / (t.right + t.wrong) : null, totals: withRate(t), sessions };
}

export function sampleSections(now = Date.now(), step = 0) {
  const secretary = step === 0
    ? { summary: 'The night run is on track: 4 of 6 packages are done and nothing is blocked.', nextMoves: ['Review the designer report', 'Decide whether to turn dispatch on', 'Run the full test suite when the lock is free'] }
    : { summary: 'The night run is on track: 5 of 6 packages are done. One approval is waiting for you in Acme.', nextMoves: ['Approve the growth-pm prompt', 'Review the designer report', 'Decide whether to turn dispatch on', 'Run the full test suite when the lock is free'] };
  return [
    { id: 'secretary', title: 'Secretary', ...secretary, updatedAt: now - (step ? 0 : 12 * 60000) },
    { id: 'acme', title: 'Acme', summary: 'Receipt parsing now calls Gemini first. Growth has the caption set drafted and waits on one approval.', nextMoves: ['Approve the growth-pm prompt', 'Rotate the Gemini key', 'Merge the caption branch'], updatedAt: now - 40 * 60000 },
    { id: 'web-blog-portfolio', title: 'Web, Blog, Portfolio', summary: 'The portfolio deploy waits for the build to finish. The blog has no open work.', nextMoves: ['Check the portfolio build', 'Deploy the portfolio'], updatedAt: now - 3 * 3600000 },
  ];
}

export function createDemoRouter({ store, choices, isDown = () => false, doneAfterMs = 2500 }) {
  const held = id => id === 806 && store.get(806)?.status === 'needs_ok';
  return {
    held,
    owns: id => id >= 801 && id <= 806,
    approve(id) { if (held(id)) store.upsert({ id, reason: 'Two agents fit (web-lead, growth-pm). Pick one of them below. Approve alone cannot choose.' }); },
    cancel(id) { store.upsert({ id, status: 'not_done', reason: 'You chose not to send it.', steps: chain(['stop', 'Cancelled'], ['todo', ''], ['todo', ''], ['todo', ''], ['todo', '']) }); },
    candidates: id => (held(id) ? choices().map(({ pane_id, name }) => ({ pane_id, name })) : null),
    choose(id, paneId) {
      const pick = held(id) ? choices().find(c => c.pane_id === paneId) : null;
      if (!pick) return false;
      const routedTo = { pane_id: pick.pane_id, name: pick.name }, note = 'You chose ' + pick.name;
      store.upsert({ id, status: 'sent', reason: null, routedTo, steps: chain(['done', note], ['done', ''], ['done', ''], ['done', pick.name], ['now', 'Demo: nothing is sent']) });
      setTimeout(() => { if (!isDown()) store.upsert({ id, status: 'done', reply: 'Demo only: nothing was sent to any agent.', steps: chain(['done', note], ['done', ''], ['done', ''], ['done', pick.name], ['done', 'Answered']) }); }, doneAfterMs);
      return true;
    },
  };
}

export function addCandidatesRoute(server, { token, candidates }) {
  const original = server.listeners('request')[0];
  server.removeAllListeners('request');
  const json = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  server.on('request', (req, res) => {
    const m = req.method === 'GET' ? /^\/api\/command\/([0-9]{1,9})\/candidates$/.exec(String(req.url).split('?')[0]) : null;
    if (!m) return original.call(server, req, res);
    const port = server.address().port, host = req.headers.host;
    const plain = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(msg); };
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return plain(403, 'bad host');
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return plain(403, 'bad origin');
    const cookie = Object.fromEntries(String(req.headers.cookie ?? '').split(';').map(c => c.trim().split(/=(.*)/s)).filter(x => x[0]));
    if (!same(cookie[`cc_token_${port}`], token)) return plain(401, 'token required');
    const list = candidates(Number(m[1]));
    res.writeHead(list ? 200 : 409, json);
    res.end(JSON.stringify(list ? { ok: true, candidates: list } : { ok: false, error: { code: 'wrong_state', message: 'That command is not waiting for a choice.' } }));
  });
}

export async function withNewServer(start) {
  const create = http.createServer; let server = null;
  http.createServer = (...a) => { server = create.apply(http, a); return server; };
  try { const result = await start(); return { result, server }; } finally { http.createServer = create; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Electron holds its `ready` event until the entry module has finished loading, so the program must not be awaited here.
  if (process.versions.electron) runProgram().catch(e => { process.stdout.write(`DEMO_SMOKE_FAIL ${JSON.stringify({ error: String(e?.message ?? e) })}\n`); process.exit(1); });
  else await runLauncher();
}

async function runLauncher() {
  const { IsolatedHerdr, sleep } = await import('../tests/harness/isolated_herdr.mjs');
  const h = await new IsolatedHerdr().start();
  const c = { request: (...a) => h.client.request(...a) };
  const pane = async (ws, label) => (await c.request('tab.create', { workspace_id: ws, label })).root_pane.pane_id;
  const agent = async (p, name, state) => { await h.stubAgent(p, name); await c.request('pane.report_agent', { pane_id: p, source: 'custom:cc-demo', agent: 'claude', state }); };

  const sec = await h.workspace('Secretary'); await c.request('tab.rename', { tab_id: sec.tab.tab_id, label: 'Chief' });
  await agent(sec.root_pane.pane_id, 'sec-chief', 'working');
  const cel = await h.workspace('Acme'); await c.request('tab.rename', { tab_id: cel.tab.tab_id, label: 'Storefront' });
  await agent(cel.root_pane.pane_id, 'web-lead', 'idle');
  const growth = await pane(cel.workspace.workspace_id, 'Growth'); await agent(growth, 'growth-pm', 'blocked');
  const web = await h.workspace('Web, Blog, Portfolio'); await c.request('tab.rename', { tab_id: web.tab.tab_id, label: 'Main' });
  await agent(web.root_pane.pane_id, 'web-builder', 'unknown');
  await pane(web.workspace.workspace_id, 'Shells');

  let stopping = false, app = null, paused = false;
  const polishRequest = async text => {
    let id = null, err = null;
    try {
      const r = JSON.parse(text); id = r.id; paused = true;
      if (r.op === 'halt') await h.halt();
      else if (r.op === 'start_again') await h.start_again();
      else if (r.op === 'longnames') {
        const w = await h.workspace('Quarterly planning for the extremely long named customer onboarding programme that never seems to end');
        await c.request('tab.rename', { tab_id: w.tab.tab_id, label: 'A_tab_label_with_no_spaces_in_it_at_all_to_see_what_the_tile_does_with_it_1234567890' });
        await agent(w.root_pane.pane_id, 'an-agent-with-a-very-long-name-1', 'working');
        await h.workspace('W'.repeat(90));
      } else if (r.op === 'empty') {
        for (const w of (await c.request('session.snapshot')).snapshot.workspaces) await c.request('workspace.close', { workspace_id: w.workspace_id });
      } else throw new Error('unknown request ' + r.op);
    } catch (e) { err = String(e?.message ?? e); }
    try { app?.stdin.write(JSON.stringify({ id, ok: !err, error: err }) + '\n'); } catch { /* the program is gone */ }
  };
  const stop = async code => { if (stopping) return; stopping = true; try { app?.kill('SIGTERM'); } catch { /* gone */ } await h.stop(); process.exit(code ?? 0); };
  process.on('SIGINT', () => stop(0)); process.on('SIGTERM', () => stop(0));

  if (has('--app')) {
    console.log(`Demo: the full program on a throwaway herdr. No microphone is used: the mic says one fixed phrase.\n  "${STUB_PHRASE}"\nThe six log rows are made up. Nothing is sent to any agent. Close the window, or Ctrl+C, to stop.`);
    const args = [path.join(root, 'tools/demo.mjs'), '--electron', '--socket', h.socket];
    for (const k of ['--smoke']) if (has(k)) args.push(k);
    if (opt('--shots')) args.push('--shots', path.resolve(opt('--shots')));
    if (has('--polish')) args.push('--polish');
    if (has('--no-parts')) args.push('--no-parts');
    app = spawn(path.join(root, 'node_modules/.bin/electron'), args, { cwd: root, stdio: [has('--polish') ? 'pipe' : 'ignore', 'pipe', has('--smoke') ? 'pipe' : 'ignore'] });
    if (has('--smoke')) { let n = 0; app.stderr.on('data', d => { for (const l of String(d).split('\n')) if (l.trim() && n++ < 30 && !/CoreText|IMKClient|ViewBridge|NSOpenPanel/.test(l)) console.log('[electron] ' + l.slice(0, 300)); }); setTimeout(() => { if (!stopping) { console.log('DEMO_SMOKE_FAIL {"error":"no verdict in time"}'); stop(1); } }, has('--polish') ? 240000 : 150000); }
    let buf = '', verdict = null;
    app.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.startsWith('DEMO_REQ ')) polishRequest(l.slice(9)); else if (l.startsWith('DEMO_')) { console.log(l); if (/^DEMO_SMOKE_(OK|FAIL)/.test(l)) verdict = l.startsWith('DEMO_SMOKE_OK'); } } });
    app.on('exit', code => stop(has('--smoke') ? (verdict === true ? 0 : 1) : (code ?? 0)));
  } else {
    const { StateCache } = await import('../core/state.mjs');
    const { createBridge } = await import('../core/server.mjs');
    const state = await new StateCache(c).start();
    const bridge = await createBridge({ state, session: 'demo (throwaway)', uiDir: path.join(root, 'ui') });
    console.log(`Demo board (throwaway herdr, read-only):\n${bridge.url}\nCtrl+C to stop.`);
    const closeAll = stop;
    process.removeAllListeners('SIGINT'); process.removeAllListeners('SIGTERM');
    const end = async () => { if (stopping) return; state.stop(); await bridge.close(); await closeAll(0); };
    process.on('SIGINT', end); process.on('SIGTERM', end);
  }

  const cycle = ['working', 'idle', 'blocked', 'unknown'];
  let i = 0;
  while (!stopping) {
    await sleep(4000);
    if (paused) continue;
    const p = [sec.root_pane.pane_id, cel.root_pane.pane_id, growth, web.root_pane.pane_id][i % 4];
    try { await c.request('pane.report_agent', { pane_id: p, source: 'custom:cc-demo', agent: 'claude', state: cycle[(i + (i >> 2)) % 4] }); } catch { /* ignore */ }
    i++;
  }
}

async function runProgram() {
  const { app, BrowserWindow, globalShortcut, session } = await import('electron');
  const { HerdrClient } = await import('../core/herdr_client.mjs');
  const { startApp } = await import('../core/app.mjs');
  const { createCommandStore } = await import('../core/commands.mjs');
  const { createPill } = await import('../electron/pill_window.mjs');

  const SMOKE = has('--smoke'), SHOTS = opt('--shots');
  const socket = opt('--socket');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-demo-ud.'));
  app.setPath('userData', userData);
  const out = (tag, v) => process.stdout.write(`${tag} ${typeof v === 'string' ? v : JSON.stringify(v)}\n`);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  let core = null, win = null, pill = null, down = false;
  const shutdown = async () => {
    if (down) return; down = true;
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    try { pill?.close(); } catch { /* ignore */ }
    try { await core?.stop(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  const quit = async code => { await shutdown(); for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch { /* gone */ } } app.exit(code); };
  process.on('SIGTERM', () => quit(0)); process.on('SIGINT', () => quit(0));

  await app.whenReady();
  try {
    if (!fs.existsSync(path.join(root, 'native/cc-listen/bin/cc-listen'))) throw new Error('The voice helper is not built yet: run native/cc-listen/build.sh once, then start the demo again.');
    const fake = { at: null };
    const store = createCommandStore({ clock: { now: () => fake.at ?? Date.now() } });
    const startedAt = Date.now();
    const choices = () => {
      const out = [];
      for (const w of core?.state?.model?.workspaces ?? []) for (const t of w.tabs) for (const p of t.panes) if (p.name === 'web-lead' || p.name === 'growth-pm') out.push({ pane_id: p.id, name: p.name, where: `${w.label} / ${t.label}` });
      return out;
    };
    const router = createDemoRouter({ store, choices, isDown: () => down });
    const held = router.held;
    const listeners = new Set();
    let snap = { enabled: true, state: 'ok', message: '', sections: sampleSections(Date.now(), 0), checkedAt: Date.now(), changedAt: Date.now() };
    const reports = {
      snapshot: () => snap, refresh: () => snap,
      subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      update(step) { snap = { ...snap, sections: sampleSections(Date.now(), step), checkedAt: Date.now(), changedAt: Date.now() }; for (const fn of [...listeners]) { try { fn(snap); } catch { /* ignore */ } } },
    };
    const rows = [];
    const { result, server } = await withNewServer(() => startApp({
      client: new HerdrClient({ socket }), session: 'demo (throwaway)',
      stubText: STUB_PHRASE,
      onOpenSettings: () => {},
      bridge: {
        voiceSettings: {}, commands: store, router, ...(has('--no-parts') ? {} : { reports }),
        prefs: (() => { let seen = has('--seen'); return { get: () => ({ welcomeSeen: seen }), set: p => { if (typeof p.welcomeSeen === 'boolean') seen = p.welcomeSeen; return { welcomeSeen: seen }; } }; })(),
        launch: { info: () => ({ mode: 'created', session: 'cc-demo', ghostty: true, ghosttyOpened: false, herdr: true, note: 'Demo: no Ghostty window is opened here.' }), openCurrent: () => ({ mode: 'created', session: 'cc-demo', ghostty: true, ghosttyOpened: true, note: 'Demo: no Ghostty window is opened here.' }) },
        ...(has('--no-parts') ? {} : {
          history: ({ limit }) => ({ commands: sampleHistory().slice(0, limit), sessions: [3, 2, 1].map(id => ({ id, startedAt: Date.now() - id * DAY, endedAt: Date.now() - id * DAY + 600000, appVersion: 'demo' })) }),
          accuracy: () => sampleAccuracy(store.list(500), Date.now(), startedAt),
        }),
      },
    }));
    core = result;
    addCandidatesRoute(server, { token: core.bridge.token, candidates: id => (held(id) ? choices() : null) });
    setTimeout(() => { if (!down) reports.update(1); }, SMOKE ? 2500 : 20000);
    const bridge = core.bridge;
    const origin = new URL(bridge.url).origin;

    const panes = {};
    for (const w of core.state.model?.workspaces ?? []) for (const t of w.tabs) for (const p of t.panes) if (p.name) panes[p.name] = p;
    rows.push(...sampleRows(panes));
    for (const { minutesAgo, row } of rows) { fake.at = Date.now() - minutesAgo * 60000; bridge.commands.upsert(row); }
    fake.at = null;
    if (store.get(806)) bridge.commands.upsert({ id: 806, candidates: choices().map(({ pane_id, name }) => ({ pane_id, name })) });

    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    win = new BrowserWindow({
      width: SHOTS ? 1440 : 1280, height: SHOTS ? 1250 : 900, minWidth: 720, minHeight: 480, show: !SMOKE, title: 'herdr Command Center (demo)',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const sameOrigin = url => { try { return new URL(url).origin === origin; } catch { return false; } };
    win.webContents.on('will-navigate', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });
    win.webContents.on('will-redirect', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });
    win.on('closed', () => { if (!down) quit(0); });
    await win.loadURL(bridge.url);
    pill = await createPill({ origin, token: bridge.token, edge: 'left', visible: !SMOKE });
    core.voice?.subscribe(() => pill.refit());
    if (!SMOKE) {
      if (!globalShortcut.register('Alt+Space', () => { try { bridge.voiceAct({ act: 'mic' }); } catch { /* nothing to toggle right now */ } })) out('DEMO_NOTE', 'Option+Space is taken by another app: use the pill or the mic in the window.');
      out('DEMO_READY', { url: bridge.url });
      return;
    }

    const ev = js => win.webContents.executeJavaScript(`(async () => JSON.stringify((await (${js})) ?? null))()`).then(JSON.parse);
    const pev = js => pill.window.webContents.executeJavaScript(`(async () => JSON.stringify((await (${js})) ?? null))()`).then(JSON.parse);
    const until = async (js, what, ms = 12000, w = ev) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await w(js)) return true; } catch { /* page not ready */ } await sleep(100); } throw new Error('timed out waiting for ' + what); };
    const q = id => `document.getElementById(${JSON.stringify(id)})`;
    const shot = async (w, name, crop) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const img = await w.webContents.capturePage(crop); fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG()); };
    const facts = { ok: false };
    if (has('--no-parts')) {
      try {
        await until(`${q('cmd-off')}.hidden && document.querySelectorAll('#log li.cmdrow').length >= 6`, 'the page');
        await sleep(800);
        facts.notes = await ev(`['reports-note', 'acc-note', 'hist-note'].map(id => ({ id, hidden: document.getElementById(id).hidden, text: document.getElementById(id).textContent.slice(0, 60), boxed: document.getElementById(id).classList.contains('offstate') }))`);
        facts.accBodyHidden = await ev(`${q('acc-body')}.hidden`);
        await ev(`${q('reports-section')}.scrollIntoView({ block: 'start', behavior: 'instant' })`); await sleep(500); await shot(win, 'demo-polish-notswitched-reports');
        await ev(`${q('acc-section')}.scrollIntoView({ block: 'start', behavior: 'instant' })`); await sleep(500); await shot(win, 'demo-polish-notswitched-accuracy');
        facts.sysButtons = await ev(`[...document.querySelectorAll('#sys-btns button')].map(b => b.textContent)`);
        for (const [name, key] of [['server.status', 'server'], ['integration.list', 'integrations']]) {
          if (!(await ev(`!!document.querySelector('#sys-btns [data-sys="${name}"]')`))) { facts[key] = 'no button'; continue; }
          await ev(`document.querySelector('#sys-btns [data-sys="${name}"]').click()`);
          try { await until(`/answered|Error|not|could|cannot|did/i.test(${q('sys-status')}.textContent)`, name, 8000); } catch { /* recorded below */ }
          facts[key] = { status: (await ev(`${q('sys-status')}.textContent`)).slice(0, 120), out: (await ev(`${q('sys-out')}.hidden ? '' : ${q('sys-out')}.textContent`)).slice(0, 160) };
          if (name === 'server.status') { await ev(`${q('sys-section')}.scrollIntoView({ block: 'end', behavior: 'instant' })`); await sleep(400); await shot(win, 'demo-polish-this-herdr'); }
        }
        facts.ok = facts.notes.every(n => !n.hidden && n.boxed && /^Not switched on in this build/.test(n.text)) && facts.accBodyHidden === true;
      } catch (e) { facts.error = String(e?.message ?? e); }
      out(facts.ok ? 'DEMO_SMOKE_OK' : 'DEMO_SMOKE_FAIL', facts);
      await quit(facts.ok ? 0 : 1);
      return;
    }
    if (has('--polish')) {
      let reqId = 0; const waiting = new Map(); let inbuf = '';
      process.stdin.on('data', d => { inbuf += d; let i; while ((i = inbuf.indexOf('\n')) >= 0) { const l = inbuf.slice(0, i); inbuf = inbuf.slice(i + 1); try { const r = JSON.parse(l); waiting.get(r.id)?.(r); } catch { /* not ours */ } } });
      const ask = (op, ms = 30000) => new Promise((res, rej) => { const id = ++reqId; const t = setTimeout(() => rej(new Error('no answer to ' + op)), ms); waiting.set(id, r => { clearTimeout(t); r.ok ? res(r) : rej(new Error(op + ': ' + r.error)); }); out('DEMO_REQ', { id, op }); });
      win.webContents.setBackgroundThrottling(false);
      const size = async (w, h) => { win.setMinimumSize(1, 1); win.setSize(w, h); await sleep(500); };
      const press = k => ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
      const theme = async v => { await ev(`document.querySelector('[data-theme-set=${v}]').click()`); await sleep(250); };
      facts.errors = [];
      const stage = async (name, fn) => { try { await fn(); } catch (e) { facts.errors.push(name + ': ' + String(e?.message ?? e)); } };
      try {
        await until(`${q('cmd-off')}.hidden && document.querySelectorAll('#log li.cmdrow').length >= 6 && document.querySelectorAll('#spaces li.tab').length >= 4`, 'the page and the board');
        await sleep(600);
        await stage('themes', async () => {
          facts.themeStart = await ev(`document.documentElement.getAttribute('data-theme')`);
          await theme('dark'); facts.dark = await ev(`document.documentElement.getAttribute('data-theme') + '/' + document.querySelector('[data-theme-set=dark]').getAttribute('aria-pressed')`);
          await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(200); await shot(win, 'demo-polish-dark');
          await ev(`${q('log-section')}.scrollIntoView({ block: 'start' })`); await sleep(250); await shot(win, 'demo-polish-dark-log');
          await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`);
          await theme('light'); facts.light = await ev(`document.documentElement.getAttribute('data-theme') + '/' + document.querySelector('[data-theme-set=light]').getAttribute('aria-pressed')`);
          await sleep(200); await shot(win, 'demo-polish-light');
          await theme('auto'); facts.auto = await ev(`document.documentElement.getAttribute('data-theme')`);
        });
        await stage('shortcuts', async () => {
          await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(150);
          await press('?'); await sleep(300);
          facts.kbdOpen = await ev(`!${q('kbd')}.hidden && document.activeElement.id === 'kbd-title'`);
          facts.kbdRows = await ev(`document.querySelectorAll('#kbd-list dt').length`);
          await shot(win, 'demo-polish-shortcuts');
          await press('Escape'); await sleep(200);
          facts.kbdClosed = await ev(`${q('kbd')}.hidden && document.activeElement.id === 'kbd-open'`);
        });
        await stage('long', async () => {
          await ask('longnames');
          await until(`[...document.querySelectorAll('#spaces li.tab')].some(t => /A_tab_label_with_no_spaces/.test(t.textContent))`, 'the long names on the board', 20000);
          await sleep(400); await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(600); await shot(win, 'demo-polish-longnames');
          facts.pageOverflowX = await ev(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
          await ev(`[...document.querySelectorAll('#spaces li.tab')].find(t => /A_tab_label_with_no_spaces/.test(t.textContent)).click()`);
          await until(`${q('drawer')}.hidden === false`, 'the drawer');
          await sleep(500); await shot(win, 'demo-polish-longnames-drawer');
          facts.drawerOverflowX = await ev(`(() => { const d = ${q('drawer')}; return d.scrollWidth > d.clientWidth; })()`);
        });
        await stage('narrow', async () => {
          await ev(`${q('dr-close')}.click()`); await sleep(200);
          for (const [w, h] of [[900, 600], [720, 480]]) {
            await size(w, h); await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(500);
            facts['overflow' + w] = await ev(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
            await shot(win, 'demo-polish-' + w);
            await ev(`[...document.querySelectorAll('#spaces li.tab')].find(t => /Storefront/.test(t.textContent)).click()`);
            await until(`${q('drawer')}.hidden === false`, 'the drawer at ' + w);
            await sleep(600);
            facts['drawerOpen' + w] = true;
            facts['drawerOverflow' + w] = await ev(`(() => { const d = ${q('drawer')}; return d.scrollWidth > d.clientWidth; })()`);
            await shot(win, 'demo-polish-' + w + '-drawer');
            await ev(`${q('dr-close')}.click()`); await sleep(300);
          }
          await size(SHOTS ? 1440 : 1280, SHOTS ? 1250 : 900); await sleep(500);
        });
        await stage('reconnect', async () => {
          await ask('halt');
          await until(`!${q('banner')}.hidden && /Cannot reach the herdr session/.test(${q('banner')}.textContent)`, 'the herdr-down banner', 25000);
          facts.bannerText = (await ev(`${q('banner')}.textContent`)).slice(0, 160);
          await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(700); await shot(win, 'demo-polish-herdr-down');
          await ask('start_again');
          await until(`${q('banner')}.hidden && /Live/.test(${q('live')}.textContent)`, 'the banner to clear when herdr is back', 40000);
          facts.backAgain = true;
          await ask('empty');
          await until(`!${q('notice')}.hidden && /No workspaces yet/.test(${q('notice')}.textContent)`, 'the empty state', 20000);
          facts.emptyState = true;
          await ev(`window.scrollTo({ top: 0, behavior: 'instant' })`); await sleep(700); await shot(win, 'demo-polish-empty');
        });
        facts.ok = facts.errors.length === 0 && facts.themeStart === null && facts.dark === 'dark/true' && facts.light === 'light/true' && facts.auto === null
          && facts.kbdOpen === true && facts.kbdClosed === true && facts.pageOverflowX === false && facts.drawerOverflowX === false
          && facts.overflow900 === false && facts.overflow720 === false && facts.drawerOverflow900 === false && facts.drawerOverflow720 === false && !!facts.backAgain && !!facts.emptyState;
      } catch (e) { facts.error = String(e?.message ?? e); }
      out(facts.ok ? 'DEMO_SMOKE_OK' : 'DEMO_SMOKE_FAIL', facts);
      await quit(facts.ok ? 0 : 1);
      return;
    }
    const scrollTo = id => ev(`${q(id)}.scrollIntoView({ block: 'start' })`);
    facts.errors = [];
    const stage = async (name, fn) => { try { await fn(); } catch (e) { facts.errors.push(name + ': ' + String(e?.message ?? e)); } };
    try {
      await until(`${q('cmd-off')}.hidden && ${q('mic')}.getAttribute('aria-disabled') === 'false' && document.querySelectorAll('#log li.cmdrow').length >= 6`, 'the page, the mic and six log rows');
      await until(`!!document.querySelector('#reports li.rflash')`, 'a report card to flash', 15000);
      facts.reportFlash = await ev(`document.querySelector('#reports li.rflash').textContent.includes('Updated just now')`);
      await scrollTo('reports-section'); await sleep(250); await shot(win, 'demo-morning-reports');
      facts.reportCards = await ev(`document.querySelectorAll('#reports li.report').length`);
      facts.reportNext = await ev(`document.querySelectorAll('#reports li.report ol.next li').length`);
      facts.pills = await ev(`[...document.querySelectorAll('#log li.cmdrow .pill')].map(p => p.textContent)`);
      facts.needsOkPanel = await ev(`${q('needsok')}.hidden === false && document.querySelectorAll('#needsok-list > li').length`);
      facts.pickButtons = await ev(`[...document.querySelectorAll('#needsok-list button')].filter(b => /^Send to /.test(b.textContent)).map(b => b.firstChild.textContent)`);
      facts.rateButtons = await ev(`document.querySelectorAll('#log li.cmdrow .route button').length`);
      facts.reply = await ev(`!!document.querySelector('#log li.cmdrow pre.reply')`);
      facts.chains = await ev(`document.querySelectorAll('#log li.cmdrow ol.chain').length`);
      facts.armedReady = await ev(`${q('armed')}.getAttribute('aria-disabled') === 'false'`);
      facts.accRate = await ev(`${q('acc-rate')}.textContent`);
      facts.accBars = await ev(`document.querySelectorAll('#acc-bars .bar').length`);
      facts.accSegs = await ev(`[...new Set([...document.querySelectorAll('#acc-bars .seg')].map(s => s.className.replace('seg ', '')))].sort()`);
      facts.histRows = await ev(`document.querySelectorAll('#hist li.cmdrow').length`);
      facts.pillIdle = await pev(`document.querySelector('#slot > *')?.dataset.state ?? null`);
      facts.pillAlwaysOnTop = pill.window.isAlwaysOnTop(); facts.pillVisible = pill.window.isVisible();
      await ev(`window.scrollTo(0, 0)`); await sleep(250); await shot(win, 'demo-morning-board-top');
      await scrollTo('log-section'); await sleep(250); await shot(win, 'demo-morning-log');
      await scrollTo('acc-section'); await sleep(250); await shot(win, 'demo-morning-accuracy');
      await ev(`${q('acc-export')}.click()`); await sleep(400); await scrollTo('acc-section'); await sleep(200); await shot(win, 'demo-morning-accuracy-export');
      facts.exportJson = await ev(`(() => { try { return JSON.parse(${q('acc-json')}.value).schema; } catch { return null; } })()`);
      await scrollTo('hist-section'); await sleep(250); await shot(win, 'demo-morning-history');
      await ev(`window.scrollTo(0, 0)`); await sleep(200);
      await stage('approve', async () => {
        await ev(`[...document.querySelectorAll('#needsok-list button')].find(b => /^Approve and send/.test(b.textContent)).click()`);
        await until(`/Pick one of them below/.test(document.querySelector('#needsok-list').textContent)`, 'the held row to say so', 6000);
        facts.approveStaysHeld = true;
      });
      if (!facts.approveStaysHeld) facts.dbg = { row806: bridge.commands.get(806)?.reason ?? null, status806: bridge.commands.get(806)?.status ?? null, panel: (await ev(`document.querySelector('#needsok-list').textContent`)).slice(0, 400), msg: await ev(`${q('cmd-msg')}.textContent`) };
      await stage('choose', async () => {
        await ev(`[...document.querySelectorAll('#needsok-list button')].find(b => /^Send to growth-pm/.test(b.textContent)).click()`);
        await until(`[...document.querySelectorAll('#log li.cmdrow')].some(li => /Email the client/.test(li.textContent) && li.querySelector('.pill').textContent === 'Sent')`, 'the chosen row to go to Sent', 6000);
        await until(`[...document.querySelectorAll('#log li.cmdrow')].some(li => /Email the client/.test(li.textContent) && li.querySelector('.pill').textContent === 'Done')`, 'the chosen row to go to Done', 8000);
        facts.chooseWorks = true;
      });
      await stage('drawer', async () => {
        await ev(`window.scrollTo(0, 0)`);
        await ev(`[...document.querySelectorAll('#spaces li.tab')].find(t => /Storefront/.test(t.textContent)).click()`);
        await until(`${q('drawer')}.hidden === false`, 'the drawer');
        facts.drawerTitle = await ev(`${q('dr-title')}.textContent`);
        facts.paneTools = await ev(`({ read: !${q('rd-tools')}.hidden, prompt: !${q('pr-tools')}.hidden, keys: !${q('ky-tools')}.hidden, layoutActs: document.querySelectorAll('#lay-pane-acts .actcard').length, closePane: !${q('close-pane-row')}.hidden })`);
        await until(`/Updated /.test(${q('rd-status')}.textContent)`, 'the pane text to be read', 15000);
        facts.readSources = await ev(`[...document.querySelectorAll('#rd-src button')].map(b => b.textContent)`);
        facts.readPressed = await ev(`document.querySelector('#rd-src [aria-pressed=true]')?.textContent ?? null`);
        facts.readLocked = await ev(`${q('armed')}.getAttribute('aria-checked')`);
        await sleep(300); await shot(win, 'demo-morning-drawer-read');
        await ev(`${q('armed')}.click()`);
        await until(`${q('armed')}.getAttribute('aria-checked') === 'true'`, 'the armed switch');
        await ev(`${q('t-prompt')}.click()`);
        await ev(`(() => { const a = document.querySelector('#pr-fields textarea'); a.value = 'Run the tests and tell me what fails.'; a.dispatchEvent(new Event('input')); })()`);
        await until(`/Pane|agent|shell/i.test(${q('pr-pv')}.textContent) && !/Checking/.test(${q('pr-pv')}.textContent)`, 'the prompt description', 8000);
        facts.promptPreview = (await ev(`${q('pr-pv')}.textContent`)).slice(0, 160);
        facts.promptSendOpen = await ev(`${q('pr-send')}.getAttribute('aria-disabled')`);
        await sleep(300); await shot(win, 'demo-morning-drawer-prompt');
        await ev(`${q('t-keys')}.click()`);
        await ev(`(() => { for (const k of ['up', 'ctrl+c']) document.querySelector('#ky-keys [data-key="' + k + '"]').click(); })()`);
        await until(`!!${q('ky-pv')}.textContent && !/Checking|Press a key/.test(${q('ky-pv')}.textContent)`, 'the keys description', 8000);
        facts.keysPreview = (await ev(`${q('ky-pv')}.textContent`)).slice(0, 160);
        await ev(`${q('ky-send')}.click()`);
        await until(`!${q('confirm')}.hidden`, 'the typed confirm for Ctrl+C', 6000);
        facts.keysConfirm = (await ev(`${q('typed-label')}.textContent`));
        await sleep(300); await ev(`${q('confirm')}.scrollIntoView({ block: 'center' })`); await sleep(200); await shot(win, 'demo-morning-drawer-keys-confirm');
        await ev(`${q('confirm-no')}.click()`);
        await ev(`${q('ky-clear')}.click()`);
        await ev(`document.querySelector('#ky-keys [data-key="up"]').click()`);
        await until(`!!${q('ky-pv')}.textContent && !/Checking|Press a key/.test(${q('ky-pv')}.textContent)`, 'the Up description', 8000);
        await ev(`${q('ky-send')}.click()`);
        await sleep(800);
        facts.upKey = await ev(`({ msg: ${q('dr-msg')}.textContent, confirm: !${q('confirm')}.hidden })`);
        await ev(`${q('t-keys')}.scrollIntoView({ block: 'start' })`); await sleep(250); await shot(win, 'demo-morning-drawer-keys');
        await ev(`${q('confirm-no')}.click()`);
        await ev(`${q('t-layout')}.click()`); await sleep(300);
        facts.layoutCards = await ev(`[...document.querySelectorAll('#lay-pane-acts .actcard h5')].map(h => h.textContent)`);
        await shot(win, 'demo-morning-drawer-layout');
        await ev(`${q('armed')}.click()`);
        await ev(`${q('dr-close')}.click()`);
        facts.drawerOk = true;
      });
      await stage('mic', async () => {
        const first = bridge.voiceAct({ act: 'mic' });
        facts.micFirst = first?.state?.state ?? null;
        await until(`${q('heard')}.value === ${JSON.stringify(STUB_PHRASE)}`, 'the stub phrase in the box');
        facts.stubHeard = true;
        await until(`${q('vword')}.textContent === 'Heard'`, 'Heard');
        await sleep(250); pill.refit(); await sleep(250);
        facts.pillHeard = await pev(`document.querySelector('#slot > *')?.dataset.state ?? null`);
        await shot(win, 'demo-morning-heard'); await shot(pill.window, 'demo-morning-pill-heard');
        bridge.voiceAct({ act: 'cancel' });
        await until(`${q('vword')}.textContent === 'Cancelled'`, 'Cancelled');
      });
      await stage('typed', async () => {
        await ev(`(() => { const h = ${q('heard')}; h.value = 'what is blocked right now'; h.dispatchEvent(new Event('input')); ${q('b-submit')}.click(); })()`);
        await until(`${q('vword')}.textContent === 'Heard'`, 'Heard from typed text');
        await ev(`${q('b-now')}.click()`);
        await until(`[...document.querySelectorAll('#log li.cmdrow')].some(li => li.querySelector('.cmdrow-text').textContent === 'what is blocked right now')`, 'the typed row');
        facts.typedRow = true;
      });
      facts.ok = JSON.stringify(facts.pills.slice().sort()) === JSON.stringify(['Done', 'Needs your OK', 'Not done', 'Queued', 'Seen', 'Sent'])
        && facts.needsOkPanel === 1 && facts.rateButtons >= 4 && facts.reply && facts.chains >= 5 && facts.armedReady && facts.pillIdle === 'idle'
        && facts.pickButtons.join() === 'Send to web-lead,Send to growth-pm' && facts.reportFlash === true && facts.reportCards === 3 && facts.reportNext >= 6
        && facts.accRate !== 'No rating yet' && facts.accBars === 4 && facts.accSegs.join() === 'right,unrated,wrong' && facts.exportJson === 'cc-accuracy/1' && facts.histRows === 6
        && facts.approveStaysHeld && facts.chooseWorks && facts.drawerOk && facts.paneTools?.read && facts.paneTools?.prompt && facts.paneTools?.keys && facts.stubHeard && facts.pillHeard === 'heard' && facts.typedRow;
    } catch (e) { facts.error = String(e?.message ?? e); }
    out(facts.ok ? 'DEMO_SMOKE_OK' : 'DEMO_SMOKE_FAIL', facts);
    await quit(facts.ok ? 0 : 1);
  } catch (e) {
    out('DEMO_SMOKE_FAIL', { error: String(e?.message ?? e) });
    await quit(1);
  }
}
