package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
)

type windowsVoiceRouter struct {
	mu                sync.Mutex
	activeRequestID   string
	recognitionEmit   func(voiceBackendEvent)
	nextSpeechToken   uint64
	speechCompletions map[uint64]chan error
}

func newWindowsVoiceRouter() *windowsVoiceRouter {
	return &windowsVoiceRouter{speechCompletions: make(map[uint64]chan error)}
}

func (r *windowsVoiceRouter) beginRecognition(requestID string, emit func(voiceBackendEvent)) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.activeRequestID != "" {
		return errVoiceMicrophoneBusy
	}
	r.activeRequestID = requestID
	r.recognitionEmit = emit
	return nil
}

func (r *windowsVoiceRouter) clearRecognition(requestID string) {
	r.mu.Lock()
	if r.activeRequestID == requestID {
		r.activeRequestID = ""
		r.recognitionEmit = nil
	}
	r.mu.Unlock()
}

func (r *windowsVoiceRouter) cancelRecognition() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.activeRequestID == "" {
		return false
	}
	r.activeRequestID = ""
	r.recognitionEmit = nil
	return true
}

func (r *windowsVoiceRouter) deliverRecognition(requestID string, event voiceBackendEvent) {
	r.mu.Lock()
	if r.activeRequestID != requestID {
		r.mu.Unlock()
		return
	}
	emit := r.recognitionEmit
	if event.Type == voiceEventFinal || event.Type == voiceEventEnded || event.Type == voiceEventError {
		r.activeRequestID = ""
		r.recognitionEmit = nil
	}
	r.mu.Unlock()
	if emit != nil {
		emit(event)
	}
}

func (r *windowsVoiceRouter) beginSpeech() (uint64, <-chan error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextSpeechToken++
	if r.nextSpeechToken == 0 {
		r.nextSpeechToken++
	}
	done := make(chan error, 1)
	r.speechCompletions[r.nextSpeechToken] = done
	return r.nextSpeechToken, done
}

func (r *windowsVoiceRouter) abandonSpeech(token uint64) {
	r.mu.Lock()
	delete(r.speechCompletions, token)
	r.mu.Unlock()
}

func (r *windowsVoiceRouter) completeSpeech(token uint64, err error) {
	r.mu.Lock()
	done := r.speechCompletions[token]
	delete(r.speechCompletions, token)
	r.mu.Unlock()
	if done != nil {
		done <- stableVoiceError(err)
	}
}

func (r *windowsVoiceRouter) failAll(err error) {
	r.mu.Lock()
	emit := r.recognitionEmit
	hadRecognition := r.activeRequestID != ""
	r.activeRequestID = ""
	r.recognitionEmit = nil
	completions := r.speechCompletions
	r.speechCompletions = make(map[uint64]chan error)
	r.mu.Unlock()
	if hadRecognition && emit != nil {
		emit(voiceBackendEvent{Type: voiceEventError, ErrorCode: voiceErrorInternal})
	}
	for _, done := range completions {
		done <- stableVoiceError(err)
	}
}

const windowsVoiceMaxLineBytes = 1 << 20

type windowsVoiceMessageType string

const (
	windowsVoiceMessageReady       windowsVoiceMessageType = "ready"
	windowsVoiceMessageResponse    windowsVoiceMessageType = "response"
	windowsVoiceMessageRecognition windowsVoiceMessageType = "recognition"
	windowsVoiceMessageSynthesis   windowsVoiceMessageType = "synthesis"
)

type windowsVoiceAction string

const (
	windowsVoiceActionStart        windowsVoiceAction = "start"
	windowsVoiceActionStop         windowsVoiceAction = "stop"
	windowsVoiceActionCancel       windowsVoiceAction = "cancel"
	windowsVoiceActionSpeak        windowsVoiceAction = "speak"
	windowsVoiceActionStopSpeaking windowsVoiceAction = "stop_speaking"
)

type windowsVoiceMessage struct {
	Type         windowsVoiceMessageType `json:"type"`
	Capabilities VoiceCapabilities       `json:"capabilities,omitempty"`
	CommandID    string                  `json:"command_id,omitempty"`
	OK           bool                    `json:"ok,omitempty"`
	RequestID    string                  `json:"request_id,omitempty"`
	Event        voiceEventType          `json:"event,omitempty"`
	Text         string                  `json:"text,omitempty"`
	Token        uint64                  `json:"token,omitempty"`
	ErrorCode    VoiceErrorCode          `json:"error_code,omitempty"`
}

