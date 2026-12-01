// The project panel (latest render, running apps, what to test) and the button tooltips.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseBrief, projectRoots, createPreview, LIMITS } from '../../core/preview.mjs';
import { createBridge } from '../../core/server.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const uiDir = path.join(root, 'ui');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(6000, 7)]);

function home(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pv.')));
  for (const [rel, data, mtime] of files) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); if (mtime) fs.utimesSync(p, mtime, mtime); }
  return dir;
}
const model = (h, cwds) => ({ workspaces: [{ id: 'w1', label: 'Acme', status: 'idle', tabs: [
  { id: 'w1:t1', label: 'Storefront', status: 'idle', panes: cwds.map((c, i) => ({ id: `w1:p${i + 1}`, agent: 'claude', name: `da-${i}`, cwd: c })) },
  { id: 'w1:t2', label: 'Main', status: 'idle', panes: [{ id: 'w1:p9', agent: 'claude', name: 'claude', cwd: h }] },
] }] });

test('PV01 parseBrief: the title and the first list lines as plain text; code fences and links cleaned', () => {
  const r = parseBrief(['# Build: **recipe** ui', 'intro', '```', '- not me', '```', '- [ ] Close button [docs](http://x.test) works', '1. Servings stepper 1-12', '- ab', '* Sticky <b>tabs</b>'].join('\n'));
  assert.equal(r.title, 'Build: recipe ui'); assert.deepEqual(r.items, ['Close button docs works', 'Servings stepper 1-12', 'Sticky <b>tabs</b>']);
  assert.deepEqual(parseBrief(null), { title: '', items: [] }); assert.ok(parseBrief('- x\n'.repeat(100)).items.length <= LIMITS.items);
});

