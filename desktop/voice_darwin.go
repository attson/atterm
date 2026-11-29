//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework Speech -framework AVFoundation

#include <stdint.h>
#include <stdlib.h>

char *atterm_voice_capabilities(void);
int atterm_voice_start(const char *request_id, const char *locale);
int atterm_voice_stop(void);
int atterm_voice_cancel(void);
int atterm_voice_speak(uint64_t token, const char *text, int text_len,
                       const char *locale, const char *voice_id, double rate);
int atterm_voice_stop_speaking(void);
*/
import "C"

import (
	"encoding/json"
	"sync"
	"unsafe"
)

const (
	darwinVoiceEventPartial = 1
	darwinVoiceEventFinal   = 2
	darwinVoiceEventEnded   = 3
	darwinVoiceEventError   = 4
)

const (
	darwinVoiceErrorNone                  = 0
	darwinVoiceErrorPermissionDenied      = 1
	darwinVoiceErrorPermissionRestricted  = 2
	darwinVoiceErrorRecognizerUnavailable = 3
	darwinVoiceErrorLocaleUnavailable     = 4
	darwinVoiceErrorMicrophoneBusy        = 5
	darwinVoiceErrorNoSpeech              = 6
	darwinVoiceErrorInterrupted           = 7
	darwinVoiceErrorInternal              = 8
)

type darwinVoiceRouter struct {
	mu sync.Mutex

	activeRequestID string
	recognitionEmit func(voiceBackendEvent)
	nextSpeechToken uint64
	speechWaiters   map[uint64]chan error
}

func newDarwinVoiceRouter() *darwinVoiceRouter {
	return &darwinVoiceRouter{speechWaiters: make(map[uint64]chan error)}
}

func (r *darwinVoiceRouter) beginRecognition(requestID string, emit func(voiceBackendEvent)) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.activeRequestID != "" {
		return errVoiceMicrophoneBusy
	}
	r.activeRequestID = requestID
	r.recognitionEmit = emit
	return nil
}

func (r *darwinVoiceRouter) clearRecognition(requestID string) {
	r.mu.Lock()
	if r.activeRequestID == requestID {
		r.activeRequestID = ""
		r.recognitionEmit = nil
	}
	r.mu.Unlock()
}

func (r *darwinVoiceRouter) cancelRecognition() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.activeRequestID == "" {
		return false
	}
	r.activeRequestID = ""
	r.recognitionEmit = nil
	return true
}

func (r *darwinVoiceRouter) deliverRecognition(requestID string, nativeType int, text string, nativeError int) {
	r.mu.Lock()
	if r.activeRequestID != requestID {
		r.mu.Unlock()
		return
	}
	emit := r.recognitionEmit
	event := voiceBackendEvent{}
	switch nativeType {
	case darwinVoiceEventPartial:
		event.Type = voiceEventPartial
		event.Text = text
	case darwinVoiceEventFinal:
		event.Type = voiceEventFinal
		event.Text = text
		r.activeRequestID = ""
		r.recognitionEmit = nil
	case darwinVoiceEventEnded:
		event.Type = voiceEventEnded
		r.activeRequestID = ""
		r.recognitionEmit = nil
	case darwinVoiceEventError:
		event.Type = voiceEventError
		event.ErrorCode = darwinVoiceErrorCode(nativeError)
		r.activeRequestID = ""
		r.recognitionEmit = nil
	default:
		r.mu.Unlock()
		return
	}
	r.mu.Unlock()
	if emit != nil {
		emit(event)
	}
}

func (r *darwinVoiceRouter) beginSpeech() (uint64, <-chan error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextSpeechToken++
	if r.nextSpeechToken == 0 {
		r.nextSpeechToken++
	}
	token := r.nextSpeechToken
	done := make(chan error, 1)
	r.speechWaiters[token] = done
	return token, done
}

func (r *darwinVoiceRouter) abandonSpeech(token uint64) {
	r.mu.Lock()
	delete(r.speechWaiters, token)
	r.mu.Unlock()
}

func (r *darwinVoiceRouter) completeSpeech(token uint64, nativeError int) {
	r.mu.Lock()
	done := r.speechWaiters[token]
	if done != nil {
		delete(r.speechWaiters, token)
	}
	r.mu.Unlock()
	if done == nil {
		return
	}
	if nativeError == darwinVoiceErrorNone {
		done <- nil
		return
	}
	done <- darwinVoiceError(nativeError)
}

func darwinVoiceErrorCode(code int) VoiceErrorCode {
	switch code {
	case darwinVoiceErrorPermissionDenied:
		return voiceErrorPermissionDenied
	case darwinVoiceErrorPermissionRestricted:
		return voiceErrorPermissionRestricted
	case darwinVoiceErrorRecognizerUnavailable:
		return voiceErrorRecognizerUnavailable
	case darwinVoiceErrorLocaleUnavailable:
		return voiceErrorLocaleUnavailable
	case darwinVoiceErrorMicrophoneBusy:
		return voiceErrorMicrophoneBusy
	case darwinVoiceErrorNoSpeech:
		return voiceErrorNoSpeech
	case darwinVoiceErrorInterrupted:
		return voiceErrorInterrupted
	default:
		return voiceErrorInternal
	}
}

