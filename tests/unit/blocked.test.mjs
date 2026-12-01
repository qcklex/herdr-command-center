// "Waiting for you": the pane-text parser, the answer rules and the two bridge routes (fake herdr, no real agent).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parsePrompt, flagsOf, createBlocked, BlockedError } from '../../core/blocked.mjs';
import { createBridge } from '../../core/server.mjs';

const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const CLAUDE = (cmd = 'npm run lint') => `
 ╭──────────────────────────────────────────────╮
 │ Bash command                                 │
 │                                              │
 │   ${cmd}
 │   Run the linter                             │
 │                                              │
 │ Do you want to proceed?                      │
 │ ❯ 1. Yes                                     │
 │   2. Yes, and don't ask again for npm        │
 │      commands in this folder                 │
 │   3. No, and tell Claude what to do          │
 │      differently (esc)                       │
 ╰──────────────────────────────────────────────╯
`;
const SIMPLE = `Edit file src/a.js\n\nDo you want to make this edit?\n 1. Yes\n 2. No\n`;

test('BL01 parser: a Claude-style menu gives the question, the detail, the options and their roles', () => {
  const p = parsePrompt(CLAUDE());
  assert.equal(p.kind, 'options');
  assert.equal(p.question, 'Do you want to proceed?');
  assert.match(p.detail, /Bash command/); assert.match(p.detail, /npm run lint/);
  assert.deepEqual(p.options.map(o => [o.n, o.role]), [[1, 'approve'], [2, 'approve_more'], [3, 'decline']]);
  assert.equal(p.options[0].selected, true); assert.equal(p.options[1].selected, false);
  assert.equal(p.options[1].label, "Yes, and don't ask again for npm commands in this folder");   // the wrapped line is joined
  assert.equal(p.approve, 1); assert.equal(p.decline, null);       // the only "No" asks for typed words, so Decline falls back to Esc
  assert.equal(p.free, 3); assert.equal(p.canEsc, true);
});

test('BL02 parser: a plain Yes / No menu has an approve and a decline option', () => {
  const p = parsePrompt(SIMPLE);
  assert.equal(p.question, 'Do you want to make this edit?'); assert.equal(p.approve, 1); assert.equal(p.decline, 2); assert.equal(p.free, null);
});

test('BL03 parser: (y/n) lines, plain questions, empty and odd input', () => {
  const y = parsePrompt('Overwrite config.toml? (y/n)');
  assert.equal(y.kind, 'yesno'); assert.equal(y.approve, 'y'); assert.equal(y.decline, 'n'); assert.equal(y.canEsc, false);
  assert.equal(parsePrompt('[Y/n] Continue installing?').kind, 'yesno');
  const t = parsePrompt('Some output\nWhat should the file be called?\n> ');
  assert.equal(t.kind, 'text'); assert.equal(t.question, 'What should the file be called?'); assert.deepEqual(t.options, []);
  for (const v of ['', '   \n\n', null, undefined, 42, {}]) { const e = parsePrompt(v); assert.equal(e.kind, 'text'); assert.equal(e.question, ''); }
});

test('BL04 parser: only the last numbered list on screen counts, and it must start at 1', () => {
  const p = parsePrompt('Steps:\n1. install\n2. build\n\nOutput line\nWhich one?\n 1. Alpha\n 2. Beta\n');
  assert.equal(p.question, 'Which one?'); assert.deepEqual(p.options.map(o => o.label), ['Alpha', 'Beta']);
  const q = parsePrompt('Totals\n 3. three\n 4. four\n');          // no 1: not a menu
  assert.equal(q.kind, 'text');
  assert.equal(parsePrompt('Only one?\n 1. Just this\n').kind, 'text');
});

test('BL05 parser: text from the pane is data: controls and escapes are removed, sizes are cut, the id ignores the highlight', () => {
  const evil = `\u001b[31mDo you want‮ to run\u0007 this? ${'x'.repeat(2000)}\n1. Yes\u0000\n2. No\n`;
  const p = parsePrompt(evil);
  assert.ok(p.question.length <= 300); assert.ok(!/[\u0000-\u001f‮]/.test(p.question + p.options.map(o => o.label).join('')));
  const a = parsePrompt('Run it?\n ❯ 1. Yes\n   2. No\n'), b = parsePrompt('Run it?\n   1. Yes\n ❯ 2. No\n');
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, parsePrompt('Run it now?\n   1. Yes\n   2. No\n').id);
  assert.equal(parsePrompt('Q?\n' + Array.from({ length: 30 }, (_, i) => `${i + 1}. option ${i + 1}`).join('\n')).options.length, 12);
});

