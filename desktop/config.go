package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"sync"

	"github.com/attson/atterm/internal/appdir"
	"github.com/attson/atterm/internal/logging"
	"github.com/attson/atterm/internal/proto"
)

const (
	terminalThemeClassic       = "classic"
	terminalThemeNord          = "nord"
	terminalThemeSolarizedDark = "solarized-dark"
	terminalThemeDaylight      = "daylight"
	defaultShellAuto           = "auto"
)

const (
	localePreferenceSystem            = "system"
	localePreferenceEnglish           = "en"
	localePreferenceChineseSimplified = "zh-CN"
)

var terminalThemes = map[string]struct{}{
	terminalThemeClassic:       {},
	terminalThemeNord:          {},
	terminalThemeSolarizedDark: {},
	terminalThemeDaylight:      {},
}

// prefsMetaEntry tracks per-key sync state for the 5 synced preferences.
// Lives next to the values in config.json, but never sent to the relay.
type prefsMetaEntry struct {
	UpdatedAtLocal int64 `json:"updated_at_local"`
	Dirty          bool  `json:"dirty"`
}

// appConfig is what we persist to ~/.config/atterm/config.json.
// Empty fields mean "not configured" — RelayURL == "" disables uplink entirely.
type appConfig struct {
	// snapshotRevision identifies the configStore revision returned by Get.
	// It is process-local diagnostic metadata and is never serialized.
	snapshotRevision uint64

	RelayURL          string `json:"relay_url,omitempty"`
	RelaySessionToken string `json:"relay_session_token,omitempty"`
	// RelaySessionExpiresAt is the Unix-seconds expiry of the RelaySessionToken
	// minted by /api/pair/consume or /api/auth/login. Zero means "unknown".
	RelaySessionExpiresAt int64 `json:"relay_session_expires_at,omitempty"`
	// RelayLastEmail caches the email used in the most recent successful
	// LoginRemoteRelay call. Only used to prefill the Settings → Relay
	// form on next open; never used for authentication itself. Plaintext
	// is fine because the email is non-secret and lives next to the
	// session token in the same config.json.
	RelayLastEmail string `json:"relay_last_email,omitempty"`
	// RelaySessionUserID is the user id returned by /api/auth/login and
	// stored here so the first-login seed mechanism can key its
	// PrefsSeedMarkers entry by user id rather than email.
	RelaySessionUserID string `json:"relay_session_user_id,omitempty"`
	// RelayRealmID is the relay cluster's stable realm id (from the login
	// response). The account_key is anchored to it in the keychain so it
	// survives relay node/domain switches.
	RelayRealmID string `json:"relay_realm_id,omitempty"`
	// RelayHomeInstanceURL is the user's home relay node for this realm
	// (from the login response home_instance_url). The stateful /uplink WS
	// dials this node; empty falls back to RelayURL (single-instance).
	RelayHomeInstanceURL string `json:"relay_home_instance_url,omitempty"`
	// AllowInsecureRelay lets users opt into ws:// relays outside loopback.
	// It is off by default because ws:// exposes the bearer token and PTY data.
	AllowInsecureRelay bool `json:"allow_insecure_relay,omitempty"`
	// DisableE2EE turns off agent-side sealing for ALL sessions on this
	// desktop instance. The account_key stays loaded in memory so the JS
	// side can still decrypt frames originating from OTHER desktops, but
	// this desktop's agent stops sealing OUT / META / SessionInfo /
	// CommandEventPayload, so the relay sees plaintext content end to
	// end. Intended for testing / demo / regression of the unsealed
	// fallback path. Off by default; the user must opt in via Settings.
	DisableE2EE bool `json:"disable_e2ee,omitempty"`
	// RemotePermission is the default owner permission announced for this
	// desktop's sessions on the remote relay.
	RemotePermission string `json:"remote_permission,omitempty"`
	// RelayPaused is the user-toggled pause flag. Zero value (false) preserves
	// the existing "has URL → connect" behavior, so old config.json files
	// deserialize correctly without any migration code.
	RelayPaused bool `json:"relay_paused,omitempty"`
	// Peer Rendezvous, STUN, and TURN are local reachability preferences. They are
	// never included in Relay preferences, Peer config replication, or export.
	PeerRendezvousMode string   `json:"peer_rendezvous_mode,omitempty"`
	PeerRendezvousURL  string   `json:"peer_rendezvous_url,omitempty"`
	PeerSTUNMode       string   `json:"peer_stun_mode,omitempty"`
	PeerSTUNURLs       []string `json:"peer_stun_urls,omitempty"`
	PeerTURNEnabled    bool     `json:"peer_turn_enabled,omitempty"`
	PeerTURNURLs       []string `json:"peer_turn_urls,omitempty"`
	PeerTURNUsername   string   `json:"peer_turn_username,omitempty"`
	// Peer LAN-only policy and Manual LAN reachability are local-only. They are
	// never replicated because they describe this installation's network and
	// whether it may contact public Peer reachability services.
	PeerLANOnly          bool                 `json:"peer_lan_only,omitempty"`
	PeerLANEnabled       bool                 `json:"peer_lan_enabled,omitempty"`
	PeerLANAutoDiscovery bool                 `json:"peer_lan_auto_discovery,omitempty"`
	PeerLANAdvertiseHost string               `json:"peer_lan_advertise_host,omitempty"`
	PeerLANPort          int                  `json:"peer_lan_port,omitempty"`
	PeerLANRoutes        []PeerManualLANRoute `json:"peer_lan_routes,omitempty"`
	// LocalePreference controls UI language. Empty means "system" so older
	// configs keep following the OS/browser language after upgrade.
	LocalePreference string `json:"locale_preference,omitempty"`
	// TrafficTimeZone is the account-wide IANA zone used for reporting-day
	// boundaries. Timestamp rendering still follows each device's system zone.
	TrafficTimeZone string `json:"traffic_time_zone,omitempty"`
	// LocalAdminPassword is the stable password for the desktop-only admin
	// user (local@atterm.local) that owns the in-process mini-relay's
	// userstore. Generated on first run and persisted so the desktop can
	// re-mint a fresh session token on every launch. This file lives in
	// the user's config dir; it is NOT secret from the user, but it is
	// the only key holders of this machine's local relay sessions.
	LocalAdminPassword string `json:"local_admin_password,omitempty"`
	// TerminalTheme is the user's global desktop terminal theme preference.
	// Unknown values fall back to classic so older configs remain usable.
	TerminalTheme string `json:"terminal_theme,omitempty"`
	// Terminal appearance. Zero values mean "never set" and resolve to the
	// hardcoded defaults that shipped before these became settings, so an
	// upgrading user sees no change. Accessors clamp rather than reject:
	// a corrupt config.json should degrade to a usable terminal, not a
	// broken one.
	TerminalFontHead    string  `json:"terminal_font_head,omitempty"`
	TerminalFontSize    int     `json:"terminal_font_size,omitempty"`
	TerminalLineHeight  float64 `json:"terminal_line_height,omitempty"`
	TerminalCursorStyle string  `json:"terminal_cursor_style,omitempty"`
	TerminalCursorBlink *bool   `json:"terminal_cursor_blink,omitempty"`
	TerminalScrollback  int     `json:"terminal_scrollback,omitempty"`
	// DefaultShell selects the shell used for new local sessions. Empty or
	// "auto" lets AT Term choose the first supported shell available locally.
	DefaultShell string `json:"default_shell,omitempty"`
	// LogToFileEnabled controls whether desktop logs are persisted to a file.
	// Nil means "never set" and defaults to true for existing installs.
	LogToFileEnabled *bool `json:"log_to_file_enabled,omitempty"`
	// LogFilePath overrides the platform default desktop log file path.
	// Empty means "use the platform default".
	LogFilePath string `json:"log_file_path,omitempty"`
	// LogLevel is the minimum severity written to the log file
	// ("DEBUG"/"INFO"/"WARN"/"ERROR"). Empty or unrecognized means INFO.
	// Per-frame and per-keystroke tracing is logged at DEBUG, so leaving this
	// at INFO keeps the rotating file readable while the instrumentation stays
	// one dropdown away.
	LogLevel string `json:"log_level,omitempty"`
	// DebugEnabled and DebugScopes gate generation of verbose diagnostic
	// records independently from the file's normal severity threshold.
	DebugEnabled *bool    `json:"debug_enabled,omitempty"`
	DebugScopes  []string `json:"debug_scopes,omitempty"`
	DebugUntil   string   `json:"debug_until,omitempty"`

	// Auto-update settings. Nil means "never set" → treated as default true
	// at read time. Stored as a pointer so we can distinguish "user opted
	// out" from "fresh install".
	AutoCheckUpdates *bool  `json:"auto_check_updates,omitempty"`
	LastCheckAt      int64  `json:"last_check_at,omitempty"`
	SkipVersion      string `json:"skip_version,omitempty"`
	UpdateGHProxyURL string `json:"update_gh_proxy_url,omitempty"`

	// NotificationsEnabled controls whether terminal BEL (\x07) triggers a
	// native system notification when the window is unfocused. Nil means
	// "never set" and defaults to true for existing installs.
	NotificationsEnabled *bool `json:"notifications_enabled,omitempty"`

	// AINotificationsOnly, when true, limits Feishu notifications to AI
	// sessions (shell sessions are skipped). Nil means "never set" and
	// defaults to true.
	AINotificationsOnly *bool `json:"ai_notifications_only,omitempty"`
	// Feishu card notification switches are local host policy: each pointer is
	// nil for configs written before the switch existed and therefore resolves
	// to enabled, preserving the notification behavior users already had.
	FeishuNotifyCommandSuccess *bool `json:"feishu_notify_command_success,omitempty"`
	FeishuNotifyCommandFailure *bool `json:"feishu_notify_command_failure,omitempty"`
	FeishuNotifyCommandSealed  *bool `json:"feishu_notify_command_sealed,omitempty"`
	FeishuNotifyWaitingInput   *bool `json:"feishu_notify_waiting_input,omitempty"`
	FeishuNotifyAskQuestion    *bool `json:"feishu_notify_ask_question,omitempty"`

	// FeishuModePref is the user's explicit choice for Feishu integration
	// mode. "auto" (default) follows the relay login state; "local" forces
	// the local LongConn path; "relay" requests relay-borrowed mode and
	// falls back to local when not effectively logged in.
	FeishuModePref string `json:"feishu_mode_pref,omitempty"`

	// PtyInputDebugEnabled logs every byte slice written into a session PTY
	// (hex, tagged [pty-input] at DEBUG) for diagnosing stuck/dropped input.
	PtyInputDebugEnabled *bool `json:"ptyInputDebugEnabled,omitempty"`

	// ShellIntegrationEnabled controls whether atterm-spawned shells receive
	// OSC 133 hook injection at spawn time. Nil means "never set" and
	// defaults to true for existing installs. Only affects new sessions;
	// already-running PTYs keep their current behavior.
	ShellIntegrationEnabled *bool `json:"shell_integration_enabled,omitempty"`

	// RecoveryDialogEnabled gates the startup recovery dialog. Nil means
	// "never set" → default true. Stored as pointer so we can distinguish
	// "user opted out" from "fresh install".
	RecoveryDialogEnabled *bool `json:"recovery_dialog_enabled,omitempty"`

	// HookAutoInstallEnabled controls whether the desktop materializes
	// the atterm-hook binary and patches ~/.claude/settings.json on
	// startup. Nil means "never set" → default true for fresh installs.
	HookAutoInstallEnabled *bool `json:"hook_auto_install_enabled,omitempty"`
	// CommandNotifyThresholdSeconds gates the command-finished notification:
	// commands shorter than this duration (start-to-finish) do not produce
	// a notification. Nil → default 10. Clamped to [1, 600] at read time.
	CommandNotifyThresholdSeconds *int `json:"command_notify_threshold_seconds,omitempty"`

	// WebglRendererEnabled controls whether xterm loads xterm-addon-webgl
	// for GPU-accelerated rendering. Nil means "never set" and resolves to
	// the platform default: false on Linux (NVIDIA proprietary + X11 +
	// WebKitGTK paint the cursor / last-cell on a delayed schedule that
	// surfaces as visible typing lag even when CPU is idle — #48), true
	// on macOS/Windows so the #33 light-theme ghosting fix stays active.
	WebglRendererEnabled *bool `json:"webgl_renderer_enabled,omitempty"`

	// DirectP2PEnabled opts this device into the beta Relay-assisted direct
	// terminal route. It gates both client upgrade attempts and this desktop's
	// direct host listener; false keeps the established Relay-only behavior.
	DirectP2PEnabled bool `json:"direct_p2p_enabled,omitempty"`
	// This device alone decides whether inactive remote panes retain subscriptions.
	PauseRemoteSubscriptionsInBackground bool `json:"pause_remote_subscriptions_in_background,omitempty"`
	// Voice is device-local because installed recognizers and synthesis voices
	// differ per machine. It is deliberately excluded from preference sync.
	Voice VoicePreferences `json:"voice,omitempty"`

	// Plugins is the plugin-system block. Defaults filled in on first run.
	Plugins PluginConfig `json:"plugins"`

	// QuickTemplates persists the user's quick-action button list. Empty
	// or absent means "use defaults" — the renderer seeds DEFAULT_TEMPLATES
	// in that case. See docs/superpowers/specs/2026-06-04-quick-templates-design.md.
	QuickTemplates []QuickTemplate `json:"quick_templates,omitempty"`
	// Snippets persists long command templates separately from QuickTemplates.
	// Keeping the collections split prevents older clients from rendering a
	// long command as a directly executable quick-action button.
	Snippets []Snippet `json:"snippets,omitempty"`

	// TaskPreset is the user's chosen session-bar display style.
	// Empty falls back to "iconOnly" at read time.
	TaskPreset string `json:"task_preset,omitempty"`
	// TaskGroupBy controls how the session bar groups rows: "host" (per
	// machine, default) or "state" (per task_state). Empty falls back to
	// "host" at read time.
	TaskGroupBy string `json:"task_group_by,omitempty"`
	// TaskSidebarCollapsed records whether the task sidebar panel is collapsed.
	// Zero value (false) means expanded, which is the default.
	TaskSidebarCollapsed bool `json:"task_sidebar_collapsed,omitempty"`
	// TaskSidebarWidth is the persisted pixel width of the task sidebar
	// (expanded mode). 0 means "use default 240"; valid range enforced
	// on Set in app.go.
	TaskSidebarWidth int `json:"task_sidebar_width,omitempty"`

	// ShortcutBindings holds action-id → binding-string overrides. Hoisted out
	// of Plugins.Shortcuts.Bindings so it can be synced on its own key: the
	// plugins blob mixes in machine-local state (which plugins are enabled)
	// that must not travel between devices.
	ShortcutBindings map[string]string `json:"shortcut_bindings,omitempty"`

	// PinnedSessionIDs holds session_ids the user has pinned to the top of
	// the session bar. Order in the slice is not meaningful — the frontend
	// sorts pinned rows by task_state urgency, same as other groups. Stale
	// ids (session gone) are kept in place: they render as nothing while
	// absent and reappear if the session returns; the frontend never
	// deletes ids the user did not explicitly unpin.
	PinnedSessionIDs []string `json:"pinned_session_ids,omitempty"`

	// SSHHosts is the saved SSH host list (non-secret fields only).
	// Credentials live in the keyring keyed by SSHHost.ID, never here.
	SSHHosts []SSHHost `json:"ssh_hosts,omitempty"`

	// SSHKeys is the saved SSH key vault (non-secret fields only).
	// Private keys live in the keyring keyed by SSHKey.ID, never here.
	SSHKeys []SSHKey `json:"ssh_keys,omitempty"`

	// PrefsMeta records per-key sync state (last local update timestamp and
	// dirty flag) for the synced preferences. Never sent to the relay.
	PrefsMeta map[string]prefsMetaEntry `json:"prefs_meta,omitempty"`
	// PrefsSeedMarkers records whether the first-login seed upload has run
	// for a given relay user id. Keyed by user id to survive logout/login.
	PrefsSeedMarkers map[string]bool `json:"prefs_seed_markers,omitempty"`
}