type windowsVoiceCommand struct {
	CommandID string             `json:"command_id"`
	Action    windowsVoiceAction `json:"action"`
	RequestID string             `json:"request_id,omitempty"`
	Locale    string             `json:"locale,omitempty"`
	Token     uint64             `json:"token,omitempty"`
	Text      string             `json:"text,omitempty"`
	VoiceID   string             `json:"voice_id,omitempty"`
	Rate      float64            `json:"rate,omitempty"`
}

func decodeWindowsVoiceMessage(line []byte) (windowsVoiceMessage, error) {
	if len(line) == 0 || len(line) > windowsVoiceMaxLineBytes {
		return windowsVoiceMessage{}, errors.New("invalid worker message size")
	}
	decoder := json.NewDecoder(bytes.NewReader(line))
	decoder.DisallowUnknownFields()
	var message windowsVoiceMessage
	if err := decoder.Decode(&message); err != nil {
		return windowsVoiceMessage{}, fmt.Errorf("decode worker message: %w", err)
	}
	switch message.Type {
	case windowsVoiceMessageReady:
	case windowsVoiceMessageResponse:
		if message.CommandID == "" {
			return windowsVoiceMessage{}, errors.New("worker response missing command id")
		}
	case windowsVoiceMessageRecognition:
		if message.RequestID == "" {
			return windowsVoiceMessage{}, errors.New("recognition message missing request id")
		}
		switch message.Event {
		case voiceEventPartial, voiceEventFinal, voiceEventEnded, voiceEventError:
		default:
			return windowsVoiceMessage{}, errors.New("invalid recognition event")
		}
	case windowsVoiceMessageSynthesis:
		if message.Token == 0 {
			return windowsVoiceMessage{}, errors.New("synthesis message missing token")
		}
	default:
		return windowsVoiceMessage{}, errors.New("invalid worker message type")
	}
	if message.ErrorCode != "" {
		message.ErrorCode = stableVoiceErrorCode(message.ErrorCode)
	}
	return message, nil
}

func encodeWindowsVoiceCommand(command windowsVoiceCommand) ([]byte, error) {
	if command.CommandID == "" || command.Action == "" {
		return nil, errors.New("invalid worker command")
	}
	line, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	return append(line, '\n'), nil
}

func windowsVoiceWorkerArguments(scriptPath string) []string {
	return []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath}
}

