// The desktop window, driven for real: Electron against a throwaway herdr. Never touches the live session.
//   E01/E02  `electron . --smoke` (the app's own entry point): Live + summary; herdr unreachable
//   E03-E07  tests/harness/electron_probe.mjs: same bridge and window settings, but stays open so we can read the real DOM, update live, screenshot
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { IsolatedHerdr, waitFor } from '../harness/isolated_herdr.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ELECTRON = path.join(ROOT, 'node_modules/.bin/electron');
const PROBE = path.join(ROOT, 'tests/harness/electron_probe.mjs');
const scratch = [];
const tmp = () => { const d = fs.mkdtempSync('/private/tmp/cc-el.'); scratch.push(d); return d; };

let h;
before(async () => { if (ON) h = await new IsolatedHerdr().start(); });
after(async () => { await board?.stop(); await h2?.stop().catch(() => {}); if (h) await h.stop(); for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }); });

// A private profile dir for every launch: tests never read or write the real app's Electron data.
function smoke(socket, mode = '--smoke') {
  return new Promise(resolve => {
    const p = spawn(ELECTRON, [ROOT, `--user-data-dir=${tmp()}`, mode, '--socket', socket], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    const kill = setTimeout(() => p.kill('SIGKILL'), 60000);
    p.on('exit', code => { clearTimeout(kill); resolve({ code, line: out.split('\n').find(l => l.startsWith('SMOKE')) ?? out.slice(-400), attach: out.split('\n').find(l => l.startsWith('SMOKE_ATTACH')) ?? out.slice(-400) }); });
  });
}

/** Start the probe window against `socket`; returns {ready, snap(), isolation(), shot(), stop()}. */
function probe(socket, shotFile) {
  const p = spawn(ELECTRON, [PROBE, `--user-data-dir=${tmp()}`, '--socket', socket, ...(shotFile ? ['--shot', shotFile] : [])], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', log = ''; const waiting = new Map();
  const lines = [];
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); log += l + '\n'; lines.push(l); for (const [tag, res] of waiting) if (l.startsWith(tag + ' ')) { waiting.delete(tag); res(JSON.parse(l.slice(tag.length + 1))); } } });
  p.stderr.on('data', d => { log += d; });
  const next = tag => new Promise((res, rej) => {
    const found = lines.find(l => l.startsWith(tag + ' ')); if (found && tag === 'PROBE_READY') return res(JSON.parse(found.slice(tag.length + 1)));
    waiting.set(tag, res); setTimeout(() => rej(new Error(`probe: no ${tag} in 30s. Log:\n${log.slice(-600)}`)), 30000);
  });
  p.on('exit', code => { for (const [, res] of waiting) res({ exited: code, log }); });
  const ask = async (cmd, tag) => { const r = next(tag); p.stdin.write(cmd + '\n'); return r; };
  return {
    ready: next('PROBE_READY'),
    snap: () => ask('snap', 'PROBE_SNAP'), isolation: () => ask('isolation', 'PROBE_ISOLATION'), shot: () => ask('shot', 'PROBE_SHOT'),
    log: () => log,
    stop: () => new Promise(res => { if (p.exitCode !== null) return res(); p.once('exit', res); p.stdin.write('quit\n'); setTimeout(() => p.kill('SIGKILL'), 5000); }),
  };
}

t('E01 window opens, shows Live and the throwaway herdr\'s workspace and a working stub agent', async () => {
  const ws = await h.workspace('electron-test');
  await h.stubAgent(ws.root_pane.pane_id, 'e-agent');
  await h.client.request('pane.report_agent', { pane_id: ws.root_pane.pane_id, source: 'custom:cc-test', agent: 'claude', state: 'working' });
  const r = await smoke(h.socket);
  assert.equal(r.code, 0, r.line);
  assert.match(r.line, /^SMOKE_OK/);
  assert.match(r.line, /title="herdr Command Center"/);
  assert.match(r.line, /live="Live"/);
  assert.match(r.line, /1 workspaces?, 1 tabs?, 1 panes?, 1 agents?/);
});

t('E02 with herdr unreachable the window still opens and says "herdr not reachable" (no crash)', async () => {
  const r = await smoke('/private/tmp/cc-definitely-not-here/herdr.sock');
  assert.equal(r.code, 0, r.line);
  assert.match(r.line, /live="herdr not reachable"/);
});

t('E08 files reach the list through the real window: one by its own path, one copied out of a temporary folder, one saved from bytes; the page shows all three', async () => {
  const r = await smoke(h.socket, '--smoke-attach');
  assert.equal(r.code, 0, r.attach);
  assert.match(r.attach, /^SMOKE_ATTACH_OK /);
  const f = JSON.parse(r.attach.slice('SMOKE_ATTACH_OK '.length));
  assert.equal(f.bridge, 'pathOf,save'); assert.equal(f.keptByPath, true); assert.equal(f.copied, true); assert.equal(f.saved, true); assert.equal(f.chips, 3);
});

// ---- real DOM checks (probe window) ----
let board;   // one probe window shared by E03 to E06, against its own throwaway herdr
let h2, ids = {};
const HOSTILE = {
  ws: '<img src=x onerror="window.__pwned=1;document.title=\'PWNED\'">',
  tab: '<script>window.__pwned=2</script>',
  big: 'W'.repeat(20000),
};
let SHOT;   // set CC_SHOT_DIR to keep the screenshot (otherwise it lives in a scratch dir that is removed afterwards)

