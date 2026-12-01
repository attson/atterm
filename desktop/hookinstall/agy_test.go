package hookinstall

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readAgyRoot(t *testing.T, home string) map[string]json.RawMessage {
	t.Helper()
	raw, err := os.ReadFile(agyHooksPath(home))
	if err != nil {
		t.Fatalf("read agy hooks.json: %v", err)
	}
	root := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &root); err != nil {
		t.Fatalf("parse agy hooks.json: %v\n%s", err, raw)
	}
	return root
}

func TestInstallAgy_CoversIdentityAndTurnEvents(t *testing.T) {
	home := t.TempDir()
	if err := installAgyAt(home, testLink); err != nil {
		t.Fatalf("installAgyAt: %v", err)
	}
	root := readAgyRoot(t, home)
	rawSpec, ok := root[agyHookKey]
	if !ok {
		t.Fatalf("missing %q key in hooks.json", agyHookKey)
	}
	var spec agyHookSpec
	if err := json.Unmarshal(rawSpec, &spec); err != nil {
		t.Fatalf("decode atterm spec: %v", err)
	}
	wantCmd := attermHookCommand(testLink, "agy")
	for name, handlers := range map[string][]agyHookHandler{
		"SessionStart":  spec.SessionStart,
		"PreInvocation": spec.PreInvocation,
		"Stop":          spec.Stop,
	} {
		if len(handlers) != 1 || handlers[0].Command != wantCmd || handlers[0].Type != "command" {
			t.Fatalf("%s = %+v, want single command %q", name, handlers, wantCmd)
		}
	}
	if len(spec.PostToolUse) != 1 || len(spec.PostToolUse[0].Hooks) != 1 || spec.PostToolUse[0].Hooks[0].Command != wantCmd {
		t.Fatalf("PostToolUse = %+v, want single grouped command %q", spec.PostToolUse, wantCmd)
	}
}

func TestInstallAgy_Idempotent(t *testing.T) {
	home := t.TempDir()
	if err := installAgyAt(home, testLink); err != nil {
		t.Fatal(err)
	}
	first, err := os.ReadFile(agyHooksPath(home))
	if err != nil {
		t.Fatal(err)
	}
	if err := installAgyAt(home, testLink); err != nil {
		t.Fatal(err)
	}
	second, err := os.ReadFile(agyHooksPath(home))
	if err != nil {
		t.Fatal(err)
	}
	if string(first) != string(second) {
		t.Fatalf("second install rewrote agy hooks.json:\n%s\n---\n%s", first, second)
	}
}

func TestInstallAgy_PreservesForeignHooksAndUninstallStripsOnlyAtterm(t *testing.T) {
	home := t.TempDir()
	path := agyHooksPath(home)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	existing := `{"user-lint":{"PostToolUse":[{"matcher":"run_command","hooks":[{"type":"command","command":"./lint.sh"}]}]}}`
	if err := os.WriteFile(path, []byte(existing), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := installAgyAt(home, testLink); err != nil {
		t.Fatalf("installAgyAt: %v", err)
	}
	root := readAgyRoot(t, home)
	if _, ok := root["user-lint"]; !ok {
		t.Fatalf("foreign hook user-lint was dropped: %v", root)
	}
	if _, ok := root[agyHookKey]; !ok {
		t.Fatalf("atterm hook not written")
	}

	if err := uninstallAgyAt(home); err != nil {
		t.Fatalf("uninstallAgyAt: %v", err)
	}
	root = readAgyRoot(t, home)
	if _, ok := root[agyHookKey]; ok {
		t.Fatalf("atterm hook survived uninstall")
	}
	if _, ok := root["user-lint"]; !ok {
		t.Fatalf("foreign hook user-lint was dropped on uninstall")
	}
}

func TestCheckAgyHealth_ReportsMissingOrStale(t *testing.T) {
	home := t.TempDir()
	if err := installAt(home); err != nil {
		t.Fatal(err)
	}
	writeCodexTrustConfig(t, home)

	s := checkAt(home, true)
	if !s.AgySettingsOK || !s.Healthy() {
		t.Fatalf("expected healthy after install, got %+v", s)
	}

	// Corrupt Stop slot to point at a stale binary.
	root := readAgyRoot(t, home)
	var spec agyHookSpec
	if err := json.Unmarshal(root[agyHookKey], &spec); err != nil {
		t.Fatal(err)
	}
	spec.Stop[0].Command = "/stale/atterm-hook --agent agy"
	b, _ := json.Marshal(spec)
	root[agyHookKey] = b
	out, _ := json.Marshal(root)
	if err := os.WriteFile(agyHooksPath(home), out, 0o600); err != nil {
		t.Fatal(err)
	}

	s = checkAt(home, true)
	if s.AgySettingsOK {
		t.Fatalf("AgySettingsOK = true, want false for stale Stop command")
	}
	if !s.RepairNeeded() {
		t.Fatalf("RepairNeeded() = false, want true")
	}
	if !strings.Contains(s.LastError, "Stop") {
		t.Fatalf("LastError = %q, want mention of Stop", s.LastError)
	}
}
