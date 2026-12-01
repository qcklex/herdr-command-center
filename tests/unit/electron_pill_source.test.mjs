// N6: static guards on the Electron wiring (electron/main.mjs, electron/pill_window.mjs), the same idea as electron_source.test.mjs.
// Electron cannot be imported here, so these read the source. The running behaviour is in tests/isolated/electron_pill.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const main = strip(read('electron/main.mjs')), pill = strip(read('electron/pill_window.mjs'));

test('EP01 the pill window is hardened like the main window: sandbox, isolation, no Node, no preload, popups and navigation blocked, no remote content', () => {
  assert.match(pill, /contextIsolation:\s*true/); assert.match(pill, /sandbox:\s*true/); assert.match(pill, /webSecurity:\s*true/); assert.match(pill, /nodeIntegration:\s*false/);
  for (const bad of [/nodeIntegration:\s*true/, /sandbox:\s*false/, /contextIsolation:\s*false/, /webSecurity:\s*false/, /allowRunningInsecureContent/, /preload\s*:/, /enableRemoteModule/, /loadURL\(\s*['"`]https?:/, /ipcMain|ipcRenderer|contextBridge/]) assert.doesNotMatch(pill, bad, String(bad));
  assert.match(pill, /setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'/);
  assert.match(pill, /will-navigate/); assert.match(pill, /will-redirect/);
  assert.match(pill, /new URL\(url\)\.origin === origin/); assert.doesNotMatch(pill, /startsWith\(origin\)/);
});

test('EP02 the pill is frameless, always on top, never takes focus, and is never shown unless asked', () => {
  assert.match(pill, /frame:\s*false/); assert.match(pill, /alwaysOnTop:\s*true/); assert.match(pill, /showInactive\(\)/);
  assert.match(pill, /if \(visible\) win\.showInactive\(\)/);
  assert.doesNotMatch(pill, /\.show\(\)/, 'show() would take the keyboard focus');
  assert.match(pill, /show:\s*false/);
});

test('EP03 the pill reads only two numbers from its page, and the rest of the page text never reaches the main process', () => {
  const calls = [...pill.matchAll(/executeJavaScript\(('[^']*')\)/g)].map(m => m[1]);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /dataset\.w.*dataset\.h/);
  assert.match(pill, /clampInt\(w, 1, MAX_SIDE\)/);
});

test('EP04 main: smoke modes are hidden and use the voice stub; the shortcut, tray and pill are created only outside plain --smoke', () => {
  assert.match(main, /show:\s*!SMOKE/);
  assert.match(main, /const SMOKE = argv\.includes\('--smoke'\) \|\| PILL_SMOKE/);
  assert.match(main, /stubText:\s*SMOKE \?/, 'a smoke run always uses the helper stub: no microphone, no Speech Recognition');
  assert.match(main, /if \(!SMOKE \|\| PILL_SMOKE\)/);
  assert.match(main, /visible:\s*!SMOKE/, 'the pill is built but not shown in a smoke run');
  assert.match(main, /if \(SMOKE\) \{ settingsOpened\+\+; return; \}/, 'a smoke run never opens System Settings');
});

test('EP05 main: the shortcut handler is the same path as the pill (bridge.voiceAct), the settings address is a fixed constant, and everything is released on quit', () => {
  assert.match(main, /globalShortcut\.register\(SHORTCUT, toggleVoice\)/);
  assert.match(main, /bridge\.voiceAct\(\{ act: 'mic' \}\)/);
  assert.match(main, /const SETTINGS_URL = 'x-apple\.systempreferences:[^'$`]*'/);
  assert.deepEqual([...main.matchAll(/openExternal\(((?:[^()]|\([^()]*\))*)\)/g)].map(m => m[1]).sort(), ['SETTINGS_URL', 'localAppUrl(port)'], 'the only things ever opened outside the app: the fixed settings address and an app on this Mac');
  assert.match(main, /const localAppUrl = port => `http:\/\/127\.0\.0\.1:\$\{port\}\/`;/);
  assert.match(main, /globalShortcut\.unregisterAll\(\)/);
  assert.doesNotMatch(main, /systemPreferences\.(askForMediaAccess|requestSpeech)|getUserMedia|requestPermission/, 'the app itself never asks macOS for the microphone');
});

test('EP06 main: arming and approving are never reachable from the shortcut, the tray or the pill hook', () => {
  assert.doesNotMatch(main, /armed|arm\(\)|approve/i);
  assert.match(main, /onAct: act => \{ if \(act === 'edit'\) showMain\(\); \}/);
});

test('EP07 main keeps every guard electron_source.test.mjs pins (window, permissions, navigation)', () => {
  assert.match(main, /setPermissionRequestHandler\(\(_wc, _perm, cb\) => cb\(false\)\)/);
  assert.match(main, /will-redirect',\s*\(e, url\) => \{ if \(!sameOrigin\(url\)\)/);
  assert.equal((main.match(/preload\s*:/g) || []).length, 1);
  assert.doesNotMatch(fs.readFileSync(new URL('../../electron/pill_window.mjs', import.meta.url), 'utf8'), /preload\s*:/);
});
