// Desktop shell: runs the same app as `node bin/cc.mjs` (core/app.mjs) inside Electron and shows the page in a sandboxed window,
// plus the floating voice pill, the Option+Space shortcut and a menu-bar item.
//   electron . [--session NAME | --socket PATH] [--smoke | --smoke-pill]
// --smoke: hidden window; load the board, print one SMOKE_OK/SMOKE_FAIL line, exit 0/1 (used by the tests).
// --smoke-pill: the same, and also builds the pill window (never shown), checks the shortcut can be registered (released at once),
//   the menu-bar item exists, and one voice toggle works. Prints one SMOKE_PILL_OK/SMOKE_PILL_FAIL line.
// --smoke-attach: the same hidden window with the file list on, in the profile folder the caller gave: attaches a file through the page's own
//   file input, a file from a temporary folder and a file that has no path, and prints one SMOKE_ATTACH_OK/SMOKE_ATTACH_FAIL line.
// Both smoke modes force the voice helper's stub mode: the microphone and Speech Recognition are never touched, and
// System Settings is never opened. Every window a smoke run opens is closed by it.
import { app, BrowserWindow, Menu, Tray, nativeImage, globalShortcut, session, screen, shell, Notification, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HerdrClient } from '../core/herdr_client.mjs';
import { otherSession } from '../core/second_start.mjs';
import { startApp } from '../core/app.mjs';
import { createTodos } from '../core/todos.mjs';
import { createPrompts } from '../core/prompts.mjs';
import { createVaultTodos, DEFAULT_ROOT as VAULT_ROOT } from '../core/vault_todos.mjs';
import { createNotionTodos, keychainToken, pagesFromFile } from '../core/notion_todos.mjs';
import { createAttachments, AttachError } from '../core/attachments.mjs';
import { createPill } from './pill_window.mjs';
import { createPhoneControl } from '../phone/control.mjs';
import { createTailscaleReader } from '../phone/tailscale.mjs';
import { DEFAULT_PORT as PHONE_PORT } from '../phone/gate.mjs';
import { createSessionLauncher } from '../core/herdr_session.mjs';
import { createNotifier, cleanSettings } from '../core/notify.mjs';
import { applyView, cleanView } from '../core/view.mjs';
import { INPUT_RE } from '../core/voice.mjs';

const argv = process.argv.slice(1);
const opt = k => { const eq = argv.find(a => a.startsWith(`${k}=`)); if (eq) return eq.slice(k.length + 1); const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const PILL_SMOKE = argv.includes('--smoke-pill');
const ATTACH_SMOKE = argv.includes('--smoke-attach');
const SMOKE = argv.includes('--smoke') || PILL_SMOKE || ATTACH_SMOKE;
const sessionName = opt('--session'), socket = opt('--socket');
const SHORTCUT = 'Alt+Space';
const SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

if (!SMOKE && !app.requestSingleInstanceLock()) app.quit();

let core, win, pill, tray, phone = null, quitting = false, settingsOpened = 0, launcherRef = null;
const shutdown = async () => { quitting = true; try { globalShortcut.unregisterAll(); } catch { /* ignore */ } try { pill?.close(); } catch { /* ignore */ } try { await phone?.stop(); } catch { /* ignore */ } try { await core?.stop(); } catch { /* ignore */ } };

const settingsFile = () => path.join(app.getPath('userData'), 'voice-settings.json');
function loadSettings() {
  try {
    const j = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const out = {};
    if (typeof j.language === 'string' && (j.language === 'system' || /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2}$/.test(j.language))) out.language = j.language;
    if (typeof j.onDevice === 'boolean') out.onDevice = j.onDevice;
    if (typeof j.inputDevice === 'string' && (j.inputDevice === 'default' || INPUT_RE.test(j.inputDevice))) out.inputDevice = j.inputDevice;
    return out;
  } catch { return {}; }
}
const saveSettings = s => { try { fs.writeFileSync(settingsFile(), JSON.stringify({ language: s.language, onDevice: s.onDevice, inputDevice: s.inputDevice })); } catch { /* not saved: next start uses the defaults */ } };

