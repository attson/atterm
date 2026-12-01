package hookinstall

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

const (
	agyHookKey     = "atterm"
	agyHookTimeout = 5
)

// agyHooksPath is the global Antigravity CLI (agy) hooks file for a given home.
// agy discovers global customizations under ~/.gemini/config/hooks.json.
func agyHooksPath(home string) string {
	return filepath.Join(home, ".gemini", "config", "hooks.json")
}

type agyHookHandler struct {
	Type    string `json:"type"`
	Command string `json:"command"`
	Timeout int    `json:"timeout,omitempty"`
}

type agyToolHookEntry struct {
	Matcher string           `json:"matcher"`
	Hooks   []agyHookHandler `json:"hooks"`
}

// agyHookSpec matches the per-name hook specification in ~/.gemini/config/hooks.json:
// SessionStart, PreInvocation, and Stop use flat handler lists; PostToolUse uses
// grouped matcher+hooks entries. PreToolUse is intentionally omitted because agy
// requires an explicit allow/deny/ask decision there and atterm only observes.
type agyHookSpec struct {
	Enabled       *bool              `json:"enabled,omitempty"`
	SessionStart  []agyHookHandler   `json:"SessionStart,omitempty"`
	PreInvocation []agyHookHandler   `json:"PreInvocation,omitempty"`
	PostToolUse   []agyToolHookEntry `json:"PostToolUse,omitempty"`
	Stop          []agyHookHandler   `json:"Stop,omitempty"`
}

func desiredAgyHookSpec(link string) agyHookSpec {
	h := agyHookHandler{
		Type:    "command",
		Command: attermHookCommand(link, "agy"),
		Timeout: agyHookTimeout,
	}
	return agyHookSpec{
		SessionStart:  []agyHookHandler{h},
		PreInvocation: []agyHookHandler{h},
		PostToolUse:   []agyToolHookEntry{{Matcher: "", Hooks: []agyHookHandler{h}}},
		Stop:          []agyHookHandler{h},
	}
}

// installAgyAt writes or updates the "atterm" named hook inside
// ~/.gemini/config/hooks.json, preserving any user-defined named hooks.
// Idempotent: skips rewriting when the desired entry is already in place.
func installAgyAt(home, link string) error {
	path := agyHooksPath(home)

	root := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(path); err == nil && len(raw) > 0 {
		if json.Unmarshal(raw, &root) != nil || root == nil {
			root = map[string]json.RawMessage{}
		}
	}

	want := desiredAgyHookSpec(link)
	wantBytes, err := json.Marshal(want)
	if err != nil {
		return err
	}

	if existing, ok := root[agyHookKey]; ok {
		var cur agyHookSpec
		if json.Unmarshal(existing, &cur) == nil {
			if curBytes, err := json.Marshal(cur); err == nil && bytes.Equal(curBytes, wantBytes) {
				return nil
			}
		}
	}

	root[agyHookKey] = json.RawMessage(wantBytes)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(out, '\n'), 0o600)
}

// uninstallAgyAt removes the "atterm" named hook from ~/.gemini/config/hooks.json,
// leaving all other user hooks untouched.
func uninstallAgyAt(home string) error {
	path := agyHooksPath(home)
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	root := map[string]json.RawMessage{}
	if json.Unmarshal(raw, &root) != nil {
		return nil
	}
	if _, ok := root[agyHookKey]; !ok {
		return nil
	}
	delete(root, agyHookKey)
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(out, '\n'), 0o600)
}

func checkAgyHealth(home, link string) (ok bool, errStr string) {
	path := agyHooksPath(home)
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, "agy hooks.json missing"
		}
		return false, fmt.Sprintf("read agy hooks.json: %v", err)
	}
	root := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &root); err != nil {
		return false, fmt.Sprintf("agy hooks.json invalid JSON: %v", err)
	}
	entryRaw, exists := root[agyHookKey]
	if !exists {
		return false, "agy atterm hook entry missing"
	}
	var spec agyHookSpec
	if err := json.Unmarshal(entryRaw, &spec); err != nil {
		return false, fmt.Sprintf("agy atterm hook invalid: %v", err)
	}
	if spec.Enabled != nil && !*spec.Enabled {
		return false, "agy atterm hook disabled"
	}

	wantCmd := attermHookCommand(link, "agy")
	checkHandlers := func(event string, handlers []agyHookHandler) (bool, string) {
		if len(handlers) == 0 {
			return false, fmt.Sprintf("agy %s hook entry missing", event)
		}
		for _, h := range handlers {
			if h.Command != wantCmd {
				return false, fmt.Sprintf("agy %s entry points at stale binary path", event)
			}
			if _, err := os.Stat(hookCommandBinary(h.Command)); err != nil {
				return false, fmt.Sprintf("agy %s command path missing on disk", event)
			}
		}
		return true, ""
	}

	for _, slot := range []struct {
		name     string
		handlers []agyHookHandler
	}{
		{"SessionStart", spec.SessionStart},
		{"PreInvocation", spec.PreInvocation},
		{"Stop", spec.Stop},
	} {
		if ok, msg := checkHandlers(slot.name, slot.handlers); !ok {
			return false, msg
		}
	}

	if len(spec.PostToolUse) == 0 {
		return false, "agy PostToolUse hook entry missing"
	}
	for _, entry := range spec.PostToolUse {
		if ok, msg := checkHandlers("PostToolUse", entry.Hooks); !ok {
			return false, msg
		}
	}
	return true, ""
}
