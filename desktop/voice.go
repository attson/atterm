package main

import (
	"strings"
	"sync"
	"unicode/utf8"
)

const maxVoiceIdentifierRunes = 128

type VoiceInfo struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Locale  string `json:"locale"`
	Default bool   `json:"default,omitempty"`
}

type VoiceCapabilities struct {
	Recognition         bool        `json:"recognition"`
	Synthesis           bool        `json:"synthesis"`
	OnDeviceRecognition bool        `json:"onDeviceRecognition"`
	RecognitionLocales  []string    `json:"recognitionLocales"`
	SynthesisVoices     []VoiceInfo `json:"synthesisVoices"`
}

type VoicePreferences struct {
	AnnouncementsEnabled bool    `json:"announcementsEnabled"`
	AnnounceWaitingInput bool    `json:"announceWaitingInput"`
	AnnounceCompleted    bool    `json:"announceCompleted"`
	AnnounceFailed       bool    `json:"announceFailed"`
	OnlyWhenUnfocused    bool    `json:"onlyWhenUnfocused"`
	RecognitionLocale    string  `json:"recognitionLocale"`
	SynthesisLocale      string  `json:"synthesisLocale"`
	SynthesisVoiceID     string  `json:"synthesisVoiceId"`
	SynthesisRate        float64 `json:"synthesisRate"`
}

type VoiceRecognitionOptions struct {
	RequestID string
	Locale    string
}

type VoiceRecognitionEvent struct {
	RequestID string         `json:"request_id"`
	Type      voiceEventType `json:"type"`
	Text      string         `json:"text,omitempty"`
	ErrorCode VoiceErrorCode `json:"error_code,omitempty"`
}

type VoiceSpeakRequest struct {
	ID      string  `json:"id"`
	Text    string  `json:"text"`
	Locale  string  `json:"locale"`
	VoiceID string  `json:"voiceId,omitempty"`
	Rate    float64 `json:"rate"`
}

func defaultVoicePreferences() VoicePreferences {
	return VoicePreferences{
		AnnounceWaitingInput: true,
		AnnounceCompleted:    true,
		AnnounceFailed:       true,
		OnlyWhenUnfocused:    true,
		SynthesisRate:        1,
	}
}

func boundedVoiceIdentifier(value string) string {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) <= maxVoiceIdentifierRunes {
		return value
	}
	runes := []rune(value)
	return string(runes[:maxVoiceIdentifierRunes])
}

func normalizeVoicePreferences(value VoicePreferences) VoicePreferences {
	value.RecognitionLocale = boundedVoiceIdentifier(value.RecognitionLocale)
	value.SynthesisLocale = boundedVoiceIdentifier(value.SynthesisLocale)
	value.SynthesisVoiceID = boundedVoiceIdentifier(value.SynthesisVoiceID)
	if value.SynthesisRate == 0 {
		value.SynthesisRate = 1
	}
	if value.SynthesisRate < 0.5 {
		value.SynthesisRate = 0.5
	}
	if value.SynthesisRate > 2 {
		value.SynthesisRate = 2
	}
	return value
}

type voiceService struct {
	mu              sync.Mutex
	backend         voiceBackend
	emit            func(VoiceRecognitionEvent)
	activeRequestID string
}

func newVoiceService(backend voiceBackend, emit func(VoiceRecognitionEvent)) *voiceService {
	if backend == nil {
		backend = unsupportedVoiceBackend{}
	}
	return &voiceService{backend: backend, emit: emit}
}

func (s *voiceService) capabilities() VoiceCapabilities {
	return s.backend.Capabilities()
}

func (s *voiceService) start(requestID, locale string) error {
	if strings.TrimSpace(requestID) == "" {
		return errVoiceInternal
	}

	s.mu.Lock()
	if s.activeRequestID != "" {
		s.mu.Unlock()
		return errVoiceMicrophoneBusy
	}
	s.activeRequestID = requestID
	s.mu.Unlock()

	if err := stableVoiceError(s.backend.StopSpeaking()); err != nil {
		s.clearOwner(requestID)
		return err
	}
	options := VoiceRecognitionOptions{
		RequestID: requestID,
		Locale:    boundedVoiceIdentifier(locale),
	}
	if err := stableVoiceError(s.backend.StartRecognition(options, func(event voiceBackendEvent) {
		s.handleBackendEvent(requestID, event)
	})); err != nil {
		s.clearOwner(requestID)
		return err
	}
	return nil
}