const windowsVoiceWorkerScript = `
$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$writeLock = [object]::new()

function Send-VoiceMessage([hashtable]$Message) {
    $json = $Message | ConvertTo-Json -Compress -Depth 8
    [System.Threading.Monitor]::Enter($writeLock)
    try {
        [Console]::Out.WriteLine($json)
        [Console]::Out.Flush()
    } finally {
        [System.Threading.Monitor]::Exit($writeLock)
    }
}

function Send-Response([string]$CommandID, [bool]$OK, [string]$ErrorCode = '') {
    $message = @{ type = 'response'; command_id = $CommandID; ok = $OK }
    if ($ErrorCode) { $message.error_code = $ErrorCode }
    Send-VoiceMessage $message
}

$speechAvailable = $true
try {
    Add-Type -AssemblyName System.Speech
} catch {
    $speechAvailable = $false
}

$recognizers = @()
$voices = @()
$synthesizer = $null
$state = [hashtable]::Synchronized(@{
    recognition_engine = $null
    request_id = ''
    recognized = $false
    speech_prompts = [hashtable]::Synchronized(@{})
})

if ($speechAvailable) {
    try { $recognizers = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) } catch { $recognizers = @() }
    try {
        $synthesizer = [System.Speech.Synthesis.SpeechSynthesizer]::new()
        $voices = @($synthesizer.GetInstalledVoices() | Where-Object { $_.Enabled })
        $synthesizer.add_SpeakCompleted({
            param($sender, $eventArgs)
            $prompt = $eventArgs.Prompt
            $token = $state.speech_prompts[$prompt]
            if ($null -eq $token) { return }
            $state.speech_prompts.Remove($prompt)
            $code = ''
            if ($eventArgs.Cancelled) { $code = 'interrupted' }
            elseif ($null -ne $eventArgs.Error) { $code = 'internal' }
            $message = @{ type = 'synthesis'; token = [uint64]$token }
            if ($code) { $message.error_code = $code }
            Send-VoiceMessage $message
        })
    } catch {
        $synthesizer = $null
        $voices = @()
    }
}

$recognitionLocales = @($recognizers | ForEach-Object { $_.Culture.Name } | Sort-Object -Unique)
$voicePayload = @($voices | ForEach-Object {
    @{
        id = $_.VoiceInfo.Name
        name = $_.VoiceInfo.Name
        locale = $_.VoiceInfo.Culture.Name
        default = ($null -ne $synthesizer -and $_.VoiceInfo.Name -eq $synthesizer.Voice.Name)
    }
})
Send-VoiceMessage @{
    type = 'ready'
    capabilities = @{
        recognition = ($recognizers.Count -gt 0)
        synthesis = ($voices.Count -gt 0)
        onDeviceRecognition = ($recognizers.Count -gt 0)
        recognitionLocales = $recognitionLocales
        synthesisVoices = $voicePayload
    }
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
    try {
        $command = $line | ConvertFrom-Json
        $commandID = [string]$command.command_id
        switch ([string]$command.action) {
            'start' {
                if ($null -ne $state.recognition_engine) {
                    Send-Response $commandID $false 'microphone-busy'
                    continue
                }
                if ($recognizers.Count -eq 0) {
                    Send-Response $commandID $false 'recognizer-unavailable'
                    continue
                }
                $selected = $null
                $locale = [string]$command.locale
                if ($locale) { $selected = $recognizers | Where-Object { $_.Culture.Name -eq $locale } | Select-Object -First 1 }
                else { $selected = $recognizers | Select-Object -First 1 }
                if ($null -eq $selected) {
                    Send-Response $commandID $false 'locale-unavailable'
                    continue
                }
                try {
                    $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($selected)
                    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
                    $engine.SetInputToDefaultAudioDevice()
                    $requestID = [string]$command.request_id
                    $state.request_id = $requestID
                    $state.recognized = $false
                    $state.recognition_engine = $engine
                    $engine.add_SpeechHypothesized({
                        param($sender, $eventArgs)
                        if ($state.request_id -ne $requestID) { return }
                        Send-VoiceMessage @{ type = 'recognition'; request_id = $requestID; event = 'partial'; text = $eventArgs.Result.Text }
                    }.GetNewClosure())
                    $engine.add_SpeechRecognized({
                        param($sender, $eventArgs)
                        if ($state.request_id -ne $requestID) { return }
                        $state.recognized = $true
                        Send-VoiceMessage @{ type = 'recognition'; request_id = $requestID; event = 'final'; text = $eventArgs.Result.Text }
                    }.GetNewClosure())
                    $engine.add_RecognizeCompleted({
                        param($sender, $eventArgs)
                        if ($state.request_id -ne $requestID) { return }
                        if (-not $state.recognized -and -not $eventArgs.Cancelled) {
                            Send-VoiceMessage @{ type = 'recognition'; request_id = $requestID; event = 'error'; error_code = 'no-speech' }
                        } elseif (-not $state.recognized) {
                            Send-VoiceMessage @{ type = 'recognition'; request_id = $requestID; event = 'ended' }
                        }
                        $state.request_id = ''
                        $state.recognition_engine = $null
                        $sender.Dispose()
                    }.GetNewClosure())
                    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Single)
                    Send-Response $commandID $true
                } catch {
                    if ($null -ne $engine) { $engine.Dispose() }
                    $state.request_id = ''
                    $state.recognition_engine = $null
                    Send-Response $commandID $false 'microphone-busy'
                }
            }
            'stop' {
                if ($null -ne $state.recognition_engine) { $state.recognition_engine.RecognizeAsyncStop() }
                Send-Response $commandID $true
            }
            'cancel' {
                if ($null -ne $state.recognition_engine) { $state.recognition_engine.RecognizeAsyncCancel() }
                Send-Response $commandID $true
            }
            'speak' {
                if ($null -eq $synthesizer) {
                    Send-Response $commandID $false 'internal'
                    continue
                }
                try {
                    $synthesizer.SpeakAsyncCancelAll()
                    if ([string]$command.voice_id) { $synthesizer.SelectVoice([string]$command.voice_id) }
                    elseif ([string]$command.locale) { $synthesizer.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, [System.Globalization.CultureInfo]::GetCultureInfo([string]$command.locale)) }
                    $boundedRate = [Math]::Max(-10, [Math]::Min(10, [int][Math]::Round(([double]$command.rate - 1.0) * 10.0)))
                    $synthesizer.Rate = $boundedRate
                    $prompt = [System.Speech.Synthesis.Prompt]::new([string]$command.text)
                    $state.speech_prompts[$prompt] = [uint64]$command.token
                    $synthesizer.SpeakAsync($prompt) | Out-Null
                    Send-Response $commandID $true
                } catch {
                    Send-Response $commandID $false 'internal'
                }
            }
            'stop_speaking' {
                if ($null -ne $synthesizer) { $synthesizer.SpeakAsyncCancelAll() }
                Send-Response $commandID $true
            }
            default { Send-Response $commandID $false 'internal' }
        }
    } catch {
        if ($commandID) { Send-Response $commandID $false 'internal' }
    }
}
`
