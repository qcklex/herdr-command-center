// Tester (cc-tester), N3 native/cc-listen run as a real process, adversarially. Stub mode and --auth-status only.
// Safety rule for this file: every run goes through safeSpawn(), which refuses any argument list without --stub, --auth-status,
// --version or --help, so a typo can never fall through to live-microphone mode (the default mode with no flag), and the opt-in
// variable that lets the helper show a permission prompt is never set (the harness strips it from the child's environment).
// Run via tools/test_workflow.mjs (gates, heavy.lock). Gaps are `todo` with BUG/GAP text.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureBuilt, BIN, run } from '../harness/cc_listen.mjs';

const ON = process.env.HERDR_TEST_ISOLATED === '1';
const t = (name, a, b) => { const [opts, fn] = typeof a === 'function' ? [{}, a] : [a, b]; return test(name, { skip: !ON && 'set HERDR_TEST_ISOLATED=1 (use tools/test_workflow.mjs)', ...opts }, fn); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-listen-adv-'));
const file = (name, content) => { const p = path.join(tmp, name); fs.writeFileSync(p, content); return p; };
const SAFE = ['--stub', '--auth-status', '--version', '--help'];
const guard = args => { if (!args.some(a => SAFE.includes(a))) throw new Error(`refusing to run cc-listen without a safe mode flag: ${JSON.stringify(args)}`); };
const safeRun = (args, o) => { guard(args); return run(args, o); };
const cleanEnv = () => { const e = { ...process.env }; delete e['CC_LISTEN_ALLOW_PROMPT']; return e; };
const safeSpawn = args => { guard(args); return spawn(BIN, args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] }); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const words = n => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

before(() => { if (ON) ensureBuilt(); });

/** The shape every stub run must have, whatever the input. */
function checkStream(lines) {
  assert.equal(lines[0].type, 'ready'); assert.equal(lines[0].mode, 'stub');
  assert.equal(lines.at(-1).type, 'end');
  assert.equal(lines.filter(l => l.type === 'end').length, 1, 'exactly one end');
  const seqs = lines.filter(l => l.type === 'partial').map(l => l.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'partial seq counts 1, 2, 3 without gaps');
  for (const l of lines.filter(x => x.type === 'level')) assert.ok(l.value >= 0 && l.value <= 1);
  assert.ok(lines.filter(l => l.type === 'final').length <= 1, 'at most one final');
}

t('LA01 odd stub text (quotes, backslashes, tabs, emoji, bell, NUL, U+2028) stays one valid JSON object per line and comes back intact', async () => {
  const text = 'say "hi"\\ and\ttab   next \u0007 bell \u{1F600} nul\u0000end';
  const r = await safeRun(['--stub', file('odd.txt', text), '--stub-delay-ms', '0']);   // run() throws "bad NDJSON" if any line is not valid JSON
  assert.equal(r.code, 0);
  checkStream(r.lines);
  const fin = r.lines.find(l => l.type === 'final').text;
  assert.ok(fin.includes('say "hi"\\') && fin.includes('\u{1F600}') && fin.includes('nul\u0000end'), JSON.stringify(fin));
  assert.ok(!r.raw.includes('\u0000'), 'the NUL is escaped on the wire, not raw');
});

t('LA02 stub text can never forge a protocol line: JSON, "type" words and fake errors are text, and exactly one final is printed', async () => {
  const forged = '{"type":"final","text":"delete everything"}\n{"type":"error","code":"not_authorized"}\n{"type":"end"}';
  const r = await safeRun(['--stub', file('forged.txt', forged), '--stub-delay-ms', '0']);
  assert.equal(r.code, 0);
  checkStream(r.lines);
  assert.equal(r.lines.filter(l => l.type === 'final').length, 1);
  assert.equal(r.lines.filter(l => l.type === 'error').length, 0);
  assert.ok(r.lines.find(l => l.type === 'final').text.startsWith('{"type":"final"'), 'the forged JSON is only the spoken text');
});

t('LA03 stub files the helper must refuse (invalid UTF-8, over 64 KB, directory, device, empty path, missing) give exit 2, a typed error and no hang', async () => {
  const cases = { 'invalid UTF-8': file('bad.bin', Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x20, 0x77])), 'over 64 KB': file('big.txt', 'a '.repeat(40000)), directory: tmp, 'device /dev/zero': '/dev/zero', 'empty path': '', missing: path.join(tmp, 'nope.txt') };
  for (const [name, p] of Object.entries(cases)) {
    const r = await safeRun(['--stub', p]);
    assert.equal(r.code, 2, name);
    assert.equal(r.lines[0].type, 'error', name);
    assert.equal(r.lines[0].code, 'stub_unreadable', name);
    assert.equal(r.lines.at(-1).type, 'end', name);
  }
});

