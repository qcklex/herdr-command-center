// Test-only Electron main: opens the real board (same bridge, same hardened window settings as electron/main.mjs) in a hidden window
// and answers questions about the real Chromium DOM. Used by tests/isolated/electron.test.mjs.
//   electron tests/harness/electron_probe.mjs --user-data-dir=DIR --socket PATH [--shot FILE]
// Protocol on stdout: one line `PROBE_READY {json}` after the first paint, then for each line "snap" on stdin one `PROBE_SNAP {json}`;
// "shot" writes the PNG to --shot and prints `PROBE_SHOT {bytes,width,height}`; "quit" exits. Never loads anything but the bridge URL.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { HerdrClient } from '../../core/herdr_client.mjs';
import { StateCache } from '../../core/state.mjs';
import { createBridge } from '../../core/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(1);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const out = (tag, v) => process.stdout.write(`${tag} ${JSON.stringify(v)}\n`);

const PAGE_FACTS = `(() => {
  const q = s => [...document.querySelectorAll(s)];
  const text = s => q(s).map(e => e.textContent);
  return JSON.stringify({
    title: document.title,
    live: document.getElementById('live').textContent,
    summary: document.getElementById('summary').textContent,
    bannerHidden: document.getElementById('banner').hidden,
    bannerText: document.getElementById('banner').textContent,
    noticeHidden: document.getElementById('notice') ? document.getElementById('notice').hidden : null,
    headings: text('#spaces h2, #spaces h3'),
    allText: document.getElementById('spaces').textContent,
    cards: q('#spaces article').length,
    foreign: q('#spaces img, #spaces svg, #spaces iframe, #spaces object, #spaces embed, #spaces style, #spaces link, #spaces form, #spaces input, #spaces a, #spaces script').length,
    scripts: document.scripts.length,
    foreignScripts: [...document.scripts].filter(s => !s.src || new URL(s.src).origin !== location.origin).length,
    marker: window.__probeMarker ?? null,
    pwned: window.__pwned ?? null,
  });
})()`;

const ISOLATION = `(async () => {
  const r = {};
  r.require = typeof require; r.process = typeof process; r.electron = typeof window.electron; r.ipc = typeof window.ipcRenderer; r.given = Object.keys(window.ccFiles || {}).sort().join();
  try { (0, eval)('1'); r.eval = 'allowed'; } catch { r.eval = 'blocked'; }
  try { const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.body.append(s); r.inlineScript = window.__inline ? 'ran' : 'blocked'; s.remove(); } catch { r.inlineScript = 'blocked'; }
  try { await fetch('http://example.com/', { mode: 'no-cors' }); r.external = 'reached'; } catch { r.external = 'blocked'; }
  try { r.same = (await fetch('/api/state')).status; } catch { r.same = 'error'; }
  try { const w = window.open('https://example.com'); r.popup = w ? 'opened' : 'denied'; } catch { r.popup = 'denied'; }
  return JSON.stringify(r);
})()`;

app.whenReady().then(async () => {
  const state = await new StateCache(new HerdrClient({ socket: opt('--socket') })).start();
  const bridge = await createBridge({ state, uiDir: path.join(here, '../../ui'), session: 'probe' });
  const win = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, preload: path.join(here, '../../electron/preload.cjs') } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const facts = () => win.webContents.executeJavaScript(PAGE_FACTS).then(JSON.parse);
  await win.loadURL(bridge.url);
  const end = Date.now() + 15000;
  let f = await facts();
  while (/^Connecting/.test(f.live) && Date.now() < end) { await new Promise(r => setTimeout(r, 100)); f = await facts(); }
  await new Promise(r => setTimeout(r, 400));
  await win.webContents.executeJavaScript('window.__probeMarker = "loaded-once"');
  out('PROBE_READY', await facts());
  const quit = async () => { state.stop(); await bridge.close(); app.exit(0); };
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    try {
      if (line === 'snap') out('PROBE_SNAP', await facts());
      else if (line === 'isolation') out('PROBE_ISOLATION', JSON.parse(await win.webContents.executeJavaScript(ISOLATION)));
      else if (line === 'shot') { const img = await win.webContents.capturePage(); const png = img.toPNG(); if (opt('--shot')) fs.writeFileSync(opt('--shot'), png); const s = img.getSize(); out('PROBE_SHOT', { bytes: png.length, width: s.width, height: s.height }); }
      else if (line === 'quit') await quit();
    } catch (e) { out('PROBE_ERROR', String(e?.message ?? e)); }
  }).on('close', quit);
}).catch(e => { console.error('PROBE_FAIL', e?.message ?? e); app.exit(1); });
app.on('window-all-closed', () => {});
