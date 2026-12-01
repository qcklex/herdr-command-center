// The voice `rev` rule on the main page: one connection at a time. Fake DOM, nothing starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, BOARD, CONN } from './ui_fakedom.mjs';

const FEATURES = { ok: true, api: 1, features: { voice: true, commands: true, actions: true, armed: true, todoActions: false, paneActions: false }, limits: { maxText: 8000, maxLabel: 80 }, armedTotalMs: 300000, voiceSettings: { language: 'system', onDevice: true, shortcut: 'Option+Space' } };
const snap = (o = {}) => ({ state: 'idle', id: 1, text: '', partial: '', kind: null, kindSource: null, needsClick: false, safety: null, countdown: null, edited: false, error: null, blocked: null, last: null, reason: null, ...o });
async function up() {
  const t = boot({ route: (m, p) => {
    if (p === '/api/features') return { json: FEATURES };
    if (p.startsWith('/api/commands')) return { json: { ok: true, commands: [] } };
    if (p === '/api/armed') return { json: { ok: true, armed: { armed: false, totalMs: 300000, remainingMs: 0, reason: null } } };
    if (p === '/api/action/list') return { json: { ok: true, actions: [] } };
    return null;
  } });
  t.push({ model: BOARD(['Alpha']), connection: CONN, api: 1 });
  await t.settle();
  return t;
}
const voice = (t, s) => t.es().send('voice', { type: 'state', state: s });

test('RV01 a lower rev on the same stream is dropped, an equal or higher one applies', async () => {
  const t = await up();
  voice(t, snap({ state: 'listening', id: 3, rev: 10 }));
  voice(t, snap({ state: 'hearing', id: 3, rev: 9, partial: 'late' }));
  assert.equal(t.$('vword').textContent, 'Listening');
  voice(t, snap({ state: 'hearing', id: 3, rev: 10, partial: 'same rev' }));
  assert.equal(t.$('vword').textContent, 'Hearing you');
});

test('RV02 the same EventSource opening again (the browser retried) forgets the rev', async () => {
  const t = await up();
  voice(t, snap({ state: 'listening', id: 90, rev: 500 }));
  t.es().onerror(); t.es().open();
  voice(t, snap({ state: 'hearing', id: 1, rev: 1, partial: 'fresh app' }));
  assert.equal(t.$('vword').textContent, 'Hearing you');
});

test('RV03 a new EventSource after the old one closed forgets the rev', async () => {
  const t = await up();
  voice(t, snap({ state: 'listening', id: 90, rev: 500 }));
  const old = t.es(); old.readyState = 2; old.onerror(); t.advance(1000);
  assert.notEqual(t.es(), old);
  t.es().open();
  voice(t, snap({ state: 'hearing', id: 1, rev: 1, partial: 'fresh app' }));
  assert.equal(t.$('vword').textContent, 'Hearing you');
});

test('RV04 junk revs never block a frame and never move the last rev', async () => {
  const t = await up();
  voice(t, snap({ state: 'listening', id: 3, rev: 10 }));
  for (const rev of ['x', NaN, -5, 1.5, null, {}, [], 1e30]) voice(t, snap({ state: 'hearing', id: 3, rev, partial: 'junk ' + String(rev).slice(0, 5) }));
  assert.equal(t.$('vword').textContent, 'Hearing you');
  voice(t, snap({ state: 'listening', id: 3, rev: 9 }));
  assert.equal(t.$('vword').textContent, 'Hearing you', 'rev 9 is still older than 10');
});
