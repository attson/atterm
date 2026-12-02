package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestRetiredProfileFieldsLoadAndDropOnSave(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(t.TempDir(), "config"))
	path := configPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{"locale_preference":"en","profiles":[{"id":"p1","name":"old"}],"default_profile_id":"p1"}`)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	store := loadConfig()
	if store.Get().LocalePreference != "en" {
		t.Fatal("active field did not load")
	}
	if err := store.Set(store.Get()); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var persisted map[string]json.RawMessage
	if err := json.Unmarshal(data, &persisted); err != nil {
		t.Fatal(err)
	}
	if _, ok := persisted["profiles"]; ok {
		t.Fatal("retired profiles survived rewrite")
	}
	if _, ok := persisted["default_profile_id"]; ok {
		t.Fatal("retired default_profile_id survived rewrite")
	}
}

func TestConfigStore_InvalidJSONRefusesToOverwriteOriginal(t *testing.T) {
	isolateConfigDir(t)
	path := configPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	original := []byte(`{"relay_url":"wss://relay.example",`)
	if err := os.WriteFile(path, original, 0o600); err != nil {
		t.Fatal(err)
	}

	store := loadConfig()
	if store.LoadError() == nil {
		t.Fatal("invalid config JSON was silently treated as a fresh config")
	}
	next := store.Get()
	next.RelayURL = "wss://replacement.example"
	if err := store.Set(next); err == nil {
		t.Fatal("Set succeeded after config load failure; original data can be overwritten")
	}

	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(original) {
		t.Fatalf("failed config was overwritten:\n got %q\nwant %q", got, original)
	}
	if store.Get().RelayURL != "" {
		t.Fatal("rejected Set changed the in-memory config snapshot")
	}
}

func TestConfigStore_MissingFileRemainsWritableFirstRun(t *testing.T) {
	isolateConfigDir(t)
	store := loadConfig()
	if err := store.LoadError(); err != nil {
		t.Fatalf("missing first-run config reported an error: %v", err)
	}
	next := store.Get()
	next.RelayURL = "wss://relay.example"
	if err := store.Set(next); err != nil {
		t.Fatalf("first-run Set: %v", err)
	}

	data, err := os.ReadFile(configPath())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"relay_url": "wss://relay.example"`) {
		t.Fatalf("first-run config was not persisted: %s", data)
	}
}

