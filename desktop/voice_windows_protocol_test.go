package main

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestWindowsVoiceProtocolDecodesReadyAndRecognitionEvents(t *testing.T) {
	ready, err := decodeWindowsVoiceMessage([]byte(`{"type":"ready","capabilities":{"recognition":true,"synthesis":true,"onDeviceRecognition":true,"recognitionLocales":["en-US"],"synthesisVoices":[{"id":"voice-1","name":"Local Voice","locale":"en-US","default":true}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	if ready.Type != windowsVoiceMessageReady || !ready.Capabilities.Recognition || !ready.Capabilities.OnDeviceRecognition {
		t.Fatalf("ready = %+v", ready)
	}

	partial, err := decodeWindowsVoiceMessage([]byte(`{"type":"recognition","request_id":"r1","event":"partial","text":"git sta"}`))
	if err != nil {
		t.Fatal(err)
	}
	if partial.RequestID != "r1" || partial.Event != voiceEventPartial || partial.Text != "git sta" {
		t.Fatalf("partial = %+v", partial)
	}

	final, err := decodeWindowsVoiceMessage([]byte(`{"type":"recognition","request_id":"r1","event":"final","text":"git status"}`))
	if err != nil {
		t.Fatal(err)
	}
	if final.Event != voiceEventFinal || final.Text != "git status" {
		t.Fatalf("final = %+v", final)
	}
}

func TestWindowsVoiceRouterScopesRecognitionAndCompletion(t *testing.T) {
	router := newWindowsVoiceRouter()
	events := []voiceBackendEvent{}
	if err := router.beginRecognition("r1", func(event voiceBackendEvent) { events = append(events, event) }); err != nil {
		t.Fatal(err)
	}
	router.deliverRecognition("stale", voiceBackendEvent{Type: voiceEventPartial, Text: "private stale text"})
	router.deliverRecognition("r1", voiceBackendEvent{Type: voiceEventPartial, Text: "git sta"})
	router.deliverRecognition("r1", voiceBackendEvent{Type: voiceEventFinal, Text: "git status"})
	if len(events) != 2 || events[1].Type != voiceEventFinal {
		t.Fatalf("events = %+v", events)
	}
	if err := router.beginRecognition("r2", func(voiceBackendEvent) {}); err != nil {
		t.Fatalf("final did not release recognition: %v", err)
	}
	if !router.cancelRecognition() || router.cancelRecognition() {
		t.Fatal("cancel was not idempotent")
	}

	token, done := router.beginSpeech()
	router.completeSpeech(token, nil)
	router.completeSpeech(token, errVoiceInternal)
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("speech completion did not unblock")
	}
	select {
	case err := <-done:
		t.Fatalf("duplicate completion = %v", err)
	default:
	}

	token, done = router.beginSpeech()
	router.completeSpeech(token, errVoiceInterrupted)
	if err := <-done; !errors.Is(err, errVoiceInterrupted) {
		t.Fatalf("speech error = %v", err)
	}
}

func TestWindowsVoiceProtocolDecodesStableFailuresAndSpeechCompletion(t *testing.T) {
	for _, code := range []VoiceErrorCode{
		voiceErrorRecognizerUnavailable,
		voiceErrorLocaleUnavailable,
		voiceErrorMicrophoneBusy,
		voiceErrorNoSpeech,
		voiceErrorInterrupted,
	} {
		line := []byte(`{"type":"response","command_id":"c1","ok":false,"error_code":"` + string(code) + `"}`)
		message, err := decodeWindowsVoiceMessage(line)
		if err != nil {
			t.Fatalf("decode %q: %v", code, err)
		}
		if message.ErrorCode != code {
			t.Fatalf("error code = %q; want %q", message.ErrorCode, code)
		}
	}

	message, err := decodeWindowsVoiceMessage([]byte(`{"type":"synthesis","token":7,"error_code":"interrupted"}`))
	if err != nil {
		t.Fatal(err)
	}
	if message.Type != windowsVoiceMessageSynthesis || message.Token != 7 || message.ErrorCode != voiceErrorInterrupted {
		t.Fatalf("synthesis = %+v", message)
	}
}

func TestWindowsVoiceProtocolRejectsMalformedAndOversizedOutput(t *testing.T) {
	for _, line := range [][]byte{
		[]byte(`not-json`),
		[]byte(`{"type":"unknown"}`),
		[]byte(`{"type":"recognition","request_id":"r1","event":"mystery"}`),
		[]byte(strings.Repeat("x", windowsVoiceMaxLineBytes+1)),
	} {
		if _, err := decodeWindowsVoiceMessage(line); err == nil {
			t.Fatalf("decodeWindowsVoiceMessage accepted %d-byte input", len(line))
		}
	}
}

func TestWindowsVoiceCommandsKeepPrivateTextInsideNDJSON(t *testing.T) {
	command := windowsVoiceCommand{
		CommandID: "c1",
		Action:    windowsVoiceActionSpeak,
		Token:     9,
		Text:      "private announcement",
		Locale:    "en-US",
		VoiceID:   "voice-1",
		Rate:      1.25,
	}
	line, err := encodeWindowsVoiceCommand(command)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(line), `"text":"private announcement"`) || line[len(line)-1] != '\n' {
		t.Fatalf("encoded command = %q", line)
	}
	if strings.Contains(strings.Join(windowsVoiceWorkerArguments(`C:\\Temp\\voice.ps1`), "\x00"), command.Text) {
		t.Fatal("utterance leaked into worker argv")
	}
}