test('PV02 projectRoots: real project folders only; not the home folder, a top-level folder, Library or the Trash; inner folders are covered by the outer one', () => {
  const h = home([['Desktop/proj/a/x.txt', 'x'], ['Desktop/proj/a/sub/y.txt', 'y'], ['Library/Caches/z/q', 'q'], ['Desktop/.Trash/t/f', 'f'], ['work/app/f', 'f']]);
  try {
    const got = projectRoots([h, path.join(h, 'Desktop'), path.join(h, 'Library/Caches/z'), path.join(h, 'Desktop/.Trash/t'), path.join(h, 'Desktop/proj/a/sub'), path.join(h, 'Desktop/proj/a'), path.join(h, 'work/app'), '/etc', '/', 'relative', null, 42, path.join(h, 'nope')], { home: h });
    assert.deepEqual(got.sort(), [path.join(h, 'Desktop/proj/a'), path.join(h, 'work/app')].sort());
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('PV03 a tab: newest screenshot (also from the screenshots folder beside the worktree), no icons or build output, live apps from the project folder only, the newest brief', async () => {
  const old = new Date('2026-10-01'), mid = new Date('2026-10-25'), fresh = new Date('2026-11-14');
  const h = home([
    ['t/rec/screenshots/qa-top-light.png', PNG, mid], ['t/rec/screenshots/older.png', PNG, old],
    ['t/rec/worktree/web/dist/brands/logo.png', PNG, fresh], ['t/rec/worktree/web/public/favicon.png', PNG, fresh], ['t/rec/worktree/web/node_modules/x/shot.png', PNG, fresh], ['t/rec/worktree/web/src/tiny-screenshot.png', Buffer.alloc(100, 1), fresh],
    ['t/rec/brief.md', '# Fix the stepper\n- Stepper stops at 12\n- Close focuses first', mid], ['t/rec/build.md', '# Build report\n- done', fresh], ['t/other/brief.md', '# Not mine\n- no', fresh],
    ['Desktop/Main/x.txt', 'x'],
  ]);
  const web = path.join(h, 't/rec/worktree/web');
  const listServers = async () => [{ port: 5173, pid: 1, command: 'node', cwd: web }, { port: 5174, pid: 2, command: '2.1.323', cwd: web }, { port: 5175, pid: 3, command: 'node', cwd: path.join(h, 't/other') }, { port: 5176, pid: 4, command: 'node', cwd: web }, { port: 9999, pid: 5, command: 'node', cwd: web }];
  const probe = async port => (port === 5176 ? { http: true, status: 404 } : port === 5173 ? { http: true, status: 200, title: 'Recipes', frameable: true } : { http: true, status: 200, title: 'self', frameable: true });
  try {
    const pv = createPreview({ getModel: () => model(h, [path.join(h, 't/rec'), web]), home: h, listServers, probe, selfPorts: () => [9999] });
    const t = await pv.tab('w1:t1');
    assert.equal(t.ok, true); assert.equal(t.hasProject, true); assert.equal(t.tab.label, 'Storefront'); assert.equal(t.space.label, 'Acme');
    assert.equal(t.render.name, 'qa-top-light.png'); assert.match(t.render.url, /^\/api\/preview\/image\?tab_id=w1%3At1&v=\d+$/);
    assert.deepEqual(t.apps.map(a => [a.port, a.title]), [[5173, 'Recipes']]);        // helper process, other project, error page and the app's own port are left out
    assert.equal(t.brief.title, 'Fix the stepper'); assert.deepEqual(t.brief.items, ['Stepper stops at 12', 'Close focuses first']); assert.match(t.brief.file, /^~\/t\/rec\/brief\.md$/);
    assert.ok(t.folders.every(f => f.startsWith('~/')));
    const img = await pv.image('w1:t1'); assert.equal(img.type, 'image/png'); assert.ok(img.file.endsWith('qa-top-light.png'));
    const home2 = await pv.tab('w1:t2'); assert.equal(home2.hasProject, false); assert.match(home2.note, /home folder/); assert.equal(await pv.image('w1:t2'), null);
    assert.equal((await pv.tab('w9:t9')).ok, false); assert.equal(await pv.image('w9:t9'), null);
    const sp = await pv.space('w1'); assert.equal(sp.kind, 'space'); assert.equal(sp.space.tabs, 2); assert.equal(sp.tabs[0].hasProject, true); assert.equal(sp.tabs[0].apps, 1); assert.equal(sp.tabs[0].render.name, 'qa-top-light.png'); assert.equal(sp.tabs[1].hasProject, false);
    assert.equal((await pv.space('w9')).ok, false);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('PV04 a symlink to a picture outside the project is never shown; a vanished project gives no image', async () => {
  const out = home([['secret.png', PNG, new Date('2026-12-01')]]); const h = home([['proj/a.txt', 'x']]);
  try {
    fs.symlinkSync(path.join(out, 'secret.png'), path.join(h, 'proj/screenshot-secret.png'));
    const pv = createPreview({ getModel: () => model(h, [path.join(h, 'proj')]), home: h, listServers: async () => [], probe: async () => ({ http: false }) });
    assert.equal((await pv.tab('w1:t1')).render, null); assert.equal(await pv.image('w1:t1'), null);
  } finally { fs.rmSync(h, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
});

class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
async function withApi(opts, fn) {
  const b = await createBridge({ state: new FakeState(), uiDir, session: 'api', heartbeatMs: 50, voiceIntervalMs: 0, ...opts }); const cookie = `cc_token_${b.port}=${b.token}`;
  const get = p => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method: 'GET', agent: false, headers: { host: `127.0.0.1:${b.port}`, cookie } }, resp => { const c = []; resp.on('data', d => c.push(d)); resp.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } res({ status: resp.statusCode, headers: resp.headers, buf, json }); }); }); r.on('error', rej); r.end(); });
  try { await fn(get); } finally { await b.close(); }
}

test('PV05 routes: /api/preview asks for exactly one valid id; an off build says so; the image route serves only the tab\'s own newest picture with a locked-down policy', async () => {
  const h = home([['proj/screenshots/a.png', PNG, new Date('2026-11-01')]]);
  try {
    const pv = createPreview({ getModel: () => model(h, [path.join(h, 'proj')]), home: h, listServers: async () => [], probe: async () => ({ http: false }) });
    await withApi({ preview: pv }, async get => {
      assert.equal((await get('/api/features')).json.features.projectPanel, true);
      const t = await get('/api/preview?tab_id=' + encodeURIComponent('w1:t1')); assert.equal(t.status, 200); assert.equal(t.json.hasProject, true); assert.ok(t.json.render);
      assert.equal((await get('/api/preview?space_id=w1')).json.kind, 'space');
      for (const q of ['', '?tab_id=w1:t1&space_id=w1', '?tab_id=../../etc', '?tab_id=' + encodeURIComponent('w1:t1;x'), '?space_id=' + encodeURIComponent('bad id')]) assert.equal((await get('/api/preview' + q)).status, 400, q);
      const img = await get(t.json.render.url); assert.equal(img.status, 200); assert.equal(img.headers['content-type'], 'image/png'); assert.deepEqual(img.buf, PNG);
      assert.match(img.headers['content-security-policy'], /default-src 'none'/); assert.equal(img.headers['x-content-type-options'], 'nosniff');
      for (const q of ['', '?tab_id=w9:t9', '?tab_id=../x', '?tab_id=w1:t1&path=/etc/passwd']) { const r = await get('/api/preview/image' + q); assert.ok(q.includes('path=') ? r.status === 200 : r.status === 404, q); if (q.includes('path=')) assert.deepEqual(r.buf, PNG, 'a path from the page is ignored'); }
      const page = await get('/'); assert.match(page.headers['content-security-policy'], /frame-src http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
    });
    await withApi({}, async get => { assert.equal((await get('/api/features')).json.features.projectPanel, false); assert.equal((await get('/api/preview?tab_id=w1:t1')).json.enabled, false); assert.equal((await get('/api/preview/image?tab_id=w1:t1')).status, 404); });
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('PV06 the page: the panel shell, plain text only, the live app is a sandboxed frame on 127.0.0.1 with a numeric port, tab and space clicks select', () => {
  const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(uiDir, 'preview.js'), 'utf8'), app = fs.readFileSync(path.join(uiDir, 'app.js'), 'utf8'), sel = fs.readFileSync(path.join(uiDir, 'selection.js'), 'utf8');
  assert.match(html, /<aside class="pview panel" id="pview"/); assert.match(html, /<script src="\/preview\.js"><\/script>/);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(js));
  assert.match(js, /setAttribute\('sandbox', 'allow-scripts allow-same-origin allow-forms'\)/); assert.match(js, /f\.src = 'http:\/\/127\.0\.0\.1:' \+ Number\(a\.port\) \+ '\/'/);
  assert.ok(!/allow-top-navigation|allow-popups/.test(js));
  assert.match(js, /\/\^\\\/api\\\/preview\\\/image/);
  assert.match(app, /dashSelect\(\{ kind: 'Tab'/); assert.match(app, /dashSelect\(\{ kind: 'Space'/); assert.match(app, /root\.dataset\.ws = ws\.id/);
  assert.match(sel, /cc-dash-select/);
});

test('TP01 tooltips: every static button has words (own tip, title, id or label); plain text; Escape and leaving hide it; disabled buttons say so', () => {
  const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(uiDir, 'tips.js'), 'utf8');
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(js)); assert.match(js, /setAttribute\('role', 'tooltip'\)/); assert.match(js, /e\.key === 'Escape'/); assert.match(js, /not available right now/); assert.match(js, /elementFromPoint/);
  const byId = new Set([...js.matchAll(/'([a-z-]+)':\s*'/g)].map(m => m[1])); const byText = new Set([...js.matchAll(/'([^']+)':\s*'/g)].map(m => m[1].toLowerCase()));
  const missing = [];
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1], text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/\s+\d+$/, '');
    const id = (/id="([^"]+)"/.exec(attrs) ?? [])[1];
    if (/data-tip="|title="/.test(attrs) || (id && byId.has(id)) || byText.has(text) || /^(armed|click to talk|on this mac)/.test(text)) continue;
    missing.push(id ?? text);
  }
  assert.deepEqual(missing, [], 'these buttons would only get the generic sentence');
  assert.match(html, /<script src="\/tips\.js"><\/script>/);
});
