# Native Voice Input and AI Announcements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add opt-in, device-local press-to-talk input and AI state announcements to native AT Term clients without changing relay or terminal protocols.

**Architecture:** Shared TypeScript owns preferences, recognition state, announcement edge detection, queueing, and UI. `Platform.voice` adapts those contracts to Wails bindings or an iOS Capacitor plugin; Web omits the capability. Desktop backends use local platform speech facilities and never send audio or transcript data through relay paths.

**Tech Stack:** Vue 3, TypeScript, Vitest/jsdom, Wails v2, Go, macOS Speech/AVFoundation, Windows SAPI, Linux Speech Dispatcher, Capacitor 8/Swift.

**Spec:** `docs/superpowers/specs/2026-11-30-native-voice-input-announcements-design.md`

## Global Constraints

- Browser voice controls remain absent; `createWebPlatform()` must not expose `voice`.
- Voice input is press-to-talk, review-first, and inserts exact text without `\r` or `\n`.
- Announcements default off and contain only localized session label + state.
- Audio, transcript drafts, utterance text, and session titles must not enter logs, relay frames, recovery, notification payloads, or preference sync.
- Recognition must be local/on-device; no cloud fallback and no bundled speech model.
- iOS does not acquire permanent background-audio execution.
- Missing native facilities degrade through capabilities and cannot block app boot or terminal use.
- New visible text must exist in both Chinese and English i18n bundles.
- Every native event is request-id scoped; late events after cancel/unmount are ignored.
- No task changes `internal/proto`, `internal/relay`, or `desktop/uplink.go`.

---

## File Structure

Shared contracts and pure state:

- `desktop/frontend/src/lib/voiceTypes.ts`: shared models, defaults, validation, stable error codes.
- `desktop/frontend/src/lib/voiceAnnouncements.ts`: framework-free edge detection, dedupe, replacement queue.
- `desktop/frontend/src/composables/useVoiceInput.ts`: one recognition lifecycle and late-event isolation.
- `desktop/frontend/src/composables/useVoiceAnnouncements.ts`: Vue watchers, focus policy, synthesis queue.
- `desktop/frontend/src/composables/useVoiceRuntime.ts`: process-wide temporary session mute and runtime enable override.

Shared UI:

- `desktop/frontend/src/components/VoiceInputControl.vue`: press gesture and editable review panel.
- `desktop/frontend/src/components/SettingsVoice.vue`: device-local preferences and capability status.
- `TerminalView.vue`, `SettingsDialog.vue`, `SessionRowMenu.vue`, and `App.vue`: focused integration only.

Platform adapters:

- `desktop/frontend/src/platform/types.ts`: optional `VoiceBridge` contract.
- `desktop/frontend/src/platform/wails.ts`: Wails binding/event normalization.
- `desktop/frontend/src/platform/capacitor.ts`: `AttermVoice` plugin/event normalization.
- `desktop/frontend/src/platform/web.ts`: explicitly unchanged capability shape.
- `desktop/frontend/src/platform/__tests__/_fakePlatform.ts`: deterministic fake voice bridge.

Desktop native:

- `desktop/voice.go`: public models, preference validation, App bindings, request ownership.
- `desktop/voice_backend.go`: narrow backend interface used by `voice.go`.
- `desktop/voice_darwin.go`: macOS Speech/AVFoundation cgo adapter.
- `desktop/voice_darwin.m`: Objective-C asynchronous recognizer/synthesizer implementation.
- `desktop/voice_windows.go`: Windows local SAPI process adapter.
- `desktop/voice_linux.go`: Speech Dispatcher synthesis and no-recognition capability.

iOS native:

- `mobile/ios/App/App/Plugins/AttermVoice/AttermVoicePlugin.swift`: Capacitor bridge and AV/Speech lifecycle.
- `MainViewController.swift`, `Info.plist`, and `project.pbxproj`: explicit registration, permissions, target membership.

---

### Task 1: Shared Voice Contracts and Preference Normalization