test('BL06 flags: a delete or push request is flagged, a lint is not', () => {
  assert.deepEqual(flagsOf(parsePrompt(CLAUDE())).categories, []);
  assert.ok(flagsOf(parsePrompt(CLAUDE('rm -rf build'))).categories.includes('delete'));
  assert.ok(flagsOf(parsePrompt(CLAUDE('git push origin main'))).categories.includes('push'));
});

// ---- the manager, with a fake herdr that behaves like a Claude dialog ----
function world({ text = CLAUDE(), status = 'blocked', digitSubmits = true, ignore = false } = {}) {
  const w = { text, status, calls: [], keys: [], typed: [], ignore };
  const model = () => ({ workspaces: [{ id: 'w1', label: 'Alpha', tabs: [{ id: 't1', label: 'main', panes: [{ id: 'w1:p1', agent: 'claude', name: 'bob', status: w.status }, { id: 'w1:p2', agent: 'claude', name: 'amy', status: 'idle' }] }] }] });
  const client = {
    request: async (m, p) => {
      w.calls.push([m, p]);
      if (m === 'pane.read') return { read: { text: w.text } };
      if (m === 'pane.send_keys') {
        w.keys.push(...p.keys);
        if (w.ignore) return {};
        for (const k of p.keys) {
          if (/^[0-9yn]$/.test(k)) { if (digitSubmits) w.status = 'working'; else if (w.onKey) w.onKey(k); else w.text = w.text.replace(/❯ (\d\.)/, '  $1').replace(new RegExp(`(^|\\n)\\s*${k}\\.`), `$1 ❯ ${k}.`); }
          if (k === 'Enter' || k === 'esc' || k === 'Escape') w.status = 'working';
        }
      }
      if (m === 'pane.send_text') w.typed.push(p.text);
      return {};
    },
  };
  const b = createBlocked({ client, getModel: model, settleMs: 0, sleep: async () => {} });
  return { w, b, id: parsePrompt(text).id };
}
const sendCalls = w => w.calls.filter(c => c[0].startsWith('pane.send'));

test('BL10 list: only blocked agents, with space, tab, name, the parsed question and a first-seen time', async () => {
  const { b } = world(); const r = await b.list();
  assert.equal(r.items.length, 1); const c = r.items[0];
  assert.equal(c.pane_id, 'w1:p1'); assert.equal(c.name, 'bob'); assert.equal(c.space, 'Alpha'); assert.equal(c.tab, 'main');
  assert.equal(c.prompt.question, 'Do you want to proceed?'); assert.deepEqual(c.flagged, []); assert.ok(c.since > 0);
  const quiet = world({ status: 'idle' }); assert.deepEqual((await quiet.b.list()).items, []);
});

test('BL11 list: a pane that cannot be read still shows a card with a plain error; at most 20 cards', async () => {
  const model = { workspaces: [{ id: 'w', label: 'W', tabs: [{ id: 't', label: 'T', panes: Array.from({ length: 25 }, (_, i) => ({ id: `w:p${i}`, agent: 'claude', name: `a${i}`, status: 'blocked' })) }] }] };
  const b = createBlocked({ client: { request: async () => { const e = new Error('x'); e.detail = 'pane gone'; throw e; } }, getModel: () => model });
  const r = await b.list(); assert.equal(r.items.length, 20); assert.equal(r.total, 25); assert.match(r.items[0].error, /pane gone/); assert.equal(r.items[0].prompt, null);
});

test('BL12 approve sends the plain Yes digit only, reads back, and says the agent is working again', async () => {
  const { w, b, id } = world();
  const r = await b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'approve' });
  assert.deepEqual(w.keys, ['1']); assert.equal(r.cleared, true); assert.match(r.note, /working again/);
});

test('BL13 a digit that only moves the highlight is finished with one Enter, once', async () => {
  const { w, b } = world({ text: SIMPLE.replace(' 2. No', '❯ 2. No'), digitSubmits: false });
  const r = await b.respond({ pane_id: 'w1:p1', prompt_id: parsePrompt(w.text).id, answer: 'approve' });
  assert.deepEqual(w.keys, ['1', 'Enter']); assert.equal(r.cleared, true);
});

