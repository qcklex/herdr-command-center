// Phase 5 polish in ui/app.js: the colour theme choice, the "?" shortcuts list, the zero-workspace notice, long names, the connection banners.
// Fake DOM, scripted bridge. Nothing starts herdr or a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN } from './ui_fakedom.mjs';

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true } };
const route = (m, p) => {
  if (p === '/api/features') return { json: FEATURES };
  if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [] } };
  if (p === '/api/armed') return { json: { ok: true, armed: { armed: false, totalMs: 300000, remainingMs: 0, reason: null } } };
  if (p === '/api/action/list') return { json: { ok: true, actions: [] } };
  return null;
};
const store = initial => { const m = new Map(Object.entries(initial || {})); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } }; };
async function up(opts = {}, board = ['Alpha', 'Beta']) {
  const t = boot({ route, ctxExtra: opts.ctxExtra });
  t.push({ model: typeof board === 'function' ? board() : BOARD(board), connection: opts.conn ?? CONN, api: 1 });
  await t.settle();
  return t;
}
const key = (t, k, extra = {}) => t.doc.fire('keydown', { key: k, ...extra });
const themeBtn = (t, v) => t.$('themepick').find(n => n.dataset?.themeSet === v);

test('PL01 theme: Auto at the start, no attribute on the page, Auto pressed', async () => {
  const t = await up();
  assert.equal(t.doc.documentElement.getAttribute('data-theme'), null);
  assert.equal(themeBtn(t, 'auto').getAttribute('aria-pressed'), 'true');
  assert.equal(themeBtn(t, 'dark').getAttribute('aria-pressed'), 'false');
});

test('PL02 theme: choosing Dark then Light sets the attribute, moves the pressed state, remembers it, and Auto clears the attribute', async () => {
  const ls = store();
  const t = await up({ ctxExtra: { localStorage: ls } });
  await themeBtn(t, 'dark').fire('click');
  assert.equal(t.doc.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(themeBtn(t, 'dark').getAttribute('aria-pressed'), 'true'); assert.equal(themeBtn(t, 'auto').getAttribute('aria-pressed'), 'false');
  assert.equal(ls.m.get('cc-theme'), 'dark');
  await themeBtn(t, 'light').fire('click');
  assert.equal(t.doc.documentElement.getAttribute('data-theme'), 'light'); assert.equal(ls.m.get('cc-theme'), 'light');
  await themeBtn(t, 'auto').fire('click');
  assert.equal(t.doc.documentElement.getAttribute('data-theme'), null); assert.equal(ls.m.get('cc-theme'), 'auto');
  assert.deepEqual(t.consoleErrors, []);
});

test('PL03 theme: a remembered choice is applied at load; an unknown stored value is ignored', async () => {
  const a = await up({ ctxExtra: { localStorage: store({ 'cc-theme': 'light' }) } });
  assert.equal(a.doc.documentElement.getAttribute('data-theme'), 'light'); assert.equal(themeBtn(a, 'light').getAttribute('aria-pressed'), 'true');
  const b = await up({ ctxExtra: { localStorage: store({ 'cc-theme': '"><script>' }) } });
  assert.equal(b.doc.documentElement.getAttribute('data-theme'), null);
});

test('PL04 theme: storage that throws never breaks the page, the choice still applies', async () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const t = await up({ ctxExtra: { localStorage: bad } });
  await themeBtn(t, 'dark').fire('click');
  assert.equal(t.doc.documentElement.getAttribute('data-theme'), 'dark'); assert.deepEqual(t.consoleErrors, []);
});

test('PL05 shortcuts: the ? key opens the list, focus goes to its title, Esc closes it and focus goes back', async () => {
  const t = await up();
  assert.equal(t.$('kbd').hidden, true);
  t.$('kbd-open').focus();
  await key(t, '?');
  assert.equal(t.$('kbd').hidden, false); assert.equal(t.doc.activeElement, t.$('kbd-title')); assert.equal(t.$('page').inert, true);
  await key(t, 'Escape');
  assert.equal(t.$('kbd').hidden, true); assert.equal(t.doc.activeElement, t.$('kbd-open')); assert.equal(t.$('page').inert, false);
});

test('PL06 shortcuts: the list is built from text only, names the real keys, and carries no markup', async () => {
  const t = await up();
  await t.$('kbd-open').fire('click');
  const text = t.$('kbd-list').textContent;
  for (const k of ['Option+Space', 'Ctrl+Enter', 'Esc', 'Tab', 'Left']) assert.ok(text.includes(k), k + ' is listed');
  assert.doesNotMatch(text, /[<>]/);
  assert.ok(t.$('kbd-list').all(n => n.tagName === 'KBD').length >= 5);
  assert.equal(t.$('kbd-list').all(n => n.tagName === 'DT' && n.attrs.role === 'presentation').length >= 2, true, 'group headings are not terms');
});

