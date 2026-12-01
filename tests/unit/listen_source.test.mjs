// N3: static guards on native/cc-listen. The helper must never be able to show a permission prompt by accident,
// never save audio, and tests must never opt in to prompting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const src = fs.readFileSync(path.join(root, 'native/cc-listen/main.swift'), 'utf8');
const code = src.replace(/\/\/.*$/gm, '');

test('L01 the only calls that can prompt sit inside requestAuthFlow, after the env guard', () => {
  assert.equal((code.match(/requestAuthorization/g) ?? []).length, 1);
  assert.equal((code.match(/requestAccess/g) ?? []).length, 1);
  const fn = code.slice(code.indexOf('func requestAuthFlow'));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3);
  assert.ok(body.includes('requestAuthorization') && body.includes('requestAccess'));
  assert.ok(body.indexOf('CC_LISTEN_ALLOW_PROMPT') !== -1 && body.indexOf('CC_LISTEN_ALLOW_PROMPT') < body.indexOf('requestAuthorization'));
  assert.match(body, /exit: 4/);
});

test('L02 recognising modes check authorisation first and refuse with exit 3', () => {
  const make = code.slice(code.indexOf('func makeRecognizer'));
  assert.ok(make.indexOf('guard status == "authorized"') !== -1 && make.indexOf('guard status == "authorized"') < make.indexOf('SFSpeechRecognizer(locale'));
  const live = code.slice(code.indexOf('func runLive'));
  assert.ok(live.indexOf('mic == "authorized"') !== -1 && live.indexOf('mic == "authorized"') < live.indexOf('AVAudioEngine()'));
  assert.ok(live.indexOf('makeRecognizer()') < live.indexOf('AVAudioEngine()'));
  assert.match(code, /exit: 3/);
});

test('L03 stub mode and the status probe never touch Speech or the microphone beyond reading status', () => {
  const stub = code.slice(code.indexOf('func runStub'), code.indexOf('if let p = stubPath'));
  for (const bad of [/SFSpeech/, /AVAudioEngine/, /AVCaptureDevice/, /makeRecognizer/]) assert.doesNotMatch(stub, bad, String(bad));
});

test('L04 audio is never written: no file or audio-file writers anywhere (reading a clip to transcribe it is allowed)', () => {
  for (const bad of [/AVAudioFile(?!\(forReading)/, /AVAudioFile\([^)]*forWriting/, /createFile/, /\.write\(to:/, /FileHandle\(forWritingAtPath/, /AVAudioRecorder/, /AVAssetWriter/, /NSData.*write/, /fopen\(/]) assert.doesNotMatch(code, bad, String(bad));
});

test('L05 on-device recognition is required unless --allow-server is given', () => {
  assert.match(code, /requiresOnDeviceRecognition = true/);
  assert.match(code, /on_device_unavailable/);
});

test('L06 the Info.plist carries both usage strings and the build embeds it', () => {
  const plist = fs.readFileSync(path.join(root, 'native/cc-listen/Info.plist'), 'utf8');
  assert.match(plist, /NSMicrophoneUsageDescription/);
  assert.match(plist, /NSSpeechRecognitionUsageDescription/);
  const build = fs.readFileSync(path.join(root, 'native/cc-listen/build.sh'), 'utf8');
  assert.match(build, /-sectcreate/);
  assert.match(build, /swiftc/);
  assert.doesNotMatch(build, /\b(npm|brew|pip|curl|sudo)\b/);
});

test('L07 no test file opts in to prompting', () => {
  for (const dir of ['tests/unit', 'tests/isolated', 'tests/harness']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (f === 'listen_source.test.mjs') continue;
      const body = fs.readFileSync(path.join(root, dir, f), 'utf8');
      assert.doesNotMatch(body, /CC_LISTEN_ALLOW_PROMPT\s*[:=]\s*['"]?1/, `${dir}/${f} must never set CC_LISTEN_ALLOW_PROMPT`);
      assert.doesNotMatch(body, /spawn[^\n]*--request-auth[^\n]*CC_LISTEN_ALLOW_PROMPT/, `${dir}/${f}`);
    }
  }
});

test('L08 fixture clips are 16 kHz mono 16-bit WAVs with an expected transcript beside them', () => {
  const dir = path.join(root, 'tests/fixtures/voice');
  const wavs = fs.readdirSync(dir).filter(f => f.endsWith('.wav'));
  assert.ok(wavs.length >= 4);
  for (const w of wavs) {
    const b = fs.readFileSync(path.join(dir, w));
    assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.toString('ascii', 8, 12), 'WAVE');
    assert.equal(b.readUInt16LE(22), 1, `${w} mono`); assert.equal(b.readUInt32LE(24), 16000, `${w} rate`); assert.equal(b.readUInt16LE(34), 16, `${w} bits`);
    assert.ok(b.length > 10000 && b.length < 200000, `${w} size`);
    assert.ok(fs.readFileSync(path.join(dir, w.replace('.wav', '.txt')), 'utf8').trim().length > 5);
  }
});

test('LS-IN the helper taps the microphone with its real input format and says so when a device gives nothing or only silence', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native/cc-listen/main.swift'), 'utf8');
  assert.match(src, /input\.inputFormat\(forBus: 0\)/);                 // not outputFormat: after choosing another device that one stays stale and the tap gets no sound
  assert.doesNotMatch(src, /let format = input\.outputFormat/);
  assert.match(src, /"no_audio"/); assert.match(src, /"silent_input"/);   // plain messages instead of listening to nothing
});

test('LS-SEG the helper keeps listening through pauses: a finished segment starts the next one, and only "stop" gives the one final text', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native/cc-listen/main.swift'), 'utf8');
  assert.match(src, /func startSegment\(\)/); assert.match(src, /func nextSegment\(/);
  assert.match(src, /var committed = ""/);                    // the text of segments that already finished is kept
  assert.match(src, /restarts\.count > 6/);                   // a failing recogniser is reported, not restarted for ever
  assert.match(src, /if isStopped \{[\s\S]{0,200}emit\(\["type": "final"/);   // the final is only sent after a stop
});

test('LS-ENG the helper picks Apple\'s newer on-device engine only when its model is already installed, downloads a model only when run with --install-model, and keeps the older one as the fallback', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native/cc-listen/main.swift'), 'utf8');
  assert.match(src, /SpeechTranscriber\.installedLocales/);                       // only what is already on the Mac
  assert.equal((src.match(/assetInstallationRequest|downloadAndInstall/g) ?? []).length, 2);   // one download path only
  const install = src.slice(src.indexOf('func installModel()'), src.indexOf('func joinText('));
  assert.match(install, /assetInstallationRequest[\s\S]*downloadAndInstall/);
  assert.equal((src.match(/installModel\(\)/g) ?? []).length, 2);
  assert.match(src, /if wantInstallModel \{\n {4}guard #available\(macOS 26\.0, \*\) else [^\n]*\n {4}installModel\(\)\n\}/);   // only on the flag
  for (const f of ['core/voice.mjs', 'core/app.mjs', 'electron/main.mjs']) assert.doesNotMatch(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', f), 'utf8'), /install-model/);   // the app never downloads a model by itself
  assert.match(src, /--engine auto\|analyzer\|legacy/);
  assert.match(src, /if #available\(macOS 26\.0, \*\), let loc = pickAnalyzerLocale\(\) \{ runAnalyzerLive\(loc\) \}\nrunLive\(\)/);   // the old engine runs when the new one is not usable
  assert.match(src, /"engine": "analyzer"/); assert.match(src, /"engine": "legacy"/);
});
