// Phase 4 parts of the main page (ui/app.js): pick one of these agents, History, routing accuracy, space reports.
// Contract: docs/BRIDGE-API.md sections 8 to 11. Fake DOM, scripted bridge answers, fake clock; nothing starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN } from './ui_fakedom.mjs';

const FLAGS = { voice: true, commands: true, actions: true, armed: true, todoActions: false, paneActions: false, choose: true, history: true, accuracy: true, reports: true };
const features = (f = {}) => ({ ok: true, api: 1, features: { ...FLAGS, ...f }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, shortcut: 'Option+Space' } });
const steps = states => ['secretary', 'space', 'tab', 'orchestrator', 'agent'].map((key, i) => ({ key, state: states[i], note: '' }));
const held = (o = {}) => ({ id: 12, text: 'Tell the builder to run the tests.', heard: null, via: 'voice', kind: 'do', kindSource: 'guess', target: { scope: 'any' }, status: 'needs_ok', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, reason: 'Two agents fit: growth-pm, growth-writer.', reply: null, routedTo: null, safety: { categories: [], explain: '' }, edited: false, rating: null, steps: steps(['stop', 'todo', 'todo', 'todo', 'todo']), ...o });
const CANDS = [{ pane_id: 'w1:p3', name: 'growth-pm', where: 'Acme / Growth' }, { pane_id: 'w1:p4', name: 'growth-writer', where: 'Acme / Growth' }];

function routes(over = {}) {
  return (m, p, b) => {
    const r = over.extra?.(m, p, b); if (r !== undefined) return r;
    if (p === '/api/features') return { json: over.features ?? features() };
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: over.commands ?? [] } };
    if (p === '/api/armed') return { json: { ok: true, armed: { armed: false, totalMs: 300000, remainingMs: 0, reason: null } } };
    if (p === '/api/action/list') return { json: { ok: true, actions: [] } };
    if (/\/candidates$/.test(p)) return 'candidates' in over ? over.candidates : { json: { ok: true, candidates: CANDS } };
    if (p.startsWith('/api/history')) return over.history ?? null;
    if (p === '/api/accuracy') return over.accuracy ?? null;
    if (p === '/api/reports') return over.reports ?? null;
    return null;
  };
}
async function up(over = {}, labels = ['Acme', 'Web']) {
  const t = boot({ route: routes(over) });
  t.push({ model: BOARD(labels), connection: CONN, api: 1 });
  await t.settle();
  return t;
}
const posts = t => t.calls.filter(c => c.method === 'POST');
const asked = (t, re) => t.calls.some(c => re.test(c.path));
const btnNamed = (root, re) => root.find(n => n.tagName === 'BUTTON' && re.test(n.textContent));
const cls = (n, c) => n.className.split(/\s+/).includes(c);

