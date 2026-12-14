# SSH In-Tab Connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open saved-host and ad-hoc SSH attempts in an immediate in-tab status page, then replace that pane with xterm only after the real SSH session succeeds.

**Architecture:** A frontend-only attempt controller keeps credentials in a private in-memory task map while exposing a credential-free reactive view-state map. `Pane` stores only an attempt id and label; `PaneGrid` renders a dedicated connection placeholder until `App.vue` atomically swaps the pane to the returned session id. Existing Go SSH, exact-pair TOFU, jump-chain, SFTP, tunnel, relay, and protocol behavior remain unchanged.

**Tech Stack:** Vue 3 Composition API, TypeScript, Vitest, Vue Test Utils, Wails bindings, existing Go SSH backend.

**Spec:** `docs/superpowers/specs/2026-12-14-ssh-in-tab-connection-design.md`

## Global Constraints

- Saved-host and ad-hoc manual terminal opens use the in-tab flow; SFTP and port-forward TOFU remain unchanged.
- A host-key acceptance must echo the exact backend-provided `(host, fingerprint)` pair; never reconstruct either field.
- Passwords, private keys, passphrases, and full `SSHConnectReq` values must not enter `Pane`, `Tab`, connection view state, recovery snapshots, console output, or logs.
- A pending attempt is not a relay session and is not remotely attachable.
- xterm mounts only after the backend returns a real session id.
- A late or stale successful RPC result must be closed immediately and must never enter `localList` or a pane.
- No proto frame or relay wire change.

---

## File Structure

- Create `desktop/frontend/src/lib/sshConnectionAttempts.ts`: private task lifecycle, safe reactive state, exact-pair retry, stale-result cleanup.
- Create `desktop/frontend/src/lib/sshConnectionAttempts.test.ts`: controller red/green tests.
- Create `desktop/frontend/src/components/SshConnectionPlaceholder.vue`: connecting, TOFU, and error UI.
- Create `desktop/frontend/src/components/SshConnectionPlaceholder.test.ts`: rendered states and emitted actions.
- Modify `desktop/frontend/src/lib/types.ts`: credential-free `PendingSSHPane` reference.
- Modify `desktop/frontend/src/components/PaneGrid.vue` and `.test.ts`: pending-pane render priority and event forwarding.
- Modify `desktop/frontend/src/components/TabBar.vue` and `.test.ts`: pending connection label instead of “empty”.
- Modify `desktop/frontend/src/components/SshHostsPanel.vue` and `.test.ts`: emit saved-host connect intent; retain tunnel TOFU only.
- Modify `desktop/frontend/src/components/NewSshDialog.vue` and `.test.ts`: emit ad-hoc draft and support edit-prefill; no RPC/TOFU inside modal.
- Modify `desktop/frontend/src/App.vue` and `App.test.ts`: attempt orchestration, tab creation, in-place success swap, edit/cancel/late cleanup.
- Modify `desktop/frontend/src/i18n/messages/{en,zh-CN}.ts` and i18n tests: localized connection-page copy.
- Modify `docs/spec/architecture.md` and `docs/spec/conventions.md`: executable behavior and security invariants.

---

### Task 1: Credential-Safe SSH Attempt Controller

**Files:**
- Create: `desktop/frontend/src/lib/sshConnectionAttempts.ts`
- Create: `desktop/frontend/src/lib/sshConnectionAttempts.test.ts`

**Interfaces:**
- Consumes: `SSHConnectReq`, `AcceptedHostKey`, `NewSessionResp`, and `parseHostKeyPrompt`.
- Produces:

```ts
export type SSHConnectionPhase = "connecting" | "confirm-host-key" | "error";
export type SSHConnectionSource =
  | { kind: "saved"; hostId: string; label: string; endpoint: string }
  | { kind: "adhoc"; request: SSHConnectReq; label: string; endpoint: string };
export interface SSHConnectionViewState {
  attemptId: string;
  sourceKind: SSHConnectionSource["kind"];
  label: string;
  endpoint: string;
  phase: SSHConnectionPhase;
  startedAt: number;
  prompt?: HostKeyPrompt;
  error?: string;
}
export function createSSHConnectionAttempts(deps: {
  connectSaved(id: string, accepted: AcceptedHostKey): Promise<NewSessionResp>;
  connectAdHoc(req: SSHConnectReq): Promise<NewSessionResp>;
  closeSession(sessionId: string): Promise<void>;
  onConnected(attemptId: string, sessionId: string): void;
  newAttemptId?: () => string;
}): {
  states: ReadonlyMap<string, SSHConnectionViewState>;
  start(source: SSHConnectionSource): string;
  accept(attemptId: string): void;
  retry(attemptId: string): void;
  cancel(attemptId: string): void;
  takeAdHocDraft(attemptId: string): SSHConnectReq | null;
  savedHostId(attemptId: string): string;
  dispose(): void;
};
```