func darwinVoiceError(code int) error {
	switch darwinVoiceErrorCode(code) {
	case voiceErrorPermissionDenied:
		return errVoicePermissionDenied
	case voiceErrorPermissionRestricted:
		return errVoicePermissionRestricted
	case voiceErrorRecognizerUnavailable:
		return errVoiceRecognizerUnavailable
	case voiceErrorLocaleUnavailable:
		return errVoiceLocaleUnavailable
	case voiceErrorMicrophoneBusy:
		return errVoiceMicrophoneBusy
	case voiceErrorNoSpeech:
		return errVoiceNoSpeech
	case voiceErrorInterrupted:
		return errVoiceInterrupted
	default:
		return errVoiceInternal
	}
}

type darwinVoiceBackend struct {
	router *darwinVoiceRouter
}

var (
	darwinVoiceGlobalMu sync.RWMutex
	darwinVoiceGlobal   *darwinVoiceRouter
)

func newDarwinVoiceBackend() *darwinVoiceBackend {
	router := newDarwinVoiceRouter()
	darwinVoiceGlobalMu.Lock()
	darwinVoiceGlobal = router
	darwinVoiceGlobalMu.Unlock()
	return &darwinVoiceBackend{router: router}
}

func init() {
	newVoiceBackend = func() voiceBackend { return newDarwinVoiceBackend() }
}

func (b *darwinVoiceBackend) Capabilities() VoiceCapabilities {
	raw := C.atterm_voice_capabilities()
	if raw == nil {
		return VoiceCapabilities{RecognitionLocales: []string{}, SynthesisVoices: []VoiceInfo{}}
	}
	defer C.free(unsafe.Pointer(raw))
	var capabilities VoiceCapabilities
	if json.Unmarshal([]byte(C.GoString(raw)), &capabilities) != nil {
		return VoiceCapabilities{RecognitionLocales: []string{}, SynthesisVoices: []VoiceInfo{}}
	}
	if capabilities.RecognitionLocales == nil {
		capabilities.RecognitionLocales = []string{}
	}
	if capabilities.SynthesisVoices == nil {
		capabilities.SynthesisVoices = []VoiceInfo{}
	}
	return capabilities
}

func (b *darwinVoiceBackend) StartRecognition(options VoiceRecognitionOptions, emit func(voiceBackendEvent)) error {
	if err := b.router.beginRecognition(options.RequestID, emit); err != nil {
		return err
	}
	requestID := C.CString(options.RequestID)
	locale := C.CString(options.Locale)
	defer C.free(unsafe.Pointer(requestID))
	defer C.free(unsafe.Pointer(locale))
	code := int(C.atterm_voice_start(requestID, locale))
	if code != darwinVoiceErrorNone {
		b.router.clearRecognition(options.RequestID)
		return darwinVoiceError(code)
	}
	return nil
}

func (b *darwinVoiceBackend) StopRecognition() error {
	if code := int(C.atterm_voice_stop()); code != darwinVoiceErrorNone {
		return darwinVoiceError(code)
	}
	return nil
}

func (b *darwinVoiceBackend) CancelRecognition() error {
	if !b.router.cancelRecognition() {
		return nil
	}
	if code := int(C.atterm_voice_cancel()); code != darwinVoiceErrorNone {
		return darwinVoiceError(code)
	}
	return nil
}

func (b *darwinVoiceBackend) Speak(request VoiceSpeakRequest) error {
	token, done := b.router.beginSpeech()
	text := C.CString(request.Text)
	locale := C.CString(request.Locale)
	voiceID := C.CString(request.VoiceID)
	defer C.free(unsafe.Pointer(text))
	defer C.free(unsafe.Pointer(locale))
	defer C.free(unsafe.Pointer(voiceID))
	code := int(C.atterm_voice_speak(
		C.uint64_t(token),
		text,
		C.int(len(request.Text)),
		locale,
		voiceID,
		C.double(request.Rate),
	))
	if code != darwinVoiceErrorNone {
		b.router.abandonSpeech(token)
		return darwinVoiceError(code)
	}
	return <-done
}

func (b *darwinVoiceBackend) StopSpeaking() error {
	if code := int(C.atterm_voice_stop_speaking()); code != darwinVoiceErrorNone {
		return darwinVoiceError(code)
	}
	return nil
}

//export attermVoiceRecognitionCallback
func attermVoiceRecognitionCallback(requestID *C.char, nativeType C.int, text *C.char, textLen C.int, nativeError C.int) {
	if requestID == nil {
		return
	}
	id := C.GoString(requestID)
	value := ""
	if text != nil && textLen > 0 {
		value = C.GoStringN(text, textLen)
	}
	darwinVoiceGlobalMu.RLock()
	router := darwinVoiceGlobal
	darwinVoiceGlobalMu.RUnlock()
	if router != nil {
		router.deliverRecognition(id, int(nativeType), value, int(nativeError))
	}
}

//export attermVoiceSynthesisCallback
func attermVoiceSynthesisCallback(token C.uint64_t, nativeError C.int) {
	darwinVoiceGlobalMu.RLock()
	router := darwinVoiceGlobal
	darwinVoiceGlobalMu.RUnlock()
	if router != nil {
		router.completeSpeech(uint64(token), int(nativeError))
	}
}
