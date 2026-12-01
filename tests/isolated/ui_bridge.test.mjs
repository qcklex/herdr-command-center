// N5: the real page and the real pill (Chromium, hidden windows) against the real bridge and a throwaway herdr.
// Voice is the helper's stub mode: no microphone, no Speech Recognition, no permission prompt. Windows close themselves.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { IsolatedHerdr, waitFor, sleep } from '../harness/isolated_herdr.mjs';
import { ensureBuilt } from '../harness/cc_listen.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', timeout: 120000 }, fn);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ELECTRON = path.join(ROOT, 'node_modules/.bin/electron');
const PROBE = path.join(ROOT, 'tests/harness/ui_live_probe.mjs');
const scratch = [];
let h, live;

function launch(socket) {
  const dir = fs.mkdtempSync('/private/tmp/cc-ui.'); scratch.push(dir);
  const p = spawn(ELECTRON, [PROBE, `--user-data-dir=${dir}`, '--socket', socket], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', log = ''; const waiting = new Map(); const seen = new Map();
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); log += l + '\n'; const sp = l.indexOf(' '); const tag = l.slice(0, sp); const v = JSON.parse(l.slice(sp + 1)); if (waiting.has(tag)) { const r = waiting.get(tag); waiting.delete(tag); r(v); } else seen.set(tag, v); } });
  p.stderr.on('data', d => { log += d; });
  const next = tag => new Promise((res, rej) => { if (seen.has(tag)) { const v = seen.get(tag); seen.delete(tag); return res(v); } waiting.set(tag, res); setTimeout(() => rej(new Error(`no ${tag} in 40s. Log:\n${log.slice(-800)}`)), 40000); });
  const ask = (cmd, tag) => { const r = next(tag); p.stdin.write(cmd + '\n'); return r; };
  const api = {
    ready: next('LIVE_READY'),
    async ev(win, js) { const r = await ask(`eval ${win} ${js.replace(/\n/g, ' ')}`, 'LIVE_EVAL'); if (!r.ok) throw new Error(r.error); return r.value; },
    stub: text => ask(`stub ${text}`, 'LIVE_STUB'),
    settingsCount: () => ask('settings-count', 'LIVE_SETTINGS'),
    console: () => ask('console', 'LIVE_CONSOLE'),
    log: () => log,
    stop: () => new Promise(res => { if (p.exitCode !== null) return res(); p.once('exit', res); p.stdin.write('quit\n'); setTimeout(() => p.kill('SIGKILL'), 5000); }),
  };
  return api;
}
const until = (win, js, what, timeout = 8000) => waitFor(() => live.ev(win, js), { timeout, every: 100, what });
const q = id => `document.getElementById(${JSON.stringify(id)})`;
const txt = id => live.ev('main', `${q(id)}.textContent`);
const pillState = () => live.ev('pill', `document.querySelector('#slot > *')?.dataset.state ?? null`);

function post(info, p, body) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: info.port, path: p, method: 'POST', headers: { host: `127.0.0.1:${info.port}`, origin: info.origin, 'content-type': 'application/json', cookie: `cc_token_${info.port}=${info.token}` } }, resp => { let s = ''; resp.on('data', d => { s += d; }); resp.on('end', () => res({ status: resp.statusCode, json: JSON.parse(s) })); });
    r.on('error', rej); r.end(JSON.stringify(body));
  });
}
let info;
// Push-to-talk against the stub helper: it says the words one by one (50 ms apart). Wait until the page has all of them, then release.
async function speak(clickJs, text) {
  await live.stub(text);
  await live.ev('main', clickJs);
  await until('main', `${q('heard')}.value === ${JSON.stringify(text)}`, 'all the words', 8000).catch(async e => { throw new Error(`${e.message}; box is ${JSON.stringify(await live.ev('main', q('heard') + '.value'))}, state ${await txt('vword')}`); });
  if (['Listening', 'Hearing you'].includes(await txt('vword'))) await live.ev('main', clickJs.includes('pill') ? `${q('mic')}.click()` : clickJs);
}

