//go:build darwin

package main

import (
	"errors"
	"testing"
	"time"
)

func TestDarwinVoiceRouterDropsStaleEventsAndFinalReleasesOwner(t *testing.T) {
	router := newDarwinVoiceRouter()
	events := []voiceBackendEvent{}
	if err := router.beginRecognition("request-a", func(event voiceBackendEvent) {
		events = append(events, event)
	}); err != nil {
		t.Fatal(err)
	}

	router.deliverRecognition("request-old", darwinVoiceEventPartial, "stale", darwinVoiceErrorNone)
	router.deliverRecognition("request-a", darwinVoiceEventPartial, "git status", darwinVoiceErrorNone)
	router.deliverRecognition("request-a", darwinVoiceEventFinal, "git status", darwinVoiceErrorNone)
	router.deliverRecognition("request-a", darwinVoiceEventError, "late secret", darwinVoiceErrorInternal)

	if len(events) != 2 {
		t.Fatalf("events = %+v; want partial and final", events)
	}
	if events[0] != (voiceBackendEvent{Type: voiceEventPartial, Text: "git status"}) {
		t.Fatalf("partial = %+v", events[0])
	}
	if events[1] != (voiceBackendEvent{Type: voiceEventFinal, Text: "git status"}) {
		t.Fatalf("final = %+v", events[1])
	}
	if err := router.beginRecognition("request-b", func(voiceBackendEvent) {}); err != nil {
		t.Fatalf("final did not release owner: %v", err)
	}
}

func TestDarwinVoiceRouterMapsOnlyStableNativeErrors(t *testing.T) {
	tests := []struct {
		code int
		want VoiceErrorCode
	}{
		{darwinVoiceErrorPermissionDenied, voiceErrorPermissionDenied},
		{darwinVoiceErrorPermissionRestricted, voiceErrorPermissionRestricted},
		{darwinVoiceErrorRecognizerUnavailable, voiceErrorRecognizerUnavailable},
		{darwinVoiceErrorLocaleUnavailable, voiceErrorLocaleUnavailable},
		{darwinVoiceErrorMicrophoneBusy, voiceErrorMicrophoneBusy},
		{darwinVoiceErrorNoSpeech, voiceErrorNoSpeech},
		{darwinVoiceErrorInterrupted, voiceErrorInterrupted},
		{darwinVoiceErrorInternal, voiceErrorInternal},
		{999, voiceErrorInternal},
	}
	for _, tt := range tests {
		if got := darwinVoiceErrorCode(tt.code); got != tt.want {
			t.Errorf("darwinVoiceErrorCode(%d) = %q; want %q", tt.code, got, tt.want)
		}
	}
}

func TestDarwinVoiceRouterCancelIsIdempotent(t *testing.T) {
	router := newDarwinVoiceRouter()
	if err := router.beginRecognition("request-a", func(voiceBackendEvent) {}); err != nil {
		t.Fatal(err)
	}
	if !router.cancelRecognition() {
		t.Fatal("first cancel did not own a request")
	}
	if router.cancelRecognition() {
		t.Fatal("second cancel still reported an owner")
	}
}

func TestDarwinVoiceRouterSynthesisCompletionUnblocksOnce(t *testing.T) {
	router := newDarwinVoiceRouter()
	token, done := router.beginSpeech()
	router.completeSpeech(token, darwinVoiceErrorNone)
	router.completeSpeech(token, darwinVoiceErrorInternal)

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("completion error = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("synthesis completion did not unblock")
	}
	select {
	case err := <-done:
		t.Fatalf("duplicate completion delivered: %v", err)
	default:
	}

	token, done = router.beginSpeech()
	router.completeSpeech(token, darwinVoiceErrorPermissionDenied)
	if err := <-done; !errors.Is(err, errVoicePermissionDenied) {
		t.Fatalf("completion error = %v; want permission-denied", err)
	}
}
