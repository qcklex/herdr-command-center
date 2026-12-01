// cc-listen: speech to text for herdr Command Center. Prints newline-delimited JSON on stdout.
//
//   cc-listen --auth-status            report permission status. Never asks for anything.
//   cc-listen --stub FILE              no audio: read text from FILE and replay it as partial/final (for tests)
//   cc-listen --file CLIP.wav          transcribe a recorded clip (needs Speech Recognition permission already granted)
//   cc-listen                          live microphone until "stop" on stdin, SIGTERM/SIGINT or --max-seconds
//   cc-listen --install-model         download the on-device model for --locale (macOS 26). Asks for no permission.
//   cc-listen --request-auth           the ONLY path that can show a macOS permission prompt. Refused unless
//                                      CC_LISTEN_ALLOW_PROMPT=1 is set; run by a person, never by a test or an agent.
// Options: --locale en-GB   --allow-server (permit Apple's servers when on-device is unsupported)
//          --max-seconds N  --stub-delay-ms N
//
// Output lines (one JSON object per line):
//   {"type":"ready","mode":"live|file|stub","locale":"en-GB","onDevice":true}
//   {"type":"partial","seq":3,"text":"restart the"}
//   {"type":"final","text":"restart the builder","confidence":0.91}
//   {"type":"level","value":0.42}
//   {"type":"error","code":"not_authorized","message":"...", ...extra}
//   {"type":"auth","speech":"authorized","microphone":"notDetermined","onDeviceSupported":true,"locale":"en-GB","recognizerAvailable":true}
//   {"type":"end"}
// Exit codes: 0 ok, 1 runtime error, 2 bad arguments or unsupported locale, 3 not authorised (nothing was started),
//             4 prompt refused, 5 on-device recognition unavailable and --allow-server not given.
// Audio is never written anywhere; only text leaves this process.
import Foundation
import Speech
import AVFoundation
import CoreAudio
import AudioToolbox

signal(SIGPIPE, SIG_IGN)
setvbuf(stdout, nil, _IOLBF, 0)

// state shared by the stop paths (declared first: emit() can need it)
let stopLock = NSLock()
var stopRequested = false
var stopHandler: (() -> Void)?
var leaving = false
let startParent = getppid()

let outLock = NSLock()
func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]), let s = String(data: data, encoding: .utf8) else { return }
    outLock.lock()
    let failed = fputs(s + "\n", stdout) < 0 || fflush(stdout) != 0
    outLock.unlock()
    // Nobody reads our output any more (EPIPE, SIGPIPE is ignored): stop listening and leave, never keep the microphone open for no one.
    if failed { readerVanished() }
}
func finish(_ code: Int32) -> Never {
    emit(["type": "end"])
    fflush(stdout)
    exit(code)
}
func fail(_ code: String, _ message: String, exit status: Int32 = 1, extra: [String: Any] = [:]) -> Never {
    var o: [String: Any] = ["type": "error", "code": code, "message": message]
    for (k, v) in extra { o[k] = v }
    emit(o)
    finish(status)
}

// ---- arguments
var args = Array(CommandLine.arguments.dropFirst())
func take(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name) else { return nil }
    guard i + 1 < args.count else { fail("bad_arguments", "\(name) needs a value", exit: 2) }
    let v = args[i + 1]; args.removeSubrange(i...(i + 1)); return v
}
func flag(_ name: String) -> Bool { if let i = args.firstIndex(of: name) { args.remove(at: i); return true }; return false }