before(async () => { if (ON) { await ensureBuilt(); h = await new IsolatedHerdr().start(); await h.workspace('ui-live'); } });
after(async () => { await live?.stop(); if (h) await h.stop(); for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }); });

t('UB01 the page finds the bridge: no "not connected yet" box, mic, Send and the armed switch are on, no console errors from either window', async () => {
  live = launch(h.socket); info = await live.ready;
  assert.equal(await live.ev('main', `${q('cmd-off')}.hidden`), true, 'the "does not have the command parts" box is hidden');
  assert.equal(await live.ev('main', `${q('mic')}.getAttribute('aria-disabled')`), 'false');
  assert.equal(await live.ev('main', `${q('b-submit')}.getAttribute('aria-disabled')`), 'false');
  assert.equal(await live.ev('main', `${q('armed')}.getAttribute('aria-disabled')`), 'false');
  assert.equal(await txt('armed-text'), 'Armed: off');
  assert.equal(await live.ev('main', `${q('lang')}.disabled`), false);
  assert.equal(await txt('sc-key'), 'Option+Space');
  assert.equal(await live.ev('pill', `document.querySelector('#slot > *')?.dataset.state`), 'idle', 'the pill drew itself from the voice frame');
  assert.deepEqual((await live.console()).filter(x => x.level >= 3), [], 'no console errors');
});

t('UB02 mic: listening, heard with a countdown, then sent by the timer; the log row and the pill follow; Ask sends after the short pause', async () => {
  await speak(`${q('mic')}.click()`, 'what is the status of the builder');
  assert.match(await pillState(), /processing|heard/);
  await until('main', `${q('vword')}.textContent === 'Heard'`, 'heard');
  assert.equal(await live.ev('main', q('heard') + '.value'), 'what is the status of the builder');
  assert.equal(await pillState(), 'heard');
  await until('main', `${q('vword')}.textContent === 'Sent'`, 'sent by the timer', 6000);
  await until('main', `document.querySelectorAll('#log li.cmdrow').length >= 1`, 'a log row');
  const row = await live.ev('main', `(() => { const li = document.querySelector('#log li.cmdrow'); return { pill: li.querySelector('.pill').textContent, text: li.querySelector('.cmdrow-text').textContent, voice: !!li.querySelector('.vchip'), steps: li.querySelectorAll('.chain .step').length }; })()`);
  assert.deepEqual(row, { pill: 'Sent', text: 'what is the status of the builder', voice: true, steps: 5 });
  await until('pill', `document.querySelector('#slot > *')?.dataset.state === 'sent' || document.querySelector('#slot > *')?.dataset.state === 'idle'`, 'pill after send');
});

t('UB03 typed text: the same machine. It shows as Heard with a countdown, goes to the log as typed (no Voice chip), and Send now sends at once', async () => {
  await live.ev('main', `(() => { const h = ${q('heard')}; h.value = 'show me the tabs'; h.dispatchEvent(new Event('input')); ${q('b-submit')}.click(); })()`);
  await until('main', `${q('vword')}.textContent === 'Heard'`, 'heard from typed text');
  assert.equal(await pillState(), 'heard');
  await live.ev('main', `${q('b-now')}.click()`);
  await until('main', `${q('vword')}.textContent === 'Sent'`, 'sent now');
  const row = await live.ev('main', `(() => { const li = [...document.querySelectorAll('#log li.cmdrow')].find(x => x.querySelector('.cmdrow-text').textContent === 'show me the tabs'); return li ? { pill: li.querySelector('.pill').textContent, voice: !!li.querySelector('.vchip') } : null; })()`);
  assert.deepEqual(row, { pill: 'Sent', voice: false });
});