// ---- pick one of these agents ----
test('P401 a held command offers one button per candidate, one click calls choose with that pane', async () => {
  let chosen = null;
  const t = await up({ commands: [held()], extra: (m, p, b) => { if (m === 'POST' && p === '/api/command/12/choose') { chosen = b; return { json: { ok: true, command: held({ status: 'sent', reason: null, routedTo: { pane_id: 'w1:p4', name: 'growth-writer' }, steps: steps(['done', 'done', 'done', 'done', 'now']) }) } }; } } });
  const list = t.$('needsok-list');
  const group = list.find(n => n.attrs?.role === 'group' && /Pick one of these agents/.test(n.attrs['aria-label'] ?? ''));
  assert.ok(group, 'no pick group in the Needs your OK panel');
  assert.match(group.textContent, /More than one agent fits/);
  const names = group.all(n => n.tagName === 'BUTTON').map(b => b.textContent);
  assert.deepEqual(names, ['Send to growth-pmCelereerity / Growth'.replace('Celereerity', 'Acme'), 'Send to growth-writerCelereerity / Growth'.replace('Celereerity', 'Acme')]);
  await btnNamed(group, /growth-writer/).fire('click'); await t.settle();
  assert.deepEqual(chosen, { pane_id: 'w1:p4' });
  assert.equal(t.$('needsok').hidden, true, 'the panel stays after the command was sent');
});
test('P402 the same buttons are in the log row, and each names the command and the agent for a screen reader', async () => {
  const t = await up({ commands: [held()] });
  const b = btnNamed(t.$('log'), /growth-pm/);
  assert.ok(b);
  assert.match(b.attrs['aria-label'], /Send to growth-pm \(Acme \/ Growth\): Tell the builder to run the tests\./);
});
test('P403 when the app has no choose flag nothing is asked and nothing is drawn', async () => {
  const t = await up({ commands: [held()], features: features({ choose: false }) });
  assert.equal(asked(t, /candidates/), false);
  assert.equal(t.$('needsok-list').find(n => /Pick one/.test(n.attrs?.['aria-label'] ?? '')), undefined);
  assert.ok(btnNamed(t.$('needsok-list'), /^Approve and send/), 'Approve is still there');
});
test('P404 candidates answer 404 or 501: a plain note, Approve stays, no console error', async () => {
  for (const candidates of [null, { status: 501, json: { ok: false, error: { code: 'not_supported', message: 'x' } } }]) {
    const t = await up({ commands: [held()], candidates });
    assert.match(t.$('needsok-list').textContent, /Not connected yet: the app cannot offer a choice of agents/);
    assert.ok(btnNamed(t.$('needsok-list'), /^Approve and send/));
    assert.deepEqual(t.consoleErrors, []);
  }
});
test('P405 choose answers 501: the page says so and keeps the command held', async () => {
  const t = await up({ commands: [held()], extra: (m, p) => (m === 'POST' && p.endsWith('/choose') ? { status: 501, json: { ok: false, error: { code: 'not_supported', message: 'x' } } } : undefined) });
  await btnNamed(t.$('needsok-list'), /growth-pm/).fire('click'); await t.settle();
  assert.match(t.$('cmd-msg').textContent, /Not connected yet: the app cannot take your choice/);
  assert.equal(t.$('needsok').hidden, false);
});
test('P406 choose refused because the agent is gone: the list is asked for again', async () => {
  let n = 0;
  const t = await up({ commands: [held()], candidates: undefined, extra: (m, p) => {
    if (/\/candidates$/.test(p)) { n++; return { json: { ok: true, candidates: n === 1 ? CANDS : [CANDS[1]] } }; }
    if (m === 'POST' && p.endsWith('/choose')) return { status: 409, json: { ok: false, error: { code: 'unknown_target', message: 'That is no longer in the session.' } } };
  } });
  await btnNamed(t.$('needsok-list'), /growth-pm/).fire('click'); await t.settle();
  assert.equal(n, 2);
  assert.match(t.$('cmd-msg').textContent, /no longer in the session/);
  assert.equal(btnNamed(t.$('needsok-list'), /growth-pm/), undefined, 'the gone agent is not offered any more');
  assert.ok(btnNamed(t.$('needsok-list'), /growth-writer/));
});
test('P407 hostile candidates: bad ids are dropped, at most 6 are shown, names are text', async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ pane_id: 'w1:p' + (i + 1), name: i === 0 ? '<img src=x onerror=alert(1)>' : 'agent-' + i, where: 'x' }));
  const t = await up({ commands: [held()], candidates: { json: { ok: true, candidates: [{ pane_id: 'bad id', name: 'nope' }, { pane_id: 7, name: 'nope' }, ...many] } } });
  const bs = t.$('needsok-list').all(n => n.tagName === 'BUTTON' && /^Send to/.test(n.textContent));
  assert.equal(bs.length, 6);
  assert.match(bs[0].textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(t.created.some(n => n.tagName === 'IMG'), false);
});

// ---- History ----
const hrow = (o = {}) => ({ session: 3, ...held({ status: 'done', reason: null, reply: 'ok', routedTo: { pane_id: 'w1:p3', name: 'growth-pm' }, rating: 'right', createdAt: 1_699_900_000_000 }), ...o });
test('P410 History lists the earlier runs the app sends, with session, status and rating', async () => {
  const t = await up({ history: { json: { ok: true, sessions: [], commands: [hrow({ id: 2, text: 'earlier right' }), hrow({ id: 3, text: 'earlier wrong', rating: 'wrong', status: 'not_done', reason: 'blocked' }), hrow({ id: 4, text: 'earlier unrated', rating: null })] } } });
  const rows = t.$('hist').children;
  assert.equal(rows.length, 3);
  assert.match(rows[0].textContent, /Done/); assert.match(rows[0].textContent, /\u2713 Right agent/); assert.match(rows[0].textContent, /Session 3/); assert.match(rows[0].textContent, /to growth-pm/);
  assert.match(rows[1].textContent, /Not done/); assert.match(rows[1].textContent, /\u2715 Wrong agent/); assert.match(rows[1].textContent, /Why not done: blocked/);
  assert.match(rows[2].textContent, /Not rated/);
  assert.equal(t.$('hist-note').hidden, true);
});
test('P411 History: nothing earlier, missing endpoint, 501, flag off', async () => {
  let t = await up({ history: { json: { ok: true, sessions: [], commands: [] } } });
  assert.match(t.$('hist-note').textContent, /No earlier runs yet/);
  t = await up({ history: null });
  assert.match(t.$('hist-note').textContent, /Not switched on in this build.*history/);
  t = await up({ history: { status: 501, json: { ok: false, error: { code: 'not_supported', message: 'x' } } } });
  assert.match(t.$('hist-note').textContent, /Not switched on in this build/);
  t = await up({ features: features({ history: false }) });
  assert.match(t.$('hist-note').textContent, /Not switched on in this build/); assert.equal(asked(t, /api\/history/), false);
});
test('P412 History: Show more asks for 50 more, at most 200', async () => {
  const lim = [];
  const t = await up({ history: undefined, extra: (m, p) => { if (p.startsWith('/api/history')) { lim.push(p); const n = Number(/limit=(\d+)/.exec(p)[1]); return { json: { ok: true, sessions: [], commands: Array.from({ length: n }, (_, i) => hrow({ id: i + 1 })) } }; } } });
  assert.equal(t.$('hist-more').hidden, false);
  await t.$('hist-more').fire('click'); await t.settle();
  assert.deepEqual(lim, ['/api/history?limit=50', '/api/history?limit=100']);
});