// AutoCheckUpdatesOrDefault returns the user's preference, defaulting to
// true when the field has never been set (fresh installs).
func (c appConfig) AutoCheckUpdatesOrDefault() bool {
	if c.AutoCheckUpdates == nil {
		return true
	}
	return *c.AutoCheckUpdates
}

func (c appConfig) NotificationsEnabledOrDefault() bool {
	if c.NotificationsEnabled == nil {
		return true
	}
	return *c.NotificationsEnabled
}

// AINotificationsOnlyOrDefault returns the user's preference, defaulting to
// true (only AI sessions notify) when unset.
func (c appConfig) AINotificationsOnlyOrDefault() bool {
	if c.AINotificationsOnly == nil {
		return true
	}
	return *c.AINotificationsOnly
}

func enabledByDefault(v *bool) bool {
	return v == nil || *v
}

func (c appConfig) FeishuCardNotificationSettingsOrDefault() FeishuCardNotificationSettings {
	return FeishuCardNotificationSettings{
		CommandSuccess: enabledByDefault(c.FeishuNotifyCommandSuccess),
		CommandFailure: enabledByDefault(c.FeishuNotifyCommandFailure),
		CommandSealed:  enabledByDefault(c.FeishuNotifyCommandSealed),
		WaitingInput:   enabledByDefault(c.FeishuNotifyWaitingInput),
		AskQuestion:    enabledByDefault(c.FeishuNotifyAskQuestion),
	}
}