**Files:**
- Create: `desktop/frontend/src/lib/voiceTypes.ts`
- Create: `desktop/frontend/src/lib/voiceTypes.test.ts`
- Modify: `desktop/frontend/src/platform/types.ts`
- Modify: `desktop/frontend/src/platform/__tests__/_fakePlatform.ts`
- Test: `desktop/frontend/src/platform/types.test.ts`

**Interfaces:**
- Produces: `VoicePreferences`, `DEFAULT_VOICE_PREFERENCES`, `normalizeVoicePreferences`, `VoiceBridge`, `VoiceRecognitionSession`, and `VoiceRecognitionEvent` exactly as named in the spec.
- Consumes: no feature code.

- [ ] **Step 1: Write failing normalization and contract tests**

```ts
it('defaults announcements off and clamps invalid values', () => {
  expect(normalizeVoicePreferences({ synthesisRate: 99 })).toEqual({
    ...DEFAULT_VOICE_PREFERENCES,
    synthesisRate: 2,
  })
})

it('keeps valid explicit trigger switches', () => {
  expect(normalizeVoicePreferences({
    announcementsEnabled: true,
    announceWaitingInput: false,
  })).toMatchObject({ announcementsEnabled: true, announceWaitingInput: false })
})
```

- [ ] **Step 2: Run tests and verify they fail because the module and bridge types do not exist**

Run: `cd desktop/frontend && npm test -- --run src/lib/voiceTypes.test.ts src/platform/types.test.ts`

- [ ] **Step 3: Implement the models and normalization**

Define rate bounds `0.5..2`, trim locale/voice IDs to 128 characters, use immutable defaults, and add:

```ts
export interface VoiceBridge {
  capabilities(): Promise<VoiceCapabilities>
  loadPreferences(): Promise<VoicePreferences>
  savePreferences(value: VoicePreferences): Promise<void>
  startRecognition(options: VoiceRecognitionOptions, onEvent: (event: VoiceRecognitionEvent) => void): Promise<VoiceRecognitionSession>
  speak(request: VoiceSpeakRequest): Promise<void>
  stopSpeaking(): Promise<void>
}

export interface Platform {
  // existing members
  voice?: VoiceBridge
}
```

Extend `createFakePlatform(overrides?)` with no voice by default and a reusable `createFakeVoiceBridge()` export for feature tests.

- [ ] **Step 4: Run focused tests and typecheck**

Run: `cd desktop/frontend && npm test -- --run src/lib/voiceTypes.test.ts src/platform/types.test.ts && npx vue-tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git add desktop/frontend/src/lib/voiceTypes.ts desktop/frontend/src/lib/voiceTypes.test.ts desktop/frontend/src/platform/types.ts desktop/frontend/src/platform/types.test.ts desktop/frontend/src/platform/__tests__/_fakePlatform.ts
git commit -m "feat(voice): define shared voice contracts"
```

### Task 2: Pure Announcement Edge Detector and Queue

**Files:**
- Create: `desktop/frontend/src/lib/voiceAnnouncements.ts`
- Create: `desktop/frontend/src/lib/voiceAnnouncements.test.ts`
- Reuse: `desktop/frontend/src/lib/sessionLabel.ts`

**Interfaces:**
- Consumes: `VoicePreferences`, `RemoteSession`, and `titleOrCommand(session)`.
- Produces: `VoiceAnnouncementEngine.update(sessions, context): VoiceAnnouncement[]`, plus `VoiceAnnouncementQueue.enqueue`, `shift`, `removeSession`, and `clear`.

- [ ] **Step 1: Write failing edge and initial-snapshot tests**

Cover: no startup utterances, AI-only filtering, `running -> waiting_input`, `running -> completed`, `running -> failed`, selected trigger switches, `(sid,timestamp,state)` dedupe, legacy edge fallback, same-session queue replacement, temporary mute, focus suppression, and title truncation.

