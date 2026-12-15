<script lang="ts" setup>
import { errText, logDebug, logError, logWarn } from "./lib/log";
import { computed, onMounted, onUnmounted, provide, reactive, ref, watch, type Component } from "vue";
import TabBar from "./components/TabBar.vue";
import TitleBar from "./components/TitleBar.vue";
import TaskSidebar from "./components/TaskSidebar.vue";
import { setMaximized, useWindowMaximized } from "./composables/useWindowMaximized";
import PaneGrid from "./components/PaneGrid.vue";
import AdminPanel from "./components/AdminPanel.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import NewSshDialog from "./components/NewSshDialog.vue";
import SshHostsPanel from "./components/SshHostsPanel.vue";
import ConfirmQuitDialog from "./components/ConfirmQuitDialog.vue";
import StartupFatalPanel from "./components/StartupFatalPanel.vue";
import ConfirmCloseSessionDialog from "./components/ConfirmCloseSessionDialog.vue";
import RecoveryDialog from "./components/RecoveryDialog.vue";
import StartupUpdateDialog from "./components/StartupUpdateDialog.vue";
import ShortcutHints from "./components/ShortcutHints.vue";
import PasteImagePreviewHost from "./components/PasteImagePreviewHost.vue";
import PasteFilePreviewHost from "./components/PasteFilePreviewHost.vue";
import PluginHost from "./plugins/PluginHost.vue";
import TranslatePanelHost from "./plugins/translate/TranslatePanelHost.vue";
import { createPluginContext } from "./plugins/usePluginContext";
import { sendInputToSession } from "./lib/sendInput";
import { applyTabReorder } from "./lib/tabReorder";
import { computeCloseTabState } from "./lib/closeTabOptimistic";
import { tabsToAutoCloseOnExit } from "./lib/autoCloseTab";
import { useVoiceAnnouncements } from "./composables/useVoiceAnnouncements";
// Plugin theme palettes (CSS vars). Loaded in main bundle so the panel
// toggle and Quick Input toolbar can read --ed-* vars even when the
// file-explorer chunk is not yet loaded.
import "./plugins/fileExplorer/theme.css";
import { setupMeasureProbe, teardownMeasureProbe, predictCellDims } from "./lib/cellDimsProbe";
import { usePluginPanel } from "./composables/usePluginPanel";
import { useWebTabsSnapshot } from "./composables/useWebTabsSnapshot";
import { useCloseSessionConfirm } from "./composables/useCloseSessionConfirm";
import { useRecoveryRestore } from "./composables/useRecoveryRestore";
import { useSessionListStreams } from "./composables/useSessionListStreams";
import { useActiveSessionSeen } from "./composables/useActiveSessionSeen";
import { usePlatform } from './platform'
const $platform = usePlatform()
const caps = $platform.caps
import {
  closeSession,
  confirmQuit,
  getEndpoint,
  getStartupError,
  getHostInfo,
  getRelayConfig,
  getCommandNotifyThresholdSeconds,
  getTerminalThemePreference,
  setTerminalThemePreference,
  getTerminalFontHead,
  getTerminalFontSize,
  setTerminalFontSize,
  getTerminalLineHeight,
  getTerminalCursorStyle,
  getTerminalCursorBlink,
  getTerminalScrollback,
  getShortcutBindings,
  getUpdateState,
  checkUpdate,
  getAutoCheckUpdates,
  listShells,
  newSession,
  newSshSession,
  newSshSessionByID,
  listRemoteSessions,
  getTaskSidebarCollapsed,
  setTaskSidebarCollapsed,
  loadRecoverySnapshot,
  getRecoveryDialogEnabled,
  type MarkSessionsSeenOpts,
  type RecoverySnapshot,
  type SSHConnectReq,
} from "./lib/api";
import type { Endpoint, RelayConfig, RelayMe, StartupError, UpdateState } from "./lib/api";
import { saveRelayConfig, clearRelayConfig } from "@webshared/api/relay-config";
import type { RemoteSession } from "./platform/types";
import { type SessionFSConnection, type SessionInfo } from "./lib/connection";
import { buildRelayWebSocketEndpoint } from "./lib/relayEndpoint";
import { mergeLocalSessions } from "./lib/localListMerge";
import { resolveRemoteConnectionReason, type RemoteConnectionReason } from "./lib/remoteConnectionFeedback";
import { SeenReceiptOverlay } from "./lib/seenReceiptOverlay";
import { mergeVisibleRemoteSessions } from "./lib/routeCandidates";
import { pruneStaleRemoteTabs } from "./lib/remoteTabCleanup";
import { PANE_COUNT, type LayoutKind, type Pane, type Tab, type SplitDir, type TerminalAppearance } from "./lib/types";
import { RATIO_DEFAULT, closePane, findPaneLocation, focusNeighbor, transitionLayout } from "./lib/layout";
import { resolvePaneRemote } from "./lib/paneRemote";
import {
  clearDraggingSession,
  planDetachToTab,
  resolveDroppedSession,
  swapPanes,
  type DroppedSession,
} from "./lib/paneDrop";
import { useTerminalShortcuts } from "./composables/useTerminalShortcuts";
import { useSessions } from "./composables/useSessions";
import { useRecoverySnapshot } from "./composables/useRecoverySnapshot";
import { useSessionPins } from "./composables/useSessionPins";
import { useDeskWidget } from "./composables/useDeskWidget";
import { useSessionSelection } from "./composables/useSessionSelection";
import {
  DEFAULT_TERMINAL_THEME_ID,
  getTerminalTheme,
  type TerminalThemeID,
} from "./lib/terminalThemes";
import { useI18n } from "./i18n/useI18n";
import type { MessageKey } from "./i18n";
import type { SnippetSessionTargetRegistry } from "./lib/snippetSessionTargets";
import {
  createSSHConnectionAttempts,
  type SSHConnectionSource,
  type SSHConnectionViewState,
} from "./lib/sshConnectionAttempts";

const props = defineProps<{
  sftpWorkspace?: Component;
}>();

const { t: i18nT } = useI18n();

// Auth-error banner: set when the relay closes the uplink with a 4001-4003
// close code. Cleared when the user dismisses or fixes config.
const authError = ref<string | null>(null);
// Per-session remote viewer count, fed by the "relay:viewers" event.
const viewerCounts = reactive<Record<string, number>>({});
function viewerCountFor(sessionId: string): number {
  return viewerCounts[sessionId] ?? 0;
}
const authErrorBanners: Record<string, MessageKey> = {
  auth_invalid_token: "app.authInvalidToken",
  auth_user_disabled: "app.authUserDisabled",
  session_id_owner_mismatch: "app.sessionIdOwnerMismatch",
  forbidden: "app.forbidden",
};
const authErrorMessage = computed(() =>
  authError.value ? (authErrorBanners[authError.value] ? i18nT(authErrorBanners[authError.value]) : authError.value) : "",
);
const emptyMainMessage = computed(() =>
  caps.localPty ? i18nT("app.startingFirstSession") : i18nT("app.waitingForSessionSelection"),
);

function openSettingsRelay() {
  settingsInitialTab.value = "relay";
  showSettings.value = true;
}

function openRemoteConnectionSettings() {
  if (caps.wailsBindings) openSettingsRelay();
  else openSettingsAccount();
}

function openSettingsAccount() {
  settingsInitialTab.value = "account";
  showSettings.value = true;
}

// Track which tab to open when Settings is opened programmatically.
const settingsInitialTab = ref<"general" | "account" | "relay" | "logging" | "updates" | undefined>(undefined);

const localEndpoint = ref<Endpoint | null>(null);
const remoteEndpoint = ref<Endpoint | null>(null);
const remoteConnectionReason = ref<RemoteConnectionReason>("initializing");
const directSignalEndpoint = ref<Endpoint | null>(null);
const preferDirectConnection = ref(false);
const pauseRemoteSubscriptionsInBackground = ref(false);
const localHostID = ref<string>("");
const localHost = ref<string>("");

const localList = ref<SessionInfo[]>([]);
const remoteList = ref<SessionInfo[]>([]);
const remoteRawList = ref<SessionInfo[]>([]);
const peerRawList = ref<SessionInfo[]>([]);
let peerPollHandle: number | null = null;
let peerPollBusy = false;
const REMOTE_STALE_TAB_GRACE_MS = 60_000;
const remoteMissingSince = new Map<string, number>();
// IDs of local sessions we just spawned (spawnLocalShell / executeRestore) but
// whose presence Go has not yet echoed back in a LIST_RESP. While here, the
// session is exempt from applyLocalSessions' overwrite and from sweep — see
// mergeLocalSessions. Drained as Go acknowledges each id, or when the pane
// holding it is closed.
const pendingLocalIds = new Set<string>();
const seenReceiptOverlay = new SeenReceiptOverlay();

// Adapt SessionInfo (uses `id`) → RemoteSession (uses `session_id`) for useSessions.
function adaptSession(s: SessionInfo): RemoteSession {
  return { ...s, session_id: s.id } as unknown as RemoteSession;
}
const localListAdapted = computed<RemoteSession[]>(() => localList.value.map(adaptSession));
const remoteListAdapted = computed<RemoteSession[]>(() => remoteList.value.map(adaptSession));

const sessions = useSessions(localListAdapted, remoteListAdapted);
provide("atterm:snippetSessions", sessions.all);

// The companion window ("桌面挂件" / Desk Widget). This must be fed from the MERGED list, not
// from either stream alone: remote sessions arrive on their own WS and may be
// E2EE-sealed, and the widget process is never given account_key to open them
// (red line #21). By this point the list is merged and unsealed, so pushing a
// projection of it is what lets the widget show remote sessions at all.
// No-ops on web/Capacitor, where platform.deskWidget is undefined.
useDeskWidget({ sessions: sessions.all, localHostId: localHostID });

// Used by executeRestore for pin migration (rename oldSid -> new session_id
// on respawn) and by the sidebar pin toggle. Hoisted to setup scope like the
// other composables here — pinnedIds is module-scoped internally, so calling
// useSessionPins() from inside executeRestore would have been functionally
// equivalent, but this matches the rest of the file's style.
const pins = useSessionPins();

// Multi-select state for the sidebar's merge / batch-close actions
// (module-scoped internally, same pattern as useSessionPins above).
const sel = useSessionSelection();

const sidebarCollapsed = ref(false);

async function setSidebarCollapsedAndPersist(v: boolean) {
  sidebarCollapsed.value = v;
  try {
    await setTaskSidebarCollapsed(v);
  } catch {
    /* persistence best-effort */
  }
}

function onSidebarOpen(s: RemoteSession) {
  openRemoteAsTab(s.session_id, true, s.peer_direct === true);
}

// A session dragged out of the sidebar onto a pane. Placement rules live in
// planSessionDrop; here we only commit them and focus the pane the user just
// dropped into, since that is the one they mean to type in.
//
// Nothing is closed and nothing is spawned: a drag rearranges which pane shows
// which session, so the displaced session keeps its pane (over in the tab the
// dragged one came from) and the tab strip stays exactly as it was.
function onPaneDropSession(t: Tab, payload: { paneIdx: number; sessionId: string }) {
  const dropped = resolveDroppedSession(tabs.value, payload.sessionId);
  if (!dropped) return;

  // Already in this tab: the drop means "these two should change places", which
  // is the only way to rearrange a split. Dropping a pane on itself just
  // focuses it — and says so, since several sessions can share a title and a
  // silent no-op reads as the drag having failed.
  const here = t.panes.findIndex((p) => p.sessionId === payload.sessionId);
  if (here !== -1) {
    if (here === payload.paneIdx) {
      showToast(i18nT("app.sessionAlreadyInTab"));
    } else {
      t.panes = swapPanes(t.panes, here, payload.paneIdx);
    }
    t.activePaneIdx = payload.paneIdx;
    clearDraggingSession();
    return;
  }

  // Dropping onto an empty slot needs no split — that slot is the destination.
  const onto = t.panes[payload.paneIdx];
  const targetIdx = onto && !onto.sessionId && !onto.pendingSSH ? payload.paneIdx : null;
  if (targetIdx === null) {
    // Splitting is what the drop means: the pane the user aimed at keeps its
    // session and the dragged one lands in the slot that opens up beside it.
    const r = transitionLayout(t.layout, t.panes, payload.paneIdx, "vertical", t.colRatio, t.rowRatio);
    if (r.noop) {
      showToast(i18nT("app.paneFull"));
      return;
    }
    t.layout = r.layout;
    t.panes = r.panes;
    t.colRatio = r.colRatio;
    t.rowRatio = r.rowRatio;
    t.activePaneIdx = r.newPaneIdx;
    detachDroppedSession(dropped);
    t.panes[r.newPaneIdx] = dropped.pane;
    clearDraggingSession();
    return;
  }

  detachDroppedSession(dropped);
  t.panes[targetIdx] = dropped.pane;
  t.activePaneIdx = targetIdx;
  clearDraggingSession();
}

