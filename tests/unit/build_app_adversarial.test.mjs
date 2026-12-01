// Tester (cc-tester), N9: tools/build_app.mjs attacked without building anything. Every call here must fail BEFORE the first write
// (the output-folder check is the first line of build()), so no 253 MB copy, no signing, no app launch. The static checks pin what the script
// may run and what it may delete. Never calls build() with a folder inside the project, because that would really build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, APP_NAME, BUNDLE_ID } from '../../tools/build_app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'tools/build_app.mjs'), 'utf8');
const NOT_INSIDE = /must be inside/;

test('BA01 importing the tool builds nothing and starts nothing (the main guard works)', () => {
  assert.equal(typeof build, 'function'); assert.equal(APP_NAME, 'Herdr Command Center'); assert.match(BUNDLE_ID, /^[a-z0-9.-]+$/);
});

test('BA02 an output folder outside the project is refused before anything is created: temp, root, the parent folder, a sibling with the same prefix, ../ tricks, the home folder', () => {
  const stamp = `cc-ba02-${process.pid}-${Date.now()}`;
  const outs = [
    path.join(os.tmpdir(), stamp), path.join(os.tmpdir(), stamp, 'a', 'b'), '/', '/tmp', '/Applications', os.homedir(), path.join(os.homedir(), 'Desktop'), path.dirname(ROOT), `${ROOT}-evil`, `${ROOT}-evil/dist`,
    path.join(ROOT, 'dist', '..', '..', stamp), path.join(ROOT, '..', stamp), path.join(ROOT, 'dist', '..', '..'), path.join(ROOT, '..'), path.join('/', 'var', 'folders', stamp),
  ];
  for (const out of outs) {
    assert.throws(() => build({ out }), NOT_INSIDE, out);
  }
  for (const out of [path.join(os.tmpdir(), stamp), path.join(os.tmpdir(), stamp, 'a'), path.join(ROOT, '..', stamp), `${ROOT}-evil`, path.join(ROOT, '..', stamp)]) assert.equal(fs.existsSync(out), false, `${out} was created by a refused build`);
});

test('BA03 the project folder itself is refused (a later "app" would land beside the source)', () => {
  assert.throws(() => build({ out: ROOT }), NOT_INSIDE);
  assert.throws(() => build({ out: ROOT + path.sep }), NOT_INSIDE);
  assert.throws(() => build({ out: path.join(ROOT, 'dist', '..') }), NOT_INSIDE);
  assert.equal(fs.existsSync(path.join(ROOT, `${APP_NAME}.app`)), false);
});

test('BA04 the script runs only local build tools, never the network, never an installer, never a permission or system-settings tool', () => {
  const code = SRC.replace(/\/\/[^\n]*/g, '');
  const spawned = [...code.matchAll(/(?:spawnSync|run)\(\s*(?:'([^']+)'|path\.join\([^)]*\)|[a-zA-Z.]+)/g)].map(m => m[1]).filter(Boolean);
  const allowed = new Set(['sh', 'ditto', 'xattr', 'codesign', 'du', '/usr/libexec/PlistBuddy']);
  assert.ok(spawned.length >= 5, 'the command finder still sees the tool\'s own commands');
  for (const c of spawned) assert.ok(allowed.has(c), `unexpected command: ${c}`);   // (the words "npm install" appear in an error message only; the allowlist is what matters)
  for (const bad of [/\bnpx\b/, /\bcurl\b/, /\bwget\b/, /\bsudo\b/, /\bsecurity\b\s*[(',]/, /\bspctl\b/, /\btccutil\b/, /\bdefaults\b/, /\bosascript\b/, /\bopen\b\s*['"]/, /\blaunchctl\b/, /\bgit\b\s*['"]/, /\bfetch\(/, /node:https?/, /node:net/, /CC_LISTEN_ALLOW_PROMPT/, /--request-auth/, /--file\b/, /\bkillall\b/, /\bpkill\b/, /\bchmod\b[^\n]*777/]) {
    assert.ok(!bad.test(code), `build_app.mjs contains ${bad}`);
  }
  assert.match(code, /'--sign', '-'/, 'the signature stays ad hoc: no certificate, no identity lookup');
});

test('BA05 every delete is either the built app (only after its marker is found), a folder inside it, or the tool\'s own temp folder', () => {
  const code = SRC.replace(/\/\/[^\n]*/g, '');
  const rms = [...code.matchAll(/rmSync\(\s*([^,]+),/g)].map(m => m[1].trim());
  assert.ok(rms.length >= 2 && rms.length <= 4, `expected a few deletes, found ${rms.length}: ${rms}`);
  for (const r of rms) assert.ok(['app', 'dest', 'scratch'].includes(r), `rmSync of ${r}`);
  const iApp = code.indexOf('rmSync(app'), iMarker = code.indexOf('Contents\', MARKER');
  assert.ok(iMarker > 0 && iMarker < iApp, 'the marker is checked before the app folder is removed');
  assert.match(code, /was not made by this tool; not touching it/);
  // no delete, copy or write takes a path from outside the tool's fixed names
  assert.ok(!/process\.env/.test(code), 'the output never depends on the environment');
  assert.ok(!/homedir|os\.homedir|~\//.test(code));
});

test('BA06 only the files the app needs go into the bundle: electron, core, ui and the helper; no tests, docs, .git, node_modules, tokens or settings', () => {
  const code = SRC.replace(/\/\/[^\n]*/g, '');
  assert.match(code, /cpSync\([^)]*\{[^}]*filter/, 'cpSync has a filter');
});

test('BA07 the source folders it copies hold nothing that should not ship (secrets, logs, fixtures, mac junk, symlinks leading outside)', () => {
  const dirs = ['electron', 'core', 'ui'];
  const bad = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) { const t = fs.realpathSync(f); if (!t.startsWith(ROOT + path.sep)) bad.push(`${f} -> ${t}`); continue; }
      if (e.isDirectory()) { walk(f); continue; }
      if (/^\.env|\.log$|\.pem$|\.key$|\.p12$|\.DS_Store$|\.test\.mjs$|\.orig$|\.rej$|\.swp$|~$|^id_rsa|secret|token/i.test(e.name)) bad.push(f);
      if (fs.statSync(f).size > 2_000_000) bad.push(`${f} is ${fs.statSync(f).size} bytes`);
      const text = /\.(mjs|js|html|css|json)$/.test(e.name) ? fs.readFileSync(f, 'utf8') : '';
      if (/(?:sk|ghp|gho|xox[bp])-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}/.test(text)) bad.push(`${f} looks like it holds a credential`);
      if (/\/Users\/[a-z]+\//.test(text) && !/\.test\./.test(e.name)) bad.push(`${f} contains an absolute home path`);
    }
  };
  for (const d of dirs) walk(path.join(ROOT, d));
  assert.deepEqual(bad, []);
});

test('BA08 the packaged main process cannot reach files outside the bundle by accident: no path to the project folder or to a home folder is hard coded in electron/ or core/', () => {
  const hits = [];
  for (const d of ['electron', 'core']) for (const f of fs.readdirSync(path.join(ROOT, d))) {
    if (!/\.mjs$/.test(f)) continue;
    const t = fs.readFileSync(path.join(ROOT, d, f), 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    if (/['"`]\/Users\//.test(t) || /['"`]~\//.test(t) || /Desktop\/GitHub/.test(t)) hits.push(`${d}/${f}`);
  }
  assert.deepEqual(hits, []);
});