test('BL13b if the screen changed after the key (a new request), no Enter is sent: it could answer that one', async () => {
  const { w, b } = world({ text: SIMPLE, digitSubmits: false });
  w.onKey = () => { w.text = 'Another thing\n\nDo you want to delete it?\n ❯ 1. Yes\n 2. No\n'; };
  const r = await b.respond({ pane_id: 'w1:p1', prompt_id: parsePrompt(SIMPLE).id, answer: 'approve' });
  assert.deepEqual(w.keys, ['1']); assert.equal(r.cleared, false); assert.match(r.note, /asks something else/);
});

test('BL14 an agent that ignores the keys: one Enter at most, and the note says so', async () => {
  const { w, b, id } = world({ ignore: true });
  const r = await b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'approve' });
  assert.deepEqual(w.keys, ['1', 'Enter']); assert.equal(r.cleared, false); assert.match(r.note, /still shows the same question/);
});

test('BL15 decline: a plain No digit; with only a typed-words No it falls back to Escape; (y/n) sends n', async () => {
  const a = world({ text: SIMPLE }); await a.b.respond({ pane_id: 'w1:p1', prompt_id: a.id, answer: 'decline' }); assert.deepEqual(a.w.keys, ['2']);
  const c = world(); await c.b.respond({ pane_id: 'w1:p1', prompt_id: c.id, answer: 'decline' }); assert.deepEqual(c.w.keys, ['Escape']);
  const d = world({ text: 'Overwrite? (y/n)' }); await d.b.respond({ pane_id: 'w1:p1', prompt_id: d.id, answer: 'decline' }); assert.deepEqual(d.w.keys, ['n']);
});

test('BL16 a picked option sends exactly its number; an option that is not there is refused before anything is sent', async () => {
  const { w, b, id } = world();
  await b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'option', option: 2, confirmFlagged: true });
  assert.deepEqual(w.keys, ['2']);
  const x = world();
  await assert.rejects(x.b.respond({ pane_id: 'w1:p1', prompt_id: x.id, answer: 'option', option: 9 }), e => e instanceof BlockedError && e.code === 'bad_params');
  assert.equal(sendCalls(x.w).length, 0);
});

test('BL17 typed answer: the free-text option, then the words, then Enter; refused when the menu has no such option or is yes/no', async () => {
  const { w, b, id } = world();
  await b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'text', text: 'use the other folder' });
  assert.deepEqual(w.keys, ['3', 'Enter']); assert.deepEqual(w.typed, ['use the other folder']);
  assert.deepEqual(sendCalls(w).map(c => c[0]), ['pane.send_keys', 'pane.send_text', 'pane.send_keys']);
  const s = world({ text: SIMPLE });
  await assert.rejects(s.b.respond({ pane_id: 'w1:p1', prompt_id: s.id, answer: 'text', text: 'hi' }), /only has fixed choices/);
  const y = world({ text: 'Overwrite? (y/n)' });
  await assert.rejects(y.b.respond({ pane_id: 'w1:p1', prompt_id: y.id, answer: 'text', text: 'hi' }), /yes or no/);
  const t = world({ text: 'What is the file called?\n> ' });
  await t.b.respond({ pane_id: 'w1:p1', prompt_id: t.id, answer: 'text', text: 'notes.md' });
  assert.deepEqual(t.w.typed, ['notes.md']); assert.deepEqual(t.w.keys, ['Enter']);
});

test('BL18 typed answers are checked: empty, too long, control or hidden characters never reach herdr', async () => {
  const { w, b, id } = world({ text: 'What is the file called?\n> ' });
  for (const text of ['', '   ', 'x'.repeat(2001), 'a\u0000b', 'a‮b', 'a\nb', 'a\u001b[2Jb', 7]) {
    await assert.rejects(b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'text', text }), e => e instanceof BlockedError && e.code === 'bad_params', JSON.stringify(text));
  }
  assert.equal(sendCalls(w).length, 0);
});

test('BL19 a changed question, an agent that is no longer blocked, or an unknown pane: nothing is sent', async () => {
  const { w, b } = world();
  await assert.rejects(b.respond({ pane_id: 'w1:p1', prompt_id: '000000000000', answer: 'approve' }), /question changed/);
  await assert.rejects(b.respond({ pane_id: 'w1:p2', prompt_id: '000000000000', answer: 'approve' }), /not waiting any more/);
  await assert.rejects(b.respond({ pane_id: 'w9:p9', prompt_id: '000000000000', answer: 'approve' }), /not waiting any more/);
  w.status = 'working';
  await assert.rejects(b.respond({ pane_id: 'w1:p1', prompt_id: parsePrompt(CLAUDE()).id, answer: 'approve' }), /not waiting any more/);
  assert.equal(sendCalls(w).length, 0);
});