```ts
const DEFAULTS_ON = {
  ...DEFAULT_VOICE_PREFERENCES,
  announcementsEnabled: true,
}
const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
expect(engine.update([ai('s1', 'waiting_input')], background)).toEqual([])
engine.update([ai('s1', 'running')], background)
expect(engine.update([ai('s1', 'waiting_input', { attention_at: 9 })], background))
  .toEqual([{ id: 's1:waiting_input:9', sessionId: 's1', state: 'waiting_input', label: 'codex' }])
```

- [ ] **Step 2: Run the test and verify the missing module failure**

Run: `cd desktop/frontend && npm test -- --run src/lib/voiceAnnouncements.test.ts`

- [ ] **Step 3: Implement the framework-free engine**

Keep previous snapshots in `Map<string, VoiceSessionSnapshot>` and dedupe keys in a bounded `Set` capped at 512 entries. Implement queue replacement by `sessionId` in `VoiceAnnouncementQueue`. `update` must always refresh the baseline even when an event is suppressed by focus, so focusing/unfocusing cannot replay an old edge.

- [ ] **Step 4: Run the focused tests**

Run: `cd desktop/frontend && npm test -- --run src/lib/voiceAnnouncements.test.ts src/lib/sessionLabel.test.ts`

- [ ] **Step 5: Commit**

```bash
git add desktop/frontend/src/lib/voiceAnnouncements.ts desktop/frontend/src/lib/voiceAnnouncements.test.ts
git commit -m "feat(voice): detect AI announcement transitions"
```

### Task 3: Recognition Lifecycle Composable

**Files:**
- Create: `desktop/frontend/src/composables/useVoiceInput.ts`
- Create: `desktop/frontend/src/composables/useVoiceInput.test.ts`

**Interfaces:**
- Consumes: a `VoiceBridge`, locale, and callbacks `canStart`, `canInsert`, `insert`.
- Produces refs `phase`, `partialText`, `draft`, `errorCode`; methods `pressStart`, `pressEnd`, `cancel`, `insertDraft`, `setDraft`, `dispose`.

- [ ] **Step 1: Write failing lifecycle tests**

Test permission/start pending followed by release, partial/final events, no-speech, cancel, stale request events, exact insert without newline, authority loss preserving the draft, and dispose cleanup.

```ts
await input.pressStart()
emit({ type: 'final', text: 'git status' })
expect(input.phase.value).toBe('review')
input.insertDraft()
expect(insert).toHaveBeenCalledWith('git status')
```

- [ ] **Step 2: Run and verify the missing composable failure**

Run: `cd desktop/frontend && npm test -- --run src/composables/useVoiceInput.test.ts`

- [ ] **Step 3: Implement the request-generation state machine**

Use a monotonically increasing local generation. Every callback closes over its generation and returns immediately if stale. A release during `requesting_permission` sets `stopWhenStarted`; `dispose()` increments generation before awaiting native cancel.

- [ ] **Step 4: Run focused tests**

Run: `cd desktop/frontend && npm test -- --run src/composables/useVoiceInput.test.ts`

- [ ] **Step 5: Commit**

```bash
git add desktop/frontend/src/composables/useVoiceInput.ts desktop/frontend/src/composables/useVoiceInput.test.ts
git commit -m "feat(voice): add safe recognition lifecycle"
```

### Task 4: Voice Input UI and Terminal Authority Integration

**Files:**
- Create: `desktop/frontend/src/components/VoiceInputControl.vue`
- Create: `desktop/frontend/src/components/VoiceInputControl.test.ts`
- Modify: `desktop/frontend/src/components/TerminalView.vue`
- Modify: `desktop/frontend/src/components/TerminalView.test.ts`
- Modify: desktop Chinese and English i18n message files

**Interfaces:**
- Consumes: Task 3 composable and `platform.voice`.
- Produces: `VoiceInputControl` props `canStart`, `canInsert`, `locale`; emits `insert(text)` and `toast(key)`.

- [ ] **Step 1: Write failing component tests**

Assert the `Mic` icon is absent without recognition capability, pointer capture starts/stops, cancel discards partial text, review textarea is editable, Insert emits exact text, and disabled authority preserves review.