let wantAuthStatus = flag("--auth-status")
let wantRequestAuth = flag("--request-auth")
let allowServer = flag("--allow-server")
let wantVersion = flag("--version")
let wantHelp = flag("--help")
let stubPath = take("--stub")
let filePath = take("--file")
let wantListInputs = flag("--list-inputs")
let wantInstallModel = flag("--install-model")
let inputUID = take("--input")
// A device id as CoreAudio spells it (letters, digits, space and : . _ - ( ) + /), never a path or option.
if let u = inputUID, u.range(of: "^[A-Za-z0-9][A-Za-z0-9 :._()+,/-]{0,199}$", options: .regularExpression) == nil {
    fail("bad_arguments", "--input must be a device id from --list-inputs", exit: 2)
}
let explicitLocale = take("--locale")
// Same rule as core/voice.mjs: a language tag such as en-GB or es_ES, not a path or a command.
if let l = explicitLocale, l.range(of: "^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2}$", options: .regularExpression) == nil {
    fail("bad_arguments", "--locale must look like en-GB", exit: 2)
}
let localeId = explicitLocale ?? (Locale.preferredLanguages.first ?? "en-US")
// Which engine: "auto" uses Apple's newer on-device engine (SpeechAnalyzer, macOS 26) when its model for the language is already installed,
// otherwise the older SFSpeechRecognizer. Nothing is ever downloaded here.
let engineArg = take("--engine") ?? "auto"
if !["auto", "analyzer", "legacy"].contains(engineArg) { fail("bad_arguments", "--engine must be auto, analyzer or legacy", exit: 2) }
// Words the recogniser should expect (space, tab and agent names): up to 100 words or phrases of up to 60 characters, separated by |.
let vocabList: [String] = {
    guard let raw = take("--vocab") else { return [] }
    return Array(raw.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && $0.count <= 60 && $0.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) } }.prefix(100))
}()
// Numbers are checked, not silently replaced: --max-seconds is a whole number 1...600, --stub-delay-ms a whole number 0...60000.
func wholeNumber(_ name: String, _ text: String?, _ range: ClosedRange<Int>, _ dflt: Int) -> Int {
    guard let t = text else { return dflt }
    guard t.range(of: "^[0-9]{1,9}$", options: .regularExpression) != nil, let n = Int(t), range.contains(n) else {
        fail("bad_arguments", "\(name) must be a whole number from \(range.lowerBound) to \(range.upperBound)", exit: 2)
    }
    return n
}
let maxSeconds = Double(wholeNumber("--max-seconds", take("--max-seconds"), 1...600, filePath != nil ? 120 : 60))
let stubDelayMs = wholeNumber("--stub-delay-ms", take("--stub-delay-ms"), 0...60000, 25)
if !args.isEmpty { fail("bad_arguments", "unknown argument: \(args[0])", exit: 2) }
if wantVersion { emit(["type": "version", "version": "0.1"]); finish(0) }
if wantHelp { fputs("cc-listen [--auth-status | --list-inputs | --install-model | --stub FILE | --file CLIP | --request-auth] [--input DEVICE_ID] [--locale ID] [--engine auto|analyzer|legacy] [--vocab a|b|c] [--allow-server] [--max-seconds N] [--stub-delay-ms N]\n", stderr); exit(0) }

// ---- status names (never prompts)
func name(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch s { case .authorized: return "authorized"; case .denied: return "denied"; case .restricted: return "restricted"; case .notDetermined: return "notDetermined"; @unknown default: return "unknown" }
}
func name(_ s: AVAuthorizationStatus) -> String {
    switch s { case .authorized: return "authorized"; case .denied: return "denied"; case .restricted: return "restricted"; case .notDetermined: return "notDetermined"; @unknown default: return "unknown" }
}
func speechStatus() -> String { name(SFSpeechRecognizer.authorizationStatus()) }
func micStatus() -> String { name(AVCaptureDevice.authorizationStatus(for: .audio)) }

// ---- stop requests: "stop" line on stdin, SIGTERM, SIGINT
func requestStop() {
    stopLock.lock()
    let first = !stopRequested
    stopRequested = true
    let h = stopHandler
    stopLock.unlock()
    if first { h?() }
}
func isStopRequested() -> Bool { stopLock.lock(); defer { stopLock.unlock() }; return stopRequested }
func onStop(_ h: @escaping () -> Void) {
    stopLock.lock(); stopHandler = h; let already = stopRequested; stopLock.unlock()
    if already { h() }
}
// ---- the app that started us is gone, or nobody reads our output: stop the audio engine and exit within about a second.
// A live microphone must never stay open after its owner died (a crash, a kill -9, a closed pipe).
func leaveSoon(after seconds: Double = 0.4) {
    stopLock.lock(); let already = leaving; leaving = true; stopLock.unlock()
    if already { return }
    requestStop()                                    // closes the audio engine first
    DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { exit(0) }
}
func readerVanished() { leaveSoon() }
func parentGone() -> Bool { getppid() != startParent || (startParent > 1 && kill(startParent, 0) != 0 && errno == ESRCH) }
func watchParent() {
    Thread.detachNewThread {
        while true { usleep(200_000); if parentGone() { leaveSoon(); return } }
    }
}
func watchStop() {
    watchParent()
    for sig in [SIGTERM, SIGINT] {
        signal(sig, SIG_IGN)
        let src = DispatchSource.makeSignalSource(signal: sig, queue: .global())
        src.setEventHandler { requestStop() }
        src.resume()
        signalSources.append(src)
    }
    Thread.detachNewThread {
        while let line = readLine(strippingNewline: true) { if line.trimmingCharacters(in: .whitespaces).lowercased() == "stop" { requestStop() } }
        // end of input: the app closed our stdin (or died). Same as "stop", and leave if the final result does not follow within a second.
        leaveSoon(after: 1.0)
    }
}
var signalSources: [DispatchSourceSignal] = []

