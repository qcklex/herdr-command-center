// N6 and N9: the desktop app's pill wiring (--smoke-pill) and the built .app bundle, both headless and self-closing.
// Stub voice only. No microphone, no Speech Recognition, no System Settings, no window is ever shown.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { IsolatedHerdr } from '../harness/isolated_herdr.mjs';
import { ensureBuilt } from '../harness/cc_listen.mjs';
import { build, verify, APP_NAME } from '../../tools/build_app.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 180000 }, fn);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ELECTRON = path.join(ROOT, 'node_modules/.bin/electron');
const scratch = [];
let h;
before(async () => { if (ON) { await ensureBuilt(); h = await new IsolatedHerdr().start(); } });
after(async () => { if (h) await h.stop(); for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }); });

function smoke(bin, args) {
  const dir = fs.mkdtempSync('/private/tmp/cc-ep.'); scratch.push(dir);
  return new Promise(resolve => {
    const p = spawn(bin, [...(bin === ELECTRON ? [ROOT] : []), `--user-data-dir=${dir}`, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    const kill = setTimeout(() => p.kill('SIGKILL'), 90000);
    p.on('exit', code => { clearTimeout(kill); resolve({ code, out, lines: out.split('\n').filter(l => l.startsWith('SMOKE')) }); });
  });
}

t('EP10 --smoke-pill: pill window (always on top, flush left, not shown), shortcut registrable, menu-bar item, one stub voice toggle and cancel; exits 0 and leaves no window', async () => {
  const ws = await h.workspace('pill-smoke');
  const r = await smoke(ELECTRON, ['--smoke-pill', '--socket', h.socket]);
  assert.equal(r.code, 0, r.out.slice(-600));
  assert.match(r.lines[0], /^SMOKE_OK .*live="Live"/);
  const facts = JSON.parse(r.lines[1].replace(/^SMOKE_PILL_OK /, ''));
  assert.ok(r.lines[1].startsWith('SMOKE_PILL_OK'), r.lines[1]);
  assert.equal(facts.voiceFeature, true);
  assert.equal(facts.pill.alwaysOnTop, true); assert.equal(facts.pill.visible, false); assert.equal(facts.pill.flush, true); assert.equal(facts.pill.edge, 'left');
  assert.ok(facts.pill.size.w >= 20 && facts.pill.size.h >= 20, JSON.stringify(facts.pill.size));
  assert.equal(facts.shortcut.registered, true); assert.equal(facts.tray, true);
  assert.equal(facts.toggle.cancelled, 'cancelled'); assert.equal(facts.settingsOpened, 0);
  assert.ok(ws);
});

t('EP11 plain --smoke still makes no pill, no shortcut and no menu-bar item', async () => {
  const r = await smoke(ELECTRON, ['--smoke', '--socket', h.socket]);
  assert.equal(r.code, 0, r.out.slice(-600)); assert.equal(r.lines.length, 1); assert.match(r.lines[0], /^SMOKE_OK/);
});

t('EP12 --smoke-pill with herdr unreachable: the app still comes up, says so, and the voice parts still work', async () => {
  const r = await smoke(ELECTRON, ['--smoke-pill', '--socket', '/private/tmp/cc-definitely-not-here/herdr.sock']);
  assert.equal(r.code, 0, r.out.slice(-600)); assert.match(r.lines[0], /herdr not reachable/); assert.match(r.lines[1], /^SMOKE_PILL_OK/);
});

t('EP20 N9: the built .app is a copy of Electron plus the app files, inside dist/, and passes --smoke from inside the bundle', async () => {
  const app = build();
  assert.equal(app, path.join(ROOT, 'dist', `${APP_NAME}.app`));
  for (const f of ['Contents/Resources/app/package.json', 'Contents/Resources/app/electron/main.mjs', 'Contents/Resources/app/electron/pill_window.mjs', 'Contents/Resources/app/core/app.mjs', 'Contents/Resources/app/ui/app.js', 'Contents/Resources/app/ui/pill.js', 'Contents/Resources/app/native/cc-listen/bin/cc-listen']) assert.ok(fs.existsSync(path.join(app, f)), f);
  for (const f of ['Contents/Resources/app/tests', 'Contents/Resources/app/node_modules', 'Contents/Resources/app/docs', 'Contents/Resources/app/.git']) assert.equal(fs.existsSync(path.join(app, f)), false, `${f} must not be in the bundle`);
  const pkg = JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/app/package.json'), 'utf8'));
  assert.equal(pkg.main, 'electron/main.mjs'); assert.equal(pkg.devDependencies, undefined);
  const plist = fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8');
  assert.match(plist, /local\.herdr-command-center/); assert.match(plist, /NSMicrophoneUsageDescription/); assert.match(plist, /NSSpeechRecognitionUsageDescription/);
  const v = verify(app);
  assert.equal(v.ok, true, v.line);
  assert.ok(fs.existsSync('/Applications/Herdr Command Center.app') === false, 'nothing was installed in /Applications');
});

t('EP21 the built app also passes --smoke-pill against the throwaway herdr', async () => {
  const bin = path.join(ROOT, 'dist', `${APP_NAME}.app`, 'Contents/MacOS/Electron');
  assert.ok(fs.existsSync(bin), 'EP20 builds it first');
  const r = await smoke(bin, ['--smoke-pill', '--socket', h.socket]);
  assert.equal(r.code, 0, r.out.slice(-600)); assert.match(r.lines[0], /^SMOKE_OK .*live="Live"/); assert.match(r.lines[1], /^SMOKE_PILL_OK/);
});
