//go:build windows

package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const windowsVoiceCommandTimeout = 10 * time.Second

type windowsVoiceResponse struct {
	message windowsVoiceMessage
	err     error
}

type windowsVoiceProcess struct {
	router *windowsVoiceRouter

	startMu       sync.Mutex
	writeMu       sync.Mutex
	mu            sync.Mutex
	started       bool
	startErr      error
	stdin         io.WriteCloser
	command       *exec.Cmd
	capabilities  VoiceCapabilities
	pending       map[string]chan windowsVoiceResponse
	ready         chan error
	nextCommandID atomic.Uint64
}

func newWindowsVoiceProcess(router *windowsVoiceRouter) *windowsVoiceProcess {
	return &windowsVoiceProcess{
		router:  router,
		pending: make(map[string]chan windowsVoiceResponse),
		ready:   make(chan error, 1),
	}
}

func findWindowsPowerShell() (string, error) {
	for _, name := range []string{"powershell.exe", "powershell"} {
		if path, err := exec.LookPath(name); err == nil {
			return path, nil
		}
	}
	return "", errVoiceRecognizerUnavailable
}

func (p *windowsVoiceProcess) ensureStarted() error {
	p.startMu.Lock()
	defer p.startMu.Unlock()
	if p.started {
		return p.startErr
	}
	p.started = true

	powershell, err := findWindowsPowerShell()
	if err != nil {
		p.startErr = stableVoiceError(err)
		return p.startErr
	}
	script, err := os.CreateTemp("", "atterm-voice-*.ps1")
	if err != nil {
		p.startErr = errVoiceInternal
		return p.startErr
	}
	scriptPath := script.Name()
	cleanupScript := true
	defer func() {
		if cleanupScript {
			_ = os.Remove(scriptPath)
		}
	}()
	if _, err := io.WriteString(script, windowsVoiceWorkerScript); err != nil {
		_ = script.Close()
		p.startErr = errVoiceInternal
		return p.startErr
	}
	if err := script.Close(); err != nil {
		p.startErr = errVoiceInternal
		return p.startErr
	}

	command := exec.Command(powershell, windowsVoiceWorkerArguments(scriptPath)...)
	command.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	command.Stderr = io.Discard
	stdin, err := command.StdinPipe()
	if err != nil {
		p.startErr = errVoiceInternal
		return p.startErr
	}
	stdout, err := command.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		p.startErr = errVoiceInternal
		return p.startErr
	}
	if err := command.Start(); err != nil {
		_ = stdin.Close()
		p.startErr = errVoiceInternal
		return p.startErr
	}
	cleanupScript = false
	p.mu.Lock()
	p.stdin = stdin
	p.command = command
	p.mu.Unlock()
	go p.readWorker(stdout)
	go p.waitWorker(command, scriptPath)

	select {
	case err := <-p.ready:
		p.startErr = stableVoiceError(err)
	case <-time.After(windowsVoiceCommandTimeout):
		_ = command.Process.Kill()
		p.startErr = errVoiceInternal
	}
	return p.startErr
}

func (p *windowsVoiceProcess) readWorker(stdout io.Reader) {
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), windowsVoiceMaxLineBytes)
	for scanner.Scan() {
		message, err := decodeWindowsVoiceMessage(scanner.Bytes())
		if err != nil {
			p.fail(errVoiceInternal)
			p.kill()
			return
		}
		p.dispatch(message)
	}
	if scanner.Err() != nil {
		p.fail(errVoiceInternal)
	}
}

func (p *windowsVoiceProcess) dispatch(message windowsVoiceMessage) {
	switch message.Type {
	case windowsVoiceMessageReady:
		if message.Capabilities.RecognitionLocales == nil {
			message.Capabilities.RecognitionLocales = []string{}
		}
		if message.Capabilities.SynthesisVoices == nil {
			message.Capabilities.SynthesisVoices = []VoiceInfo{}
		}
		p.mu.Lock()
		p.capabilities = message.Capabilities
		p.mu.Unlock()
		select {
		case p.ready <- nil:
		default:
		}
	case windowsVoiceMessageResponse:
		p.mu.Lock()
		waiter := p.pending[message.CommandID]
		delete(p.pending, message.CommandID)
		p.mu.Unlock()
		if waiter != nil {
			waiter <- windowsVoiceResponse{message: message}
		}
	case windowsVoiceMessageRecognition:
		event := voiceBackendEvent{Type: message.Event}
		if message.Event == voiceEventPartial || message.Event == voiceEventFinal {
			event.Text = message.Text
		} else if message.Event == voiceEventError {
			event.ErrorCode = stableVoiceErrorCode(message.ErrorCode)
		}
		p.router.deliverRecognition(message.RequestID, event)
	case windowsVoiceMessageSynthesis:
		var err error
		if message.ErrorCode != "" {
			err = voiceErrorFromCode(message.ErrorCode)
		}
		p.router.completeSpeech(message.Token, err)
	}
}

func (p *windowsVoiceProcess) waitWorker(command *exec.Cmd, scriptPath string) {
	_ = command.Wait()
	_ = os.Remove(scriptPath)
	p.fail(errVoiceInternal)
}