// ---- microphones (CoreAudio; reading the list never asks macOS for permission)
func audioDevices() -> [AudioDeviceID] {
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
}
func inputChannelCount(_ id: AudioDeviceID) -> Int {
    var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr, size > 0 else { return 0 }
    let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: 16)
    defer { raw.deallocate() }
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, raw) == noErr else { return 0 }
    let list = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
    return list.reduce(0) { $0 + Int($1.mNumberChannels) }
}
func audioString(_ id: AudioObjectID, _ sel: AudioObjectPropertySelector) -> String? {
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var cf: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &cf) == noErr, let v = cf?.takeRetainedValue() else { return nil }
    return v as String
}
func defaultInputDevice() -> AudioDeviceID? {
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var dev = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &dev) == noErr, dev != 0 else { return nil }
    return dev
}
func inputDevices() -> [(id: AudioDeviceID, uid: String, name: String)] {
    audioDevices().compactMap { id in
        guard inputChannelCount(id) > 0, let uid = audioString(id, kAudioDevicePropertyDeviceUID) else { return nil }
        return (id, uid, audioString(id, kAudioObjectPropertyName) ?? uid)
    }
}
if wantListInputs {
    let devs = inputDevices()
    let def = defaultInputDevice().flatMap { d in devs.first(where: { $0.id == d })?.uid }
    emit(["type": "inputs", "default": def as Any, "devices": devs.map { ["uid": $0.uid, "name": $0.name] }])
    finish(0)
}

// ---- auth status (default for --auth-status; also used by every recognising mode)
if wantAuthStatus {
    let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId))
    var speechNeeded = true
    if #available(macOS 26.0, *), engineArg != "analyzer", pickAnalyzerLocale() != nil { speechNeeded = false }
    emit(["type": "auth", "speech": speechStatus(), "microphone": micStatus(), "locale": localeId,
          "recognizerAvailable": rec?.isAvailable ?? false, "onDeviceSupported": rec?.supportsOnDeviceRecognition ?? false,
          "speechNeeded": speechNeeded])
    finish(0)
}

// ---- the only prompting path
func requestAuthFlow() -> Never {
    guard ProcessInfo.processInfo.environment["CC_LISTEN_ALLOW_PROMPT"] == "1" else {
        fail("prompt_refused", "--request-auth shows macOS permission prompts; set CC_LISTEN_ALLOW_PROMPT=1 and run it yourself", exit: 4)
    }
    let group = DispatchGroup()
    group.enter(); SFSpeechRecognizer.requestAuthorization { _ in group.leave() }
    group.enter(); AVCaptureDevice.requestAccess(for: .audio) { _ in group.leave() }
    _ = group.wait(timeout: .now() + 120)
    emit(["type": "auth", "speech": speechStatus(), "microphone": micStatus(), "locale": localeId])
    finish(0)
}
if wantRequestAuth { requestAuthFlow() }

// ---- on-device model download: only when asked, never as a side effect of listening
if wantInstallModel {
    guard #available(macOS 26.0, *) else { fail("engine_unavailable", "on-device models need macOS 26", exit: 5) }
    installModel()
}

// ---- stub mode: no audio, no permissions
func runStub(_ path: String) -> Never {
    guard let data = FileManager.default.contents(atPath: path), data.count <= 65536, let raw = String(data: data, encoding: .utf8) else {
        fail("stub_unreadable", "cannot read stub text from \(path) (missing, not UTF-8 or over 64 KB)", exit: 2)
    }
    var words: [String] = []
    for line in raw.split(separator: "\n", omittingEmptySubsequences: true) {
        let l = line.trimmingCharacters(in: .whitespaces)
        if l.isEmpty || l.hasPrefix("#") { continue }
        if l.hasPrefix("!error ") {
            emit(["type": "ready", "mode": "stub", "locale": localeId, "onDevice": true])
            fail("stub_error", String(l.dropFirst(7)))
        }
        words.append(contentsOf: l.split(separator: " ").map(String.init))
    }
    emit(["type": "ready", "mode": "stub", "locale": localeId, "onDevice": true])
    watchStop()
    Thread.detachNewThread {
        var said: [String] = []
        var seq = 0
        for (i, w) in words.enumerated() {
            if isStopRequested() { break }
            said.append(w); seq += 1
            emit(["type": "level", "value": ((0.2 + 0.5 * abs(sin(Double(i)))) * 1000).rounded() / 1000])
            emit(["type": "partial", "seq": seq, "text": said.joined(separator: " ")])
            usleep(UInt32(min(60000, max(0, stubDelayMs))) * 1000)
        }
        if said.isEmpty { emit(["type": "final", "text": "", "confidence": 0.0]) }
        else { emit(["type": "final", "text": said.joined(separator: " "), "confidence": 1.0]) }
        finish(0)
    }
    dispatchMain()
}
if let p = stubPath { runStub(p) }

