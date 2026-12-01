// Test fixture: run the bridge (fake state, no herdr) in its own process so a crash in it cannot take the test runner down.
// Prints one JSON line {port, token} and then serves until stdin closes or it is killed.
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createBridge } from '../../core/server.mjs';

class FakeState extends EventEmitter { model = { counts: { workspaces: 1 }, workspaces: [] }; connected = true; error = null; }
const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const state = new FakeState();
// CC_TEST_VOICE=throwing wires a voice object whose snapshot() throws, to see whether the bridge survives a bug in it.
const voice = process.env.CC_TEST_VOICE === 'throwing' ? { snapshot() { throw new Error('voice snapshot bug'); }, subscribe() { return () => {}; } } : null;
const bridge = await createBridge({ state, uiDir, session: 'child', heartbeatMs: 200, voice });
process.stdout.write(JSON.stringify({ port: bridge.port, token: bridge.token }) + '\n');
process.stdin.resume();
process.stdin.on('end', async () => { await bridge.close(); process.exit(0); });
