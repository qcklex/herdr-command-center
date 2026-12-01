// Files dropped on the command box: the list (core/attachments.mjs), the bridge endpoints, the words the Spaces Orchestrator gets, and the page (ui/attach.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createAttachments, cleanFiles, safeName, AttachError, LIMITS } from '../../core/attachments.mjs';
import { createDispatcher } from '../../core/dispatcher.mjs';
import { createCommandStore } from '../../core/commands.mjs';
import { createBridge } from '../../core/server.mjs';
import { fixtureModel } from '../fixtures/model_fixture.mjs';
import { boot, BOARD, CONN, read } from './ui_fakedom.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const scratch = t => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cc-attach-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const rejectsWith = (p, code) => assert.rejects(p, e => e instanceof AttachError && e.code === code);

test('AT01 a file outside the temporary folders is passed on by its own path, not copied; the same file twice is one item', async t => {
  const d = scratch(t), keep = path.join(d, 'keep'), file = path.join(d, 'docs', 'plan.pdf');
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, 'abc');
  const a = createAttachments({ dir: keep, tempRoots: [] });
  const item = await a.addPath(file);
  assert.deepEqual({ name: item.name, path: item.path, size: item.size, kind: item.kind }, { name: 'plan.pdf', path: file, size: 3, kind: 'file' });
  assert.equal((await a.addPath(file)).id, item.id); assert.equal(a.list().length, 1);
  assert.equal(fs.existsSync(keep), false, 'nothing was copied');
  assert.equal((await a.addPath(path.dirname(file))).kind, 'folder');
});

test('AT02 a dragged screenshot sits in a temporary folder that macOS empties: the app keeps its own copy and passes that path on', async t => {
  const d = scratch(t), keep = path.join(d, 'keep'), tmp = path.join(d, 'T', 'NSIRD_screencaptureui_x'), shot = path.join(tmp, 'Screenshot 2026-11-15 at 10.00.00.png');
  fs.mkdirSync(tmp, { recursive: true }); fs.writeFileSync(shot, 'PNGDATA');
  const a = createAttachments({ dir: keep, tempRoots: [path.join(d, 'T')] });
  const item = await a.addPath(shot);
  assert.equal(path.dirname(item.path), keep); assert.match(item.name, /Screenshot 2026-11-15 at 10\.00\.00\.png$/); assert.equal(item.kind, 'image');
  fs.rmSync(tmp, { recursive: true });
  assert.equal(fs.readFileSync(item.path, 'utf8'), 'PNGDATA', 'the copy outlives the original');
  assert.equal(fs.statSync(item.path).mode & 0o777, 0o600);
});

test('AT03 what cannot be passed on is refused with a reason: no path, a relative path, control characters, a missing file, an eleventh file', async t => {
  const d = scratch(t); const a = createAttachments({ dir: path.join(d, 'keep'), tempRoots: [] });
  for (const bad of [undefined, 7, '', 'relative/file.txt', '/x/' + 'a'.repeat(LIMITS.path), '/x/new\nline.txt', '/x/rtl‮.txt']) await rejectsWith(a.addPath(bad), 'bad_path');
  await rejectsWith(a.addPath(path.join(d, 'gone.txt')), 'not_found');
  for (let i = 0; i < LIMITS.files; i++) { const f = path.join(d, `f${i}.txt`); fs.writeFileSync(f, 'x'); await a.addPath(f); }
  fs.writeFileSync(path.join(d, 'extra.txt'), 'x');
  await rejectsWith(a.addPath(path.join(d, 'extra.txt')), 'too_many');
  await rejectsWith(a.addBytes('x.png', new Uint8Array([1])), 'too_many');
  assert.equal(a.list().length, LIMITS.files);
});