// BEGIN reset-detection (tested by tests/unit/listen_reset.test.mjs, which compiles this block alone)
/// After a pause the recogniser can start its transcript again from nothing, without any "final" result. If that is taken for a normal
/// revision, the new words REPLACE what was said before. This tells the two apart: a revision keeps the early words; a restart does not.
/// `prev` and `next` are the words (lower-case, no punctuation) with their start time in seconds.
func transcriptRestarted(prev: [(word: String, at: Double)], next: [(word: String, at: Double)]) -> Bool {
    guard !prev.isEmpty, !next.isEmpty else { return false }
    var common = 0
    while common < prev.count && common < next.count && prev[common].word == next[common].word { common += 1 }
    if common == next.count && next.count >= prev.count { return false }          // the same words, or the same words plus new ones: it grew
    // New speech that starts after the old words ended cannot be a revision of them.
    if let last = prev.last, let first = next.first, first.at >= last.at + 0.05, common == 0 { return true }
    if common == 0 && next.count < prev.count { return true }                      // the early words are gone and there are fewer words
    if common == 1 && prev.count >= 4 && next.count * 2 < prev.count { return true } // only the first word survives and most of the text is gone
    return false
}
// END reset-detection

// ---- the newer on-device engine (macOS 26): SpeechAnalyzer + SpeechTranscriber. Audio never leaves the Mac. No speech-recognition permission prompt: the microphone only.
func blocking<T>(_ work: @escaping () async -> T) -> T {
    let sem = DispatchSemaphore(value: 0); var out: T?
    Task { out = await work(); sem.signal() }
    sem.wait(); return out!
}
@available(macOS 26.0, *)
func pickAnalyzerLocale() -> Locale? {
    if engineArg == "legacy" { return nil }
    let want = Locale(identifier: localeId)
    let found: Locale? = blocking {
        let installed = await SpeechTranscriber.installedLocales
        let lang = want.language.languageCode?.identifier, region = want.region?.identifier
        return installed.first { $0.language.languageCode?.identifier == lang && (region == nil || $0.region?.identifier == region) }
    }
    if found == nil && engineArg == "analyzer" { fail("engine_unavailable", "the on-device model for \(localeId) is not installed", exit: 5) }
    return found
}
@available(macOS 26.0, *)
func installModel() -> Never {
    let want = Locale(identifier: localeId)
    let lang = want.language.languageCode?.identifier, region = want.region?.identifier
    let same: (Locale) -> Bool = { $0.language.languageCode?.identifier == lang && (region == nil || $0.region?.identifier == region) }
    let outcome: (String, String) = blocking {
        if let have = await SpeechTranscriber.installedLocales.first(where: same) { return ("already_installed", have.identifier) }
        guard let loc = await SpeechTranscriber.supportedLocales.first(where: same) else { return ("unsupported", "") }
        let transcriber = SpeechTranscriber(locale: loc, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) { try await request.downloadAndInstall() }
            return ("installed", loc.identifier)
        } catch { return ("failed", String(describing: error)) }
    }
    switch outcome.0 {
    case "unsupported": fail("locale_unsupported", "macOS has no on-device model for \(localeId)", exit: 2)
    case "failed": fail("install_failed", "the model for \(localeId) could not be installed: \(outcome.1.prefix(200))")
    default: emit(["type": "model", "state": outcome.0, "locale": outcome.1]); finish(0)
    }
}
func joinText(_ a: String, _ b: String) -> String { a.isEmpty ? b : (b.isEmpty ? a : a + " " + b) }

@available(macOS 26.0, *)
func analyzerSetup(_ locale: Locale) async -> (SpeechTranscriber, SpeechAnalyzer) {
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    if !vocabList.isEmpty { let ctx = AnalysisContext(); ctx.contextualStrings[.general] = vocabList; try? await analyzer.setContext(ctx) }
    return (transcriber, analyzer)
}

