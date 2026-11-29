package main

import (
	"context"
	"io"
	"math"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

type speechDispatcherLookPath func(string) (string, error)
type speechDispatcherCommandFactory func(context.Context, string, ...string) *exec.Cmd

var speechDispatcherOptionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

type speechDispatcherBackend struct {
	lookPath speechDispatcherLookPath
	command  speechDispatcherCommandFactory

	mu            sync.Mutex
	nextProcessID uint64
	activeID      uint64
	activeCancel  context.CancelFunc
}

func newSpeechDispatcherBackend(lookPath speechDispatcherLookPath, command speechDispatcherCommandFactory) *speechDispatcherBackend {
	return &speechDispatcherBackend{lookPath: lookPath, command: command}
}

func (b *speechDispatcherBackend) Capabilities() VoiceCapabilities {
	capabilities := VoiceCapabilities{
		RecognitionLocales: []string{},
		SynthesisVoices:    []VoiceInfo{},
	}
	if b.lookPath == nil {
		return capabilities
	}
	if _, err := b.lookPath("spd-say"); err == nil {
		capabilities.Synthesis = true
	}
	return capabilities
}

func (b *speechDispatcherBackend) StartRecognition(VoiceRecognitionOptions, func(voiceBackendEvent)) error {
	return errVoiceRecognizerUnavailable
}

func (b *speechDispatcherBackend) StopRecognition() error {
	return nil
}

func (b *speechDispatcherBackend) CancelRecognition() error {
	return nil
}

func (b *speechDispatcherBackend) Speak(request VoiceSpeakRequest) error {
	if b.lookPath == nil || b.command == nil {
		return errVoiceInternal
	}
	executable, err := b.lookPath("spd-say")
	if err != nil {
		return errVoiceInternal
	}
	args, err := speechDispatcherArguments(request)
	if err != nil {
		return err
	}

	b.mu.Lock()
	if b.activeCancel != nil {
		b.activeCancel()
	}
	b.nextProcessID++
	processID := b.nextProcessID
	ctx, cancel := context.WithCancel(context.Background())
	b.activeID = processID
	b.activeCancel = cancel
	b.mu.Unlock()

	command := b.command(ctx, executable, args...)
	command.Stdin = strings.NewReader(request.Text + "\n")
	command.Stdout = io.Discard
	command.Stderr = io.Discard
	runErr := command.Run()
	wasCanceled := ctx.Err() != nil

	b.mu.Lock()
	if b.activeID == processID {
		b.activeID = 0
		b.activeCancel = nil
	}
	b.mu.Unlock()
	cancel()
	if wasCanceled {
		return errVoiceInterrupted
	}
	if runErr != nil {
		return errVoiceInternal
	}
	return nil
}

func (b *speechDispatcherBackend) StopSpeaking() error {
	b.mu.Lock()
	cancel := b.activeCancel
	b.activeID = 0
	b.activeCancel = nil
	b.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func speechDispatcherArguments(request VoiceSpeakRequest) ([]string, error) {
	if request.Locale != "" && !speechDispatcherOptionPattern.MatchString(request.Locale) {
		return nil, errVoiceInternal
	}
	if request.VoiceID != "" && !speechDispatcherOptionPattern.MatchString(request.VoiceID) {
		return nil, errVoiceInternal
	}
	rate := request.Rate
	if rate < 0.5 {
		rate = 0.5
	}
	if rate > 2 {
		rate = 2
	}
	args := []string{"--wait", "--pipe-mode"}
	if request.Locale != "" {
		args = append(args, "--language", request.Locale)
	}
	if request.VoiceID != "" {
		args = append(args, "--voice-type", request.VoiceID)
	}
	rateValue := int(math.Round((rate - 1) * 100))
	args = append(args, "--rate", strconv.Itoa(rateValue))
	return args, nil
}

var _ voiceBackend = (*speechDispatcherBackend)(nil)
