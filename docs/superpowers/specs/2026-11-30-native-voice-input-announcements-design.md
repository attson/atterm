# Native voice input and AI announcements

Date: 2026-11-30
Status: Draft; pending review before implementation planning

## 1. Goal

Add client-local voice input and an opt-in announcement mode to AT Term's
native clients. Voice input turns a press-to-talk recording into editable text
and inserts the confirmed text through the existing terminal input path.
Announcement mode speaks AI session state transitions when the user is not
already looking at that session.

The first release has these product decisions:

- Native clients only. The browser does not expose voice controls yet.
- Voice input is press-to-talk, followed by an editable review step.
- Confirming a transcript inserts text but does not append Enter.
- Announcements are disabled by default and are device-local.
- Announcement content is the session label plus state only. It does not read
  terminal output or the last assistant response.
- Desktop can announce while its window is unfocused or minimized. iOS can
  announce a non-focused session while the app is active, but does not promise
  TTS after the app has been suspended in the background.
- Audio never enters the relay, terminal protocol, logs, recovery snapshots,
  account sync, or notification payloads.

## 2. Non-goals

- Browser Web Speech API support.
- A hosted AT Term speech recognition service.
- Uploading audio to a user-configured Whisper/OpenAI-compatible endpoint.
- Bundling a Whisper/Vosk model with desktop releases.
- Reading arbitrary PTY output, ANSI-stripped scrollback, secrets, or complete
  assistant responses aloud.
- Continuous listening, wake words, or automatic submission with Enter.
- Reliable iOS TTS after the app has entered the suspended background state.
- New relay frames, protocol fields, E2EE envelopes, or server persistence.

## 3. Architecture

Recognition and synthesis are two independent, local flows behind one optional
platform bridge:

```text
microphone
  -> native recognition adapter
  -> editable transcript preview
  -> existing TerminalView input authority checks
  -> SessionConnection.sendInput(text)

merged local/remote session list
  -> announcement transition detector
  -> focus/background policy + deduplication + per-session mute
  -> native speech synthesis adapter
  -> system audio output
```

`desktop/frontend/src/platform/types.ts` gains an optional `voice` member.
Web omits the member, so shared components feature-detect voice instead of
assuming every platform supports it. Capability discovery distinguishes
recognition and synthesis because Linux initially supports only synthesis and
an installed language may provide only one direction.

`App.vue` creates one announcement coordinator over `useSessions().all`. This
is the canonical merged, already-decrypted session list and includes sessions
which are visible in the sidebar but do not currently own a mounted
`TerminalView`. A single coordinator also prevents split panes from producing
duplicate utterances.

Each mounted `TerminalView` may render one `VoiceInputControl`. The component
uses the pane's existing `terminalInputSender`, connection state, driver state,
and remote permission checks. It does not create a second connection or send
through a new backend binding.

The native bridge serializes microphone ownership and speech output process
wide. Starting recognition stops active synthesis first, preventing the
speaker output from being re-recognized.

## 4. Shared contracts

The frontend contract is callback-based so Wails events and Capacitor plugin
listeners can be normalized behind the platform adapter:

```ts
export interface VoiceCapabilities {
  recognition: boolean
  synthesis: boolean
  onDeviceRecognition: boolean
  recognitionLocales: string[]
  synthesisVoices: VoiceInfo[]
}

export type VoiceRecognitionEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'ended' }
  | { type: 'error'; code: VoiceErrorCode }

export interface VoiceRecognitionSession {
  stop(): Promise<void>
  cancel(): Promise<void>
}

export interface VoiceBridge {
  capabilities(): Promise<VoiceCapabilities>
  loadPreferences(): Promise<VoicePreferences>
  savePreferences(preferences: VoicePreferences): Promise<void>
  startRecognition(
    options: { locale: string },
    onEvent: (event: VoiceRecognitionEvent) => void,
  ): Promise<VoiceRecognitionSession>
  speak(request: {
    id: string
    text: string
    locale: string
    voiceId?: string
    rate: number
  }): Promise<void>
  stopSpeaking(): Promise<void>
}
```

`speak()` resolves when the utterance finishes and rejects with a stable voice
error, allowing the shared coordinator to advance its queue without guessing
platform duration. The platform adapters compose native audio calls with their
device-local preference store; native plugins do not independently persist a
second copy of the preferences.

Stable error codes are `permission-denied`, `permission-restricted`,
`recognizer-unavailable`, `locale-unavailable`, `microphone-busy`, `no-speech`,
`interrupted`, and `internal`. Platform-specific messages remain below the
adapter and are not used as UI control flow.

The device-local preference model is:

```ts
export interface VoicePreferences {
  announcementsEnabled: boolean
  announceWaitingInput: boolean
  announceCompleted: boolean
  announceFailed: boolean
  onlyWhenUnfocused: boolean
  recognitionLocale: string
  synthesisLocale: string
  synthesisVoiceId: string
  synthesisRate: number
}
```