t('UB04 a flagged command waits in "Needs your OK" in the page and the pill; Approve and send sends it exactly once', async () => {
  await speak(`${q('mic')}.click()`, 'email the invoice to the client');
  await until('main', `${q('needsok')}.hidden === false`, 'Needs your OK box');
  assert.match(await txt('needsok-list'), /email the invoice to the client/);
  assert.equal(await pillState(), 'needsok', 'the pill names the state needsok');
  assert.ok(await live.ev('main', `document.querySelectorAll('#needsok-list mark').length`) >= 1, 'flagged words are marked (safety.words)');
  await sleep(1800);
  assert.equal(await txt('vword'), 'Needs your OK', 'no timer sends it');
  const flagged = (await live.ev('main', `[...document.querySelectorAll('#log li.cmdrow')].map(li => li.querySelector('.pill').textContent)`));
  assert.ok(flagged.includes('Needs your OK'), `the log row shows it: ${flagged}`);
  await live.ev('main', `[...document.querySelectorAll('#needsok-list button')].find(b => b.textContent === 'Approve and send').click()`);
  await until('main', `${q('needsok')}.hidden === true`, 'box gone after approve');
  await until('main', `[...document.querySelectorAll('#log li.cmdrow')].filter(li => li.querySelector('.cmdrow-text').textContent === 'email the invoice to the client' && li.querySelector('.pill').textContent === 'Sent').length === 1`, 'one Sent row');
});

t('UB05 the pill buttons work on the same bridge: mic from the pill starts a listen the page shows; Cancel from the pill cancels', async () => {
  await live.stub('how many agents are working');
  await live.ev('pill', `document.querySelector('[data-act="mic"]').click()`);
  await until('main', `${q('heard')}.value === 'how many agents are working'`, 'the page shows the words the pill started');
  await live.ev('pill', `document.querySelector('[data-act="mic"]')?.click() ?? 'no mic button: already past listening'`);   // release, unless the helper finished by itself
  await until('pill', `document.querySelector('#slot > *')?.dataset.state === 'heard'`, 'pill heard');
  await live.ev('pill', `document.querySelector('[data-act="cancel"]').click()`);
  await until('main', `${q('vword')}.textContent === 'Cancelled'`, 'cancelled from the pill');
  await sleep(1800);
  assert.equal(await txt('vword'), 'Cancelled', 'nothing was sent');
  // 14 Nov (builder): a command cancelled while only heard was never queued, so the log has no row for it (before: a "Not done" row)
  const row = await live.ev('main', `[...document.querySelectorAll('#log li.cmdrow')].find(li => li.querySelector('.cmdrow-text').textContent === 'how many agents are working')?.querySelector('.pill').textContent ?? null`);
  assert.equal(row, null);
});

t('UB06 the armed switch: off locks drawer controls; on unlocks them for 5:00 with a visible countdown; a real tab rename reaches herdr; it turns off by itself in the bridge (no UI timer needed)', async () => {
  const tile = await live.ev('main', `(() => { const b = document.querySelector('#spaces article [data-tab], #spaces article button, #spaces article'); return !!b; })()`);
  assert.ok(tile);
  await live.ev('main', `(() => { const el = document.querySelector('#spaces [data-tab]') || document.querySelector('#spaces article .tab, #spaces article li, #spaces article [role="button"], #spaces article button'); (el || document.querySelector('#spaces article')).click(); })()`);
  await until('main', `${q('drawer')}.hidden === false`, 'drawer open');
  assert.equal(await live.ev('main', `${q('rn-tab')}.closest('div,section,form,li') && [...document.querySelectorAll('[data-need="tab.rename"]')].every(b => b.getAttribute('aria-disabled') === 'true')`), true, 'locked while disarmed');
  await live.ev('main', `${q('armed')}.click()`);
  await until('main', `${q('armed')}.getAttribute('aria-checked') === 'true'`, 'armed');
  assert.match(await txt('armed-text'), /^Armed: [45]:\d\d left$/);
  assert.equal(await live.ev('main', `[...document.querySelectorAll('[data-need="tab.rename"]')].every(b => b.getAttribute('aria-disabled') === 'false')`), true, 'unlocked');
  await live.ev('main', `(() => { ${q('rn-tab')}.value = 'Renamed by the page'; document.querySelector('[data-do="rename-tab"]').click(); })()`);
  await until('main', `${q('dr-msg')}.textContent === 'Done.'`, 'action done');
  await waitFor(async () => (await h.client.request('tab.list', {})).tabs?.some(x => x.label === 'Renamed by the page'), { what: 'herdr has the new label', timeout: 5000 });
  const a = (await post(info, '/api/armed', { armed: false })).json.armed; assert.equal(a.armed, false);
  await until('main', `${q('armed')}.getAttribute('aria-checked') === 'false'`, 'page follows the armed frame');
  assert.equal(await live.ev('main', `[...document.querySelectorAll('[data-need="tab.rename"]')].every(b => b.getAttribute('aria-disabled') === 'true')`), true, 'locked again');
});

