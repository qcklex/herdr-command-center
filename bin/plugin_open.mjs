import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETTLE_MS = 2500;
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const electron = /** @type {string} */ (/** @type {unknown} */ (createRequire(import.meta.url)('electron')));
const socket = process.env.HERDR_SOCKET_PATH;
const app = spawn(electron, [root, ...(socket ? [`--socket=${socket}`] : []), ...process.argv.slice(2)], { cwd: root, detached: true, stdio: 'ignore' });
const done = () => { app.unref(); process.exit(0); };
const timer = setTimeout(done, SETTLE_MS);
app.on('error', e => { clearTimeout(timer); console.error(`Command Center could not start: ${e.message}`); process.exit(1); });
app.on('exit', (code, signal) => {
  clearTimeout(timer);
  if (code === 0) done();
  console.error(`Command Center stopped as soon as it started (${signal ?? `exit code ${code}`}).`);
  if (process.platform === 'linux') console.error('On Ubuntu this is usually the Chromium sandbox helper: run "sudo chown root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox" in the plugin folder.');
  process.exit(1);
});
