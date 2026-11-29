package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type speechDispatcherInvocation struct {
	Args []string `json:"args"`
	Text string   `json:"text"`
}

func TestSpeechDispatcherCapabilitiesDegradeWhenExecutableIsMissing(t *testing.T) {
	backend := newSpeechDispatcherBackend(
		func(string) (string, error) { return "", exec.ErrNotFound },
		nil,
	)
	capabilities := backend.Capabilities()
	if capabilities.Recognition || capabilities.Synthesis || capabilities.OnDeviceRecognition {
		t.Fatalf("capabilities = %+v", capabilities)
	}
	if len(capabilities.RecognitionLocales) != 0 || len(capabilities.SynthesisVoices) != 0 {
		t.Fatalf("capability lists = %+v", capabilities)
	}
}

func TestSpeechDispatcherSendsUtteranceOnlyThroughStdin(t *testing.T) {
	recordPath := filepath.Join(t.TempDir(), "invocation.json")
	backend := newSpeechDispatcherBackend(
		func(string) (string, error) { return "fake-spd-say", nil },
		speechDispatcherTestCommand(t, recordPath, "ok"),
	)
	capabilities := backend.Capabilities()
	if capabilities.Recognition || !capabilities.Synthesis {
		t.Fatalf("capabilities = %+v", capabilities)
	}
	request := VoiceSpeakRequest{Text: "private session finished", Locale: "en-US", VoiceID: "female1", Rate: 1.25}
	if err := backend.Speak(request); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(recordPath)
	if err != nil {
		t.Fatal(err)
	}
	var invocation speechDispatcherInvocation
	if err := json.Unmarshal(data, &invocation); err != nil {
		t.Fatal(err)
	}
	if invocation.Text != request.Text+"\n" {
		t.Fatalf("stdin = %q", invocation.Text)
	}
	if strings.Contains(strings.Join(invocation.Args, "\x00"), request.Text) {
		t.Fatalf("utterance leaked into argv: %q", invocation.Args)
	}
	joined := strings.Join(invocation.Args, " ")
	for _, want := range []string{"--wait", "--pipe-mode", "--language en-US", "--voice-type female1", "--rate 25"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("args %q missing %q", invocation.Args, want)
		}
	}
}

func TestSpeechDispatcherRejectsUnsafeOptionsBeforeStartingProcess(t *testing.T) {
	var starts atomic.Int32
	backend := newSpeechDispatcherBackend(
		func(string) (string, error) { return "fake-spd-say", nil },
		func(context.Context, string, ...string) *exec.Cmd {
			starts.Add(1)
			return exec.Command("unused")
		},
	)
	for _, request := range []VoiceSpeakRequest{
		{Text: "hello", Locale: "--output-module=remote", Rate: 1},
		{Text: "hello", VoiceID: "female1;curl", Rate: 1},
	} {
		if err := backend.Speak(request); !errors.Is(err, errVoiceInternal) {
			t.Fatalf("Speak(%+v) = %v", request, err)
		}
	}
	if starts.Load() != 0 {
		t.Fatalf("started %d unsafe processes", starts.Load())
	}
}

func TestSpeechDispatcherStopSpeakingCancelsOnlyActiveProcess(t *testing.T) {
	startedPath := filepath.Join(t.TempDir(), "started")
	backend := newSpeechDispatcherBackend(
		func(string) (string, error) { return "fake-spd-say", nil },
		speechDispatcherTestCommand(t, startedPath, "block"),
	)
	done := make(chan error, 1)
	go func() {
		done <- backend.Speak(VoiceSpeakRequest{Text: "private", Rate: 1})
	}()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(startedPath); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("helper did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := backend.StopSpeaking(); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if !errors.Is(err, errVoiceInterrupted) {
			t.Fatalf("Speak error = %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancel did not unblock Speak")
	}
	if err := backend.StopSpeaking(); err != nil {
		t.Fatalf("idempotent stop = %v", err)
	}
}

func TestSpeechDispatcherMapsProcessFailureAndHasNoRecognition(t *testing.T) {
	backend := newSpeechDispatcherBackend(
		func(string) (string, error) { return "fake-spd-say", nil },
		speechDispatcherTestCommand(t, filepath.Join(t.TempDir(), "unused"), "fail"),
	)
	if err := backend.StartRecognition(VoiceRecognitionOptions{}, nil); !errors.Is(err, errVoiceRecognizerUnavailable) {
		t.Fatalf("StartRecognition = %v", err)
	}
	if err := backend.Speak(VoiceSpeakRequest{Text: "private", Rate: 1}); !errors.Is(err, errVoiceInternal) {
		t.Fatalf("Speak = %v", err)
	}
}

func speechDispatcherTestCommand(t *testing.T, outputPath, mode string) speechDispatcherCommandFactory {
	t.Helper()
	return func(ctx context.Context, _ string, args ...string) *exec.Cmd {
		command := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=^TestSpeechDispatcherHelperProcess$", "--"}, args...)...)
		command.Env = append(os.Environ(),
			"ATTERM_SPEECH_DISPATCHER_HELPER=1",
			"ATTERM_SPEECH_DISPATCHER_OUTPUT="+outputPath,
			"ATTERM_SPEECH_DISPATCHER_MODE="+mode,
		)
		return command
	}
}

func TestSpeechDispatcherHelperProcess(t *testing.T) {
	if os.Getenv("ATTERM_SPEECH_DISPATCHER_HELPER") != "1" {
		return
	}
	mode := os.Getenv("ATTERM_SPEECH_DISPATCHER_MODE")
	output := os.Getenv("ATTERM_SPEECH_DISPATCHER_OUTPUT")
	if mode == "block" {
		if err := os.WriteFile(output, []byte("started"), 0o600); err != nil {
			os.Exit(3)
		}
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}
	if mode == "fail" {
		os.Exit(2)
	}
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		os.Exit(4)
	}
	separator := 0
	for i, arg := range os.Args {
		if arg == "--" {
			separator = i + 1
			break
		}
	}
	payload, _ := json.Marshal(speechDispatcherInvocation{Args: os.Args[separator:], Text: string(data)})
	if err := os.WriteFile(output, payload, 0o600); err != nil {
		os.Exit(5)
	}
}
