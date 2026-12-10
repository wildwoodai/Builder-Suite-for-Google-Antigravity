import Foundation
import AVFoundation
import Speech

// Builder Suite Native macOS Dictation Helper (Zero-Dependency Apple Speech + AVAudioEngine)
// Emits newline-delimited JSON events to stdout for the Builder Suite MCP server.

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let line = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
        fflush(stdout)
    }
}

let args = CommandLine.arguments
let localeId = {
    if let idx = args.firstIndex(of: "--locale"), idx + 1 < args.count {
        return args[idx + 1]
    }
    return Locale.current.identifier
}()

let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))

if args.contains("--check") {
    let available = recognizer?.isAvailable ?? false
    var supportsOnDevice = false
    if #available(macOS 10.15, *), let r = recognizer {
        supportsOnDevice = r.supportsOnDeviceRecognition
    }
    emit([
        "type": "check",
        "ok": recognizer != nil,
        "available": available,
        "supportsOnDevice": supportsOnDevice,
        "locale": recognizer?.locale.identifier ?? localeId,
        "speechAuth": SFSpeechRecognizer.authorizationStatus().rawValue,
        "micAuth": AVCaptureDevice.authorizationStatus(for: .audio).rawValue
    ])
    exit(0)
}

guard let speechRecognizer = recognizer else {
    emit([
        "type": "error",
        "code": "UNAVAILABLE",
        "message": "Apple Speech Recognition is not available for this locale on this Mac."
    ])
    exit(1)
}

final class DictationSession {
    let recognizer: SFSpeechRecognizer
    let audioEngine = AVAudioEngine()
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var latestText: String = ""
    var stopping = false
    var finished = false
    var usedOnDevice = false
    var lastLevelTime: TimeInterval = 0

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
    }

    func start(preferOnDevice: Bool) {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            req.addsPunctuation = true
        }
        if #available(macOS 10.15, *), preferOnDevice && recognizer.supportsOnDeviceRecognition {
            req.requiresOnDeviceRecognition = true
            self.usedOnDevice = true
        } else {
            self.usedOnDevice = false
        }
        self.request = req

        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        if format.sampleRate == 0 || format.channelCount == 0 {
            emit([
                "type": "error",
                "code": "NO_INPUT",
                "message": "No active microphone input device was detected on this Mac."
            ])
            exit(1)
        }

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self = self, !self.stopping else { return }
            self.request?.append(buffer)

            let now = Date().timeIntervalSince1970
            if now - self.lastLevelTime >= 0.09, let ch = buffer.floatChannelData?[0] {
                self.lastLevelTime = now
                let frames = Int(buffer.frameLength)
                if frames > 0 {
                    var sum: Float = 0
                    for i in 0..<frames {
                        let s = ch[i]
                        sum += s * s
                    }
                    let rms = sqrt(sum / Float(frames))
                    let scaled = min(1.0, max(0.0, Double(rms) * 8.0))
                    emit(["type": "level", "rms": (scaled * 100.0).rounded() / 100.0])
                }
            }
        }

        do {
            audioEngine.prepare()
            try audioEngine.start()
        } catch {
            emit([
                "type": "error",
                "code": "AUDIO_ENGINE_ERROR",
                "message": "Could not start macOS microphone capture: \(error.localizedDescription)"
            ])
            exit(1)
        }

        emit([
            "type": "ready",
            "onDevice": usedOnDevice,
            "locale": recognizer.locale.identifier
        ])

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self else { return }
            if let result = result {
                let text = result.bestTranscription.formattedString
                self.latestText = text
                if result.isFinal {
                    emit(["type": "final", "text": text])
                    self.finishAndExit(0)
                    return
                } else {
                    emit(["type": "partial", "text": text])
                }
            }
            if let error = error {
                if self.stopping {
                    emit(["type": "final", "text": self.latestText])
                    self.finishAndExit(0)
                    return
                }
                // If on-device assets are missing, automatically retry once with standard Apple Speech recognition
                if self.usedOnDevice && self.latestText.isEmpty {
                    self.audioEngine.stop()
                    self.audioEngine.inputNode.removeTap(onBus: 0)
                    self.task?.cancel()
                    self.task = nil
                    self.request = nil
                    DispatchQueue.main.async {
                        self.start(preferOnDevice: false)
                    }
                    return
                }
                emit([
                    "type": "error",
                    "code": "RECOGNITION_ERROR",
                    "message": error.localizedDescription
                ])
                self.finishAndExit(1)
            }
        }
    }

    func requestStop() {
        if stopping { return }
        stopping = true
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        // Allow up to 650ms for Apple Speech to flush the final segment, then exit cleanly with latestText
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { [weak self] in
            guard let self = self, !self.finished else { return }
            emit(["type": "final", "text": self.latestText])
            self.finishAndExit(0)
        }
    }

    func finishAndExit(_ code: Int32) {
        if finished { return }
        finished = true
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        task?.finish()
        exit(code)
    }
}

let session = DictationSession(recognizer: speechRecognizer)

// Handle SIGTERM / SIGINT cleanly so MCP server stop flushes final text and releases the mic immediately
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let sigTermSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
sigTermSrc.setEventHandler { session.requestStop() }
sigTermSrc.resume()
let sigIntSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
sigIntSrc.setEventHandler { session.requestStop() }
sigIntSrc.resume()

// Also stop cleanly if stdin closes or receives "stop"
DispatchQueue.global(qos: .utility).async {
    while let line = readLine() {
        if line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "stop" {
            DispatchQueue.main.async { session.requestStop() }
            return
        }
    }
    DispatchQueue.main.async { session.requestStop() }
}

func requestMicAndStart() {
    let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    switch micStatus {
    case .authorized:
        DispatchQueue.main.async { session.start(preferOnDevice: true) }
    case .notDetermined:
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            DispatchQueue.main.async {
                if granted {
                    session.start(preferOnDevice: true)
                } else {
                    emit([
                        "type": "error",
                        "code": "MIC_DENIED",
                        "message": "Microphone access was denied. Enable Microphone for Antigravity in macOS System Settings → Privacy & Security → Microphone, or press Fn twice to use macOS Dictation."
                    ])
                    exit(1)
                }
            }
        }
    default:
        emit([
            "type": "error",
            "code": "MIC_DENIED",
            "message": "Microphone access is blocked. Enable Microphone for Antigravity in macOS System Settings → Privacy & Security → Microphone, or press Fn twice to use macOS Dictation."
        ])
        exit(1)
    }
}

SFSpeechRecognizer.requestAuthorization { authStatus in
    DispatchQueue.main.async {
        switch authStatus {
        case .authorized:
            requestMicAndStart()
        case .denied, .restricted:
            emit([
                "type": "error",
                "code": "SPEECH_DENIED",
                "message": "Speech Recognition access is blocked. Enable Speech Recognition for Antigravity in macOS System Settings → Privacy & Security → Speech Recognition, or press Fn twice to use macOS Dictation."
            ])
            exit(1)
        default:
            emit([
                "type": "error",
                "code": "SPEECH_UNAVAILABLE",
                "message": "macOS Speech Recognition could not be authorized right now. Try pressing Fn twice to use built-in macOS Dictation."
            ])
            exit(1)
        }
    }
}

RunLoop.main.run()