@available(macOS 26.0, *)
func runAnalyzerFile(_ path: String, _ locale: Locale) -> Never {
    let url = URL(fileURLWithPath: path)
    guard FileManager.default.isReadableFile(atPath: url.path), let file = try? AVAudioFile(forReading: url) else { fail("file_unreadable", "cannot read \(path)", exit: 2) }
    emit(["type": "ready", "mode": "file", "locale": localeId, "onDevice": true, "engine": "analyzer"])
    Task {
        let (transcriber, analyzer) = await analyzerSetup(locale)
        var committed = "", volatile = ""
        let reader = Task { () -> Void in
            do { for try await r in transcriber.results { let t = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines); if r.isFinal { committed = joinText(committed, t); volatile = "" } else { volatile = t } } } catch { }
        }
        do { try await analyzer.start(inputAudioFile: file, finishAfterFile: true) } catch { fail("analyzer_failed", error.localizedDescription) }
        await reader.value
        emit(["type": "final", "text": joinText(committed, volatile), "confidence": 0.0])
        finish(0)
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + maxSeconds) { fail("timeout", "no final result in \(Int(maxSeconds)) seconds") }
    dispatchMain()
}

@available(macOS 26.0, *)
func runAnalyzerLive(_ locale: Locale) -> Never {
    let mic = micStatus()
    guard mic == "authorized" else { fail("not_authorized", "Microphone is \(mic); nothing was started and no prompt was shown.", exit: 3, extra: ["speech": speechStatus(), "microphone": mic, "speechNeeded": false]) }
    let engine = AVAudioEngine(), input = engine.inputNode
    if let uid = inputUID {
        guard var dev = inputDevices().first(where: { $0.uid == uid })?.id else { fail("input_not_found", "the chosen microphone is not connected: \(uid)") }
        guard let au = input.audioUnit else { fail("input_failed", "cannot choose a microphone on this Mac") }
        let st = AudioUnitSetProperty(au, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev, UInt32(MemoryLayout<AudioDeviceID>.size))
        if st != noErr { fail("input_failed", "macOS refused the chosen microphone (\(st))") }
    }
    let format = input.inputFormat(forBus: 0)      // the real input shape (see runLive)
    guard format.sampleRate > 0, format.channelCount > 0 else { fail("no_input_device", "no microphone input is available") }
    let lock = NSLock()
    var committed = "", volatile = "", stopped = false, finalSent = false
    var buffersSeen = 0, heardAnything = false, lastLevel = Date.distantPast
    var feed: AsyncStream<AnalyzerInput>.Continuation?
    var convert: ((AVAudioPCMBuffer) -> AVAudioPCMBuffer?)?
    func sendFinal() {
        lock.lock(); if finalSent { lock.unlock(); return }; finalSent = true; let all = joinText(committed, volatile); lock.unlock()
        emit(["type": "final", "text": all, "confidence": 0.0]); finish(0)
    }
    func stopAudio() {
        lock.lock(); if stopped { lock.unlock(); return }; stopped = true; lock.unlock()
        engine.stop(); input.removeTap(onBus: 0); feed?.finish()
        DispatchQueue.global().asyncAfter(deadline: .now() + 4) { sendFinal() }     // whatever was heard so far, if the engine is slow to finish
    }
    input.installTap(onBus: 0, bufferSize: 2048, format: format) { buffer, _ in
        buffersSeen += 1
        if let c0 = buffer.floatChannelData?[0] { let n0 = Int(buffer.frameLength); for i in 0..<min(n0, 256) where c0[i] != 0 { heardAnything = true; break } }
        if let conv = convert, let out = conv(buffer) { feed?.yield(AnalyzerInput(buffer: out)) }
        let now = Date()
        guard now.timeIntervalSince(lastLevel) >= 0.05, let ch = buffer.floatChannelData?[0] else { return }
        lastLevel = now
        let n = Int(buffer.frameLength); var sum: Float = 0
        for i in 0..<n { sum += ch[i] * ch[i] }
        let rms = n > 0 ? (sum / Float(n)).squareRoot() : 0
        let db = 20 * log10(max(rms, 0.000_001))
        emit(["type": "level", "value": (Double(max(0, min(1, (db + 60) / 60))) * 1000).rounded() / 1000])
    }
    Task {
        let (transcriber, analyzer) = await analyzerSetup(locale)
        guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { fail("analyzer_failed", "no audio format for the on-device engine") }
        let converter = AVAudioConverter(from: format, to: target)
        convert = { buf in
            if format == target { return buf }
            guard let conv = converter else { return nil }
            let cap = AVAudioFrameCount(Double(buf.frameLength) * target.sampleRate / format.sampleRate) + 64
            guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return nil }
            var supplied = false; var err: NSError?
            let st = conv.convert(to: out, error: &err) { _, status in if supplied { status.pointee = .noDataNow; return nil }; supplied = true; status.pointee = .haveData; return buf }
            return st == .error ? nil : out
        }
        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        feed = cont
        let reader = Task { () -> Void in
            do {
                for try await r in transcriber.results {
                    let t = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    lock.lock()
                    if r.isFinal { committed = joinText(committed, t); volatile = "" } else { volatile = t }
                    let all = joinText(committed, volatile); lock.unlock()
                    seq += 1; lastPartial = all
                    emit(["type": "partial", "seq": seq, "text": all])
                }
            } catch {
                lock.lock(); let all = joinText(committed, volatile); lock.unlock()
                emit(["type": "error", "code": "recognition_failed", "message": error.localizedDescription, "domain": "SpeechAnalyzer", "errorCode": 0, "text": all]); finish(1)
            }
            sendFinal()
        }
        do { try await analyzer.start(inputSequence: stream) } catch { fail("analyzer_failed", error.localizedDescription) }
        do { engine.prepare(); try engine.start() } catch { fail("engine_failed", error.localizedDescription) }
        emit(["type": "ready", "mode": "live", "locale": localeId, "onDevice": true, "engine": "analyzer"])
        DispatchQueue.global().asyncAfter(deadline: .now() + 2.5) {
            lock.lock(); let st = stopped; lock.unlock(); if st { return }
            if buffersSeen == 0 { fail("no_audio", "The chosen microphone sent no sound. Pick another one in the Microphone list, or check that it is not in use by another app.") }
            else if !heardAnything { fail("silent_input", "The chosen microphone is delivering pure silence. It may be a virtual device (for example Splashtop) or muted. Pick \"MacBook Pro Microphone\" in the Microphone list.") }
        }
        watchStop()
        onStop {
            stopAudio()
            Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + maxSeconds) { requestStop() }
    }
    dispatchMain()
}