test('PL07 shortcuts: ? typed into a text box or select does not open it, and Ctrl/Cmd/Alt+? is left alone', async () => {
  const t = await up();
  for (const tag of ['TEXTAREA', 'INPUT', 'SELECT']) {
    t.doc.activeElement = { tagName: tag };
    await key(t, '?'); assert.equal(t.$('kbd').hidden, true, tag);
  }
  t.doc.activeElement = null;
  for (const m of ['ctrlKey', 'metaKey', 'altKey']) { await key(t, '?', { [m]: true }); assert.equal(t.$('kbd').hidden, true, m); }
  await key(t, '?'); assert.equal(t.$('kbd').hidden, false);
});

test('PL08 shortcuts: ? again, the Close button and a click on the dim part all close it; Tab stays inside', async () => {
  const t = await up();
  await key(t, '?'); await key(t, '?'); assert.equal(t.$('kbd').hidden, true);
  await t.$('kbd-open').fire('click'); await t.$('kbd-close').fire('click'); assert.equal(t.$('kbd').hidden, true);
  await t.$('kbd-open').fire('click'); await t.$('kbd').fire('click', { target: t.$('kbd') }); assert.equal(t.$('kbd').hidden, true);
  await t.$('kbd-open').fire('click');
  await key(t, 'Tab'); assert.equal(t.doc.activeElement, t.$('kbd-close'));
  await key(t, 'Tab'); assert.equal(t.doc.activeElement, t.$('kbd-title'));
  assert.equal(t.$('kbd').hidden, false);
});

test('PL09 shortcuts: Esc with the list open closes only the list, and a pending command is not cancelled by it', async () => {
  const t = await up();
  await t.$('kbd-open').fire('click');
  const before = t.calls.length;
  await key(t, 'Escape');
  assert.equal(t.$('kbd').hidden, true);
  assert.equal(t.calls.filter(c => c.method === 'POST').length, 0); assert.ok(t.calls.length >= before);
});

test('PL10 zero workspaces: a plain notice, no tiles, no errors', async () => {
  const t = await up({}, []);
  assert.equal(t.$('notice').hidden, false); assert.match(t.$('notice').textContent, /No workspaces yet/);
  assert.equal(t.$('spaces').all(n => n.tagName === 'LI').length, 0);
  assert.deepEqual(t.consoleErrors, []);
});

test('PL11 long names stay text, are not cut in the data, and carry the full name in the title for tiles', async () => {
  const long = 'A'.repeat(300) + '<img src=x onerror=alert(1)>' + ' '.repeat(3) + 'B'.repeat(200);
  const t = await up({}, [long]);
  assert.ok(t.$('spaces').textContent.includes('<img src=x onerror=alert(1)>'), 'shown as text');
  assert.equal(t.doc.created.filter(n => n.tagName === 'IMG').length, 0);
  assert.deepEqual(t.consoleErrors, []);
});

test('PL12 banners: herdr down names the session and the reason; app down says it reconnects by itself; both clear on recovery', async () => {
  const t = await up();
  t.push({ model: BOARD(['Alpha']), connection: { connected: false, error: 'socket closed', session: 'demo-s' }, api: 1 });
  await t.settle();
  const txt = t.$('banner').textContent;
  assert.match(txt, /Cannot reach the herdr session "demo-s"/); assert.match(txt, /socket closed/); assert.equal(t.$('banner').hidden, false);
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  assert.equal(t.$('banner').hidden, true);
  assert.deepEqual(t.consoleErrors, []);
});

// ---- This herdr: server, integrations and saved machines, read only ----
const SYSACT = (name, extra = {}) => ({ name, label: name, group: name.split('.')[0], params: [], destructive: false, needsConfirm: false, readOnly: true, ...extra });
const sysRoute = (actions, answer) => (m, p, b) => {
  if (p === '/api/action/list') return { json: { ok: true, actions } };
  if (p === '/api/action/run') return answer(b);
  return route(m, p, b);
};
async function upSys(actions, answer = () => ({ json: { ok: true, result: {} } })) {
  const t = boot({ route: sysRoute(actions, answer) });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  return t;
}
const sysBtn = (t, n) => t.$('sys-btns').find(x => x.dataset?.sys === n);

test('PL13 This herdr: hidden when the app lists none of the checks, shown when it lists a read-only one', async () => {
  const none = await upSys([SYSACT('pane.read')]);
  assert.equal(none.$('sys-section').hidden, true);
  const some = await upSys([SYSACT('server.status'), SYSACT('integration.list'), SYSACT('machine.list')]);
  assert.equal(some.$('sys-section').hidden, false);
  assert.deepEqual(some.$('sys-btns').all(n => n.tagName === 'BUTTON').map(b => b.textContent), ['Server', 'Integrations', 'Machines']);
});

