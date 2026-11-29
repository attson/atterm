//go:build linux

package main

import "os/exec"

func init() {
	newVoiceBackend = func() voiceBackend {
		return newSpeechDispatcherBackend(exec.LookPath, exec.CommandContext)
	}
}