- [ ] **Step 2: Add a failing TerminalView test for existing sender reuse**

Mount with a fake voice bridge and attached driver, complete recognition with `hello`, click Insert, and assert the existing mocked `SessionConnection.sendInput` receives exactly `hello`, never `hello\r`.

- [ ] **Step 3: Run tests and verify failure**

Run: `cd desktop/frontend && npm test -- --run src/components/VoiceInputControl.test.ts src/components/TerminalView.test.ts`

- [ ] **Step 4: Implement the compact control**

Use Lucide `Mic`, `Square`, and `X`; place the fixed icon beside existing bottom controls, outside `.template-scroll`. Use pointer events with `setPointerCapture`, `pointerup`, and `pointercancel`. The review overlay follows existing paste-confirm styling and contains only textarea plus Insert/Cancel commands.

- [ ] **Step 5: Wire TerminalView gates and cleanup**

`canStart` and `canInsert` both require `status === 'attached'`, `isDriver`, and effective permission not equal to `view`. The insert handler calls `terminalInputSender.send(text)`. Cancel recognition in `onBeforeUnmount` and whenever the pane becomes inactive.

- [ ] **Step 6: Run focused tests and typecheck**

Run: `cd desktop/frontend && npm test -- --run src/components/VoiceInputControl.test.ts src/components/TerminalView.test.ts && npx vue-tsc --noEmit`

- [ ] **Step 7: Commit**

```bash
git add desktop/frontend/src/components/VoiceInputControl.vue desktop/frontend/src/components/VoiceInputControl.test.ts desktop/frontend/src/components/TerminalView.vue desktop/frontend/src/components/TerminalView.test.ts desktop/frontend/src/i18n
git commit -m "feat(voice): add reviewed terminal voice input"
```

### Task 5: Announcement Runtime, Settings, and Session Mute UI

**Files:**
- Create: `desktop/frontend/src/composables/useVoiceRuntime.ts`
- Create: `desktop/frontend/src/composables/useVoiceAnnouncements.ts`
- Create: `desktop/frontend/src/composables/useVoiceAnnouncements.test.ts`
- Create: `desktop/frontend/src/components/SettingsVoice.vue`
- Create: `desktop/frontend/src/components/SettingsVoice.test.ts`
- Modify: `desktop/frontend/src/App.vue`
- Modify: `desktop/frontend/src/App.test.ts`
- Modify: `desktop/frontend/src/components/SettingsDialog.vue`
- Modify: `desktop/frontend/src/components/SessionRowMenu.vue`
- Modify: `desktop/frontend/src/components/SessionRowMenu.test.ts`
- Modify: `desktop/frontend/src/components/TitleBar.vue`
- Modify: desktop Chinese and English i18n message files

**Interfaces:**
- Consumes: Task 2 engine and queue, `sessions.all`, active pane session id, window focus/visibility, and `VoiceBridge.speak`.
- Produces: one process-wide announcement queue, runtime enable override, temporary muted session set, and a Voice settings tab.

- [ ] **Step 1: Write failing synthesis queue tests**

Cover FIFO across sessions, same-session replacement, `speak()` completion before next item, synthesis failure advancing the queue, global disable clearing/stopping, focus removing queued and active items, and microphone-start event stopping speech.

- [ ] **Step 2: Write failing Settings and menu tests**

Assert defaults load, normalized changes save, Test Voice calls `speak`, missing synthesis disables the action, the Voice tab is absent without `platform.voice`, and session menu mute is in-memory only.

- [ ] **Step 3: Run tests and verify failures**

Run: `cd desktop/frontend && npm test -- --run src/composables/useVoiceAnnouncements.test.ts src/components/SettingsVoice.test.ts src/components/SessionRowMenu.test.ts src/App.test.ts`

- [ ] **Step 4: Implement the singleton runtime and coordinator**

Use module-level refs with Set cloning, matching repository convention. Listen to `visibilitychange`, `focus`, and `blur`; on Capacitor also respond to existing app lifecycle events exposed through the platform event bus. Build utterances from localized templates and `titleOrCommand`, capped at 120 Unicode code points.