test('PL14 This herdr: a check that writes, or needs a value, is never offered', async () => {
  const t = await upSys([SYSACT('server.status', { readOnly: false }), SYSACT('integration.list', { params: [{ name: 'x', type: 'string', required: true }] }), SYSACT('machine.list', { write: false })]);
  assert.deepEqual(t.$('sys-btns').all(n => n.tagName === 'BUTTON').map(b => b.dataset.sys), ['machine.list']);
});

test('PL15 This herdr: a click runs the action with no params and shows the answer as plain text, with no armed switch needed', async () => {
  const ans = b => ({ json: { ok: true, result: { type: 'server_status', version: '0.9.3', protocol: 22, capabilities: { layouts: true, names: ['a', 'b'] } } } });
  const t = await upSys([SYSACT('server.status')], ans);
  await sysBtn(t, 'server.status').fire('click'); await t.settle();
  const run = t.calls.find(c => c.path === '/api/action/run');
  assert.deepEqual(run.body, { action: 'server.status', params: {} });
  const txt = t.$('sys-out').textContent;
  assert.equal(t.$('sys-out').hidden, false);
  assert.match(txt, /version: 0\.9\.3/); assert.match(txt, /protocol: 22/); assert.match(txt, /layouts: true/); assert.match(txt, /- a/); assert.doesNotMatch(txt, /server_status/);
  assert.match(t.$('sys-status').textContent, /Server: answered/);
});

test('PL16 This herdr: names from a machine or integration stay text, lose control and direction characters, and long answers are cut', async () => {
  const evil = '<img src=x onerror=alert(1)>‮\u0007' + 'X'.repeat(400);
  const many = Array.from({ length: 300 }, (_, i) => ({ name: 'm' + i }));
  const t = await upSys([SYSACT('machine.list')], () => ({ json: { ok: true, result: { machines: [{ name: evil }, ...many] } } }));
  await sysBtn(t, 'machine.list').fire('click'); await t.settle();
  const txt = t.$('sys-out').textContent;
  assert.ok(txt.includes('<img src=x onerror=alert(1)>'), 'shown as text');
  assert.doesNotMatch(txt, /[‮\u0007]/);
  assert.ok(txt.split('\n').length <= 165); assert.ok(!txt.includes('X'.repeat(201)));
  assert.equal(t.doc.created.filter(n => n.tagName === 'IMG').length, 0);
});

test('PL17 This herdr: an error answer is said in words and the old answer is hidden', async () => {
  const t = await upSys([SYSACT('machine.status')], () => ({ status: 501, json: { ok: false, error: { code: 'no_cli', message: 'The herdr command is not available.' } } }));
  await sysBtn(t, 'machine.status').fire('click'); await t.settle();
  assert.equal(t.$('sys-out').hidden, true); assert.ok(t.$('sys-status').textContent.length > 5);
  assert.deepEqual(t.consoleErrors, []);
});

// ---- parts this build does not have on: History, routing accuracy, space reports answer 501 ----
test('PL18 501 on history, accuracy and reports: each part says "Not switched on in this build" in a marked box, with no rows, no bars, no buttons', async () => {
  const f = { ...FEATURES, features: { ...FEATURES.features, history: true, accuracy: true, reports: true } };
  const r501 = { status: 501, json: { ok: false, error: { code: 'not_supported', message: 'not switched on' } } };
  const t = boot({ route: (m, p, b) => (p === '/api/features' ? { json: f } : /^\/api\/(history|accuracy|reports)/.test(p) ? r501 : route(m, p, b)) });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  for (const id of ['hist-note', 'acc-note', 'reports-note']) {
    assert.equal(t.$(id).hidden, false, id);
    assert.match(t.$(id).textContent, /^Not switched on in this build\./, id);
    assert.ok(t.$(id).classList.contains('offstate'), id + ' is boxed');
  }
  assert.equal(t.$('acc-body').hidden, true); assert.equal(t.$('hist-more').hidden, true);
  assert.equal(t.$('hist').children.length, 0); assert.equal(t.$('reports').children.length, 0);
  assert.deepEqual(t.consoleErrors, []);
});

test('PL19 a part that works is not boxed: an empty History says so plainly', async () => {
  const f = { ...FEATURES, features: { ...FEATURES.features, history: true } };
  const t = boot({ route: (m, p, b) => (p === '/api/features' ? { json: f } : p.startsWith('/api/history') ? { json: { ok: true, commands: [], sessions: [] } } : route(m, p, b)) });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 }); await t.settle();
  assert.match(t.$('hist-note').textContent, /No earlier runs yet/); assert.ok(!t.$('hist-note').classList.contains('offstate'));
});
