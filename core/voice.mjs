import { spawn as realSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVoiceRules } from './voice_rules.mjs';

export const START_TIMEOUT_MS = 5000;
export const STOP_GRACE_MS = 2000;
export const LEVEL_INTERVAL_MS = 100;
export const PARTIAL_INTERVAL_MS = 50;
export const MAX_LINE_BYTES = 64 * 1024;
export const MAX_BAD_LINES = 20;
const MAX_SECONDS_DEFAULT = 180;
const LOCALE_RE = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2}$/;

export const INPUT_RE = /^[A-Za-z0-9][A-Za-z0-9 :._()+,/-]{0,199}$/;
export const VOCAB_MAX = 100;
export const VOCAB_WORD_MAX = 60;

/**
 * Names the recogniser should expect (spaces, tabs, agents), made safe for one command-line argument.
 * @param {unknown} list
 * @returns {string[]}
 */
export function cleanVocab(list) {
  const out = [], seen = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    if (typeof v !== 'string') continue;
    const w = v.replace(/[|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
    const key = w.toLowerCase();
    if (!w || w.length > VOCAB_WORD_MAX || w.startsWith('-') || seen.has(key)) continue;
    seen.add(key); out.push(w);
    if (out.length >= VOCAB_MAX) break;
  }
  return out;
}
const AUTH_WORDS = ['authorized', 'denied', 'restricted', 'notDetermined'];
const authWord = v => (AUTH_WORDS.includes(v) ? v : 'unknown');

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: h => clearTimeout(h) };

/** @param {{speech?:string, microphone?:string, speechNeeded?:boolean}} [o] */
export function permissionHint({ speech, microphone, speechNeeded = true } = {}) {
  const parts = [];
  if (!speechNeeded) {
    if (microphone === 'denied' || microphone === 'restricted') return 'Turn on the microphone in System Settings > Privacy & Security > Microphone. Speech is recognised on this Mac, so no other permission is needed.';
    return 'macOS has not asked for the microphone yet. Press "Allow microphone and speech" and answer Allow. Speech is recognised on this Mac, so no other permission is needed.';
  }
  if (speech === 'denied' || speech === 'restricted') parts.push('Turn on Speech Recognition for herdr Command Center in System Settings > Privacy & Security > Speech Recognition.');
  if (microphone === 'denied' || microphone === 'restricted') parts.push('Turn on the microphone in System Settings > Privacy & Security > Microphone.');
  if (speech === 'notDetermined' || microphone === 'notDetermined') parts.push('macOS has not asked yet. Press "Allow microphone and speech" and answer the two macOS questions.');
  return parts.join(' ') || 'Check Speech Recognition and Microphone permission in System Settings > Privacy & Security.';
}

/**
 * @param {{
 *   bin?: string, rules?: ReturnType<typeof createVoiceRules>, onSend?: (...args: any[]) => any, allowStub?: boolean,
 *   spawn?: (...args: any[]) => any, clock?: {now():number, setTimeout(fn:(...args:any[])=>any, ms:number):any, clearTimeout(h:any):void}, env?: Record<string, any>,
 *   startTimeoutMs?: number, stopGraceMs?: number, levelIntervalMs?: number, rulesOptions?: Record<string, any>,
 * }} o
 */