- [ ] **Step 5: Implement Settings and UI toggles**

Add a capability-gated `voice` tab with project-styled toggles/selects/rate input and a Test Voice command. Add a global `Volume2/VolumeX` icon in the title bar and a per-session mute/unmute command in `SessionRowMenu`. Runtime toggle changes do not overwrite the persisted Settings default until the user changes Settings.

- [ ] **Step 6: Wire App and run tests**

Call `useVoiceAnnouncements` exactly once after `sessions` and active pane refs exist. Verify initial list hydration is silent. Run:

`cd desktop/frontend && npm test -- --run src/composables/useVoiceAnnouncements.test.ts src/components/SettingsVoice.test.ts src/components/SessionRowMenu.test.ts src/App.test.ts && npx vue-tsc --noEmit`

- [ ] **Step 7: Commit**

```bash
git add desktop/frontend/src/composables/useVoiceRuntime.ts desktop/frontend/src/composables/useVoiceAnnouncements.ts desktop/frontend/src/composables/useVoiceAnnouncements.test.ts desktop/frontend/src/components/SettingsVoice.vue desktop/frontend/src/components/SettingsVoice.test.ts desktop/frontend/src/components/SettingsDialog.vue desktop/frontend/src/components/SessionRowMenu.vue desktop/frontend/src/components/SessionRowMenu.test.ts desktop/frontend/src/components/TitleBar.vue desktop/frontend/src/App.vue desktop/frontend/src/App.test.ts desktop/frontend/src/i18n
git commit -m "feat(voice): announce AI attention states"
```

### Task 6: Desktop Preferences and Wails Voice Service

**Files:**
- Create: `desktop/voice.go`
- Create: `desktop/voice_backend.go`
- Create: `desktop/voice_test.go`
- Modify: `desktop/config.go`
- Modify: `desktop/app.go`
- Modify: `desktop/frontend/src/lib/api.ts`
- Modify: `desktop/frontend/src/platform/wails.ts`
- Modify: `desktop/frontend/src/platform/__tests__/wails.test.ts`
- Regenerate: `desktop/frontend/wailsjs/go/main/App.{js,d.ts}` and `models.ts`

**Interfaces:**
- Produces Go bindings: `GetVoiceCapabilities`, `GetVoicePreferences`, `SetVoicePreferences`, `StartVoiceRecognition`, `StopVoiceRecognition`, `CancelVoiceRecognition`, `SpeakVoice`, `StopVoiceSpeaking`.
- Emits: `voice:recognition` with `VoiceRecognitionEvent { request_id, type, text?, error_code? }`.
- Consumes: platform `voiceBackend` and the App `eventsEmitter` seam.

- [ ] **Step 1: Write failing Go tests**

Use a fake backend to cover defaults, validation/clamping, single active request, replacement rejection, stop/cancel ownership, stable event payloads, transcript-free error logs, and stopping speech before recognition.

- [ ] **Step 2: Run tests and verify missing types/methods**

Run: `go test ./desktop -run 'TestVoice|TestVoicePreferences'`

- [ ] **Step 3: Implement configuration and service**

Add `Voice VoicePreferences \`json:"voice,omitempty"\`` to `appConfig`. `SetVoicePreferences` normalizes rate and lengths before `cfgStore.Set`; it does not register a prefs-sync key. `voiceService` owns one recognition request under a mutex and delegates without holding the lock across backend calls. `voice_backend.go` defines an unsupported backend plus a `newVoiceBackend` factory variable defaulting to it; later build-tagged native files replace that factory from `init()`, so this task compiles and tests independently before native adapters land.

- [ ] **Step 4: Implement Wails adapter and regenerate bindings**

Normalize Wails event subscriptions into `VoiceRecognitionSession`. Remove the listener on final/error/cancel. Run `cd desktop && wails dev` long enough for Wails v2 to regenerate bindings, then stop the dev process after `frontend/wailsjs/go/main/App.{js,d.ts}` and `models.ts` update. Verify no frontend file imports generated bindings outside `platform/wails.ts` or `lib/api.ts`.