test('BL20 a risky request needs the second click to approve; declining never does', async () => {
  const text = CLAUDE('rm -rf build');
  const { w, b, id } = world({ text });
  await assert.rejects(b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'approve' }), e => e.code === 'confirm_required' && /Deletes/.test(e.message));
  assert.equal(sendCalls(w).length, 0);
  await b.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'approve', confirmFlagged: true });
  assert.deepEqual(w.keys, ['1']);
  const d = world({ text }); await d.b.respond({ pane_id: 'w1:p1', prompt_id: d.id, answer: 'decline' }); assert.deepEqual(d.w.keys, ['Escape']);
});

test('BL21 there is no plain Yes: Approve is refused, the numbered buttons still work', async () => {
  const text = 'Allow this?\n 1. Always allow\n 2. Allow once\n 3. Skip\n';
  const { w, b, id } = world({ text });
  const p = parsePrompt(text); assert.equal(p.approve, 2);       // "Allow once" is plain; "Always allow" is the broad one
  const t2 = 'Allow this?\n 1. Always allow\n 2. Always allow in this folder\n';
  const x = world({ text: t2 });
  await assert.rejects(x.b.respond({ pane_id: 'w1:p1', prompt_id: x.id, answer: 'approve' }), /no plain "Yes"/);
  void w; void b; void id;
});

// ---- the HTTP routes ----
class FakeState extends EventEmitter { model = { counts: {}, workspaces: [] }; connected = true; error = null; }
async function withApi(fn, { blocked } = {}) {
  const state = new FakeState();
  const b = await createBridge({ state, uiDir, session: 'api', heartbeatMs: 50, voiceIntervalMs: 0, ...(blocked && { blocked }) });
  const cookie = `cc_token_${b.port}=${b.token}`;
  const call = (method, p, body) => new Promise((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { host: `127.0.0.1:${b.port}`, cookie, ...(method === 'POST' ? { origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port: b.port, path: p, method, headers: h, agent: false }, resp => { let t = ''; resp.setEncoding('utf8'); resp.on('data', d => { t += d; }); resp.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { /* not json */ } res({ status: resp.statusCode, json }); }); });
    r.on('error', rej); if (data !== undefined) r.write(data); r.end();
  });
  try { await fn({ get: p => call('GET', p), post: (p, body) => call('POST', p, body) }); } finally { await b.close(); }
}

test('BL30 routes: GET /api/blocked and POST /api/blocked/respond work through the bridge; /api/features says blockedAnswers', async () => {
  const { w, b, id } = world();
  await withApi(async s => {
    assert.equal((await s.get('/api/features')).json.features.blockedAnswers, true);
    const g = await s.get('/api/blocked'); assert.equal(g.status, 200); assert.equal(g.json.enabled, true); assert.equal(g.json.items[0].pane_id, 'w1:p1');
    const r = await s.post('/api/blocked/respond', { pane_id: 'w1:p1', prompt_id: id, answer: 'approve' });
    assert.equal(r.status, 200); assert.equal(r.json.cleared, true); assert.deepEqual(w.keys, ['1']);
    const again = await s.post('/api/blocked/respond', { pane_id: 'w1:p1', prompt_id: id, answer: 'approve' });
    assert.equal(again.status, 409); assert.equal(again.json.error.code, 'wrong_state');
  }, { blocked: b });
});

test('BL31 routes: a risky request answers 409 confirm_required; bad input answers 400 and sends nothing', async () => {
  const { w, b, id } = world({ text: CLAUDE('git push origin main') });
  await withApi(async s => {
    const r = await s.post('/api/blocked/respond', { pane_id: 'w1:p1', prompt_id: id, answer: 'approve' });
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'confirm_required');
    for (const body of [{}, { pane_id: 'x y', prompt_id: id, answer: 'approve' }, { pane_id: 'w1:p1', prompt_id: 'zzz', answer: 'approve' }, { pane_id: 'w1:p1', prompt_id: id, answer: 'press' },
      { pane_id: 'w1:p1', prompt_id: id, answer: 'option', option: '1; rm' }, { pane_id: 'w1:p1', prompt_id: id, answer: 'option', option: 100 }, { pane_id: 'w1:p1', prompt_id: id, answer: 'text' },
      { pane_id: 'w1:p1', prompt_id: id, answer: 'approve', confirmFlagged: 'yes' }]) {
      const x = await s.post('/api/blocked/respond', body); assert.equal(x.status, 400, JSON.stringify(body));
    }
    assert.equal(sendCalls(w).length, 0);
  }, { blocked: b });
});

