// Static guards on electron/main.mjs (it cannot be imported without Electron, so these read the source).
// They pin the hardening settings so an edit that loosens the window shows up as a red test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../electron/main.mjs'), 'utf8');
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('window: sandbox, context isolation and web security on; Node integration off; one preload that only reads dropped files; no remote content', () => {
  assert.match(code, /contextIsolation:\s*true/); assert.match(code, /sandbox:\s*true/); assert.match(code, /webSecurity:\s*true/); assert.match(code, /nodeIntegration:\s*false/);
  for (const bad of [/nodeIntegration:\s*true/, /sandbox:\s*false/, /contextIsolation:\s*false/, /webSecurity:\s*false/, /allowRunningInsecureContent/, /enableRemoteModule/, /loadURL\(\s*['"`]https?:/]) assert.doesNotMatch(code, bad, String(bad));
  assert.deepEqual(code.match(/preload\s*:[^}]+/g), ["preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)) "]);
  const pre = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../electron/preload.cjs'), 'utf8');
  assert.deepEqual([...pre.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]), ['electron']);
  assert.deepEqual([...pre.matchAll(/exposeInMainWorld\('(\w+)'/g)].map(m => m[1]), ['ccFiles']);
  assert.deepEqual([...pre.matchAll(/^ {2}(\w+): /gm)].map(m => m[1]), ['pathOf', 'save']);
  assert.deepEqual(pre.match(/ipcRenderer\.\w+\('[^']+'/g), ["ipcRenderer.invoke('cc-attach-bytes'"]);
  assert.doesNotMatch(pre, /ipcRenderer\.(?:on|send|sendSync)\b|eval\(|new Function|process\./);
  assert.deepEqual(code.match(/ipcMain\.\w+\('[^']+'/g), ["ipcMain.handle('cc-attach-bytes'"]);
});

test('window: popups denied, permission requests refused, navigation away from the bridge blocked', () => {
  assert.match(code, /setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'/);
  assert.match(code, /setPermissionRequestHandler\(.*cb\(false\)/);
  assert.match(code, /will-navigate/);
});

test('smoke mode never shows a window', () => { assert.match(code, /show:\s*!SMOKE/); });

test('navigation guard compares real origins, not string prefixes', () => {
  assert.doesNotMatch(code, /startsWith\(origin\)/, 'a string prefix lets http://127.0.0.1:12345 pass when the bridge is on :1234');
  assert.match(code, /new URL\(url\)\.origin === origin/);
  const same = url => { try { return new URL(url).origin === 'http://127.0.0.1:1234'; } catch { return false; } };   // the rule main.mjs uses, checked on the hard cases
  for (const ok of ['http://127.0.0.1:1234/', 'http://127.0.0.1:1234/?t=x#y']) assert.equal(same(ok), true, ok);
  for (const bad of ['http://127.0.0.1:12345/', 'http://127.0.0.1:1234.evil.example/', 'http://127.0.0.1:1234@evil.example/', 'https://127.0.0.1:1234/', 'file:///etc/passwd', 'not a url', 'javascript:1']) assert.equal(same(bad), false, bad);
});

test('will-redirect is guarded as well as will-navigate, with the same rule', () => {
  assert.match(code, /will-redirect',\s*\(e, url\) => \{ if \(!sameOrigin\(url\)\)/);
});
