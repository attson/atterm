package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
)

type fakeVoiceBackend struct {
	mu sync.Mutex

	capabilities VoiceCapabilities
	startErr     error
	stopErr      error
	cancelErr    error
	speakErr     error

	startCalls        []VoiceRecognitionOptions
	stopCalls         int
	cancelCalls       int
	speakCalls        []VoiceSpeakRequest
	stopSpeakingCalls int
	emit              func(voiceBackendEvent)
	callOrder         []string
}

func (f *fakeVoiceBackend) Capabilities() VoiceCapabilities {
	return f.capabilities
}

func (f *fakeVoiceBackend) StartRecognition(options VoiceRecognitionOptions, emit func(voiceBackendEvent)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.callOrder = append(f.callOrder, "start")
	f.startCalls = append(f.startCalls, options)
	f.emit = emit
	return f.startErr
}

func (f *fakeVoiceBackend) StopRecognition() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopCalls++
	return f.stopErr
}

func (f *fakeVoiceBackend) CancelRecognition() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancelCalls++
	return f.cancelErr
}

func (f *fakeVoiceBackend) Speak(request VoiceSpeakRequest) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.speakCalls = append(f.speakCalls, request)
	return f.speakErr
}

func (f *fakeVoiceBackend) StopSpeaking() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.callOrder = append(f.callOrder, "stop-speaking")
	f.stopSpeakingCalls++
	return nil
}

func (f *fakeVoiceBackend) send(event voiceBackendEvent) {
	f.mu.Lock()
	emit := f.emit
	f.mu.Unlock()
	if emit != nil {
		emit(event)
	}
}

func newVoiceTestApp(t *testing.T, backend voiceBackend) (*App, *[]VoiceRecognitionEvent) {
	t.Helper()
	events := []VoiceRecognitionEvent{}
	a := &App{
		ctx:      context.Background(),
		cfgStore: newTestConfigStore(t),
	}
	a.eventsEmitter = func(_ context.Context, name string, data ...interface{}) {
		if name != "voice:recognition" || len(data) != 1 {
			return
		}
		event, ok := data[0].(VoiceRecognitionEvent)
		if !ok {
			t.Fatalf("voice event payload type = %T; want VoiceRecognitionEvent", data[0])
		}
		events = append(events, event)
	}
	a.voice = newVoiceService(backend, func(event VoiceRecognitionEvent) {
		a.eventsEmitter(a.ctx, "voice:recognition", event)
	})
	return a, &events
}

func TestVoicePreferences_DefaultAndNormalizeWithoutSyncMetadata(t *testing.T) {
	a, _ := newVoiceTestApp(t, &fakeVoiceBackend{})

	if got := a.GetVoicePreferences(); got != defaultVoicePreferences() {
		t.Fatalf("GetVoicePreferences() = %+v; want defaults %+v", got, defaultVoicePreferences())
	}

	longID := "  " + strings.Repeat("x", 160) + "  "
	err := a.SetVoicePreferences(VoicePreferences{
		AnnouncementsEnabled: true,
		AnnounceWaitingInput: false,
		AnnounceCompleted:    true,
		AnnounceFailed:       false,
		OnlyWhenUnfocused:    false,
		RecognitionLocale:    "  zh-CN  ",
		SynthesisLocale:      "  en-US  ",
		SynthesisVoiceID:     longID,
		SynthesisRate:        99,
	})
	if err != nil {
		t.Fatalf("SetVoicePreferences: %v", err)
	}

	got := a.GetVoicePreferences()
	if got.SynthesisRate != 2 || got.RecognitionLocale != "zh-CN" || got.SynthesisLocale != "en-US" {
		t.Fatalf("normalized preferences = %+v", got)
	}
	if len(got.SynthesisVoiceID) != 128 {
		t.Fatalf("voice id length = %d; want 128", len(got.SynthesisVoiceID))
	}
	if got.AnnounceWaitingInput || got.AnnounceFailed || got.OnlyWhenUnfocused {
		t.Fatalf("explicit false switches were not preserved: %+v", got)
	}
	if _, synced := a.cfgStore.Get().PrefsMeta["voice"]; synced {
		t.Fatal("device-local voice preferences entered PrefsMeta")
	}
}