- [ ] **Step 1: Write failing controller tests**

Add tests with deferred Promises proving: `start()` publishes a safe connecting state synchronously; a structured host-key rejection becomes `confirm-host-key`; `accept()` sends the literal prompt pair; ordinary errors become `error`; retry starts with an empty accepted pair; cancel/stale success calls `closeSession` and never `onConnected`; `JSON.stringify([...states.values()])` contains none of `password`, `private_key`, or `passphrase` fixture values.

```ts
const id = attempts.start({
  kind: "adhoc",
  label: "u@h",
  endpoint: "h:22",
  request: { host: "h", user: "u", auth_kind: "password", password: "secret" },
});
expect(attempts.states.get(id)).toMatchObject({ phase: "connecting", label: "u@h" });
expect(JSON.stringify([...attempts.states.values()])).not.toContain("secret");
```

- [ ] **Step 2: Run the controller test and verify RED**

Run: `cd desktop/frontend && npm test -- src/lib/sshConnectionAttempts.test.ts`

Expected: FAIL because `sshConnectionAttempts.ts` does not exist.

- [ ] **Step 3: Implement the minimal controller**

Use `reactive(new Map())` only for safe view states. Keep `SSHConnectionSource` in a separate private `Map`. Increment a generation on every run; after every await, require the same live task and generation. For stale success call `deps.closeSession(resp.session_id)`.

For ad-hoc retries, clone the request and set only:

```ts
accepted_host_key_host: accepted.host || undefined,
accepted_host_key_fingerprint: accepted.fingerprint || undefined,
```

For saved retries, pass `accepted` directly. Never place the source/request on a view-state object.

- [ ] **Step 4: Run the controller test and verify GREEN**

Run: `cd desktop/frontend && npm test -- src/lib/sshConnectionAttempts.test.ts`

Expected: all controller tests PASS with no unhandled rejection.

- [ ] **Step 5: Commit the controller**

```bash
git add desktop/frontend/src/lib/sshConnectionAttempts.ts desktop/frontend/src/lib/sshConnectionAttempts.test.ts
git commit -m "feat(ssh): add in-memory connection attempt controller"
```

---

### Task 2: Pending Pane and Connection Placeholder

**Files:**
- Create: `desktop/frontend/src/components/SshConnectionPlaceholder.vue`
- Create: `desktop/frontend/src/components/SshConnectionPlaceholder.test.ts`
- Modify: `desktop/frontend/src/lib/types.ts`
- Modify: `desktop/frontend/src/components/PaneGrid.vue`
- Modify: `desktop/frontend/src/components/PaneGrid.test.ts`
- Modify: `desktop/frontend/src/components/TabBar.vue`
- Modify: `desktop/frontend/src/components/TabBar.test.ts`
- Modify: `desktop/frontend/src/i18n/messages/en.ts`
- Modify: `desktop/frontend/src/i18n/messages/zh-CN.ts`

**Interfaces:**
- Consumes: `SSHConnectionViewState` from Task 1.
- Produces: `PendingSSHPane { attemptId: string; label: string }`; PaneGrid events `ssh-accept`, `ssh-retry`, `ssh-cancel`, `ssh-edit` carrying attempt id; `TabSummary.pendingLabel?: string`.

- [ ] **Step 1: Write failing component and pane tests**

Test that connecting shows label/endpoint and elapsed state; confirm shows exact host/fingerprint and emits `accept`; error shows retry/edit and emits their events. Add a PaneGrid test with:

```ts
panes: [{ sessionId: null, remote: false, pendingSSH: { attemptId: "a1", label: "db" } }]
```

Assert the placeholder exists, `TerminalView` does not, session-only controls do not, and forwarded actions carry `a1`. Add a TabBar test proving `pendingLabel: "db"` renders `db`, not the empty-tab label.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `cd desktop/frontend && npm test -- src/components/SshConnectionPlaceholder.test.ts src/components/PaneGrid.test.ts src/components/TabBar.test.ts`

Expected: FAIL on missing component/types/props.

- [ ] **Step 3: Implement types and UI**

Add `pendingSSH?: PendingSSHPane` to `Pane`. In PaneGrid, render pending first and key it as `ssh-${attemptId}`. Add optional prop:

```ts
sshConnectionFor?: (attemptId: string) => SSHConnectionViewState | null;
```

