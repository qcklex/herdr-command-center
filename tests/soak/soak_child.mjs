// Tester soak: the app (bridge, state cache, voice rules with the stub recogniser, command log with 200 rows, SQLite store) in its own process,
// talking to a THROWAWAY herdr only (the socket path comes from the parent). It prints one JSON line per second (memory, event-loop delay) and
// answers "gc" on stdin with a forced collection. Never run this by hand against a real herdr: it refuses any socket outside /private/tmp/cc-iso.*.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { HerdrClient } from '../../core/herdr_client.mjs';
import { startApp } from '../../core/app.mjs';
import { openStore } from '../../core/store.mjs';

const socket = process.env.SOAK_SOCKET ?? '';
if (!/^\/private\/tmp\/cc-iso\.[A-Za-z0-9]+\/c\/herdr\/herdr\.sock$/.test(socket)) { console.error('soak_child refuses a socket that is not a throwaway one'); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-soak-'));
const store = openStore({ file: path.join(dir, 'data', 'commands.sqlite') });
const app = await startApp({ client: new HerdrClient({ socket }), session: 'soak', stubText: 'tell the builder to check the soak test phrase', store, bridge: { voiceSettings: {} } });
const STATUSES = ['queued', 'seen', 'sent', 'done', 'not_done', 'todo', 'needs_ok'];
const text = i => `soak command ${i} ${'lorem ipsum dolor sit amet '.repeat(1 + (i * 7) % 60)}`.slice(0, 2000);
for (let i = 1; i <= 200; i++) app.commands.upsert({ id: i, text: text(i), status: STATUSES[i % STATUSES.length], reason: i % 5 === 0 ? 'soak reason '.repeat(10) : null, reply: i % 3 === 0 ? 'soak reply line\n'.repeat(1 + i % 40) : null });
let n = 0; const churn = setInterval(() => { const i = 1 + (n++ * 37) % 200; app.commands.upsert({ id: i, status: STATUSES[(n + i) % STATUSES.length], reason: `churn ${n}` }); }, 200);   // 5 changes a second
const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
const sample = () => { const m = process.memoryUsage(); const ms = x => Math.round(x / 1e4) / 100; const o = { type: 'sample', t: Date.now(), rss: m.rss, heap: m.heapUsed, ext: m.external, el: { p50: ms(h.percentile(50)), p99: ms(h.percentile(99)), max: ms(h.max) }, clients: app.bridge.clientCount?.() ?? null, rows: app.commands.list(500).length }; h.reset(); return o; };
const tick = setInterval(() => process.stdout.write(JSON.stringify(sample()) + '\n'), 1000);
process.stdout.write(JSON.stringify({ type: 'ready', port: app.bridge.port, token: app.bridge.token, pid: process.pid }) + '\n');
process.stdin.setEncoding('utf8'); let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l === 'gc' && global.gc) { global.gc(); const m = process.memoryUsage(); process.stdout.write(JSON.stringify({ type: 'gc', rss: m.rss, heap: m.heapUsed }) + '\n'); } } });
process.stdin.on('end', async () => { clearInterval(churn); clearInterval(tick); try { await app.stop(); } catch { /* ignore */ } try { store.close(); } catch { /* ignore */ } fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); });