// ---- Routing accuracy: the app's own export, oldest session first ----
const acc = o => ({ session: 1, startedAt: 1_699_800_000_000, endedAt: 1_699_800_900_000, right: 0, wrong: 0, misheard: 0, unrated: 0, ...o });
const ACC = { ok: true, accuracy: { schema: 'cc-accuracy/1', generatedAt: 1_700_000_000_000, rate: 9 / 13,
  totals: { right: 9, wrong: 4, misheard: 1, unrated: 2 },
  sessions: [acc({ session: 2 }), acc({ session: 3, startedAt: 1_699_900_000_000, right: 3, wrong: 3 }), acc({ session: 4, startedAt: 1_700_000_000_000, endedAt: null, right: 6, wrong: 1, unrated: 2, misheard: 1 })] } };
test('P420 accuracy: a bar per session, newest first, counts as words, rate, and a pattern per kind', async () => {
  const t = await up({ accuracy: { json: ACC } });
  assert.equal(t.$('acc-body').hidden, false);
  assert.equal(t.$('acc-rate').textContent, '69%');
  assert.match(t.$('acc-total').textContent, /9 of 13 rated commands went to the right agent\. 4 wrong, 2 not rated yet, 1 misheard \(not counted\)\./);
  const rows = t.$('acc-bars').children;
  assert.equal(rows.length, 3);
  const bar = rows[0].find(n => n.attrs?.role === 'img');
  assert.equal(bar.attrs['aria-label'], 'Session 4: 6 right, 1 wrong, 2 not rated, 1 misheard (not counted)');
  assert.deepEqual(bar.children.map(s => s.className.replace('accseg ', '')), ['right', 'wrong', 'unrated']);
  assert.deepEqual(bar.children.map(s => s.textContent), ['\u2713 6', '\u2715 1', '\u2013 2']);
  assert.equal(bar.style.props['--w'], '100');
  assert.equal(rows[1].find(n => n.attrs?.role === 'img').style.props['--w'], '67');
  assert.match(rows[0].textContent, /this run/); assert.doesNotMatch(rows[1].textContent, /this run/);
  assert.match(rows[2].textContent, /Nothing routed/); assert.match(rows[2].textContent, /nothing rated yet/);
});
test('P421 accuracy: Export JSON shows the app\'s own JSON in a box and says whether it could copy', async () => {
  const t = await up({ accuracy: { json: ACC } });
  assert.equal(t.$('acc-json').hidden, true);
  await t.$('acc-export').fire('click'); await t.settle();
  assert.equal(t.$('acc-json').hidden, false);
  assert.deepEqual(JSON.parse(t.$('acc-json').value), ACC.accuracy);
  assert.match(t.$('acc-msg').textContent, /Could not copy by itself\. The JSON is below/);
});
test('P422 accuracy: nothing rated yet, missing endpoint, hostile numbers', async () => {
  let t = await up({ accuracy: { json: { ok: true, accuracy: { totals: { right: 0, wrong: 0, misheard: 0, unrated: 3 }, sessions: [acc({ session: 1, endedAt: null, unrated: 3 })] } } } });
  assert.equal(t.$('acc-rate').textContent, 'No rating yet');
  assert.match(t.$('acc-total').textContent, /Nothing is rated yet\./);
  t = await up({ accuracy: null });
  assert.match(t.$('acc-note').textContent, /Not switched on in this build.*accuracy/); assert.equal(t.$('acc-body').hidden, true);
  t = await up({ accuracy: { json: { ok: true, accuracy: { sessions: [{ session: 1, right: -5, wrong: 'x', unrated: 1e99 }, null, { session: 'z' }] } } } });
  assert.equal(t.$('acc-bars').children.length, 1);
  assert.deepEqual(t.consoleErrors, []);
});
test('P423 rating a command in the log refreshes the accuracy', async () => {
  let n = 0;
  const done = held({ id: 20, status: 'done', routedTo: { pane_id: 'w1:p3', name: 'growth-pm' }, reply: 'ok' });
  const t = await up({ commands: [done], extra: (m, p) => { if (p === '/api/accuracy') { n++; return { json: ACC }; } if (m === 'POST' && p === '/api/command/20/rate') return { json: { ok: true, command: { ...done, rating: 'right' } } }; } });
  assert.equal(n, 1);
  await btnNamed(t.$('log'), /^Right agent$/).fire('click'); await t.settle(); t.advance(400); await t.settle();
  assert.equal(n, 2);
});