func TestVoiceRecognition_OwnershipAndRequestScopedEvents(t *testing.T) {
	backend := &fakeVoiceBackend{}
	a, events := newVoiceTestApp(t, backend)

	if err := a.StartVoiceRecognition("request-a", "zh-CN"); err != nil {
		t.Fatalf("StartVoiceRecognition: %v", err)
	}
	if got := backend.callOrder; len(got) != 2 || got[0] != "stop-speaking" || got[1] != "start" {
		t.Fatalf("call order = %v; want stop-speaking before start", got)
	}
	if err := a.StartVoiceRecognition("request-b", "en-US"); !errors.Is(err, errVoiceMicrophoneBusy) {
		t.Fatalf("second StartVoiceRecognition error = %v; want microphone-busy", err)
	}
	if len(backend.startCalls) != 1 {
		t.Fatalf("backend start calls = %d; want 1", len(backend.startCalls))
	}

	backend.send(voiceBackendEvent{Type: voiceEventPartial, Text: "review this"})
	backend.send(voiceBackendEvent{Type: voiceEventFinal, Text: "review this"})
	backend.send(voiceBackendEvent{Type: voiceEventError, ErrorCode: voiceErrorNoSpeech})
	if len(*events) != 2 {
		t.Fatalf("events = %+v; want partial and final only", *events)
	}
	if (*events)[0] != (VoiceRecognitionEvent{RequestID: "request-a", Type: voiceEventPartial, Text: "review this"}) {
		t.Fatalf("partial event = %+v", (*events)[0])
	}
	if (*events)[1] != (VoiceRecognitionEvent{RequestID: "request-a", Type: voiceEventFinal, Text: "review this"}) {
		t.Fatalf("final event = %+v", (*events)[1])
	}

	if err := a.StartVoiceRecognition("request-b", "en-US"); err != nil {
		t.Fatalf("start after final: %v", err)
	}
	if err := a.StopVoiceRecognition("request-a"); !errors.Is(err, errVoiceInterrupted) {
		t.Fatalf("stale stop error = %v; want interrupted", err)
	}
	if backend.stopCalls != 0 {
		t.Fatalf("stale request stopped the active backend: %d calls", backend.stopCalls)
	}
	if err := a.StopVoiceRecognition("request-b"); err != nil {
		t.Fatalf("owned stop: %v", err)
	}
	if backend.stopCalls != 1 {
		t.Fatalf("owned stop calls = %d; want 1", backend.stopCalls)
	}
}

func TestVoiceRecognition_CancelIsIdempotentAndSanitizesBackendErrors(t *testing.T) {
	backend := &fakeVoiceBackend{}
	a, _ := newVoiceTestApp(t, backend)

	if err := a.StartVoiceRecognition("request-a", ""); err != nil {
		t.Fatal(err)
	}
	if err := a.CancelVoiceRecognition("request-a"); err != nil {
		t.Fatalf("first cancel: %v", err)
	}
	if err := a.CancelVoiceRecognition("request-a"); err != nil {
		t.Fatalf("second cancel: %v", err)
	}
	if backend.cancelCalls != 1 {
		t.Fatalf("cancel calls = %d; want 1", backend.cancelCalls)
	}

	backend.startErr = errors.New("native failure echoed secret transcript")
	err := a.StartVoiceRecognition("request-b", "")
	if !errors.Is(err, errVoiceInternal) {
		t.Fatalf("start error = %v; want internal", err)
	}
	if strings.Contains(err.Error(), "secret transcript") {
		t.Fatalf("raw backend error leaked: %v", err)
	}
}

func TestVoiceCapabilitiesAndSpeechDelegateToBackend(t *testing.T) {
	backend := &fakeVoiceBackend{capabilities: VoiceCapabilities{
		Recognition:         true,
		Synthesis:           true,
		OnDeviceRecognition: true,
		RecognitionLocales:  []string{"en-US"},
		SynthesisVoices:     []VoiceInfo{{ID: "voice-1", Name: "Voice", Locale: "en-US", Default: true}},
	}}
	a, _ := newVoiceTestApp(t, backend)

	if got := a.GetVoiceCapabilities(); !got.Recognition || !got.Synthesis || len(got.SynthesisVoices) != 1 {
		t.Fatalf("capabilities = %+v", got)
	}
	request := VoiceSpeakRequest{ID: "state-1", Text: "session completed", Locale: "en-US", VoiceID: "voice-1", Rate: 1.2}
	if err := a.SpeakVoice(request); err != nil {
		t.Fatalf("SpeakVoice: %v", err)
	}
	if len(backend.speakCalls) != 1 || backend.speakCalls[0] != request {
		t.Fatalf("speak calls = %+v", backend.speakCalls)
	}
	if err := a.StopVoiceSpeaking(); err != nil {
		t.Fatalf("StopVoiceSpeaking: %v", err)
	}
}
