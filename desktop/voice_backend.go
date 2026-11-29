package main

import "errors"

type voiceEventType string

const (
	voiceEventPartial voiceEventType = "partial"
	voiceEventFinal   voiceEventType = "final"
	voiceEventEnded   voiceEventType = "ended"
	voiceEventError   voiceEventType = "error"
)

type VoiceErrorCode string

const (
	voiceErrorPermissionDenied      VoiceErrorCode = "permission-denied"
	voiceErrorPermissionRestricted  VoiceErrorCode = "permission-restricted"
	voiceErrorRecognizerUnavailable VoiceErrorCode = "recognizer-unavailable"
	voiceErrorLocaleUnavailable     VoiceErrorCode = "locale-unavailable"
	voiceErrorMicrophoneBusy        VoiceErrorCode = "microphone-busy"
	voiceErrorNoSpeech              VoiceErrorCode = "no-speech"
	voiceErrorInterrupted           VoiceErrorCode = "interrupted"
	voiceErrorInternal              VoiceErrorCode = "internal"
)

var (
	errVoicePermissionDenied      = errors.New(string(voiceErrorPermissionDenied))
	errVoicePermissionRestricted  = errors.New(string(voiceErrorPermissionRestricted))
	errVoiceRecognizerUnavailable = errors.New(string(voiceErrorRecognizerUnavailable))
	errVoiceLocaleUnavailable     = errors.New(string(voiceErrorLocaleUnavailable))
	errVoiceMicrophoneBusy        = errors.New(string(voiceErrorMicrophoneBusy))
	errVoiceNoSpeech              = errors.New(string(voiceErrorNoSpeech))
	errVoiceInterrupted           = errors.New(string(voiceErrorInterrupted))
	errVoiceInternal              = errors.New(string(voiceErrorInternal))
)

type voiceBackendEvent struct {
	Type      voiceEventType
	Text      string
	ErrorCode VoiceErrorCode
}

type voiceBackend interface {
	Capabilities() VoiceCapabilities
	StartRecognition(options VoiceRecognitionOptions, emit func(voiceBackendEvent)) error
	StopRecognition() error
	CancelRecognition() error
	Speak(request VoiceSpeakRequest) error
	StopSpeaking() error
}

type unsupportedVoiceBackend struct{}

func (unsupportedVoiceBackend) Capabilities() VoiceCapabilities { return VoiceCapabilities{} }
func (unsupportedVoiceBackend) StartRecognition(VoiceRecognitionOptions, func(voiceBackendEvent)) error {
	return errVoiceRecognizerUnavailable
}
func (unsupportedVoiceBackend) StopRecognition() error   { return nil }
func (unsupportedVoiceBackend) CancelRecognition() error { return nil }
func (unsupportedVoiceBackend) Speak(VoiceSpeakRequest) error {
	return errVoiceInternal
}
func (unsupportedVoiceBackend) StopSpeaking() error { return nil }

var newVoiceBackend = func() voiceBackend { return unsupportedVoiceBackend{} }

func stableVoiceError(err error) error {
	if err == nil {
		return nil
	}
	for _, stable := range []error{
		errVoicePermissionDenied,
		errVoicePermissionRestricted,
		errVoiceRecognizerUnavailable,
		errVoiceLocaleUnavailable,
		errVoiceMicrophoneBusy,
		errVoiceNoSpeech,
		errVoiceInterrupted,
		errVoiceInternal,
	} {
		if errors.Is(err, stable) {
			return stable
		}
	}
	return errVoiceInternal
}

func stableVoiceErrorCode(code VoiceErrorCode) VoiceErrorCode {
	switch code {
	case voiceErrorPermissionDenied,
		voiceErrorPermissionRestricted,
		voiceErrorRecognizerUnavailable,
		voiceErrorLocaleUnavailable,
		voiceErrorMicrophoneBusy,
		voiceErrorNoSpeech,
		voiceErrorInterrupted,
		voiceErrorInternal:
		return code
	default:
		return voiceErrorInternal
	}
}
