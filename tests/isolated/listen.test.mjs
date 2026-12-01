// N3: native/cc-listen, run as a real process. Stub mode and the status probe need no permissions.
// Paths that would use Speech Recognition or the microphone only run when macOS already says "authorized";
// otherwise they check the refusal (exit 3, no prompt) or skip with a "needs the user" reason.
// Run via tools/test_workflow.mjs (gates, heavy.lock).
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureBuilt, run, start, authStatus, FIXTURES } from '../harness/cc_listen.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, fn) => test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)' }, fn);
let auth;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-listen-'));
const stubFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };

before(async () => { if (!ON) return; ensureBuilt(); auth = await authStatus(); });

t('C01 --auth-status reports permission names and never prompts', async () => {
  const r = await run(['--auth-status']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines.map(l => l.type), ['auth', 'end']);
  const a = r.lines[0];
  for (const k of ['speech', 'microphone']) assert.ok(['authorized', 'denied', 'restricted', 'notDetermined'].includes(a[k]), `${k}=${a[k]}`);
  assert.equal(typeof a.locale, 'string');
  assert.equal(typeof a.onDeviceSupported, 'boolean');
  assert.equal(typeof a.recognizerAvailable, 'boolean');
  const again = await authStatus();
  assert.deepEqual(again, a, 'asking twice changes nothing');
});

t('C02 --stub replays text as growing partials, then a final, then end (exit 0)', async () => {
  const r = await run(['--stub', stubFile('a.txt', 'restart the builder\n'), '--stub-delay-ms', '2']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines.map(l => l.type).filter((x, i, a) => i === 0 || x !== a[i - 1]).slice(0, 1), ['ready']);
  const ready = r.lines[0];
  assert.deepEqual([ready.type, ready.mode], ['ready', 'stub']);
  const partials = r.lines.filter(l => l.type === 'partial');
  assert.deepEqual(partials.map(p => p.text), ['restart', 'restart the', 'restart the builder']);
  assert.deepEqual(partials.map(p => p.seq), [1, 2, 3]);
  const fin = r.lines.filter(l => l.type === 'final');
  assert.equal(fin.length, 1);
  assert.equal(fin[0].text, 'restart the builder');
  assert.equal(r.lines.at(-1).type, 'end');
  assert.ok(r.lines.indexOf(fin[0]) > r.lines.indexOf(partials.at(-1)));
  for (const l of r.lines.filter(x => x.type === 'level')) assert.ok(l.value >= 0 && l.value <= 1);
});

t('C03 stub: comment lines and blank lines are skipped, several lines join into one utterance', async () => {
  const r = await run(['--stub', stubFile('b.txt', '# a comment\n\nwhat is the\nbuilder doing\n'), '--stub-delay-ms', '1']);
  assert.equal(r.lines.find(l => l.type === 'final').text, 'what is the builder doing');
});

t('C04 stub: an empty file gives an empty final, not a hang', async () => {
  const r = await run(['--stub', stubFile('c.txt', ''), '--stub-delay-ms', '1']);
  assert.equal(r.code, 0);
  assert.equal(r.lines.find(l => l.type === 'final').text, '');
});

t('C05 stub: "!error" lines produce an error event and exit 1', async () => {
  const r = await run(['--stub', stubFile('d.txt', '!error simulated recogniser failure\n')]);
  assert.equal(r.code, 1);
  const e = r.lines.find(l => l.type === 'error');
  assert.equal(e.code, 'stub_error');
  assert.match(e.message, /simulated recogniser failure/);
});

t('C06 stub: a missing file or an oversize file is a clean error (exit 2)', async () => {
  const missing = await run(['--stub', path.join(tmp, 'nope.txt')]);
  assert.equal(missing.code, 2);
  assert.equal(missing.lines.find(l => l.type === 'error').code, 'stub_unreadable');
  const big = await run(['--stub', stubFile('big.txt', 'word '.repeat(20000))]);
  assert.equal(big.code, 2);
  const bin = await run(['--stub', stubFile('bin.txt', Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28]))]);
  assert.equal(bin.code, 2);
});

t('C07 stub: "stop" on stdin ends early with a final of what was said so far', async () => {
  const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
  const h = start(['--stub', stubFile('slow.txt', words), '--stub-delay-ms', '100']);
  await new Promise(r => setTimeout(r, 450));
  h.proc.stdin.write('stop\n');
  const { code } = await h.done;
  assert.equal(code, 0);
  const fin = h.lines.find(l => l.type === 'final');
  assert.ok(fin.text.split(' ').length < 40, fin.text);
  assert.ok(fin.text.startsWith('w0'));
  assert.equal(h.lines.at(-1).type, 'end');
});