// FeishuModePrefOrDefault returns the persisted preference, normalizing
// unset / unknown values to "auto" (preserves the historical auto-resolve
// behavior).
func (c appConfig) FeishuModePrefOrDefault() string {
	switch c.FeishuModePref {
	case "auto", "local", "relay":
		return c.FeishuModePref
	default:
		return "auto"
	}
}

func (c appConfig) PtyInputDebugEnabledOrDefault() bool {
	if c.PtyInputDebugEnabled == nil {
		return false
	}
	return *c.PtyInputDebugEnabled
}

func (c appConfig) RecoveryDialogEnabledOrDefault() bool {
	if c.RecoveryDialogEnabled == nil {
		return true
	}
	return *c.RecoveryDialogEnabled
}

func (c appConfig) HookAutoInstallEnabledOrDefault() bool {
	if c.HookAutoInstallEnabled == nil {
		return true
	}
	return *c.HookAutoInstallEnabled
}

func (c appConfig) RemotePermissionOrDefault() string {
	switch c.RemotePermission {
	case proto.RemotePermissionView, proto.RemotePermissionControl, proto.RemotePermissionFull:
		return c.RemotePermission
	default:
		return proto.RemotePermissionFull
	}
}

func (c appConfig) TerminalThemeOrDefault() string {
	if isSupportedTerminalTheme(c.TerminalTheme) {
		return c.TerminalTheme
	}
	return terminalThemeClassic
}