// ---- real recognition: never starts unless Speech Recognition is already authorised
func makeRecognizer() -> SFSpeechRecognizer {
    let status = speechStatus()
    guard status == "authorized" else {
        fail("not_authorized", "Speech Recognition is \(status); nothing was started and no prompt was shown. Use --stub, or run `CC_LISTEN_ALLOW_PROMPT=1 cc-listen --request-auth` yourself.", exit: 3, extra: ["speech": status, "microphone": micStatus()])
    }
    guard let r = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else { fail("locale_unsupported", "no recogniser for locale \(localeId)", exit: 2) }
    guard r.isAvailable else { fail("recognizer_unavailable", "the recogniser for \(localeId) is not available right now") }
    return r
}
func configure(_ request: SFSpeechRecognitionRequest, _ r: SFSpeechRecognizer) -> Bool {
    request.shouldReportPartialResults = true
    if !vocabList.isEmpty { request.contextualStrings = vocabList }
    if #available(macOS 13.0, *) { request.addsPunctuation = false }
    if r.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true; return true }
    if !allowServer { fail("on_device_unavailable", "on-device recognition is not supported for \(localeId); pass --allow-server to use Apple's servers", exit: 5) }
    return false
}
func confidence(_ t: SFTranscription) -> Double {
    let c = t.segments.map { Double($0.confidence) }
    return c.isEmpty ? 0 : c.reduce(0, +) / Double(c.count)
}
var seq = 0
var lastPartial = ""
var gotFinal = false
func handle(_ result: SFSpeechRecognitionResult?, _ error: Error?, then done: @escaping () -> Void) {
    if let result = result {
        let text = result.bestTranscription.formattedString
        if result.isFinal {
            gotFinal = true
            emit(["type": "final", "text": text, "confidence": confidence(result.bestTranscription)])
            done()
        } else {
            seq += 1; lastPartial = text
            emit(["type": "partial", "seq": seq, "text": text])
        }
    } else if let error = error, !gotFinal {
        let ns = error as NSError
        emit(["type": "error", "code": "recognition_failed", "message": ns.localizedDescription, "domain": ns.domain, "errorCode": ns.code, "text": lastPartial])
        done()
    }
}