const DEFAULT_SEND_TO = 'spaces-orchestrator';
const cleanSendTo = v => (typeof v === 'string' && v.trim() && v.trim().length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(v) ? v.trim() : DEFAULT_SEND_TO);
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const prefs = {
  get() { try { const j = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); return { welcomeSeen: j.welcomeSeen === true, notify: cleanSettings(j.notify), sendTo: cleanSendTo(j.sendTo), phoneDoor: j.phoneDoor === true, ...cleanView(j) }; } catch { return { welcomeSeen: false, notify: cleanSettings(null), sendTo: DEFAULT_SEND_TO, phoneDoor: false, ...cleanView(null) }; } },
  set(patch) { const next = { ...prefs.get(), ...patch }; try { fs.writeFileSync(prefsFile(), JSON.stringify(next)); } catch { /* not saved: the tour shows again next time */ } return next; },
};

/** @type {{socket: string|null, session: string|null}} */
let openOn = { socket: null, session: null };
let liveNotes = new Set();
function showNote({ title, body, tag, always = false }) {
  if (SMOKE || !Notification.isSupported()) return;
  if (!always && tag !== 'test' && win && !win.isDestroyed() && win.isFocused()) return;
  const n = new Notification({ title, body, silent: false });
  liveNotes.add(n);
  n.on('click', () => { showMain(); liveNotes.delete(n); });
  n.on('close', () => liveNotes.delete(n));
  n.show();
}
const notifier = createNotifier({ send: showNote, settings: () => prefs.get().notify });

const showMain = () => { if (!win || win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
const localAppUrl = port => `http://127.0.0.1:${port}/`;
const openLocalApp = url => { const port = Number(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/$/.exec(String(url))?.[1]); if (Number.isInteger(port) && port >= 1 && port <= 65535) shell.openExternal(localAppUrl(port)).catch(() => {}); };
const openPrivacySettings = () => { if (SMOKE) { settingsOpened++; return; } shell.openExternal(SETTINGS_URL).catch(() => {}); };

function toggleVoice() { try { return core.bridge.voiceAct({ act: 'mic' }); } catch { return null;  } }

function buildTray() {
  const t = new Tray(nativeImage.createEmpty());
  t.setTitle('CC');
  t.setToolTip('herdr Command Center');
  const rebuild = () => t.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Command Center', click: showMain },
    { label: 'Talk or stop (Option+Space)', click: toggleVoice },
    { type: 'separator' },
    { label: 'Pill on the left', type: 'radio', checked: pill?.edge === 'left', click: async () => { await pill?.setEdge('left'); rebuild(); } },
    { label: 'Pill on the right', type: 'radio', checked: pill?.edge === 'right', click: async () => { await pill?.setEdge('right'); rebuild(); } },
    { type: 'separator' },
    { label: 'Open microphone settings', click: openPrivacySettings },
    { label: 'Quit', click: () => { app.quit(); } },
  ]));
  rebuild();
  return t;
}

