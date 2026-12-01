import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const toml = fs.readFileSync(path.join(root, 'herdr-plugin.toml'), 'utf8');
const field = k => new RegExp(`^${k} = "([^"]*)"$`, 'm').exec(toml)?.[1];
const commands = [...toml.matchAll(/^command = (\[.*\])$/gm)].map(m => JSON.parse(m[1]));

test('PM01 the herdr plugin manifest carries the fields the marketplace index reads, and its version is the package version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(field('id') ?? '', /^[a-z0-9][a-z0-9.-]*$/);
  assert.ok(field('name')); assert.ok(field('description'));
  assert.equal(field('version'), pkg.version);
  assert.match(field('min_herdr_version') ?? '', /^\d+\.\d+\.\d+$/);
  assert.match(toml, /^platforms = \["macos"\]$/m);
});

test('PM02 every manifest command is a list of plain words and every script it names is in the repository', () => {
  assert.ok(commands.length >= 4);
  assert.deepEqual(commands.slice(0, 3), [['npm', 'ci', '--no-audit', '--no-fund'], ['node', 'node_modules/electron/install.js'], ['node', 'bin/plugin_build_voice.mjs']], 'the install fetches Electron and builds the speech helper, so the first Open has both');
  for (const c of commands) {
    assert.ok(Array.isArray(c) && c.length && c.every(x => typeof x === 'string' && x));
    for (const a of c.filter(x => /\.(mjs|js|sh)$/.test(x))) assert.ok(fs.existsSync(path.join(root, a)), a);
  }
});

test('PM03 the open action starts the app detached on the herdr session it was called from, passes extra options on, and says so when the app dies at once', () => {
  const src = fs.readFileSync(path.join(root, 'bin/plugin_open.mjs'), 'utf8');
  assert.match(src, /HERDR_SOCKET_PATH/); assert.match(src, /`--socket=\$\{socket\}`/);
  assert.match(src, /detached: true/); assert.match(src, /\.unref\(\)/); assert.match(src, /process\.argv\.slice\(2\)/);
  assert.match(src, /app\.on\('exit'/); assert.match(src, /process\.exit\(1\)/);
});

test('PM04 the speech helper step never fails an install: without the compiler, or off macOS, it says spoken commands are off and exits 0', () => {
  const src = fs.readFileSync(path.join(root, 'bin/plugin_build_voice.mjs'), 'utf8');
  assert.match(src, /process\.platform !== 'darwin'/); assert.match(src, /native\/cc-listen\/build\.sh/);
  assert.doesNotMatch(src, /process\.exit\([1-9]/);
});