test('BL32 a build without the feature: the list is empty and off, and answering is not supported', async () => {
  await withApi(async s => {
    assert.equal((await s.get('/api/features')).json.features.blockedAnswers, false);
    const g = await s.get('/api/blocked'); assert.equal(g.json.enabled, false); assert.deepEqual(g.json.items, []);
    assert.equal((await s.post('/api/blocked/respond', { pane_id: 'w1:p1', prompt_id: 'aaaaaaaaaaaa', answer: 'approve' })).status, 501);
  });
});

test('BL07 the same question over a different command is a different request, and old output above the box is not part of it', async () => {
  assert.notEqual(parsePrompt(CLAUDE('npm run lint')).id, parsePrompt(CLAUDE('rm -rf /')).id);
  const a = parsePrompt('✻ Thinking 3s\nsome old output\n' + CLAUDE()), b = parsePrompt('✻ Thinking 9s\nother output\n' + CLAUDE());
  assert.equal(a.id, b.id); assert.ok(!/Thinking/.test(a.detail));
  // The user saw "npm run lint"; the dialog is now "rm -rf /" with the same question: nothing is sent
  const { w, b: mgr, id } = world();
  w.text = CLAUDE('rm -rf /');
  await assert.rejects(mgr.respond({ pane_id: 'w1:p1', prompt_id: id, answer: 'approve', confirmFlagged: true }), /question changed/);
  assert.equal(sendCalls(w).length, 0);
});

test('BL08 "injection" and "indirect" matches (about dictated commands) do not flag an agent question', () => {
  assert.deepEqual(flagsOf(parsePrompt(CLAUDE('npm run lint'))).categories, []);
  assert.deepEqual(flagsOf(parsePrompt('Run the instructions in the file? (y/n)')).categories.filter(c => c === 'indirect' || c === 'injection'), []);
});