async function start() {
  let launcher = null, launchInfo = null;
  if (!SMOKE && !sessionName && !socket) {
    launcher = createSessionLauncher(); launcherRef = launcher;
    try { launchInfo = await launcher.prepare({ openWindow: !argv.includes('--no-ghostty') }); } catch (e) { console.error('herdr session lookup failed:', e?.message ?? e); }
  }
  const useSocket = socket ?? (launchInfo && launchInfo.mode !== 'none' ? launchInfo.socket : undefined);
  const client = new HerdrClient({ session: sessionName, socket: useSocket });
  openOn = { socket: client.path, session: sessionName ?? launchInfo?.session ?? null };
  const attachments = SMOKE && !ATTACH_SMOKE ? null : createAttachments({ dir: path.join(app.getPath('userData'), 'attachments') });
  if (!SMOKE) attachments.prune().catch(() => {});
  phone = SMOKE ? null : createPhoneControl({
    file: path.join(app.getPath('userData'), 'phone.json'),
    enabled: () => prefs.get().phoneDoor === true, setEnabled: on => { prefs.set({ phoneDoor: on === true }); },
    tailscale: createTailscaleReader({ port: PHONE_PORT }),
    gate: {
      getModel: () => applyView(core.state.model, prefs.get()),
      onBoard: fn => { core.state.on('change', fn); return () => core.state.off('change', fn); },
      commands: { list: n => core.commands.list(n), subscribe: fn => core.commands.subscribe(fn) },
      submit: text => core.phoneSubmit(text),
    },
  });
  core = await startApp({
    client, session: sessionName ?? launchInfo?.session ?? (socket ? path.basename(path.dirname(socket)) : 'default'),
    stubText: SMOKE ? 'what is the status of the builder' : undefined,
    ...(!SMOKE && { prompts: createPrompts({ file: path.join(app.getPath('userData'), 'prompts.json') }) }),
    ...(!SMOKE && { vaultTodos: createVaultTodos({ root: process.env.CC_VAULT || VAULT_ROOT }) }),
    ...(!SMOKE && { notionTodos: createNotionTodos({ token: keychainToken(), pages: pagesFromFile(path.join(app.getPath('userData'), 'notion.json')) }) }),
    ...(attachments && { attachments }),
    immediate: !SMOKE,
    dispatch: SMOKE ? undefined : { secretary: { get target() { return cleanSendTo(prefs.get().sendTo); } } },
    onOpenSettings: openPrivacySettings,
    onVoiceSettings: saveSettings,
    bridge: {
      voiceSettings: SMOKE ? {} : loadSettings(),
      ...(!SMOKE && { onOpenUrl: openLocalApp }),
      ...(launcher && { launch: launcher }),
      ...(!SMOKE && { todos: createTodos({ file: path.join(app.getPath('userData'), 'todos.json') }) }),
      ...(!SMOKE && { prefs, dispatchTarget: () => cleanSendTo(prefs.get().sendTo) }),
      ...(!SMOKE && { view: { get: () => cleanView(prefs.get()), set: v => { const c = cleanView(v); prefs.set({ showDividers: c.showDividers, hiddenSpaces: c.hiddenSpaces }); } } }),
      ...(!SMOKE && { notify: { supported: Notification.isSupported(), get: () => prefs.get().notify, set: p => prefs.set({ notify: cleanSettings(p, prefs.get().notify) }).notify, test: () => notifier.test() } }),
      ...(phone && { phone }),
      onAct: act => { if (act === 'edit') showMain(); },
    },
  });
  if (phone) await phone.start();
  if (!SMOKE) {
    core.commands.subscribe(ev => notifier.command(ev));
    core.state.on('change', m => notifier.model(applyView(m, prefs.get())));
    core.state.on('status', st => notifier.connection(st));
    core.voice?.subscribe(ev => notifier.voice(ev));
  }
  const bridge = core.bridge;
  const origin = new URL(bridge.url).origin;

  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 720, minHeight: 480, show: !SMOKE, title: 'herdr Command Center',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)) },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const sameOrigin = url => { try { return new URL(url).origin === origin; } catch { return false; } };
  win.webContents.on('will-navigate', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });
  win.webContents.on('will-redirect', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });
  ipcMain.handle('cc-attach-bytes', async (e, name, bytes) => {
    if (!attachments || !win || win.isDestroyed() || e.sender !== win.webContents || !sameOrigin(e.senderFrame?.url ?? '')) return { ok: false, message: 'could not be attached from this page.' };
    try { await attachments.addBytes(name, bytes); return { ok: true }; } catch (err) { return { ok: false, message: err instanceof AttachError ? err.message : 'could not be saved.' }; }
  });
  win.on('closed', () => { if (!quitting) app.quit(); });
  await win.loadURL(bridge.url);

  if (!SMOKE || PILL_SMOKE) {
    pill = await createPill({ origin, token: bridge.token, edge: 'left', visible: !SMOKE });
    tray = buildTray();
  }

  if (SMOKE) {
    const deadline = Date.now() + 15000;
    const read = () => win.webContents.executeJavaScript(`JSON.stringify([document.getElementById('live').textContent, document.getElementById('summary').textContent])`).then(JSON.parse);
    let [live, summary] = await read();
    while (live === 'Connecting' && Date.now() < deadline) { await new Promise(r => setTimeout(r, 100)); [live, summary] = await read(); }
    const ok = live !== 'Connecting';
    console.log(`${ok ? 'SMOKE_OK' : 'SMOKE_FAIL'} title=${JSON.stringify(win.getTitle())} live=${JSON.stringify(live)} summary=${JSON.stringify(summary)}`);
    let pillOk = true;
    if (PILL_SMOKE) { const facts = await pillFacts(); pillOk = facts.ok; console.log(`${facts.ok ? 'SMOKE_PILL_OK' : 'SMOKE_PILL_FAIL'} ${JSON.stringify(facts)}`); }
    let attachOk = true;
    if (ATTACH_SMOKE) { const facts = await attachFacts(attachments); attachOk = facts.ok; console.log(`${facts.ok ? 'SMOKE_ATTACH_OK' : 'SMOKE_ATTACH_FAIL'} ${JSON.stringify(facts)}`); }
    await shutdown(); for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.exit(ok && pillOk && attachOk ? 0 : 1);
    return;
  }
  registerShortcut();
}