- [ ] **Step 5: Run Go and frontend adapter tests**

Run: `go test ./desktop -run 'TestVoice|TestVoicePreferences'`

Run: `cd desktop/frontend && npm test -- --run src/platform/__tests__/wails.test.ts && npx vue-tsc --noEmit`

- [ ] **Step 6: Commit**

```bash
git add desktop/voice.go desktop/voice_backend.go desktop/voice_test.go desktop/config.go desktop/app.go desktop/frontend/src/lib/api.ts desktop/frontend/src/platform/wails.ts desktop/frontend/src/platform/__tests__/wails.test.ts desktop/frontend/wailsjs
git commit -m "feat(voice): add Wails voice service"
```

### Task 7: iOS Capacitor Voice Plugin

**Files:**
- Create: `mobile/ios/App/App/Plugins/AttermVoice/AttermVoicePlugin.swift`
- Create: `mobile/scripts/voice-plugin.test.mjs`
- Modify: `mobile/ios/App/App/MainViewController.swift`
- Modify: `mobile/ios/App/App/Info.plist`
- Modify: `mobile/ios/App/App.xcodeproj/project.pbxproj`
- Modify: `desktop/frontend/src/platform/capacitor.ts`
- Modify: `desktop/frontend/src/platform/__tests__/capacitor.test.ts`

**Interfaces:**
- Capacitor plugin methods: `capabilities`, `startRecognition`, `stopRecognition`, `cancelRecognition`, `speak`, `stopSpeaking`.
- Plugin event: `recognitionEvent` with the same request-id/type/text/error-code shape as Wails.
- Preferences remain in Capacitor localStorage key `atterm.voice.preferences.v1`.

- [ ] **Step 1: Write failing source-contract and adapter tests**

The Node test reads Swift/project sources and asserts `CAPBridgedPlugin`, method registration, MainViewController registration, both usage-description keys, project target membership, and `requiresOnDeviceRecognition = true`. Vitest asserts preference persistence, request-id filtering, listener cleanup, and no `voice` object on Web.

- [ ] **Step 2: Run tests and verify failures**

Run: `cd mobile && npm test`

Run: `cd desktop/frontend && npm test -- --run src/platform/__tests__/capacitor.test.ts src/platform/__tests__/web.test.ts`

- [ ] **Step 3: Implement the Swift plugin**

Use one `AVAudioEngine`, one `SFSpeechAudioBufferRecognitionRequest`, and one recognition task. Reject a second active request with `microphone-busy`. Request permission only inside `startRecognition`. Emit partial/final events with the caller request id; cancel and interruption tear down the input tap exactly once. `speak` resolves from `AVSpeechSynthesizerDelegate` completion and `stopSpeaking` cancels immediately.

- [ ] **Step 4: Register native metadata and implement Capacitor adapter**

Add `NSSpeechRecognitionUsageDescription` and `NSMicrophoneUsageDescription`, explicit plugin registration, and Xcode file membership. In TypeScript use `registerPlugin` lazily inside the Capacitor platform module and normalize plugin listener handles into the shared session contract.

- [ ] **Step 5: Sync and test**

Run: `cd mobile && npm test && npm run ios:sync`

Run: `cd desktop/frontend && npm test -- --run src/platform/__tests__/capacitor.test.ts src/platform/__tests__/web.test.ts && npm run build:capacitor`

- [ ] **Step 6: Commit**

```bash
git add mobile/ios/App/App/Plugins/AttermVoice mobile/ios/App/App/MainViewController.swift mobile/ios/App/App/Info.plist mobile/ios/App/App.xcodeproj/project.pbxproj mobile/scripts/voice-plugin.test.mjs desktop/frontend/src/platform/capacitor.ts desktop/frontend/src/platform/__tests__/capacitor.test.ts
git commit -m "feat(voice): add iOS on-device speech bridge"
```