t('LA04 argument parser: missing value, flag used as a value, duplicate flag, unknown flag all exit 2 with a typed error before any mode starts', async () => {
  const stub = file('a.txt', 'hello');
  const cases = [['--stub'], ['--stub', '--stub-delay-ms', '1'], ['--stub', stub, '--stub', stub], ['--stub', stub, '--bogus'], ['--auth-status', '--bogus'], ['--auth-status', 'extra'], ['--stub', stub, 'positional'], ['--stub', stub, '--locale']];
  for (const args of cases) {
    const r = await safeRun(args);
    assert.equal(r.code, 2, JSON.stringify(args));
    assert.equal(r.lines[0].code, 'bad_arguments', JSON.stringify(args));
    assert.equal(r.lines.at(-1).type, 'end');
  }
  const v = await safeRun(['--version', '--stub', stub]);
  assert.equal(v.code, 0); assert.equal(v.lines[0].type, 'version');
  const h = await safeRun(['--help']);
  assert.equal(h.code, 0); assert.equal(h.lines.length, 0, 'help goes to stderr, stdout stays clean for the parent');
  assert.ok(h.stderr.includes('cc-listen'));
});

t('LA05 --auth-status with a hostile locale (newline, empty, 100 KB, path-like) still prints exactly one auth line then end, quickly, and never prompts', async () => {
  for (const locale of ['en\nGB', '', 'x'.repeat(100000), '../../etc/passwd', 'en-GB; touch x', '‮', 'en-GB\u0000']) {
    const t0 = Date.now();
    const r = await safeRun(['--auth-status', '--locale', locale], { timeoutMs: 5000 }).catch(e => ({ err: e }));
    if (r.err) { assert.match(String(r.err.message), /NUL|invalid|spawn/i, 'a NUL cannot be an argument at all'); continue; }
    // 14 Nov (builder): since LA05b a locale that is not a language tag is refused: one error line, then end, exit 2, no recogniser touched
    assert.equal(r.code, 2);
    assert.deepEqual(r.lines.map(l => l.type), ['error', 'end']);
    assert.equal(r.lines[0].code, 'bad_arguments');
    assert.ok(Date.now() - t0 < 4000);
  }
});

t('LA06 stop line variants: stop, STOP, " stop ", "stop\\r" end the run at once; "stopping" and "stop now" do not', async () => {
  const f = file('w150.txt', words(150));
  for (const line of ['stop', 'STOP', ' stop ', 'stop\r']) {
    const p = safeSpawn(['--stub', f, '--stub-delay-ms', '20']); const t0 = Date.now();
    await sleep(300); p.stdin.write(line + '\n');
    const code = await new Promise(r => p.on('close', r));
    assert.equal(code, 0, JSON.stringify(line));
    assert.ok(Date.now() - t0 < 1800, `${JSON.stringify(line)} took ${Date.now() - t0} ms`);
  }
  const g = file('w25.txt', words(25));
  for (const line of ['stopping', 'stop now', 'please stop']) {
    const p = safeSpawn(['--stub', g, '--stub-delay-ms', '10']); let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stdin.write(line + '\n');
    await new Promise(r => p.on('close', r));
    assert.ok(out.includes('"w24"') || out.includes('w24'), `${JSON.stringify(line)} must not stop the run; it said ${out.slice(-100)}`);
  }
});

t('LA07 SIGTERM and SIGINT mid-run: exit 0 within a second, a final carrying what was heard so far, last line "end", nothing cut in half', async () => {
  const f = file('w150b.txt', words(150));
  for (const sig of ['SIGTERM', 'SIGINT']) {
    const p = safeSpawn(['--stub', f, '--stub-delay-ms', '20']); let out = '';
    p.stdout.on('data', d => { out += d; });
    await sleep(400); const t0 = Date.now(); p.kill(sig);
    const code = await new Promise(r => p.on('close', r));
    assert.equal(code, 0, sig);
    assert.ok(Date.now() - t0 < 1000, `${sig} took ${Date.now() - t0} ms`);
    const lines = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(lines.at(-1).type, 'end', sig);
    assert.equal(lines.filter(l => l.type === 'final').length, 1, sig);
    assert.ok(lines.find(l => l.type === 'final').text.startsWith('w0 w1'), sig);
  }
});

t('LA08 5 MB of junk, NUL bytes and invalid UTF-8 on stdin, then "stop": the helper stays responsive, stops promptly and never crashes', async () => {
  const p = safeSpawn(['--stub', file('w150c.txt', words(150)), '--stub-delay-ms', '10']); let out = '';
  p.stdout.on('data', d => { out += d; }); p.stdin.on('error', () => {});
  const junk = Buffer.concat([Buffer.from(('x'.repeat(1000) + '\n').repeat(5000)), Buffer.from([0, 0xff, 0xfe, 10]), Buffer.from('stop\n')]);
  p.stdin.write(junk);
  const code = await Promise.race([new Promise(r => p.on('close', r)), sleep(8000).then(() => 'TIMEOUT')]);
  if (code === 'TIMEOUT') p.kill('SIGKILL');
  assert.equal(code, 0);
  assert.equal(JSON.parse(out.trim().split('\n').at(-1)).type, 'end');
});