const (
	terminalFontSizeDefault = 13
	terminalFontSizeMin     = 8
	terminalFontSizeMax     = 32

	terminalLineHeightDefault = 1.0
	terminalLineHeightMin     = 1.0
	terminalLineHeightMax     = 2.0

	terminalCursorStyleDefault = "block"

	// terminalScrollbackDefault is the value #343 settled on after output
	// floods pushed memory to ~600 MB across a dozen panes. The ceiling is
	// the pre-#343 value: known to survive on one pane, known to hurt across
	// many. Roughly 2.75 KB/line at 200 columns, per pane.
	terminalScrollbackDefault = 5000
	terminalScrollbackMax     = 20000
)

func isSupportedCursorStyle(s string) bool {
	switch s {
	case "block", "underline", "bar":
		return true
	}
	return false
}

func (c appConfig) TerminalFontHeadOrDefault() string { return strings.TrimSpace(c.TerminalFontHead) }

func (c appConfig) TerminalFontSizeOrDefault() int {
	if c.TerminalFontSize == 0 {
		return terminalFontSizeDefault
	}
	if c.TerminalFontSize < terminalFontSizeMin {
		return terminalFontSizeMin
	}
	if c.TerminalFontSize > terminalFontSizeMax {
		return terminalFontSizeMax
	}
	return c.TerminalFontSize
}