The placeholder receives only safe state. Mirror the centered visual language of `RemoteConnectionPlaceholder.vue`; use `LoaderCircle`, `ShieldAlert`, and `CircleAlert`. Add localized keys below `ssh.connection` for connecting title/reason, elapsed, long wait, error title, retry, edit, close, endpoint label, and host-key copy.

Extend `TabSummary` with `pendingLabel?: string` and render it before `tabTitle(activeSession)`.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `cd desktop/frontend && npm test -- src/components/SshConnectionPlaceholder.test.ts src/components/PaneGrid.test.ts src/components/TabBar.test.ts src/i18n/i18n.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit pending-pane UI**

```bash
git add desktop/frontend/src/lib/types.ts desktop/frontend/src/components/SshConnectionPlaceholder.vue desktop/frontend/src/components/SshConnectionPlaceholder.test.ts desktop/frontend/src/components/PaneGrid.vue desktop/frontend/src/components/PaneGrid.test.ts desktop/frontend/src/components/TabBar.vue desktop/frontend/src/components/TabBar.test.ts desktop/frontend/src/i18n/messages/en.ts desktop/frontend/src/i18n/messages/zh-CN.ts
git commit -m "feat(ssh): render connection progress inside tabs"
```

---

### Task 3: Convert SSH Entry Surfaces to Connection Intents

**Files:**
- Modify: `desktop/frontend/src/components/SshHostsPanel.vue`
- Modify: `desktop/frontend/src/components/SshHostsPanel.test.ts`
- Modify: `desktop/frontend/src/components/NewSshDialog.vue`
- Modify: `desktop/frontend/src/components/NewSshDialog.test.ts`

**Interfaces:**
- Produces saved intent: `{ hostId: string; label: string; endpoint: string }` via `connect`.
- Produces ad-hoc `SSHConnectReq` via `connect` and accepts optional `initialRequest?: SSHConnectReq` for edit-prefill.

- [ ] **Step 1: Replace terminal-path tests with failing intent tests**

For `SshHostsPanel`, double-click a normal host and assert `connect` emits immediately while `newSshSessionByID` is not called. Preserve existing forward tests that call `startForward` and display their TOFU confirmation.

For `NewSshDialog`, fill the form, click Connect, and assert the emitted request contains the credential fields while `newSshSession` is not called. Mount with `initialRequest` and assert host/user/auth/credential fields are prefilled.

- [ ] **Step 2: Run entry-surface tests and verify RED**

Run: `cd desktop/frontend && npm test -- src/components/SshHostsPanel.test.ts src/components/NewSshDialog.test.ts`

Expected: FAIL because both components still own the RPC and modal TOFU.

- [ ] **Step 3: Implement intent emission without breaking tunnels**

In `SshHostsPanel`, remove terminal `connectingId` and terminal entries from `hostKeyQueue`. Keep queueing only `{ host, rule, prompt }` for `startForward`. Replace terminal `connect(id, accepted)` with a synchronous `requestConnect(host)` that rejects ProxyCommand locally and emits the safe intent.

In `NewSshDialog`, remove API and host-key parser imports, busy/error/pending connection state, and TOFU markup. Build a request once and emit it. Initialize refs from `initialRequest` without logging or persisting it.

- [ ] **Step 4: Run entry-surface tests and verify GREEN**

Run: `cd desktop/frontend && npm test -- src/components/SshHostsPanel.test.ts src/components/NewSshDialog.test.ts`

Expected: PASS, including the existing port-forward TOFU suite.

- [ ] **Step 5: Commit entry surfaces**

```bash
git add desktop/frontend/src/components/SshHostsPanel.vue desktop/frontend/src/components/SshHostsPanel.test.ts desktop/frontend/src/components/NewSshDialog.vue desktop/frontend/src/components/NewSshDialog.test.ts
git commit -m "refactor(ssh): emit connection intents from setup panels"
```

---

### Task 4: App-Level Attempt and Tab Orchestration

**Files:**
- Modify: `desktop/frontend/src/App.vue`
- Modify: `desktop/frontend/src/App.test.ts`

**Interfaces:**
- Consumes: controller from Task 1, pending pane/events from Task 2, connection intents from Task 3.
- Produces: immediate single-tab pending experience and in-place transition to `{ sessionId, remote: false }`.

- [ ] **Step 1: Write failing App orchestration tests**

Mount App with Wails bindings whose `NewSshSessionByID` returns a deferred Promise and component stubs that can emit `connect`. Assert a tab/PaneGrid pending pane appears before resolving. Reject with a host-key object, emit PaneGrid `ssh-accept`, and assert the second binding call contains the literal pair. Resolve and assert the same tab now contains the real session id and no second tab was added.

Add a late-result test: close the pending tab, resolve the RPC, and assert `CloseSession(sessionId)` was called while the session never entered the pane/local list.

- [ ] **Step 2: Run App tests and verify RED**

Run: `cd desktop/frontend && npm test -- src/App.test.ts`

Expected: FAIL because App only handles `connected(sessionId)` today.

- [ ] **Step 3: Implement App orchestration**

Instantiate `createSSHConnectionAttempts` with existing API functions and an `onConnected` callback. Add helpers:

```ts
function openPendingSshTab(source: SSHConnectionSource): void;
function completeSshAttempt(attemptId: string, sessionId: string): void;
function cancelSshAttempt(attemptId: string): void;
function editSshAttempt(attemptId: string): void;
```

`openPendingSshTab` creates the attempt first, then a single tab containing only the safe pending reference, closes the source modal, switches `mainView` to terminal, and calls `gotoTab` immediately.

`completeSshAttempt` locates the pane by attempt id, seeds `pendingLocalIds` and `localList` using the existing SSH metadata fallback, then replaces that exact pane with `{ sessionId, remote: false }`. If no pane exists, close the session.

Before `closePaneAt`/`closeTab` remove panes, cancel every `pendingSSH.attemptId` they contain. Pass `sshConnectionFor` and action handlers into PaneGrid. Add `pendingLabel` to `tabSummaries`. On unmount call controller `dispose()`.

For ad-hoc edit, take the draft, close the pending tab without spawning a replacement shell, set `sshDialogDraft`, and reopen `NewSshDialog`. For saved edit, get the host id, cancel/close pending tab, and call `openSshHostEditor`.

- [ ] **Step 4: Run App tests and verify GREEN**

Run: `cd desktop/frontend && npm test -- src/App.test.ts src/App.closeTabOptimistic.test.ts src/App.merge.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit orchestration**