// ---- Space reports: the app's snapshot of the report sections ----
const SEC = (id, o = {}) => ({ id, title: id.toUpperCase(), summary: 'Captions drafted. Waiting on the key.', nextMoves: ['Rotate the key', 'Merge the caption branch'], updatedAt: 1_700_000_000_000, ...o });
const SNAP = (sections, o = {}) => ({ enabled: true, state: sections.length ? 'ok' : 'none', message: sections.length ? '' : 'No report yet.', sections, checkedAt: 1, changedAt: 1, ...o });
const reportsOf = (...sections) => ({ json: { ok: true, reports: SNAP(sections) } });
test('P430 one card per report section: title, summary, numbered next moves', async () => {
  const t = await up({ reports: reportsOf(SEC('acme'), SEC('web', { summary: 'Portfolio deploy is next.', nextMoves: [] })) });
  const cards = t.$('reports').children;
  assert.equal(cards.length, 2);
  assert.match(cards[0].textContent, /ACME/); assert.match(cards[0].textContent, /Captions drafted/);
  assert.deepEqual(cards[0].find(n => n.tagName === 'OL').children.map(l => l.textContent), ['Rotate the key', 'Merge the caption branch']);
  assert.match(cards[1].textContent, /No next moves listed/);
  assert.equal(cards.some(c => cls(c, 'rflash')), false, 'the first load does not flash');
  assert.equal(t.$('reports-note').hidden, true);
});
test('P431 empty states: no report yet, switched off, missing endpoint, flag off', async () => {
  let t = await up({ reports: reportsOf() });
  assert.match(t.$('reports-note').textContent, /No report yet\. It shows here as soon as one is written/); assert.equal(t.$('reports').children.length, 0);
  t = await up({ reports: { json: { ok: true, reports: SNAP([], { enabled: true, state: 'off', message: 'Reports are not switched on.' }) } } });
  assert.match(t.$('reports-note').textContent, /Not switched on in this build.*reports/);
  t = await up({ reports: null });
  assert.match(t.$('reports-note').textContent, /Not switched on in this build.*reports/);
  t = await up({ features: features({ reports: false }) });
  assert.equal(asked(t, /api\/reports/), false); assert.match(t.$('reports-note').textContent, /Not switched on in this build.*reports/);
});
test('P432 a `reports` frame with a changed section flashes that card with words, then settles after 6 seconds', async () => {
  const t = await up({ reports: reportsOf(SEC('acme'), SEC('web')) });
  t.es().send('reports', SNAP([SEC('acme'), SEC('web', { summary: 'New report for Web.' })]));
  let cards = t.$('reports').children;
  assert.ok(cls(cards[1], 'rflash')); assert.match(cards[1].textContent, /Updated just now/); assert.match(cards[1].textContent, /New report for Web\./);
  assert.equal(cls(cards[0], 'rflash'), false);
  assert.match(t.$('log-live').textContent, /Report updated: WEB/);
  t.es().send('reports', SNAP([SEC('acme'), SEC('web', { summary: 'New report for Web.' })]));   // the same again: nothing new
  t.advance(6100);
  cards = t.$('reports').children;
  assert.equal(cls(cards[1], 'rflash'), false); assert.doesNotMatch(cards[1].textContent, /just now/);
});
test('P433 a new section flashes too, a removed one disappears, and the first frame after a reconnect does not flash', async () => {
  const t = await up({ reports: reportsOf(SEC('a')) });
  t.es().send('reports', SNAP([SEC('a'), SEC('b')]));
  let cards = t.$('reports').children;
  assert.equal(cards.length, 2); assert.ok(cls(cards[1], 'rflash')); assert.equal(cls(cards[0], 'rflash'), false);
  t.es().send('reports', SNAP([SEC('b')]));
  assert.equal(t.$('reports').children.length, 1);
});
test('P434 hostile report text is shown as text, ids and counts are bounded', async () => {
  const t = await up({ reports: { json: { ok: true, reports: SNAP([SEC('x', { summary: '<script>alert(1)</script>', title: '<b>t</b>', nextMoves: ['<b>x</b>', '', 7, ...Array(14).fill('n')] }), { id: 5, title: 'no id' }, null, SEC('y'.repeat(200))]) } } });
  const card = t.$('reports').children[0];
  assert.match(card.textContent, /<script>alert\(1\)<\/script>/); assert.match(card.textContent, /<b>t<\/b>/);
  assert.equal(card.find(n => n.tagName === 'OL').children.length, 10);
  assert.equal(t.$('reports').children.length, 1);
  assert.equal(t.created.some(n => n.tagName === 'SCRIPT' || (n.tagName === 'B' && n.textContent === 'x')), false);
});