Defaults are announcements off, all three event kinds selected,
`onlyWhenUnfocused` on, automatic locales/voice, and rate `1`. Desktop stores
the block in `appConfig`; Capacitor stores it in localStorage. These values are
not added to preference sync because installed voices and privacy expectations
are device-specific. Per-session temporary mute is process memory only.

## 5. Platform implementations

### 5.1 iOS

Add an app-local `AttermVoicePlugin` using `SFSpeechRecognizer`,
`AVAudioEngine`, and `AVSpeechSynthesizer`. It must conform to
`CAPBridgedPlugin`, be explicitly registered from
`MainViewController.capacitorDidLoad()`, and declare microphone and speech
recognition usage strings in `Info.plist`.

Recognition sets `requiresOnDeviceRecognition = true`. If the selected locale
or device cannot satisfy that constraint, recognition is unavailable rather
than silently falling back to a server recognizer. Permission requests happen
only after an explicit press on the microphone control.

iOS may synthesize while AT Term is active. Once iOS suspends the application,
new session events cannot reliably start an utterance. The implementation does
not acquire a permanent background-audio mode to bypass this lifecycle.

### 5.2 macOS

Add a Darwin Wails binding backed by Speech and AVFoundation through a small
Objective-C bridge. It uses the same on-device recognition requirement as iOS
and `AVSpeechSynthesizer` for output. The release bundle must include the
required microphone and speech recognition usage descriptions.

### 5.3 Windows

Add a Windows-only binding over installed SAPI recognition and synthesis
voices. Capability discovery returns recognition false when no suitable local
recognizer/language pack exists. AT Term does not download language packs or
fall back to an online recognizer.

### 5.4 Linux

The first release probes Speech Dispatcher for synthesis. Recognition is
reported unsupported. Missing Speech Dispatcher produces a normal capability
result, not an application startup error. No external process is started until
the user enables and triggers announcements.

### 5.5 Web

`createWebPlatform()` does not implement `voice`. Shared UI hides the
microphone and voice settings that require native capability. No Web Speech API
code or browser permission prompt is added in this release.

## 6. Voice input interaction

The microphone is an icon button in the terminal's fixed bottom controls, not
inside the horizontally scrolling quick-template list. It is rendered only
when recognition capability is true. A tooltip and accessible label name the
control; the compact terminal surface does not add permanent instructional
copy.

The state machine is:

```text
idle -> requesting_permission -> listening -> processing -> review -> idle
              |                    |              |
            denied               cancel          error
```

- Pointer down starts recognition and captures the pointer.
- Pointer up stops recognition and waits for the final result. If the pointer
  is released while the permission/start promise is still pending, the
  composable latches the stop request and applies it as soon as the native
  session is created.
- Pointer cancel, Escape, pane deactivation, unmount, or app pause cancels the
  session and discards partial text.
- Partial recognition is visible while listening but never reaches the PTY.
- A non-empty final transcript opens a compact review panel with an editable
  textarea, an Insert button, and a Cancel button.
- Insert sends the exact edited text through `terminalInputSender.send(text)`.
  It never adds `\r` or `\n`.
- Start and Insert both check attached status, driver ownership, and effective
  remote permission. If authority is lost during review, the draft stays
  editable but Insert is disabled.
- Only one recognition session may exist process wide. A second pane cannot
  preempt it accidentally.

No transcript or partial text is logged. Diagnostics may record only platform,
phase, duration, locale, and stable error code.

## 7. Announcement behavior

The coordinator first snapshots every current session and emits nothing. This
prevents startup or reconnect from replaying announcements for sessions which
were already waiting before this client connected.

Only sessions with `type === "ai"` are eligible. Subsequent state edges map to
utterances as follows:

| Edge | Default utterance |
|---|---|
| any non-waiting state -> `waiting_input` | "{session} is waiting for input" |
| `running` -> `completed` | "{session} completed" |
| `running` -> `failed` | "{session} failed" |

The strings are localized through the existing i18n bundles. The session label
uses the same resolved title/fallback rules as the sidebar and is bounded before
speech synthesis. Terminal output and assistant text are never concatenated.

When `onlyWhenUnfocused` is enabled, an event is eligible if the document is
hidden/unfocused or its session is not the active focused pane. On iOS, this
policy applies only while the app is executing; ordinary notification behavior
remains the background fallback.

Deduplication uses `(session_id, attention_at, state)` for waiting events and
`(session_id, command_ended_at, state)` for completion events. Older publishers
without timestamps fall back to the coordinator's in-memory previous state.
Initial snapshots and reconnect snapshots do not create edges.

The queue is FIFO across sessions. A queued but not-yet-spoken item is replaced
by a newer item for the same session. Focusing a session removes its queued
items and stops its active utterance. Starting voice input stops all speech.
Disabling announcement mode clears the queue and stops active synthesis.

Temporary per-session mute is available from the existing session row context
menu. It is cleared on process restart. A `Volume2`/`VolumeX` icon provides a
quick global runtime toggle, while Settings controls the persisted default.