func runFile(_ path: String) -> Never {
    let url = URL(fileURLWithPath: path)
    guard FileManager.default.isReadableFile(atPath: url.path) else { fail("file_unreadable", "cannot read \(path)", exit: 2) }
    let r = makeRecognizer()
    let request = SFSpeechURLRecognitionRequest(url: url)
    let onDevice = configure(request, r)
    emit(["type": "ready", "mode": "file", "locale": localeId, "onDevice": onDevice, "engine": "legacy"])
    var task: SFSpeechRecognitionTask?
    task = r.recognitionTask(with: request) { result, error in
        handle(result, error) { finish(gotFinal ? 0 : 1) }
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + maxSeconds) { task?.cancel(); fail("timeout", "no final result in \(Int(maxSeconds)) seconds") }
    dispatchMain()
}
if let p = filePath { if #available(macOS 26.0, *), let loc = pickAnalyzerLocale() { runAnalyzerFile(p, loc) }; runFile(p) }

func runLive() -> Never {
    let r = makeRecognizer()
    let mic = micStatus()
    guard mic == "authorized" else {
        fail("not_authorized", "Microphone is \(mic); nothing was started and no prompt was shown.", exit: 3, extra: ["speech": speechStatus(), "microphone": mic])
    }
    // One spoken command can contain pauses (the person is thinking). The recogniser ends a "segment" after a pause or after about a minute, so
    // a new segment is started at once, the microphone keeps running, and the finished text is kept. Only "stop" produces the one final result.
    let segLock = NSLock()
    var request = SFSpeechAudioBufferRecognitionRequest()
    let onDevice = configure(request, r)
    var committed = ""                 // text of segments that finished
    var segmentText = ""               // latest text of the segment still running
    var segWords: [(word: String, at: Double)] = []   // the words behind segmentText, to notice a restarted transcript
    var restartedPart = ""             // text kept because the recogniser restarted its transcript inside this segment
    var generation = 0
    var restarts: [Date] = []
    func join(_ a: String, _ b: String) -> String { a.isEmpty ? b : (b.isEmpty ? a : a + " " + b) }
    let engine = AVAudioEngine()
    let input = engine.inputNode
    if let uid = inputUID {
        guard var dev = inputDevices().first(where: { $0.uid == uid })?.id else { fail("input_not_found", "the chosen microphone is not connected: \(uid)") }
        guard let au = input.audioUnit else { fail("input_failed", "cannot choose a microphone on this Mac") }
        let st = AudioUnitSetProperty(au, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev, UInt32(MemoryLayout<AudioDeviceID>.size))
        if st != noErr { fail("input_failed", "macOS refused the chosen microphone (\(st))") }
    }
    // After a different microphone is chosen, `outputFormat` can keep describing the PREVIOUS device (for example a virtual one: 2 channels, 44.1 kHz)
    // while the real input is another shape (the MacBook microphone: 1 channel, 48 kHz). Tapping with the old shape gives no sound or an exception.
    // `inputFormat` is the real one.
    let format = input.inputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { fail("no_input_device", "no microphone input is available") }
    var lastLevel = Date.distantPast
    var buffersSeen = 0
    var heardAnything = false
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        segLock.lock(); let req = request; segLock.unlock()
        req.append(buffer)
        buffersSeen += 1
        if let c0 = buffer.floatChannelData?[0] { let n0 = Int(buffer.frameLength); for i in 0..<min(n0, 256) where c0[i] != 0 { heardAnything = true; break } }
        let now = Date()
        guard now.timeIntervalSince(lastLevel) >= 0.05, let ch = buffer.floatChannelData?[0] else { return }
        lastLevel = now
        let n = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0..<n { sum += ch[i] * ch[i] }
        let rms = n > 0 ? (sum / Float(n)).squareRoot() : 0
        let db = 20 * log10(max(rms, 0.000_001))
        emit(["type": "level", "value": (Double(max(0, min(1, (db + 60) / 60))) * 1000).rounded() / 1000])
    }
    var task: SFSpeechRecognitionTask?
    var stopped = false
    func stopAudio() {
        segLock.lock(); if stopped { segLock.unlock(); return }
        stopped = true; let req = request; segLock.unlock()
        engine.stop(); input.removeTap(onBus: 0); req.endAudio()
        // The final result normally arrives within a moment; if not, report what was heard so far.
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
            if gotFinal { return }
            segLock.lock(); let all = join(committed, segmentText); segLock.unlock()
            if all.isEmpty { task?.cancel(); fail("no_final", "no final transcript after stopping", extra: ["text": ""]) }
            gotFinal = true; task?.cancel()
            emit(["type": "final", "text": all, "confidence": 0.0]); finish(0)
        }
    }
    func startSegment() {
        let req: SFSpeechAudioBufferRecognitionRequest
        segLock.lock()
        if generation == 0 { req = request } else { req = SFSpeechAudioBufferRecognitionRequest(); _ = configure(req, r); request = req }
        generation += 1; let gen = generation; segmentText = ""; segWords = []; restartedPart = ""
        segLock.unlock()
        task = r.recognitionTask(with: req) { result, error in segment(gen, result, error) }
    }
    func segment(_ gen: Int, _ result: SFSpeechRecognitionResult?, _ error: Error?) {
        segLock.lock(); let current = gen == generation, isStopped = stopped; segLock.unlock()
        if !current || gotFinal { return }
        if let result = result {
            let text = result.bestTranscription.formattedString
            if !result.isFinal {
                let words = result.bestTranscription.segments.map { (word: $0.substring.lowercased().trimmingCharacters(in: .punctuationCharacters), at: $0.timestamp) }
                segLock.lock()
                // The recogniser started over after a pause: keep what was said before, do not overwrite it.
                if !segmentText.isEmpty && transcriptRestarted(prev: segWords, next: words) { committed = join(committed, segmentText); restartedPart = join(restartedPart, segmentText) }
                segmentText = text; segWords = words
                let all = join(committed, text); segLock.unlock()
                seq += 1; lastPartial = all
                emit(["type": "partial", "seq": seq, "text": all])
                return
            }
            segLock.lock()
            // If the final text already contains what was kept after a restart, do not add it twice.
            var finalText = text
            if !restartedPart.isEmpty && finalText.lowercased().hasPrefix(restartedPart.lowercased()) { finalText = String(finalText.dropFirst(restartedPart.count)).trimmingCharacters(in: .whitespaces) }
            committed = join(committed, finalText); segmentText = ""; segWords = []; restartedPart = ""; let all = committed; segLock.unlock()
            if isStopped {
                gotFinal = true
                emit(["type": "final", "text": all, "confidence": confidence(result.bestTranscription)])
                finish(0)
            }
            lastPartial = all
            nextSegment()
            return
        }
        guard let error = error else { return }
        // A segment ended without a final result (for example "no speech detected" after a long pause).
        segLock.lock(); committed = join(committed, segmentText); segmentText = ""; let all = committed; segLock.unlock()
        if isStopped {
            if all.isEmpty {
                let ns = error as NSError
                emit(["type": "error", "code": "recognition_failed", "message": ns.localizedDescription, "domain": ns.domain, "errorCode": ns.code, "text": ""])
                finish(1)
            }
            gotFinal = true
            emit(["type": "final", "text": all, "confidence": 0.0])
            finish(0)
        }
        lastPartial = all
        nextSegment(after: error as NSError)
    }
    func nextSegment(after error: NSError? = nil) {
        // Guard against a loop: many segments ending within a few seconds means the recogniser is failing, not pausing.
        let now = Date()
        segLock.lock(); restarts = restarts.filter { now.timeIntervalSince($0) < 4 } + [now]; let storm = restarts.count > 6, all = join(committed, segmentText); segLock.unlock()
        if storm {
            emit(["type": "error", "code": "recognition_failed", "message": error?.localizedDescription ?? "the recogniser keeps ending", "domain": error?.domain ?? "", "errorCode": error?.code ?? 0, "text": all])
            finish(1)
        }
        startSegment()
    }
    startSegment()
    do { engine.prepare(); try engine.start() } catch { fail("engine_failed", error.localizedDescription) }
    emit(["type": "ready", "mode": "live", "locale": localeId, "onDevice": onDevice, "engine": "legacy"])
    // Say it plainly when the chosen input gives nothing, instead of listening to silence forever.
    DispatchQueue.global().asyncAfter(deadline: .now() + 2.5) {
        if stopped { return }
        if buffersSeen == 0 { fail("no_audio", "The chosen microphone sent no sound. Pick another one in the Microphone list, or check that it is not in use by another app.") }
        else if !heardAnything { fail("silent_input", "The chosen microphone is delivering pure silence. It may be a virtual device (for example Splashtop) or muted. Pick \"MacBook Pro Microphone\" in the Microphone list.") }
    }
    watchStop()
    onStop { stopAudio() }
    DispatchQueue.global().asyncAfter(deadline: .now() + maxSeconds) { stopAudio() }
    dispatchMain()
}
if #available(macOS 26.0, *), let loc = pickAnalyzerLocale() { runAnalyzerLive(loc) }
runLive()