t('UB07 closing a tab: describe, typed confirm, run; the page asks for the id and herdr loses the tab only after it', async () => {
  const w2 = await h.workspace('to-close');
  await waitFor(() => live.ev('main', `[...document.querySelectorAll('#spaces h2, #spaces h3')].some(e => e.textContent === 'to-close')`), { what: 'page lists the new workspace' });
  await post(info, '/api/armed', { armed: true });
  await until('main', `${q('armed')}.getAttribute('aria-checked') === 'true'`, 'armed');
  await live.ev('main', `${q('dr-close')}.click()`);
  await live.ev('main', `document.querySelector('li.tab[data-tab=${JSON.stringify(w2.tab.tab_id)}]').click()`);
  await until('main', `${q('drawer')}.hidden === false && ${q('dr-sub')}.textContent.includes(${JSON.stringify(w2.tab.tab_id)})`, 'drawer for the new tab');
  await live.ev('main', `document.querySelector('[data-do="close-tab"]').click()`);
  await until('main', `${q('confirm')}.hidden === false`, 'confirm box (describe worked)');
  assert.match(await txt('confirm-detail'), /\S/);
  const before = (await h.client.request('tab.list', {})).tabs.length;
  assert.equal(await live.ev('main', `${q('confirm-yes')}.getAttribute('aria-disabled')`), 'true', 'disabled until the id is typed');
  await live.ev('main', `(() => { ${q('typed')}.value = ${JSON.stringify(w2.tab.tab_id)}; ${q('typed')}.dispatchEvent(new Event('input')); })()`);
  assert.equal((await h.client.request('tab.list', {})).tabs.length, before, 'nothing closed yet');
  await live.ev('main', `${q('confirm-yes')}.click()`);
  await until('main', `${q('confirm-foreign')}.hidden === false`, 'the page asks again: this tab was not made by the app').catch(async e => { throw new Error(`${e.message}; page says ${JSON.stringify(await txt('dr-msg'))}`); });
  assert.equal((await h.client.request('tab.list', {})).tabs.length, before, 'still nothing closed');
  await live.ev('main', `${q('confirm-yes')}.click()`);
  await until('main', `${q('dr-msg')}.textContent === 'Done.'`, 'closed');
  await waitFor(async () => !(await h.client.request('tab.list', {})).tabs.some(x => x.tab_id === w2.tab.tab_id), { what: 'herdr closed it', timeout: 5000 });
  await post(info, '/api/armed', { armed: false });
});

t('UB08 settings: language and on-device change reach the bridge and come back to the page; the page cannot open System Settings from a bridge that is not in the app', async () => {
  await live.ev('main', `(() => { const l = ${q('lang')}; l.value = l.options[1].value; l.dispatchEvent(new Event('change')); })()`);
  const lang = await live.ev('main', `${q('lang')}.value`);
  await sleep(500);
  const f = (await new Promise(res => http.get({ host: '127.0.0.1', port: info.port, path: '/api/features', headers: { cookie: `cc_token_${info.port}=${info.token}` } }, r => { let s = ''; r.on('data', d => { s += d; }); r.on('end', () => res(JSON.parse(s))); }))).voiceSettings;
  assert.equal(f.language, lang);
  await live.ev('main', `${q('ondevice')}.click()`);
  await sleep(500);
  assert.equal(await live.ev('main', `${q('ondevice')}.getAttribute('aria-checked')`), 'false');
  const r = await post(info, '/api/voice/act', { act: 'settings' }); assert.equal(r.status, 200); assert.equal(await live.settingsCount(), 1);
});

t('UB09 after all of that, neither window logged a console error or warning (no stray 404s, no CSP violation, no unhandled error)', async () => {
  const logs = await live.console();
  assert.deepEqual(logs, [], JSON.stringify(logs, null, 1));
});
