//go:build !linux

package main

const (
	codexProcessRolloutLookupSupported = false
	agyProcessSessionLookupSupported   = false
)

func codexRolloutOwnedByProcess(_ int, _ map[string]codexRolloutFileInfo) (string, bool) {
	return "", false
}

func agySessionOwnedByProcess(_ int, _ string) (string, bool) {
	return "", false
}