### Task 8: macOS Native Speech Backend

**Files:**
- Create: `desktop/voice_darwin.go`
- Create: `desktop/voice_darwin.m`
- Create: `desktop/voice_darwin_test.go`
- Modify: `desktop/build/darwin/Info.plist`
- Modify: `desktop/build/darwin/Info.dev.plist`

**Interfaces:**
- Consumes: `voiceBackend` from Task 6.
- Produces: on-device recognition events and blocking-until-complete synthesis.

- [ ] **Step 1: Write failing Darwin backend ownership and error mapping tests**

Test the Go callback registry without real hardware: stale request IDs drop, native codes map to stable errors, final ends ownership, cancel is idempotent, and synthesis completion unblocks exactly once.

- [ ] **Step 2: Run focused tests on macOS**

Run: `go test ./desktop -run 'TestDarwinVoice'`

- [ ] **Step 3: Implement Objective-C Speech/AVFoundation bridge**

Expose C functions for capability JSON, start/stop/cancel, speak/stop, and callbacks into Go. Run AVAudioEngine and synthesizer changes on the main queue. Set `requiresOnDeviceRecognition = YES`, install/remove the audio tap once, and never include transcript text in native error strings.

- [ ] **Step 4: Implement Go callback routing and usage descriptions**

Copy C strings immediately, free native allocations, and route by request id through a mutex-protected registry. Add microphone/speech usage descriptions to the packaged macOS application metadata.

- [ ] **Step 5: Run tests and a manual capability smoke check**

Run: `go test ./desktop -run 'TestDarwinVoice|TestVoice'`

Run the dev desktop app, verify capability discovery does not prompt, then press the microphone once to verify permission is requested and cancel leaves no active recording indicator.

- [ ] **Step 6: Commit**

```bash
git add desktop/voice_darwin.go desktop/voice_darwin.m desktop/voice_darwin_test.go desktop/build/darwin/Info.plist desktop/build/darwin/Info.dev.plist
git commit -m "feat(voice): add macOS on-device speech backend"
```

### Task 9: Windows Local SAPI Backend

**Files:**
- Create: `desktop/voice_windows.go`
- Create: `desktop/voice_windows_test.go`
- Create: `desktop/voice_windows_script.go`

**Interfaces:**
- Consumes: `voiceBackend` from Task 6.
- Produces: installed SAPI voice/recognizer capabilities, asynchronous recognition events, cancellable synthesis.

- [ ] **Step 1: Write failing script protocol and error mapping tests**

Test an embedded PowerShell/System.Speech worker protocol using NDJSON fixtures: ready/capabilities, partial/final, no recognizer, microphone busy, stop, cancel, speak completion, and malformed output. Assert utterance and transcript are sent over stdin/stdout protocol fields, never command-line arguments or logs.

- [ ] **Step 2: Run Windows-tagged compile/tests**

Run on Windows: `go test ./desktop -run 'TestWindowsVoice|TestVoice'`

- [ ] **Step 3: Implement the local worker**

Materialize the embedded worker script to a per-process temporary `.ps1`, start PowerShell hidden with `-NoProfile -NonInteractive -File <path>`, and remove the file when the worker exits. This leaves stdin available for NDJSON while keeping transcripts and utterances out of argv. The worker uses `System.Speech.Recognition.SpeechRecognitionEngine` with the installed culture and default audio device, and `System.Speech.Synthesis.SpeechSynthesizer` for output. Go parses NDJSON with a 1 MiB line cap, owns process cancellation, and maps missing assemblies/language packs to unavailable capabilities.

- [ ] **Step 4: Verify process hygiene and cross-build**

Confirm no transcript appears in process arguments. Run on Windows with and without a recognition language pack. From the development host run: `GOOS=windows CGO_ENABLED=0 go test -c ./desktop`.

- [ ] **Step 5: Commit**

```bash
git add desktop/voice_windows.go desktop/voice_windows_test.go desktop/voice_windows_script.go
git commit -m "feat(voice): add Windows local speech backend"
```