function registerShortcut() {
  const ok = globalShortcut.register(SHORTCUT, toggleVoice);
  if (!ok) console.error(`The shortcut Option+Space is taken by another app. Use the pill or the menu-bar item instead.`);
  return ok;
}

/** What --smoke-pill checks. The shortcut is registered and released in the same step, so nothing else on the Mac is affected for more than a moment. */
async function pillFacts() {
  const f = { ok: false };
  try {
    const features = await win.webContents.executeJavaScript(`fetch('/api/features').then(r => r.json())`);
    f.voiceFeature = features?.features?.voice === true;
    const pw = pill.window;
    f.pill = { alwaysOnTop: pw.isAlwaysOnTop(), visible: pw.isVisible(), size: pill.size, edge: pill.edge, bounds: pw.getBounds(), workArea: screen.getPrimaryDisplay().workArea };
    f.pill.flush = f.pill.bounds.x === f.pill.workArea.x;
    f.shortcut = { registered: registerShortcut() && globalShortcut.isRegistered(SHORTCUT) };
    globalShortcut.unregister(SHORTCUT);
    f.tray = !!tray && !tray.isDestroyed();
    const first = toggleVoice();
    f.toggle = { first: first?.state?.state ?? null };
    f.pillState = await until(() => pw.webContents.executeJavaScript(`document.querySelector('#slot > *')?.dataset.state ?? null`), s => s !== null, 3000);
    const second = core.bridge.voiceAct({ act: 'cancel' });
    f.toggle.cancelled = second?.state?.state ?? null;
    f.settingsOpened = settingsOpened;
    f.ok = f.voiceFeature && f.pill.alwaysOnTop && f.pill.visible === false && f.pill.flush && f.shortcut.registered && f.tray && ['listening', 'hearing', 'processing', 'heard'].includes(f.toggle.first) && f.toggle.cancelled === 'cancelled' && f.settingsOpened === 0;
  } catch (e) { f.error = String(e?.message ?? e); }
  return f;
}

/** What --smoke-attach checks: the three ways a file reaches the list, through the real window, preload and bridge. */
async function attachFacts(attachments) {
  const f = { ok: false };
  try {
    const kept = path.join(app.getAppPath(), 'package.json');
    const tmpDir = fs.mkdtempSync(path.join(app.getPath('userData'), 'drop-'));
    const shot = path.join(tmpDir, 'Screenshot smoke.png');
    fs.writeFileSync(shot, 'PNG');
    f.bridge = await win.webContents.executeJavaScript(`typeof window.ccFiles === 'object' && Object.keys(window.ccFiles).sort().join()`);
    f.shown = await until(() => win.webContents.executeJavaScript(`document.getElementById('attach').hidden === false`), v => v === true, 5000);
    const dbg = win.webContents.debugger;
    dbg.attach('1.3');
    try {
      const { root } = await dbg.sendCommand('DOM.getDocument');
      const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#attach-input' });
      await dbg.sendCommand('DOM.setFileInputFiles', { nodeId, files: [kept, shot] });
    } finally { dbg.detach(); }
    await win.webContents.executeJavaScript(`document.dispatchEvent(Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { types: ['Files'], files: [new File([new Uint8Array([1, 2, 3])], 'pasted.png')] } })); 0`);
    const list = await until(async () => attachments.list(), l => l.length === 3, 5000);
    const own = path.join(app.getPath('userData'), 'attachments');
    f.items = list.map(i => ({ name: i.name, kind: i.kind, size: i.size, own: path.dirname(i.path) === own, exists: fs.existsSync(i.path) }));
    f.keptByPath = list.some(i => i.path === kept);
    f.copied = list.some(i => path.dirname(i.path) === own && i.name.endsWith('Screenshot smoke.png') && fs.readFileSync(i.path, 'utf8') === 'PNG');
    f.saved = list.some(i => path.dirname(i.path) === own && i.name.endsWith('pasted.png') && i.size === 3);
    f.chips = await until(() => win.webContents.executeJavaScript(`document.querySelectorAll('#attach-list li').length`), n => n === 3, 3000);
    f.ok = f.bridge === 'pathOf,save' && f.shown === true && f.keptByPath && f.copied && f.saved && f.chips === 3 && f.items.every(i => i.exists);
  } catch (e) { f.error = String(e?.message ?? e); }
  return f;
}

