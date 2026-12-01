import path from 'node:path';
import { HerdrClient } from '../core/herdr_client.mjs';
import { startApp } from '../core/app.mjs';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const session = opt('--session'), socket = opt('--socket'), port = +(opt('--port') ?? 0);
const client = new HerdrClient({ session, socket });
const app = await startApp({ client, port, session: session ?? (socket ? path.basename(path.dirname(socket)) : 'default') });
const { state, bridge } = app;
console.log(`herdr Command Center on ${client.path}\nOpen: ${bridge.url}`);
if (!state.connected) console.log(`Note: herdr is not reachable yet (${state.error}). The page will show it and keep retrying.`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await app.stop(); process.exit(0); });