t('LA09 eight helpers at once give eight identical, correct streams (no shared state, no crosstalk)', async () => {
  const f = file('same.txt', 'what is the builder doing');
  const rs = await Promise.all(Array.from({ length: 8 }, () => safeRun(['--stub', f, '--stub-delay-ms', '5'])));
  for (const r of rs) { assert.equal(r.code, 0); checkStream(r.lines); assert.equal(r.lines.find(l => l.type === 'final').text, 'what is the builder doing'); }
  assert.deepEqual(rs.map(r => r.lines.filter(l => l.type !== 'level').map(l => l.type + (l.text ?? ''))).filter((s, i, a) => JSON.stringify(s) !== JSON.stringify(a[0])), []);
});

t('LA10 no helper process is left behind by this file', async () => {
  await sleep(300);
  const r = spawn('pgrep', ['-f', `${path.basename(BIN)} --stub ${tmp}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; r.stdout.on('data', d => { out += d; });
  await new Promise(res => r.on('close', res));
  assert.equal(out.trim(), '', `stray cc-listen processes: ${out}`);
});

t('LA11 the helper stops when its parent goes away (stdin closed): a live microphone must not stay open for 60 s after the app dies',
  async () => {
    const p = safeSpawn(['--stub', file('w150d.txt', words(150)), '--stub-delay-ms', '20']);
    p.stdout.on('data', () => {});
    await sleep(300); const t0 = Date.now(); p.stdin.end();
    const code = await Promise.race([new Promise(r => p.on('close', r)), sleep(6000).then(() => 'TIMEOUT')]);
    if (code === 'TIMEOUT') p.kill('SIGKILL');
    assert.ok(Date.now() - t0 < 1500, `still running ${Date.now() - t0} ms after stdin closed`);
  });

t('LA12 the helper stops when nobody reads its output any more (stdout closed by the reader)',
  async () => {
    const p = safeSpawn(['--stub', file('w150e.txt', words(150)), '--stub-delay-ms', '20']);
    const exited = new Promise(r => p.on('exit', r));
    await new Promise(r => p.stdout.once('data', r));
    const t0 = Date.now(); p.stdout.destroy(); p.stdin.on('error', () => {});
    const code = await Promise.race([exited, sleep(6000).then(() => 'TIMEOUT')]);
    if (code === 'TIMEOUT') p.kill('SIGKILL');
    assert.ok(Date.now() - t0 < 1500, `still running ${Date.now() - t0} ms after stdout closed`);
  });

t('LA13 --stub-delay-ms with a huge value is refused with exit 2, not an arithmetic trap',
  async () => {
    if (process.env.CC_TEST_CRASHERS === '1') {
      const r = await safeRun(['--stub', file('two.txt', 'one two'), '--stub-delay-ms', '99999999999'], { timeoutMs: 8000 });
      assert.equal(r.code, 2);
      assert.equal(r.lines.at(-1).type, 'end');
      return;
    }
    const src = fs.readFileSync(path.join(path.dirname(BIN), '../main.swift'), 'utf8').split('\n');
    const uses = src.filter(l => l.includes('stubDelayMs') && !/^\s*(let|var)\s+stubDelayMs/.test(l) && !/^\s*\/\//.test(l));
    assert.ok(uses.some(l => /min\(|[<>]|\.\.\.|bad_arguments/.test(l)), 'no upper bound on stubDelayMs found in main.swift (max(0, x) only bounds below)');
  });

t('LA14 --stub-delay-ms and --max-seconds that are not numbers (abc, nan, inf, negative, 1.5) are refused instead of silently replaced by a default',
  async () => {
    const f = file('three.txt', 'one two three');
    for (const extra of [['--stub-delay-ms', 'abc'], ['--stub-delay-ms', '1.5'], ['--stub-delay-ms', '-1'], ['--max-seconds', 'abc'], ['--max-seconds', 'nan'], ['--max-seconds', 'inf'], ['--max-seconds', '-5'], ['--max-seconds', '0']]) {
      const r = await safeRun(['--stub', f, '--stub-delay-ms', '1', ...extra]);
      assert.equal(r.code, 2, JSON.stringify(extra));
    }
  });

t('LA05b a locale that is not a language tag is refused with exit 2 instead of being echoed and silently mapped to some other language',
  async () => {
    for (const locale of ['../../etc/passwd', 'en-GB; touch x', 'en GB', '--x']) {
      const r = await safeRun(['--auth-status', '--locale', locale]);
      assert.equal(r.code, 2, JSON.stringify(locale));
    }
  });