test('AT04 a pasted image has no path: its bytes are saved under a safe name; take() hands the files over once and empties the list', async t => {
  const d = scratch(t), keep = path.join(d, 'keep'); const a = createAttachments({ dir: keep, tempRoots: [] });
  const seen = []; a.subscribe(items => seen.push(items.length));
  const item = await a.addBytes('../../etc/pass:wd\u0000.png', new Uint8Array([1, 2, 3]).buffer);
  assert.equal(path.dirname(item.path), keep); assert.doesNotMatch(path.basename(item.path), /[/:\u0000]|\.\./); assert.equal(item.size, 3);
  await rejectsWith(a.addBytes('empty.png', new ArrayBuffer(0)), 'bad_file');
  await rejectsWith(a.addBytes('x', 'not bytes'), 'bad_file');
  assert.equal(safeName(''), 'file'); assert.equal(safeName('a'.repeat(300) + '.png').length, LIMITS.name);
  const taken = a.take();
  assert.equal(taken.length, 1); assert.deepEqual(a.list(), []); assert.deepEqual(a.take(), []);
  assert.deepEqual(seen, [1, 0]);
  assert.equal(a.remove('nope'), false);
});

test('AT05 prune removes only this app\'s own copies older than the limit, and never a file that is still attached', async t => {
  const d = scratch(t), keep = path.join(d, 'keep'); let now = Date.UTC(2026, 10, 15);
  const a = createAttachments({ dir: keep, tempRoots: [], now: () => now });
  const old = await a.addBytes('old.png', new Uint8Array([1])), held = await a.addBytes('held.png', new Uint8Array([1]));
  a.remove(old.id);
  const past = new Date(now - (LIMITS.keepDays + 1) * 86400000);
  fs.utimesSync(old.path, past, past); fs.utimesSync(held.path, past, past);
  fs.writeFileSync(path.join(keep, 'fresh.png'), 'x');
  assert.equal(await a.prune(), 1);
  assert.equal(fs.existsSync(old.path), false); assert.equal(fs.existsSync(held.path), true); assert.equal(fs.existsSync(path.join(keep, 'fresh.png')), true);
  assert.equal(await createAttachments({ dir: path.join(d, 'never') }).prune(), 0);
});

test('AT06 cleanFiles keeps only absolute paths without control characters, at most ten', () => {
  assert.deepEqual(cleanFiles([{ name: 'a.png', path: '/x/a.png' }, { path: 'rel.png' }, { path: '/x/b\n.png' }, null, { name: 'evil‮', path: '/x/c.txt' }]), [{ name: 'a.png', path: '/x/a.png' }, { name: 'c.txt', path: '/x/c.txt' }]);
  assert.equal(cleanFiles(Array.from({ length: 30 }, (_, i) => ({ path: `/x/${i}` }))).length, LIMITS.files);
  assert.deepEqual(cleanFiles('no'), []);
});

class HerdrError extends Error { constructor(code, message) { super(message); this.code = code; } }
function rig({ understanding = true } = {}) {
  const model = fixtureModel(); const panes = new Map(); const calls = [];
  for (const w of model.workspaces) for (const t of w.tabs) for (const p of t.panes) if (p.agent) panes.set(p.id, { id: p.id, name: p.name, text: ['$ claude'] });
  const find = x => [...panes.values()].find(p => p.id === x || p.name === x);
  const client = { async request(method, params) {
    calls.push({ method, params }); const p = find(params?.target);
    if (!p) throw new HerdrError('agent_not_found', 'no agent');
    if (method === 'agent.get') return { agent: { name: p.name, pane_id: p.id, agent_status: 'idle' } };
    if (method === 'agent.read') return { read: { pane_id: p.id, text: p.text.join('\n') } };
    if (method === 'agent.prompt') { p.text.push(params.text, 'ok'); return { agent: { name: p.name, pane_id: p.id } }; }
    throw new HerdrError('unknown_method', method);
  } };
  const commands = createCommandStore(); let now = 1_700_000_000_000;
  const d = createDispatcher({ client, getModel: () => model, commands, clock: { now: () => now }, sleep: async ms => { now += ms; }, pollMs: 100, seenGraceMs: 1000, askWaitMs: 10_000, doFollowMs: 30_000, secretary: { target: 'w3:p1' }, understanding });
  const send = async cmd => { await d.send({ kind: 'do', via: 'typed', safety: { categories: [], explain: '' }, edited: false, ...cmd }); await d.idle(); return commands.get(cmd.id); };
  return { send, prompts: () => calls.filter(c => c.method === 'agent.prompt').map(c => c.params), commands };
}

