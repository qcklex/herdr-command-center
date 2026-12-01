import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
export const APP_NAME = 'Herdr Command Center';
export const BUNDLE_ID = 'local.herdr-command-center';
const MARKER = '.cc-build';
const APP_DIRS = ['electron', 'core', 'ui', 'phone'];
const MIC_TEXT = 'Herdr Command Center listens only while you press the mic or the shortcut. Audio is not stored.';
const SPEECH_TEXT = 'Herdr Command Center turns your spoken command into text on this Mac. Audio is not stored.';

const fail = msg => { throw new Error(`build_app: ${msg}`); };
const run = (cmd, a, o = {}) => { const r = spawnSync(cmd, a, { encoding: 'utf8', ...o }); if (r.error || r.status !== 0) fail(`${cmd} ${a.join(' ')} failed: ${r.error?.message ?? (r.stderr || r.stdout || '').trim().slice(-400)}`); return r.stdout; };
const inside = (child, parent) => { const rel = path.relative(parent, child); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };

const SHIP = /\.(?:mjs|cjs|js|css|html|json|png|svg|webmanifest)$/;
export function keep(src) {
  const name = path.basename(src);
  if (name.startsWith('.')) return false;
  let st;
  try { st = fs.lstatSync(src); } catch { return false; }
  if (st.isSymbolicLink()) {
    let real;
    try { real = fs.realpathSync(src); } catch { return false; }
    if (!inside(real, ROOT)) return false;
    st = fs.statSync(real);
  }
  if (st.isDirectory()) return true;
  return st.isFile() && SHIP.test(name) && !/\.test\.mjs$/.test(name) && !/\.log$/.test(name);
}

export function build({ out = path.join(ROOT, 'dist') } = {}) {
  out = path.resolve(out);
  if (!inside(out, ROOT) && out !== path.join(ROOT, 'dist')) fail(`the output folder must be inside ${ROOT}`);
  const electronApp = path.join(ROOT, 'node_modules/electron/dist/Electron.app');
  if (!fs.existsSync(electronApp)) fail('node_modules/electron/dist/Electron.app is missing. This tool installs nothing; run npm install yourself first.');
  const listen = path.join(ROOT, 'native/cc-listen/bin/cc-listen');
  if (!fs.existsSync(listen)) run('sh', [path.join(ROOT, 'native/cc-listen/build.sh')]);
  if (!fs.existsSync(listen)) fail('native/cc-listen/bin/cc-listen was not built');

  const app = path.join(out, `${APP_NAME}.app`);
  if (!inside(app, ROOT)) fail('refusing to write outside the project folder');
  fs.mkdirSync(out, { recursive: true });
  if (fs.existsSync(app)) {
    if (!fs.existsSync(path.join(app, 'Contents', MARKER))) fail(`${app} exists and was not made by this tool; not touching it`);
    fs.rmSync(app, { recursive: true, force: true });
  }
  run('ditto', ['--noextattr', '--norsrc', electronApp, app]);   // keeps symlinks and permissions; leaves out Finder info that would make codesign refuse
  fs.writeFileSync(path.join(app, 'Contents', MARKER), `built ${new Date().toISOString()}\n`);

  const res = path.join(app, 'Contents/Resources');
  const dest = path.join(res, 'app');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, type: 'module', main: 'electron/main.mjs', description: pkg.description }, null, 2) + '\n');
  for (const d of APP_DIRS) { const from = path.join(ROOT, d), to = path.join(dest, d); fs.cpSync(from, to, { recursive: true, dereference: true, filter: keep }); }
  run('xattr', ['-cr', dest]);
  fs.mkdirSync(path.join(dest, 'native/cc-listen/bin'), { recursive: true });
  fs.copyFileSync(listen, path.join(dest, 'native/cc-listen/bin/cc-listen')); fs.chmodSync(path.join(dest, 'native/cc-listen/bin/cc-listen'), 0o755);

  const plist = path.join(app, 'Contents/Info.plist');
  const pb = (verb, key, ...rest) => spawnSync('/usr/libexec/PlistBuddy', ['-c', `${verb} :${key} ${rest.join(' ')}`.trim(), plist], { encoding: 'utf8' });
  const set = (key, type, value) => { const r = pb('Set', key, value); if (r.status !== 0) { const a = pb('Add', key, type, value); if (a.status !== 0) fail(`could not set ${key} in Info.plist: ${a.stderr.trim()}`); } };
  set('CFBundleName', 'string', APP_NAME); set('CFBundleDisplayName', 'string', APP_NAME); set('CFBundleIdentifier', 'string', BUNDLE_ID);
  set('NSMicrophoneUsageDescription', 'string', MIC_TEXT); set('NSSpeechRecognitionUsageDescription', 'string', SPEECH_TEXT);
  pb('Delete', 'ElectronAsarIntegrity');
  // The plist changed, so the copied signature no longer matches. A local, ad-hoc signature (no certificate, nothing sent anywhere) fixes that.
  run('xattr', ['-cr', app]);
  // The fixed requirement keeps the app's identity the same across rebuilds. Without it an ad-hoc signature is tied to the exact build,
  // so macOS forgets a microphone / speech permission every time the app is rebuilt (System Settings still shows it ticked, but it no longer matches).
  // The nested helpers are signed first on their own, then the outer app alone gets the fixed requirement (with --deep it would be forced onto the helpers too).
  run('codesign', ['--force', '--deep', '--sign', '-', app]);
  run('codesign', ['--force', '--sign', '-', `-r=designated => identifier "${BUNDLE_ID}"`, app]);
  const check = spawnSync('codesign', ['--verify', '--deep', app], { encoding: 'utf8' });
  if (check.status !== 0) fail(`the built app does not verify: ${(check.stderr || '').trim().slice(-300)}`);
  return app;
}

export function verify(app) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-appverify.'));
  try {
    const r = spawnSync(path.join(app, 'Contents/MacOS/Electron'), [`--user-data-dir=${scratch}`, '--smoke', '--socket', path.join(scratch, 'no-such-dir/herdr.sock')], { encoding: 'utf8', timeout: 60000 });
    const line = (r.stdout + r.stderr).split('\n').find(l => l.startsWith('SMOKE')) ?? (r.stdout + r.stderr).slice(-300);
    return { ok: r.status === 0 && line.startsWith('SMOKE_OK') && /herdr not reachable/.test(line), line };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let app;
  try { app = build({ out: opt('--out') }); } catch (e) { console.error(e.message); process.exit(1); }
  const size = run('du', ['-sh', app]).split('\t')[0];
  console.log(`built ${app} (${size})`);
  if (args.includes('--verify')) {
    const v = verify(app);
    console.log(v.ok ? `verify ok: ${v.line}` : `verify FAILED: ${v.line}`);
    process.exit(v.ok ? 0 : 1);
  }
}