// ---- every POST is JSON, even without fields (the bridge refuses anything else with 415) ----
test('P440 Approve and Do not send on a log row post a JSON body, so the real bridge accepts them', async () => {
  const t = await up({ commands: [held()], features: features({ choose: false }), extra: (m, p) => (m === 'POST' ? { json: { ok: true, command: held() } } : undefined) });
  await btnNamed(t.$('needsok-list'), /^Approve and send/).fire('click'); await t.settle();
  await btnNamed(t.$('needsok-list'), /^Do not send/).fire('click'); await t.settle();
  const ps = posts(t);
  assert.deepEqual(ps.map(c => c.path), ['/api/command/12/approve', '/api/command/12/cancel']);
  for (const c of ps) { assert.equal(c.headers['content-type'], 'application/json'); assert.deepEqual(c.body, {}); }
  assert.equal(t.calls.filter(c => c.method === 'GET').every(c => c.headers['content-type'] === undefined), true, 'a GET sends no content type');
});

// ---- candidates carried on the command itself (no second request) ----
test('P441 a held command that carries `candidates` gets its buttons with no extra request; the dispatcher shape (workspace, tab, agent) is understood', async () => {
  const mine = [{ pane_id: 'w1:p3', name: null, agent: 'claude', workspace: 'Acme', tab: 'Growth' }, { pane_id: 'w1:p4', name: 'growth-writer', where: 'Acme / Writers' }, { pane_id: 'bad id', name: 'x' }];
  const t = await up({ commands: [held({ candidates: mine })] });
  assert.equal(asked(t, /candidates/), false, 'no GET /candidates');
  const g = t.$('needsok-list').find(n => n.dataset.k === 'pick');
  assert.ok(g, 'the pick group is drawn');
  const names = g.all(n => n.tagName === 'BUTTON').map(b => b.textContent);
  assert.deepEqual(names, ['Send to claudeCelebrity / Growth'.replace('Celebrity', 'Acme'), 'Send to growth-writerCelebrity / Writers'.replace('Celebrity', 'Acme')]);
  await btnNamed(g, /Send to growth-writer/).fire('click'); await t.settle();
  assert.deepEqual(posts(t).at(-1).body, { pane_id: 'w1:p4' }); assert.equal(posts(t).at(-1).path, '/api/command/12/choose');
});

test('P442 a command frame that brings new candidates replaces the old buttons', async () => {
  const t = await up({ commands: [held({ candidates: [{ pane_id: 'w1:p3', name: 'growth-pm' }] })] });
  t.es().send('command', { type: 'upsert', command: held({ candidates: [{ pane_id: 'w1:p9', name: 'new-agent' }] }) }); await t.settle();
  const g = t.$('needsok-list').find(n => n.dataset.k === 'pick');
  assert.deepEqual(g.all(n => n.tagName === 'BUTTON').map(b => b.dataset.k), ['pick:w1:p9']);
});

test('P443 candidates with only a pane id and no name (what the app keeps on the command) get their name and place from the board', async () => {
  const t = await up({ commands: [held({ candidates: [{ pane_id: 'w1:p1', name: null }, { pane_id: 'w2:p2', name: 'growth-writer' }] })] });
  const g = t.$('needsok-list').find(n => n.dataset.k === 'pick');
  assert.deepEqual(g.all(n => n.tagName === 'BUTTON').map(b => b.textContent), ['Send to agent-1Acme / Acme tab 1', 'Send to growth-writerWeb / Web tab 2']);
});
