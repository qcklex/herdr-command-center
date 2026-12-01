// Tester soak (throwaway herdr only; run it through the heavy lock: `node tools/test_workflow.mjs --hold` in another shell, then
// HERDR_TEST_ISOLATED=1 node tests/soak/bridge_soak.mjs [seconds] [events per second]).
// Drives: 50 pane/tab/agent changes a second for 60 s on a throwaway herdr; the app (bridge, 200 command rows, stub voice toggled every 5 s, SQLite store)
// runs in a child process, so the event-loop delay it reports is its own. Three SSE clients: one that reads everything, one that never reads
// (the bridge must drop it), one that reconnects every 2 s. Prints a JSON summary.
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { IsolatedHerdr, sleep } from '../harness/isolated_herdr.mjs';
import { buildModel } from '../../core/model.mjs';

if (process.env.HERDR_TEST_ISOLATED !== '1') { console.error('set HERDR_TEST_ISOLATED=1 (and hold heavy.lock)'); process.exit(2); }
const SECONDS = Number(process.argv[2] ?? 60), RATE = Number(process.argv[3] ?? 50);
const here = path.dirname(new URL(import.meta.url).pathname);
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const mb = x => Math.round(x / 1048576 * 10) / 10;

const h = await new IsolatedHerdr().start(); const c = h.client;
let child = null; const samples = []; const gcs = [];
const strays = () => spawnSync('pgrep', ['-fl', 'cc-listen|soak_child'], { encoding: 'utf8' }).stdout.trim();
try {
  // a small session: 3 workspaces, 2 tabs each, 8 stub agents in split panes
  const agents = []; const tabs = []; const wss = [];
  for (let w = 0; w < 3; w++) {
    const ws = await h.workspace(`soak${w}`); wss.push(ws.workspace.workspace_id); tabs.push(ws.tab.tab_id);
    const t2 = await c.request('tab.create', { workspace_id: ws.workspace.workspace_id, label: `soak${w}b` }); tabs.push(t2.tab.tab_id);
    let p = ws.root_pane.pane_id; for (let k = 0; k < 3 && agents.length < 8; k++) { await h.stubAgent(p, `a${agents.length}`); agents.push(p); if (k < 2 && agents.length < 8) p = (await c.request('pane.split', { target_pane_id: p, direction: k ? 'down' : 'right' })).pane.pane_id; }
  }
  if (process.env.SOAK_BIG === '1') for (let w = 0; w < 27; w++) { const ws = await h.workspace(`big${w}`); wss.push(ws.workspace.workspace_id); tabs.push(ws.tab.tab_id); const t2 = await c.request('tab.create', { workspace_id: ws.workspace.workspace_id, label: `big${w}b` }); tabs.push(t2.tab.tab_id); await c.request('pane.split', { target_pane_id: ws.root_pane.pane_id, direction: 'right' }); await c.request('pane.split', { target_pane_id: t2.root_pane.pane_id, direction: 'down' }); }
  console.error(`# session: ${wss.length} workspaces, ${tabs.length} tabs, ${agents.length} stub agents`);
  // the app, in its own process
  child = spawn(process.execPath, ['--expose-gc', path.join(here, 'soak_child.mjs')], { env: { PATH: process.env.PATH, HOME: process.env.HOME, SOAK_SOCKET: h.socket }, stdio: ['pipe', 'pipe', 'inherit'] });
  let ready; const readyP = new Promise(r => { ready = r; }); let cb = '';
  child.stdout.on('data', d => { cb += d; let i; while ((i = cb.indexOf('\n')) >= 0) { const l = cb.slice(0, i); cb = cb.slice(i + 1); try { const m = JSON.parse(l); if (m.type === 'ready') ready(m); else if (m.type === 'sample') samples.push(m); else if (m.type === 'gc') gcs.push(m); } catch { /* not ours */ } } });
  const { port, token, pid } = await Promise.race([readyP, sleep(15000).then(() => { throw new Error('child did not start'); })]);
  const cookie = `cc_token_${port}=${token}`; const hd = { host: `127.0.0.1:${port}`, cookie };
  const req = (method, p, body) => new Promise(res => { const t0 = performance.now(); const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { ...hd, ...(method === 'POST' ? { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' } : {}) } }, x => { let t = ''; x.setEncoding('utf8'); x.on('data', d => { t += d; }); x.on('end', () => res({ status: x.statusCode, text: t, ms: performance.now() - t0 })); }); r.on('error', () => res({ status: 0, text: '', ms: performance.now() - t0 })); r.setTimeout(10000, () => r.destroy()); if (method === 'POST') r.write(JSON.stringify(body ?? {})); r.end(); });

  // SSE clients
  const fast = { frames: {}, bytes: 0, lastState: null, states: 0, closed: false, maxFrame: 0 };
  const rFast = http.get({ host: '127.0.0.1', port, path: '/events', headers: hd }, res => { let b = ''; res.setEncoding('utf8'); res.on('data', d => { fast.bytes += d.length; b += d; let i; while ((i = b.indexOf('\n\n')) >= 0) { const f = b.slice(0, i); b = b.slice(i + 2); const m = /^event: (\S+)/.exec(f); if (!m) continue; fast.frames[m[1]] = (fast.frames[m[1]] ?? 0) + 1; fast.maxFrame = Math.max(fast.maxFrame, f.length); if (m[1] === 'state') { fast.states++; try { fast.lastState = JSON.parse(/data: (.*)/.exec(f)[1]); } catch { /* partial */ } } } }); res.on('close', () => { fast.closed = true; }); });
  const slow = { closedAt: null, got: 0, bytesRead: 0 }; const t00 = Date.now(); let slowSock = null;
  const rSlow = http.get({ host: '127.0.0.1', port, path: '/events', headers: hd }, res => { slowSock = res.socket; res.pause(); res.on('close', () => { slow.closedAt = Date.now() - t00; }); res.on('error', () => {}); }); rSlow.on('error', () => {});
  const reco = { n: 0, firstMs: [] }; let recoOn = true;
  (async () => { while (recoOn) { const t0 = performance.now(); await new Promise(res => { const r = http.get({ host: '127.0.0.1', port, path: '/events', headers: hd }, x => { x.setEncoding('utf8'); x.once('data', () => { reco.firstMs.push(performance.now() - t0); reco.n++; x.destroy(); res(); }); }); r.on('error', () => res()); }); await sleep(2000); } })();
  // latency probe: how long a plain GET takes while the load runs
  const probe = []; let probing = true; (async () => { while (probing) { const r = await req('GET', '/api/state'); if (r.status === 200) probe.push(r.ms); await sleep(250); } })();
  // voice: a stub dictation every 5 s (mic on, then mic off after 1.5 s; the stub says its phrase and ends)
  let voiceOn = true; let voiceActs = 0; (async () => { while (voiceOn) { await sleep(5000); const a = await req('POST', '/api/voice/act', { act: 'mic' }); voiceActs++; await sleep(1500); if (a.status === 200) { await req('POST', '/api/voice/act', { act: 'mic' }); await sleep(100); await req('POST', '/api/voice/act', { act: 'cancel' }); } } })();

  await sleep(1500); child.stdin.write('gc\n'); await sleep(500);
  const startRss = samples.at(-1)?.rss ?? 0; const startGc = gcs.at(-1);
  // the load: RATE changes a second for SECONDS seconds
  const states = ['idle', 'working', 'blocked', 'unknown']; let sent = 0, failed = 0, i = 0; const stats = { status: 0, rename: 0, split: 0 };
  const scratch = []; const t0 = Date.now(); const interval = 1000 / RATE; let next = t0;
  const op = async () => {
    const k = i++ % 20; try {
      if (k < 12) { stats.status++; await c.request('pane.report_agent', { pane_id: agents[i % agents.length], source: 'custom:soak', agent: 'claude', state: states[(i >> 3) % 3] }); }
      else if (k < 17) { stats.rename++; await c.request('tab.rename', { tab_id: tabs[i % tabs.length], label: `t${i % 1000}` }); }
      else if (k < 19) { stats.split++; const p = (await c.request('pane.split', { target_pane_id: agents[0], direction: 'down' })).pane.pane_id; scratch.push(p); }
      else if (scratch.length) { stats.split++; await c.request('pane.close', { pane_id: scratch.shift() }); }
      sent++;
    } catch { failed++; }
  };
  let nextGc = t0 + 10000; const gcSeries = [];
  while (Date.now() - t0 < SECONDS * 1000) { if (Date.now() >= nextGc) { nextGc += 10000; const before = gcs.length; child.stdin.write('gc\n'); setTimeout(() => { const g = gcs[before]; if (g) gcSeries.push(mb(g.heap)); }, 300); } op(); next += interval; const d = next - Date.now(); if (d > 0) await sleep(d); else if (d < -500) next = Date.now(); }
  const loadMs = Date.now() - t0;
  const established = () => spawnSync('lsof', ['-nP', '-a', '-p', String(pid), `-iTCP:${port}`, '-sTCP:ESTABLISHED'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(l => /ESTABLISHED/.test(l)).length;
  const serverConns = established();
  voiceOn = false; probing = false; recoOn = false;
  while (scratch.length) { try { await c.request('pane.close', { pane_id: scratch.shift() }); } catch { /* gone */ } }
  await sleep(4000); child.stdin.write('gc\n'); await sleep(800);
  const endGc = gcs.at(-1); const endRss = samples.at(-1)?.rss ?? 0;
  // consistency: the fast client's newest state equals what the bridge serves and what herdr says
  const served = JSON.parse((await req('GET', '/api/state')).text).model; const truth = buildModel(await c.snapshot());
  const norm = x => JSON.stringify(x); const fastOk = fast.lastState && norm(fast.lastState.model) === norm(served); const truthOk = norm(served) === norm(truth);
  const slowSamples = samples.filter(s => s.t >= t0);
  const el = slowSamples.map(s => s.el);
  const out = {
    config: { seconds: SECONDS, rate: RATE, agents: agents.length, rows: samples.at(-1)?.rows, workspaces: wss.length, tabs: tabs.length, big: process.env.SOAK_BIG === '1' }, load: { ops: sent, failed, ms: loadMs, perSecond: Math.round(sent / (loadMs / 1000) * 10) / 10, mix: stats },
    memoryMB: { rssStart: mb(startRss), rssEnd: mb(endRss), rssPeak: mb(Math.max(...samples.map(s => s.rss))), heapAfterGcStart: mb(startGc?.heap ?? 0), heapAfterGcEnd: mb(endGc?.heap ?? 0), heapGrowthAfterGc: mb((endGc?.heap ?? 0) - (startGc?.heap ?? 0)), rssGrowth: mb(endRss - startRss) },
    heapAfterGcEvery10s: gcSeries,
    rssEverySeconds: slowSamples.filter((_, k) => k % 10 === 0).map(s => mb(s.rss)),
    eventLoopMs: { p50max: Math.max(...el.map(x => x.p50)), p99max: Math.max(...el.map(x => x.p99)), p99median: pct(el.map(x => x.p99), 0.5), worstSingle: Math.max(...el.map(x => x.max)) },
    probeGetStateMs: { n: probe.length, p50: Math.round(pct(probe, 0.5)), p99: Math.round(pct(probe, 0.99)), max: Math.round(Math.max(...probe)) },
    sse: { fastFrames: fast.frames, fastMB: mb(fast.bytes), fastMaxFrameChars: fast.maxFrame, fastStillOpen: !fast.closed, stateFramesPerSecond: Math.round(fast.states / (loadMs / 1000) * 10) / 10, slowClientDroppedAfterMs: slow.closedAt, slowClientBytesBuffered: slowSock?.bytesRead ?? null, slowClientSocketDestroyed: slowSock?.destroyed ?? null, serverEstablishedConnectionsAtEndOfLoad: serverConns, serverEstablishedConnectionsAfterClients: null, reconnects: reco.n, reconnectFirstFrameMs: { p50: Math.round(pct(reco.firstMs, 0.5) ?? 0), max: Math.round(Math.max(0, ...reco.firstMs)) } },
    consistency: { fastClientEqualsServed: !!fastOk, servedEqualsHerdr: truthOk }, voiceActs,
  };
  console.log(JSON.stringify(out, null, 1));
  rFast.destroy(); rSlow.destroy();
  child.stdin.end(); await sleep(1500);
} finally {
  try { child?.stdin.end(); } catch { /* ignore */ }
  await sleep(500); if (child && child.exitCode === null) child.kill('SIGKILL');
  await h.stop();
  console.error(`# strays after the run (cc-listen, soak_child): ${strays() || 'none'}`);
}