func (p *windowsVoiceProcess) kill() {
	p.mu.Lock()
	command := p.command
	p.mu.Unlock()
	if command != nil && command.Process != nil {
		_ = command.Process.Kill()
	}
}

func (p *windowsVoiceProcess) fail(err error) {
	p.mu.Lock()
	p.stdin = nil
	p.command = nil
	pending := p.pending
	p.pending = make(map[string]chan windowsVoiceResponse)
	p.mu.Unlock()
	select {
	case p.ready <- err:
	default:
	}
	for _, waiter := range pending {
		waiter <- windowsVoiceResponse{err: err}
	}
	p.router.failAll(err)
}

func (p *windowsVoiceProcess) send(command windowsVoiceCommand) (windowsVoiceMessage, error) {
	if err := p.ensureStarted(); err != nil {
		return windowsVoiceMessage{}, err
	}
	command.CommandID = fmt.Sprintf("c%d", p.nextCommandID.Add(1))
	line, err := encodeWindowsVoiceCommand(command)
	if err != nil {
		return windowsVoiceMessage{}, errVoiceInternal
	}
	waiter := make(chan windowsVoiceResponse, 1)
	p.mu.Lock()
	stdin := p.stdin
	if stdin != nil {
		p.pending[command.CommandID] = waiter
	}
	p.mu.Unlock()
	if stdin == nil {
		return windowsVoiceMessage{}, errVoiceInternal
	}
	p.writeMu.Lock()
	_, writeErr := stdin.Write(line)
	p.writeMu.Unlock()
	if writeErr != nil {
		p.mu.Lock()
		delete(p.pending, command.CommandID)
		p.mu.Unlock()
		return windowsVoiceMessage{}, errVoiceInternal
	}
	select {
	case response := <-waiter:
		if response.err != nil {
			return windowsVoiceMessage{}, stableVoiceError(response.err)
		}
		if !response.message.OK {
			return response.message, voiceErrorFromCode(response.message.ErrorCode)
		}
		return response.message, nil
	case <-time.After(windowsVoiceCommandTimeout):
		p.mu.Lock()
		delete(p.pending, command.CommandID)
		p.mu.Unlock()
		return windowsVoiceMessage{}, errVoiceInternal
	}
}

func (p *windowsVoiceProcess) getCapabilities() VoiceCapabilities {
	if err := p.ensureStarted(); err != nil {
		return VoiceCapabilities{RecognitionLocales: []string{}, SynthesisVoices: []VoiceInfo{}}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.capabilities
}

func voiceErrorFromCode(code VoiceErrorCode) error {
	switch stableVoiceErrorCode(code) {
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

type windowsVoiceBackend struct {
	router  *windowsVoiceRouter
	process *windowsVoiceProcess
}

func newWindowsVoiceBackend() *windowsVoiceBackend {
	router := newWindowsVoiceRouter()
	return &windowsVoiceBackend{router: router, process: newWindowsVoiceProcess(router)}
}

func init() {
	newVoiceBackend = func() voiceBackend { return newWindowsVoiceBackend() }
}

func (b *windowsVoiceBackend) Capabilities() VoiceCapabilities {
	return b.process.getCapabilities()
}

func (b *windowsVoiceBackend) StartRecognition(options VoiceRecognitionOptions, emit func(voiceBackendEvent)) error {
	if err := b.router.beginRecognition(options.RequestID, emit); err != nil {
		return err
	}
	_, err := b.process.send(windowsVoiceCommand{
		Action:    windowsVoiceActionStart,
		RequestID: options.RequestID,
		Locale:    options.Locale,
	})
	if err != nil {
		b.router.clearRecognition(options.RequestID)
	}
	return stableVoiceError(err)
}

func (b *windowsVoiceBackend) StopRecognition() error {
	_, err := b.process.send(windowsVoiceCommand{Action: windowsVoiceActionStop})
	return stableVoiceError(err)
}

func (b *windowsVoiceBackend) CancelRecognition() error {
	if !b.router.cancelRecognition() {
		return nil
	}
	_, err := b.process.send(windowsVoiceCommand{Action: windowsVoiceActionCancel})
	return stableVoiceError(err)
}

func (b *windowsVoiceBackend) Speak(request VoiceSpeakRequest) error {
	token, done := b.router.beginSpeech()
	_, err := b.process.send(windowsVoiceCommand{
		Action:  windowsVoiceActionSpeak,
		Token:   token,
		Text:    request.Text,
		Locale:  request.Locale,
		VoiceID: request.VoiceID,
		Rate:    request.Rate,
	})
	if err != nil {
		b.router.abandonSpeech(token)
		return stableVoiceError(err)
	}
	return <-done
}

func (b *windowsVoiceBackend) StopSpeaking() error {
	_, err := b.process.send(windowsVoiceCommand{Action: windowsVoiceActionStopSpeaking})
	return stableVoiceError(err)
}

var _ voiceBackend = (*windowsVoiceBackend)(nil)