func (c appConfig) TerminalLineHeightOrDefault() float64 {
	if c.TerminalLineHeight == 0 {
		return terminalLineHeightDefault
	}
	if c.TerminalLineHeight < terminalLineHeightMin {
		return terminalLineHeightMin
	}
	if c.TerminalLineHeight > terminalLineHeightMax {
		return terminalLineHeightMax
	}
	return c.TerminalLineHeight
}

func (c appConfig) TerminalCursorStyleOrDefault() string {
	if isSupportedCursorStyle(c.TerminalCursorStyle) {
		return c.TerminalCursorStyle
	}
	return terminalCursorStyleDefault
}

func (c appConfig) TerminalCursorBlinkOrDefault() bool {
	if c.TerminalCursorBlink == nil {
		return true
	}
	return *c.TerminalCursorBlink
}

func (c appConfig) TerminalScrollbackOrDefault() int {
	if c.TerminalScrollback <= 0 {
		return terminalScrollbackDefault
	}
	if c.TerminalScrollback > terminalScrollbackMax {
		return terminalScrollbackMax
	}
	return c.TerminalScrollback
}

// taskPresetDefault is the preset used when TaskPreset has never been set.
const taskPresetDefault = "iconOnly"

func (c appConfig) TaskPresetOrDefault() string {
	switch c.TaskPreset {
	case "iconOnly", "iconLabel":
		return c.TaskPreset
	default:
		return taskPresetDefault
	}
}

// taskGroupByDefault is what the session bar uses when TaskGroupBy is unset.
const taskGroupByDefault = "host"

func (c appConfig) TaskGroupByOrDefault() string {
	switch c.TaskGroupBy {
	case "host", "state":
		return c.TaskGroupBy
	default:
		return taskGroupByDefault
	}
}

const defaultTaskSidebarWidth = 240

func (c appConfig) TaskSidebarWidthOrDefault() int {
	if c.TaskSidebarWidth == 0 {
		return defaultTaskSidebarWidth
	}
	return c.TaskSidebarWidth
}

func (c appConfig) LocalePreferenceOrDefault() string {
	switch c.LocalePreference {
	case localePreferenceSystem, localePreferenceEnglish, localePreferenceChineseSimplified:
		return c.LocalePreference
	default:
		return localePreferenceSystem
	}
}

// PrefsSeedMarkerFor reports whether the first-login seed upload has
// already run for the given relay user id. Lives separately from
// PrefsMeta so logout/login doesn't have to touch the meta map.
func (c appConfig) PrefsSeedMarkerFor(userID string) bool {
	if c.PrefsSeedMarkers == nil {
		return false
	}
	return c.PrefsSeedMarkers[userID]
}

// DefaultShellOrDefault resolves the configured shell, falling back to auto
// when it cannot be used on THIS machine.
//
// Default shell is device-local. Keep the existence check for older synced
// values, imported configs, and shells removed after configuration.
// Non-absolute values are PATH-resolved at spawn time.
//
// isCrossPlatformAbs reports whether s looks like an absolute path under either
// POSIX or Windows rules. filepath.IsAbs only knows the rules of the platform
// it is compiled for, which is wrong for any value that travels between
// machines.
func isCrossPlatformAbs(s string) bool {
	if filepath.IsAbs(s) {
		return true
	}
	if strings.HasPrefix(s, "/") { // POSIX path seen on Windows
		return true
	}
	// Windows path seen elsewhere: drive letter, or a UNC share.
	if len(s) >= 3 && s[1] == ':' && (s[2] == '\\' || s[2] == '/') {
		return true
	}
	return strings.HasPrefix(s, `\\`)
}