t('C08 stub: SIGTERM behaves like stop (clean exit, a final, an end line)', async () => {
  const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
  const h = start(['--stub', stubFile('slow2.txt', words), '--stub-delay-ms', '100']);
  await new Promise(r => setTimeout(r, 400));
  h.proc.kill('SIGTERM');
  const { code, signal } = await h.done;
  assert.equal(signal, null);
  assert.equal(code, 0);
  assert.equal(h.lines.filter(l => l.type === 'final').length, 1);
});

t('C09 stub: closing stdout early does not crash the helper with SIGPIPE', async () => {
  const words = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
  const h = start(['--stub', stubFile('pipe.txt', words), '--stub-delay-ms', '20']);
  await new Promise(r => setTimeout(r, 150));
  h.proc.stdout.destroy();
  const { signal } = await h.done;
  assert.notEqual(signal, 'SIGPIPE');
});

t('C10 --request-auth is refused without the opt-in variable, shows no prompt, exits 4', async () => {
  const r = await run(['--request-auth']);
  assert.equal(r.code, 4);
  assert.equal(r.lines.find(l => l.type === 'error').code, 'prompt_refused');
  assert.deepEqual(await authStatus(), auth, 'permission state is unchanged');
});

t('C11 bad arguments exit 2 with a typed error', async () => {
  for (const args of [['--bogus'], ['--stub'], ['--locale'], ['--file']]) {
    const r = await run(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(r.lines.find(l => l.type === 'error').code, 'bad_arguments');
  }
});

t('C12 --version prints a version line', async () => {
  const r = await run(['--version']);
  assert.equal(r.lines[0].type, 'version');
});

t('C13 --file refuses with exit 3 while Speech Recognition is not authorised, and starts nothing', async () => {
  if (auth.speech === 'authorized') return;   // covered by C15
  const r = await run(['--file', path.join(FIXTURES, 'restart-the-builder.wav')]);
  if (r.lines.find(l => l.type === 'ready')?.engine === 'analyzer') {
    assert.equal(r.code, 0, 'the on-device engine needs no Speech Recognition permission');
    assert.ok(r.lines.some(l => l.type === 'final'));
    assert.deepEqual(await authStatus(), auth, 'nothing was prompted');
    return;
  }
  assert.equal(r.code, 3);
  const e = r.lines.find(l => l.type === 'error');
  assert.equal(e.code, 'not_authorized');
  assert.equal(e.speech, auth.speech);
  assert.ok(!r.lines.some(l => l.type === 'ready'));
  assert.deepEqual(await authStatus(), auth);
});

t('C14 live mode refuses with exit 3 unless both permissions are already granted; it never starts the mic otherwise', async () => {
  if (auth.microphone === 'authorized') return;   // never start a live microphone in a test: the on-device engine needs no Speech permission, so it would listen
  const r = await run([], { stdin: '' });
  assert.equal(r.code, 3);
  assert.equal(r.lines.find(l => l.type === 'error').code, 'not_authorized');
  assert.ok(!r.lines.some(l => l.type === 'ready' || l.type === 'level'));
});

// Transcription of the fixtures: only when macOS has already granted Speech Recognition (nobody can click a prompt at night).
const wer = (ref, hyp) => {
  const a = ref.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean), b = hyp.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean);
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length] / Math.max(1, a.length);
};
for (const clip of ['restart-the-builder', 'status-question', 'remember-roster', 'delete-logs']) {
  t(`C15 --file transcribes ${clip} within tolerance (needs Speech Recognition permission)`, async ctx => {
    if (auth.speech !== 'authorized') return ctx.skip('needs the user: Speech Recognition is not authorised for cc-listen');
    const expected = fs.readFileSync(path.join(FIXTURES, `${clip}.txt`), 'utf8').trim();
    const r = await run(['--file', path.join(FIXTURES, `${clip}.wav`), '--locale', 'en-US'], { timeoutMs: 60000 });
    const fin = r.lines.find(l => l.type === 'final');
    assert.ok(fin, JSON.stringify(r.lines));
    assert.ok(wer(expected, fin.text) <= 0.34, `${clip}: "${fin.text}" vs "${expected}"`);
  });
}