test('AT07 the Spaces Orchestrator is told the exact paths, quoted, and to hand them to the agent that gets the task; the log keeps the files', async () => {
  const r = rig();
  const row = await r.send({ id: 1, text: 'why is this page broken', files: [{ name: 'shot.png', path: '/Users/a/Desktop/Screenshot 1.png' }, { name: 'log.txt', path: '/Users/a/say "hi".txt' }] });
  const [p] = r.prompts();
  assert.equal(p.target, 'w3:p1');
  assert.match(p.text, /the user attached 2 files\. Give these exact paths to the agent that gets the task, so it can open them: "\/Users\/a\/Desktop\/Screenshot 1\.png", "\/Users\/a\/say \\"hi\\"\.txt"\./);
  assert.match(p.text, /"why is this page broken"/);
  assert.doesNotMatch(p.text, /\n/);
  assert.deepEqual(row.files, [{ name: 'shot.png', path: '/Users/a/Desktop/Screenshot 1.png' }, { name: 'log.txt', path: '/Users/a/say "hi".txt' }]);
});

test('AT08 no files: the envelope is word for word what it was; one file reads in the singular; a path with a line break never reaches an agent', async () => {
  const r = rig();
  await r.send({ id: 1, text: 'status of the builder' });
  await r.send({ id: 2, text: 'look at this', files: [{ name: 'a.png', path: '/x/a.png' }] });
  const row = await r.send({ id: 3, text: 'and this', files: [{ name: 'b', path: '/x/b\nrm -rf.png' }] });
  const [none, one, bad] = r.prompts().map(p => p.text);
  assert.doesNotMatch(none, /attached/);
  assert.match(one, /the user attached a file\. Give this exact path to the agent that gets the task, so it can open it: "\/x\/a\.png"\./);
  assert.doesNotMatch(bad, /attached|rm -rf/); assert.equal(row.files, undefined);
});

test('AT09 without the understanding layer the paths still travel with the words', async () => {
  const r = rig({ understanding: false });
  await r.send({ id: 1, text: 'builder: check this', target: { scope: 'pane', pane_id: 'w2:p2' }, files: [{ name: 'a.png', path: '/x/a.png' }] });
  assert.match(r.prompts()[0].text, /^builder: check this the user attached a file\..*"\/x\/a\.png"\.$/);
});

class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
async function bridge(t, attachments) {
  const b = await createBridge({ state: new FakeState(), uiDir: path.join(root, 'ui'), session: 'at', heartbeatMs: 50, ...(attachments && { attachments }) });
  t.after(() => b.close());
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, agent: false, headers: { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' && { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' }) } }, resp => {
      let s = ''; resp.setEncoding('utf8'); resp.on('data', x => { s += x; }); resp.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* plain */ } res({ status: resp.statusCode, json: j, text: s }); });
    });
    r.on('error', rej); if (body !== undefined) r.write(JSON.stringify(body)); r.end();
  });
  const events = (want, limitMs = 5000) => new Promise(res => {
    let s = ''; const end = () => { clearTimeout(timer); r.destroy(); res(s); };
    const r = http.get({ host: '127.0.0.1', port: b.port, path: '/events', headers: { cookie } }, resp => { resp.setEncoding('utf8'); resp.on('data', x => { s += x; if (s.split('\n\n').slice(0, -1).filter(f => f.startsWith('event: attachments')).length >= want) end(); }); });
    r.on('error', () => {}); const timer = setTimeout(end, limitMs);
  });
  return { b, call, events };
}