t('E03 hostile workspace and tab labels (markup, script tag, 20 000 chars) show as inert text in the real page', async () => {
  h2 = await new IsolatedHerdr().start();
  const a = await h2.workspace(HOSTILE.ws); ids.a = a;
  await h2.client.request('tab.rename', { tab_id: a.tab.tab_id, label: HOSTILE.tab });
  const b = await h2.workspace(HOSTILE.big); ids.b = b;
  const c = await h2.workspace('Plain'); ids.c = c;
  await h2.stubAgent(c.root_pane.pane_id, 'plain-agent');   // herdr only allows [a-z0-9_-] agent names, so that field cannot carry markup
  await h2.client.request('pane.report_agent', { pane_id: c.root_pane.pane_id, source: 'custom:cc-test', agent: 'claude', state: 'blocked' });
  SHOT = path.join(process.env.CC_SHOT_DIR || tmp(), 'board.png');
  board = probe(h2.socket, SHOT);
  const f = await board.ready;
  assert.equal(f.live, 'Live', JSON.stringify(f));
  assert.deepEqual(f.headings.slice().sort(), [HOSTILE.ws, HOSTILE.big, 'Plain'].sort(), 'labels arrive verbatim as text');
  assert.ok(f.allText.includes(HOSTILE.tab), 'tab label shown as text');
  assert.ok(f.allText.includes('plain-agent'), 'agent name shown');
  assert.equal(f.foreign, 0, 'no img, svg, iframe, script, style, link, form or anchor was created from herdr text');
  assert.equal(f.foreignScripts, 0, 'every script is one of the app\'s own files: none inline, none from elsewhere');
  assert.equal(f.scripts, (fs.readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8').match(/<script /g) ?? []).length, 'exactly the scripts index.html lists');
  assert.equal(f.pwned, null, 'no injected handler ran');
  assert.match(f.title, /^(\(\d+ blocked\) )?herdr Command Center$/, 'page title never takes herdr text');
  assert.equal(f.cards, 3);
});

t('E04 renderer is isolated: no Node; the preload gives the page two file functions and nothing else; eval, inline script, external fetch and popups are blocked; own origin works', async () => {
  assert.ok(board, 'E03 must pass first (it opens the window)');
  const r = await board.isolation();
  assert.deepEqual(r, { require: 'undefined', process: 'undefined', electron: 'undefined', ipc: 'undefined', given: 'pathOf,save', eval: 'blocked', inlineScript: 'blocked', external: 'blocked', same: 200, popup: 'denied' });
});

t('E05 the board updates in place with no reload: rename, new workspace with agent, herdr status change', async () => {
  assert.ok(board, 'E03 must pass first (it opens the window)');
  const cl = h2.client;
  await cl.request('workspace.rename', { workspace_id: ids.c.workspace.workspace_id, label: 'Renamed live' });
  const d = await h2.workspace('Added live'); await h2.stubAgent(d.root_pane.pane_id, 'late-agent');
  await cl.request('pane.report_agent', { pane_id: d.root_pane.pane_id, source: 'custom:cc-test', agent: 'claude', state: 'working' });
  const f = await waitFor(async () => { const s = await board.snap(); return s.headings.includes('Renamed live') && s.headings.includes('Added live') && /\(\d+ blocked\)/.test(s.title) ? s : null; }, { timeout: 10000, every: 250, what: 'live rename + new workspace in the page' });
  assert.equal(f.marker, 'loaded-once', 'page was not reloaded (marker set after first load survived)');
  assert.match(f.summary, /4 workspaces?, 4 tabs?, 4 panes?, 2 agents?/);
  await cl.request('pane.report_agent', { pane_id: ids.c.root_pane.pane_id, source: 'custom:cc-test', agent: 'claude', state: 'idle' });
  const g = await waitFor(async () => { const s = await board.snap(); return !/blocked/.test(s.title) ? s : null; }, { timeout: 10000, every: 250, what: 'blocked flag to clear in the title' });
  assert.equal(g.marker, 'loaded-once');
});

t('E06 screenshot of the real window is a real image (not blank) and saved for the report', async () => {
  assert.ok(board, 'E03 must pass first (it opens the window)');
  const s = await board.shot();
  assert.ok(s.bytes > 20000, `PNG is ${s.bytes} bytes: a blank 1280x860 page compresses far smaller`);
  assert.ok(s.width >= 1280 && s.height >= 800, `${s.width}x${s.height} (content area of the 1280x860 window)`);
  assert.ok(fs.statSync(SHOT).size === s.bytes, 'PNG written to disk');
  const head = fs.readFileSync(SHOT).subarray(0, 8); assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

t('E07 herdr stops while the window is open: it flips to "herdr not reachable", keeps the last known board, and the app does not die', async () => {
  assert.ok(board, 'E03 must pass first (it opens the window)');
  await board.snap();
  await h2.stop();   // graceful server.stop + kill: the socket is gone for good
  const f = await waitFor(async () => { const s = await board.snap(); return s.live === 'herdr not reachable' ? s : null; }, { timeout: 15000, every: 300, what: 'page to notice herdr is gone' });
  assert.equal(f.bannerHidden, false, 'a banner explains it');
  assert.match(f.bannerText, /last known state/i);
  assert.ok(f.cards >= 3, 'the old board stays on screen, not blanked');
  assert.equal(f.marker, 'loaded-once');
  await board.stop(); board = null;
  h2 = null;
});