func (c appConfig) DefaultShellOrDefault() string {
	shell := strings.TrimSpace(c.DefaultShell)
	if shell == "" || strings.EqualFold(shell, defaultShellAuto) {
		return defaultShellAuto
	}
	// "Absolute" has to mean absolute by *either* convention, because this value
	// syncs between machines: a Mac's /opt/homebrew/bin/fish is not
	// filepath.IsAbs on Windows, so trusting filepath alone would skip the
	// check on the one platform where the path is guaranteed not to exist and
	// hand the launcher a shell it can never start. The reverse holds too —
	// C:\...\pwsh.exe reaching a Linux box.
	if isCrossPlatformAbs(shell) {
		if _, err := os.Stat(shell); err != nil {
			logWarn("config", "configured shell %q is not present on this machine; falling back to auto", shell)
			return defaultShellAuto
		}
	}
	return shell
}

func (c appConfig) LogToFileEnabledOrDefault() bool {
	if c.LogToFileEnabled == nil {
		return true
	}
	return *c.LogToFileEnabled
}

func (c appConfig) LogFilePathOrDefault() string {
	if c.LogFilePath != "" {
		return c.LogFilePath
	}
	return defaultLogFilePath()
}

// LogLevelOrDefault resolves the configured write threshold. A missing or
// malformed value falls back to INFO rather than refusing to start — a typo in
// config.json must not cost the user their app.
func (c appConfig) LogLevelOrDefault() logging.Level {
	return logging.ParseLevelOr(c.LogLevel, logging.LevelInfo)
}

func (c appConfig) DebugEnabledOrDefault() bool {
	if c.DebugEnabled == nil {
		return c.LogLevelOrDefault() == logging.LevelDebug
	}
	return *c.DebugEnabled
}

func (c appConfig) DebugScopesOrDefault() []string {
	if len(c.DebugScopes) == 0 {
		return []string{desktopDebugScopeAll}
	}
	return normalizeDesktopDebugScopes(c.DebugScopes)
}

func (c appConfig) ShellIntegrationEnabledOrDefault() bool {
	if c.ShellIntegrationEnabled == nil {
		return true
	}
	return *c.ShellIntegrationEnabled
}

// WebglRendererEnabledOrDefault returns the user's preference for the xterm
// WebGL renderer. See the field comment for the rationale behind the
// platform-specific default.
func (c appConfig) WebglRendererEnabledOrDefault() bool {
	if c.WebglRendererEnabled == nil {
		return defaultWebglRendererEnabledFor(runtime.GOOS)
	}
	return *c.WebglRendererEnabled
}

// defaultWebglRendererEnabledFor is split out from WebglRendererEnabledOrDefault
// so tests can exercise every platform branch without GOOS injection tricks.
func defaultWebglRendererEnabledFor(goos string) bool {
	return goos != "linux"
}

func (c appConfig) CommandNotifyThresholdSecondsOrDefault() int {
	const (
		minSec     = 1
		maxSec     = 600
		defaultSec = 10
	)
	if c.CommandNotifyThresholdSeconds == nil {
		return defaultSec
	}
	v := *c.CommandNotifyThresholdSeconds
	if v < minSec {
		return minSec
	}
	if v > maxSec {
		return maxSec
	}
	return v
}

func isSupportedTerminalTheme(theme string) bool {
	_, ok := terminalThemes[theme]
	return ok
}

func isSupportedTaskPreset(p string) bool {
	switch p {
	case "iconOnly", "iconLabel":
		return true
	}
	return false
}

func isSupportedTaskGroupBy(p string) bool {
	switch p {
	case "host", "state":
		return true
	}
	return false
}

func supportedTerminalThemes() []string {
	return []string{
		terminalThemeClassic,
		terminalThemeNord,
		terminalThemeSolarizedDark,
		terminalThemeDaylight,
	}
}

func configPath() string {
	dir, err := appdir.ConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "config.json")
}

// migrateShortcutBindings mirrors bindings from the legacy plugin slot into
// the top-level field, then clears the legacy slot, and reports whether it
// changed anything.
//
// The clear landed in the same commit as the frontend swap to
// GetShortcutBindings/SetShortcutBindings (Task 3) on purpose: clearing
// earlier — while the Settings UI still wrote Plugins.Shortcuts.Bindings via
// SetPluginConfig, a path that bypasses this function entirely — would have
// blanked every custom shortcut for anyone on a build between the two
// changes, and an edit made in that window would have been written to the
// legacy slot and then silently dropped on the next load. Now that the
// frontend reads and writes only the new field, there is no writer left to
// race with the clear.
//
// While the legacy slot is non-empty it still wins on conflict: an edit made
// through the old path (e.g. a hand-edited config.json) is mirrored forward
// rather than lost, before the slot is cleared out from under it.
func migrateShortcutBindings(c *appConfig) bool {
	changed := false
	old := c.Plugins.Shortcuts.Bindings
	if len(old) > 0 && !maps.Equal(c.ShortcutBindings, old) {
		c.ShortcutBindings = maps.Clone(old)
		changed = true
	}
	if len(c.Plugins.Shortcuts.Bindings) > 0 {
		c.Plugins.Shortcuts.Bindings = nil
		changed = true
	}
	return changed
}