test('AT10 the bridge: add by path, list, remove, clear; refusals name the field; every change reaches the page as an event', async t => {
  const d = scratch(t), file = path.join(d, 'a.png'); fs.writeFileSync(file, 'x');
  const a = createAttachments({ dir: path.join(d, 'keep'), tempRoots: [] });
  const s = await bridge(t, a);
  assert.equal((await s.call('GET', '/api/features')).json.features.attachments, true);
  assert.deepEqual((await s.call('GET', '/api/attachments')).json, { ok: true, enabled: true, max: LIMITS.files, items: [] });
  const stream = s.events(5);
  const add = await s.call('POST', '/api/attachments', { act: 'add', path: file });
  assert.equal(add.status, 200); assert.equal(add.json.item.path, file); assert.equal(add.json.items.length, 1);
  let r = await s.call('POST', '/api/attachments', { act: 'add', path: 'relative.png' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'path');
  r = await s.call('POST', '/api/attachments', { act: 'add', path: path.join(d, 'gone.png') }); assert.equal(r.status, 409); assert.match(r.json.error.message, /not there any more/);
  r = await s.call('POST', '/api/attachments', { act: 'what' }); assert.equal(r.status, 400); assert.equal(r.json.error.field, 'act');
  r = await s.call('POST', '/api/attachments', { act: 'remove', id: 'nope' }); assert.equal(r.status, 409);
  r = await s.call('POST', '/api/attachments', { act: 'remove', id: add.json.item.id }); assert.deepEqual(r.json.items, []);
  await s.call('POST', '/api/attachments', { act: 'add', path: file });
  assert.deepEqual((await s.call('POST', '/api/attachments', { act: 'clear' })).json.items, []);
  const frames = (await stream).split('\n\n').filter(f => f.startsWith('event: attachments')).map(f => JSON.parse(/data: (.*)/.exec(f)[1]).items.length);
  assert.deepEqual(frames, [0, 1, 0, 1, 0]);
  assert.equal((await s.call('GET', '/attach.js')).status, 200);
});

test('AT11 a build without the list: the feature is off, reads say so, writes answer 501', async t => {
  const s = await bridge(t, null);
  assert.equal((await s.call('GET', '/api/features')).json.features.attachments, false);
  assert.deepEqual((await s.call('GET', '/api/attachments')).json, { ok: true, enabled: false, max: 0, items: [] });
  assert.equal((await s.call('POST', '/api/attachments', { act: 'clear' })).status, 501);
});

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, attachments: true }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, shortcut: 'Option+Space' } };
async function page({ ccFiles, items = [] } = {}) {
  const list = [...items];
  const info = () => ({ ok: true, enabled: true, max: 10, items: list });
  const t = boot({ route: (m, p, b) => {
    if (p === '/api/features') return { json: FEATURES };
    if (p === '/api/attachments' && m === 'GET') return { json: info() };
    if (p === '/api/attachments' && b.act === 'add') { if (b.path.endsWith('gone.png')) return { status: 409, json: { ok: false, error: { code: 'wrong_state', message: 'That file is not there any more.' } } }; list.push({ id: 'i' + list.length, name: b.path.split('/').pop(), path: b.path, size: 2048, kind: 'image' }); return { json: info() }; }
    if (p === '/api/attachments' && b.act === 'remove') { list.splice(list.findIndex(i => i.id === b.id), 1); return { json: info() }; }
    return null;
  }, ctxExtra: { window: { ccFiles } } });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 });
  vm.runInContext(read('attach.js'), t.ctx, { filename: 'ui/attach.js' });
  await t.settle();
  return { t, list };
}
const drop = (t, files, types = ['Files']) => t.doc.fire('drop', { dataTransfer: { types, files } });

test('AT12 dropping files anywhere on the window attaches them by their path and shows each with a Remove button', async () => {
  const saved = [];
  const { t } = await page({ ccFiles: { pathOf: f => f.path || '', save: async (name, bytes) => { saved.push([name, bytes.byteLength]); return { ok: true }; } } });
  assert.equal(t.$('attach').hidden, false); assert.equal(t.$('attach-list').hidden, true);
  await t.doc.fire('dragenter', { dataTransfer: { types: ['Files'] } });
  assert.ok(t.$('command').classList.contains('dropping'));
  await drop(t, [{ name: 'a.png', path: '/Users/a/a.png' }, { name: 'pasted.png', path: '', arrayBuffer: async () => new ArrayBuffer(5) }]); await t.settle();
  assert.equal(t.$('command').classList.contains('dropping'), false);
  const adds = t.calls.filter(c => c.method === 'POST' && c.path === '/api/attachments');
  assert.deepEqual(adds.map(c => c.body), [{ act: 'add', path: '/Users/a/a.png' }]);
  assert.deepEqual(saved, [['pasted.png', 5]], 'a file without a path goes to the app as bytes');
  const li = t.$('attach-list').children;
  assert.equal(li.length, 1); assert.match(li[0].textContent, /Image.*a\.png.*2 KB.*Remove/); assert.equal(li[0].title, '/Users/a/a.png');
  await li[0].find(n => n.tagName === 'BUTTON').fire('click'); await t.settle();
  assert.equal(t.$('attach-list').children.length, 0); assert.equal(t.$('attach-list').hidden, true);
  assert.deepEqual(t.consoleErrors, []);
});

