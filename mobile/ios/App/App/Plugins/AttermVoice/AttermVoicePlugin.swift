import Foundation
import Capacitor
import Speech
import AVFoundation
import UIKit

@objc(AttermVoicePlugin)
public class AttermVoicePlugin: CAPPlugin, CAPBridgedPlugin, AVSpeechSynthesizerDelegate {
    public let identifier = "AttermVoicePlugin"
    public let jsName = "AttermVoice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startRecognition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopRecognition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelRecognition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSpeaking", returnType: CAPPluginReturnPromise),
    ]

    private let audioEngine = AVAudioEngine()
    private let synthesizer = AVSpeechSynthesizer()
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var activeRequestID: String?
    private var pendingStartCall: CAPPluginCall?
    private var inputTapInstalled = false
    private var receivedRecognitionText = false
    private var lifecycleObservers: [NSObjectProtocol] = []

    private var speechCall: CAPPluginCall?
    private var speechUtterance: AVSpeechUtterance?

    public override func load() {
        synthesizer.delegate = self
        let center = NotificationCenter.default
        lifecycleObservers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.interruptRecognition()
        })
        lifecycleObservers.append(center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.interruptRecognition()
        })
    }

    deinit {
        for observer in lifecycleObservers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    @objc func capabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let locales = Self.localRecognitionLocales()
            let voices = AVSpeechSynthesisVoice.speechVoices().map { voice -> [String: Any] in
                let defaultVoice = AVSpeechSynthesisVoice(language: voice.language)
                return [
                    "id": voice.identifier,
                    "name": voice.name,
                    "locale": voice.language,
                    "default": defaultVoice?.identifier == voice.identifier,
                ]
            }
            call.resolve([
                "recognition": !locales.isEmpty,
                "synthesis": !voices.isEmpty,
                "onDeviceRecognition": !locales.isEmpty,
                "recognitionLocales": locales,
                "synthesisVoices": voices,
            ])
        }
    }

    @objc func startRecognition(_ call: CAPPluginCall) {
        guard let requestID = call.getString("request_id"), !requestID.isEmpty else {
            call.reject("internal")
            return
        }
        let locale = call.getString("locale") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("internal")
                return
            }
            guard self.activeRequestID == nil else {
                call.reject("microphone-busy")
                return
            }
            self.activeRequestID = requestID
            self.pendingStartCall = call
            self.receivedRecognitionText = false
            self.authorizeSpeech(requestID: requestID, locale: locale)
        }
    }

    @objc func stopRecognition(_ call: CAPPluginCall) {
        guard let requestID = call.getString("request_id"), !requestID.isEmpty else {
            call.reject("internal")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("internal")
                return
            }
            guard let active = self.activeRequestID else {
                call.resolve()
                return
            }
            guard active == requestID else {
                call.reject("interrupted")
                return
            }
            self.stopCapture(endAudio: true)
            call.resolve()
        }
    }

    @objc func cancelRecognition(_ call: CAPPluginCall) {
        guard let requestID = call.getString("request_id"), !requestID.isEmpty else {
            call.reject("internal")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("internal")
                return
            }
            guard let active = self.activeRequestID else {
                call.resolve()
                return
            }
            guard active == requestID else {
                call.reject("interrupted")
                return
            }
            self.finishRecognition(requestID: requestID, event: nil, cancelTask: true)
            call.resolve()
        }
    }

    @objc func speak(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let locale = call.getString("locale") ?? ""
        let voiceID = call.getString("voiceId") ?? ""
        let requestedRate = call.getDouble("rate") ?? 1

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("internal")
                return
            }
            self.cancelCurrentSpeech()
            guard !text.isEmpty else {
                call.resolve()
                return
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
                try session.setActive(true)
            } catch {
                call.reject("internal")
                return
            }

            let utterance = AVSpeechUtterance(string: text)
            if !voiceID.isEmpty, let voice = AVSpeechSynthesisVoice(identifier: voiceID) {
                utterance.voice = voice
            } else if !locale.isEmpty {
                utterance.voice = AVSpeechSynthesisVoice(language: locale)
            }
            let scaledRate = AVSpeechUtteranceDefaultSpeechRate * Float(min(2, max(0.5, requestedRate)))
            utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, scaledRate))
            self.speechCall = call
            self.speechUtterance = utterance
            self.synthesizer.speak(utterance)
        }
    }

    @objc func stopSpeaking(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.cancelCurrentSpeech()
            call.resolve()
        }
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        settleSpeech(utterance: utterance, errorCode: nil)
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        settleSpeech(utterance: utterance, errorCode: "interrupted")
    }

    private static func localRecognitionLocales() -> [String] {
        SFSpeechRecognizer.supportedLocales().compactMap { locale in
            guard let recognizer = SFSpeechRecognizer(locale: locale),
                  recognizer.supportsOnDeviceRecognition else {
                return nil
            }
            return locale.identifier
        }.sorted()
    }

    private func authorizeSpeech(requestID: String, locale: String) {
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self = self, self.activeRequestID == requestID else { return }
                switch status {
                case .authorized:
                    self.authorizeMicrophone(requestID: requestID, locale: locale)
                case .denied:
                    self.failStart(requestID: requestID, code: "permission-denied")
                case .restricted:
                    self.failStart(requestID: requestID, code: "permission-restricted")
                case .notDetermined:
                    self.failStart(requestID: requestID, code: "permission-denied")
                @unknown default:
                    self.failStart(requestID: requestID, code: "internal")
                }
            }
        }
    }

    private func authorizeMicrophone(requestID: String, locale: String) {
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self = self, self.activeRequestID == requestID else { return }
                guard granted else {
                    self.failStart(requestID: requestID, code: "permission-denied")
                    return
                }
                self.beginRecognition(requestID: requestID, locale: locale)
            }
        }
    }

    private func beginRecognition(requestID: String, locale: String) {
        let recognizer: SFSpeechRecognizer?
        if locale.isEmpty {
            let current = SFSpeechRecognizer(locale: Locale.current)
            recognizer = current?.supportsOnDeviceRecognition == true
                ? current
                : Self.localRecognitionLocales().first.flatMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
        } else {
            recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale))
        }
        guard let recognizer = recognizer,
              recognizer.supportsOnDeviceRecognition,
              recognizer.isAvailable else {
            failStart(requestID: requestID, code: locale.isEmpty ? "recognizer-unavailable" : "locale-unavailable")
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        let input = audioEngine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            failStart(requestID: requestID, code: "recognizer-unavailable")
            return
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement)
            try session.setActive(true)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
                request.append(buffer)
            }
            inputTapInstalled = true
            speechRecognizer = recognizer
            recognitionRequest = request
            recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
                DispatchQueue.main.async {
                    guard let self = self, self.activeRequestID == requestID else { return }
                    if let result = result {
                        let text = result.bestTranscription.formattedString
                        if !text.isEmpty {
                            self.receivedRecognitionText = true
                        }
                        if result.isFinal {
                            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                self.finishRecognition(
                                    requestID: requestID,
                                    event: ["type": "error", "error_code": "no-speech"],
                                    cancelTask: false
                                )
                            } else {
                                self.finishRecognition(
                                    requestID: requestID,
                                    event: ["type": "final", "text": text],
                                    cancelTask: false
                                )
                            }
                            return
                        }
                        self.notifyRecognition(requestID: requestID, payload: ["type": "partial", "text": text])
                    }
                    if error != nil {
                        self.finishRecognition(
                            requestID: requestID,
                            event: [
                                "type": "error",
                                "error_code": self.receivedRecognitionText ? "interrupted" : "no-speech",
                            ],
                            cancelTask: false
                        )
                    }
                }
            }
            audioEngine.prepare()
            try audioEngine.start()
            pendingStartCall?.resolve()
            pendingStartCall = nil
        } catch {
            failStart(requestID: requestID, code: "internal")
        }
    }

    private func failStart(requestID: String, code: String) {
        guard activeRequestID == requestID else { return }
        let call = pendingStartCall
        pendingStartCall = nil
        finishRecognition(requestID: requestID, event: nil, cancelTask: true)
        call?.reject(code)
    }

    private func interruptRecognition() {
        guard let requestID = activeRequestID else { return }
        if let call = pendingStartCall {
            pendingStartCall = nil
            finishRecognition(requestID: requestID, event: nil, cancelTask: true)
            call.reject("interrupted")
            return
        }
        finishRecognition(
            requestID: requestID,
            event: ["type": "error", "error_code": "interrupted"],
            cancelTask: true
        )
    }

    private func notifyRecognition(requestID: String, payload: [String: Any]) {
        var event = payload
        event["request_id"] = requestID
        notifyListeners("recognitionEvent", data: event)
    }

    private func finishRecognition(requestID: String, event: [String: Any]?, cancelTask: Bool) {
        guard activeRequestID == requestID else { return }
        stopCapture(endAudio: false)
        if cancelTask {
            recognitionTask?.cancel()
        }
        recognitionTask = nil
        recognitionRequest = nil
        speechRecognizer = nil
        activeRequestID = nil
        receivedRecognitionText = false
        if let event = event {
            notifyRecognition(requestID: requestID, payload: event)
        }
    }

    private func stopCapture(endAudio: Bool) {
        if endAudio {
            recognitionRequest?.endAudio()
        }
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if inputTapInstalled {
            audioEngine.inputNode.removeTap(onBus: 0)
            inputTapInstalled = false
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    private func cancelCurrentSpeech() {
        let call = speechCall
        speechCall = nil
        speechUtterance = nil
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        call?.reject("interrupted")
    }

    private func settleSpeech(utterance: AVSpeechUtterance, errorCode: String?) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.speechUtterance === utterance else { return }
            let call = self.speechCall
            self.speechCall = nil
            self.speechUtterance = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
            if let errorCode = errorCode {
                call?.reject(errorCode)
            } else {
                call?.resolve()
            }
        }
    }
}