### Task 10: Linux Speech Dispatcher Backend

**Files:**
- Create: `desktop/voice_linux.go`
- Create: `desktop/voice_linux_test.go`

**Interfaces:**
- Consumes: `voiceBackend` from Task 6.
- Produces: synthesis-only capability on Linux when `spd-say` is available; recognition always false.

- [ ] **Step 1: Write failing probe and subprocess tests**

Inject executable lookup/command factories. Cover absent Speech Dispatcher, synthesis capability, stdin delivery of utterance text, rate/voice argument validation, cancellation, exit failure mapping, and no utterance in logs or argv.

- [ ] **Step 2: Run Linux-tagged tests**

Run on Linux: `go test -tags webkit2_41 ./desktop -run 'TestLinuxVoice|TestVoice'`

- [ ] **Step 3: Implement synthesis-only backend**

Probe `spd-say` lazily. Invoke it with `--pipe-mode` and send text through stdin so process listings do not expose content. Recognition methods return `recognizer-unavailable`. Stop cancels only the current child process owned by the backend.

- [ ] **Step 4: Verify absent/present behavior and cross-build**

Run Linux tests once with a fake missing PATH and once with a fake executable fixture. From the development host run: `GOOS=linux CGO_ENABLED=0 go test -c ./desktop`.

- [ ] **Step 5: Commit**

```bash
git add desktop/voice_linux.go desktop/voice_linux_test.go
git commit -m "feat(voice): add Linux speech announcements"
```

### Task 11: Integration Build, Embedded Web Assets, and Documentation

**Files:**
- Modify: `docs/spec/conventions.md`
- Modify: `.claude/skills/atterm-map/SKILL.md`
- Regenerate: `internal/relay/web-dist/**`
- Regenerate: `desktop/frontend/wailsjs/go/main/App.{js,d.ts}` and `desktop/frontend/wailsjs/go/models.ts`
- Regenerate: `mobile/ios/App/App/capacitor.config.json` and `mobile/ios/App/CapApp-SPM/Package.swift`

**Interfaces:**
- Consumes: all prior tasks.
- Produces: documented maintenance map, synchronized native projects, and drift-free release assets.

- [ ] **Step 1: Add maintenance documentation**

Document the local-only voice invariant, capability matrix, no-transcript logging rule, Capacitor registration files, desktop backend ownership, and iOS background limitation. Add an `atterm-map` row naming all feature files.

- [ ] **Step 2: Run frontend unit and production builds**

Run: `cd desktop/frontend && npm test && npm run build:wails && npm run build:capacitor`

Run: `cd web && npm test && npm run build`

- [ ] **Step 3: Rebuild embedded Web assets and run drift guard**

Run: `./scripts/build-web.sh`

Run: `./scripts/check-web-dist.sh`

The browser build must contain no microphone UI because `createWebPlatform().voice` is absent.

- [ ] **Step 4: Run mobile project tests/sync**

Run: `cd mobile && npm test && npm run ios:sync`

- [ ] **Step 5: Run Go verification**

Run: `go test -tags webkit2_41 ./...`

Run: `go vet -tags webkit2_41 ./...`

- [ ] **Step 6: Perform native smoke matrix**

Verify iOS permission timing and active-app TTS; macOS no-prompt capability discovery plus recognition/TTS; Windows with and without language pack; Linux with and without Speech Dispatcher. Record exact platform/version evidence in the final handoff.

- [ ] **Step 7: Audit the completed implementation against every spec section**

Use `rg` to prove no voice references entered `internal/proto`, `internal/relay` runtime code, or `desktop/uplink.go`; inspect logs/tests for transcript leakage; verify Web lacks `voice`; verify announcements default off; and verify every native callback is request-id scoped.

- [ ] **Step 8: Commit final integration artifacts**

```bash
git add docs/spec/conventions.md .claude/skills/atterm-map/SKILL.md internal/relay/web-dist desktop/frontend/wailsjs mobile/ios/App
git commit -m "docs(voice): document native speech architecture"
```