test('AT13 a drag that carries no files is left alone; a file that cannot be attached says why; an event from the app repaints the list', async () => {
  const { t } = await page({ ccFiles: { pathOf: f => f.path, save: async () => ({ ok: false, message: 'could not be saved.' }) } });
  let prevented = 0;
  await t.doc.fire('drop', { dataTransfer: { types: ['text/plain'], files: [] }, preventDefault() { prevented++; } });
  assert.equal(prevented, 0); assert.equal(t.calls.filter(c => c.method === 'POST').length, 0);
  await drop(t, [{ name: 'gone.png', path: '/x/gone.png' }]); await t.settle();
  assert.equal(t.$('attach-msg').hidden, false); assert.match(t.$('attach-msg').textContent, /gone\.png: That file is not there any more\./);
  t.es().send('attachments', { ok: true, enabled: true, max: 10, items: [{ id: 'z', name: 'from-app.pdf', path: '/x/from-app.pdf', size: 10, kind: 'file' }] });
  assert.match(t.$('attach-list').textContent, /from-app\.pdf/);
  t.es().send('attachments', { ok: true, enabled: true, max: 10, items: [] });
  assert.equal(t.$('attach-list').children.length, 0, 'the list empties when the files leave with a command');
});

test('AT14 in a plain browser tab there is no way to learn a file\'s path: the page says so and sends nothing; pasting an image into the box attaches it', async () => {
  const web = await page({});
  await drop(web.t, [{ name: 'a.png' }]); await web.t.settle();
  assert.match(web.t.$('attach-msg').textContent, /works in the Command Center app window/);
  assert.equal(web.t.calls.filter(c => c.method === 'POST').length, 0);
  const saved = [];
  const { t } = await page({ ccFiles: { pathOf: () => '', save: async name => { saved.push(name); return { ok: true }; } } });
  let prevented = 0;
  await t.$('heard').fire('paste', { clipboardData: { files: [{ name: 'image.png', arrayBuffer: async () => new ArrayBuffer(3) }] }, preventDefault() { prevented++; } }); await t.settle();
  assert.deepEqual(saved, ['image.png']); assert.equal(prevented, 1);
  await t.$('heard').fire('paste', { clipboardData: { files: [] }, preventDefault() { prevented++; } });
  assert.equal(prevented, 1, 'pasting text is not touched');
});

test('AT15 a sent command shows what went with it; the app window loads the preload that reads paths; the map orb is a status light, not a second mic switch', async () => {
  const t = boot({ route: (m, p) => (p === '/api/features' ? { json: FEATURES } : p.startsWith('/api/commands') ? { json: { ok: true, commands: [] } } : null) });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  t.es().send('command', { type: 'upsert', command: { id: 3, text: 'look', via: 'typed', kind: 'do', status: 'sent', createdAt: 1, steps: [], files: [{ name: 'shot.png', path: '/x/shot.png' }, { name: 7 }] } });
  assert.match(t.$('log').textContent, /Attached: shot\.png/); assert.doesNotMatch(t.$('log').textContent, /\/x\/shot\.png/);
  const main = fs.readFileSync(path.join(root, 'electron/main.mjs'), 'utf8'), pre = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8'), map = read('map.js');
  assert.match(main, /sandbox: true, webSecurity: true, preload: fileURLToPath\(new URL\('\.\/preload\.cjs', import\.meta\.url\)\)/);
  assert.match(main, /e\.sender !== win\.webContents \|\| !sameOrigin\(e\.senderFrame\?\.url/);
  assert.match(pre, /webUtils\.getPathForFile/); assert.doesNotMatch(pre, /require\('(?!electron')/);
  assert.equal((pre.match(/ipcRenderer\.\w+\(/g) || []).length, 1, 'the page can ask the app for one thing only');
  assert.doesNotMatch(map, /map-orbbtn|click to talk|act: 'mic'/);
});