// Pulls a session out of a split and into a tab of its own — from the pane's
// drag grip dropped on the tab strip, or its context menu.
//
// Order matters: openRemoteAsTab starts by looking the session up in the
// existing panes and merely focuses it when found, so the pane has to be
// vacated first or the new tab is never created. detachOnly keeps the PTY
// alive across the move.
// Drives the sidebar row menu: only offer "move to its own tab" when the
// session is actually sharing a tab with other panes.
function canDetachSession(sessionId: string): boolean {
  return planDetachToTab(tabs.value, sessionId) !== null;
}

function onDetachSessionToTab(sessionId: string) {
  const plan = planDetachToTab(tabs.value, sessionId);
  clearDraggingSession();
  if (!plan) {
    showToast(i18nT("terminal.alreadyOwnTab"));
    return;
  }
  const src = tabs.value.find((tt) => tt.id === plan.tabId);
  if (!src) return;
  closePaneAt(src, plan.paneIdx, { detachOnly: true });
  openRemoteAsTab(sessionId, plan.pane.remote, plan.pane.peerDirect === true);
}

// Vacates the pane the dragged session was showing in, if any. detachOnly is
// load-bearing: the session is moving between panes, not closing, so the local
// PTY must survive — the same contract the merge-selected path relies on. Runs
// after the target tab's layout is settled so the source tab collapsing (or
// closing, when it had nothing else) cannot renumber the slot we just made.
function detachDroppedSession(dropped: DroppedSession) {
  if (!dropped.from) return;
  const src = tabs.value.find((tt) => tt.id === dropped.from!.tabId);
  if (src) closePaneAt(src, dropped.from.paneIdx, { detachOnly: true });
}

function onSidebarClose(s: RemoteSession) {
  const loc = findPaneLocation(tabs.value, s.session_id);
  if (!loc) return;
  const t = tabs.value.find((tab) => tab.id === loc.tabId);
  if (!t) return;
  void closePaneAt(t, loc.paneIdx);
}

function requestCloseSession(s: RemoteSession) {
  if (!shouldConfirmCloseSession(s)) {
    onSidebarClose(s);
    return;
  }
  openCloseSessionConfirm([s], () => onSidebarClose(s));
}

async function onMarkSeen(payload: MarkSessionsSeenOpts) {
  if (!$platform.sessions.markSessionsSeen) return;
  // Bind the receipt to what the user had actually observed when the request
  // started. New attention may arrive before the response and must stay unread.
  const observedSessions = [...localList.value, ...remoteRawList.value];
  try {
    await $platform.sessions.markSessionsSeen(payload);
    seenReceiptOverlay.confirm(observedSessions, payload);
    localList.value = seenReceiptOverlay.apply(localList.value);
    remoteRawList.value = seenReceiptOverlay.apply(remoteRawList.value);
    refreshVisibleRemoteSessions();
  } catch {
    logWarn("app", "markSessionsSeen failed", { payload: JSON.stringify(payload) });
  }
}

const tabs = ref<Tab[]>([]);
const currentTabId = ref<string | null>(null);

const status = ref<"loading" | "ready" | "error">("loading");
const errorMsg = ref<string>("");
const startupFatal = ref<StartupError | null>(null);
const starting = ref(false);
const showSettings = ref(false);
const toast = ref<string>("");

// Current relay identity, refreshed at boot and whenever relay authentication
// changes. Exposed via defineExpose so tests can drive the isAdmin-transition
// watcher below without a second live fetchMe() call.
const me = ref<RelayMe | null>(null);
const isAdmin = computed(() => me.value?.is_admin === true);
let relayIdentityRequestSeq = 0;

function clearRelayIdentity() {
  relayIdentityRequestSeq++;
  me.value = null;
}

async function refreshRelayIdentity(expectedUserID = "", reportFailure = false) {
  const requestSeq = ++relayIdentityRequestSeq;
  try {
    const next = await $platform.relay.fetchMe();
    if (requestSeq !== relayIdentityRequestSeq) return;
    // relay:auth-info identifies the connection that triggered this refresh.
    // A mismatch means the relay config changed while /api/me was in flight.
    if (expectedUserID && next.user_id !== expectedUserID) {
      me.value = null;
      logWarn("app", "discarded relay identity from a different authenticated user");
      return;
    }
    me.value = next;
  } catch (e) {
    if (requestSeq !== relayIdentityRequestSeq) return;
    me.value = null;
    if (reportFailure) {
      logWarn("app", "failed to refresh relay identity", { error: errText(e) });
    }
  }
}
type MainView = "terminal" | "sftp" | "admin";
const mainView = ref<MainView>("terminal");
const sftpAvailable = Boolean(props.sftpWorkspace) && caps.wailsBindings && caps.pluginHost;
const sftpVisited = ref(false);
const adminViewOpen = computed(() => mainView.value === "admin");
const sftpViewOpen = computed(() => mainView.value === "sftp");

function toggleAdminView() {
  mainView.value = mainView.value === "admin" ? "terminal" : "admin";
}

function toggleSftpView() {
  if (!sftpAvailable) return;
  if (mainView.value === "sftp") {
    mainView.value = "terminal";
    return;
  }
  sftpVisited.value = true;
  mainView.value = "sftp";
}

// If admin rights are revoked mid-session, drop out of the admin view
// automatically rather than leaving a non-admin staring at a stale panel.
watch(isAdmin, (v) => {
  if (!v && mainView.value === "admin") mainView.value = "terminal";
});

const quitDialogOpen = ref(false);
const showSshDialog = ref(false);
const showSshHosts = ref(false);
const sshHostEditID = ref("");
const sshDialogDraft = ref<SSHConnectReq>();

interface StaleSSHCleanupState {
  attempts: number;
  confirmedPresent: boolean;
  inFlight?: Promise<void>;
}

const STALE_SSH_CLOSE_INITIAL_ATTEMPTS = 3;
const STALE_SSH_CLOSE_MAX_ATTEMPTS = 5;
const staleSSHCleanup = new Map<string, StaleSSHCleanupState>();