export function createVoice({ bin, rules, onSend, allowStub = false, spawn = realSpawn, clock = realClock, env = process.env, startTimeoutMs = START_TIMEOUT_MS, stopGraceMs = STOP_GRACE_MS, levelIntervalMs = LEVEL_INTERVAL_MS, rulesOptions = {} } = {}) {
  const machine = rules ?? createVoiceRules({ clock, onSend, ...rulesOptions });
  const observers = new Set();
  let child = null;
  let run = null;
  let tmpDir = null;
  let lastLevelAt = -Infinity;

  const notify = event => { for (const f of [...observers]) { try { f(event); } catch { /* observers must not break the manager */ } } };
  const offRules = machine.subscribe(snap => notify({ type: 'state', state: snap }));

  function childEnv() {
    const e = { PATH: '/usr/bin:/bin', HOME: env.HOME ?? os.homedir(), LANG: env.LANG ?? 'en_US.UTF-8' };
    return e;   // nothing else is passed on: in particular no CC_LISTEN_ALLOW_PROMPT and no secrets
  }

  function cleanupTmp() { if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ } tmpDir = null; } }

  function endRun() {
    if (!run) return;
    for (const k of ['startTimer', 'stopTimer', 'killTimer', 'hangTimer', 'partialTimer']) if (run[k] != null) { clock.clearTimeout(run[k]); run[k] = null; }
    run = null; child = null; cleanupTmp();
  }

  function kill(signal) { try { child?.kill(signal); } catch { /* already gone */ } }

  function buildArgs(o) {
    const args = [];
    if (o.mode === 'stub') args.push('--stub', o.stubPath);
    else if (o.mode === 'file') args.push('--file', o.file);
    if (o.locale) args.push('--locale', o.locale);
    if (o.inputDevice) args.push('--input', o.inputDevice);
    if (o.allowServer) args.push('--allow-server');
    const words = o.mode === 'stub' ? [] : cleanVocab(o.vocab);
    if (words.length) args.push('--vocab', words.join('|'));
    args.push('--max-seconds', String(Math.max(1, Math.ceil(o.maxSeconds ?? MAX_SECONDS_DEFAULT))));
    if (o.mode === 'stub' && o.stubDelayMs != null) args.push('--stub-delay-ms', String(o.stubDelayMs));
    return args;
  }

  function validate(o) {
    if (o === null || typeof o !== 'object') return 'options must be an object';
    if (!['live', 'stub', 'file'].includes(o.mode ?? 'live')) return 'mode must be live, stub or file';
    if (o.locale != null && (typeof o.locale !== 'string' || !LOCALE_RE.test(o.locale))) return 'locale looks wrong';
    if (o.vocab != null && !Array.isArray(o.vocab)) return 'vocab must be a list of names';
    if (o.inputDevice != null && (typeof o.inputDevice !== 'string' || !INPUT_RE.test(o.inputDevice))) return 'microphone id looks wrong';
    if (o.mode === 'file' && (typeof o.file !== 'string' || !path.isAbsolute(o.file) || o.file.includes('\0'))) return 'file must be an absolute path';
    if (o.mode === 'stub') {
      // Stub mode turns a piece of text into a "transcript". It exists for tests and smoke runs only: the app leaves allowStub off,
      // and a caller never chooses the file (the text goes into this manager's own temp file).
      if (!allowStub) return 'stub mode is only for tests';
      if (o.stubPath !== undefined) return 'stubPath is not accepted';
      if (typeof o.stubText !== 'string') return 'stub needs stubText';
    }
    if (o.maxSeconds != null && !(Number.isFinite(o.maxSeconds) && o.maxSeconds > 0 && o.maxSeconds <= 600)) return 'maxSeconds must be between 1 and 600';
    if (o.stubDelayMs != null && !(Number.isInteger(o.stubDelayMs) && o.stubDelayMs >= 0 && o.stubDelayMs <= 5000)) return 'stubDelayMs must be 0 to 5000';
    return null;
  }

  function flushPartial(r = run) {
    if (!r) return;
    if (r.partialTimer != null) { clock.clearTimeout(r.partialTimer); r.partialTimer = null; }
    if (r.pendingPartial == null) return;
    const text = r.pendingPartial; r.pendingPartial = null; r.lastPartialAt = clock.now();
    machine.partial(text, { id: r.utterance });
  }

  function onLine(line, myRun) {
    if (run !== myRun) return;
    let msg;
    try { msg = JSON.parse(line); } catch { myRun.bad++; if (myRun.bad > MAX_BAD_LINES) abort('bad_output', 'the helper printed too much that is not JSON'); return; }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') { myRun.bad++; if (myRun.bad > MAX_BAD_LINES) abort('bad_output', 'the helper printed too much that is not a message'); return; }
    const text = typeof msg.text === 'string' ? msg.text : '';
    switch (msg.type) {
      case 'ready':
        myRun.ready = true; if (myRun.startTimer != null) { clock.clearTimeout(myRun.startTimer); myRun.startTimer = null; }
        notify({ type: 'helper', ready: { mode: String(msg.mode ?? '').slice(0, 20), locale: String(msg.locale ?? '').slice(0, 40), onDevice: msg.onDevice === true, engine: ['analyzer', 'legacy'].includes(msg.engine) ? msg.engine : null } });
        break;
      case 'partial': {
        const now = clock.now(), since = now - (myRun.lastPartialAt ?? -Infinity);
        if (since >= PARTIAL_INTERVAL_MS && myRun.pendingPartial == null) { myRun.lastPartialAt = now; machine.partial(text, { id: myRun.utterance }); break; }
        myRun.pendingPartial = text;
        if (myRun.partialTimer == null) myRun.partialTimer = clock.setTimeout(() => { myRun.partialTimer = null; if (run === myRun) flushPartial(myRun); }, Math.max(1, PARTIAL_INTERVAL_MS - since));
        break;
      }
      case 'final': flushPartial(myRun); myRun.sawFinal = true; machine.final(text, { id: myRun.utterance }); break;
      case 'level': {
        const v = Number(msg.value);
        const now = clock.now();
        if (Number.isFinite(v) && now - lastLevelAt >= levelIntervalMs) { lastLevelAt = now; notify({ type: 'level', value: Math.max(0, Math.min(1, v)) }); }
        break;
      }
      case 'error': {
        flushPartial(myRun);
        myRun.sawError = true;
        const code = String(msg.code ?? 'error');
        if (code === 'not_authorized' || code === 'on_device_unavailable') {
          machine.blocked(code, code === 'not_authorized' ? permissionHint({ speech: msg.speech, microphone: msg.microphone, speechNeeded: msg.speechNeeded !== false }) : 'On-device recognition is not available for this language. Allow Apple servers in Voice settings, or pick another language.');
        } else machine.fail(code, String(msg.message ?? ''));
        break;
      }
      default: break;
    }
  }

  function abort(code, message) {
    kill('SIGKILL');
    machine.fail(code, message);
  }

  function attach(c, myRun) {
    let buf = '';
    c.stdout.setEncoding?.('utf8');
    c.stdout.on('data', d => {
      if (run !== myRun) return;
      buf += d;
      if (buf.length > MAX_LINE_BYTES && buf.indexOf('\n') < 0) { buf = ''; abort('bad_output', 'the helper printed a line that is far too long'); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.length > MAX_LINE_BYTES) { abort('bad_output', 'the helper printed a line that is far too long'); return; }
        if (line.trim()) onLine(line, myRun);
      }
    });
    c.stderr?.setEncoding?.('utf8');
    c.stderr?.on('data', d => { myRun.stderr = (myRun.stderr + d).slice(-2000); });
    c.stdin?.on?.('error', () => { /* helper already gone */ });
    c.on('error', e => {
      if (run !== myRun) return;
      const missing = e.code === 'ENOENT' || e.code === 'EACCES';
      machine.fail(missing ? 'helper_missing' : 'helper_failed', missing ? 'cc-listen is not built; run native/cc-listen/build.sh' : String(e.message).slice(0, 200));
      endRun();
    });
    c.on('close', (code, signal) => {
      if (run !== myRun) return;
      flushPartial(myRun);
      const st = machine.snapshot().state;
      const waiting = st === 'listening' || st === 'hearing' || st === 'processing';
      if (waiting) {
        if (myRun.sawError) { /* the error line already moved the machine */ }
        else if (code === 0 && !myRun.sawFinal) machine.fail('no_final', 'the helper finished without a final transcript');
        else if (code !== 0 || signal) machine.fail('helper_crashed', `cc-listen exited (${signal ?? `code ${code}`})${myRun.stderr ? `: ${myRun.stderr.trim().slice(-160)}` : ''}`);
      }
      endRun();
    });
  }

  const api = {
    rules: machine,
    snapshot: () => machine.snapshot(),
    isRunning: () => child !== null,
    pid: () => child?.pid ?? null,
    subscribe(fn) { observers.add(fn); return () => observers.delete(fn); },

    /**
     * Push-to-talk pressed: start the helper. Resolves true if started.
     * @param {{mode?:'live'|'stub'|'file', stubText?:string, stubDelayMs?:number, file?:string, locale?:string, allowServer?:boolean, maxSeconds?:number}} [o]
     */
    start(o = {}) {
      if (child) return false;
      const bad = validate(o);
      if (bad) { machine.listenStart(); machine.fail('bad_options', bad); return false; }
      if (!machine.listenStart()) return false;
      if (!fs.existsSync(bin)) { machine.fail('helper_missing', 'cc-listen is not built; run native/cc-listen/build.sh'); return false; }
      /** @type {Record<string, any>} */
      const opts = { ...o, mode: o.mode ?? 'live' };
      if (opts.mode === 'stub') {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-voice-'));
        opts.stubPath = path.join(tmpDir, 'stub.txt');
        fs.writeFileSync(opts.stubPath, opts.stubText.slice(0, 60000));
      }
      const myRun = { utterance: machine.snapshot().id, bad: 0, ready: false, sawFinal: false, sawError: false, stderr: '', startTimer: null, stopTimer: null, killTimer: null, hangTimer: null };
      run = myRun;
      try { child = spawn(bin, buildArgs(opts), { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch (e) { machine.fail('helper_failed', String(e.message).slice(0, 200)); endRun(); return false; }
      attach(child, myRun);
      myRun.startTimer = clock.setTimeout(() => { myRun.startTimer = null; if (run === myRun && !myRun.ready) abort('start_timeout', 'the helper did not start in time'); }, startTimeoutMs);
      myRun.hangTimer = clock.setTimeout(() => { myRun.hangTimer = null; if (run === myRun) abort('helper_hung', 'the helper ran far longer than allowed'); }, ((opts.maxSeconds ?? MAX_SECONDS_DEFAULT) + 10) * 1000);
      return true;
    },

    stop() {
      flushPartial();
      if (!machine.listenStop()) return false;
      const myRun = run;
      if (!myRun || !child) return true;
      try { child.stdin?.write('stop\n'); } catch { /* ignore */ }
      myRun.stopTimer = clock.setTimeout(() => {
        myRun.stopTimer = null; if (run !== myRun) return;
        kill('SIGTERM');
        myRun.killTimer = clock.setTimeout(() => { myRun.killTimer = null; if (run === myRun) { kill('SIGKILL'); machine.fail('helper_hung', 'the helper did not stop'); } }, stopGraceMs);
      }, stopGraceMs);
      return true;
    },

    toggle(o) {
      const st = machine.snapshot().state;
      if (st === 'listening' || st === 'hearing') return api.stop();
      if (st === 'processing') return false;
      if (st === 'heard' || st === 'needs_click' || st === 'editing') return machine.cancel();
      return api.start(o);
    },

    cancel() { if (child) { const myRun = run; kill('SIGKILL'); machine.cancel(); if (run === myRun) endRun(); return true; } return machine.cancel(); },
    approve: () => machine.approve(),
    sendNow() {
      const st = machine.snapshot().state;
      if (st === 'heard') return machine.approve();
      if (st === 'listening' || st === 'hearing') { machine.sendWhenHeard(); return api.stop(); }
      if (st === 'processing') return machine.sendWhenHeard();
      return false;
    },
    beginEdit: () => machine.beginEdit(),
    commitEdit: t => machine.commitEdit(t),
    setKind: k => machine.setKind(k),
    clearKind: () => machine.clearKind(),
    setTarget: t => machine.setTarget(t),
    submitText: (t, o) => machine.submitText(t, o),
    reset() { if (child) { kill('SIGKILL'); endRun(); } return machine.reset(); },

    authStatus({ timeoutMs = 5000 } = {}) {
      return new Promise(resolve => {
        if (!fs.existsSync(bin)) return resolve({ error: 'helper_missing' });
        let out = '', done = false;
        const finish = v => { if (done) return; done = true; clock.clearTimeout(timer); resolve(v); };
        let c;
        try { c = spawn(bin, ['--auth-status'], { env: childEnv(), stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return resolve({ error: 'helper_failed' }); }
        const timer = clock.setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } finish({ error: 'timeout' }); }, timeoutMs);
        c.stdout.setEncoding?.('utf8');
        c.stdout.on('data', d => { if (out.length < MAX_LINE_BYTES) out += d; });
        c.on('error', () => finish({ error: 'helper_failed' }));
        c.on('close', () => {
          for (const l of out.split('\n')) { try { const m = JSON.parse(l); if (m?.type === 'auth') return finish({ speech: authWord(m.speech), microphone: authWord(m.microphone), locale: String(m.locale ?? '').slice(0, 40), speechNeeded: m.speechNeeded !== false, onDeviceSupported: m.onDeviceSupported === true, recognizerAvailable: m.recognizerAvailable === true }); } catch { /* next line */ } }
          finish({ error: 'bad_output' });
        });
      });
    },

    listInputs({ timeoutMs = 5000 } = {}) {
      return new Promise(resolve => {
        if (!fs.existsSync(bin)) return resolve({ error: 'helper_missing' });
        let out = '', done = false, c;
        const finish = v => { if (done) return; done = true; clock.clearTimeout(timer); resolve(v); };
        try { c = spawn(bin, ['--list-inputs'], { env: childEnv(), stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return resolve({ error: 'helper_failed' }); }
        const timer = clock.setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } finish({ error: 'timeout' }); }, timeoutMs);
        c.stdout.setEncoding?.('utf8');
        c.stdout.on('data', d => { if (out.length < MAX_LINE_BYTES) out += d; });
        c.on('error', () => finish({ error: 'helper_failed' }));
        c.on('close', () => {
          for (const l of out.split('\n')) {
            try {
              const m = JSON.parse(l);
              if (m?.type === 'inputs' && Array.isArray(m.devices)) {
                const devices = m.devices.filter(d => d && typeof d.uid === 'string' && INPUT_RE.test(d.uid)).slice(0, 40).map(d => ({ uid: d.uid, name: String(d.name ?? d.uid).slice(0, 120) }));
                return finish({ devices, default: typeof m.default === 'string' && INPUT_RE.test(m.default) ? m.default : null });
              }
            } catch { /* next line */ }
          }
          finish({ error: 'bad_output' });
        });
      });
    },

    /**
     * Ask macOS for Speech Recognition and Microphone access. The ONLY place that lets the helper show the prompts:
     * it is reached from one button in the page, never from a transcript. Resolves the auth object, or {error}.
     * When both are granted a "blocked" state is cleared so the next click on the mic just works.
     */
    requestPermission({ timeoutMs = 125000 } = {}) {
      return new Promise(resolve => {
        if (!fs.existsSync(bin)) return resolve({ error: 'helper_missing' });
        if (child) return resolve({ error: 'busy' });
        let out = '', done = false, c;
        const finish = v => {
          if (done) return; done = true; clock.clearTimeout(timer);
          if (v && (v.speech === 'authorized' || v.speechNeeded === false) && v.microphone === 'authorized' && machine.snapshot().state === 'blocked') machine.reset();
          notify({ type: 'permission', auth: v });
          resolve(v);
        };
        try { c = spawn(bin, ['--request-auth'], { env: { ...childEnv(), CC_LISTEN_ALLOW_PROMPT: '1' }, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return resolve({ error: 'helper_failed' }); }
        const timer = clock.setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } finish({ error: 'timeout' }); }, timeoutMs);
        c.stdout.setEncoding?.('utf8');
        c.stdout.on('data', d => { if (out.length < MAX_LINE_BYTES) out += d; });
        c.on('error', () => finish({ error: 'helper_failed' }));
        c.on('close', () => {
          for (const l of out.split('\n')) { try { const m = JSON.parse(l); if (m?.type === 'auth') return finish({ speech: authWord(m.speech), microphone: authWord(m.microphone), locale: String(m.locale ?? '').slice(0, 40), speechNeeded: m.speechNeeded !== false }); } catch { /* next line */ } }
          finish({ error: 'bad_output' });
        });
      });
    },

    dispose() { offRules(); if (child) { kill('SIGKILL'); endRun(); } machine.dispose(); observers.clear(); },
  };
  return api;
}