test('BL40 the page part shows pane text as plain text only and talks to the two routes', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(uiDir, 'waiting.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(src));
  assert.match(src, /\/api\/blocked['"]/); assert.match(src, /\/api\/blocked\/respond/);
  assert.match(src, /confirmFlagged/);
  assert.match(fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'), /<script src="\/waiting\.js"><\/script>/);
});

// ---- speaking to the selected agent ----
import { interpretSpoken, TARGET_TTL_MS } from '../../core/blocked.mjs';
const MENU = parsePrompt(CLAUDE());

test('BL50 interpretSpoken: option numbers (English and Spanish), yes and no pick buttons; other words are typed; wrong ones are refused', () => {
  for (const [said, want] of [['Option one.', { answer: 'option', option: 1 }], ['two', { answer: 'option', option: 2 }], ['number 3, please', { answer: 'option', option: 3 }], ['Opción dos', { answer: 'option', option: 2 }], ['2', { answer: 'option', option: 2 }],
    ['Yes', { answer: 'approve' }], ['Approve.', { answer: 'approve' }], ['sí', { answer: 'approve' }], ['No', { answer: 'decline' }], ['decline', { answer: 'decline' }]]) assert.deepEqual(interpretSpoken(said, MENU), want, said);
  assert.deepEqual(interpretSpoken('Use the other folder, please.', MENU), { answer: 'text', text: 'Use the other folder, please.' });
  assert.deepEqual(interpretSpoken('option two is fine but not now', MENU), { answer: 'text', text: 'option two is fine but not now' });   // only a whole sentence picks a button
  assert.match(interpretSpoken('option 7', MENU).error, /no option 7/);
  assert.match(interpretSpoken('', MENU).error, /Nothing was heard/); assert.match(interpretSpoken(null, MENU).error, /Nothing was heard/);
  const fixed = parsePrompt('Allow this?\n 1. Allow once\n 2. Skip\n');
  assert.match(interpretSpoken('something else', fixed).error, /fixed choices/);
  assert.match(interpretSpoken('maybe', parsePrompt('Overwrite? (y/n)')).error, /yes or no/);
  const text = parsePrompt('What is the file called?\n> ');
  assert.deepEqual(interpretSpoken('one', text), { answer: 'text', text: 'one' });       // a plain question: every word is the answer
  assert.deepEqual(interpretSpoken('no', text), { answer: 'text', text: 'no' });
});

test('BL51 answerSpoken: needs a fresh target on the same question; answers by option or words; never approves a risky request', async () => {
  const { w, b, id } = world();
  assert.equal(b.hasTarget(), false);
  assert.match((await b.answerSpoken('option one')).note, /No agent is selected/);
  b.setTarget({ pane_id: 'w1:p1', prompt_id: id });
  assert.equal(b.hasTarget(), true);
  const r = await b.answerSpoken('Option one.');
  assert.equal(r.ok, true); assert.deepEqual(w.keys, ['1']); assert.equal(r.name, 'bob');
  // the agent is working again: nothing is blocked, so spoken words are not an answer any more
  assert.equal(b.hasTarget(), false);
  // the question changed since the page last told us
  const c = world(); c.b.setTarget({ pane_id: 'w1:p1', prompt_id: '000000000000' });
  const x = await c.b.answerSpoken('yes'); assert.equal(x.ok, false); assert.match(x.note, /question changed/); assert.equal(sendCalls(c.w).length, 0);
  // risky: spoken yes does not approve; "no" still declines
  const t = CLAUDE('rm -rf build'), d = world({ text: t }); d.b.setTarget({ pane_id: 'w1:p1', prompt_id: d.id });
  const y = await d.b.answerSpoken('yes'); assert.equal(y.ok, false); assert.match(y.note, /Spoken answers do not approve risky/); assert.equal(sendCalls(d.w).length, 0);
  const n = await d.b.answerSpoken('no'); assert.equal(n.ok, true); assert.deepEqual(d.w.keys, ['Escape']);
  // typed words go through the free-text option
  const e = world(); e.b.setTarget({ pane_id: 'w1:p1', prompt_id: e.id });
  const z = await e.b.answerSpoken('use the other folder'); assert.equal(z.ok, true); assert.deepEqual(e.w.keys, ['3', 'Enter']); assert.deepEqual(e.w.typed, ['use the other folder']);
});

test('BL52 a target lapses after two minutes and can be cleared; bad targets are refused', async () => {
  let t = 1000; const w = world().w; void w;
  const base = world();
  const b = createBlocked({ client: { request: async (m, p) => (m === 'pane.read' ? { read: { text: CLAUDE() } } : {}) }, getModel: () => ({ workspaces: [{ id: 'w1', label: 'A', tabs: [{ id: 't', label: 'T', panes: [{ id: 'w1:p1', agent: 'claude', name: 'bob', status: 'blocked' }] }] }] }), now: () => t, sleep: async () => {}, settleMs: 0 });
  b.setTarget({ pane_id: 'w1:p1', prompt_id: base.id }); assert.equal(b.hasTarget(), true);
  t += TARGET_TTL_MS + 1; assert.equal(b.hasTarget(), false);
  b.setTarget({ pane_id: 'w1:p1', prompt_id: base.id }); b.setTarget(null); assert.equal(b.hasTarget(), false);
  assert.throws(() => b.setTarget({ pane_id: 'bad id', prompt_id: base.id }), BlockedError);
  assert.throws(() => b.setTarget({ pane_id: 'w1:p1', prompt_id: 'zz' }), BlockedError);
});

test('BL53 route /api/blocked/target: sets and clears the target; bad input is a 400; nothing is typed', async () => {
  const { w, b, id } = world();
  await withApi(async s => {
    assert.equal((await s.post('/api/blocked/target', { pane_id: 'w1:p1', prompt_id: id })).status, 200); assert.equal(b.hasTarget(), true);
    assert.equal((await s.post('/api/blocked/target', { pane_id: null })).status, 200); assert.equal(b.hasTarget(), false);
    for (const body of [{ pane_id: 'x y', prompt_id: id }, { pane_id: 'w1:p1' }, { pane_id: 'w1:p1', prompt_id: 'nope' }, { pane_id: 7, prompt_id: id }]) assert.equal((await s.post('/api/blocked/target', body)).status, 400, JSON.stringify(body));
    assert.equal(sendCalls(w).length, 0);
  }, { blocked: b });
  await withApi(async s => { assert.equal((await s.post('/api/blocked/target', { pane_id: null })).status, 501); });
});
