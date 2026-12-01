import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
if (process.platform !== 'darwin') { console.log('Spoken commands need macOS. Skipped; typed commands work.'); process.exit(0); }
const r = spawnSync('sh', [path.join(root, 'native/cc-listen/build.sh')], { encoding: 'utf8' });
if (r.status === 0) console.log(`Speech helper built: ${r.stdout.trim()}`);
else console.log(`Speech helper not built, so spoken commands are off; typed commands work. It needs Apple's Command Line Tools (xcode-select --install); then update the plugin.\n${String(r.stderr ?? '').slice(0, 400)}`);