func (s *voiceService) stop(requestID string) error {
	s.mu.Lock()
	active := s.activeRequestID
	s.mu.Unlock()
	if active == "" {
		return nil
	}
	if active != requestID {
		return errVoiceInterrupted
	}
	return stableVoiceError(s.backend.StopRecognition())
}

func (s *voiceService) cancel(requestID string) error {
	s.mu.Lock()
	active := s.activeRequestID
	if active == "" {
		s.mu.Unlock()
		return nil
	}
	if active != requestID {
		s.mu.Unlock()
		return errVoiceInterrupted
	}
	s.activeRequestID = ""
	s.mu.Unlock()
	return stableVoiceError(s.backend.CancelRecognition())
}

func (s *voiceService) speak(request VoiceSpeakRequest) error {
	request.ID = boundedVoiceIdentifier(request.ID)
	request.Locale = boundedVoiceIdentifier(request.Locale)
	request.VoiceID = boundedVoiceIdentifier(request.VoiceID)
	if request.Rate < 0.5 {
		request.Rate = 0.5
	}
	if request.Rate > 2 {
		request.Rate = 2
	}
	return stableVoiceError(s.backend.Speak(request))
}

func (s *voiceService) stopSpeaking() error {
	return stableVoiceError(s.backend.StopSpeaking())
}

func (s *voiceService) clearOwner(requestID string) {
	s.mu.Lock()
	if s.activeRequestID == requestID {
		s.activeRequestID = ""
	}
	s.mu.Unlock()
}

func (s *voiceService) handleBackendEvent(requestID string, event voiceBackendEvent) {
	s.mu.Lock()
	if s.activeRequestID != requestID {
		s.mu.Unlock()
		return
	}
	if event.Type == voiceEventFinal || event.Type == voiceEventEnded || event.Type == voiceEventError {
		s.activeRequestID = ""
	}
	s.mu.Unlock()

	normalized := VoiceRecognitionEvent{RequestID: requestID, Type: event.Type}
	switch event.Type {
	case voiceEventPartial, voiceEventFinal:
		normalized.Text = event.Text
	case voiceEventEnded:
	case voiceEventError:
		normalized.ErrorCode = stableVoiceErrorCode(event.ErrorCode)
	default:
		return
	}
	if s.emit != nil {
		s.emit(normalized)
	}
}

func (a *App) voiceService() *voiceService {
	a.voiceMu.Lock()
	defer a.voiceMu.Unlock()
	if a.voice == nil {
		a.voice = newVoiceService(newVoiceBackend(), a.emitVoiceRecognitionEvent)
	}
	return a.voice
}

func (a *App) emitVoiceRecognitionEvent(event VoiceRecognitionEvent) {
	if a == nil || a.ctx == nil || a.eventsEmitter == nil {
		return
	}
	a.eventsEmitter(a.ctx, "voice:recognition", event)
}

func (a *App) GetVoiceCapabilities() VoiceCapabilities {
	return a.voiceService().capabilities()
}

func (a *App) GetVoicePreferences() VoicePreferences {
	if a == nil || a.cfgStore == nil {
		return defaultVoicePreferences()
	}
	value := a.cfgStore.Get().Voice
	if value == (VoicePreferences{}) {
		return defaultVoicePreferences()
	}
	return normalizeVoicePreferences(value)
}

func (a *App) SetVoicePreferences(value VoicePreferences) error {
	if a == nil || a.cfgStore == nil {
		return errVoiceInternal
	}
	cfg := a.cfgStore.Get()
	cfg.Voice = normalizeVoicePreferences(value)
	return a.cfgStore.Set(cfg)
}

func (a *App) StartVoiceRecognition(requestID, locale string) error {
	return a.voiceService().start(requestID, locale)
}

func (a *App) StopVoiceRecognition(requestID string) error {
	return a.voiceService().stop(requestID)
}

func (a *App) CancelVoiceRecognition(requestID string) error {
	return a.voiceService().cancel(requestID)
}

func (a *App) SpeakVoice(request VoiceSpeakRequest) error {
	return a.voiceService().speak(request)
}

func (a *App) StopVoiceSpeaking() error {
	return a.voiceService().stopSpeaking()
}
