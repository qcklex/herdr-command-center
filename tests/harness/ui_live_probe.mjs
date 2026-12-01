// Test-only Electron main: the REAL page (ui/app.js) and the REAL pill page (ui/pill.js) against the REAL bridge (core/app.mjs)
// and a throwaway herdr. Voice runs in the helper's stub mode only: the microphone and Speech Recognition are never touched.
// Both windows are hidden and are closed on exit. Never loads anything but the bridge URL.
//   electron tests/harness/ui_live_probe.mjs --user-data-dir=DIR --socket PATH [--stub TEXT]
// stdout: `LIVE_READY {port, token, origin}` once the main page has its features; then, per stdin line:
//   eval main|pill <js>   -> `LIVE_EVAL {ok, value|error}`   (the js may be an async expression; its value is JSON-able)
//   stub <text>           -> the next listen says this text
//   settings-count        -> how many times the page asked to open System Settings
//   console               -> `LIVE_CONSOLE [...]` every console error/warning either window logged so far
//   quit
import { app, BrowserWindow, session } from 'electron';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { HerdrClient } from '../../core/herdr_client.mjs';
import { startApp } from '../../core/app.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(1);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const out = (tag, v) => process.stdout.write(`${tag} ${JSON.stringify(v)}\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  let stub = opt('--stub') ?? 'what is the status of the builder';
  let settingsOpened = 0;
  const A = await startApp({
    client: new HerdrClient({ socket: opt('--socket') }), session: 'live-probe', allowStub: true, uiDir: path.join(here, '../../ui'),
    onOpenSettings: () => { settingsOpened++; },     // the real app opens System Settings here; a test must not
    bridge: { voiceStart: () => ({ mode: 'stub', stubText: stub, stubDelayMs: 50 }) },
  });
  const prefs = { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true };
  const mk = () => { const w = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: prefs }); w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); return w; };
  const main = mk(), pill = mk();
  const logs = [];
  for (const [name, w] of [['main', main], ['pill', pill]]) w.webContents.on('console-message', (_e, level, message, line, source) => { if (level >= 2) logs.push({ window: name, level, message: String(message).slice(0, 300), source: String(source).slice(-60), line }); });
  await main.loadURL(A.url);
  await pill.loadURL(`${new URL(A.url).origin}/pill.html`);   // same cookie jar: the main page's load set the token cookie
  const ev = (w, js) => w.webContents.executeJavaScript(`(async () => JSON.stringify((await (${js})) ?? null))()`).then(JSON.parse);
  const end = Date.now() + 15000;
  while (Date.now() < end) { if (await ev(main, `document.getElementById('cmd-off').hidden && !document.getElementById('mic').getAttribute('aria-disabled')?.includes('true')`).catch(() => false)) break; await sleep(100); }
  await sleep(300);
  out('LIVE_READY', { port: A.bridge.port, token: A.bridge.token, origin: new URL(A.url).origin });
  const quit = async () => { for (const w of [main, pill]) { try { w.destroy(); } catch { /* gone */ } } await A.stop(); app.exit(0); };
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    try {
      if (line.startsWith('eval ')) { const m = /^eval (main|pill) ([\s\S]*)$/.exec(line); try { out('LIVE_EVAL', { ok: true, value: await ev(m[1] === 'main' ? main : pill, m[2]) }); } catch (e) { out('LIVE_EVAL', { ok: false, error: String(e?.message ?? e) }); } }
      else if (line.startsWith('stub ')) { stub = line.slice(5); out('LIVE_STUB', stub); }
      else if (line === 'settings-count') out('LIVE_SETTINGS', settingsOpened);
      else if (line === 'console') out('LIVE_CONSOLE', logs);
      else if (line === 'quit') await quit();
    } catch (e) { out('LIVE_ERROR', String(e?.message ?? e)); }
  }).on('close', quit);
}).catch(e => { console.error('LIVE_FAIL', e?.stack ?? e); app.exit(1); });
app.on('window-all-closed', () => {});