## 8. Settings and capability UX

Add a Voice tab to the shared Settings dialog when `platform.voice` exists.
The section uses project toggles, select controls, and a bounded rate input:

- Enable announcements.
- Trigger toggles for waiting, completed, and failed.
- Only announce when the app/session is unfocused.
- Recognition language from the adapter's supported locales.
- Synthesis voice and language from installed voices.
- Speech rate in a conservative platform-normalized range.
- Test voice button, enabled only when synthesis is available.

Unavailable recognition or synthesis is shown as a compact capability status.
The settings page does not request microphone permission; only the terminal
microphone action does. Changing or testing a voice stops the previous test
utterance first.

New visible strings are added to both Chinese and English desktop i18n files.
The Web main app reuses these components, but the Voice section is absent
because its platform adapter has no voice capability.

## 9. Error handling and lifecycle

- Permission denial leaves the microphone control available so the user can
  retry after changing system settings; a concise toast explains the state.
- Missing recognizers, voices, Speech Dispatcher, or language packs disable
  only the unavailable direction.
- Audio interruption, device removal, and app pause cancel recognition and
  discard partial text.
- Component unmount always cancels its recognition session and removes native
  event listeners.
- A late native event carries a recognition request id and is ignored after
  cancel/unmount or when it belongs to an older request.
- Synthesis failure drops the current queue item and advances to the next; it
  never changes terminal/session state.
- Voice initialization is lazy and recoverable. Failure cannot block App boot,
  local PTY creation, relay connection, or terminal input.
- Logs contain stable codes and operational metadata only. They never contain
  transcripts, utterance text, session titles, or raw platform error payloads
  which may echo recognized content.

## 10. Expected code ownership

Shared frontend:

- `desktop/frontend/src/platform/types.ts`
- `desktop/frontend/src/platform/{wails,capacitor,web}.ts`
- `desktop/frontend/src/lib/voiceTypes.ts`
- `desktop/frontend/src/composables/useVoiceInput.ts`
- `desktop/frontend/src/composables/useVoiceAnnouncements.ts`
- `desktop/frontend/src/components/VoiceInputControl.vue`
- `desktop/frontend/src/components/SettingsVoice.vue`
- `desktop/frontend/src/components/TerminalView.vue`
- `desktop/frontend/src/components/SettingsDialog.vue`
- `desktop/frontend/src/components/SessionRowMenu.vue`
- `desktop/frontend/src/App.vue`
- desktop Chinese and English i18n bundles

Desktop native:

- `desktop/voice.go`
- `desktop/voice_darwin.go` plus an Objective-C bridge
- `desktop/voice_windows.go`
- `desktop/voice_linux.go`
- `desktop/config.go` and Wails-generated bindings

iOS native:

- `mobile/ios/App/App/Plugins/AttermVoice/`
- `mobile/ios/App/App/MainViewController.swift`
- `mobile/ios/App/App/Info.plist`

No runtime voice data path is added under `internal/proto`, `internal/relay`,
or `desktop/uplink.go`. Because Web reuses the desktop frontend, implementation
must still rebuild and commit the embedded `internal/relay/web-dist` assets
when the shared bundle changes, even though `createWebPlatform()` exposes no
voice capability.

## 11. Testing

Pure frontend tests cover:

- initial snapshots do not announce;
- AI-only filtering and the three state transitions;
- focus/background policy;
- timestamp and legacy transition deduplication;
- same-session queue replacement;
- global disable, focus cancellation, and temporary session mute;
- preference defaults, validation, and device-local persistence;
- late recognition events ignored by request id.

Vue component tests cover:

- microphone visibility follows recognition capability;
- pointer down/up/cancel state transitions;
- transcript review, editing, cancel, and exact insertion without Enter;
- attached/driver/permission rechecks at start and confirm;
- authority loss preserves the draft but disables Insert;
- unmount and pane deactivation cancel recognition;
- Settings capability states and TTS test action.

Platform adapter tests use fakes to verify event listener cleanup, error-code
normalization, request ids, single active recording, and speech cancellation.
Go platform tests cover preference validation and the process-wide ownership
state machine without requiring real audio hardware. Native smoke verification
is required on iOS Simulator/device, macOS, Windows with and without a language
pack, and Linux with and without Speech Dispatcher.

Repository verification includes frontend typecheck/tests, mobile wrapper
tests and `cap sync`, focused Go tests, then the repository's full Go test and
vet commands. The feature is not complete if only fake adapters pass.

## 12. Rollout

Announcements default off, so upgrades are silent. Voice controls appear only
after capability discovery and never change terminal layout dimensions before
that result is known. There is no data migration beyond zero-valued device-local
preferences receiving defaults.

If a native adapter is unavailable at release time on one platform, that
platform reports the corresponding capability false. This is an intentional
degradation, not permission to add a cloud fallback or route audio through the
relay.