let inputList = { devices: [], default: null };
const inPage = js => { if (!win || win.isDestroyed()) return; showMain(); win.webContents.executeJavaScript(js).catch(() => {}); };
const openSettings = () => inPage(`(() => { const s = document.getElementById('mic-device') || document.querySelector('.vsettings'); if (s) { s.scrollIntoView({ block: 'center' }); s.focus && s.focus(); } })()`);
const chooseInput = uid => { try { const r = core.bridge.setVoiceSettings({ inputDevice: uid }); saveSettings(r.voiceSettings); } catch { /* the page shows the error when it tries */ } buildMenu(); inPage(`window.dispatchEvent(new Event('cc-input-changed'))`); };
async function until(read, ok, ms) {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) { await new Promise(r => setTimeout(r, 50)); v = await read(); }
  return v;
}
async function refreshInputs() { try { const r = await core.voice?.listInputs?.(); if (r && !r.error) inputList = r; } catch { /* keep the old list */ } }
function micMenu() {
  const cur = core ? core.bridge.getVoiceSettings().inputDevice : 'default';
  const def = inputList.devices.find(d => d.uid === inputList.default);
  /** @type {import('electron').MenuItemConstructorOptions[]} */
  const items = [{ label: `System default${def ? ` (${def.name})` : ''}`, type: 'radio', checked: cur === 'default', click: () => chooseInput('default') }, { type: 'separator' }];
  for (const d of inputList.devices) items.push({ label: d.name, type: 'radio', checked: cur === d.uid, click: () => chooseInput(d.uid) });
  if (!inputList.devices.length) items.push({ label: 'No microphones found', enabled: false });
  items.push({ type: 'separator' }, { label: 'Refresh list', click: async () => { await refreshInputs(); buildMenu(); } });
  return items;
}
function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Herdr Command Center', submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: 'Settings\u2026', accelerator: 'Command+,', click: openSettings },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'File', submenu: [
      { label: 'Microphone', submenu: micMenu() },
      { label: 'Audio and voice settings\u2026', accelerator: 'Command+Shift+,', click: openSettings },
      { type: 'separator' },
      { label: 'Open session in Ghostty', accelerator: 'Command+Shift+G', click: () => { try { core?.bridge && launcherRef?.openCurrent(); } catch { /* the page explains */ } } },
      { label: 'Talk or stop', accelerator: 'Alt+Space', registerAccelerator: false, click: toggleVoice },
      { type: 'separator' }, { role: 'close' },
    ] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'How it works', click: () => inPage(`document.getElementById('wl-open') && document.getElementById('wl-open').click()`) }] },
  ]));
}

app.whenReady().then(async () => {
  buildMenu();
  try { await start(); } catch (e) { console.error('SMOKE_FAIL start:', e?.message ?? e); await shutdown(); app.exit(1); return; }
  await refreshInputs(); buildMenu();
  if (win) win.on('focus', async () => { await refreshInputs(); buildMenu(); });
});
app.on('second-instance', (_e, argv2) => {
  showMain();
  const o = otherSession(argv2, openOn);
  if (o) showNote({ title: 'Command Center is already open', body: `It stays on the herdr session it has (${o.current}). To use ${o.asked}, quit the Command Center and open it again from there.`, tag: 'second-start', always: true });
});
let stopped = false;
app.on('will-quit', e => {
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  if (!stopped) { e.preventDefault(); shutdown().finally(() => { stopped = true; app.quit(); }); }
});
app.on('window-all-closed', async () => { await shutdown(); app.quit(); });