// A canceled SSH dial can still succeed because Wails Promises are not
// cancellable. Close it repeatedly, and retain failures so a later LIST_RESP
// that proves the session exists grants two more bounded attempts.
function closeStaleSSHSession(sessionId: string): Promise<void> {
  let state = staleSSHCleanup.get(sessionId);
  if (!state) {
    state = {
      attempts: 0,
      confirmedPresent: localList.value.some((session) => session.id === sessionId),
    };
    staleSSHCleanup.set(sessionId, state);
  }
  if (state.inFlight) return state.inFlight;

  const run = (async () => {
    let lastError: unknown;
    while (state!.attempts < (
      state!.confirmedPresent ? STALE_SSH_CLOSE_MAX_ATTEMPTS : STALE_SSH_CLOSE_INITIAL_ATTEMPTS
    )) {
      state!.attempts++;
      try {
        await closeSession(sessionId);
        staleSSHCleanup.delete(sessionId);
        pendingLocalIds.delete(sessionId);
        const nextLocal = localList.value.filter((session) => session.id !== sessionId);
        if (nextLocal.length !== localList.value.length) {
          localList.value = nextLocal;
          refreshVisibleRemoteSessions();
        }
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("failed to close stale SSH session");
  })();
  state.inFlight = run;
  void run.finally(() => {
    if (state?.inFlight === run) state.inFlight = undefined;
  }).catch(() => undefined);
  return run;
}

function confirmStaleSSHSession(sessionId: string): void {
  const state = staleSSHCleanup.get(sessionId);
  if (!state) return;
  state.confirmedPresent = true;
  void closeStaleSSHSession(sessionId).catch(() => undefined);
}

const sshAttempts = createSSHConnectionAttempts({
  connectSaved: newSshSessionByID,
  connectAdHoc: newSshSession,
  closeSession: closeStaleSSHSession,
  onConnected: completeSshAttempt,
});

function sshConnectionFor(attemptId: string): SSHConnectionViewState | null {
  return sshAttempts.states.get(attemptId) ?? null;
}

function openSshHosts() {
  sshHostEditID.value = "";
  showSshHosts.value = true;
}

function openSshHostEditor(hostID: string) {
  sshHostEditID.value = hostID;
  showSshHosts.value = true;
}

function closeSshHosts() {
  showSshHosts.value = false;
  sshHostEditID.value = "";
}
let quitListenerOff: (() => void) | null = null;
let notificationClickListenerOff: (() => void) | null = null;
let widgetActivateListenerOff: (() => void) | null = null;
let relayAuthInfoListenerOff: (() => void) | null = null;
let relayAuthRestoredListenerOff: (() => void) | null = null;
let relayAuthErrorListenerOff: (() => void) | null = null;

function handleBeforeClose() {
  if (startupUpdateInstallPending.value) {
    // The startup update gate runs before recovery creates any tabs. Flushing
    // here would replace the boot-loaded snapshot with an empty workspace.
    // InstallUpdate already started the helper, so approve this close while
    // leaving App.lastSnapshot intact for MarkCleanShutdown.
    void confirmQuit();
    return;
  }
  // Best-effort final persist so a clean quit always lands the latest state.
  // (Sleep / force-quit are covered by the composable's periodic safety flush.)
  recovery?.flushNow();
  if (localSessionCount.value === 0 && remoteSessionCount.value === 0) {
    void confirmQuit();
    return;
  }
  quitDialogOpen.value = true;
}

function onConfirmQuit() {
  quitDialogOpen.value = false;
  void confirmQuit();
}

function onCancelQuit() {
  quitDialogOpen.value = false;
}

function isOpenRemoteSession(sessionId: string): boolean {
  const loc = findPaneLocation(tabs.value, sessionId);
  if (!loc) return false;
  const t = tabs.value.find((tab) => tab.id === loc.tabId);
  return t?.panes[loc.paneIdx]?.remote === true;
}

// Close-session confirmation dialog + the shouldConfirm / isRisky predicates.
// Opened from four sites (sidebar close, tab close, pane close, multi-select
// close) with different follow-up actions, so the composable takes the
// action-to-run as a thunk at open time and dispatches it on Confirm.
const {
  pendingCloseSessions,
  pendingCloseTitle,
  pendingCloseIsAi,
  pendingCloseIsRunning,
  pendingCloseIsRemote,
  confirmCloseSession,
  cancelCloseSession,
  isCloseRiskySession,
  shouldConfirmCloseSession,
  openCloseSessionConfirm,
} = useCloseSessionConfirm({
  isOpenRemoteSession: (sid) => isOpenRemoteSession(sid),
});

function closeCandidateForPane(pane: Pane): RemoteSession | null {
  const id = pane.sessionId;
  if (!id) return pane.lastSeenInfo ? adaptSession(pane.lastSeenInfo) : null;
  const info = findSessionInfo(id, pane.remote) ?? findSessionInfo(id, !pane.remote) ?? pane.lastSeenInfo;
  return info ? adaptSession(info) : null;
}

function riskyCloseCandidatesForPanes(panes: Pane[]): RemoteSession[] {
  return panes
    .filter((pane) => !pane.remote)
    .map(closeCandidateForPane)
    .filter((s): s is RemoteSession => !!s && isCloseRiskySession(s));
}

const updateBadge = ref(false);
let updatePollHandle: number | null = null;

const currentTerminalThemeID = ref<TerminalThemeID>(DEFAULT_TERMINAL_THEME_ID);
const currentTerminalTheme = computed(() => getTerminalTheme(currentTerminalThemeID.value));

// Defaults mirror the Go side's persisted defaults (internal/config) so a
// pane rendered before refreshTerminalAppearance() resolves — or one running
// without wailsBindings — still matches what a fresh install would show.
const terminalAppearance = ref<TerminalAppearance>({
  fontHead: "",
  fontSize: 13,
  lineHeight: 1.0,
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 5000,
});
const themeStyle = computed(() => currentTerminalTheme.value.appVars);

const commandNotifyThresholdSec = ref<number>(10);

const isMaximized = useWindowMaximized();
const platform = ref<string>("");
const showMaximizedInset = computed(() => isMaximized.value && platform.value !== "darwin");

// Picker state. When non-null, dialog is open and the resolved pick will go
// into tabs[*].panes[paneIdx] of the indicated tab (always the current tab).

// Recovery-dialog state + restore pipeline. The composable owns the ref
// backing <RecoveryDialog>, both dialog callbacks, and the multi-branch
// executeRestore fan-out (remote re-bind / SSH reconnect / ad-hoc SSH /
// local fork with pin migration). Boot below populates the ref via
// `recoveryDialogState.value = { open: true, snapshot }` when
// loadRecoverySnapshot() + getRecoveryDialogEnabled() warrant it.
let recovery: ReturnType<typeof useRecoverySnapshot> | null = null;
const { recoveryDialogState, onRecoveryRestore, onRecoveryDiscard } = useRecoveryRestore({
  tabs,
  localList,
  localHostID,
  pendingLocalIds,
  pins,
  hasLocalPty: caps.localPty,
  newId: () => newId(),
  gotoTab: (id) => gotoTab(id),
  startNewTab: () => startNewTab(),
  predictCellDims,
  pauseRecoverySnapshot: () => recovery?.pause(),
});

// Startup update gate (see docs/superpowers/specs/2026-09-15-startup-update-prompt-design.md).
// The dialog opens EXACTLY ONCE from the boot auto-start block below — never from
// the 5s update poll or the 24h background check (those only feed the ⚙ badge).
const startupUpdateOpen = ref(false);
const startupUpdateInstallPending = ref(false);
const bootRecoverySnap = ref<RecoverySnapshot | null>(null);
const bootRecoveryEnabled = ref(true);
const BOOT_UPDATE_CHECK_TIMEOUT_MS = 3000;

// resumeBoot performs the original recovery-or-startNewTab decision. It is called
// either immediately (no update) or after the user dismisses the update dialog.
function resumeBoot() {
  const snap = bootRecoverySnap.value;
  const hasLiveReattach = !!snap?.tabs?.some((tab) =>
    tab.panes.some((pane) => !pane.remote && pane.reattach && !!pane.session_id),
  );
  const hasRecovery = bootRecoveryEnabled.value && (snap?.tabs?.length ?? 0) > 0;
  // A live reattach marker means only the renderer restarted; the PTY process
  // never went away. Restore that exact layout immediately so a dev reload (or
  // webview refresh) cannot create a second session for the same conversation.
  if (hasLiveReattach && snap) {
    recoveryDialogState.value = { open: false, snapshot: snap };
    void onRecoveryRestore(snap.tabs).catch((e) => {
      const message = errText(e);
      logError("recovery", "live session reattach failed", { error: message });
      status.value = "error";
      errorMsg.value = `recoveryReattach: ${message}`;
    });
  } else if (hasRecovery && snap) {
    recoveryDialogState.value = { open: true, snapshot: snap };
  } else if (caps.localPty) {
    startNewTab();
  }
  // else: no recovery snapshot and no local PTY (web build) — render empty state.
}

function onStartupUpdateDismiss() {
  startupUpdateOpen.value = false;
  resumeBoot();
}

function onStartupUpdateInstall() {
  startupUpdateInstallPending.value = true;
}

// checkForUpdateBounded forces a check but never blocks boot longer than `ms`.
// Returns true only when state.available is set within the budget; any
// timeout/error returns false so boot proceeds and the ⚙ badge covers the rest.
async function checkForUpdateBounded(ms: number): Promise<boolean> {
  try {
    const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    await Promise.race([checkUpdate().catch(() => {}), timeout]);
    const st = await getUpdateState();
    return !!st.available;
  } catch {
    return false;
  }
}

let autoStarted = false;
let toastHandle: number | null = null;
// Owns the three transport handles for the session lists: local WS,
// remote WS, and the remote-poll setInterval. Every attach/detach path
// goes through the composable so the WS <-> poll mutex is centralised.
const sessionListStreams = useSessionListStreams();
// Dedup key for refreshRelayConfig: "connected|attachUrl|token". Avoids
// restarting the remote poll / re-setting the endpoint when nothing changed.
let lastRemoteKey = "";

// One-shot off-screen Terminal+FitAddon used as a measure probe. We resize
// its parent div to a target cell size, call FitAddon.proposeDimensions(),
// and use the result to spawn the PTY at the same cols/rows xterm.js would
// pick on the real cell. Goal: avoid the SIGWINCH between fork and first
// prompt that triggers zsh's PROMPT_EOL_MARK ('%') for some prompt themes.
// Setup/teardown + predictCellDims live in lib/cellDimsProbe.ts so this SFC
// stays focused on tab/pane orchestration.

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "tab-" + Math.random().toString(36).slice(2);

const currentTab = computed<Tab | null>(
  () => tabs.value.find((t) => t.id === currentTabId.value) ?? null,
);
const mountedTabIds = reactive(new Set<string>());
watch(currentTabId, (id) => {
  if (id) mountedTabIds.add(id);
}, { immediate: true });
const mountedTabs = computed(() => tabs.value.filter((t) => mountedTabIds.has(t.id)));

// Keep a Ref (not ComputedRef) so it satisfies PluginContextInputs.activePane.
const activePaneRef = ref<Pane | null>(null);
const taskSidebarRef = ref<InstanceType<typeof TaskSidebar> | null>(null);
const selectedPane = computed<Pane | null>(() => {
  const tab = currentTab.value;
  return tab?.panes[tab.activePaneIdx] ?? null;
});
watch(selectedPane, (pane) => {
  activePaneRef.value = pane;
}, { immediate: true });

if ($platform.voice) {
  useVoiceAnnouncements({
    voice: $platform.voice,
    sessions: sessions.all,
    activeSessionId: computed(() => selectedPane.value?.sessionId ?? null),
    events: $platform.events,
  });
}

useActiveSessionSeen({
  activeSessionId: computed(() => selectedPane.value?.sessionId ?? null),
  sessions: sessions.all,
  markSeen: (sessionId) => onMarkSeen({ ids: [sessionId] }),
});

// Drive the OS window title from the active tab's AI session OSC title.
// claude / codex prefix their OSC title with status glyphs (● / ✻) already,
// so we don't add our own — that would double-prefix. Falls back to "AT
// Term" for non-AI tabs and for AI tabs whose OSC title hasn't arrived
// yet. Active session is resolved through the same findSessionInfo path
// the TabBar uses (Tab itself only stores sessionId, not SessionInfo).
const currentActiveSession = computed<SessionInfo | null>(() => {
  const t = currentTab.value;
  if (!t) return null;
  const pane = t.panes[t.activePaneIdx];
  if (!pane?.sessionId) return pane?.lastSeenInfo ?? null;
  return findSessionInfo(pane.sessionId, pane.remote) ?? pane.lastSeenInfo ?? null;
});
watch(
  () => {
    const s = currentActiveSession.value;
    return [s?.type, s?.title] as const;
  },
  ([type, title]) => {
    const next = (type === 'ai' && title) ? title : 'AT Term';
    $platform.system.windowSetTitle?.(next).catch(() => { /* non-desktop platforms */ });
  },
  { immediate: true },
);

// Task state of the active session, surfaced to TitleBar so it can render a
// running indicator (green line at the bottom of the titlebar) when the
// foreground session has work in flight. Returns null when no session/state.
const currentTaskStateForBar = computed(() => currentActiveSession.value?.task_state ?? null);

// In-window title shown in TitleBar's center area. Mirrors the TabBar's
// per-tab title (AI OSC title for ai sessions, cwd basename otherwise) so
// users have a persistent label of the active session even when the tab
// row is scrolled.
const currentTitleForBar = computed<string>(() => {
  const s = currentActiveSession.value;
  if (!s) return '';
  if (s.type === 'ai' && s.title) return s.title;
  if (s.cwd) {
    const stripped = s.cwd.replace(/\/+$/, '');
    if (stripped === '') return '/';
    const base = stripped.split('/').pop();
    if (base) return base;
  }
  const first = (s.command || '').split(/\s+/)[0] || '';
  return first.split('/').pop() || first;
});

// Each TerminalView registers a driver-side input sender keyed by sessionId.
// Plugins (Quick Input) route their send() through this map so input rides
// the existing driver SessionConnection — a freshly attached connection
// would be a viewer and the relay would drop its IN frames.
const pluginInputSenders = new Map<string, (text: string) => void>();
provide("atterm:pluginInputSenders", pluginInputSenders);

// Snippet batch-run needs both the existing driver-side sender and its live
// writability. Keeping this separate from the plugin fallback prevents a
// viewer attachment from looking runnable while the relay drops its input.
const snippetSessionTargets = reactive(new Map()) as SnippetSessionTargetRegistry;
provide("atterm:snippetSessionTargets", snippetSessionTargets);

// TerminalView owns these connections. Plugins must reuse an entry instead of
// opening another /client attachment for the active session.
const pluginSessionConnections = reactive(new Map<string, SessionFSConnection>()) as Map<string, SessionFSConnection>;
provide("atterm:pluginSessionConnections", pluginSessionConnections);

const pluginContext = createPluginContext({
  activePane: activePaneRef,
  endpointForPane: endpointFor,
  sessionInfoForPane: paneSessionInfo,
  sessionConnectionForPane: (pane) =>
    pane.sessionId ? pluginSessionConnections.get(pane.sessionId) ?? null : null,
  sendToSession: (sessionId, endpoint, text) => {
    const sender = pluginInputSenders.get(sessionId);
    if (sender) {
      sender(text);
      return;
    }
    // Fallback for sessions without a mounted TerminalView. Will likely be
    // a viewer-only connection; relay may drop the IN, but it's better than
    // no attempt.
    sendInputToSession(endpoint, sessionId, text);
  },
  showToast,
  terminalThemeId: currentTerminalThemeID,
});
provide("atterm:pluginContext", pluginContext);

// Sessions visible across all current tabs (drives local sweep + remote-discover panel).
const allUsedSessionIds = computed(() => {
  const s = new Set<string>();
  for (const t of tabs.value) for (const p of t.panes) if (p.sessionId) s.add(p.sessionId);
  return s;
});
const openSessionIds = computed(() => Array.from(allUsedSessionIds.value));

const {
  panelWidth,
  panelCollapsed,
  panelMounted,
  togglePanel,
  onPanelResizeDown,
  rightPanelHasPlugin,
  fileExplorerTheme,
} = usePluginPanel({
  terminalThemeId: currentTerminalThemeID,
  activeSessionId: pluginContext.activeSessionId,
  activeIsRemote: pluginContext.activeIsRemote,
  openSessionIds: allUsedSessionIds,
});

function endpointFor(pane: Pane): Endpoint | null {
  if (pane.peerDirect) return null;
  return pane.remote ? remoteEndpoint.value : localEndpoint.value;
}

function isPeerSession(sessionId: string): boolean {
  return (
    peerRawList.value.some((session) => session.id === sessionId) &&
    !remoteRawList.value.some((session) => session.id === sessionId)
  );
}

function paneSessionInfo(pane: Pane): SessionInfo | null {
  if (!pane.sessionId) return null;
  return findSessionInfo(pane.sessionId, pane.remote) ?? null;
}

function showToast(msg: string) {
  toast.value = msg;
  if (toastHandle !== null) window.clearTimeout(toastHandle);
  toastHandle = window.setTimeout(() => {
    toast.value = "";
    toastHandle = null;
  }, 2000);
}

// snapshotKnownSessions captures id → SessionInfo for everything we currently
// know about. Used before applying a new local session list so
// sweepMissingSessions can stash the last-known info on a pane right before
// nulling its sessionId, keeping the tab label meaningful after a local PTY
// exits or disappears.
function snapshotKnownSessions(): Map<string, SessionInfo> {
  const m = new Map<string, SessionInfo>();
  for (const s of localList.value) m.set(s.id, s);
  for (const s of remoteList.value) m.set(s.id, s);
  return m;
}

function sweepMissingSessions(snapshot?: Map<string, SessionInfo>) {
  const localIds = new Set(localList.value.map((s) => s.id));
  // Tabs where a local session just disappeared this sweep — candidates for
  // auto-close once we confirm they hold no other live session.
  const clearedTabIds: string[] = [];
  for (const t of tabs.value) {
    let clearedHere = false;
    for (let i = 0; i < t.panes.length; i++) {
      const p = t.panes[i];
      if (!p.sessionId) continue;
      if (p.remote) continue;
      if (!localIds.has(p.sessionId)) {
        // Stash the SessionInfo we had a moment ago so the TabBar can still
        // show a useful title. Fall back to whatever the pane already cached
        // (covers the case where two consecutive sweeps fire before the host
        // comes back).
        const lastSeenInfo = snapshot?.get(p.sessionId) ?? p.lastSeenInfo;
        t.panes[i] = { sessionId: null, remote: p.remote, peerDirect: p.peerDirect, lastSeenInfo };
        clearedHere = true;
      }
    }
    if (clearedHere) clearedTabIds.push(t.id);
  }

  // Auto-close on exit: a terminal (local shell or SSH) that exited leaves its
  // pane empty above. If that leaves a tab with no live session in ANY pane
  // (local or remote), close the whole tab instead of stranding an empty
  // "[empty pane]" placeholder. Only tabs that just lost a session this sweep
  // are considered, so freshly-opened empty tabs and mid-restore tabs are not
  // swept away.
  for (const tabId of tabsToAutoCloseOnExit(tabs.value, localIds, clearedTabIds)) {
    closeTab(tabId);
  }
}

function refreshVisibleRemoteSessions() {
  const localIds = new Set(localList.value.map((s) => s.id));
  remoteList.value = mergeVisibleRemoteSessions(remoteRawList.value, peerRawList.value)
    .filter((session) => !localIds.has(session.id));
}

function applyLocalSessions(sessions: SessionInfo[]) {
  const snap = snapshotKnownSessions();
  // Merge instead of overwrite so an early/stale LIST_RESP frame (e.g. the
  // first frame after executeRestore spawns N sessions but Go has only
  // broadcast the first one) doesn't drop seeded sessions that the sweep
  // would then null. mergeLocalSessions also drains pendingLocalIds for
  // ids Go has now confirmed.
  const merged = mergeLocalSessions(
    seenReceiptOverlay.apply(sessions),
    localList.value,
    pendingLocalIds,
  );
  localList.value = merged.localList;
  pendingLocalIds.clear();
  for (const id of merged.pending) pendingLocalIds.add(id);
  for (const session of sessions) confirmStaleSSHSession(session.id);
  refreshVisibleRemoteSessions();
  sweepMissingSessions(snap);
  if (status.value !== "ready") status.value = "ready";
}

function applyRemoteSessions(sessions: SessionInfo[]) {
  remoteRawList.value = seenReceiptOverlay.apply(sessions);
  refreshVisibleRemoteSessions();
  pruneMissingRemoteTabs();
}

function pruneMissingRemoteTabs() {
  const pruned = pruneStaleRemoteTabs({
    tabs: tabs.value,
    remoteSessions: remoteList.value,
    missingSince: remoteMissingSince,
    nowMs: Date.now(),
    graceMs: REMOTE_STALE_TAB_GRACE_MS,
  });
  if (pruned.removedTabIds.length > 0) {
    tabs.value = pruned.tabs;
    if (currentTabId.value && pruned.removedTabIds.includes(currentTabId.value)) {
      if (tabs.value.length > 0) gotoTab(tabs.value[0].id);
      else location.hash = "";
    }
  }
}

function connectLocalSessionList(endpoint: Endpoint) {
  sessionListStreams.attachLocal(endpoint, {
    onSessions: applyLocalSessions,
    onStatus: (s) => {
      if (s === "error") status.value = "error";
    },
  });
}

function onRemotePrefsChanged() {
  $platform.events.emit("prefs:remote-changed", undefined);
}

function connectRemoteSessionListWS(endpoint: Endpoint) {
  sessionListStreams.attachRemoteWS(endpoint, {
    onSessions: applyRemoteSessions,
    onPrefsChanged: onRemotePrefsChanged,
    onStatus: (s) => {
      if (s === "error") status.value = "error";
    },
  });
}

async function pollRemoteSessions() {
  try {
    applyRemoteSessions(await listRemoteSessions());
  } catch (e) {
    // Transient relay/network error — keep the last known list rather than
    // flashing it empty on a single failed poll. DEBUG because this fires on
    // every poll while a link is flaky.
    logDebug("app", "remote session poll failed; keeping last list", { error: errText(e) });
  }
}

async function pollPeerSessions() {
  if (peerPollBusy || !$platform.peer?.listSessions) return;
  peerPollBusy = true;
  try {
    const sessions = await $platform.peer.listSessions();
    peerRawList.value = sessions
      .map((session) => {
        const raw = session as unknown as SessionInfo & { session_id?: string };
        return { ...raw, id: raw.id ?? raw.session_id ?? "", peer_direct: true };
      })
      .filter((session) => session.id !== "");
    refreshVisibleRemoteSessions();
    pruneMissingRemoteTabs();
  } catch (e) {
    logDebug("rendezvous", "Peer session discovery failed; keeping last list", { error: errText(e) });
  } finally {
    peerPollBusy = false;
  }
}

function startPeerSessionPoll() {
  if (!$platform.peer?.listSessions || peerPollHandle !== null) return;
  void pollPeerSessions();
  peerPollHandle = window.setInterval(() => {
    void pollPeerSessions();
  }, 3000);
}

// HTTP fallback for non-Wails clients when the `/client-sessions` WS cannot
// be established. Skips the Wails-specific listRemoteSessions() and hits the
// platform bridge's HTTP `/api/sessions` directly. The web
// platform returns RemoteSession[] with `session_id` alias, but the raw
// SessionInfo `id` field is preserved from /api/sessions — remap it so
// applyRemoteSessions (which reads `.id`) sees a consistent shape.
async function pollRemoteSessionsViaPlatform() {
  const rs = await $platform.sessions.listRemoteSessions();
  // The web platform bridge (desktop/frontend/src/platform/web.ts) preserves
  // the original `id` field from /api/sessions and adds a `session_id`
  // alias for the RemoteSession shape. Recover the SessionInfo view by
  // aliasing session_id back to id (harmless when both are already
  // present).
  const asSessionInfo: SessionInfo[] = rs.map((s) => {
    const raw = s as unknown as SessionInfo & { session_id?: string };
    return { ...raw, id: raw.id ?? raw.session_id ?? "" };
  });
  applyRemoteSessions(asSessionInfo);
}

async function refreshPlatformRelayState(): Promise<boolean> {
  let relayCfg: RelayConfig | null;
  try {
    relayCfg = await $platform.relay.load();
  } catch (error) {
    remoteConnectionReason.value = "unavailable";
    throw error;
  }
  remoteConnectionReason.value = relayCfg?.token ? "connecting" : "signed-out";
  const endpoint = relayCfg ? buildWebRemoteEndpoint(relayCfg) : null;
  remoteEndpoint.value = endpoint;
  directSignalEndpoint.value = endpoint;
  if (!endpoint) {
    sessionListStreams.stopRemote();
    remoteRawList.value = [];
    refreshVisibleRemoteSessions();
    return false;
  }
  connectRemoteSessionListWS(endpoint);
  return true;
}

function startPlatformRemotePoll(): void {
  if (sessionListStreams.isRemoteWSAttached()) return;
  sessionListStreams.startRemotePoll(pollRemoteSessionsViaPlatform, 3000);
}

// connectRemoteSessionList (re)starts the remote-session list stream and sets the
// attach and signaling endpoints. Three independent concerns:
//   - The LIST is read through /client-sessions via the Go loopback proxy when
//     available, with App.ListRemoteSessions polling as fallback.
//   - The ATTACH endpoint is the Go loopback proxy (remoteProxy). When it's
//     unavailable the list still shows; you just can't open a remote pane.
//   - The direct signaling endpoint is the public home Relay. It never points
//     at remoteProxy because the broker must see both WebRTC peers.
function connectRemoteSessionList(
  relayConnected: boolean,
  attachEndpoint: Endpoint | null,
  signalEndpoint: Endpoint | null,
) {
  sessionListStreams.stopRemote();
  remoteRawList.value = [];
  refreshVisibleRemoteSessions();
  remoteMissingSince.clear();
  remoteEndpoint.value = attachEndpoint;
  directSignalEndpoint.value = signalEndpoint;
  if (!relayConnected) return;
  if (attachEndpoint) {
    connectRemoteSessionListWS(attachEndpoint);
    return;
  }
  void pollRemoteSessions();
  sessionListStreams.startRemotePoll(pollRemoteSessions, 2000);
}

async function refreshRelayConfig() {
  let cfg: {
    url: string;
    token: string;
    connected: boolean;
    paused?: boolean;
    remote_proxy_url?: string;
    remote_http_proxy_url?: string;
    home_instance_url?: string;
  } = {
    url: "",
    token: "",
    connected: false,
  };
  try {
    cfg = await getRelayConfig();
  } catch (e) {
    logDebug("app", "getRelayConfig failed; keeping last known", { error: errText(e) });
    remoteConnectionReason.value = "unavailable";
    return;
  }
  remoteConnectionReason.value = resolveRemoteConnectionReason(cfg);
  // Point apiFetch's baseURL at the Go loopback HTTP proxy (remote_http_proxy_url
  // + "/relay-http") so REST calls (admin/api, api/push, ...) tunnel through Go.
  // The desktop build otherwise has no relay baseURL in localStorage at all, so
  // those requests resolve to the wails:// origin and never reach the relay. The
  // proxy injects the real Bearer token Go-side; the token stored here only has
  // to be truthy so apiFetch treats the session as authenticated.
  const httpProxy = cfg.remote_http_proxy_url ?? "";
  if (cfg.token && httpProxy) {
    saveRelayConfig({
      baseURL: httpProxy + "/relay-http",
      sessionToken: cfg.token,
      expiresAt: null,
      allowInsecure: false,
    });
  } else {
    clearRelayConfig();
  }
  // Attach remote sessions through the Go loopback proxy (remote_proxy_url),
  // not the relay URL directly: the WebView can't TLS-dial the relay on some
  // networks. The token still authenticates the proxied /client stream. List
  // polling is gated only on the relay being connected, independent of the
  // proxy.
  const relayConnected = !!(cfg.connected && cfg.url);
  const proxyUrl = cfg.remote_proxy_url ?? "";
  const attachEndpoint: Endpoint | null = relayConnected && proxyUrl
    ? { url: proxyUrl, session_token: cfg.token }
    : null;
  const signalEndpoint = relayConnected
    ? buildRelayWebSocketEndpoint(cfg.home_instance_url || cfg.url, cfg.token)
    : null;
  const key = `${relayConnected}|${attachEndpoint?.url ?? ""}|${attachEndpoint?.session_token ?? ""}|${signalEndpoint?.url ?? ""}|${signalEndpoint?.session_token ?? ""}`;
  if (key === lastRemoteKey) return;
  lastRemoteKey = key;
  connectRemoteSessionList(relayConnected, attachEndpoint, signalEndpoint);
}

function refreshDesktopRelayConfig() {
  if (caps.wailsBindings) {
    void refreshRelayConfig();
  }
}

function onRelayConfigChanged() {
  refreshDesktopRelayConfig();
  void refreshRelayIdentity();
}

function onSettingsClose() {
  showSettings.value = false;
  settingsInitialTab.value = undefined;
  refreshDesktopRelayConfig();
}

// buildWebRemoteEndpoint adapts the RelayConfig the web platform bridge
// returns (platform/web.ts relay.load) into the ws(s) Endpoint that
// SessionConnection dials directly. Unlike desktop's connectRemoteSessionList,
// there is no Go loopback proxy on web — the browser attaches straight to
// the relay. `cfg.url` (RelayConfig.baseURL) is normally empty for the common
// case of the web app being served by the relay itself (same-origin login):
// apiFetch treats an empty baseURL as "relative to location.origin" (see
// web/src/shared/api/client.ts), so mirror that here by falling back to the
// current page's origin with http(s) mapped to ws(s). A non-empty cfg.url
// (cross-origin pairing case) is converted the same way. homeInstanceURL
// takes priority when set (multi-instance realm routing), matching
// web/src/shared/ws/client-conn.ts's wsUrl() precedence.
function buildWebRemoteEndpoint(cfg: RelayConfig): Endpoint | null {
  if (!cfg.token) return null;
  const httpBase = cfg.homeInstanceURL || cfg.url;
  if (!httpBase) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return { url: `${proto}//${location.host}`, session_token: cfg.token };
  }
  return buildRelayWebSocketEndpoint(httpBase, cfg.token);
}

async function refreshTerminalTheme() {
  const themeID = await getTerminalThemePreference();
  currentTerminalThemeID.value = getTerminalTheme(themeID).id;
}

function onTerminalThemeChanged(themeID: string) {
  currentTerminalThemeID.value = getTerminalTheme(themeID).id;
}

async function onToolbarThemeChanged(themeID: string) {
  const previous = currentTerminalThemeID.value;
  const next = getTerminalTheme(themeID).id;
  if (next === previous) return;
  currentTerminalThemeID.value = next;
  try {
    if (caps.wailsBindings) await setTerminalThemePreference(next);
  } catch (e) {
    currentTerminalThemeID.value = previous;
    const message = errText(e);
    logError("theme", "toolbar theme persist failed", { error: message });
    showToast(message);
  }
}

// One Promise.all mirrors SettingsTerminalAppearance.vue's own onMounted load
// so the two never observe different Go-side values at boot.
async function refreshTerminalAppearance() {
  const [fontHead, fontSize, lineHeight, cursorStyle, cursorBlink, scrollback] = await Promise.all([
    getTerminalFontHead(),
    getTerminalFontSize(),
    getTerminalLineHeight(),
    getTerminalCursorStyle(),
    getTerminalCursorBlink(),
    getTerminalScrollback(),
  ]);
  terminalAppearance.value = {
    fontHead,
    fontSize,
    lineHeight,
    cursorStyle,
    cursorBlink,
    scrollback,
  };
}

// SettingsGeneral (via SettingsDialog) re-sends all six values on every
// change (not just the one field the user touched) — see
// SettingsTerminalAppearance.vue's emitAppearanceChanged — so replacing the
// ref wholesale here is correct rather than a partial patch.
function onAppearanceChanged(appearance: TerminalAppearance) {
  terminalAppearance.value = appearance;
}

// Keep the keyboard shortcuts in the same range as SettingsTerminalAppearance.
// Update the reactive appearance first so every mounted pane follows the
// shortcut immediately; persist on desktop builds, while web/mobile wrappers
// without the Wails preference API still get the local visual change.
function adjustFontSize(delta: number) {
  const previous = terminalAppearance.value.fontSize;
  const next = Math.max(8, Math.min(32, previous + delta));
  if (next === previous) return;
  terminalAppearance.value = { ...terminalAppearance.value, fontSize: next };
  if (!caps.wailsBindings) return;
  void setTerminalFontSize(next).catch(() => {
    terminalAppearance.value = { ...terminalAppearance.value, fontSize: previous };
  });
}

function onIncreaseFontSize() {
  adjustFontSize(1);
}

function onDecreaseFontSize() {
  adjustFontSize(-1);
}

function onDirectConnectionChanged(enabled: boolean) {
  preferDirectConnection.value = enabled;
}

function onCommandNotifyThresholdChanged(seconds: number) {
  commandNotifyThresholdSec.value = seconds;
}

function parseHash(): string | null {
  const m = location.hash.match(/^#\/t\/([\w-]+)$/);
  return m ? m[1] : null;
}
function syncRoute() {
  const id = parseHash();
  if (id && tabs.value.some((t) => t.id === id)) currentTabId.value = id;
}
function gotoTab(id: string) {
  currentTabId.value = id;
  if (location.hash !== "#/t/" + id) {
    location.hash = "#/t/" + id;
  }
  // A terminal tab is one of the three mutually exclusive top-level views.
  mainView.value = "terminal";
}

function onTabReorder(fromId: string, targetId: string, position: "before" | "after") {
  tabs.value = applyTabReorder(tabs.value, fromId, targetId, position);
}

function findSessionInfo(sid: string, remote: boolean): SessionInfo | undefined {
  return (remote ? remoteList.value : localList.value).find((s) => s.id === sid);
}

function activeLocalPaneCwd(tab: Tab): string {
  const pane = tab.panes[tab.activePaneIdx];
  if (!pane?.sessionId || pane.remote) return "";
  return findSessionInfo(pane.sessionId, false)?.cwd ?? "";
}

async function spawnLocalShell(
  cwd: string,
  dims: { cols: number; rows: number },
): Promise<string> {
  const shells = await listShells();
  if (shells.length === 0) throw new Error(i18nT("app.noShellsFound"));
  const resp = await newSession({
    command: shells[0],
    cwd,
    cols: dims.cols,
    rows: dims.rows,
  });
  // Reflect immediately so PaneGrid finds the endpoint without poll lag.
  // pendingLocalIds keeps this seed alive across an early/stale LIST_RESP
  // frame from Go (see mergeLocalSessions).
  pendingLocalIds.add(resp.session_id);
  localList.value = [
    ...localList.value,
    {
      id: resp.session_id,
      command: shells[0],
      cwd: cwd || "",
      title: shells[0],
      cols: dims.cols,
      rows: dims.rows,
      started_at: Math.floor(Date.now() / 1000),
      host_id: localHostID.value,
    },
  ];
  return resp.session_id;
}

async function startNewTab() {
  if (starting.value) return;
  starting.value = true;
  errorMsg.value = "";
  try {
    const spawnCwd = currentTab.value ? activeLocalPaneCwd(currentTab.value) : "";
    const sid = await spawnLocalShell(spawnCwd, predictCellDims("single"));
    const id = newId();
    tabs.value.push({
      id,
      layout: "single",
      panes: [{ sessionId: sid, remote: false }],
      activePaneIdx: 0,
      colRatio: RATIO_DEFAULT,
      rowRatio: RATIO_DEFAULT,
    });
    gotoTab(id);
  } catch (e: any) {
    status.value = "error";
    errorMsg.value = e?.message ?? String(e);
  } finally {
    starting.value = false;
  }
}

function openPendingSshTab(source: SSHConnectionSource) {
  const attemptId = sshAttempts.start(source);
  const id = newId();
  tabs.value.push({
    id,
    layout: "single",
    panes: [{
      sessionId: null,
      remote: false,
      pendingSSH: { attemptId, label: source.label },
    }],
    activePaneIdx: 0,
    colRatio: RATIO_DEFAULT,
    rowRatio: RATIO_DEFAULT,
  });
  showSshDialog.value = false;
  showSshHosts.value = false;
  sshHostEditID.value = "";
  sshDialogDraft.value = undefined;
  gotoTab(id);
}

function onSavedSshConnect(intent: { hostId: string; label: string; targetHopName: string; endpoint: string }) {
  openPendingSshTab({ kind: "saved", ...intent });
}

function onAdHocSshConnect(request: SSHConnectReq) {
  const host = request.host.trim();
  const user = request.user.trim();
  const port = request.port?.trim() || "22";
  openPendingSshTab({
    kind: "adhoc",
    request,
    label: user ? `${user}@${host}` : host,
    targetHopName: host,
    endpoint: `${host}:${port}`,
  });
}

function completeSshAttempt(attemptId: string, sessionId: string) {
  for (const tab of tabs.value) {
    const paneIdx = tab.panes.findIndex((pane) => pane.pendingSSH?.attemptId === attemptId);
    if (paneIdx < 0) continue;

    const label = tab.panes[paneIdx].pendingSSH?.label || "ssh";
    pendingLocalIds.add(sessionId);
    if (!localList.value.some((session) => session.id === sessionId)) {
      const dims = predictCellDims(tab.layout);
      localList.value = [
        ...localList.value,
        {
          id: sessionId,
          command: "ssh",
          cwd: "",
          title: label,
          cols: dims.cols,
          rows: dims.rows,
          started_at: Math.floor(Date.now() / 1000),
          host_id: localHostID.value,
        },
      ];
    }
    tab.panes[paneIdx] = { sessionId, remote: false };
    return;
  }

  // The backend completed after its pane disappeared through a path the
  // controller could not observe. Never leave that adopted SSH session alive
  // or let a later LIST_RESP resurrect it in the sidebar.
  void closeStaleSSHSession(sessionId).catch(() => undefined);
}

function pendingSshPaneLocation(attemptId: string): { tab: Tab; paneIdx: number } | null {
  for (const tab of tabs.value) {
    const paneIdx = tab.panes.findIndex((pane) => pane.pendingSSH?.attemptId === attemptId);
    if (paneIdx >= 0) return { tab, paneIdx };
  }
  return null;
}

function cancelSshAttempt(attemptId: string) {
  const location = pendingSshPaneLocation(attemptId);
  if (!location) {
    sshAttempts.cancel(attemptId);
    return;
  }
  closePaneAt(location.tab, location.paneIdx);
}

function editSshAttempt(attemptId: string) {
  const draft = sshAttempts.takeAdHocDraft(attemptId);
  const savedHostID = sshAttempts.savedHostId(attemptId);
  const location = pendingSshPaneLocation(attemptId);
  if (location) closePaneAt(location.tab, location.paneIdx, { detachOnly: true });
  else sshAttempts.cancel(attemptId);

  if (draft) {
    sshDialogDraft.value = draft;
    showSshDialog.value = true;
  } else if (savedHostID) {
    openSshHostEditor(savedHostID);
  }
}

async function onSplit(dir: SplitDir) {
  const t = currentTab.value;
  if (!t) return;
  const spawnCwd = activeLocalPaneCwd(t);

  const result = transitionLayout(t.layout, t.panes, t.activePaneIdx, dir, t.colRatio, t.rowRatio);
  if (result.noop) {
    showToast(i18nT("app.paneFull"));
    return;
  }

  t.layout = result.layout;
  t.panes = result.panes;
  t.activePaneIdx = result.activePaneIdx;
  t.colRatio = result.colRatio;
  t.rowRatio = result.rowRatio;

  // New shell inherits the active local pane's cwd when known; empty cwd
  // still lets the Go side fall back to HOME for remote/empty/unknown panes.
  // Cols/rows are predicted via the FitAddon probe so the PTY is born at
  // the same dimensions xterm.js will land on after fit(); without this
  // there's a SIGWINCH between fork and first prompt that some zsh themes
  // turn into a stray PROMPT_EOL_MARK ('%').
  try {
    const sid = await spawnLocalShell(spawnCwd, predictCellDims(result.layout));
    t.panes[result.newPaneIdx] = { sessionId: sid, remote: false };
  } catch (e: any) {
    showToast(i18nT("app.splitFailed", { message: e?.message ?? String(e) }));
  }
}

async function onClosePane() {
  const t = currentTab.value;
  if (!t) return;
  requestClosePane(t, t.activePaneIdx);
}

function requestClosePane(t: Tab, idx: number) {
  const target = t.panes[idx];
  const risky = target ? riskyCloseCandidatesForPanes([target]) : [];
  if (risky.length > 0) {
    openCloseSessionConfirm(risky, () => closePaneAt(t, idx));
    return;
  }
  closePaneAt(t, idx);
}

type CloseTabOptions = {
  detachOnly?: boolean;
  startReplacement?: boolean;
};

function closePaneAt(t: Tab, idx: number, opts?: CloseTabOptions) {
  const target = t.panes[idx];
  if (target?.pendingSSH) sshAttempts.cancel(target.pendingSSH.attemptId);
  // In single layout closePane() keeps the pane's sessionId and returns
  // closeTab:true; let closeTab() below handle the local kill so we don't
  // duplicate the RPC or the optimistic localList drop.
  const cascadeToCloseTab = t.layout === "single";
  if (!cascadeToCloseTab && target?.sessionId && !target.remote && !opts?.detachOnly) {
    optimisticallyDropLocalSession(target.sessionId);
  }
  const r = closePane(t.layout, t.panes, idx, t.colRatio, t.rowRatio);
  t.layout = r.layout;
  t.panes = r.panes;
  t.activePaneIdx = r.activePaneIdx;
  t.colRatio = r.colRatio;
  t.rowRatio = r.rowRatio;
  if (r.closeTab) {
    closeTab(t.id, {
      ...opts,
      startReplacement: !opts?.detachOnly,
    });
  }
}

// Optimistic close for a single local session: drop from pending + localList
// right away, then fire the Go CloseSession RPC in the background. The next
// LIST_RESP will reconcile if anything survived on the Go side.
function optimisticallyDropLocalSession(sid: string) {
  pendingLocalIds.delete(sid);
  const filtered = localList.value.filter((s) => s.id !== sid);
  if (filtered.length !== localList.value.length) {
    localList.value = filtered;
    refreshVisibleRemoteSessions();
  }
  closeSession(sid).catch(() => undefined);
}

function closeTab(id: string, opts?: CloseTabOptions) {
  const plan = computeCloseTabState(tabs.value, localList.value, currentTabId.value, id, opts);
  if (!plan) return;
  const closingTab = tabs.value.find((tab) => tab.id === id);
  for (const pane of closingTab?.panes ?? []) {
    if (pane.pendingSSH) sshAttempts.cancel(pane.pendingSSH.attemptId);
  }
  for (const sid of plan.localIdsToClose) pendingLocalIds.delete(sid);
  // Optimistic UI: drop the tab and its local sessions from the visible state
  // right away so the sidebar and tabbar reflect the intent before the Go
  // CloseSession RPCs (and the follow-up LIST_RESP) round-trip. If a close
  // somehow fails on the Go side, the next LIST_RESP will resurface it —
  // better than sitting on a blocked await for hundreds of ms.
  tabs.value = plan.nextTabs;
  if (plan.nextLocalList !== localList.value) {
    localList.value = plan.nextLocalList;
    refreshVisibleRemoteSessions();
  }
  if (plan.wasCurrent) {
    if (tabs.value.length > 0) gotoTab(tabs.value[0].id);
    else location.hash = "";
  }
  for (const sid of plan.localIdsToClose) {
    closeSession(sid).catch(() => undefined);
  }
  // Keep the desktop terminal usable after an explicit close removes the last
  // tab. Cleanup-driven closes (for an exited PTY) omit startReplacement, and
  // detachOnly moves must stay empty until their destination tab is committed.
  if (opts?.startReplacement && tabs.value.length === 0 && caps.localPty) {
    void startNewTab();
  }
}

function requestCloseTab(id: string) {
  const t = tabs.value.find((tab) => tab.id === id);
  const risky = t ? riskyCloseCandidatesForPanes(t.panes) : [];
  if (risky.length > 0) {
    openCloseSessionConfirm(risky, () => closeTab(id, { startReplacement: true }));
    return;
  }
  closeTab(id, { startReplacement: true });
}

function onFocusPane(dir: "left" | "right" | "up" | "down") {
  const t = currentTab.value;
  if (!t) return;
  const next = focusNeighbor(t.layout, t.activePaneIdx, dir);
  if (next !== null) t.activePaneIdx = next;
}

function onSwitchTab(delta: number) {
  if (tabs.value.length === 0) return;
  const idx = tabs.value.findIndex((t) => t.id === currentTabId.value);
  if (idx === -1) return;
  const next = (idx + delta + tabs.value.length) % tabs.value.length;
  gotoTab(tabs.value[next].id);
}

function onSwitchTabTo(index: number) {
  const tab = tabs.value[index - 1];
  if (tab) gotoTab(tab.id);
}

// `remote` defaults true because the only sessions that reach the create-a-pane
// branch below are ones not currently displayed — and by construction those are
// remote: every local session is put into a pane in the same step that spawns
// it, and every detachOnly caller re-places it immediately. resolvePaneRemote
// is the guard for the day that stops holding, since a local session taking
// this branch would be pointed at the relay endpoint and render empty.
function openRemoteAsTab(sessionId: string, remote = true, peerDirect = isPeerSession(sessionId)) {
  // If any tab already holds a pane for this session, switch to it and
  // focus the EXACT pane — sidebar clicks on a session in a multi-pane
  // tab should land focus on that pane, not on whichever pane was active
  // in the tab before.
  const loc = findPaneLocation(tabs.value, sessionId);
  if (loc) {
    const t = tabs.value.find((tab) => tab.id === loc.tabId);
    if (t && t.activePaneIdx !== loc.paneIdx) {
      t.activePaneIdx = loc.paneIdx;
    }
    gotoTab(loc.tabId);
    return;
  }
  const resolved = resolvePaneRemote(sessionId, localList.value.map((s) => s.id), remote);
  if (resolved.corrected) {
    logWarn("app", "opened a local session through the remote path", { sessionId });
  }
  const id = newId();
  tabs.value.push({
    id,
    layout: "single",
    panes: [{ sessionId, remote: resolved.remote, peerDirect: resolved.remote && peerDirect }],
    activePaneIdx: 0,
    colRatio: RATIO_DEFAULT,
    rowRatio: RATIO_DEFAULT,
  });
  gotoTab(id);
}

function layoutForCount(n: number): LayoutKind | null {
  if (n === 1) return "single";
  if (n === 2) return "vertical";
  if (n === 3 || n === 4) return "grid2x2";
  return null;
}

function paneLocationForSession(id: string): { tabId: string; paneIdx: number } | null {
  return findPaneLocation(tabs.value, id);
}

function tabIndexById(tabId: string): number {
  const i = tabs.value.findIndex((t) => t.id === tabId);
  return i < 0 ? 0 : i + 1; // 1-based for display
}

async function mergeSelectedIntoTab(): Promise<void> {
  const ids = Array.from(sel.selectedIds.value);
  const layout = layoutForCount(ids.length);
  if (!layout) return; // UI already disables merge above 4 selections; belt-and-braces guard.
  // Detach any panes currently holding these ids WITHOUT killing local
  // shells — the sessions are moving into the merged tab, not closing.
  // closePaneAt cascades closeTab() when the last pane leaves a tab.
  for (const id of ids) {
    const loc = findPaneLocation(tabs.value, id);
    if (!loc) continue;
    const t = tabs.value.find((tt) => tt.id === loc.tabId);
    if (!t) continue;
    await closePaneAt(t, loc.paneIdx, { detachOnly: true });
  }
  const capacity = PANE_COUNT[layout];
  const panes: Pane[] = new Array(capacity).fill(null).map((_, i) => (
    i < ids.length
      ? { sessionId: ids[i], remote: true, peerDirect: isPeerSession(ids[i]) }
      : { sessionId: null, remote: false }
  ));
  const newTab: Tab = {
    id: newId(),
    layout,
    panes,
    activePaneIdx: 0,
    colRatio: RATIO_DEFAULT,
    rowRatio: RATIO_DEFAULT,
  };
  tabs.value.push(newTab);
  gotoTab(newTab.id);
  sel.clear();
}

function sessionInfoForOpenId(id: string): RemoteSession | null {
  const remote = isOpenRemoteSession(id);
  const info = findSessionInfo(id, remote) ?? findSessionInfo(id, !remote);
  return info ? adaptSession(info) : null;
}

function closeSelectedOpen(): void {
  const opens = allUsedSessionIds.value;
  const ids = Array.from(sel.selectedIds.value).filter((id) => opens.has(id));
  const risky = ids
    .map(sessionInfoForOpenId)
    .filter((s): s is RemoteSession => !!s && isCloseRiskySession(s));
  if (risky.length > 0) {
    openCloseSessionConfirm(risky, () => performCloseSelectedOpen(ids));
    return;
  }
  void performCloseSelectedOpen(ids);
}

async function performCloseSelectedOpen(ids: string[]): Promise<void> {
  for (const id of ids) {
    const loc = findPaneLocation(tabs.value, id);
    if (!loc) continue;
    const t = tabs.value.find((tt) => tt.id === loc.tabId);
    if (!t) continue;
    await closePaneAt(t, loc.paneIdx);
  }
  sel.clear();
}

function focusSessionFromNotification(data: unknown) {
  const payload = data as { session_id?: unknown; sessionId?: unknown } | null;
  const sessionId =
    typeof payload?.session_id === "string"
      ? payload.session_id
      : typeof payload?.sessionId === "string"
        ? payload.sessionId
        : "";
  if (!sessionId) return;
  const loc = findPaneLocation(tabs.value, sessionId);
  if (!loc) {
    // Widget/notification clicks may target either stream. Preserve the
    // local-vs-remote ownership so a local session is not attached as remote.
    const isRemote = remoteList.value.some((s) => s.id === sessionId)
      || !localList.value.some((s) => s.id === sessionId);
    openRemoteAsTab(sessionId, isRemote);
    void $platform.system.windowUnminimize?.();
    void $platform.system.windowShow?.();
    return;
  }
  const t = tabs.value.find((tab) => tab.id === loc.tabId);
  if (!t) return;
  t.activePaneIdx = loc.paneIdx;
  gotoTab(loc.tabId);
  void $platform.system.windowUnminimize?.();
  void $platform.system.windowShow?.();
}

const tabSummaries = computed(() =>
  tabs.value.map((t) => {
    const active = t.panes[t.activePaneIdx];
    const info = active?.sessionId ? findSessionInfo(active.sessionId, active.remote) ?? null : null;
    // Local sessions can disappear before the tab is closed; surface the
    // stashed lastSeenInfo so the label stays meaningful after the sweep.
    const fallback = !info && active?.lastSeenInfo ? active.lastSeenInfo : null;
    return {
      id: t.id,
      layout: t.layout,
      pendingLabel: active?.pendingSSH?.label,
      activeSession: info ?? fallback,
      activeRemote: !!active?.remote,
      paneCount: t.panes.length,
      disconnected: !info && !!fallback,
    };
  }),
);

// Total known sessions across every host the sidebar aggregates — local +
// remote (relay wins on ID collision, so shared sessions aren't
// double-counted). Matches what the user sees when they scan the host
// groups in the sidebar; the tab count is a separate concept (see
// tabs.length) and does not belong here.
const sessionCount = computed(() => sessions.all.value.length);

const localSessionCount = computed(() => {
  let n = 0;
  for (const t of tabs.value) {
    for (const p of t.panes) {
      if (p.sessionId && !p.remote) n++;
    }
  }
  return n;
});
const remoteSessionCount = computed(() => {
  let n = 0;
  for (const t of tabs.value) {
    for (const p of t.panes) {
      if (p.sessionId && p.remote) n++;
    }
  }
  return n;
});

// Loaded from the dedicated shortcut_bindings preference key (Task 3), not
// the plugin config — replaces the old computed off usePluginConfigStore.
// Kept as a plain ref rather than recomputing anything, since there is no
// longer a shared reactive store to derive from; onBindingsChanged below is
// what keeps it live while Settings is open. Also fed to ShortcutHints (see
// template) so the long-press overlay shows the same bindings the router
// below actually dispatches on, instead of loading its own copy.
const shortcutBindings = ref<Record<string, string>>({});

async function refreshShortcutBindings() {
  shortcutBindings.value = await getShortcutBindings();
}

// SettingsShortcuts (via SettingsDialog) emits the full saved map, mirroring
// onAppearanceChanged below — replacing the ref wholesale keeps the running
// keybinding router (useTerminalShortcuts) in sync with what Settings just
// wrote, without waiting for a remount.
function onBindingsChanged(bindings: Record<string, string>) {
  shortcutBindings.value = bindings;
}

// Bumped on every terminal-search shortcut press. Drilled down to every pane;
// only the focused one reacts (TerminalView checks props.focused).
const terminalSearchSeq = ref(0);

useTerminalShortcuts(
  {
    onSplitVertical: () => onSplit("vertical"),
    onSplitHorizontal: () => onSplit("horizontal"),
    onClosePane,
    onFocusPane,
    onNewTab: () => { if (caps.localPty) startNewTab(); },
    onSwitchTab,
    onSwitchTabTo,
    onToggleTaskSidebar: () => setSidebarCollapsedAndPersist(!sidebarCollapsed.value),
    onFocusSidebarSearch: () => {
      void taskSidebarRef.value?.focusSearch();
    },
    onToggleWindowMaximize: caps.windowControls
      ? () => {
          void $platform.system.windowToggleMaximize?.();
          setMaximized(!isMaximized.value);
        }
      : undefined,
    onTerminalSearch: () => {
      terminalSearchSeq.value++;
    },
    onPromptHistory: () => {
      const request = new Event("atterm:open-prompt-history", { cancelable: true });
      document.dispatchEvent(request);
      return request.defaultPrevented;
    },
    onIncreaseFontSize,
    onDecreaseFontSize,
  },
  { bindings: shortcutBindings },
);

// Persists tab/pane structure (+ AI sid captures) so a crash or unclean exit
// can rebuild the workspace on next launch. cwd/title heartbeat is a
// follow-up; the structural watch covers the v1 use case.
// recovery.json is a Wails/desktop-only concept — the web build already
// persists its workspace via webTabsSnapshot, and has no Go-side bindings for
// SaveRecoverySnapshot to call. Gate construction on caps.wailsBindings so the
// composable's watchers/timers never fire (and never throw) on web.
recovery = caps.wailsBindings
  ? useRecoverySnapshot({
      tabs,
      currentTabId,
      localHostID,
      // Look up both lists — restricting to local would null out the host_id
      // / title / cwd we need to persist for remote panes (so the next launch
      // can re-bind them instead of forking a fresh local shell).
      sessionInfoFor: (sid: string) =>
        findSessionInfo(sid, false) ?? findSessionInfo(sid, true),
    })
  : null;

watch([tabs, currentTabId], () => {
  if (tabs.value.length === 0) return;
  if (currentTabId.value && tabs.value.find((t) => t.id === currentTabId.value)) return;
  gotoTab(tabs.value[0].id);
});

// Web-build workspace persistence: URL hash sync (`#/session/<sid>`),
// debounced tabs → localStorage snapshot, and `hashchange` deep-link
// handling. The composable is a no-op on wails/capacitor (loadSnapshot()
// returns null, watchers/listeners aren't wired) so it remains safe to
// call `tryRestoreOnBoot()` from the shared onMounted below.
const webTabs = useWebTabsSnapshot({
  enabled: !caps.wailsBindings,
  tabs,
  currentTabId,
  currentTab,
  gotoTab,
  openRemoteAsTab,
  newId,
});

onMounted(async () => {
  if (caps.wailsBindings) {
    try {
      sidebarCollapsed.value = await getTaskSidebarCollapsed();
    } catch {
      /* default = expanded (false) */
    }
  }
  quitListenerOff = $platform.events.on('before-close', handleBeforeClose);
  notificationClickListenerOff = $platform.events.on('notification:click', focusSessionFromNotification);
  widgetActivateListenerOff = $platform.events.on('widget:activate', focusSessionFromNotification);
  try {
    const info = await $platform.system.getEnvironment();
    if (info !== null) {
      platform.value = (info.platform ?? "").toLowerCase();
    }
  } catch {
    /* keep default empty; .is-maximized stays off on darwin-bug-side */
  }
  relayAuthErrorListenerOff = $platform.events.on('relay:auth-error', (data) => {
    const d = data as { reason: string };
    authError.value = d?.reason ?? null;
    clearRelayIdentity();
  });
  relayAuthInfoListenerOff = $platform.events.on('relay:auth-info', (data) => {
    const d = data as { user_id?: unknown };
    const userID = typeof d?.user_id === "string" ? d.user_id : "";
    if (!userID) {
      clearRelayIdentity();
      return;
    }
    void refreshRelayIdentity(userID, true);
  });
  $platform.events.on('relay:viewers', (data) => {
    const d = data as { session_id: string; count: number };
    if (d && typeof d.session_id === 'string') {
      viewerCounts[d.session_id] = d.count ?? 0;
    }
  });
  // A remote device changed a synced L1 pref (prefssync/Task 4). Pull success
  // fires the same "prefs:changed" event a local Push does (prefs_watch.go),
  // so reuse the exact functions boot already calls to load these values.
  // refreshShortcutBindings() matters here beyond the Settings panel: this
  // same shortcutBindings ref drives the live useTerminalShortcuts router
  // below, so without this call a remote rebind would sync but never take
  // effect until restart — defeating the point of syncing it at all.
  //
  // This handler MUST stay read-only: it may only re-read from Go and assign
  // refs, never call a set* API or MarkDirty. Writing back here would push
  // the value we just pulled straight back out, and the other device would
  // pull it, write it back, push it again — an infinite ping-pong between
  // machines with no user action driving it. See the prefs-sync-l1 design
  // doc §7.2 (this item's own design doc has no §7.2).
  $platform.events.on('prefs:changed', () => {
    if (!caps.wailsBindings) return;
    void refreshTerminalTheme();
    void refreshTerminalAppearance();
    void refreshShortcutBindings();
  });
  relayAuthRestoredListenerOff = $platform.events.on('relay:auth-restored', () => {
    void refreshRelayIdentity("", true);
    if (caps.wailsBindings) return;
    void (async () => {
      try {
        const ok = await refreshPlatformRelayState();
        if (ok) {
          status.value = "ready";
          startPlatformRemotePoll();
        }
      } catch (e) {
        logWarn("app", "failed to refresh relay state after login", { error: errText(e) });
      }
    })();
  });
  // Fire-and-forget: drives TabBar's admin button + AdminPanel gating only.
  // Not on the critical boot path; auth lifecycle events retry this request
  // after a transient startup failure or relay configuration change.
  void refreshRelayIdentity();
  syncRoute();
  window.addEventListener("hashchange", syncRoute);
  if (caps.wailsBindings) {
    try {
      const fatal = await getStartupError();
      if (fatal?.fatal) {
        startupFatal.value = fatal;
        status.value = "error";
        errorMsg.value = fatal.message;
        return;
      }
    } catch (e) {
      logWarn("app", "failed to load startup fatal state", { error: errText(e) });
    }
  }
  // Set up the size-prediction probe before anything spawns a PTY — the
  // probe must be ready by the time auto-startNewTab fires.
  await setupMeasureProbe();
  try {
    preferDirectConnection.value = await $platform.directConnection.load();
  } catch (e) {
    preferDirectConnection.value = false;
    logWarn("direct", "failed to load direct connection preference", { error: errText(e) });
  }
  try {
    pauseRemoteSubscriptionsInBackground.value = await $platform.backgroundSubscriptions?.load() ?? false;
  } catch (e) {
    logWarn("app", "failed to load background subscription preference", { error: errText(e) });
  }
  if (caps.wailsBindings) {
    try {
      commandNotifyThresholdSec.value = await getCommandNotifyThresholdSeconds();
    } catch (e) {
      logWarn("app", "failed to load command-notify threshold", { error: errText(e) });
    }
  }
  // Track which boot step is running so a thrown error pins down the call
  // site for the user (and the logs) — without this, the catch below collapses
  // five independent calls into one opaque "<DOMException msg>" in the title
  // bar with no way to tell which one fired.
  let bootStage = "";
  let recoverySnap: RecoverySnapshot = {
    version: 1,
    host_id: "",
    clean_shutdown: false,
    saved_at_unix: 0,
    tabs: [],
  };
  let recoveryEnabled = true;
  // The Wails-only boot chain: every call below reaches into window.go.main.App
  // via lib/api's `bindings()`, which throws "Wails bindings not ready" on the
  // web build. Gate the whole block on `caps.wailsBindings`; the web branch
  // below runs an equivalent bootstrap via the platform bridge.
  if (caps.wailsBindings) {
    try {
      bootStage = "refreshTerminalTheme";
      await refreshTerminalTheme();
      bootStage = "refreshTerminalAppearance";
      await refreshTerminalAppearance();
      bootStage = "refreshShortcutBindings";
      await refreshShortcutBindings();
      bootStage = "getEndpoint";
      localEndpoint.value = await getEndpoint();
      bootStage = "getHostInfo";
      const info = await getHostInfo();
      localHostID.value = info.host_id;
      localHost.value = info.host;
      bootStage = "loadRecoverySnapshot";
      recoverySnap = await loadRecoverySnapshot();
      recovery?.seedAIFromSnapshot(recoverySnap);
      recoveryEnabled = await getRecoveryDialogEnabled();
      bootStage = "connectLocalSessionList";
      connectLocalSessionList(localEndpoint.value);
      bootStage = "refreshRelayConfig";
      await refreshRelayConfig();
    } catch (e: any) {
      const name = e?.name ?? "Error";
      const msg = e?.message ?? String(e);
      logError("boot", `step "${bootStage}" failed`, {
        name,
        message: msg,
        stack: e?.stack,
      });
      status.value = "error";
      errorMsg.value = `${bootStage}: ${name}: ${msg}` || i18nT("app.wailsBindingsUnavailable");
      return;
    }
  } else {
    // Web boot: no local PTY, no Wails uplink. The session list is served
    // by the relay's HTTP API (via platform.sessions.listRemoteSessions),
    // polled every 3s (rarer than desktop's 2s WS-backed poll — no
    // subscribe channel here, so lower is wasted bandwidth). Marks status
    // ready as soon as the first poll returns so the UI leaves the
    // "loading" splash even when the list is empty.
    try {
      bootStage = "loadRelayConfig";
      const hasRelayConfig = await refreshPlatformRelayState();
      if (!hasRelayConfig && !caps.localPty) {
        openSettingsAccount();
      }
      status.value = "ready";
      if (hasRelayConfig) startPlatformRemotePoll();
    } catch (e: any) {
      const name = e?.name ?? "Error";
      const msg = e?.message ?? String(e);
      logError("boot", `web: step "${bootStage}" failed`, {
        name,
        message: msg,
        stack: e?.stack,
      });
      // Non-fatal: leave status=loading but log; user can retry via reload.
      // The session-list refresh interval is still installed below so a
      // transient error clears itself.
      sessionListStreams.startRemotePoll(pollRemoteSessionsViaPlatform, 3000);
    }
  }

  if (caps.wailsBindings) startPeerSessionPoll();

  // Auto-update poll: every 5s pull state.available || ready and toggle the
  // ⚙ badge dot. Lower frequency than session poll because update state
  // changes are rare (boot check + 24h ticker). Wails-only — on web/capacitor
  // there is no bundled auto-updater, and calling this every 5s only pollutes
  // the console with rejected promises.
  if (caps.wailsBindings) {
    updatePollHandle = window.setInterval(async () => {
      try {
        const st: UpdateState = await getUpdateState();
        updateBadge.value = !!(st.available || st.ready);
      } catch {
        /* ignore — never block UI on updater failures */
      }
    }, 5000);
  }

  // Auto-start guarded by try/catch: a stray throw here (e.g. a Wails-side
  // shape regression making `recoverySnap.tabs` null) used to escape onMounted
  // and leave the app stuck on the "starting first session" message with no
  // surfaced error. Funnel any failure to errorMsg so the TitleBar shows it
  // instead of failing silently.
  try {
    if (!autoStarted && tabs.value.length === 0) {
      autoStarted = true;
      // Web-only path: per-window localStorage snapshot takes priority over
      // the server-side recovery snapshot below, followed by `#/session/<sid>`
      // deep link. `tryRestoreOnBoot()` returns true when either handled it;
      // both are no-ops on desktop/capacitor, so we fall straight through to
      // the recovery / auto-start branch there.
      if (!webTabs.tryRestoreOnBoot()) {
        // Snapshot the boot-local recovery decision so resumeBoot() (and the
        // dialog's dismiss handler) can reach it after an async gate.
        bootRecoverySnap.value = recoverySnap;
        bootRecoveryEnabled.value = recoveryEnabled;

        // Startup update gate (Wails only, and only if auto-check is on). If an
        // update is available within the time budget, show the dialog and defer
        // resumeBoot() until dismiss. Otherwise fall straight through.
        if (caps.wailsBindings && caps.autoUpdate && (await getAutoCheckUpdates())) {
          if (await checkForUpdateBounded(BOOT_UPDATE_CHECK_TIMEOUT_MS)) {
            startupUpdateOpen.value = true;
            return; // onStartupUpdateDismiss() → resumeBoot()
          }
        }
        resumeBoot();
      }
    }
  } catch (e: any) {
    const name = e?.name ?? "Error";
    const msg = e?.message ?? String(e);
    logError("boot", "auto-start failed", { name, message: msg, stack: e?.stack });
    status.value = "error";
    errorMsg.value = `autoStart: ${name}: ${msg}`;
  }
});

onUnmounted(() => {
  sshAttempts.dispose();
  quitListenerOff?.();
  quitListenerOff = null;
  notificationClickListenerOff?.();
  notificationClickListenerOff = null;
  widgetActivateListenerOff?.();
  widgetActivateListenerOff = null;
  relayAuthInfoListenerOff?.();
  relayAuthInfoListenerOff = null;
  relayAuthRestoredListenerOff?.();
  relayAuthRestoredListenerOff = null;
  relayAuthErrorListenerOff?.();
  relayAuthErrorListenerOff = null;
  clearRelayIdentity();
  window.removeEventListener("hashchange", syncRoute);
  sessionListStreams.detachAll();
  if (peerPollHandle !== null) window.clearInterval(peerPollHandle);
  peerPollHandle = null;
  if (toastHandle !== null) window.clearTimeout(toastHandle);
  if (updatePollHandle !== null) window.clearInterval(updatePollHandle);
  teardownMeasureProbe();
});

// Test-only surface: lets App.test.ts drive the isAdmin-transition watcher
// (me.value changes → isAdmin recomputes → adminViewOpen auto-resets) without
// standing up a second live fetchMe() round-trip mid-test.
defineExpose({ me });
</script>

<template>
  <div class="app" :class="[`fe-theme-${fileExplorerTheme}`, { 'is-maximized': showMaximizedInset }]" :style="themeStyle">
    <TitleBar
      v-if="caps.windowControls"
      :status="status"
      :error-msg="errorMsg"
      :session-count="sessionCount"
      :remote-endpoint="remoteEndpoint"
      :current-title="currentTitleForBar"
      :current-task-state="currentTaskStateForBar"
    />
    <PasteImagePreviewHost />
    <PasteFilePreviewHost />

    <div v-if="authError" class="auth-error-banner" role="alert">
      <span class="auth-error-msg">{{ authErrorMessage }}</span>
      <button class="auth-error-action" @click="openSettingsRelay">{{ i18nT("app.openSettings") }}</button>
      <button class="auth-error-dismiss" @click="authError = null" :aria-label="i18nT('app.dismiss')">×</button>
    </div>

    <TabBar
      v-if="!startupFatal"
      :tabs="tabSummaries"
      :current-id="currentTabId"
      :starting="starting"
      :can-new-local="caps.localPty"
      :update-badge="updateBadge"
      :is-admin="isAdmin"
      :admin-open="adminViewOpen"
      :sftp-available="sftpAvailable"
      :sftp-open="sftpViewOpen"
      @activate="gotoTab"
      @detach-session="onDetachSessionToTab"
      @close="requestCloseTab"
      @new="startNewTab"
      @new-ssh="openSshHosts"
      @reorder="onTabReorder"
      @open-settings="showSettings = true"
      @toggle-admin="toggleAdminView"
      @toggle-sftp="toggleSftpView"
    />

    <StartupFatalPanel v-if="startupFatal" :fatal="startupFatal" @quit="onConfirmQuit" />

    <div v-else class="main-row">
      <TaskSidebar
        v-if="mainView === 'terminal'"
        ref="taskSidebarRef"
        :collapsed="sidebarCollapsed"
        :by-host="sessions.byHost.value"
        :primary-state-for-host="sessions.primaryStateForHost"
        :completed-seen="sessions.completedSeen.value"
        :total-unread="sessions.totalUnread.value"
        :by-state-groups="sessions.byState.value"
        :active-session-id="activePaneRef?.sessionId ?? null"
        :open-session-ids="openSessionIds"
        :local-host-id="localHostID"
        :local-host="localHost"
        :pane-location-for="paneLocationForSession"
        :can-detach-session="canDetachSession"
        :tab-index-by-id="tabIndexById"
        :ai-session-id-for="recovery?.aiSessionIdFor"
        @update:collapsed="setSidebarCollapsedAndPersist"
        @open="onSidebarOpen"
        @close="requestCloseSession"
        @detach-session="onDetachSessionToTab"
        @merge-selected="mergeSelectedIntoTab"
        @close-selected="closeSelectedOpen"
        @markSeen="onMarkSeen"
      />
      <main class="main">
        <AdminPanel v-if="mainView === 'admin'" />
        <component
          :is="props.sftpWorkspace"
          v-if="sftpAvailable && sftpVisited"
          v-show="mainView === 'sftp'"
          :active="mainView === 'sftp'"
          @edit-host="openSshHostEditor"
          class="sftp-main"
        />
        <template v-if="mainView === 'terminal' && (localEndpoint || remoteEndpoint || mountedTabs.length > 0)">
          <div v-if="tabs.length === 0" class="empty">
            {{ emptyMainMessage }}
          </div>
          <PaneGrid
            v-for="t in mountedTabs"
            v-show="t.id === currentTabId"
            :key="t.id"
            :tab="t"
            :endpoint-for="endpointFor"
            :remote-connection-reason="remoteConnectionReason"
            :direct-endpoint="directSignalEndpoint"
            :prefer-direct="preferDirectConnection"
            :pause-remote-subscriptions-in-background="pauseRemoteSubscriptionsInBackground"
            :session-info-for="paneSessionInfo"
            :viewer-count-for="viewerCountFor"
            :ssh-connection-for="sshConnectionFor"
            :active="t.id === currentTabId"
            :terminal-theme-id="currentTerminalThemeID"
            :terminal-theme="currentTerminalTheme.xtermTheme"
            :command-notify-threshold-sec="commandNotifyThresholdSec"
            :search-request-seq="terminalSearchSeq"
            :appearance="terminalAppearance"
            :service-preview-available="Boolean($platform.servicePreview)"
            @set-active-pane="(idx) => (t.activePaneIdx = idx)"
            @close-pane="(idx) => requestClosePane(t, idx)"
            @drop-session="(p) => onPaneDropSession(t, p)"
            @detach-session="onDetachSessionToTab"
            @open-connection-settings="openRemoteConnectionSettings"
            @ssh-accept="sshAttempts.accept"
            @ssh-retry="sshAttempts.retry"
            @ssh-cancel="cancelSshAttempt"
            @ssh-edit="editSshAttempt"
            @toast="showToast"
            @terminal-theme-changed="onToolbarThemeChanged"
            @update:col-ratio="(r) => { t.colRatio = r; }"
            @update:row-ratio="(r) => { t.rowRatio = r; }"
          />
        </template>
        <div v-if="toast" class="toast">{{ toast }}</div>
      </main>
      <template v-if="mainView === 'terminal' && caps.pluginHost && rightPanelHasPlugin">
        <button class="panel-toggle" @click="togglePanel" v-tooltip="panelCollapsed ? i18nT('app.showPanel') : i18nT('app.hidePanel')">
          {{ panelCollapsed ? '‹' : '›' }}
        </button>
        <div v-if="!panelCollapsed" class="right-resizer" @mousedown="onPanelResizeDown" />
        <PluginHost v-if="panelMounted" v-show="!panelCollapsed" slot-id="right-panel"
                    :context="pluginContext" class="right-panel"
                    :style="{ flex: '0 0 ' + panelWidth + 'px' }" />
      </template>
    </div>
    <!-- Bottom-toolbar plugins (Quick Input) live at the app root so a single
         instance persists across tab/pane switches. They target the active
         pane via pluginContext.activePane (a reactive ref). -->
    <PluginHost
      v-if="mainView === 'terminal' && caps.pluginHost"
      slot-id="bottom-toolbar"
      :context="pluginContext"
      class="bottom-toolbar"
    />
    <TranslatePanelHost v-if="mainView === 'terminal' && caps.pluginHost" />

    <SettingsDialog
      v-if="showSettings"
      :local-session-count="localSessionCount"
      :remote-session-count="remoteSessionCount"
      :terminal-theme-id="currentTerminalThemeID"
      :initial-tab="settingsInitialTab"
      @terminal-theme-changed="onTerminalThemeChanged"
      @command-notify-threshold-changed="onCommandNotifyThresholdChanged"
      @appearance-changed="onAppearanceChanged"
      @direct-connection-changed="onDirectConnectionChanged"
      @background-subscriptions-changed="pauseRemoteSubscriptionsInBackground = $event"
      @bindings-changed="onBindingsChanged"
      @relay-config-changed="onRelayConfigChanged"
      @close="onSettingsClose"
    />
    <NewSshDialog
      v-if="showSshDialog"
      :initial-request="sshDialogDraft"
      @connect="onAdHocSshConnect"
      @cancel="showSshDialog = false; sshDialogDraft = undefined"
    />
    <SshHostsPanel
      v-if="showSshHosts"
      :edit-host-id="sshHostEditID || undefined"
      @connect="onSavedSshConnect"
      @close="closeSshHosts"
    />
    <ConfirmQuitDialog
      v-if="quitDialogOpen"
      :local-count="localSessionCount"
      :remote-count="remoteSessionCount"
      @confirm="onConfirmQuit"
      @cancel="onCancelQuit"
    />
    <ConfirmCloseSessionDialog
      v-if="pendingCloseSessions.length > 0"
      :title="pendingCloseTitle"
      :count="pendingCloseSessions.length"
      :is-ai="pendingCloseIsAi"
      :is-running="pendingCloseIsRunning"
      :is-remote="pendingCloseIsRemote"
      @confirm="confirmCloseSession"
      @cancel="cancelCloseSession"
    />
    <RecoveryDialog
      v-if="recoveryDialogState.snapshot"
      :open="recoveryDialogState.open"
      :snapshot="recoveryDialogState.snapshot"
      @restore="onRecoveryRestore"
      @discard="onRecoveryDiscard"
    />
    <StartupUpdateDialog
      v-if="startupUpdateOpen"
      @dismiss="onStartupUpdateDismiss"
      @install="onStartupUpdateInstall"
    />
    <ShortcutHints :bindings="shortcutBindings" />
  </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100vh; }
.app.is-maximized { padding: 8px; }
.auth-error-banner {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 16px; background: #5a1e1e; border-bottom: 1px solid #8b2e2e;
  color: #ffb3b3; font-size: 12px; flex: 0 0 auto;
}
.auth-error-msg { flex: 1 1 auto; }
.auth-error-action {
  flex: 0 0 auto; border: 1px solid #8b2e2e; background: transparent;
  color: #ffb3b3; border-radius: 4px; padding: 2px 8px; font-size: 12px;
  cursor: pointer;
}
.auth-error-action:hover { background: rgba(255, 179, 179, 0.1); }
.auth-error-dismiss {
  flex: 0 0 auto; border: none; background: transparent;
  color: #ffb3b3; font-size: 16px; line-height: 1; cursor: pointer; padding: 0 4px;
}
.auth-error-dismiss:hover { color: #fff; }

.main-row {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}
.main { flex: 1 1 auto; display: flex; flex-direction: column; position: relative; background: #000; overflow: hidden; min-width: 0; }
.sftp-main { flex: 1 1 auto; min-width: 0; min-height: 0; }
.right-resizer { width: 4px; cursor: col-resize; background: transparent; flex: 0 0 4px; }
.right-resizer:hover { background: var(--ed-border, #2d333b); }
.panel-toggle {
  background: var(--ed-tab-bg, #21262d);
  border: 1px solid var(--ed-border, #2d333b);
  color: var(--ed-row-fg, #c9d1d9);
  cursor: pointer;
  padding: 0 4px;
  font-size: 11px;
  align-self: stretch;
  flex: 0 0 auto;
}
.panel-toggle:hover {
  background: var(--ed-row-hover, #30363d);
  color: var(--ed-tab-hover-fg, #ffffff);
}
.right-panel:empty {
  display: none;
}
.right-panel {
  border-left: 1px solid var(--ed-border, #2d333b);
  overflow: hidden;
}
.bottom-toolbar:empty {
  display: none;
}
.bottom-toolbar {
  flex: 0 0 24px;
  height: 24px;
  background: var(--ed-tab-bg, var(--terminal-bg));
  border-top: 1px solid var(--ed-border, rgba(255, 255, 255, 0.08));
}
.empty {
  position: absolute; inset: 0; display: flex; align-items: center;
  justify-content: center; color: var(--fg-dim); font-size: 13px;
}
.toast {
  position: absolute; bottom: calc(24px + 12px); left: 50%; transform: translateX(-50%);
  background: rgba(13, 17, 23, 0.92); border: 1px solid var(--border);
  color: var(--fg); padding: 6px 12px; border-radius: 6px; font-size: 12px;
  pointer-events: none;
}

@media (max-width: 767px) {
  .app {
    height: 100dvh;
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
    background: var(--bg);
    overflow: hidden;
  }
  .main-row {
    min-width: 0;
  }
  .main {
    min-width: 0;
  }
  .auth-error-banner {
    padding: 7px 10px;
    gap: 6px;
  }
  .auth-error-action {
    padding: 2px 6px;
  }
  .toast {
    bottom: calc(12px + env(safe-area-inset-bottom));
    max-width: calc(100vw - 24px);
    text-align: center;
  }
}
</style>