// configStore is a thin lock-protected wrapper around appConfig with disk I/O.
type configStore struct {
	// Serialize SSH credential changes with the metadata and bindings they refer
	// to. The ordinary config lock alone cannot protect a keychain rollback.
	sshMu        sync.Mutex
	mu           sync.Mutex
	cfg          appConfig
	loadErr      error
	loadState    string
	loadedFields []string
	revision     uint64
	// onCommit, when set, runs after every Set — outside the lock. It exists
	// because some state *outside* the config has to follow the config: a
	// running port-forward tunnel whose rule was just deleted (see
	// tunnelManager.reconcile). Hooking here rather than in each caller is
	// what makes the coverage total, and the coverage is the point: a rule
	// can vanish through UpdateSSHHost, through DeleteSSHHost, or through an
	// inbound sync (appConfigAdapter.WriteValue, which writes the host list
	// straight into the store and never goes near either of them).
	onCommit func(appConfig)
}

// setOnCommit installs the post-commit observer. Wired once during App
// construction/startup, before anything can be writing config.
func (s *configStore) setOnCommit(fn func(appConfig)) {
	s.mu.Lock()
	s.onCommit = fn
	s.mu.Unlock()
}

func loadConfig() *configStore {
	s := &configStore{loadState: "missing"}
	p := configPath()
	if p == "" {
		s.loadState = "unavailable"
		s.loadErr = errors.New("user config dir unavailable")
	} else if data, err := os.ReadFile(p); err == nil {
		if err := json.Unmarshal(data, &s.cfg); err != nil {
			s.loadState = "invalid"
			s.loadErr = fmt.Errorf("parse %s: %w", p, err)
		} else {
			s.loadState = "loaded"
			s.loadedFields = jsonTopLevelFields(data)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		s.loadState = "unreadable"
		s.loadErr = fmt.Errorf("read %s: %w", p, err)
	}
	// applyDefaults MUST run on every path, including "no config file yet".
	// It used to be skipped when ReadFile failed, which is exactly the first
	// run: the frontend was then handed a zero-valued plugin block, and
	// because ValidatePluginConfig rejects panelWidthPx=0, enabling ANY
	// plugin failed with "fileExplorer.panelWidthPx out of bounds" until the
	// app was restarted (the second load reads the file and does apply
	// defaults, which is what made this look intermittent).
	s.cfg.Plugins.applyDefaults()
	// migrateShortcutBindings runs on every load (idempotent) so a config
	// written before the hoist keeps working without a one-off migration step.
	migrateShortcutBindings(&s.cfg)
	return s
}

// LoadError reports why an existing config could not be loaded. A missing
// file is a valid first run and therefore does not produce an error.
func (s *configStore) LoadError() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadErr
}

// LogLoad records the on-disk shape observed by loadConfig after the desktop
// logging sink is ready. Only top-level JSON field names are emitted; config
// values never cross this diagnostic boundary.
func (s *configStore) LogLoad() {
	s.mu.Lock()
	state := s.loadState
	fields := append([]string(nil), s.loadedFields...)
	err := s.loadErr
	s.mu.Unlock()
	if state == "" {
		state = "memory"
	}
	fieldList := strings.Join(fields, ",")
	if fieldList == "" {
		fieldList = "-"
	}
	if err != nil {
		logWarn("config", "load state=%s fields=%s result=error error_type=%T", state, fieldList, err)
		return
	}
	logInfo("config", "load state=%s fields=%s result=ok", state, fieldList)
}

func jsonTopLevelFields(data []byte) []string {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(data, &object); err != nil {
		return nil
	}
	fields := make([]string, 0, len(object))
	for field := range object {
		fields = append(fields, field)
	}
	sort.Strings(fields)
	return fields
}

// detachMaps returns a copy of c whose reference-backed fields are freshly
// allocated.
//
// appConfig is copied by value everywhere, but a struct copy duplicates a map
// header, not its backing table — so a plain copy leaves PrefsMeta and
// PrefsSeedMarkers aliased to the store's live maps. Callers then do
// read-modify-write (`c := store.Get(); c.PrefsMeta[k] = v; store.Set(c)`)
// and mutate shared state *outside* the mutex. A single pin drives that from
// three goroutines within a few hundred ms — the UI binding (updatePref), the
// background prefssync Push, and the relay prefs-watch Pull — which in Go is
// a fatal "concurrent map writes" or a silently corrupted hash table.
// Detaching on both Get and Set makes the store properly value-semantic, so
// the only mutations of stored maps and slices happen under the lock.
func detachMaps(c appConfig) appConfig {
	if c.PeerSTUNURLs != nil {
		c.PeerSTUNURLs = append([]string(nil), c.PeerSTUNURLs...)
	}
	if c.PeerTURNURLs != nil {
		c.PeerTURNURLs = append([]string(nil), c.PeerTURNURLs...)
	}
	if c.PrefsMeta != nil {
		m := make(map[string]prefsMetaEntry, len(c.PrefsMeta))
		for k, v := range c.PrefsMeta {
			m[k] = v
		}
		c.PrefsMeta = m
	}
	if c.PrefsSeedMarkers != nil {
		m := make(map[string]bool, len(c.PrefsSeedMarkers))
		for k, v := range c.PrefsSeedMarkers {
			m[k] = v
		}
		c.PrefsSeedMarkers = m
	}
	if c.ShortcutBindings != nil {
		m := make(map[string]string, len(c.ShortcutBindings))
		for k, v := range c.ShortcutBindings {
			m[k] = v
		}
		c.ShortcutBindings = m
	}
	return c
}