func TestConfigStore_LogsStaleSnapshotOverwriteWithoutValues(t *testing.T) {
	isolateConfigDir(t)
	logs := captureLogSink(t)
	const secretToken = "atk_must_never_appear_in_config_logs"
	store := &configStore{cfg: appConfig{
		RelayURL:          "wss://relay-before.example",
		RelaySessionToken: secretToken,
	}}

	stale := store.Get()
	fresh := store.Get()
	fresh.RelayURL = "wss://relay-after.example"
	if err := store.Set(fresh); err != nil {
		t.Fatalf("Set fresh snapshot: %v", err)
	}

	stale.PinnedSessionIDs = []string{"session-1"}
	if err := store.Set(stale); err != nil {
		t.Fatalf("Set stale snapshot: %v", err)
	}

	got := logs.String()
	for _, want := range []string{
		"INFO  [config] write",
		"source=config_test.go:",
		"base_rev=0",
		"current_rev=1",
		"next_rev=2",
		"stale=true",
		"fields=pinned_session_ids,relay_url",
		"result=ok",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("config log missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, secretToken) || strings.Contains(got, "relay-before") || strings.Contains(got, "relay-after") {
		t.Fatalf("config log leaked a field value:\n%s", got)
	}
}

func TestConfigStore_LogsLoadedFieldNamesWithoutValues(t *testing.T) {
	isolateConfigDir(t)
	path := configPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	const secretToken = "atk_loaded_value_must_stay_secret"
	raw := `{"relay_url":"wss://loaded.example","relay_session_token":"` + secretToken + `","relay_paused":true}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	store := loadConfig()
	logs := captureLogSink(t)
	store.LogLoad()

	got := logs.String()
	for _, want := range []string{
		"INFO  [config] load",
		"state=loaded",
		"fields=relay_paused,relay_session_token,relay_url",
		"result=ok",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("config load log missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, secretToken) || strings.Contains(got, "loaded.example") {
		t.Fatalf("config load log leaked a field value:\n%s", got)
	}
}

func TestConfigStore_ReadFailureRefusesWrites(t *testing.T) {
	isolateConfigDir(t)
	path := configPath()
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}

	store := loadConfig()
	if store.LoadError() == nil {
		t.Fatal("config read failure was silently treated as a fresh config")
	}
	if err := store.Set(store.Get()); err == nil {
		t.Fatal("Set succeeded after config read failure")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !info.IsDir() {
		t.Fatal("failed config path was replaced")
	}
}

// TestAppConfig_DeserializeOldJSON_RelayPausedDefaultsFalse verifies that old
// config.json files without a "relay_paused" key deserialize with
// RelayPaused == false. This ensures zero-value semantics are preserved and no
// migration code is needed for existing installs.
func TestAppConfig_DeserializeOldJSON_RelayPausedDefaultsFalse(t *testing.T) {
	raw := `{"relay_url":"wss://x","relay_session_token":"atk_abc123"}`
	var cfg appConfig
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatalf("json.Unmarshal error: %v", err)
	}
	if cfg.RelayURL != "wss://x" {
		t.Fatalf("RelayURL = %q; want %q", cfg.RelayURL, "wss://x")
	}
	if cfg.RelaySessionToken != "atk_abc123" {
		t.Fatalf("RelaySessionToken = %q; want %q", cfg.RelaySessionToken, "atk_abc123")
	}
	if cfg.RelayPaused {
		t.Fatal("RelayPaused = true; want false for old config.json without the key")
	}
}

func TestPrefsMeta_RoundTrip(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)

	store := loadConfig()
	c := store.Get()
	c.PrefsMeta = map[string]prefsMetaEntry{
		"locale_preference": {UpdatedAtLocal: 1700, Dirty: true},
	}
	if err := store.Set(c); err != nil {
		t.Fatalf("Set: %v", err)
	}

	store2 := loadConfig()
	got := store2.Get().PrefsMeta["locale_preference"]
	if got.UpdatedAtLocal != 1700 || !got.Dirty {
		t.Fatalf("round-trip lost data: %+v", got)
	}
}

func TestHookAutoInstallEnabledOrDefault(t *testing.T) {
	c := appConfig{}
	if !c.HookAutoInstallEnabledOrDefault() {
		t.Errorf("nil pointer should default to true (fresh installs opt in)")
	}
	v := false
	c.HookAutoInstallEnabled = &v
	if c.HookAutoInstallEnabledOrDefault() {
		t.Errorf("explicit false should disable")
	}
	t2 := true
	c.HookAutoInstallEnabled = &t2
	if !c.HookAutoInstallEnabledOrDefault() {
		t.Errorf("explicit true should enable")
	}
}

func TestLocalePreferenceOrDefault(t *testing.T) {
	tests := []struct {
		name string
		cfg  appConfig
		want string
	}{
		{name: "empty defaults to system", cfg: appConfig{}, want: localePreferenceSystem},
		{name: "system allowed", cfg: appConfig{LocalePreference: localePreferenceSystem}, want: localePreferenceSystem},
		{name: "english allowed", cfg: appConfig{LocalePreference: localePreferenceEnglish}, want: localePreferenceEnglish},
		{name: "simplified chinese allowed", cfg: appConfig{LocalePreference: localePreferenceChineseSimplified}, want: localePreferenceChineseSimplified},
		{name: "unknown falls back to system", cfg: appConfig{LocalePreference: "fr"}, want: localePreferenceSystem},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.cfg.LocalePreferenceOrDefault(); got != tt.want {
				t.Fatalf("LocalePreferenceOrDefault() = %q, want %q", got, tt.want)
			}
		})
	}
}

// Regression: Get() returned appConfig by value, but PrefsMeta and
// PrefsSeedMarkers are maps — a struct copy duplicates the header, not the
// backing table. Every caller (updatePref, the prefssync adapter's WriteMeta,
// the login seed path) then mutated the store's live map *outside* the mutex.
// A pin drives that from three goroutines within a few hundred ms (the UI
// binding, the background Push, and the relay prefs-watch Pull), which in Go
// is a fatal "concurrent map writes" or a corrupted hash table.
func TestConfigStore_GetReturnsIndependentMaps(t *testing.T) {
	t.Setenv("HOME", t.TempDir())

	store := loadConfig()
	c := store.Get()
	c.PrefsMeta = map[string]prefsMetaEntry{"pinned_session_ids": {UpdatedAtLocal: 1, Dirty: true}}
	c.PrefsSeedMarkers = map[string]bool{"user-1": true}
	c.PeerSTUNURLs = []string{"stun:one.example:3478"}
	c.PeerTURNURLs = []string{"turn:one.example:3478"}
	if err := store.Set(c); err != nil {
		t.Fatalf("Set: %v", err)
	}

	// A snapshot handed to a caller must not alias the stored maps.
	snap := store.Get()
	snap.PrefsMeta["pinned_session_ids"] = prefsMetaEntry{UpdatedAtLocal: 999}
	snap.PrefsSeedMarkers["user-1"] = false
	snap.PeerSTUNURLs[0] = "stun:mutated.example:3478"
	snap.PeerTURNURLs[0] = "turn:mutated.example:3478"

	got := store.Get()
	if e := got.PrefsMeta["pinned_session_ids"]; e.UpdatedAtLocal != 1 || !e.Dirty {
		t.Fatalf("snapshot mutation leaked into the store: %+v", e)
	}
	if !got.PrefsSeedMarkers["user-1"] {
		t.Fatal("snapshot mutation leaked into PrefsSeedMarkers")
	}
	if got.PeerSTUNURLs[0] != "stun:one.example:3478" {
		t.Fatal("snapshot mutation leaked into PeerSTUNURLs")
	}
	if got.PeerTURNURLs[0] != "turn:one.example:3478" {
		t.Fatal("snapshot mutation leaked into PeerTURNURLs")
	}
}

func TestConfigStore_SetCopiesCallerMaps(t *testing.T) {
	t.Setenv("HOME", t.TempDir())

	store := loadConfig()
	meta := map[string]prefsMetaEntry{"locale_preference": {UpdatedAtLocal: 7}}
	markers := map[string]bool{"user-1": true}
	c := store.Get()
	c.PrefsMeta = meta
	c.PrefsSeedMarkers = markers
	if err := store.Set(c); err != nil {
		t.Fatalf("Set: %v", err)
	}

	// The caller still holds the map it passed in; writing to it afterwards
	// must not reach the store.
	meta["locale_preference"] = prefsMetaEntry{UpdatedAtLocal: 42}
	markers["user-1"] = false

	got := store.Get()
	if got.PrefsMeta["locale_preference"].UpdatedAtLocal != 7 {
		t.Fatalf("caller map still aliases the store: %+v", got.PrefsMeta)
	}
	if !got.PrefsSeedMarkers["user-1"] {
		t.Fatal("caller map still aliases PrefsSeedMarkers")
	}
}

// The exact shape of the production race: read-modify-write of PrefsMeta from
// several goroutines, as updatePref / WriteMeta / Pull / Push all do. Run with
// -race; before the fix this trips the detector (or panics outright).
func TestConfigStore_ConcurrentMetaWrites(t *testing.T) {
	t.Setenv("HOME", t.TempDir())

	store := loadConfig()
	keys := []string{"pinned_session_ids", "quick_templates", "locale_preference", "notifications_enabled"}

	var wg sync.WaitGroup
	for i, key := range keys {
		wg.Add(1)
		go func(i int, key string) {
			defer wg.Done()
			for j := 0; j < 25; j++ {
				c := store.Get()
				if c.PrefsMeta == nil {
					c.PrefsMeta = map[string]prefsMetaEntry{}
				}
				c.PrefsMeta[key] = prefsMetaEntry{UpdatedAtLocal: int64(i*100 + j), Dirty: j%2 == 0}
				_ = store.Set(c)
			}
		}(i, key)
	}
	wg.Wait()

	if len(store.Get().PrefsMeta) == 0 {
		t.Fatal("expected meta entries after concurrent writes")
	}
}

func TestTerminalAppearanceDefaults(t *testing.T) {
	var c appConfig
	if got := c.TerminalFontSizeOrDefault(); got != 13 {
		t.Errorf("font size default = %d, want 13", got)
	}
	if got := c.TerminalLineHeightOrDefault(); got != 1.0 {
		t.Errorf("line height default = %v, want 1.0", got)
	}
	if got := c.TerminalCursorStyleOrDefault(); got != "block" {
		t.Errorf("cursor style default = %q, want block", got)
	}
	if got := c.TerminalCursorBlinkOrDefault(); got != true {
		t.Errorf("cursor blink default = %v, want true", got)
	}
	if got := c.TerminalScrollbackOrDefault(); got != 5000 {
		t.Errorf("scrollback default = %d, want 5000", got)
	}
	if got := c.TerminalFontHeadOrDefault(); got != "" {
		t.Errorf("font head default = %q, want empty (system default)", got)
	}
}

func TestTerminalAppearanceClamping(t *testing.T) {
	cases := []struct {
		name string
		set  func(*appConfig)
		want func(appConfig) bool
	}{
		{"font size below floor", func(c *appConfig) { c.TerminalFontSize = 2 },
			func(c appConfig) bool { return c.TerminalFontSizeOrDefault() == 8 }},
		{"font size above ceiling", func(c *appConfig) { c.TerminalFontSize = 999 },
			func(c appConfig) bool { return c.TerminalFontSizeOrDefault() == 32 }},
		{"line height below floor", func(c *appConfig) { c.TerminalLineHeight = 0.1 },
			func(c appConfig) bool { return c.TerminalLineHeightOrDefault() == 1.0 }},
		{"line height above ceiling", func(c *appConfig) { c.TerminalLineHeight = 9 },
			func(c appConfig) bool { return c.TerminalLineHeightOrDefault() == 2.0 }},
		{"scrollback above ceiling", func(c *appConfig) { c.TerminalScrollback = 10_000_000 },
			func(c appConfig) bool { return c.TerminalScrollbackOrDefault() == 20000 }},
		{"scrollback below floor", func(c *appConfig) { c.TerminalScrollback = -5 },
			func(c appConfig) bool { return c.TerminalScrollbackOrDefault() == 5000 }},
		{"unknown cursor style falls back", func(c *appConfig) { c.TerminalCursorStyle = "spiral" },
			func(c appConfig) bool { return c.TerminalCursorStyleOrDefault() == "block" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var c appConfig
			tc.set(&c)
			if !tc.want(c) {
				t.Errorf("clamp failed for %s", tc.name)
			}
		})
	}
}

// TestTerminalCursorBlinkOrDefault_ExplicitValues covers the reason
// TerminalCursorBlink is a *bool rather than bool: a plain bool's zero value
// (false) cannot distinguish "never set" from "user explicitly disabled
// blink". TestTerminalAppearanceDefaults already covers the nil case; this
// covers both explicit states so a regression to plain bool, or an accessor
// slip like `return c.TerminalCursorBlink != nil`, fails loudly.
func TestTerminalCursorBlinkOrDefault_ExplicitValues(t *testing.T) {
	off := false
	c := appConfig{TerminalCursorBlink: &off}
	if got := c.TerminalCursorBlinkOrDefault(); got != false {
		t.Errorf("explicit false = %v, want false (must not fall back to default)", got)
	}

	on := true
	c = appConfig{TerminalCursorBlink: &on}
	if got := c.TerminalCursorBlinkOrDefault(); got != true {
		t.Errorf("explicit true = %v, want true", got)
	}
}

func TestMigrateShortcutBindings(t *testing.T) {
	t.Run("mirrors bindings into the new field and clears the legacy slot", func(t *testing.T) {
		c := appConfig{}
		c.Plugins.Shortcuts.Bindings = map[string]string{"tab.new": "Mod+KeyP"}
		changed := migrateShortcutBindings(&c)
		if !changed {
			t.Fatal("expected migration to report a change")
		}
		if c.ShortcutBindings["tab.new"] != "Mod+KeyP" {
			t.Errorf("binding not mirrored: %v", c.ShortcutBindings)
		}
		// Task 3 switched the frontend to read/write ShortcutBindings exclusively,
		// so the legacy slot is now safe to clear on the same load that mirrors it.
		if len(c.Plugins.Shortcuts.Bindings) != 0 {
			t.Errorf("legacy slot must be cleared once mirrored: %v", c.Plugins.Shortcuts.Bindings)
		}
	})

	t.Run("clears an already-mirrored legacy slot even though there is nothing new to copy", func(t *testing.T) {
		c := appConfig{ShortcutBindings: map[string]string{"tab.new": "Mod+KeyP"}}
		c.Plugins.Shortcuts.Bindings = map[string]string{"tab.new": "Mod+KeyP"}
		changed := migrateShortcutBindings(&c)
		if !changed {
			t.Error("expected a change: the legacy slot still had bindings to clear")
		}
		if c.ShortcutBindings["tab.new"] != "Mod+KeyP" {
			t.Error("new field must keep its value")
		}
		if len(c.Plugins.Shortcuts.Bindings) != 0 {
			t.Error("legacy slot must end up cleared")
		}
	})

	t.Run("legacy slot still wins on conflict, then gets cleared", func(t *testing.T) {
		c := appConfig{ShortcutBindings: map[string]string{"tab.new": "Mod+KeyN"}}
		c.Plugins.Shortcuts.Bindings = map[string]string{"tab.new": "Mod+KeyP"}
		changed := migrateShortcutBindings(&c)
		if !changed {
			t.Fatal("expected migration to report a change when the slots disagree")
		}
		if c.ShortcutBindings["tab.new"] != "Mod+KeyP" {
			t.Errorf("legacy slot must win while it is being mirrored, got %v", c.ShortcutBindings)
		}
		if len(c.Plugins.Shortcuts.Bindings) != 0 {
			t.Error("legacy slot must end up cleared after the conflict is resolved")
		}
	})

	t.Run("no-op on an empty config", func(t *testing.T) {
		c := appConfig{}
		if migrateShortcutBindings(&c) {
			t.Error("empty config needs no migration")
		}
	})

	// This is the steady state from here on: every load after the clear lands,
	// the legacy slot is empty and ShortcutBindings is the only populated
	// field. Before this task that combination was rare (or manufactured);
	// after it, it's the path every single config load takes. It was
	// previously untested even though the early-return in
	// migrateShortcutBindings made it "correct by inspection" — cover it
	// explicitly so a future edit to the clear logic can't wipe it silently.
	t.Run("steady state: legacy empty, new field populated — must not wipe the new field", func(t *testing.T) {
		c := appConfig{ShortcutBindings: map[string]string{"tab.new": "Mod+KeyP"}}
		changed := migrateShortcutBindings(&c)
		if changed {
			t.Error("expected no change once the legacy slot is already empty")
		}
		if c.ShortcutBindings["tab.new"] != "Mod+KeyP" {
			t.Errorf("new field must survive untouched: %v", c.ShortcutBindings)
		}
	})
}

func TestDefaultShellExistenceCheck(t *testing.T) {
	t.Run("absolute path that does not exist falls back to auto", func(t *testing.T) {
		c := appConfig{DefaultShell: "/nonexistent/bin/fish"}
		if got := c.DefaultShellOrDefault(); got != defaultShellAuto {
			t.Errorf("got %q, want %q", got, defaultShellAuto)
		}
	})

	t.Run("absolute path that exists is used", func(t *testing.T) {
		// A real file on whatever platform is running, not /bin/sh: this used
		// to pass on Windows only because filepath.IsAbs rejected the POSIX
		// path and skipped the check entirely — i.e. for the same reason the
		// sibling case above was silently broken.
		shell := filepath.Join(t.TempDir(), "shell")
		if err := os.WriteFile(shell, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		c := appConfig{DefaultShell: shell}
		if got := c.DefaultShellOrDefault(); got != shell {
			t.Errorf("got %q, want %q", got, shell)
		}
	})

	t.Run("non-absolute value is passed through unchecked", func(t *testing.T) {
		c := appConfig{DefaultShell: "fish"}
		if got := c.DefaultShellOrDefault(); got != "fish" {
			t.Errorf("got %q, want fish — PATH-resolved shells must not be validated", got)
		}
	})
}

// TestCrossPlatformAbsShellPaths pins the case CI caught and macOS/Linux
// cannot: default_shell syncs between machines, so the value arriving here may
// be absolute under the *other* platform's rules. filepath.IsAbs only knows
// the rules it was compiled for, and skipping the existence check is exactly
// wrong on the platform where the path is guaranteed not to resolve.
func TestCrossPlatformAbsShellPaths(t *testing.T) {
	for _, s := range []string{
		"/opt/homebrew/bin/fish", // POSIX, as seen from Windows
		`C:\Windows\System32\cmd.exe`,
		"C:/Windows/System32/cmd.exe",
		`\\server\share\pwsh.exe`,
	} {
		if !isCrossPlatformAbs(s) {
			t.Errorf("%q must be recognised as absolute under one of the two conventions", s)
		}
	}
	for _, s := range []string{"fish", "bin/fish", ""} {
		if isCrossPlatformAbs(s) {
			t.Errorf("%q is a bare name, not an absolute path", s)
		}
	}

	// The whole point: a path absolute under the other platform's rules and
	// absent here must fall back rather than reach the launcher.
	c := appConfig{DefaultShell: `C:\definitely\not\here\pwsh.exe`}
	if got := c.DefaultShellOrDefault(); got != defaultShellAuto {
		t.Errorf("got %q, want %q", got, defaultShellAuto)
	}
}