```bash
git add desktop/frontend/src/App.vue desktop/frontend/src/App.test.ts
git commit -m "feat(ssh): open connection attempts directly in tabs"
```

---

### Task 5: Spec Sync and Full Verification

**Files:**
- Modify: `docs/spec/architecture.md`
- Modify: `docs/spec/conventions.md`
- Modify as required by verification: only files already in Tasks 1-4.

**Interfaces:**
- Documents the final executable behavior; no new runtime interface.

- [ ] **Step 1: Update executable specs**

In `architecture.md`, document manual SSH open as `intent → pending pane → existing Wails RPC/TOFU retries → in-place real session`. State that pending panes are frontend-only and not remotely attachable.

In `conventions.md`, require exact-pair TOFU inside the pending tab, credential-free pane/view state, and stale-success `CloseSession` cleanup. Preserve the existing SFTP/transfer dialog rule.

- [ ] **Step 2: Run formatting and focused suites**

Run:

```bash
cd desktop/frontend
npm test -- src/lib/sshConnectionAttempts.test.ts src/components/SshConnectionPlaceholder.test.ts src/components/PaneGrid.test.ts src/components/TabBar.test.ts src/components/SshHostsPanel.test.ts src/components/NewSshDialog.test.ts src/App.test.ts
```

Expected: PASS with zero failed tests.

- [ ] **Step 3: Run the complete frontend test suite**

Run: `cd desktop/frontend && npm test`

Expected: all frontend tests PASS.

- [ ] **Step 4: Run the Wails frontend production build**

Run: `cd desktop/frontend && npm run build:wails`

Expected: `vue-tsc --noEmit` and Vite build exit 0.

- [ ] **Step 5: Run Go SSH regression tests**

Run: `go test ./desktop -run 'SSH|Ssh|Forward|SFTP' -count=1`

Expected: PASS; the frontend-only change does not alter backend SSH behavior.

- [ ] **Step 6: Inspect final diff and security invariants**

Run:

```bash
git diff --check
git status --short
rg -n "password|private_key|passphrase" desktop/frontend/src/lib/sshConnectionAttempts.ts desktop/frontend/src/components/SshConnectionPlaceholder.vue
```

Expected: no whitespace errors; credential names appear only in private request forwarding/edit-return code, never in `SSHConnectionViewState`, placeholder props, pane types, logs, or serialization.

- [ ] **Step 7: Commit documentation and final fixes**

```bash
git add docs/spec/architecture.md docs/spec/conventions.md desktop/frontend/src
git commit -m "docs(ssh): describe in-tab connection lifecycle"
```