// Get returns a snapshot of the current config. The snapshot's maps are the
// caller's own — mutating them does not touch the store (see detachMaps).
func (s *configStore) Get() appConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := detachMaps(s.cfg)
	c.snapshotRevision = s.revision
	return c
}

// Set replaces the config and persists it to disk atomically (write-temp-rename).
// The caller's maps are copied in, so it may keep using them afterwards.
//
// The onCommit observer runs after the store lock is released — never while
// holding it, so an observer is free to call back into anything (including
// Get) without deadlocking, and so no other lock is ever taken underneath
// s.mu. It runs even when the disk write failed: s.cfg has already been
// replaced by then, so every reader is looking at the new value regardless,
// and an observer that skipped it would be out of step with what the UI shows.
func (s *configStore) Set(c appConfig) error {
	event, err := s.write(c)
	fields := strings.Join(event.fields, ",")
	if fields == "" {
		fields = "-"
	}
	if err != nil {
		logWarn("config", "write source=%s base_rev=%d current_rev=%d next_rev=%d stale=%t fields=%s result=error error_type=%T",
			event.source, event.baseRevision, event.currentRevision, event.nextRevision,
			event.baseRevision != event.currentRevision, fields, err)
	} else {
		logInfo("config", "write source=%s base_rev=%d current_rev=%d next_rev=%d stale=%t fields=%s result=ok",
			event.source, event.baseRevision, event.currentRevision, event.nextRevision,
			event.baseRevision != event.currentRevision, fields)
	}
	// Read the observer and the *current* config together, so two racing Sets
	// both observe the winner rather than each observing its own snapshot.
	s.mu.Lock()
	hook, committed := s.onCommit, detachMaps(s.cfg)
	s.mu.Unlock()
	if hook != nil {
		hook(committed)
	}
	return err
}

type configWriteEvent struct {
	source          string
	baseRevision    uint64
	currentRevision uint64
	nextRevision    uint64
	fields          []string
}

func (s *configStore) write(c appConfig) (configWriteEvent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	event := configWriteEvent{
		source:          configWriteSource(),
		baseRevision:    c.snapshotRevision,
		currentRevision: s.revision,
		nextRevision:    s.revision,
		fields:          changedConfigFields(s.cfg, c),
	}
	if s.loadErr != nil {
		return event, fmt.Errorf("refusing to overwrite config after load failure: %w", s.loadErr)
	}
	s.revision++
	event.nextRevision = s.revision
	c.snapshotRevision = s.revision
	s.cfg = detachMaps(c)
	p := configPath()
	if p == "" {
		return event, errors.New("user config dir unavailable")
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return event, err
	}
	// Marshal the detached copy, not the caller's struct: serializing the
	// caller's maps here would read them outside their owner's control and
	// reintroduce the very race this detaching exists to remove.
	data, err := json.MarshalIndent(s.cfg, "", "  ")
	if err != nil {
		return event, err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return event, err
	}
	return event, os.Rename(tmp, p)
}

func changedConfigFields(before, after appConfig) []string {
	t := reflect.TypeOf(before)
	bv := reflect.ValueOf(before)
	av := reflect.ValueOf(after)
	fields := make([]string, 0)
	for i := 0; i < t.NumField(); i++ {
		field := t.Field(i)
		if !field.IsExported() {
			continue
		}
		name := strings.Split(field.Tag.Get("json"), ",")[0]
		if name == "" || name == "-" {
			continue
		}
		if !reflect.DeepEqual(bv.Field(i).Interface(), av.Field(i).Interface()) {
			fields = append(fields, name)
		}
	}
	sort.Strings(fields)
	return fields
}

func configWriteSource() string {
	pc, file, line, ok := runtime.Caller(3)
	if !ok {
		return "unknown"
	}
	name := "unknown"
	if fn := runtime.FuncForPC(pc); fn != nil {
		name = fn.Name()
		if idx := strings.LastIndex(name, "/"); idx >= 0 {
			name = name[idx+1:]
		}
		if idx := strings.LastIndex(name, "."); idx >= 0 {
			name = name[idx+1:]
		}
	}
	return fmt.Sprintf("%s:%d:%s", filepath.Base(file), line, name)
}
