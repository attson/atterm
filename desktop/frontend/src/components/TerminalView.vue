<script lang="ts" setup>
import { errText, logDebug, logError, logInfo, logWarn } from "../lib/log";
import { computed, inject, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Terminal } from "xterm";
import type { ITheme } from "xterm";
import { FitAddon } from "xterm-addon-fit";
import { WebglAddon } from "xterm-addon-webgl";
import { SearchAddon } from "xterm-addon-search";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import { SessionConnection, SessionInputHistoryError, type ConnectionHandlers, type DirectFallbackReason, type SessionFSConnection, type SessionInputHistoryItem, type SessionInputHistoryResult, type SessionRouteDiagnostics, type Status } from "../lib/connection";
import { PeerSessionConnection } from "../lib/peerSessionConnection";
import type { Endpoint } from "../lib/api";
import type { TerminalAppearance } from "../lib/types";
import { formatReplayProgress, progressPercent } from "../lib/replayProgress";
import { useTerminalFeedback } from "../composables/useTerminalFeedback";
import { createReplayInputGuard } from "../lib/replayInputGuard";
import { createTerminalWriteQueue, type TerminalWriteQueue } from "../lib/terminalWriteQueue";
import { scheduleTerminalActivation } from "../lib/terminalActivation";
import { copyTerminalSelection, copyTextToClipboard, isTerminalCopyShortcut, type ClipboardWriter } from "../lib/terminalCopy";
import { pasteHistoryHTML } from "../lib/terminalPaste";
import { resolveTerminalFontFamily } from "../lib/terminalFont";
import { shouldNotify } from "../lib/terminalBell";
import {
  CommandTracker,
  shouldNotifyCommand,
  formatElapsed,
} from "../lib/commandFinish";
import {
  canSendSelection,
  clampContextMenuPosition,
  createTerminalSelectionSender,
  effectiveRemotePermission,
  isPasteAllowed,
} from "../lib/terminalContextMenu";
import { isCtrlVKeydownPaste, pasteFromClipboard } from "../lib/terminalPaste";
import { pasteImageBus } from "../lib/pasteImageBus";
import { sendWithTerminalImagePreview } from "../lib/terminalImagePreviewBus";
import { pasteFileBus } from "../lib/pasteFileBus";
import { dispatchPastedFile } from "../lib/pasteFileDispatch";
import { GetPasteboardFileURLs } from "../../wailsjs/go/main/App";
import { stripC1Controls } from "../lib/stripC1Controls";
import { isMac } from "../lib/modKey";
import { createFocusReportCoalescer, type FocusReportCoalescer } from "../lib/focusReportCoalescer";
import { createDeferredInputSender } from "../lib/deferredInputSender";
import {
  desktopImeInputMatchesKeydown,
  desktopImeInputPayload,
  installTerminalKeyHandler,
} from "../lib/terminalKeyGuard";
import { broadcastCommandFinished, getHostInfo, getUserHomeDir, getWebglRendererEnabled, showNotification } from "../lib/api";
import { useTerminalLinkProvider } from "../composables/useTerminalLinkProvider";
import { useTerminalSubscriptionActive } from "../composables/useTerminalSubscriptionActive";
import {
  useTerminalImagePreview,
  type SessionHistoryImagePreview,
  type TerminalImagePreviewController,
} from "../composables/useTerminalImagePreview";
import {
  isPathWithinRoot,
  linkSegmentsAtBufferRow,
  normalizeLinkMatch,
  normalizeForOpen,
  resolveFileLocationForReveal,
  resolvePathForReveal,
  shouldActivateLink,
  type BufferLike,
  type LinkMatch,
} from "../lib/terminalLinks";
import { cellCoordsAt, readXtermCellSize } from "../lib/terminalCellCoords";
import {
  createTerminalOscLinkController,
  type TerminalOscLinkController,
} from "../lib/terminalOscLinks";
import { wordBoundaryAt } from "../lib/wordBoundary";
import { collectContextMenuItems } from "../plugins/contextMenuItems";
import { descriptorsForSlot } from "../plugins/registry";
import { usePluginConfigStore } from "../plugins/configStore";
import type { ContextMenuPlugin, MenuItem, PluginContext } from "../plugins/types";
import { useI18n } from "../i18n/useI18n";
import { type QuickTemplate, type Snippet } from "../lib/templates";
import { effectiveAuxKeys, type AuxKey } from "../lib/auxKeys";
import {
  installTouchDebugDump,
  isTouchDebugEnabled,
  logTouch,
  readTouchDebugFlag,
  setTouchDebugEnabled,
} from "../lib/touchScrollDebug";
import { useQuickTemplates } from "../composables/useQuickTemplates";
import { useSnippets } from "../composables/useSnippets";
import { setServicePreviewActive } from "../composables/useServicePreviewActive";
import { usePlatform } from "../platform";
import type { PeerSessionRouteStatus } from "../platform/types";
import { useFileRevealStore } from "../plugins/fileExplorer/fileReveal";
import SelectDropdown, { type SelectOption } from "./SelectDropdown.vue";
import ServicePreviewSwitcher from "./ServicePreviewSwitcher.vue";
import TerminalSelectionPopover from "./TerminalSelectionPopover.vue";
import TerminalSearchBar from "./TerminalSearchBar.vue";
import SessionInputHistoryPanel from "./SessionInputHistoryPanel.vue";
import SnippetRunPanel from "./SnippetRunPanel.vue";
import VoiceInputControl from "./VoiceInputControl.vue";
import {
  ClipboardPaste,
  Cloud,
  Copy,
  Eraser,
  ExternalLink,
  FolderSearch,
  History,
  Link2,
  Maximize2,
  PanelTopOpen,
  Play,
  Send,
  ServerCog,
} from "lucide-vue-next";
import type { MessageKey } from "../i18n";
import { createPromptDraftTracker, isCodexOrClaudeCommand, isPromptDraftInputData } from "../lib/promptDraft";
import type { SnippetSessionTarget, SnippetSessionTargetRegistry } from "../lib/snippetSessionTargets";
import { promptSuggestionBottomOffset } from "../lib/promptSuggestions";
import {
  createPromptHistoryBrowser,
  formatPromptHistoryTime,
  type PromptHistoryBrowserState,
} from "../lib/promptHistoryBrowser";

const props = withDefaults(
  defineProps<{
    endpoint?: Endpoint | null;
    directEndpoint?: Endpoint | null;
    preferDirect?: boolean;
    sessionId: string;
    active?: boolean;
    pauseRemoteSubscriptionsInBackground?: boolean;
    focused?: boolean;
    avoidTopRightBadge?: boolean;
    sessionLabel?: string;
    sessionType?: string;
    currentCommand?: string;
    currentCwd?: string;
    // The PTY's known size at the time of attach (from SessionInfo).
    // When this matches the local xterm's fit dimensions, we skip the
    // initial RESIZE so cross-attached remote shells don't see a
    // gratuitous SIGWINCH (which some prompt themes turn into a stray
    // '%' via PROMPT_EOL_MARK). Undefined → treat as unknown and
    // send the resize anyway (safe fallback).
    expectedCols?: number;
    expectedRows?: number;
    remotePermission?: string;
    theme: ITheme;
    commandNotifyThresholdSec?: number;
    isLocalSession?: boolean;
    peerDirect?: boolean;
    // True when this pane shares its tab with others, so "move to its own tab"
    // is a meaningful action. A single-pane tab already is that tab.
    canDetach?: boolean;
    // True while the user is dragging a pane splitter. FitAddon still runs
    // so xterm stays visually correct, but we skip the PTY RESIZE until the
    // drag ends — the child process gets one SIGWINCH on mouseup instead
    // of dozens during the drag.
    resizeSuspended?: boolean;
    // Monotonic counter bumped by App.vue whenever the search shortcut fires.
    // Every pane sees the same value; only the focused one opens its bar.
    searchRequestSeq?: number;
    // Drilled down from App.vue as one object (see lib/types.ts) so this
    // component doesn't grow a prop per setting. Optional so tests and any
    // standalone embedding keep working without a caller wiring it up.
    appearance?: TerminalAppearance;
  }>(),
  {
    active: true,
    pauseRemoteSubscriptionsInBackground: false,
    focused: false,
    avoidTopRightBadge: false,
    commandNotifyThresholdSec: 10,
    isLocalSession: true,
    resizeSuspended: false,
    searchRequestSeq: 0,
    // Mirrors the Go side's persisted defaults (internal/config) and
    // App.vue's own terminalAppearance ref default.
    appearance: () => ({
      fontHead: "",
      fontSize: 13,
      lineHeight: 1.0,
      cursorStyle: "block",
      cursorBlink: true,
      scrollback: 5000,
    }),
  }
);

const subscriptionActive = useTerminalSubscriptionActive(
  () => props.active,
  () => props.isLocalSession,
  () => props.pauseRemoteSubscriptionsInBackground,
);

// The attached session's META stream is authoritative once it reports cwd.
// LIST_RESP travels on a separate socket and can lag or reconnect independently.
const liveCwd = ref<string>();

const emit = defineEmits<{
  (e: "toast", message: string): void;
  /** Context-menu request to pull this pane out into a tab of its own. */
  (e: "detach"): void;
}>();
const { t, resolvedLocale } = useI18n();

const termContainer = ref<HTMLDivElement | null>(null);
const status = ref<Status>("connecting");
const feedback = useTerminalFeedback(status, () => emit("toast", t("terminal.takeControlTimeout")), !props.isLocalSession);
const { replayProgress, renderingReplay, loading, initialLoading, waitingForOutput, takeoverPending, takeoverQueued } = feedback;
const takeControlHint = computed(() => t(takeoverPending.value
  ? (takeoverQueued.value || status.value === "reconnecting" ? "terminal.takeControlQueued" : "terminal.waitingForControl")
  : "terminal.pressSpaceToTakeBack"));
const routeDiagnostics = ref<SessionRouteDiagnostics>({ route: "relay" });
const peerQuickTunnelAvailable = ref(false);
let peerRouteStatusPromise: Promise<PeerSessionRouteStatus> | null = null;
const routeLabel = computed(() => {
  switch (routeDiagnostics.value.route) {
    case "connecting-direct":
      return props.peerDirect && routeDiagnostics.value.fallbackReason
        ? t("terminal.route.directBlocked")
        : t("terminal.route.connectingDirect");
    case "connecting-quick-tunnel": return t("terminal.route.connectingQuickTunnel");
    case "quick-tunnel": return t("terminal.route.quickTunnel");
    case "connecting-lan": return t("terminal.route.connectingLAN");
    case "lan": return t("terminal.route.lan");
    case "direct": return routeDiagnostics.value.candidateType === "relay"
      ? t("terminal.route.turnRelay")
      : t("terminal.route.direct");
    default: return t("terminal.route.relay");
  }
});
function fallbackReasonLabel(reason: DirectFallbackReason): string {
  switch (reason) {
    case "account_key_unavailable": return t("terminal.route.fallback.accountKeyUnavailable");
    case "signal_endpoint_unavailable": return t("terminal.route.fallback.signalEndpointUnavailable");
    case "webrtc_unavailable": return t("terminal.route.fallback.webrtcUnavailable");
    case "timeout": return t("terminal.route.fallback.timeout");
    case "signaling_rejected": return t("terminal.route.fallback.signalingRejected");
    case "host_unavailable": return t("terminal.route.fallback.hostUnavailable");
    case "ice_failed": return t("terminal.route.fallback.iceFailed");
    case "authentication_failed": return t("terminal.route.fallback.authenticationFailed");
    case "backpressure": return t("terminal.route.fallback.backpressure");
    case "protocol_error": return t("terminal.route.fallback.protocolError");
    case "direct_disconnected": return t("terminal.route.fallback.directDisconnected");
    case "preference_disabled": return t("terminal.route.fallback.preferenceDisabled");
    default: return t("terminal.route.fallback.transportError");
  }
}
const routeDiagnosticsTitle = computed(() => {
  const diagnostics = routeDiagnostics.value;
  const lines = [t("terminal.route.current", { route: routeLabel.value })];
  if (diagnostics.iceState) lines.push(t("terminal.route.iceState", { state: diagnostics.iceState }));
  if (diagnostics.candidateType) lines.push(t("terminal.route.candidateType", { type: diagnostics.candidateType }));
  if (diagnostics.setupTimeMs !== undefined) lines.push(t("terminal.route.setupTime", { ms: diagnostics.setupTimeMs }));
  if (diagnostics.fallbackReason) lines.push(t("terminal.route.fallbackReason", { reason: fallbackReasonLabel(diagnostics.fallbackReason) }));
  return lines.join("\n");
});
const peerConnectionFailureHint = computed(() => {
  if (!props.peerDirect) return "";
  switch (routeDiagnostics.value.fallbackReason) {
    case "ice_failed": return t("terminal.route.peerFailure.iceFailed");
    case "signal_endpoint_unavailable": return t("terminal.route.peerFailure.rendezvousUnavailable");
    case "host_unavailable": return t("terminal.route.peerFailure.peerOffline");
    case "authentication_failed": return t("terminal.route.peerFailure.authenticationFailed");
    case "timeout": return t("terminal.route.peerFailure.timeout");
    case "transport_error": return t("terminal.route.peerFailure.transportError");
    default: return "";
  }
});
const canRetryPeerQuickTunnel = computed(() => (
  props.peerDirect
  && status.value === "reconnecting"
  && peerQuickTunnelAvailable.value
  && routeDiagnostics.value.route !== "connecting-quick-tunnel"
  && routeDiagnostics.value.route !== "quick-tunnel"
));
const menuOpen = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuHasSelection = ref(false);
const pasteBusy = ref(false);
const menuRef = ref<HTMLDivElement | null>(null);
const filePicker = ref<HTMLInputElement | null>(null);
const imagePicker = ref<HTMLInputElement | null>(null);
const pasteConfirmOpen = ref(false);
const pasteConfirmText = ref("");
// Driver state: true = our IN/RESIZE go through, FitAddon sizes xterm to the
// container. false = viewer: xterm.cols/rows locked to PTY's reported dims
// from META. Local panes are always the driver. Remote panes start as viewer
// so the overlay shows immediately — META corrects to driver if the relay
// confirms us. Without this, a restored remote pane that the relay can't
// auto-promote (e.g. uplink proxy sub left the session driverless) would
// look like driver mode (no overlay) yet have every IN frame dropped by the
// relay, stranding the user with no way to type and no hint to take control.
const isDriver = ref(props.isLocalSession ?? true);
// Ref to the viewer-overlay's "Take control" button. Focused whenever the
// overlay appears in an active pane so the browser's native Space/Enter →
// button-click handles takeover. Without this, viewer mode blurs the IME
// textarea (see syncTerminalInputMode) and focus falls to document.body —
// the .term-container keydown listener never fires and Space appears dead.
const takeControlBtnRef = ref<HTMLButtonElement | null>(null);
watch(initialLoading, (pending) => {
  if (!pending && !isDriver.value && (props.active || props.focused)) {
    nextTick(() => takeControlBtnRef.value?.focus());
  }
});
const ptyCols = ref<number | null>(null);
const ptyRows = ref<number | null>(null);
// Keep this separate from the dimensions advertised by META. A reconnect
// can deliver a stale META snapshot after we already reclaimed the PTY size;
// using ptyCols/ptyRows alone would emit the same RESIZE on every tab switch.
const lastResizeSent = ref<{ cols: number; rows: number } | null>(null);
// driverHostname is the human-readable name of whoever currently holds the
// driver role (broadcast via META.driver_client_name). Used in the viewer
// overlay's sub-line ("by <hostname>"). Empty when nobody or self drives.
const driverHostname = ref("");
// localHostname is this machine's hostname (from getHostInfo). Sent as
// client_name in ATTACH and CLAIM_DRIVER so other clients can label us.
const localHostname = ref("");

const auxKeys = ref<readonly AuxKey[]>([]);
const keyboardWanted = ref(false);
const imeFocused = ref(false);
const softKeyboardOpening = ref(false);
const softKeyboardOpen = computed(() => imeFocused.value || softKeyboardOpening.value);
const softKeyboardCollapsed = computed(() => !softKeyboardOpen.value);
type SelectionMode = "idle" | "pressing" | "selecting" | "dragging";
const selectionMode = ref<SelectionMode>("idle");
const selectionPopover = ref({
  visible: false,
  x: 0,
  y: 0,
  arrowDir: "down" as "down" | "up",
  copying: false,
  sending: false,
});
const platform = usePlatform();
const clipboardWriter: ClipboardWriter | undefined = platform.system.setClipboardText
  ? {
    writeText: (text) => platform.system.setClipboardText!(text),
    ...(platform.system.setClipboardHTML ? { writeHTML: (text: string, html: string) => platform.system.setClipboardHTML!(text, html) } : {}),
  }
  : undefined;
const fileRevealStore = useFileRevealStore();
const previewBusy = ref(false);
// A session can run several independent previews at once, each its own relay
// gateway + loopback URL. activePreviewId is the one shown in the pane; null
// means the terminal is shown (previews keep running in the background).
interface PreviewInstance {
  id: string; // relay gateway id (StartServicePreview result)
  url: string;
  port: number; // root/display port
  serviceIds: string[]; // per-mapping lease ids (index-aligned with ports)
  ports: number[];
  prefixes: string[];
  host: string;
  reconnecting: boolean;
  reconnectTimer: number | null;
}
const previews = ref<PreviewInstance[]>([]);
const activePreviewId = ref<string | null>(null);
const previewViewActive = computed(() => activePreviewId.value !== null);
const activePreview = computed(() => previews.value.find((p) => p.id === activePreviewId.value) ?? null);
let previewPipeDeadOff: (() => void) | null = null;
// Publish "any preview open" so PaneGrid can flush the shrink-to-fit width of
// the controls pill when the switcher mounts/unmounts (WebKit leaves it
// collapsed until a reflow otherwise).
watch(() => previews.value.length > 0, (active) => setServicePreviewActive(props.sessionId, active));
const previewPortEditing = ref(false);
const previewPortText = ref("3000");
const previewExtraMappings = ref<Array<{ port: string; pathPrefix: string }>>([]);
const previewTargetHost = ref<"localhost" | "127.0.0.1" | "::1">("127.0.0.1");
const previewTargetHostOptions: SelectOption[] = [
  { value: "127.0.0.1", label: "127.0.0.1 (IPv4)" },
  { value: "localhost", label: "localhost" },
  { value: "::1", label: "::1 (IPv6)" },
];
const previewPortInput = ref<HTMLInputElement | null>(null);
const previewTarget = computed(() => `#service-preview-controls-${props.sessionId}`);
const routeIndicatorTarget = computed(() => `#session-route-indicator-${props.sessionId}`);
const inputHistoryTarget = computed(() => `#session-input-history-controls-${props.sessionId}`);
const previewDraftKey = computed(() => `atterm.service-preview.${props.sessionId}`);
const inputHistoryOpen = ref(false);
const inputHistoryLoading = ref(false);
const inputHistoryResult = ref<SessionInputHistoryResult | null>(null);
const inputHistoryError = ref<"locked" | "failed" | null>(null);
const inputHistoryTriggerRef = ref<HTMLButtonElement | null>(null);
const inputHistoryPanelRef = ref<HTMLElement | null>(null);
let inputHistoryRequestGeneration = 0;

async function loadInputHistory(): Promise<void> {
  const generation = ++inputHistoryRequestGeneration;
  inputHistoryLoading.value = true;
  inputHistoryResult.value = null;
  inputHistoryError.value = null;
  try {
    let result: SessionInputHistoryResult;
    if (props.isLocalSession) {
      const getInputHistory = platform.sessions.getInputHistory;
      if (!getInputHistory) throw new Error("local session input history is unavailable");
      result = await getInputHistory(props.sessionId);
    } else {
      if (!(conn instanceof SessionConnection)) throw new Error("remote session input history is unavailable");
      result = await conn.requestInputHistory();
    }
    if (generation !== inputHistoryRequestGeneration || !inputHistoryOpen.value || !isAlive) return;
    inputHistoryResult.value = result;
  } catch (error) {
    if (generation !== inputHistoryRequestGeneration || !inputHistoryOpen.value || !isAlive) return;
    inputHistoryError.value = error instanceof SessionInputHistoryError && error.code === "history_locked"
      ? "locked"
      : "failed";
  } finally {
    if (generation === inputHistoryRequestGeneration && inputHistoryOpen.value && isAlive) {
      inputHistoryLoading.value = false;
    }
  }
}

function closeInputHistory(): void {
  inputHistoryRequestGeneration++;
  inputHistoryOpen.value = false;
  inputHistoryLoading.value = false;
}

function toggleInputHistory(): void {
  if (inputHistoryOpen.value) {
    closeInputHistory();
    return;
  }
  inputHistoryOpen.value = true;
  void loadInputHistory();
}

function onInputHistoryDocumentPointerDown(event: PointerEvent): void {
  if (!inputHistoryOpen.value) return;
  const target = event.target as Node | null;
  if (target && inputHistoryTriggerRef.value?.contains(target)) return;
  if (target && inputHistoryPanelRef.value?.contains(target)) return;
  closeInputHistory();
}

function onInputHistoryDocumentKeyDown(event: KeyboardEvent): void {
  if (!inputHistoryOpen.value || event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  closeInputHistory();
  inputHistoryTriggerRef.value?.focus();
}

function loadPreviewDraft(): void {
  try {
    const raw = localStorage.getItem(previewDraftKey.value);
    if (!raw) return;
    const draft = JSON.parse(raw) as { port?: string; host?: string; mappings?: Array<{ port?: string; pathPrefix?: string }> };
    if (typeof draft.port === "string") previewPortText.value = draft.port;
    if (draft.host === "localhost" || draft.host === "127.0.0.1" || draft.host === "::1") previewTargetHost.value = draft.host;
    if (platform.servicePreview?.supportsMappings !== false && Array.isArray(draft.mappings)) {
      previewExtraMappings.value = draft.mappings
        .filter((mapping) => typeof mapping.port === "string" && typeof mapping.pathPrefix === "string")
        .slice(0, 7)
        .map((mapping) => ({ port: mapping.port!, pathPrefix: mapping.pathPrefix! }));
    }
  } catch {
    // A corrupt local draft should never block a session from opening.
  }
}

function savePreviewDraft(): void {
  try {
    localStorage.setItem(previewDraftKey.value, JSON.stringify({
      port: previewPortText.value,
      host: previewTargetHost.value,
      mappings: previewExtraMappings.value,
    }));
  } catch {
    // Storage is optional in private/native webviews.
  }
}

let term: Terminal | null = null;
let terminalWriteQueue: TerminalWriteQueue | null = null;
let fit: FitAddon | null = null;
let searchAddon: SearchAddon | null = null;
// Snapshot of the metrics-affecting fields (font family / size / line
// height) last written to term.options, kept independently of whatever
// object identity props.appearance happens to have. Comparing against this
// instead of the watcher's `prev` is correct under both wholesale
// replacement (every current writer) and in-place mutation (Vue would hand
// the watcher the SAME object as next and prev, making a prev-based diff
// always report "unchanged").
let lastAppliedMetrics: { fontHead: string; fontSize: number; lineHeight: number } | null = null;
const searchOpen = ref(false);
const searchFocusSeq = ref(0);
const searchResultIndex = ref(-1);
const searchResultCount = ref(0);
let conn: SessionConnection | PeerSessionConnection | null = null;
const terminalInputSender = createDeferredInputSender();
const terminalSelectionSender = createTerminalSelectionSender(terminalInputSender.send);
let pluginInputSender: ((text: string) => void) | null = null;
let snippetSessionTarget: SnippetSessionTarget | null = null;
let isAlive = true;
// Coalesces spurious blur→refocus focus-report flaps so a stray `\x1b[O`
// doesn't cancel the child TUI's in-flight turn. See focusReportCoalescer.ts.
let focusCoalescer: FocusReportCoalescer | null = null;
const replayInputGuard = createReplayInputGuard();
const promptDraftTracker = createPromptDraftTracker();
const promptSuggestionState = ref<PromptHistoryBrowserState>({
  candidates: [],
  selectedIndex: 0,
  rangeStart: 0,
  total: 0,
});
const promptHistoryEnabled = ref(false);
const promptSuggestionCursorOffset = ref(48);
const promptSuggestionActive = computed(() => Boolean(
  platform.caps.wailsBindings
  && platform.promptHistory
  && promptHistoryEnabled.value
  && props.focused
  && props.isLocalSession
  && isDriver.value
  && status.value === "attached"
  && props.sessionType === "ai"
  && isCodexOrClaudeCommand(props.currentCommand ?? "")
  && !previewViewActive.value
));
const promptSuggestionBottom = computed(() => `calc(${terminalBottom.value} + ${promptSuggestionCursorOffset.value}px)`);
const promptSuggestionController = createPromptHistoryBrowser({
  queryPage: async (prefix, cursor, limit) => platform.promptHistory?.page(prefix, cursor, limit) ?? {
    items: [],
    next_cursor: "",
    total: 0,
  },
  onChange: (next) => { promptSuggestionState.value = next; },
});

function promptHistoryTime(lastUsedAt: number): string {
  return formatPromptHistoryTime(lastUsedAt, Date.now(), resolvedLocale.value);
}

function onPromptHistoryRequest(event: Event): void {
  if (!promptSuggestionActive.value) return;
  try {
    if (!promptSuggestionController.open(promptDraftTracker.snapshot(), true)) return;
    event.preventDefault();
  } catch (err) {
    logWarn("prompt-suggest", "history open failed", { error: errText(err) });
    promptSuggestionController.dismiss();
  }
}

function refreshPromptSuggestions(): void {
  try {
    const draft = promptDraftTracker.snapshot();
    if (term && term.rows > 0) {
      const { height } = readXtermCellSize(term);
      // Codex keeps status rows below its editor. Anchor above the actual
      // cursor row so the popup clears the whole bottom input area without
      // changing the terminal or PTY dimensions.
      promptSuggestionCursorOffset.value = promptSuggestionBottomOffset(
        term.rows,
        term.buffer.active.cursorY,
        height,
      );
    }
    promptSuggestionController.update(draft, promptSuggestionActive.value);
  } catch (err) {
    logWarn("prompt-suggest", "refresh failed", { error: errText(err) });
    promptSuggestionController.dismiss();
  }
}

function sendPromptSuggestionSuffix(suffix: string): void {
  if (!suffix || !conn || !promptSuggestionActive.value) return;
  terminalInputSender.send(suffix);
  try {
    promptDraftTracker.feed(suffix);
    refreshPromptSuggestions();
  } catch {
    promptSuggestionController.dismiss();
  }
}

function acceptPromptSuggestion(index: number): void {
  const action = promptSuggestionController.accept(index);
  if (action.suffix) sendPromptSuggestionSuffix(action.suffix);
  focusTerminalIfDriver();
}

async function loadPromptHistoryState(): Promise<void> {
  if (!platform.promptHistory || !platform.caps.wailsBindings) return;
  try {
    const historyStatus = await platform.promptHistory.status();
    promptHistoryEnabled.value = historyStatus.enabled;
  } catch (err) {
    logWarn("prompt-suggest", "history state load failed", { error: errText(err) });
    promptHistoryEnabled.value = false;
  }
  refreshPromptSuggestions();
}

watch(promptSuggestionActive, (next, previous) => {
  if (next && !previous) promptDraftTracker.reset();
  if (!next) promptDraftTracker.reset();
  refreshPromptSuggestions();
});

watch([() => props.sessionId, () => props.currentCommand], () => {
  promptDraftTracker.reset();
  promptSuggestionController.dismiss();
});

async function loadPeerRouteStatus(): Promise<PeerSessionRouteStatus> {
  const getStatus = platform.peer?.getSessionRouteStatus;
  if (!props.peerDirect || !getStatus) return { direct: false, lan: false, quick_tunnel: false };
  if (peerRouteStatusPromise) return peerRouteStatusPromise;
  let timeout: number | null = null;
  const request = Promise.race([
    getStatus(props.sessionId).catch(() => ({ direct: false, lan: false, quick_tunnel: false })),
    new Promise<PeerSessionRouteStatus>((resolve) => {
      timeout = window.setTimeout(() => resolve({ direct: false, lan: false, quick_tunnel: false }), 1000);
    }),
  ]).then((next) => {
    peerQuickTunnelAvailable.value = next.quick_tunnel;
    return next;
  }).finally(() => {
    if (timeout !== null) window.clearTimeout(timeout);
  });
  peerRouteStatusPromise = request;
  try {
    return await request;
  } finally {
    if (peerRouteStatusPromise === request) peerRouteStatusPromise = null;
  }
}

async function refreshPeerRouteStatus(): Promise<boolean> {
  const [routes, consent] = await Promise.all([
    loadPeerRouteStatus(),
    platform.peer?.getQuickTunnelFallbackConsent() ?? Promise.resolve(false),
  ]);
  return routes.quick_tunnel && consent;
}

async function resolvePeerDirectFailback(): Promise<boolean> {
  return (await loadPeerRouteStatus()).direct;
}

function retryPeerThroughQuickTunnel(): void {
  if (!canRetryPeerQuickTunnel.value || !(conn instanceof PeerSessionConnection)) return;
  conn.setRoute("quick_tunnel");
}

// Map<sessionId, (text) => void> provided by App.vue. Plugins use it to
// reuse the active driver SessionConnection for input. Absent (undefined)
// when this TerminalView is rendered outside the plugin-aware App.
const pluginInputSenders = inject<Map<string, (text: string) => void> | null>(
  "atterm:pluginInputSenders",
  null,
);

const snippetSessionTargets = inject<SnippetSessionTargetRegistry | null>(
  "atterm:snippetSessionTargets",
  null,
);

const pluginSessionConnections = inject<Map<string, SessionFSConnection> | null>(
  "atterm:pluginSessionConnections",
  null,
);

// pluginContext is provided by App.vue (Task 14). Null when TerminalView is
// rendered outside the plugin-aware App (e.g. tests, standalone embedding).
const pluginContext = inject<PluginContext>("atterm:pluginContext", null as unknown as PluginContext);

// Menu items contributed by context-menu plugins. Populated on each right-click.
const pluginMenuItems = ref<MenuItem[]>([]);
const menuLinkHit = ref<LinkMatch | null>(null);
const hoveredURL = ref("");
function showLinkTarget(match: LinkMatch | null) {
  hoveredURL.value = match?.kind === "http" ? normalizeLinkMatch(match)?.text ?? "" : "";
}

let resizeObserver: ResizeObserver | null = null;
let linkProviderDisposer: { dispose(): void } | null = null;
let oscLinkController: TerminalOscLinkController | null = null;
let imagePreviewDisposer: TerminalImagePreviewController | null = null;
function resolveInputHistoryImage(
  text: string,
  submittedAtUnixMS: number,
  occurrence: number,
): SessionHistoryImagePreview | null {
  return imagePreviewDisposer?.resolveHistoryImage(text, submittedAtUnixMS, occurrence) ?? null;
}
function resolveInputHistoryAttachments(
  items: readonly SessionInputHistoryItem[],
): SessionHistoryImagePreview[][] {
  return imagePreviewDisposer?.resolveHistoryAttachments(items) ?? items.map(() => []);
}
let cachedHomeDir = "";
const menuRevealPath = computed(() => {
  if (!props.isLocalSession || !platform.pluginHost || !menuLinkHit.value) return null;
  const hit = normalizeLinkMatch(menuLinkHit.value);
  if (!hit || hit.kind === "http") return null;
  const cwd = liveCwd.value ?? props.currentCwd;
  return resolvePathForReveal(hit, cachedHomeDir, cwd);
});
// Press origin of the most recent left mousedown on the terminal grid, used to
// distinguish a plain link click from the end of a drag-select in mouseup.
let linkClickDownPos: { x: number; y: number } | null = null;
let copyKeyTarget: HTMLDivElement | null = null;
let imeInputTarget: HTMLTextAreaElement | null = null;
let desktopImeInputFlushTimer: number | null = null;
let pendingDesktopImeInputs: Array<{ payload: string; inputType: string }> = [];
let lastDesktopAcceptedKeydown: { key: string; at: number } | null = null;
let imeCompositionActive = false;
let lastDesktopImeCompositionEndAt: number | null = null;
let terminalTouchViewport: HTMLElement | null = null;
let selectionPressTimer: ReturnType<typeof setTimeout> | null = null;
let selectionPressAnchor: { x: number; y: number } | null = null;
let selectionDragAnchor: { start: number; end: number; row: number } | null = null;
let selectionEdgeScrollTimer: ReturnType<typeof setInterval> | null = null;
let selectionEdgeScrollDir: -1 | 1 | 0 = 0;
let lastBlockedTerminalTouchAt = 0;
let lastKeyboardControlPointerAt = 0;
let lastSoftKeyboardToggleAt = -Infinity;
let keyboardControlClickSuppressedUntil = 0;
let lastShortcutTouchActionAt = 0;
let softKeyboardOpenFocusTimers: number[] = [];
let keyboardScrollRestoreTimers: number[] = [];
let pendingKeyboardScrollPosition: ScrollPosition | null = null;
// Latched true as soon as the user touches / wheels the terminal viewport
// after a keyboard-open cycle starts. All snap-to-bottom + restore-to-bottom
// paths bail on this so the user's scroll intent wins over the mobile
// "keep prompt visible while soft keyboard animates" heuristic. Reset on
// showSoftKeyboard / hideSoftKeyboard (fresh cycle).
let userScrolledDuringKeyboardCycle = false;

// Touch-scroll debug instrumentation lives in lib/touchScrollDebug.ts;
// this component just latches the opt-in flag at mount and calls
// logTouch(...) at instrumented sites. touchState() stays here because
// it closes over reactive refs (selectionMode/imeFocused/etc.) that
// only exist inside setup.
function touchState() {
  return {
    selMode: selectionMode.value,
    imeFocused: imeFocused.value,
    softKeyboardOpen: softKeyboardOpen.value,
    softKeyboardOpening: softKeyboardOpening.value,
    keyboardWanted: keyboardWanted.value,
    userScrolledDuringKeyboardCycle,
    scrollTop: terminalTouchViewport?.scrollTop ?? null,
    scrollHeight: terminalTouchViewport?.scrollHeight ?? null,
    clientHeight: terminalTouchViewport?.clientHeight ?? null,
    activeEl: document.activeElement?.className || document.activeElement?.tagName || null,
  };
}
const LONG_PRESS_MS = 500;
const PRESS_JITTER_PX = 8;
const POST_PRESS_DRAG_PX = 4;
const EDGE_PX = 24;
const EDGE_SCROLL_LINES = 3;
const EDGE_SCROLL_INTERVAL_MS = 60;
const TOUCH_COMPAT_MOUSE_BLOCK_MS = 800;
const KEYBOARD_CONTROL_BLUR_GRACE_MS = 500;
const KEYBOARD_CONTROL_CLICK_SUPPRESS_MS = 800;
const KEYBOARD_SCROLL_RESTORE_DELAYS_MS = [80, 180, 360, 700];
const SOFT_KEYBOARD_TOGGLE_DEDUP_MS = 350;
const SOFT_KEYBOARD_OPEN_RETRY_DELAYS_MS = [60, 180, 360];
const SOFT_KEYBOARD_OPEN_GRACE_MS = 900;
const SHORTCUT_TAP_MOVE_PX = 10;

type ShortcutPointerState = {
  pointerId: number;
  startX: number;
  startY: number;
  cancelled: boolean;
};
let shortcutPointerState: ShortcutPointerState | null = null;

type KeyboardControlTouchState = {
  startX: number;
  startY: number;
  cancelled: boolean;
  scrollTarget: HTMLElement | null;
  startScrollLeft: number;
};
let keyboardControlTouchState: KeyboardControlTouchState | null = null;

type ScrollPosition = {
  viewportY: number;
  atBottom: boolean;
};

function isLiveTerminal(): boolean {
  return isAlive && term !== null && termContainer.value !== null;
}

const menuCanPaste = computed(() => isPasteAllowed(status.value, props.remotePermission));
const menuCanSend = computed(() =>
  canSendSelection({
    hasSelection: menuHasSelection.value,
    status: status.value,
    permission: props.remotePermission,
    isDriver: isDriver.value,
  }),
);
const menuCanResize = computed(() =>
  status.value === "attached" &&
  isDriver.value &&
  !props.resizeSuspended &&
  effectiveRemotePermission(props.remotePermission) !== "view",
);
const showAuxKeyBar = computed(() =>
  !platform.caps.wailsBindings && !platform.caps.localPty && auxKeys.value.length > 0
);
const auxKeysCanSend = computed(() =>
  isDriver.value && isPasteAllowed(status.value, props.remotePermission)
);
const snippetsCanSend = computed(() =>
  isDriver.value && isPasteAllowed(status.value, props.remotePermission)
);
const pasteBlobCanSend = computed(() =>
  auxKeysCanSend.value && effectiveRemotePermission(props.remotePermission) === "full"
);
const voiceCanSend = computed(() =>
  props.active &&
  status.value === "attached" &&
  isDriver.value &&
  effectiveRemotePermission(props.remotePermission) !== "view"
);
const voiceLocale = computed(() => resolvedLocale.value === "zh-CN" ? "zh-CN" : "en-US");
const canOpenPreview = computed(() =>
  Boolean(
    platform.servicePreview &&
    !props.isLocalSession &&
    isDriver.value &&
    status.value === "attached" &&
    effectiveRemotePermission(props.remotePermission) === "full",
  )
);
const canConfigurePreviewMappings = computed(() => platform.servicePreview?.supportsMappings !== false);
const bottomBarCount = computed(() =>
  previewViewActive.value ? 0 : (templatesHidden.value ? 0 : 1) + (showAuxKeyBar.value ? 1 : 0)
);
const terminalBottom = computed(() => `${bottomBarCount.value * 30}px`);
const templateBarBottom = computed(() => showAuxKeyBar.value ? "30px" : "0");
const voiceControlBottom = computed(() => (
  !templatesHidden.value && showAuxKeyBar.value ? "32px" : "2px"
));

function onVoiceToast(key: MessageKey): void {
  emit("toast", t(key));
}

function focusTerminalIfDriver() {
  if (!isDriver.value) return;
  term?.focus();
}

function clearPreviewReconnect(p: PreviewInstance): void {
  if (p.reconnectTimer !== null) {
    window.clearTimeout(p.reconnectTimer);
    p.reconnectTimer = null;
  }
  p.reconnecting = false;
}

// reconnectPreviewMapping re-establishes one mapping of one preview after its
// pipe died. The gateway keeps the same URL; we only mint a fresh lease
// (openService) and hand it to the Go side (rebind). Exponential backoff,
// capped at 8s like the main connection. Gives up (and closes that preview)
// when previewing is no longer possible or the gateway is gone.
async function reconnectPreviewMapping(gatewayId: string, index: number): Promise<void> {
  const rebind = platform.servicePreview?.rebind;
  if (!rebind) return;
  const backoff = [500, 1000, 2000, 4000, 8000];
  const p = previews.value.find((x) => x.id === gatewayId);
  if (!p) return;
  p.reconnecting = true;
  for (let attempt = 0; ; attempt++) {
    const current = previews.value.find((x) => x.id === gatewayId);
    if (!isAlive || !current || index < 0 || index >= current.ports.length) {
      if (current) clearPreviewReconnect(current);
      return;
    }
    if (!conn || !canOpenPreview.value) {
      await closePreview(gatewayId);
      return;
    }
    try {
      const opened = await conn.openService(current.ports[index], current.host);
      if (!isAlive || !previews.value.includes(current)) {
        conn.closeService(opened.serviceId);
        clearPreviewReconnect(current);
        return;
      }
      await rebind({
        gatewayId,
        mappingIndex: index,
        serviceId: opened.serviceId,
        clientTicket: opened.clientTicket,
        clientToHostKey: opened.clientToHostKey,
        hostToClientKey: opened.hostToClientKey,
        peerAttemptId: opened.peerAttemptId,
      });
      current.serviceIds[index] = opened.serviceId;
      clearPreviewReconnect(current);
      return;
    } catch (e) {
      const msg = errText(e);
      if (msg.includes("preview_gone") || msg.includes("relay is not connected")) {
        await closePreview(gatewayId);
        return;
      }
      const delay = backoff[Math.min(attempt, backoff.length - 1)];
      await new Promise<void>((resolve) => { current.reconnectTimer = window.setTimeout(resolve, delay); });
    }
  }
}

// closePreview tears down one preview (its gateway + leases) and updates the
// active view. Closing the active preview falls back to another preview, or the
// terminal when none remain.
async function closePreview(gatewayId: string): Promise<void> {
  const idx = previews.value.findIndex((p) => p.id === gatewayId);
  if (idx < 0) return;
  const [running] = previews.value.splice(idx, 1);
  clearPreviewReconnect(running);
  if (activePreviewId.value === gatewayId) {
    activePreviewId.value = previews.value[0]?.id ?? null;
  }
  for (const serviceId of running.serviceIds) conn?.closeService(serviceId);
  try {
    await platform.servicePreview?.stop(running.id);
  } catch (e) {
    logDebug("service-preview", "stop failed", { error: errText(e) });
  }
  await nextTick();
  if (!previewViewActive.value) safeFit();
}

// stopAllPreviews closes every running preview (used on teardown / permission
// loss). Kept as the "clean up everything" entry point.
async function stopAllPreviews(): Promise<void> {
  const running = previews.value.slice();
  for (const p of running) await closePreview(p.id);
}

function beginPreviewPortEntry(): void {
  if (previewBusy.value) return;
  if (!platform.servicePreview) {
    emit("toast", t("terminal.preview.desktopOnly"));
    return;
  }
  if (status.value !== "attached") {
    emit("toast", t("terminal.preview.requiresConnection"));
    return;
  }
  if (!isDriver.value) {
    emit("toast", t("terminal.preview.requiresDriver"));
    return;
  }
  if (effectiveRemotePermission(props.remotePermission) !== "full") {
    emit("toast", t("terminal.preview.requiresFullPermission"));
    return;
  }
  if (props.isLocalSession) return;
  previewPortEditing.value = true;
  nextTick(() => {
    previewPortInput.value?.focus();
    previewPortInput.value?.select();
  });
}

function normalizePreviewPathPrefix(raw: string, root: boolean): string | null {
  const value = raw.trim();
  if (root) return value === "" || value === "/" ? "" : null;
  if (!value.startsWith("/") || value.includes("?") || value.includes("#")) return null;
  const normalized = value.replace(/\/+$/, "");
  const segments = normalized.split("/");
  if (normalized === "" || segments.slice(1).some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return normalized;
}

function cancelPreviewPortEntry(): void {
  previewPortEditing.value = false;
  focusTerminalIfDriver();
}

function setPreviewTargetHost(value: string): void {
  if (value === "localhost" || value === "127.0.0.1" || value === "::1") {
    previewTargetHost.value = value;
  }
}

async function openPreview(): Promise<void> {
  if (!canOpenPreview.value || !conn || !platform.servicePreview || previewBusy.value) return;
  const enteredMappings = [
    { port: previewPortText.value.trim(), pathPrefix: "" },
    ...previewExtraMappings.value.map((mapping) => ({ port: mapping.port.trim(), pathPrefix: mapping.pathPrefix.trim() })),
  ];
  const ports = enteredMappings.map((mapping) => Number(mapping.port));
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
    emit("toast", t("terminal.preview.invalidPort"));
    nextTick(() => previewPortInput.value?.select());
    return;
  }
  const prefixes = enteredMappings.map((mapping, index) => normalizePreviewPathPrefix(mapping.pathPrefix, index === 0));
  if (prefixes.some((prefix) => prefix === null) || new Set(prefixes).size !== prefixes.length) {
    emit("toast", t("terminal.preview.invalidPathPrefix"));
    return;
  }
  const normalizedPrefixes = prefixes as string[];
  previewExtraMappings.value.forEach((mapping, index) => { mapping.pathPrefix = normalizedPrefixes[index + 1]; });
  // A new preview is appended, not replacing existing ones. If the same root
  // port is already previewed, just switch to it rather than opening a dup.
  const existing = previews.value.find((p) => p.port === ports[0] && p.host === previewTargetHost.value);
  if (existing) {
    activePreviewId.value = existing.id;
    previewPortEditing.value = false;
    return;
  }
  previewBusy.value = true;
  const openedServices: Array<Awaited<ReturnType<SessionConnection["openService"]>>> = [];
  try {
    for (const port of ports) {
      const opened = await conn.openService(port, previewTargetHost.value);
      openedServices.push(opened);
      if (!isAlive || !canOpenPreview.value) {
        conn.closeService(opened.serviceId);
        throw new Error(t("terminal.preview.noLongerAllowed"));
      }
    }
    const local = await platform.servicePreview.start({
      mappings: openedServices.map((service, index) => ({
        serviceId: service.serviceId,
        clientTicket: service.clientTicket,
        clientToHostKey: service.clientToHostKey,
        hostToClientKey: service.hostToClientKey,
        peerAttemptId: service.peerAttemptId,
        port: ports[index],
        pathPrefix: normalizedPrefixes[index] || undefined,
      })),
    });
    savePreviewDraft();
    if (!isAlive || !canOpenPreview.value) {
      for (const service of openedServices) conn.closeService(service.serviceId);
      await platform.servicePreview.stop(local.id);
      throw new Error(t("terminal.preview.noLongerAllowed"));
    }
    previews.value.push({
      id: local.id,
      url: local.url,
      port: ports[0],
      serviceIds: openedServices.map((service) => service.serviceId),
      ports,
      prefixes: normalizedPrefixes,
      host: previewTargetHost.value,
      reconnecting: false,
      reconnectTimer: null,
    });
    activePreviewId.value = local.id;
    previewPortEditing.value = false;
  } catch (e) {
    for (const service of openedServices) conn?.closeService(service.serviceId);
    emit("toast", t("terminal.preview.openFailed", { error: errText(e) }));
  } finally {
    previewBusy.value = false;
  }
}

function switchPreview(gatewayId: string): void {
  if (!previews.value.some((p) => p.id === gatewayId)) return;
  activePreviewId.value = gatewayId;
}

function showTerminal(): void {
  activePreviewId.value = null;
  nextTick(() => safeFit());
}

async function openPreviewInBrowser(): Promise<void> {
  const url = activePreview.value?.url;
  if (!url) return;
  try {
    await platform.system.openExternalURL(url);
  } catch (e) {
    logWarn("service-preview", "open external browser failed", { error: errText(e) });
    emit("toast", t("terminal.preview.browserOpenFailed"));
  }
}

async function copyPreviewURL(): Promise<void> {
  const url = activePreview.value?.url;
  if (!url) return;
  try {
    if (!await copyTextToClipboard(url, clipboardWriter)) {
      throw new Error("clipboard unavailable");
    }
    emit("toast", t("terminal.preview.urlCopied"));
  } catch (e) {
    logWarn("service-preview", "copy preview URL failed", { error: errText(e) });
    emit("toast", t("terminal.preview.copyFailed"));
  }
}

function focusTerminalForPaneActivation() {
  // Pane activation starts on mousedown, before the button's click fires.
  // Keep focus on a shortcut/snippet control for that interaction; stealing it
  // into xterm here can remove the popover before Run/Paste receives its click.
  if (shouldPreserveSoftKeyboardForControlPointer()) return;
  if (platform.caps.wailsBindings || platform.caps.localPty || keyboardWanted.value) {
    focusTerminalIfDriver();
  }
}

function syncTerminalInputMode() {
  if (term) term.options.disableStdin = !isDriver.value;
  if (!imeInputTarget) return;
  imeInputTarget.readOnly = !isDriver.value;
  imeInputTarget.tabIndex = isDriver.value ? 0 : -1;
  if (!isDriver.value) {
    clearSoftKeyboardOpenFocusTimers();
    softKeyboardOpening.value = false;
    keyboardWanted.value = false;
    if (document.activeElement === imeInputTarget) {
      imeInputTarget.blur();
      term?.blur();
    }
  }
}

function captureScrollPosition(): ScrollPosition | null {
  const buffer = term?.buffer.active;
  if (!buffer) return null;
  return {
    viewportY: buffer.viewportY,
    atBottom: buffer.viewportY >= buffer.baseY,
  };
}

function applyScrollPosition(scrollPosition: ScrollPosition | null) {
  logTouch("applyScrollPosition:entry", { scrollPosition, ...touchState() });
  if (!scrollPosition) return;
  if (!term || !isAlive) return;
  if (userScrolledDuringKeyboardCycle) { logTouch("applyScrollPosition:bailUserScrolled"); return; }
  if (scrollPosition.atBottom) {
    logTouch("applyScrollPosition:scrollToBottom");
    term.scrollToBottom();
  } else {
    logTouch("applyScrollPosition:scrollToLine", { line: scrollPosition.viewportY });
    term.scrollToLine(scrollPosition.viewportY);
  }
}

function onViewportUserScrollIntent() {
  logTouch("onViewportUserScrollIntent", { ...touchState() });
  userScrolledDuringKeyboardCycle = true;
  clearKeyboardScrollRestoreTimers();
  pendingKeyboardScrollPosition = null;
}

// Xterm 5.3 already handles touch scroll via Viewport.handleTouchStart +
// handleTouchMove (both registered on the .xterm root). We only need to
// signal user scroll intent so the soft-keyboard scroll-restore chain
// (up to ~1.6 s of forced snap-to-bottom) stops fighting the user's swipe.
// touchmove is the right signal (not touchstart — a plain tap to open the
// keyboard shouldn't count as "scroll intent"). Selection-drag path is
// unaffected because it also expresses itself through touchmove and its
// scroll updates should also short-circuit the restore chain.
function onTermTouchMoveForRestoreCancel(event: TouchEvent) {
  logTouch("onTermTouchMoveForRestoreCancel", {
    touches: event.touches.length,
    y: event.touches[0]?.pageY,
    ...touchState(),
  });
  onViewportUserScrollIntent();
}

function clearKeyboardScrollRestoreTimers() {
  for (const timer of keyboardScrollRestoreTimers) window.clearTimeout(timer);
  keyboardScrollRestoreTimers = [];
}

function clearSoftKeyboardOpenFocusTimers() {
  for (const timer of softKeyboardOpenFocusTimers) window.clearTimeout(timer);
  softKeyboardOpenFocusTimers = [];
}

function restorePendingKeyboardScrollPosition() {
  applyScrollPosition(pendingKeyboardScrollPosition);
}

function restoreScrollPositionAfterKeyboardToggle(scrollPosition: ScrollPosition | null) {
  if (!scrollPosition) return;
  clearKeyboardScrollRestoreTimers();
  pendingKeyboardScrollPosition = scrollPosition;
  const lastDelay = KEYBOARD_SCROLL_RESTORE_DELAYS_MS[KEYBOARD_SCROLL_RESTORE_DELAYS_MS.length - 1];
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      restorePendingKeyboardScrollPosition();
    });
  });
  for (const delay of KEYBOARD_SCROLL_RESTORE_DELAYS_MS) {
    keyboardScrollRestoreTimers.push(window.setTimeout(() => {
      restorePendingKeyboardScrollPosition();
      if (delay === lastDelay) {
        pendingKeyboardScrollPosition = null;
        keyboardScrollRestoreTimers = [];
      }
    }, delay));
  }
}

function hideSoftKeyboard() {
  const scrollPosition = captureScrollPosition();
  clearSoftKeyboardOpenFocusTimers();
  clearSnippetCloseTimer();
  softKeyboardOpening.value = false;
  keyboardWanted.value = false;
  imeInputTarget?.blur();
  term?.blur();
  void platform.system.hideSoftKeyboard?.();
  userScrolledDuringKeyboardCycle = false;
  restoreScrollPositionAfterKeyboardToggle(scrollPosition);
}

function scrollToBottomForKeyboardOpen() {
  logTouch("scrollToBottomForKeyboardOpen:entry", { ...touchState() });
  if (!term) return;
  if (userScrolledDuringKeyboardCycle) { logTouch("scrollToBottomForKeyboardOpen:bailUserScrolled"); return; }
  term.scrollToBottom();
  restoreScrollPositionAfterKeyboardToggle({
    viewportY: term.buffer.active.baseY,
    atBottom: true,
  });
}

function showSoftKeyboard() {
  if (!isDriver.value) return;
  userScrolledDuringKeyboardCycle = false;
  keyboardWanted.value = true;
  scheduleSoftKeyboardOpenFocusRetries();
  scrollToBottomForKeyboardOpen();
  focusTerminalIfDriver();
}

function scheduleSoftKeyboardOpenFocusRetries() {
  clearSoftKeyboardOpenFocusTimers();
  softKeyboardOpening.value = true;
  for (const delay of SOFT_KEYBOARD_OPEN_RETRY_DELAYS_MS) {
    softKeyboardOpenFocusTimers.push(window.setTimeout(() => {
      if (!keyboardWanted.value) return;
      if (!imeFocused.value) focusTerminalIfDriver();
      scrollToBottomForKeyboardOpen();
    }, delay));
  }
  softKeyboardOpenFocusTimers.push(window.setTimeout(() => {
    softKeyboardOpening.value = false;
    if (!imeFocused.value) keyboardWanted.value = false;
    softKeyboardOpenFocusTimers = [];
  }, SOFT_KEYBOARD_OPEN_GRACE_MS));
}

function onKeyboardControlPointerDown() {
  lastKeyboardControlPointerAt = Date.now();
}

function keyboardControlTouchDistanceSquared(touch: Touch) {
  if (!keyboardControlTouchState) return 0;
  const dx = touch.clientX - keyboardControlTouchState.startX;
  const dy = touch.clientY - keyboardControlTouchState.startY;
  return dx * dx + dy * dy;
}

function onKeyboardControlTouchStart(event: TouchEvent) {
  onKeyboardControlPointerDown();
  const touch = event.touches[0];
  keyboardControlTouchState = touch
    ? { startX: touch.clientX, startY: touch.clientY, cancelled: false, scrollTarget: null, startScrollLeft: 0 }
    : null;
}

function onAuxKeyboardControlTouchStart(event: TouchEvent) {
  onKeyboardControlTouchStart(event);
  if (!keyboardControlTouchState) return;
  const target = event.currentTarget instanceof Element
    ? event.currentTarget.closest('.aux-key-scroll')
    : null;
  if (!(target instanceof HTMLElement)) return;
  keyboardControlTouchState.scrollTarget = target;
  keyboardControlTouchState.startScrollLeft = target.scrollLeft;
}

function onKeyboardControlTouchMove(event: TouchEvent) {
  if (!keyboardControlTouchState) return;
  const touch = event.touches[0];
  if (!touch) return;
  const scrollTarget = keyboardControlTouchState.scrollTarget;
  if (scrollTarget) {
    scrollTarget.scrollLeft = keyboardControlTouchState.startScrollLeft + keyboardControlTouchState.startX - touch.clientX;
  }
  if (keyboardControlTouchDistanceSquared(touch) > SHORTCUT_TAP_MOVE_PX * SHORTCUT_TAP_MOVE_PX) {
    keyboardControlTouchState.cancelled = true;
  }
}

function onKeyboardControlTouchCancel() {
  keyboardControlTouchState = null;
}

function shouldRunKeyboardControlTouchAction(event: TouchEvent) {
  const touch = event.changedTouches[0];
  const shouldRun =
    keyboardControlTouchState !== null &&
    !keyboardControlTouchState.cancelled &&
    (!touch || keyboardControlTouchDistanceSquared(touch) <= SHORTCUT_TAP_MOVE_PX * SHORTCUT_TAP_MOVE_PX);
  keyboardControlTouchState = null;
  return shouldRun;
}

function onKeyboardControlTouchEnd(event: TouchEvent, action: () => void) {
  onKeyboardControlPointerDown();
  if (!shouldRunKeyboardControlTouchAction(event)) return;
  event.preventDefault();
  keyboardControlClickSuppressedUntil = Date.now() + KEYBOARD_CONTROL_CLICK_SUPPRESS_MS;
  action();
}

function onKeyboardControlClick(action: () => void) {
  if (Date.now() < keyboardControlClickSuppressedUntil) return;
  action();
}

function shouldPreserveSoftKeyboardForControlPointer() {
  return Date.now() - lastKeyboardControlPointerAt <= KEYBOARD_CONTROL_BLUR_GRACE_MS;
}

function shouldRunSoftKeyboardToggle() {
  const now = Date.now();
  if (now - lastSoftKeyboardToggleAt < SOFT_KEYBOARD_TOGGLE_DEDUP_MS) return false;
  lastSoftKeyboardToggleAt = now;
  return true;
}

function toggleSoftKeyboard() {
  if (!shouldRunSoftKeyboardToggle()) return;
  if (softKeyboardCollapsed.value) {
    showSoftKeyboard();
  } else {
    hideSoftKeyboard();
  }
}

function shortcutPointerDistanceSquared(event: PointerEvent) {
  if (!shortcutPointerState) return 0;
  const dx = event.clientX - shortcutPointerState.startX;
  const dy = event.clientY - shortcutPointerState.startY;
  return dx * dx + dy * dy;
}

function onShortcutPointerDown(event: PointerEvent) {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if (event.pointerType === "touch") return;
  event.stopPropagation();
  shortcutPointerState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    cancelled: false,
  };
}

function onShortcutPointerMove(event: PointerEvent) {
  if (!shortcutPointerState || shortcutPointerState.pointerId !== event.pointerId) return;
  if (shortcutPointerDistanceSquared(event) > SHORTCUT_TAP_MOVE_PX * SHORTCUT_TAP_MOVE_PX) {
    shortcutPointerState.cancelled = true;
  }
}

function clearShortcutPointerState(event?: PointerEvent) {
  if (event) event.stopPropagation();
  shortcutPointerState = null;
}

function onShortcutPointerCancel(event: PointerEvent) {
  if (!shortcutPointerState || shortcutPointerState.pointerId !== event.pointerId) return;
  clearShortcutPointerState(event);
}

function shouldSendShortcutPointer(event: PointerEvent) {
  if (!shortcutPointerState || shortcutPointerState.pointerId !== event.pointerId) return false;
  event.preventDefault();
  event.stopPropagation();
  if (Date.now() - lastShortcutTouchActionAt < KEYBOARD_CONTROL_CLICK_SUPPRESS_MS) {
    clearShortcutPointerState(event);
    return false;
  }
  const shouldSend =
    !shortcutPointerState.cancelled &&
    shortcutPointerDistanceSquared(event) <= SHORTCUT_TAP_MOVE_PX * SHORTCUT_TAP_MOVE_PX;
  clearShortcutPointerState(event);
  return shouldSend;
}

function handleViewerKeydown(event: KeyboardEvent) {
  if (isDriver.value) return; // driver mode passes through
  // Only fire for the pane the user is actually looking at. Multiple
  // TerminalView instances all register this document listener; without
  // this gate a viewer-mode pane in a background tab would grab Space
  // meant for the foreground pane / input.
  if (!props.active) return;
  // Skip when the user is typing in an editable target (sidebar search,
  // settings, etc.) — Space belongs to that input, not us.
  const t = event.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  // Only intercept bare space (no modifiers) so Cmd+C copy, arrow-key scroll,
  // and other existing shortcuts still work in viewer mode. disableStdin on
  // the terminal already blocks the IN forwarding path for other keys.
  if (event.key === " " && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    takeControl();
  }
}

function takeControl() {
  if (isDriver.value || !conn || status.value === "ended" || status.value === "error") return;
  try {
    feedback.requestTakeControl(() => conn!.claimDriver());
  } catch (error) {
    logWarn("term", "failed to take control", { error: errText(error) });
    emit("toast", t("terminal.connectionError"));
  }
}

async function handleCopyShortcut(e: KeyboardEvent) {
  if (!term || !isTerminalCopyShortcut(e)) return;
  e.preventDefault();
  e.stopPropagation();
  try {
    await copyTerminalSelection(term, clipboardWriter);
  } catch (err) {
    logWarn("term", "failed to copy terminal selection", { error: errText(err) });
  }
}

async function handleCtrlVKeydownPaste(e: KeyboardEvent) {
  if (!term || !conn || !isCtrlVKeydownPaste(e)) return;
  // Stop xterm from also forwarding `\x16` to the PTY (the TUI would
  // otherwise also read the clipboard and we'd double-paste).
  e.preventDefault();
  e.stopPropagation();
  if (pasteBusy.value) return;
  pasteBusy.value = true;
  try {
    const result = await pasteFromClipboard({
      term,
      conn,
      sessionId: props.sessionId,
      status: status.value,
      remotePermission: props.remotePermission,
    });
    if (!result.ok && (result.reasonKey || result.reason)) {
      emit("toast", result.reasonKey ? t(result.reasonKey) : result.reason!);
    }
  } catch (err) {
    logWarn("term", "failed to paste on Ctrl+V", { error: errText(err) });
  } finally {
    pasteBusy.value = false;
  }
}

async function handleImagePaste(e: ClipboardEvent) {
  const html = e.clipboardData?.getData("text/html") ?? "";
  if (html.includes("data-atterm-input-history")) {
    e.preventDefault();
    e.stopPropagation();
    if (!term || !conn || pasteBusy.value) return;
    if (!isDriver.value) {
      emit("toast", t("terminal.pasteSessionNotWritable"));
      return;
    }
    pasteBusy.value = true;
    try {
      const result = await pasteHistoryHTML({ term, conn, sessionId: props.sessionId,
        status: status.value, remotePermission: props.remotePermission }, html);
      if (!result?.ok) emit("toast", t(result?.reasonKey ?? "terminal.pasteFailed"));
    } catch {
      emit("toast", t("terminal.pasteFailed"));
    } finally {
      pasteBusy.value = false;
    }
    return;
  }
  if (!pasteBlobCanSend.value) return;
  const items = Array.from(e.clipboardData?.items || []);
  const anyFile = items.find((i) => i.kind === "file");
  if (!anyFile) return;
  e.preventDefault();
  e.stopPropagation();
  const activeTerm = term;
  const activeConn = conn;
  if (!activeTerm || !activeConn) return;
  try {
    // In a local session, the NSPasteboard often carries the original file
    // URL (Finder Copy). dispatchPastedFile probes for those paths via the
    // Wails bridge and injects them straight into xterm, skipping the
    // PASTE_FILE upload so the shell sees the source path — not the
    // paste-files/<sid>/ inbox that the "remote clients" inbox semantics
    // still label as remote-received.
    await dispatchPastedFile({
      items,
      isLocalSession: props.isLocalSession ?? true,
      conn: {
        sendPasteImage: async (blob, filename) => {
          pasteImageBus.emit(blob, filename);
          return sendWithTerminalImagePreview(
            blob,
            filename,
            props.sessionId,
            () => activeConn.sendPasteImage(blob, filename),
          );
        },
        sendPasteFile: (blob, filename) => activeConn.sendPasteFile(blob, filename),
      },
      paste: (s) => activeTerm.paste(s),
      getLocalPaths: async () => {
        try {
          return (await GetPasteboardFileURLs()) ?? [];
        } catch (err) {
          logWarn("term", "GetPasteboardFileURLs failed", { error: errText(err) });
          return [];
        }
      },
      onFileToast: (name, size) => pasteFileBus.emit(name, size),
    });
  } catch (err) {
    logWarn("term", "paste dispatch failed", { error: errText(err) });
  }
}

// iOS on-screen keyboards send some direct text (notably Chinese 9-key
// punctuation, numbers, and space) through the textarea `input` event without
// xterm forwarding it. Take over only the non-composition insertText case so
// pinyin -> Hanzi composition remains xterm-owned.
//
function isDesktopImeTakeover(): boolean {
  return platform.caps.wailsBindings || platform.caps.localPty;
}

// xterm 5.3 reconstructs keyCode-229 input by diffing its hidden textarea in
// timers that race keyup clearing. Desktop IMEs can therefore merge, duplicate,
// or drop fast keystrokes. installTerminalKeyHandler blocks that path; this
// capture-phase handler is the sender for the corresponding input event.
// It lives on the pane ancestor so it always runs before xterm's textarea
// listener, including WebKit's input-before-keydown ordering.
//
// WebKit also emits an `insertText` input for an ordinary physical key. In
// that case xterm has already sent the byte from keydown, so forwarding the
// input would duplicate it (most visibly, one Space becomes two). The input
// is held for one task so a following keydown can claim it; keydowns that
// arrive first are matched immediately.
function flushPendingDesktopImeInputs(): void {
  desktopImeInputFlushTimer = null;
  const pending = pendingDesktopImeInputs;
  pendingDesktopImeInputs = [];
  const now = performance.now();
  const keydown = lastDesktopAcceptedKeydown;
  for (const item of pending) {
    if (
      keydown &&
      now - keydown.at < 100 &&
      desktopImeInputMatchesKeydown(item.payload, item.inputType, keydown.key)
    ) {
      continue;
    }
    sendDesktopImePayload(item.payload);
  }
}

function scheduleDesktopImeInputFlush(): void {
  if (desktopImeInputFlushTimer !== null) return;
  desktopImeInputFlushTimer = window.setTimeout(flushPendingDesktopImeInputs, 0);
}

function noteDesktopAcceptedKeydown(event: KeyboardEvent): void {
  if (!isDesktopImeTakeover()) return;
  const now = performance.now();
  lastDesktopAcceptedKeydown = { key: event.key, at: now };
  const index = pendingDesktopImeInputs.findIndex((item) =>
    desktopImeInputMatchesKeydown(item.payload, item.inputType, event.key),
  );
  if (index >= 0) pendingDesktopImeInputs.splice(index, 1);
}

function sendDesktopImePayload(payload: string): void {
  if (!auxKeysCanSend.value) return;
  terminalInputSender.send(payload);
  term?.scrollToBottom();
  if (promptSuggestionActive.value) {
    try {
      promptDraftTracker.feed(payload);
      refreshPromptSuggestions();
    } catch (err) {
      logWarn("prompt-suggest", "desktop IME draft tracking failed", { error: errText(err) });
      promptSuggestionController.dismiss();
    }
  }
}

function onDesktopImeCompositionStart(event: CompositionEvent): void {
  if (!imeInputTarget || event.target !== imeInputTarget) return;
  imeCompositionActive = true;
  lastDesktopImeCompositionEndAt = null;
}

function onDesktopImeCompositionEnd(event: CompositionEvent): void {
  if (!imeInputTarget || event.target !== imeInputTarget) return;
  imeCompositionActive = false;
  lastDesktopImeCompositionEndAt = performance.now();
}

function onDesktopImeInput(event: InputEvent) {
  if (!isDesktopImeTakeover()) return;
  if (!imeInputTarget || event.target !== imeInputTarget) return;
  const payload = desktopImeInputPayload(event, {
    compositionActive: imeCompositionActive,
    compositionEndedAt: lastDesktopImeCompositionEndAt,
    now: performance.now(),
  });
  if (payload === null || !auxKeysCanSend.value) return;
  event.stopPropagation();
  imeInputTarget.value = "";
  const keydown = lastDesktopAcceptedKeydown;
  const now = performance.now();
  if (
    keydown &&
    now - keydown.at < 100 &&
    desktopImeInputMatchesKeydown(payload, event.inputType, keydown.key)
  ) {
    return;
  }
  pendingDesktopImeInputs.push({ payload, inputType: event.inputType });
  scheduleDesktopImeInputFlush();
}

// Desktop uses the ancestor-level takeover above. Plain physical-keyboard
// input still belongs to xterm's keydown path, so the mobile textarea handler
// must remain disabled there or one space would be sent twice.
function onImeInput(event: InputEvent) {
  if (isDesktopImeTakeover()) return;
  if (event.inputType !== "insertText") return;
  if (event.isComposing || imeCompositionActive) return;
  const data = event.data;
  if (!data) return;
  if (!auxKeysCanSend.value) return;
  event.stopImmediatePropagation();
  terminalInputSender.send(data);
  const target = event.target as HTMLTextAreaElement | null;
  if (target && "value" in target) target.value = "";
}

function onImeFocus(event: FocusEvent) {
  logTouch("onImeFocus", { keyboardWanted: keyboardWanted.value, isDriver: isDriver.value });
  closeSnippets();
  imeFocused.value = true;
  if (isDriver.value) {
    if (keyboardWanted.value) scrollToBottomForKeyboardOpen();
    return;
  }
  const target = event.target as HTMLTextAreaElement | null;
  target?.blur();
  term?.blur();
}

function onImeBlur() {
  logTouch("onImeBlur", { keyboardWanted: keyboardWanted.value });
  imeFocused.value = false;
  if (keyboardWanted.value && shouldPreserveSoftKeyboardForControlPointer()) {
    scheduleSoftKeyboardOpenFocusRetries();
    return;
  }
  if (keyboardWanted.value && softKeyboardOpening.value) return;
  keyboardWanted.value = false;
}

function shouldBlockTerminalPointerFocus(event: PointerEvent) {
  if (platform.caps.wailsBindings || platform.caps.localPty) return false;
  if (event.pointerType === "mouse") return false;
  return true;
}

function shouldBlockTerminalTouchFocus(event: TouchEvent) {
  if (platform.caps.wailsBindings || platform.caps.localPty) return false;
  return event.touches.length > 0;
}

function shouldHideSoftKeyboardForTerminalPointer(event: PointerEvent) {
  if (platform.caps.wailsBindings || platform.caps.localPty) return false;
  if (!softKeyboardOpen.value) return false;
  if (event.pointerType === "mouse") return false;
  return true;
}

function onTermPointerDown(event: PointerEvent) {
  logTouch("onTermPointerDown:entry", {
    pointerType: event.pointerType,
    y: event.clientY,
    target: (event.target as Element | null)?.className || (event.target as Element | null)?.tagName || null,
    ...touchState(),
  });
  const shouldHideKeyboard = shouldHideSoftKeyboardForTerminalPointer(event);
  const shouldBlockFocus = shouldBlockTerminalPointerFocus(event);
  logTouch("onTermPointerDown:decision", { shouldHideKeyboard, shouldBlockFocus });
  if (shouldHideKeyboard || shouldBlockFocus) lastBlockedTerminalTouchAt = Date.now();
  if (imeFocused.value && imeInputTarget && document.activeElement === imeInputTarget) {
    if (shouldHideKeyboard) {
      event.preventDefault();
      event.stopPropagation();
      hideSoftKeyboard();
      onSelectionPointerDown(event);
    }
    return;
  }
  if (shouldHideKeyboard) {
    event.preventDefault();
    event.stopPropagation();
    hideSoftKeyboard();
    onSelectionPointerDown(event);
    return;
  }
  if (shouldBlockFocus) {
    event.preventDefault();
    event.stopPropagation();
  }
  onSelectionPointerDown(event);
}

function onTermTouchStart(event: TouchEvent) {
  logTouch("onTermTouchStart:entry", {
    touches: event.touches.length,
    y: event.touches[0]?.pageY,
    target: (event.target as Element | null)?.className || (event.target as Element | null)?.tagName || null,
    ...touchState(),
  });
  if (!shouldBlockTerminalTouchFocus(event)) { logTouch("onTermTouchStart:earlyReturn:!shouldBlockTerminalTouchFocus"); return; }
  lastBlockedTerminalTouchAt = Date.now();
  if (!softKeyboardOpen.value) { logTouch("onTermTouchStart:earlyReturn:!softKeyboardOpen"); return; }
  logTouch("onTermTouchStart:hideKeyboardBranch", { ...touchState() });
  // preventDefault alone stops the default focus that would reopen the
  // on-screen keyboard; hideSoftKeyboard blurs the IME textarea. We do NOT
  // stopPropagation — xterm's own touchstart (registered on .xterm root,
  // a descendant of .term) needs to fire so Viewport._lastTouchY is
  // initialized against THIS touch's pageY. Without that init, xterm's
  // subsequent touchmove computes delta against 0 and scroll clamps to
  // top, and the user sees "first swipe does nothing." This path fires
  // whenever softKeyboardOpen is true, which includes cases where iOS
  // dropped a blur event and imeFocused is stale — so blanket
  // stopPropagation here made those swipes intermittently dead too.
  // Xterm's touchstart is passive (preventDefault a no-op there) and
  // does not focus anything, so letting it through is safe.
  event.preventDefault();
  hideSoftKeyboard();
}

function onTermMouseDown(event: MouseEvent) {
  // Record the press origin so onTerminalMouseUp can tell a plain click on a
  // link from the tail of a drag-select. Done before any early return so it
  // runs on desktop (wails/localPty) too.
  if (event.button === 0) linkClickDownPos = { x: event.clientX, y: event.clientY };
  if (platform.caps.wailsBindings || platform.caps.localPty) return;
  if (Date.now() - lastBlockedTerminalTouchAt > TOUCH_COMPAT_MOUSE_BLOCK_MS) return;
  event.preventDefault();
  event.stopPropagation();
}

function stopTerminalTouchMove(event: TouchEvent) {
  event.stopPropagation();
}

function clearSelectionPressTimer() {
  if (!selectionPressTimer) return;
  clearTimeout(selectionPressTimer);
  selectionPressTimer = null;
}

function resolveSelectionViewport(event?: Event): HTMLElement | null {
  if (terminalTouchViewport && document.contains(terminalTouchViewport)) return terminalTouchViewport;
  const target = event?.target as HTMLElement | null;
  const fromTarget = target?.closest?.(".xterm-viewport") as HTMLElement | null;
  terminalTouchViewport = fromTarget ?? termContainer.value?.querySelector<HTMLElement>(".xterm-viewport") ?? null;
  return terminalTouchViewport;
}

function exitSelection() {
  if (term) {
    try { term.clearSelection(); } catch { /* ignore stale xterm selection */ }
    syncTerminalInputMode();
  }
  if (terminalTouchViewport) terminalTouchViewport.style.touchAction = "pan-y";
  selectionPopover.value.visible = false;
  selectionMode.value = "idle";
  clearSelectionPressTimer();
  selectionPressAnchor = null;
  selectionDragAnchor = null;
  stopSelectionEdgeScroll();
}

function readSelectionBbox(pos: { start: { x: number; y: number }; end: { x: number; y: number } }) {
  if (!term || !terminalTouchViewport) return null;
  const { width: cw, height: ch } = readXtermCellSize(term);
  if (!cw || !ch) return null;
  const rect = terminalTouchViewport.getBoundingClientRect();
  const scrollTop = terminalTouchViewport.scrollTop ?? 0;
  const left = rect.left + pos.start.x * cw;
  const top = rect.top + pos.start.y * ch - scrollTop;
  const width = pos.start.y === pos.end.y ? (pos.end.x - pos.start.x) * cw : rect.width;
  const height = (pos.end.y - pos.start.y + 1) * ch;
  return { x: left, y: top, width, height };
}

function updateSelectionPopoverFromSelection() {
  if (!term) return;
  const pos = term.getSelectionPosition?.();
  if (!pos) {
    selectionPopover.value.visible = false;
    return;
  }
  const dim = readSelectionBbox(pos);
  if (!dim) {
    selectionPopover.value.visible = false;
    return;
  }
  const popoverHeight = 28;
  const fitsAbove = dim.y - 6 - popoverHeight >= 8;
  selectionPopover.value.arrowDir = fitsAbove ? "down" : "up";
  selectionPopover.value.x = dim.x + dim.width / 2;
  selectionPopover.value.y = fitsAbove
    ? (window.innerHeight - dim.y + 6)
    : (dim.y + dim.height + 6);
  selectionPopover.value.visible = true;
}

function onSelectionPointerDown(event: PointerEvent) {
  logTouch("onSelectionPointerDown:entry", {
    pointerType: event.pointerType,
    isPrimary: event.isPrimary,
    y: event.clientY,
    ...touchState(),
  });
  if (!auxKeysCanSend.value || !term) { logTouch("onSelectionPointerDown:earlyReturn"); return; }
  if (selectionMode.value === "selecting" || selectionMode.value === "dragging") {
    exitSelection();
  }
  const viewport = resolveSelectionViewport(event);
  if (!viewport) return;
  selectionPressAnchor = { x: event.clientX, y: event.clientY };
  selectionMode.value = "pressing";
  clearSelectionPressTimer();
  selectionPressTimer = setTimeout(() => {
    selectionPressTimer = null;
    if (selectionMode.value !== "pressing" || !selectionPressAnchor || !term) return;
    const hit = cellCoordsAt(selectionPressAnchor.x, selectionPressAnchor.y, term, viewport);
    if (!hit) {
      selectionMode.value = "idle";
      return;
    }
    let line = "";
    try {
      line = term.buffer.active.getLine(hit.row)?.translateToString(true) ?? "";
    } catch {
      line = "";
    }
    const boundary = wordBoundaryAt(line, hit.col);
    if (boundary.len === 0) {
      selectionMode.value = "idle";
      return;
    }
    try {
      term.select(boundary.start, hit.row, boundary.len);
    } catch {
      selectionMode.value = "idle";
      return;
    }
    term.options.disableStdin = true;
    viewport.style.touchAction = "none";
    selectionMode.value = "selecting";
    selectionDragAnchor = {
      start: boundary.start,
      end: boundary.start + boundary.len - 1,
      row: hit.row,
    };
    updateSelectionPopoverFromSelection();
  }, LONG_PRESS_MS);
}

function onSelectionPointerMove(event: PointerEvent) {
  if (isTouchDebugEnabled() && selectionMode.value !== "idle") {
    logTouch("onSelectionPointerMove", { selMode: selectionMode.value, y: event.clientY });
  }
  if (selectionMode.value === "pressing" && selectionPressAnchor) {
    const dx = event.clientX - selectionPressAnchor.x;
    const dy = event.clientY - selectionPressAnchor.y;
    if (dx * dx + dy * dy > PRESS_JITTER_PX * PRESS_JITTER_PX) {
      clearSelectionPressTimer();
      selectionMode.value = "idle";
      selectionPressAnchor = null;
    }
    return;
  }
  if (selectionMode.value !== "selecting" && selectionMode.value !== "dragging") return;
  if (!term || !terminalTouchViewport || !selectionDragAnchor || !selectionPressAnchor) return;
  if (selectionMode.value === "selecting") {
    const dx = event.clientX - selectionPressAnchor.x;
    const dy = event.clientY - selectionPressAnchor.y;
    if (dx * dx + dy * dy < POST_PRESS_DRAG_PX * POST_PRESS_DRAG_PX) return;
    selectionMode.value = "dragging";
  }
  const current = cellCoordsAt(event.clientX, event.clientY, term, terminalTouchViewport);
  if (!current) return;
  const [rowStart, rowEnd] = selectionDragAnchor.row <= current.row
    ? [selectionDragAnchor.row, current.row]
    : [current.row, selectionDragAnchor.row];
  try {
    if (rowStart === rowEnd) {
      const colStart = Math.min(selectionDragAnchor.start, current.col);
      const colEnd = Math.max(selectionDragAnchor.end, current.col);
      term.select(colStart, rowStart, colEnd - colStart + 1);
    } else {
      term.selectLines(rowStart, rowEnd);
    }
  } catch {
    /* keep previous selection */
  }
  const rect = terminalTouchViewport.getBoundingClientRect();
  let dir: -1 | 1 | 0 = 0;
  if (event.clientY - rect.top < EDGE_PX) dir = -1;
  else if (rect.bottom - event.clientY < EDGE_PX) dir = 1;
  if (dir === 0) stopSelectionEdgeScroll();
  else ensureSelectionEdgeScroll(dir);
}

function onSelectionPointerUp() {
  if (selectionMode.value === "pressing") {
    clearSelectionPressTimer();
    selectionMode.value = "idle";
    selectionPressAnchor = null;
    return;
  }
  if (selectionMode.value === "dragging") {
    selectionMode.value = "selecting";
    selectionDragAnchor = null;
    stopSelectionEdgeScroll();
    updateSelectionPopoverFromSelection();
  }
}

function onSelectionPointerCancel() {
  stopSelectionEdgeScroll();
  selectionDragAnchor = null;
  if (selectionMode.value === "pressing") {
    clearSelectionPressTimer();
    selectionMode.value = "idle";
    selectionPressAnchor = null;
    return;
  }
  if (selectionMode.value === "dragging") selectionMode.value = "selecting";
}

function onSelectionViewportScroll() {
  if (selectionMode.value !== "idle") exitSelection();
}

function ensureSelectionEdgeScroll(dir: -1 | 1) {
  if (selectionEdgeScrollDir === dir && selectionEdgeScrollTimer) return;
  stopSelectionEdgeScroll();
  selectionEdgeScrollDir = dir;
  selectionEdgeScrollTimer = setInterval(() => {
    try { term?.scrollLines(dir * EDGE_SCROLL_LINES); } catch { /* ignore */ }
  }, EDGE_SCROLL_INTERVAL_MS);
}

function stopSelectionEdgeScroll() {
  if (selectionEdgeScrollTimer) {
    clearInterval(selectionEdgeScrollTimer);
    selectionEdgeScrollTimer = null;
  }
  selectionEdgeScrollDir = 0;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (shouldHideSoftKeyboardForDocumentPointer(event)) hideSoftKeyboard();
  if (snippetsOpen.value) {
    const target = event.target;
    if (!(target instanceof Node) || (!snippetTriggerRef.value?.contains(target) && !snippetPanelRef.value?.contains(target))) {
      closeSnippets();
    }
  }
  if (templateConfirmOpen.value) {
    const target = event.target as Element | null;
    if (!target?.closest?.(".template-confirm-panel, .template-bar")) cancelTemplateSend();
  }
  if (selectionMode.value === "idle") return;
  const target = event.target as Element | null;
  const viewport = terminalTouchViewport ?? termContainer.value?.querySelector<HTMLElement>(".xterm-viewport");
  if (target && viewport?.contains(target)) return;
  if (target && typeof target.closest === "function" && target.closest('[data-testid="selection-popover"]')) return;
  exitSelection();
}

function isKeyboardControlSurface(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('.template-bar, .aux-key-bar, .template-confirm-panel, .paste-confirm-panel'));
}

function shouldHideSoftKeyboardForDocumentPointer(event: PointerEvent) {
  if (platform.caps.wailsBindings || platform.caps.localPty) return false;
  if (!softKeyboardOpen.value) return false;
  if (event.pointerType === "mouse") return false;
  return !isKeyboardControlSurface(event.target);
}

async function onSelectionCopy() {
  if (!term || selectionPopover.value.copying) {
    exitSelection();
    return;
  }
  selectionPopover.value.copying = true;
  let copied = false;
  try {
    copied = await copyTerminalSelection(term, clipboardWriter);
  } catch (err) {
    logWarn("term", "selection copy failed", { error: errText(err) });
  } finally {
    selectionPopover.value.copying = false;
  }
  emit("toast", copied ? t("mobile.selection.copied") : t("mobile.selection.copyFailed"));
  exitSelection();
}

function onSelectionSend() {
  if (!term || !conn || selectionPopover.value.sending) {
    exitSelection();
    return;
  }
  selectionPopover.value.sending = true;
  try {
    terminalSelectionSender.sendSelection(term.getSelection());
  } finally {
    selectionPopover.value.sending = false;
    exitSelection();
  }
}

function closeContextMenu() {
  contextMenuGeneration++;
  menuOpen.value = false;
  pluginMenuItems.value = [];
  menuLinkHit.value = null;
}

let contextMenuGeneration = 0;

async function positionContextMenu() {
  await nextTick();
  if (!menuOpen.value || !menuRef.value) return;
  const rect = menuRef.value.getBoundingClientRect();
  const pos = clampContextMenuPosition(
    menuAnchorX,
    menuAnchorY,
    rect.width,
    rect.height,
    window.innerWidth,
    window.innerHeight,
  );
  menuX.value = pos.left;
  menuY.value = pos.top;
}

let menuAnchorX = 0;
let menuAnchorY = 0;

async function openContextMenu(e: MouseEvent) {
  if (!term) return;
  const request = ++contextMenuGeneration;
  const selection = term.getSelection();
  menuHasSelection.value = !!selection;
  menuAnchorX = e.clientX;
  menuAnchorY = e.clientY;
  menuX.value = e.clientX;
  menuY.value = e.clientY;
  pluginMenuItems.value = [];
  menuLinkHit.value = computeLinkHit(e);
  menuOpen.value = true;
  await positionContextMenu();

  // Collect context-menu plugin items and append after the menu is shown.
  if (pluginContext) {
    const cfgStore = usePluginConfigStore();
    const enabledPlugins: ContextMenuPlugin[] = [];
    for (const d of descriptorsForSlot("context-menu")) {
      if (!cfgStore.isPluginEnabled(d.id)) continue;
      try {
        const mod = await d.load();
        enabledPlugins.push((mod as { default: ContextMenuPlugin }).default);
      } catch (err) {
        logError("term", "failed to load context-menu plugin", { plugin: d.id, error: errText(err) });
      }
    }
    const items = await collectContextMenuItems(enabledPlugins, pluginContext, selection);
    if (request !== contextMenuGeneration || !menuOpen.value) return;
    pluginMenuItems.value = items;
    await positionContextMenu();
  }
}

function onDocumentMouseDown(e: MouseEvent) {
  if (!menuOpen.value) return;
  const target = e.target;
  if (target instanceof Node && menuRef.value?.contains(target)) return;
  closeContextMenu();
}

function onDocumentKeyDown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    closeContextMenu();
    closeSnippets();
  }
}

function getTerminalGridElement(): HTMLElement | null {
  const root = term?.element;
  return (
    root?.querySelector<HTMLElement>(".xterm-rows") ??
    root?.querySelector<HTMLElement>(".xterm-screen") ??
    termContainer.value
  );
}

// The OSC handler already has the explicit URI. Other event paths fetch it
// from the same live cell, even when there was no preceding mousemove.
function computeVisibleLinkHit(e: MouseEvent): LinkMatch | null {
  return computeLinkHit(e, false);
}

function computeLinkHit(e: MouseEvent, includeOsc = true): LinkMatch | null {
  if (!term) return null;
  const viewport = getTerminalGridElement();
  if (!viewport) return null;
  const hit = cellCoordsAt(e.clientX, e.clientY, term, viewport);
  if (!hit) return null;
  const bufferRow = term.buffer.active.viewportY + hit.row;
  const segments = linkSegmentsAtBufferRow(
    term.buffer.active as unknown as BufferLike,
    bufferRow,
    term.cols,
    50,
  );
  const visible = segments.find(segment =>
    hit.col >= segment.startCell && hit.col < segment.endCell)?.match ?? null;
  if (!includeOsc) return visible;
  const target = oscLinkController
    ? oscLinkController.linkAtBufferCell(bufferRow, hit.col, visible)
    : visible;
  return target ? normalizeLinkMatch(target) : null;
}

async function onMenuOpenLink() {
  const hit = menuLinkHit.value;
  closeContextMenu();
  if (!hit) return;
  await openLinkMatch(hit);
}

async function onMenuRevealInOS() {
  const path = menuRevealPath.value;
  closeContextMenu();
  if (!path || !platform.pluginHost) return;
  try {
    await platform.pluginHost.fs.revealInOS(path);
  } catch (err) {
    logWarn("term", "reveal in OS failed", { path, error: errText(err) });
    emit("toast", t("terminal.link.openFailed"));
  }
}

async function openLinkMatch(hit: LinkMatch) {
  const normalized = normalizeLinkMatch(hit);
  if (!normalized) {
    emit("toast", t("terminal.link.openFailed"));
    return;
  }
  hit = normalized;
  // Keep the built-in explorer rooted at the session cwd. A local target
  // outside that tree belongs in the OS file manager; remote targets must
  // stay in the remote explorer because the local OS cannot resolve them.
  if (hit.kind === "path" || hit.kind === "file") {
    const cwd = liveCwd.value ?? props.currentCwd;
    const target = resolveFileLocationForReveal(hit, cachedHomeDir, cwd);
    if (!target) {
      const key = hit.text.startsWith("~/")
        ? "terminal.link.openFailedNoHome"
        : "terminal.link.openFailed";
      emit("toast", t(key));
      return;
    }
    if (props.isLocalSession && platform.pluginHost && !isPathWithinRoot(target.path, cwd)) {
      try {
        await platform.pluginHost.fs.revealInOS(target.path);
      } catch (err) {
        logWarn("term", "reveal in OS failed", { path: target.path, error: errText(err) });
        emit("toast", t("terminal.link.openFailed"));
      }
      return;
    }
    fileRevealStore.request(target);
    return;
  }
  const url = normalizeForOpen(hit, cachedHomeDir);
  if (!url) {
    emit("toast", t("terminal.link.openFailedNoHome"));
    return;
  }
  try {
    await platform.system.openExternalURL(url);
  } catch (err) {
    logWarn("term", "open link failed", { error: errText(err) });
    emit("toast", t("terminal.link.openFailed"));
  }
}

function onTerminalMouseUp(e: MouseEvent) {
  if (e.button !== 0) return;
  // Ctrl+click opens the link; plain clicks stay available for selection.
  // Mirrors the xterm link provider's activate() judgment via the shared
  // shouldActivateLink().
  if (!shouldActivateLink(e, linkClickDownPos, isMac())) return;
  const hit = computeLinkHit(e);
  if (!hit) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  term?.clearSelection();
  void openLinkMatch(hit);
}

async function onMenuCopyLink() {
  const hit = menuLinkHit.value ? normalizeLinkMatch(menuLinkHit.value) : null;
  closeContextMenu();
  if (!hit) return;
  try {
    if (!await copyTextToClipboard(hit.text, clipboardWriter)) throw new Error("clipboard unavailable");
  } catch (err) {
    logWarn("term", "copy link failed", { error: errText(err) });
    emit("toast", t("terminal.copyFailed"));
  }
}

async function onMenuCopy() {
  closeContextMenu();
  if (!term) return;
  try {
    await copyTerminalSelection(term, clipboardWriter);
  } catch (err) {
    logWarn("term", "failed to copy terminal selection", { error: errText(err) });
    emit("toast", t("terminal.copyFailed"));
  }
}

async function onMenuPaste() {
  if (!term || !conn || pasteBusy.value) return;
  pasteBusy.value = true;
  logDebug("term", "menu paste requested", {
    status: status.value,
    remotePermission: props.remotePermission ?? "full",
  });
  try {
    const result = await pasteFromClipboard({
      term,
      conn,
      sessionId: props.sessionId,
      status: status.value,
      remotePermission: props.remotePermission,
    });
    if (!result.ok && (result.reasonKey || result.reason)) {
      emit("toast", result.reasonKey ? t(result.reasonKey) : result.reason!);
    }
  } catch (err: any) {
    logWarn("term", "failed to paste from terminal menu", { error: errText(err) });
    emit("toast", err?.message ?? t("terminal.pasteFailed"));
  } finally {
    pasteBusy.value = false;
    closeContextMenu();
  }
}

// syncPtySizeToTerm pushes our xterm dims to the PTY when the two disagree.
// term.onResize is the only other RESIZE source, and FitAddon is a no-op
// when our xterm already has the size it would compute — so a PTY that
// another client resized behind our back never gets corrected on its own.
// The window where that happens: a background tab calls conn.suspend(),
// which closes the WS, so the META carrying the other client's smaller size
// never reaches us and applyViewerSize never mirrors it onto our xterm. On
// re-attach we may reclaim a now-vacant driver role at an unchanged local
// size. fit() changes nothing, onResize stays silent, and the PTY would sit at
// the previous driver's dims until the user happened to resize the window by
// hand. If that other client still owns the role, connection.ts keeps us a
// viewer and this reconciliation remains gated off below.
function syncPtySizeToTerm() {
  if (!term || !conn) return;
  if (!isDriver.value) return; // the relay drops a viewer's RESIZE anyway
  if (props.resizeSuspended) return; // mid-drag: the falling-edge watch emits the final RESIZE
  const cols = ptyCols.value;
  const rows = ptyRows.value;
  if (typeof cols !== "number" || typeof rows !== "number") return;
  if (cols === term.cols && rows === term.rows) return;
  if (lastResizeSent.value?.cols === term.cols && lastResizeSent.value?.rows === term.rows) return;
  conn.sendResize(term.cols, term.rows);
  lastResizeSent.value = { cols: term.cols, rows: term.rows };
}

function applyViewerSize() {
  if (!term) return;
  if (isDriver.value) {
    // Driver path: re-engage FitAddon (term.onResize → sendResize fires from here).
    safeFit();
    // ...but fit() is silent when our size didn't change, so reconcile the
    // PTY explicitly — this is the driver-recovery path described above.
    syncPtySizeToTerm();
    return;
  }
  const cols = ptyCols.value;
  const rows = ptyRows.value;
  if (typeof cols === "number" && typeof rows === "number" && cols > 0 && rows > 0) {
    if (term.cols !== cols || term.rows !== rows) {
      term.resize(cols, rows);
    }
  }
}

// App.vue keeps previously visited tabs mounted under v-show. WebGL may drop
// the last rendered frame while a terminal's ancestor is display:none, and a
// same-size FitAddon pass does not invalidate that frame when the tab becomes
// visible again. Redraw explicitly after layout has made the container
// measurable. applyViewerSize preserves the driver/viewer sizing contract:
// drivers fit to the container, while viewers stay locked to the PTY's META
// dimensions.
function redrawTerminalAfterReveal() {
  if (!term || !termContainer.value) return;
  const rect = termContainer.value.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  applyViewerSize();
  try {
    term.refresh(0, term.rows - 1);
  } catch {
    /* ignore renderer races while a tab is being revealed */
  }
}

function onMenuSend() {
  closeContextMenu();
  if (!term || !conn) return;
  terminalSelectionSender.sendSelection(term.getSelection());
}

function onMenuClear() {
  closeContextMenu();
  if (!term) return;
  term.clear();
}

function onMenuResize() {
  closeContextMenu();
  if (!term || !conn || !menuCanResize.value) return;
  // This is intentionally a force-send even when xterm's dimensions did not
  // change: it lets the user repair a PTY that drifted in an extreme layout
  // or reconnect race without resizing the application window first.
  conn.sendResize(term.cols, term.rows);
  lastResizeSent.value = { cols: term.cols, rows: term.rows };
  ptyCols.value = term.cols;
  ptyRows.value = term.rows;
}

function safeFit() {
  // In viewer mode, FitAddon must not size the terminal — the PTY dims drive
  // term.cols/rows via applyViewerSize. Skip the fit entirely.
  if (!isDriver.value) return;
  if (!fit || !termContainer.value) return;
  // fit() crashes with NaN dims when the container is display:none. Guard.
  const rect = termContainer.value.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  try {
    fit.fit();
  } catch {
    /* ignore initial-mount races */
  }
  // Diagnostic: terminal sometimes rendered at default 24 rows when
  // FitAddon's proposeDimensions saw "auto" on the parent's computed
  // height during a layout race. Surface to the console so we can spot it.
  if (term && termContainer.value) {
    const r = termContainer.value.getBoundingClientRect();
    if (term.rows < Math.floor(r.height / 30)) {
      // Heuristic: if cell can fit > N rows but term has way fewer, fit failed.
      logWarn("term", "suspicious term size after fit", {
        containerW: r.width,
        containerH: r.height,
        cols: term.cols,
        rows: term.rows,
      });
    }
  }
}

// Appearance changes split in two: font family / size / line height change the
// character cell box and therefore need a re-fit (which sends a RESIZE via the
// existing sendResize path); cursor style and scrollback do not. Fitting is
// driver-only — a viewer's dimensions are locked to the PTY by onMeta
// (redline #17), so changing font size on a viewer pane is local-render-only.
// Goes through safeFit(), not a bare fit.fit(): App.vue keeps every tab's
// panes mounted (v-show), so this watch fires on background-tab terminals
// too, and safeFit's display:none rect guard is what keeps that from hitting
// the NaN-dims crash documented on its own definition above.
//
// metricsChanged compares against lastAppliedMetrics (module-local, see its
// declaration above), not a caller-supplied `prev` — that stays correct
// whether props.appearance was replaced wholesale or mutated in place.
let appearanceApplyVersion = 0;

async function applyAppearance(next: TerminalAppearance) {
  if (!term) return;
  const applyVersion = ++appearanceApplyVersion;
  const fontFamily = await resolveTerminalFontFamily(next.fontHead);
  if (!term || applyVersion !== appearanceApplyVersion) return;

  term.options.fontFamily = fontFamily;
  term.options.fontSize = next.fontSize;
  term.options.lineHeight = next.lineHeight;
  term.options.cursorStyle = next.cursorStyle;
  term.options.cursorBlink = next.cursorBlink;
  term.options.scrollback = next.scrollback;

  const metricsChanged =
    !lastAppliedMetrics ||
    lastAppliedMetrics.fontHead !== next.fontHead ||
    lastAppliedMetrics.fontSize !== next.fontSize ||
    lastAppliedMetrics.lineHeight !== next.lineHeight;
  lastAppliedMetrics = { fontHead: next.fontHead, fontSize: next.fontSize, lineHeight: next.lineHeight };
  if (metricsChanged) {
    term.clearTextureAtlas();
    term.refresh(0, term.rows - 1);
    if (isDriver.value) safeFit();
  }
}

function scrollToBottomAfterWriteQueue(done?: () => void) {
  const current = term;
  const currentQueue = terminalWriteQueue;
  if (!current || !currentQueue) {
    done?.();
    return;
  }
  currentQueue.drain(() => {
    if (term === current) current.scrollToBottom();
    done?.();
  });
}

async function ensureTerm() {
  if (term) return;
  let resolvedHead = props.appearance.fontHead;
  let fontFamily = await resolveTerminalFontFamily(resolvedHead);
  // A synced preference can land while the bundled font is loading. Resolve
  // the latest head before construction so the watch cannot miss the change
  // merely because `term` did not exist when it fired.
  while (resolvedHead !== props.appearance.fontHead) {
    resolvedHead = props.appearance.fontHead;
    fontFamily = await resolveTerminalFontFamily(resolvedHead);
  }
  if (!isAlive) return;
  oscLinkController = createTerminalOscLinkController({
    isMac: isMac(),
    getDownPos: () => linkClickDownPos,
    getTerminal: () => term,
    resolveVisibleLink: computeVisibleLinkHit,
    onHover: showLinkTarget,
    openLink: openLinkMatch,
    clearSelection: () => term?.clearSelection(),
    onError: () => emit("toast", t("terminal.link.openFailed")),
  });
  term = new Terminal({
    fontFamily,
    fontSize: props.appearance.fontSize,
    lineHeight: props.appearance.lineHeight,
    cursorStyle: props.appearance.cursorStyle,
    cursorBlink: props.appearance.cursorBlink,
    // Every tab stays mounted (App.vue keeps them alive with v-show), so this
    // is paid per open pane, not once. Measured at ~2.75 KB/line at 200
    // columns: 20000 lines cost ~55 MB per terminal, which reached ~600 MB
    // across a dozen panes. 5000 (the default — see App.vue's
    // terminalAppearance ref) still gives 5x xterm.js's own default (and
    // VS Code's, on the same engine) for reading back long agent output.
    scrollback: props.appearance.scrollback,
    theme: props.theme,
    convertEol: false,
    disableStdin: !isDriver.value,
    allowProposedApi: true,
    linkHandler: oscLinkController.handler,
  });
  terminalWriteQueue = createTerminalWriteQueue(term);
  // Metrics are already applied via the constructor args above; seed the
  // snapshot so the first props.appearance watch firing after mount only
  // re-fits if a metrics field actually differs from what was just
  // constructed with, not unconditionally.
  lastAppliedMetrics = {
    fontHead: props.appearance.fontHead,
    fontSize: props.appearance.fontSize,
    lineHeight: props.appearance.lineHeight,
  };
  fit = new FitAddon();
  term.loadAddon(fit);
  searchAddon = new SearchAddon();
  term.loadAddon(searchAddon);
  searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
    searchResultIndex.value = resultIndex;
    searchResultCount.value = resultCount;
  });
  term.open(termContainer.value!);
  let keyOriginated = false;
  // xterm stores only one custom key handler. Compose prompt suggestions, the
  // bare-modifier scroll guard, replay-origin marking, and desktop IME takeover
  // here so a later concern cannot silently disable an earlier one.
  installTerminalKeyHandler(term, {
    ime229Takeover: isDesktopImeTakeover(),
    onKeydown: (e) => {
      const action = promptSuggestionController.handleKey(e.key);
      if (action.handled) {
        if (action.suffix) sendPromptSuggestionSuffix(action.suffix);
        return false;
      }
      return true;
    },
    onAcceptedKeydown: (event) => {
      keyOriginated = true;
      noteDesktopAcceptedKeydown(event);
    },
  });
  // GPU-rasterized renderer eliminates the cell-ghosting the DOM renderer
  // shows on light terminal themes (most visible when remote TUIs like
  // Claude Code repaint dense RGB diff blocks). Load after open() so the
  // WebGL context attaches to the live <canvas>; fall back to DOM on
  // construction failure or runtime context loss.
  //
  // Disabled by default on Linux because NVIDIA proprietary + X11 +
  // WebKitGTK schedules the cursor / last-cell paint a frame or two late,
  // which surfaces as visible typing lag even though CPU stays idle (#48).
  // Users on AMD/Intel or who run light-themed dense-TUI workloads can
  // re-enable WebGL from Settings.
  let webglEnabled = true;
  try {
    webglEnabled = await getWebglRendererEnabled();
  } catch {
    // Wails binding unavailable (e.g. test or pre-init): keep WebGL off
    // so the bug-affected platform stays smooth by default. The user can
    // opt back in from Settings once the binding is reachable.
    webglEnabled = false;
  }
  if (!isLiveTerminal()) return;
  let activeRenderer = "dom";
  if (webglEnabled) {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        logWarn("term", "WebGL context lost, falling back to DOM");
        webgl.dispose();
      });
      term.loadAddon(webgl);
      activeRenderer = "webgl";
    } catch (err) {
      logWarn("term", "WebGL renderer unavailable, falling back to DOM", { error: errText(err) });
    }
  }
  logInfo("term", "renderer active", { renderer: activeRenderer, configuredWebgl: webglEnabled });
  const keyTarget = termContainer.value!;
  copyKeyTarget = keyTarget;
  keyTarget.addEventListener("keydown", handleCopyShortcut, { capture: true });
  keyTarget.addEventListener("keydown", handleCtrlVKeydownPaste, { capture: true });
  keyTarget.addEventListener("compositionstart", onDesktopImeCompositionStart, { capture: true });
  keyTarget.addEventListener("compositionend", onDesktopImeCompositionEnd, { capture: true });
  keyTarget.addEventListener("input", onDesktopImeInput as EventListener, { capture: true });
  // handleViewerKeydown is attached to document (not keyTarget) so it fires
  // regardless of where focus currently sits. The autofocused take-control
  // button covers the initial transition, but focus drifts as soon as the
  // user clicks elsewhere or switches tabs and comes back — the pane's
  // .term-container never regains focus in viewer mode (IME textarea stays
  // blurred), so a scoped listener would silently die. See onBeforeUnmount
  // for the matching removeEventListener.
  document.addEventListener("keydown", handleViewerKeydown, { capture: true });
  keyTarget.addEventListener("paste", handleImagePaste, { capture: true });
  keyTarget.addEventListener("pointermove", onSelectionPointerMove);
  keyTarget.addEventListener("pointerup", onSelectionPointerUp);
  keyTarget.addEventListener("pointercancel", onSelectionPointerCancel);
  terminalTouchViewport = term.element?.querySelector<HTMLElement>(".xterm-viewport") ?? null;
  // ---- Neuter xterm's built-in touch scroll ----
  // xterm 5.3 Viewport.handleTouchMove is a strict 1:1 finger → scrollTop
  // mapper with no inertia; every touchmove synchronously mutates scrollTop
  // and — since Terminal.ts wraps handleTouchMove with `cancel(ev)` on
  // `false` return — calls preventDefault on the event. That blocks the
  // browser's native scroll (with iOS fling / momentum / high-priority
  // event pipeline) even after the CSS above stacks .xterm-viewport where
  // touches can reach it. Patch both handlers to no-op and return true so
  // xterm never calls cancel → no preventDefault → the browser drives the
  // scroll natively via `touch-action: pan-y` + `-webkit-overflow-scrolling`.
  // Harmless on desktop (no touch → these handlers never fire anyway); no
  // gate needed. See xterm.js #5377.
  try {
    const coreAny = (term as unknown as { _core?: { _viewport?: unknown } })._core;
    const vp = coreAny?._viewport as {
      handleTouchStart?: (ev: TouchEvent) => void;
      handleTouchMove?: (ev: TouchEvent) => boolean;
    } | undefined;
    if (vp) {
      vp.handleTouchStart = () => {};
      vp.handleTouchMove = () => true;
    }
  } catch (err) {
    logWarn("term", "disable xterm touch scroll failed", { error: errText(err) });
  }
  // Bootstrap the debug flag once term is up and install the console dump.
  setTouchDebugEnabled(readTouchDebugFlag());
  installTouchDebugDump();
  logTouch("ensureTerm:done", {
    debugEnabled: isTouchDebugEnabled(),
    hasViewport: !!terminalTouchViewport,
    hasXterm: !!term.element,
    xtermChildren: term.element ? Array.from(term.element.children).map(c => c.className) : [],
    ...touchState(),
  });
  // Passive observer listeners on the .xterm root — that's where xterm 5.3
  // registers its own touchstart/touchmove for Viewport._lastTouchY + scroll.
  // If these fire but xterm's own handler didn't run, we know something upstream
  // is stopping propagation before reaching xterm's listeners.
  if (isTouchDebugEnabled() && term.element) {
    const xtermRoot = term.element;
    xtermRoot.addEventListener("touchstart", (ev) => {
      const te = ev as TouchEvent;
      logTouch("observer:xterm.touchstart", {
        touches: te.touches.length,
        y: te.touches[0]?.pageY,
        defaultPrevented: te.defaultPrevented,
      });
    }, { passive: true, capture: false });
    xtermRoot.addEventListener("touchmove", (ev) => {
      const te = ev as TouchEvent;
      const before = terminalTouchViewport?.scrollTop ?? null;
      logTouch("observer:xterm.touchmove:before", {
        touches: te.touches.length,
        y: te.touches[0]?.pageY,
        scrollTopBefore: before,
        defaultPrevented: te.defaultPrevented,
      });
      // Peek scrollTop after this microtask so we see whether xterm's
      // handleTouchMove (also on this same event) actually moved it.
      queueMicrotask(() => {
        const after = terminalTouchViewport?.scrollTop ?? null;
        logTouch("observer:xterm.touchmove:after", { scrollTopAfter: after, diff: (after ?? 0) - (before ?? 0) });
      });
    }, { passive: true, capture: false });
    xtermRoot.addEventListener("touchend", () => logTouch("observer:xterm.touchend"), { passive: true });
    xtermRoot.addEventListener("touchcancel", () => logTouch("observer:xterm.touchcancel"), { passive: true });
  }
  terminalTouchViewport?.addEventListener("touchmove", stopTerminalTouchMove, { passive: true });
  terminalTouchViewport?.addEventListener("scroll", onSelectionViewportScroll);
  if (isTouchDebugEnabled() && terminalTouchViewport) {
    // Log every native scroll event on the viewport so we can see whether
    // scrollTop is being driven by the touch path (xterm.handleTouchMove) or
    // by a snap-to-bottom / restore-position path.
    terminalTouchViewport.addEventListener("scroll", () => {
      logTouch("viewport.scroll", { scrollTop: terminalTouchViewport?.scrollTop, selMode: selectionMode.value });
    }, { passive: true });
  }
  // Wheel on the viewport still fires natively (desktop) — cancel keyboard
  // scroll-restore on wheel too so wheel-scroll during the ~1.6 s window
  // isn't clobbered.
  terminalTouchViewport?.addEventListener("wheel", onViewportUserScrollIntent, { passive: true });
  // touchmove on the .term wrapper signals "user is actually scrolling"
  // (as opposed to tap-to-focus). Cancels the keyboard scroll-restore
  // chain so it doesn't yank the user back to the bottom mid-swipe.
  keyTarget.addEventListener("touchmove", onTermTouchMoveForRestoreCancel, { passive: true });
  imeInputTarget = term.element?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
  syncTerminalInputMode();
  imeInputTarget?.addEventListener("input", onImeInput as EventListener, { capture: true });
  imeInputTarget?.addEventListener("focus", onImeFocus);
  imeInputTarget?.addEventListener("blur", onImeBlur);
  safeFit();
  focusCoalescer = createFocusReportCoalescer({ send: terminalInputSender.send });
  // xterm emits both user input and replies generated while parsing escape
  // sequences. The unified custom key handler above marks only keydowns xterm
  // actually accepts; editable IME commits are recognized from their payload.
  term.onData((data) => {
    const classifiedInput = isPromptDraftInputData(data);
    const fromUser = keyOriginated || classifiedInput;
    keyOriginated = false;
    if (!replayInputGuard.shouldForward(fromUser)) return;
    const { cleaned, dropped } = stripC1Controls(data);
    if (dropped.length > 0) {
      logWarn("term", "dropped C1 control chars from terminal input", {
        droppedCodepoints: dropped
          .map((cp) => "U+" + cp.toString(16).toUpperCase().padStart(4, "0"))
          .join(","),
        originalLength: data.length,
        cleanedLength: cleaned.length,
      });
    }
    if (cleaned && fromUser && promptSuggestionActive.value) {
      try {
        promptDraftTracker.feed(cleaned);
        refreshPromptSuggestions();
      } catch (err) {
        logWarn("prompt-suggest", "draft tracking failed", { error: errText(err) });
        promptSuggestionController.dismiss();
      }
    }
    if (cleaned) focusCoalescer?.handle(cleaned);
  });
  term.onScroll(() => showLinkTarget(null));
  term.onResize(({ cols, rows }) => {
    showLinkTarget(null);
    if (!isDriver.value) return; // viewer's local resize is FitAddon-suppressed anyway
    if (props.resizeSuspended) return; // mid pane-splitter drag: defer the PTY RESIZE until mouseup
    conn?.sendResize(cols, rows);
    lastResizeSent.value = { cols, rows };
    ptyCols.value = cols;
    ptyRows.value = rows;
  });

  let lastBellAt = 0;
  term.onBell(() => {
    const focused = typeof document !== "undefined" && document.hasFocus();
    if (!shouldNotify(Date.now(), lastBellAt, focused)) return;
    lastBellAt = Date.now();
    void showNotification("AT Term", t("terminal.bellNotification", { session: props.sessionLabel || "session" }), {
      session_id: props.sessionId,
      kind: "bell",
    });
  });

  const cmdTracker = new CommandTracker();
  try {
    term.parser.registerOscHandler(133, (payload) => {
      const ev = cmdTracker.onOsc133(payload, Date.now());
      if (!ev) return false;
      const focused = typeof document !== "undefined" && document.hasFocus();
      const passed = shouldNotifyCommand(ev, {
        focused,
        thresholdSec: props.commandNotifyThresholdSec ?? 10,
        isLocal: props.isLocalSession ?? true,
      });
      if (!passed) return false;
      void showNotification(
        "AT Term",
        t("terminal.commandFinishedNotification", {
          exitCode: ev.exitCode,
          elapsed: formatElapsed(ev.elapsedMs),
          session: props.sessionLabel || "session",
        }),
        { session_id: props.sessionId, kind: "command_finished" },
      );
      void broadcastCommandFinished(
        props.sessionId,
        ev.exitCode,
        ev.elapsedMs,
        props.sessionLabel || "session",
      );
      return false;
    });
  } catch (err) {
    logWarn("term", "OSC 133 handler registration failed", { error: errText(err) });
  }

  try {
    cachedHomeDir = await getUserHomeDir();
  } catch {
    cachedHomeDir = "";
  }
  if (!isLiveTerminal()) return;
  linkProviderDisposer = useTerminalLinkProvider({
    term,
    isMac: isMac(),
    getHomeDir: () => cachedHomeDir,
    resolveLink: computeLinkHit,
    onHover: showLinkTarget,
    openLink: (m) => openLinkMatch(m),
    onError: (key) => emit("toast", t(key)),
  });
  imagePreviewDisposer = useTerminalImagePreview({
    term,
    sessionId: () => props.sessionId,
  });

  resizeObserver = new ResizeObserver(() => {
    updateSnippetPanelWidth();
    safeFit();
    restorePendingKeyboardScrollPosition();
  });
  resizeObserver.observe(termContainer.value!);
}

// Match colours are fixed rather than theme-derived: the search overlay must
// stay legible on every terminal theme, and xterm needs concrete hex values
// for the overview ruler.
const SEARCH_DECORATIONS = {
  matchBackground: "#3a3f4b",
  matchBorder: "#5a6272",
  matchOverviewRuler: "#5a6272",
  activeMatchBackground: "#d19a66",
  activeMatchBorder: "#d19a66",
  activeMatchColorOverviewRuler: "#d19a66",
} as const;

function onSearchFind(query: string, dir: "next" | "prev", incremental: boolean) {
  if (!searchAddon) return;
  if (!query) {
    searchAddon.clearDecorations();
    searchResultIndex.value = -1;
    searchResultCount.value = 0;
    return;
  }
  const opts = { incremental, decorations: SEARCH_DECORATIONS };
  if (dir === "next") searchAddon.findNext(query, opts);
  else searchAddon.findPrevious(query, opts);
}

function onSearchClose() {
  searchOpen.value = false;
  searchAddon?.clearDecorations();
  searchResultIndex.value = -1;
  searchResultCount.value = 0;
  // Routed through the gated helper, not a raw direct call — a viewer pane
  // has disableStdin: !isDriver.value, so taking focus buys it nothing while
  // risking the iOS soft-keyboard pop this file guards against elsewhere
  // (see focusTerminalForPaneActivation).
  focusTerminalIfDriver();
}

watch(
  () => props.searchRequestSeq,
  () => {
    if (!props.focused) return;
    searchOpen.value = true;
    searchFocusSeq.value++;
  },
);

function ensureConnection(): SessionConnection | PeerSessionConnection | null {
  if (!term) return null;
  if (conn) return conn;
  const handlers: ConnectionHandlers = {
    onOutput: (data) => {
      terminalWriteQueue?.write(data);
      const rendered = feedback.onOutput();
      if (rendered) terminalWriteQueue?.drain(rendered);
    },
    onClose: (info) => {
      terminalWriteQueue?.write(
        `\r\n\x1b[33m${t("terminal.sessionEndedBanner", { exitCode: info.exit_code })}\x1b[0m\r\n`,
      );
    },
    onStatus: (s) => {
      status.value = s;
      if (props.peerDirect && s === "reconnecting") void refreshPeerRouteStatus();
      if (s !== "attached" && previews.value.length) void stopAllPreviews();
    },
    onReplayProgress: (progress) => {
      const rendered = feedback.onReplayProgress(progress);
      if (progress.phase === "start" || progress.phase === "chunk") {
        replayInputGuard.onProgress(progress.phase);
      } else {
        replayInputGuard.onProgress("end", (release) => scrollToBottomAfterWriteQueue(() => {
          release();
          rendered?.();
        }));
      }
    },
    onRouteChange: (diagnostics) => {
      routeDiagnostics.value = diagnostics;
    },
    onMeta: (meta) => {
      if (typeof meta?.cols === "number") ptyCols.value = meta.cols;
      if (typeof meta?.rows === "number") ptyRows.value = meta.rows;
      if (typeof meta?.cwd === "string") liveCwd.value = meta.cwd;
      applyViewerSize();
    },
    onDriverChange: (_driverID, isMe, driverName) => {
      feedback.onDriverChange(isMe);
      const wasDriver = isDriver.value;
      isDriver.value = isMe;
      driverHostname.value = isMe ? "" : driverName;
      syncTerminalInputMode();
      applyViewerSize();
      if (isMe && (props.active || props.focused)) nextTick(focusTerminalForPaneActivation);
      if (!isMe && (props.active || props.focused)) nextTick(() => takeControlBtnRef.value?.focus());
      if (!isMe && previews.value.length) void stopAllPreviews();
      if (wasDriver !== isMe) {
        emit("toast", isMe ? t("terminal.driverNow") : t("terminal.viewerNow"));
      }
    },
  };
  if (props.peerDirect) {
    const factory = platform.peer?.createSessionTransport;
    if (!factory) {
      status.value = "error";
      return null;
    }
    conn = markRaw(
      new PeerSessionConnection(props.sessionId, handlers, {
        clientName: localHostname.value,
        transportFactory: factory,
        resolveQuickTunnelFallback: refreshPeerRouteStatus,
        resolveDirectFailback: resolvePeerDirectFailback,
      }),
    );
    void refreshPeerRouteStatus();
  } else {
    if (!props.endpoint) {
      status.value = "error";
      return null;
    }
    conn = markRaw(
      new SessionConnection(props.endpoint, props.sessionId, handlers, {
        clientName: localHostname.value,
        remote: !props.isLocalSession,
        preferDirect: props.preferDirect,
        directEndpoint: props.directEndpoint,
        directTransportFactory: platform.directConnection.createTransport,
      }),
    );
  }
  terminalInputSender.setTarget((text) => {
    imagePreviewDisposer?.noteInput(text);
    conn?.sendInput(text);
  });
  pluginSessionConnections?.set(props.sessionId, conn);
  // Register a driver-side input sender for this session so plugins
  // (Quick Input) can pipe text through this same driver connection.
  // A fresh SessionConnection would attach as a viewer and have its
  // IN frames dropped by the relay.
  pluginInputSender = terminalInputSender.send;
  pluginInputSenders?.set(props.sessionId, pluginInputSender);
  snippetSessionTarget = {
    send: terminalInputSender.send,
    canSend: () => snippetsCanSend.value,
  };
  snippetSessionTargets?.set(props.sessionId, snippetSessionTarget);
  // Skip the no-op RESIZE if our fit landed on the same size the relay
  // already knows about. Net effect: locally-spawned shells (PTY born at
  // predicted dims) and cross-attached shells whose owner happens to be
  // the same size get zero startup SIGWINCH. Mismatched sizes still send,
  // accepting the SIGWINCH cost — that's the cross-client cost iTerm
  // doesn't incur because it doesn't have this attach-existing model.
  if (
    term &&
    (props.expectedCols !== term.cols || props.expectedRows !== term.rows)
  ) {
    conn.sendResize(term.cols, term.rows);
    lastResizeSent.value = { cols: term.cols, rows: term.rows };
  }
  return conn;
}

function startConnection() {
  const connection = ensureConnection();
  if (connection) connection.attach();
}

// Templates + confirm-panel + hotkeys + wheel-scroll live in
// useQuickTemplates. The send() closure below uses the same deferred sender so
// the composable stays session-transport agnostic; the two-call split
// for text + CR lives inside sendTemplate (see [[feedback_template_send_split_cr]]).
const snippetTemplateIDs = ref<ReadonlySet<string>>(new Set());
const {
  templates,
  templatesHidden,
  pendingTemplateConfirm,
  templateConfirmOpen,
  sendTemplate,
  requestTemplateSend,
  cancelTemplateSend,
  confirmTemplateSend,
  onTemplateHotkey,
  onTemplateBarWheel,
  reload: reloadQuickTemplates,
} = useQuickTemplates({
  send: terminalInputSender.send,
  confirmRequired: computed(
    () => !(platform.caps.wailsBindings || platform.caps.localPty),
  ),
  focused: () => props.focused,
  templatesBridge: platform.templates,
  isEnabled: (template) => !snippetTemplateIDs.value.has(template.id),
});

const snippetsOpen = ref(false);
const batchSnippet = ref<Snippet | null>(null);
const snippetTriggerRef = ref<HTMLButtonElement | null>(null);
const snippetPanelRef = ref<HTMLDivElement | null>(null);
const snippetPanelWidth = ref(440);
let snippetCloseTimer: number | null = null;
const {
  snippets,
  error: snippetError,
  reload: reloadSnippets,
  pasteSnippet,
  runSnippet,
} = useSnippets({
  bridge: platform.snippets,
  canSend: () => snippetsCanSend.value,
  paste: (text) => {
    if (!term) return false;
    term.paste(text);
    return true;
  },
  send: terminalInputSender.send,
  sendError: () => t("terminal.snippets.notWritable"),
});

function clearSnippetCloseTimer(): void {
  if (snippetCloseTimer === null) return;
  window.clearTimeout(snippetCloseTimer);
  snippetCloseTimer = null;
}

function updateSnippetPanelWidth(): void {
  const paneWidth = termContainer.value?.clientWidth;
  if (!paneWidth) return;
  snippetPanelWidth.value = Math.max(1, Math.min(440, paneWidth - 16));
}

function openSnippets(): void {
  clearSnippetCloseTimer();
  if (snippets.value.length > 0) {
    updateSnippetPanelWidth();
    snippetsOpen.value = true;
  }
}

function closeSnippets(): void {
  clearSnippetCloseTimer();
  snippetsOpen.value = false;
  snippetError.value = "";
}

function scheduleCloseSnippets(): void {
  clearSnippetCloseTimer();
  snippetCloseTimer = window.setTimeout(() => {
    const active = document.activeElement;
    if (active && (snippetTriggerRef.value?.contains(active) || snippetPanelRef.value?.contains(active))) return;
    closeSnippets();
  }, 120);
}

function toggleSnippets(): void {
  if (snippetsOpen.value) closeSnippets();
  else openSnippets();
}

function onSnippetPaste(snippet: Snippet): void {
  if (!pasteSnippet(snippet)) return;
  closeSnippets();
  focusTerminalIfDriver();
}

function onSnippetRun(snippet: Snippet): void {
  if (!runSnippet(snippet)) return;
  closeSnippets();
  focusTerminalIfDriver();
}

function openBatchSnippet(snippet: Snippet): void {
  closeSnippets();
  batchSnippet.value = snippet;
}

function closeBatchSnippet(): void {
  batchSnippet.value = null;
}

function sendAuxPointer(seq: string, event: PointerEvent) {
  if (!shouldSendShortcutPointer(event)) return;
  if (!auxKeysCanSend.value) return;
  terminalInputSender.send(seq);
  if (keyboardWanted.value) focusTerminalIfDriver();
}

function sendAuxTouch(seq: string, event: TouchEvent) {
  onKeyboardControlTouchEnd(event, () => {
    if (!auxKeysCanSend.value) return;
    lastShortcutTouchActionAt = Date.now();
    terminalInputSender.send(seq);
    if (keyboardWanted.value) focusTerminalIfDriver();
  });
}

async function openPasteConfirm() {
  if (!auxKeysCanSend.value) return;
  pasteConfirmText.value = "";
  pasteConfirmOpen.value = true;
  try {
    pasteConfirmText.value = await (navigator.clipboard?.readText?.() ?? Promise.resolve(""));
  } catch {
    pasteConfirmText.value = "";
  }
}

function closePasteConfirm() {
  pasteConfirmOpen.value = false;
  pasteConfirmText.value = "";
}

function confirmMobilePaste() {
  if (!auxKeysCanSend.value || !pasteConfirmText.value) return;
  terminalInputSender.send(pasteConfirmText.value);
  closePasteConfirm();
}

function openFilePicker() {
  if (!pasteBlobCanSend.value) return;
  if (filePicker.value) filePicker.value.value = "";
  filePicker.value?.click();
}

async function onFilePicked(event: Event) {
  if (!pasteBlobCanSend.value) return;
  const input = event.currentTarget as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  const name = file.name || "file";
  try {
    await conn?.sendPasteFile(file, name);
    pasteFileBus.emit(name, file.size);
  } catch (err: any) {
    logWarn("term", "failed to send picked file", { error: errText(err) });
    emit("toast", err?.message ?? t("terminal.pasteFailed"));
  } finally {
    if (input) input.value = "";
  }
}

function openImagePicker() {
  if (!pasteBlobCanSend.value) return;
  if (platform.caps.capacitor) {
    void openNativeImagePicker();
    return;
  }
  if (imagePicker.value) imagePicker.value.value = "";
  imagePicker.value?.click();
}

function base64ToFile(base64: string, mime: string, name: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: mime });
}

async function openNativeImagePicker() {
  if (!pasteBlobCanSend.value) return;
  try {
    const photo = await Camera.getPhoto({
      source: CameraSource.Prompt,
      resultType: CameraResultType.Base64,
      quality: 90,
      promptLabelHeader: t("mobile.image.prompt"),
      promptLabelPhoto: t("mobile.image.fromLibrary"),
      promptLabelPicture: t("mobile.image.takePhoto"),
      promptLabelCancel: t("common.cancel"),
    });
    if (!photo.base64String || !pasteBlobCanSend.value) return;
    const ext = photo.format || "jpeg";
    const file = base64ToFile(photo.base64String, `image/${ext}`, `mobile-image.${ext}`);
    pasteImageBus.emit(file, file.name);
    await sendWithTerminalImagePreview(
      file,
      file.name,
      props.sessionId,
      () => conn?.sendPasteImage(file, file.name) ?? Promise.resolve(false),
    );
  } catch (err) {
    const message = String((err as { message?: string })?.message ?? err);
    if (!/cancel/i.test(message)) logWarn("term", "image picker failed", { message });
  }
}

async function onImagePicked(event: Event) {
  if (!pasteBlobCanSend.value) return;
  const input = event.currentTarget as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  const name = file.name || "picked-image";
  try {
    pasteImageBus.emit(file, name);
    await sendWithTerminalImagePreview(
      file,
      name,
      props.sessionId,
      () => conn?.sendPasteImage(file, name) ?? Promise.resolve(false),
    );
  } catch (err: any) {
    logWarn("term", "failed to send picked image", { error: errText(err) });
    emit("toast", err?.message ?? t("terminal.pasteFailed"));
  } finally {
    if (input) input.value = "";
  }
}

// Wheel-to-horizontal-scroll for the template bar. Trackpads emit deltaX
// natively when scrolled sideways, but a vertical mouse wheel — the common
// case when the cursor is hovering over a one-row strip — only emits deltaY.
// Folding deltaY into scrollLeft gives users a working scroll without
// reaching for shift. Listener is .passive (we don't preventDefault), so
// xterm's keyboard/mouse pipeline downstream is untouched.
// Re-read the persisted template list + hidden flag + aux keys. Wired to
// the 'quickTemplates:changed' / 'mobile:shortcutsChanged' events the
// Settings page emits so an open terminal updates immediately, without
// a remount. Delegates templates to reloadQuickTemplates and reloads
// auxKeys inline (aux keys live in the parent for now).
async function reloadShortcutBars() {
  const [, , nextAuxKeys] = await Promise.all([
    reloadQuickTemplates(),
    reloadSnippets(),
    effectiveAuxKeys(platform.auxKeys),
  ]);
  snippetTemplateIDs.value = new Set(snippets.value.map((snippet) => snippet.id));
  auxKeys.value = nextAuxKeys;
  if (snippets.value.length === 0) closeSnippets();
}

let templatesOff: (() => void) | null = null;
let shortcutsOff: (() => void) | null = null;
let prefsChangedOff: (() => void) | null = null;
let promptHistoryChangedOff: (() => void) | null = null;

function onServicePreviewRequest(event: Event): void {
  const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
  if (detail?.sessionId !== props.sessionId) return;
  beginPreviewPortEntry();
}

watch([previewPortText, previewTargetHost, previewExtraMappings], savePreviewDraft, { deep: true });

let cancelPendingTerminalResume: (() => void) | null = null;

function cancelTerminalResume(): void {
  cancelPendingTerminalResume?.();
  cancelPendingTerminalResume = null;
}

function scheduleTerminalResumeAfterReveal(
  reveal: () => void,
  settle: () => void = () => undefined,
): void {
  cancelTerminalResume();
  nextTick(() => {
    if (!isAlive || !subscriptionActive.value) return;
    cancelPendingTerminalResume = scheduleTerminalActivation(
      () => {
        if (isAlive && subscriptionActive.value && props.active && !document.hidden) reveal();
      },
      () => {
        cancelPendingTerminalResume = null;
        if (!isAlive || !subscriptionActive.value) return;
        if (props.active && !document.hidden) settle();
        startConnection();
      },
    );
  });
}

onMounted(async () => {
  loadPreviewDraft();
  window.addEventListener("atterm:open-service-preview", onServicePreviewRequest);
  document.addEventListener("atterm:open-prompt-history", onPromptHistoryRequest);
  await ensureTerm();
  if (!isAlive) return;
  // Resolve the local hostname before opening the WS so the very first ATTACH
  // carries the correct client_name. Failure (e.g. Wails not ready in tests
  // or a future browser-only build) falls back to the default in connection.ts.
  try {
    const info = await getHostInfo();
    if (info?.host) localHostname.value = info.host;
  } catch {
    /* fall back to default */
  }
  if (!isAlive) return;
  reloadShortcutBars();
  templatesOff = platform.events.on("quickTemplates:changed", reloadShortcutBars);
  shortcutsOff = platform.events.on("mobile:shortcutsChanged", reloadShortcutBars);
  // prefsSync (Go / Capacitor / Web) writes synced values straight into the
  // adapter and then fires this event — templates come down that path when
  // the user logs in on a new device. Without this listener the bottom
  // template bar keeps rendering DEFAULT_TEMPLATES / the pre-sync list
  // until a manual edit or a full remount.
  prefsChangedOff = platform.events.on("prefs:changed", reloadShortcutBars);
  promptHistoryChangedOff = platform.events.on("promptHistory:changed", () => { void loadPromptHistoryState(); });
  void loadPromptHistoryState();
  // Self-heal a remote preview whose data pipe dropped: the Go gateway keeps
  // the URL alive and emits this so we re-run the control handshake. Gated on
  // the rebind bridge (Wails only) so web/mobile never subscribe.
  if (platform.servicePreview?.rebind) {
    previewPipeDeadOff = platform.events.on("service-preview:pipe-dead", (raw) => {
      const d = raw as { gateway_id?: string; mapping_index?: number } | null;
      if (!d || !d.gateway_id || !previews.value.some((p) => p.id === d.gateway_id)) return;
      void reconnectPreviewMapping(d.gateway_id, typeof d.mapping_index === "number" ? d.mapping_index : 0);
    });
  }
  document.addEventListener("mousedown", onDocumentMouseDown);
  document.addEventListener("pointerdown", onDocumentPointerDown, { capture: true });
  document.addEventListener("pointerdown", onInputHistoryDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeyDown);
  document.addEventListener("keydown", onInputHistoryDocumentKeyDown);
  // Hotkey handler is a capture-phase listener so it preempts xterm's own
  // keyboard input — the user expects Alt+1 to fire the template, not type "1".
  document.addEventListener("keydown", onTemplateHotkey, true);
  // Keep the existing two-frame layout settle, but do not start replay until
  // the blank/cached terminal has had a chance to paint.
  if (subscriptionActive.value) {
    ensureConnection();
    if (!props.active || document.hidden) {
      startConnection();
      return;
    }
    scheduleTerminalResumeAfterReveal(() => {
      // A newly-created tab mounts active, so the active watcher below never
      // sees a transition. Focus here as part of the same reveal path or the
      // picker closes onto a terminal that still needs an extra click before
      // it accepts keyboard input.
      focusTerminalForPaneActivation();
      safeFit();
    }, () => redrawTerminalAfterReveal());
  }
});

onBeforeUnmount(() => {
  isAlive = false;
  cancelTerminalResume();
  void stopAllPreviews();
  if (desktopImeInputFlushTimer !== null) {
    window.clearTimeout(desktopImeInputFlushTimer);
    desktopImeInputFlushTimer = null;
  }
  pendingDesktopImeInputs = [];
  lastDesktopAcceptedKeydown = null;
  imeCompositionActive = false;
  lastDesktopImeCompositionEndAt = null;
  // Drop every external callback that could re-enter the term BEFORE we
  // touch conn / term. A queued ResizeObserver entry or a stray document
  // listener firing in the same tick used to call safeFit() → fit.fit() on
  // a half-disposed term, and the renderer race in xterm's RenderService
  // would throw synchronously back into Vue's unmount hook.
  resizeObserver?.disconnect();
  resizeObserver = null;
  clearSoftKeyboardOpenFocusTimers();
  softKeyboardOpening.value = false;
  clearKeyboardScrollRestoreTimers();
  pendingKeyboardScrollPosition = null;
  templatesOff?.();
  templatesOff = null;
  shortcutsOff?.();
  shortcutsOff = null;
  prefsChangedOff?.();
  prefsChangedOff = null;
  promptHistoryChangedOff?.();
  promptHistoryChangedOff = null;
  promptSuggestionController.dispose();
  previewPipeDeadOff?.();
  previewPipeDeadOff = null;
  setServicePreviewActive(props.sessionId, false);
  document.removeEventListener("mousedown", onDocumentMouseDown);
  document.removeEventListener("pointerdown", onDocumentPointerDown, { capture: true } as EventListenerOptions);
  document.removeEventListener("pointerdown", onInputHistoryDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeyDown);
  document.removeEventListener("keydown", onInputHistoryDocumentKeyDown);
  document.removeEventListener("keydown", onTemplateHotkey, true);
  window.removeEventListener("atterm:open-service-preview", onServicePreviewRequest);
  document.removeEventListener("atterm:open-prompt-history", onPromptHistoryRequest);
  copyKeyTarget?.removeEventListener("keydown", handleCopyShortcut, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("keydown", handleCtrlVKeydownPaste, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("compositionstart", onDesktopImeCompositionStart, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("compositionend", onDesktopImeCompositionEnd, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("input", onDesktopImeInput as EventListener, { capture: true } as EventListenerOptions);
  document.removeEventListener("keydown", handleViewerKeydown, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("paste", handleImagePaste, { capture: true } as EventListenerOptions);
  copyKeyTarget?.removeEventListener("pointermove", onSelectionPointerMove);
  copyKeyTarget?.removeEventListener("pointerup", onSelectionPointerUp);
  copyKeyTarget?.removeEventListener("pointercancel", onSelectionPointerCancel);
  copyKeyTarget?.removeEventListener("touchmove", onTermTouchMoveForRestoreCancel);
  copyKeyTarget = null;
  terminalTouchViewport?.removeEventListener("touchmove", stopTerminalTouchMove);
  terminalTouchViewport?.removeEventListener("scroll", onSelectionViewportScroll);
  terminalTouchViewport?.removeEventListener("wheel", onViewportUserScrollIntent);
  terminalTouchViewport = null;
  imeInputTarget?.removeEventListener("input", onImeInput as EventListener, { capture: true } as EventListenerOptions);
  imeInputTarget?.removeEventListener("focus", onImeFocus);
  imeInputTarget?.removeEventListener("blur", onImeBlur);
  imeInputTarget = null;
  if (pluginInputSenders?.get(props.sessionId) === pluginInputSender) {
    pluginInputSenders?.delete(props.sessionId);
  }
  pluginInputSender = null;
  if (snippetSessionTargets?.get(props.sessionId) === snippetSessionTarget) {
    snippetSessionTargets.delete(props.sessionId);
  }
  snippetSessionTarget = null;
  if (pluginSessionConnections?.get(props.sessionId) === conn) {
    pluginSessionConnections?.delete(props.sessionId);
  }
  focusCoalescer?.dispose();
  focusCoalescer = null;
  exitSelection();
  linkProviderDisposer?.dispose();
  linkProviderDisposer = null;
  oscLinkController = null;
  imagePreviewDisposer?.dispose();
  imagePreviewDisposer = null;
  terminalSelectionSender.dispose();
  conn?.detach();
  conn = null;
  terminalWriteQueue = null;
  // term.dispose() can throw from inside xterm: RenderService schedules a
  // redraw via Promise.resolve().then(); if dispose interleaves with that
  // tick, `this._renderer.value.onRequestRedraw` is undefined and throws.
  // Letting that bubble out of beforeUnmount crashes Vue's update batch —
  // every subsequent component update then errors on `null.emitsOptions`,
  // local tabs go black, settings stops opening. Swallow it.
  try {
    term?.dispose();
  } catch (e) {
    logDebug("term", "xterm dispose race (safe to ignore)", { error: errText(e) });
  }
  term = null;
  fit = null;
});

watch(
  [() => props.active, subscriptionActive],
  ([isVisible, isActive]) => {
    if (isActive) {
      // Let Vue reveal the v-show subtree and paint the cached terminal before
      // replaying output. Otherwise a busy session can consume the first frame
      // in xterm's parser and make the tab click itself appear stuck.
      ensureConnection();
      if (!isVisible || document.hidden) {
        cancelTerminalResume();
        closeContextMenu();
        startConnection();
        return;
      }
      scheduleTerminalResumeAfterReveal(() => {
        focusTerminalForPaneActivation();
        // This also reconciles a driver's PTY size via applyViewerSize;
        // viewers remain locked to META dimensions.
        redrawTerminalAfterReveal();
      });
    } else {
      cancelTerminalResume();
      conn?.suspend();
      closeContextMenu();
    }
  }
);

watch(
  () => props.remotePermission,
  () => {
    if (effectiveRemotePermission(props.remotePermission) !== "full" && previews.value.length) {
      void stopAllPreviews();
    }
  },
);

watch(
  () => props.preferDirect,
  (enabled) => conn?.setPreferDirect(enabled ?? false),
);

// Pane swap inside an already-active tab: the active-watch above doesn't fire
// (props.active stayed true), so xterm never learns the focus moved. A manual
// mousedown on the pane goes via the DOM and lands focus on xterm's textarea
// naturally; a programmatic set-active-pane (e.g. sidebar click on a session
// living in a multi-pane tab) doesn't. Watch `focused` independently so the
// new active pane's xterm always gets keystrokes.
watch(
  () => props.focused,
  (isFocused) => {
    if (isFocused) {
      nextTick(() => {
        focusTerminalForPaneActivation();
      });
    } else {
      closeInputHistory();
    }
  }
);

watch(
  () => props.theme,
  (theme) => {
    if (term) term.options.theme = theme;
  }
);

// App.vue replaces its terminalAppearance ref wholesale on every settings
// commit (not a per-field patch), so this fires with all six values on any
// one of them changing — applyAppearance's own metricsChanged comparison
// (against lastAppliedMetrics, not this watcher's prev) is what keeps that
// from re-fitting for a cursor/scrollback-only change. No `deep: true`:
// every writer replaces the object wholesale, so the shallow identity check
// already fires; `deep` would only add a failure mode (in-place mutation
// handing the same object to next and prev) with no upside, and
// lastAppliedMetrics is immune to that either way.
watch(
  () => props.appearance,
  (next) => void applyAppearance(next),
);

watch(status, (nextStatus) => {
  if (nextStatus !== "attached") closeContextMenu();
});

// Falling edge of resize-suspended: pane splitter drag just ended. We
// suppressed every onResize-driven sendResize during the drag; emit one
// final RESIZE now so the PTY learns the new cols/rows. nextTick lets
// the post-drop layout settle before we read term.cols/rows.
watch(
  () => props.resizeSuspended,
  (next, prev) => {
    if (prev && !next) {
      nextTick(() => {
        if (term && conn) {
          conn.sendResize(term.cols, term.rows);
          lastResizeSent.value = { cols: term.cols, rows: term.rows };
        }
      });
    }
  },
);
</script>

<template>
  <div class="term-view" :class="{ focused }">
    <div
      v-show="!previewViewActive"
      ref="termContainer"
      class="term"
      :style="{ bottom: terminalBottom }"
      @mouseleave="showLinkTarget(null)"
      @contextmenu.prevent="openContextMenu"
      @mouseup.capture="onTerminalMouseUp"
      @touchstart.capture="onTermTouchStart"
      @pointerdown.capture="onTermPointerDown"
      @mousedown.capture="onTermMouseDown"
    ></div>
    <div
      v-if="hoveredURL && !menuOpen && !previewViewActive"
      class="term-link-target"
      :style="{ bottom: terminalBottom }"
      dir="ltr"
    >{{ hoveredURL }}</div>
    <iframe
      v-for="p in previews"
      v-show="activePreviewId === p.id"
      :key="p.id"
      class="service-preview-frame"
      :src="p.url"
      :title="t('terminal.preview.frameTitle', { port: p.port })"
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
      allow="clipboard-read; clipboard-write"
    ></iframe>
    <div v-if="activePreview?.reconnecting" class="service-preview-reconnecting" role="status">
      <span class="service-preview-reconnecting-spinner" aria-hidden="true"></span>
      <span>{{ t("terminal.preview.reconnecting") }}</span>
    </div>
    <Teleport v-if="previews.length || previewPortEditing" :to="previewTarget">
      <div class="service-preview-controls">
        <ServicePreviewSwitcher
          v-if="previews.length"
          :previews="previews"
          :active-id="activePreviewId"
          @show-terminal="showTerminal"
          @select="switchPreview"
          @close="closePreview"
          @add="beginPreviewPortEntry"
          @open-browser="openPreviewInBrowser"
          @copy="copyPreviewURL"
        />
        <form v-if="previewPortEditing && canOpenPreview" class="service-preview-port-form" :class="{ 'as-popover': previews.length > 0 }" @submit.prevent="openPreview">
          <SelectDropdown
            class="service-preview-host"
            :model-value="previewTargetHost"
            :options="previewTargetHostOptions"
            :aria-label="t('terminal.preview.targetHost')"
            @update:model-value="setPreviewTargetHost"
          />
          <div class="service-preview-mapping-row root-mapping">
            <input
              ref="previewPortInput"
              v-model="previewPortText"
              data-testid="service-preview-port"
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              :aria-label="t('terminal.preview.portPrompt')"
              @keydown.esc.prevent.stop="cancelPreviewPortEntry"
            />
            <span class="service-preview-path">/</span>
          </div>
          <div v-for="(mapping, index) in previewExtraMappings" :key="index" class="service-preview-mapping-row">
            <input v-model="mapping.port" type="text" inputmode="numeric" pattern="[0-9]*" :aria-label="t('terminal.preview.additionalPort')" />
            <input v-model="mapping.pathPrefix" type="text" placeholder="/api" :aria-label="t('terminal.preview.pathPrefix')" />
            <button type="button" class="preview-action" v-tooltip="t('terminal.preview.removeMapping')" :aria-label="t('terminal.preview.removeMapping')" @click="previewExtraMappings.splice(index, 1)">×</button>
          </div>
          <div class="service-preview-form-actions">
            <button v-if="canConfigurePreviewMappings && previewExtraMappings.length < 7" type="button" class="preview-add-mapping" @click="previewExtraMappings.push({ port: '', pathPrefix: '/api' })">＋ {{ t('terminal.preview.addMapping') }}</button>
            <span class="service-preview-form-spacer"></span>
            <button type="submit" :disabled="previewBusy">
              {{ previewBusy ? t("terminal.preview.opening") : t("terminal.preview.open") }}
            </button>
            <button type="button" :disabled="previewBusy" @click="cancelPreviewPortEntry">{{ t("common.cancel") }}</button>
          </div>
        </form>
      </div>
    </Teleport>
    <Teleport v-if="focused" defer :to="inputHistoryTarget">
      <button
        ref="inputHistoryTriggerRef"
        type="button"
        class="session-input-history-trigger"
        data-test="session-input-history-trigger"
        :class="{ active: inputHistoryOpen }"
        v-tooltip="t('terminal.inputHistory.open')"
        :aria-label="t('terminal.inputHistory.open')"
        :aria-expanded="inputHistoryOpen"
        @mousedown.stop
        @click.stop="toggleInputHistory"
      >
        <History :size="15" aria-hidden="true" />
      </button>
    </Teleport>
    <div v-if="inputHistoryOpen" ref="inputHistoryPanelRef" class="session-input-history-panel-host">
      <SessionInputHistoryPanel
        v-if="inputHistoryOpen"
        :loading="inputHistoryLoading"
        :items="inputHistoryResult?.items ?? []"
        :truncated="inputHistoryResult?.truncated ?? false"
        :error="inputHistoryError"
        :clipboard="clipboardWriter"
        :resolve-image="resolveInputHistoryImage"
        :resolve-attachments="resolveInputHistoryAttachments"
        @close="closeInputHistory"
        @retry="loadInputHistory"
      />
    </div>
    <TerminalSelectionPopover
      :visible="selectionPopover.visible"
      :x="selectionPopover.x"
      :y="selectionPopover.y"
      :arrow-dir="selectionPopover.arrowDir"
      :copying="selectionPopover.copying"
      :sending="selectionPopover.sending"
      @copy="onSelectionCopy"
      @send="onSelectionSend"
      @cancel="exitSelection"
    />
    <div
      v-if="active && (status !== 'attached' || loading)"
      class="overlay"
      :class="{ 'avoid-top-right-badge': avoidTopRightBadge, 'initial-loading': initialLoading }"
      role="status"
      :aria-busy="loading"
      data-testid="terminal-loading"
    >
      <span v-if="loading" class="terminal-loading-spinner" aria-hidden="true"></span>
      <span v-if="renderingReplay">{{ t("terminal.renderingHistory") }}</span>
      <template v-else-if="replayProgress">
        <span>{{ formatReplayProgress(replayProgress) }}</span>
        <div v-if="replayProgress.total_bytes > 0" class="progress-track" role="progressbar"
          :aria-label="t('terminal.loadingHistory')" :aria-valuenow="progressPercent(replayProgress)"
          :aria-valuemin="0" :aria-valuemax="100">
          <div class="progress-fill" :style="{ width: `${progressPercent(replayProgress)}%` }"></div>
        </div>
      </template>
      <span v-else-if="status === 'connecting'">{{ t("terminal.connecting") }}</span>
      <template v-else-if="status === 'reconnecting'">
        <span class="warn">{{ t("terminal.reconnecting") }}</span>
        <span
          v-if="peerConnectionFailureHint"
          class="peer-connection-failure"
          data-testid="peer-connection-failure"
        >{{ peerConnectionFailureHint }}</span>
        <button
          v-if="canRetryPeerQuickTunnel"
          type="button"
          class="peer-route-retry"
          data-testid="peer-quick-tunnel-retry"
          @click="retryPeerThroughQuickTunnel"
        >
          <Cloud :size="14" aria-hidden="true" />
          {{ t("terminal.route.retryQuickTunnel") }}
        </button>
      </template>
      <span v-else-if="waitingForOutput">{{ t("terminal.waitingForOutput") }}</span>
      <span v-else-if="loading">{{ t("terminal.loadingHistory") }}</span>
      <span v-else-if="status === 'ended'" class="dim">{{ t("terminal.ended") }}</span>
      <span v-else-if="status === 'error'" class="bad">{{ t("terminal.connectionError") }}</span>
      <button v-if="initialLoading && !isDriver"
        class="viewer-overlay-btn" data-testid="take-control" :disabled="takeoverPending"
        :aria-busy="takeoverPending" @click="takeControl">
        <span v-if="takeoverPending" class="terminal-loading-spinner" aria-hidden="true"></span>
        {{ t(takeoverPending ? "terminal.takingControl" : "terminal.takeControl") }}
      </button>
      <span v-if="initialLoading && !isDriver" class="viewer-overlay-hint">{{ takeControlHint }}</span>
    </div>
    <Teleport v-if="!isLocalSession" defer :to="routeIndicatorTarget">
      <span
        class="session-route-indicator"
        :class="`route-${routeDiagnostics.route}`"
        v-tooltip="routeDiagnosticsTitle"
        data-testid="session-route-indicator"
      >{{ routeLabel }}</span>
    </Teleport>
    <TerminalSearchBar
      :open="searchOpen"
      :focus-seq="searchFocusSeq"
      :result-index="searchResultIndex"
      :result-count="searchResultCount"
      @find="onSearchFind"
      @close="onSearchClose"
    />
    <ol
      v-if="promptSuggestionState.candidates.length > 0"
      class="prompt-suggestions"
      data-testid="prompt-suggestions"
      :style="{ bottom: promptSuggestionBottom }"
      role="listbox"
    >
      <li v-for="(candidate, index) in promptSuggestionState.candidates" :key="candidate.text">
        <button
          type="button"
          class="prompt-suggestion"
          :class="{ selected: index === promptSuggestionState.selectedIndex }"
          v-tooltip="candidate.text"
          :aria-label="candidate.text"
          :aria-selected="index === promptSuggestionState.selectedIndex"
          role="option"
          @mousedown.prevent
          @click="acceptPromptSuggestion(index)"
        >
          <span class="prompt-suggestion-text">{{ candidate.text }}</span>
          <time class="prompt-suggestion-time">{{ promptHistoryTime(candidate.lastUsedAt) }}</time>
        </button>
      </li>
      <li class="prompt-suggestion-footer" aria-live="polite">
        <span>{{ promptSuggestionState.rangeStart + 1 }}–{{ promptSuggestionState.rangeStart + promptSuggestionState.candidates.length }} / {{ promptSuggestionState.total }}</span>
        <span>↑ ↓ · Tab · Esc</span>
      </li>
    </ol>
    <div v-if="!isDriver" v-show="!initialLoading && status !== 'ended' && status !== 'error'" class="viewer-overlay" aria-live="polite">
      <div class="viewer-overlay-card">
        <div class="viewer-overlay-title">{{ t("terminal.remoteHasTakenControl") }}</div>
        <div v-if="driverHostname" class="viewer-overlay-host">{{ t("terminal.byHost", { host: driverHostname }) }}</div>
        <div class="viewer-overlay-hint">{{ takeControlHint }}</div>
        <button ref="takeControlBtnRef" class="viewer-overlay-btn" data-testid="take-control"
          :disabled="takeoverPending" :aria-busy="takeoverPending" @click="takeControl">
          <span v-if="takeoverPending" class="terminal-loading-spinner" aria-hidden="true"></span>
          {{ t(takeoverPending ? "terminal.takingControl" : "terminal.takeControl") }}
        </button>
      </div>
    </div>
    <Teleport to="body">
      <div
        v-if="menuOpen"
        ref="menuRef"
        class="term-context-menu"
        :style="{ left: `${menuX}px`, top: `${menuY}px` }"
        @mousedown.stop
        @click.stop
      >
        <div v-if="menuLinkHit?.kind === 'http'" class="term-link-address" dir="ltr">{{ menuLinkHit.text }}</div>
        <button v-if="menuLinkHit" class="term-context-item" @click="onMenuOpenLink"><ExternalLink class="ctx-icon" /><span>{{ t("terminal.contextMenu.openLink") }}</span></button>
        <button v-if="menuLinkHit" class="term-context-item" @click="onMenuCopyLink"><Link2 class="ctx-icon" /><span>{{ t("terminal.contextMenu.copyLink") }}</span></button>
        <button v-if="menuRevealPath" class="term-context-item" data-test="term-reveal-in-os" @click="onMenuRevealInOS"><FolderSearch class="ctx-icon" /><span>{{ t("terminal.contextMenu.revealInOS") }}</span></button>
        <button class="term-context-item" :disabled="!menuHasSelection" @click="onMenuCopy"><Copy class="ctx-icon" /><span>{{ t("common.copy") }}</span></button>
        <button class="term-context-item" :disabled="!menuCanPaste || pasteBusy" @click="onMenuPaste"><ClipboardPaste class="ctx-icon" /><span>{{ t("common.paste") }}</span></button>
        <button class="term-context-item" :disabled="!menuCanSend" @click="onMenuSend"><Send class="ctx-icon" /><span>{{ t("terminal.sendSelection") }}</span></button>
        <button class="term-context-item" @click="onMenuClear"><Eraser class="ctx-icon" /><span>{{ t("terminal.clearBuffer") }}</span></button>
        <button class="term-context-item" :disabled="!menuCanResize" @click="onMenuResize"><Maximize2 class="ctx-icon" /><span>{{ t("terminal.resize") }}</span></button>
        <button
          v-if="canDetach"
          class="term-context-item"
          data-test="term-detach"
          @click="emit('detach'); closeContextMenu()"
        ><PanelTopOpen class="ctx-icon" /><span>{{ t("terminal.detachToTab") }}</span></button>
        <button
          v-for="item in pluginMenuItems"
          :key="item.id"
          class="term-context-item"
          :disabled="item.disabled"
          @click="item.onClick(); closeContextMenu()"
        ><span class="ctx-icon-placeholder" aria-hidden="true"></span><span>{{ item.label }}</span></button>
      </div>
    </Teleport>
    <VoiceInputControl
      v-if="platform.voice && !previewViewActive"
      :style="{ bottom: voiceControlBottom }"
      :can-start="voiceCanSend"
      :can-insert="voiceCanSend"
      :locale="voiceLocale"
      @insert="terminalInputSender.send"
      @toast="onVoiceToast"
    />
    <div
      v-if="!templatesHidden && !previewViewActive"
      class="template-bar"
      :class="{ 'voice-space': Boolean(platform.voice) }"
      data-testid="template-bar"
      :style="{ bottom: templateBarBottom }"
      @pointerdown.capture="onKeyboardControlPointerDown"
    >
      <div class="template-scroll" @wheel.passive="onTemplateBarWheel">
        <button
          v-for="tpl in templates"
          :key="tpl.id"
          class="template-btn"
          :data-testid="`template-btn-${tpl.id}`"
          v-tooltip="tpl.hotkey || ''"
          tabindex="-1"
          @touchstart="onKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="onKeyboardControlTouchEnd($event, () => requestTemplateSend(tpl))"
          @pointerdown="onKeyboardControlPointerDown"
          @click="onKeyboardControlClick(() => requestTemplateSend(tpl))"
        >{{ tpl.label }}</button>
      </div>
      <div
        v-if="snippets.length > 0"
        class="snippet-entry"
        @mouseenter="openSnippets"
        @mouseleave="scheduleCloseSnippets"
        @focusin="openSnippets"
        @focusout="scheduleCloseSnippets"
      >
        <button
          ref="snippetTriggerRef"
          type="button"
          class="snippet-trigger"
          data-testid="snippet-trigger"
          :aria-expanded="snippetsOpen"
          aria-haspopup="menu"
          @touchstart="onKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="onKeyboardControlTouchEnd($event, toggleSnippets)"
          @pointerdown="onKeyboardControlPointerDown"
          @click="onKeyboardControlClick(toggleSnippets)"
        >{{ t("terminal.snippets.title") }}</button>
        <div
          v-if="snippetsOpen"
          ref="snippetPanelRef"
          class="snippet-panel"
          data-testid="snippet-panel"
          role="menu"
          :style="{ width: `${snippetPanelWidth}px` }"
          @mouseenter="openSnippets"
          @mouseleave="scheduleCloseSnippets"
          @pointerdown.stop="onKeyboardControlPointerDown"
          @click.stop
        >
          <div class="snippet-list">
            <div v-for="snippet in snippets" :key="snippet.id" class="snippet-row" role="menuitem">
              <div class="snippet-copy">
                <div class="snippet-label" v-tooltip="snippet.label">{{ snippet.label }}</div>
                <code class="snippet-preview" v-tooltip="snippet.text">{{ snippet.text }}</code>
              </div>
              <div class="snippet-actions">
                <button
                  type="button"
                  class="snippet-action-btn"
                  :disabled="!snippetsCanSend"
                  :aria-label="t('terminal.snippets.run')"
                  v-tooltip="t('terminal.snippets.run')"
                  @touchstart="onKeyboardControlTouchStart"
                  @touchmove="onKeyboardControlTouchMove"
                  @touchcancel="onKeyboardControlTouchCancel"
                  @touchend="onKeyboardControlTouchEnd($event, () => onSnippetRun(snippet))"
                  @pointerdown="onKeyboardControlPointerDown"
                  @click="onKeyboardControlClick(() => onSnippetRun(snippet))"
                ><Play :size="13" /></button>
                <button
                  type="button"
                  class="snippet-action-btn"
                  :disabled="!snippetsCanSend"
                  :aria-label="t('common.paste')"
                  v-tooltip="t('common.paste')"
                  @touchstart="onKeyboardControlTouchStart"
                  @touchmove="onKeyboardControlTouchMove"
                  @touchcancel="onKeyboardControlTouchCancel"
                  @touchend="onKeyboardControlTouchEnd($event, () => onSnippetPaste(snippet))"
                  @pointerdown="onKeyboardControlPointerDown"
                  @click="onKeyboardControlClick(() => onSnippetPaste(snippet))"
                ><ClipboardPaste :size="13" /></button>
                <button
                  v-if="platform.caps.wailsBindings"
                  type="button"
                  class="snippet-action-btn snippet-batch-btn"
                  :data-testid="`snippet-batch-${snippet.id}`"
                  :aria-label="t('snippets.batchRun')"
                  v-tooltip="t('snippets.batchRun')"
                  @touchstart="onKeyboardControlTouchStart"
                  @touchmove="onKeyboardControlTouchMove"
                  @touchcancel="onKeyboardControlTouchCancel"
                  @touchend="onKeyboardControlTouchEnd($event, () => openBatchSnippet(snippet))"
                  @pointerdown="onKeyboardControlPointerDown"
                  @click="onKeyboardControlClick(() => openBatchSnippet(snippet))"
                ><ServerCog :size="14" /></button>
              </div>
            </div>
          </div>
          <div v-if="snippetError" class="snippet-error">{{ snippetError }}</div>
          <div v-else-if="!snippetsCanSend" class="snippet-disabled">{{ t("terminal.snippets.notWritable") }}</div>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <SnippetRunPanel
        v-if="batchSnippet"
        :snippet-label="batchSnippet.label"
        :snippet-text="batchSnippet.text"
        @close="closeBatchSnippet"
      />
    </Teleport>
    <div
      v-if="showAuxKeyBar && !previewViewActive"
      class="aux-key-bar"
      :class="{ 'voice-space': Boolean(platform.voice) && templatesHidden }"
      data-testid="terminal-aux-key-bar"
      @pointerdown.capture="onKeyboardControlPointerDown"
    >
      <input
        ref="filePicker"
        class="file-picker-input"
        data-testid="terminal-file-input"
        type="file"
        @change="onFilePicked"
      />
      <input
        ref="imagePicker"
        class="file-picker-input"
        data-testid="terminal-image-input"
        type="file"
        accept="image/*"
        @change="onImagePicked"
      />
      <button
        type="button"
        class="aux-key-btn keyboard-toggle-btn"
        data-testid="terminal-hide-keyboard"
        tabindex="-1"
        v-tooltip="softKeyboardCollapsed ? 'Show keyboard' : 'Hide keyboard'"
        @touchstart.prevent.stop="onAuxKeyboardControlTouchStart"
        @touchmove="onKeyboardControlTouchMove"
        @touchcancel="onKeyboardControlTouchCancel"
        @touchend.stop="onKeyboardControlTouchEnd($event, toggleSoftKeyboard)"
        @pointerdown.stop="onKeyboardControlPointerDown"
        @click.prevent.stop="onKeyboardControlClick(toggleSoftKeyboard)"
      >{{ softKeyboardCollapsed ? '打开键盘 ⌃' : '折叠键盘 ⌄' }}</button>
      <div
        class="aux-key-scroll"
        data-testid="terminal-aux-key-scroll"
        @wheel.passive="onTemplateBarWheel"
      >
        <button
          v-for="key in auxKeys"
          :key="key.id"
          type="button"
          class="aux-key-btn"
          :data-testid="`terminal-aux-key-${key.id}`"
          :disabled="!auxKeysCanSend"
          tabindex="-1"
          @touchstart.prevent="onAuxKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="sendAuxTouch(key.seq, $event)"
          @pointerdown="onShortcutPointerDown"
          @pointermove="onShortcutPointerMove"
          @pointercancel="onShortcutPointerCancel"
          @pointerup="sendAuxPointer(key.seq, $event)"
        >{{ key.label }}</button>
        <button
          type="button"
          class="aux-key-btn"
          data-testid="terminal-pick-image"
          :disabled="!pasteBlobCanSend"
          @touchstart.prevent="onAuxKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="onKeyboardControlTouchEnd($event, openImagePicker)"
          @pointerdown="onKeyboardControlPointerDown"
          @click="onKeyboardControlClick(openImagePicker)"
        >{{ t("terminal.pickImage") }}</button>
        <button
          type="button"
          class="aux-key-btn"
          data-testid="terminal-paste-confirm-open"
          :disabled="!auxKeysCanSend"
          @touchstart.prevent="onAuxKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="onKeyboardControlTouchEnd($event, openPasteConfirm)"
          @pointerdown="onKeyboardControlPointerDown"
          @click="onKeyboardControlClick(openPasteConfirm)"
        >{{ t("mobile.pasteClipboard") }}</button>
        <button
          type="button"
          class="aux-key-btn"
          data-testid="terminal-pick-file"
          :disabled="!pasteBlobCanSend"
          @touchstart.prevent="onAuxKeyboardControlTouchStart"
          @touchmove="onKeyboardControlTouchMove"
          @touchcancel="onKeyboardControlTouchCancel"
          @touchend="onKeyboardControlTouchEnd($event, openFilePicker)"
          @pointerdown="onKeyboardControlPointerDown"
          @click="onKeyboardControlClick(openFilePicker)"
        >{{ t("terminal.pickFile") }}</button>
      </div>
    </div>
    <div
      v-if="templateConfirmOpen"
      class="template-confirm-panel"
      data-testid="template-confirm-panel"
      @pointerdown.capture="onKeyboardControlPointerDown"
      @click.stop
    >
      <div class="template-confirm-copy">
        <div class="template-confirm-label">{{ pendingTemplateConfirm?.label }}</div>
        <div class="template-confirm-text">{{ pendingTemplateConfirm?.text }}</div>
      </div>
      <button
        type="button"
        class="template-confirm-btn"
        data-testid="template-confirm-cancel"
        tabindex="-1"
        @touchstart="onKeyboardControlTouchStart"
        @touchmove="onKeyboardControlTouchMove"
        @touchcancel="onKeyboardControlTouchCancel"
        @touchend="onKeyboardControlTouchEnd($event, cancelTemplateSend)"
        @pointerdown="onKeyboardControlPointerDown"
        @click="onKeyboardControlClick(cancelTemplateSend)"
      >{{ t("common.cancel") }}</button>
      <button
        type="button"
        class="template-confirm-btn primary"
        data-testid="template-confirm-send"
        tabindex="-1"
        @touchstart="onKeyboardControlTouchStart"
        @touchmove="onKeyboardControlTouchMove"
        @touchcancel="onKeyboardControlTouchCancel"
        @touchend="onKeyboardControlTouchEnd($event, confirmTemplateSend)"
        @pointerdown="onKeyboardControlPointerDown"
        @click="onKeyboardControlClick(confirmTemplateSend)"
      >发送</button>
    </div>
    <div
      v-if="pasteConfirmOpen"
      class="paste-confirm-panel"
      data-testid="terminal-paste-confirm-panel"
      @pointerdown.capture="onKeyboardControlPointerDown"
      @click.stop
    >
      <textarea
        v-model="pasteConfirmText"
        class="paste-confirm-input"
        :placeholder="t('mobile.pastePreview')"
        rows="2"
      ></textarea>
      <button
        type="button"
        class="paste-confirm-btn"
        data-testid="terminal-paste-cancel"
        tabindex="-1"
        @touchstart="onKeyboardControlTouchStart"
        @touchmove="onKeyboardControlTouchMove"
        @touchcancel="onKeyboardControlTouchCancel"
        @touchend="onKeyboardControlTouchEnd($event, closePasteConfirm)"
        @pointerdown="onKeyboardControlPointerDown"
        @click="onKeyboardControlClick(closePasteConfirm)"
      >{{ t("common.cancel") }}</button>
      <button
        type="button"
        class="paste-confirm-btn primary"
        data-testid="terminal-paste-confirm"
        :disabled="!auxKeysCanSend || !pasteConfirmText"
        tabindex="-1"
        @touchstart="onKeyboardControlTouchStart"
        @touchmove="onKeyboardControlTouchMove"
        @touchcancel="onKeyboardControlTouchCancel"
        @touchend="onKeyboardControlTouchEnd($event, confirmMobilePaste)"
        @pointerdown="onKeyboardControlPointerDown"
        @click="onKeyboardControlClick(confirmMobilePaste)"
      >{{ t("mobile.pasteConfirm") }}</button>
    </div>
  </div>
</template>

<style scoped>
.term-view {
  position: absolute;
  inset: 0;
  background: var(--terminal-bg);
  overflow: hidden;
}
.term {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 30px;
}
.service-preview-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}
.service-preview-reconnecting {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: center;
  color: var(--fg);
  background: var(--terminal-overlay, rgba(13, 17, 23, 0.9));
  font: 13px var(--font-mono);
}
.service-preview-reconnecting-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.25);
  border-top-color: var(--fg);
  border-radius: 50%;
  animation: service-preview-spin 0.8s linear infinite;
}
@keyframes service-preview-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .service-preview-reconnecting-spinner { animation: none; }
}
:global(.service-preview-controls) {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  pointer-events: auto;
}
:global(.session-input-history-trigger) {
  width: 26px;
  height: 26px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--fg-dim);
  background: rgba(13, 17, 23, 0.88);
  cursor: pointer;
  pointer-events: auto;
}
:global(.session-input-history-trigger:hover),
:global(.session-input-history-trigger:focus-visible),
:global(.session-input-history-trigger.active) {
  color: var(--fg);
  border-color: var(--accent);
  outline: none;
}
.session-input-history-panel-host {
  display: contents;
}
/* The add-port form is always a popover panel anchored under the controls,
   whether opened from the switcher (previews exist) or as the first preview. */
:global(.service-preview-port-form) {
  position: absolute;
  top: 34px;
  right: 0;
  z-index: 8;
  width: 330px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--terminal-overlay);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}
:global(.service-preview-port-form button:not(.trigger)) {
  border: 0;
  border-radius: 5px;
  padding: 4px 8px;
  color: var(--fg-dim);
  background: transparent;
  font: 12px var(--font-mono);
  cursor: pointer;
}
:global(.service-preview-port-form button[type="submit"]) {
  color: var(--fg);
  background: rgba(255, 255, 255, 0.1);
}
:global(.service-preview-port-form button:disabled) {
  opacity: 0.55;
  cursor: default;
}
:global(.service-preview-host) {
  width: 100%;
}
:global(.service-preview-host .trigger) {
  height: 27px;
  padding: 3px 7px;
  border-radius: 5px;
  background: var(--bg);
  font: 12px var(--font-mono);
}
:global(.service-preview-host .menu) {
  background: var(--terminal-overlay);
  font: 12px var(--font-mono);
}
:global(.service-preview-host .option) {
  padding: 6px 8px;
}
:global(.service-preview-mapping-row) {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 24px;
  align-items: center;
  gap: 5px;
}
:global(.service-preview-mapping-row input) {
  width: auto;
  min-width: 0;
}
:global(.service-preview-mapping-row input + input) {
  width: auto;
}
:global(.service-preview-mapping-row.root-mapping) {
  grid-template-columns: 76px minmax(0, 1fr);
}
:global(.service-preview-path) {
  color: var(--fg-dim);
  font: 12px var(--font-mono);
}
:global(.preview-add-mapping) {
  white-space: nowrap;
}
:global(.service-preview-form-actions) {
  display: flex;
  align-items: center;
  gap: 4px;
}
:global(.service-preview-form-spacer) { flex: 1; }
:global(.service-preview-port-form input) {
  width: 76px;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 3px 6px;
  color: var(--fg);
  background: var(--bg);
  font: 12px var(--font-mono);
  outline: none;
}
:global(.service-preview-port-form input:focus) {
  border-color: var(--accent);
}
:global(.service-preview-port-form .service-preview-mapping-row input) {
  width: 100%;
}
.template-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: visible;
  padding: 2px 8px;
  border-top: 1px solid var(--border);
  background: var(--panel);
  /* The popover extends over xterm's viewport (z-index: 5). Keep the whole
     bar in a higher stacking context so the transparent viewport cannot win
     hit-testing over visible Snippet actions. */
  z-index: 6;
  /* Hide the WebKit scrollbar gutter — the row scrolls with wheel/trackpad
     and individual buttons are reachable via keyboard; the scrollbar itself
     just steals 12-15px of vertical space we'd rather give to the terminal. */
}
.template-scroll {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.template-bar.voice-space { padding-right: 40px; }
.template-scroll::-webkit-scrollbar { display: none; }
.snippet-entry { position: relative; flex: 0 0 auto; height: 22px; }
.snippet-trigger {
  height: 22px;
  padding: 0 9px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  color: var(--accent);
  background: var(--bg);
  font: 600 0.74rem var(--font-mono);
  cursor: pointer;
}
.snippet-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.snippet-panel {
  position: absolute;
  right: 0;
  bottom: 26px;
  width: min(440px, calc(100vw - 24px));
  max-height: min(420px, calc(100vh - 90px));
  overflow: hidden;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.38);
  z-index: 8;
}
.snippet-list { max-height: min(360px, calc(100vh - 140px)); overflow-y: auto; }
.snippet-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 6px;
  align-items: center;
  min-height: 44px;
  padding: 5px 6px;
  border-radius: 5px;
}
.snippet-row:hover, .snippet-row:focus-within { background: color-mix(in srgb, var(--accent) 10%, var(--bg)); }
.snippet-copy { min-width: 0; }
.snippet-label, .snippet-preview { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.snippet-label { color: var(--fg); font: 600 0.78rem var(--font-mono); }
.snippet-preview { margin-top: 2px; color: var(--fg-dim); font: 0.7rem var(--font-mono); }
.snippet-actions { display: flex; gap: 3px; opacity: 0; pointer-events: none; }
.snippet-row:hover .snippet-actions, .snippet-row:focus-within .snippet-actions { opacity: 1; pointer-events: auto; }
.snippet-actions button {
  width: 24px;
  height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--fg);
  background: var(--bg);
  font: 0.72rem var(--font-mono);
  cursor: pointer;
}
.snippet-actions button:first-child { color: var(--accent); border-color: var(--accent); }
.snippet-actions .snippet-batch-btn { width: 24px; }
.snippet-actions button:disabled { opacity: 0.45; cursor: default; }
.snippet-error, .snippet-disabled { padding: 6px 8px 2px; color: var(--bad); font: 0.7rem var(--font-mono); }
.snippet-disabled { color: var(--fg-dim); }
@media (hover: none), (pointer: coarse) {
  .snippet-actions { opacity: 1; pointer-events: auto; }
  .snippet-panel { width: min(94vw, 440px); }
}
.aux-key-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  padding: 2px 8px;
  border-top: 1px solid var(--border);
  background: var(--panel);
  z-index: 4;
}
.aux-key-bar.voice-space { padding-right: 40px; }
.aux-key-scroll {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.aux-key-scroll::-webkit-scrollbar { display: none; }
.file-picker-input {
  display: none;
}
.template-btn {
  flex: 0 0 auto;
  height: 22px;
  padding: 0 10px;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--fg);
  font-size: 0.76rem;
  font-family: var(--font-mono);
  cursor: pointer;
}
.template-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.aux-key-btn {
  flex: 0 0 auto;
  min-width: 34px;
  height: 22px;
  padding: 0 9px;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--fg);
  font-size: 0.76rem;
  font-family: var(--font-mono);
  cursor: pointer;
}
.aux-key-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.aux-key-btn:disabled {
  color: var(--fg-dim);
  cursor: default;
  opacity: 0.55;
}
.keyboard-toggle-btn {
  min-width: 76px;
  font-weight: 600;
}
.template-confirm-panel {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: calc(60px + env(safe-area-inset-bottom));
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 6px;
  align-items: center;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  z-index: 6;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.template-confirm-copy {
  min-width: 0;
}
.template-confirm-label {
  color: var(--fg);
  font: 600 0.78rem var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.template-confirm-text {
  margin-top: 2px;
  color: var(--fg-dim);
  font: 0.72rem var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.template-confirm-btn {
  height: 30px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg);
  padding: 0 10px;
  cursor: pointer;
}
.template-confirm-btn.primary {
  border-color: var(--accent);
  color: var(--accent);
}
.paste-confirm-panel {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: calc(30px + env(safe-area-inset-bottom));
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 6px;
  align-items: center;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  z-index: 6;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.paste-confirm-input {
  min-width: 0;
  resize: vertical;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--terminal-bg);
  color: var(--fg);
  padding: 6px 8px;
  font: 0.78rem var(--font-mono);
}
.paste-confirm-btn {
  height: 30px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg);
  padding: 0 10px;
  cursor: pointer;
}
.paste-confirm-btn.primary {
  border-color: var(--accent);
  color: var(--accent);
}
.paste-confirm-btn:disabled {
  color: var(--fg-dim);
  border-color: var(--border);
  cursor: default;
  opacity: 0.55;
}
.term :deep(.xterm) {
  /* FitAddon subtracts padding from the xterm element, not this host. */
  padding: 6px 8px;
}
.term :deep(.xterm-viewport) {
  top: 6px;
  right: 8px;
  bottom: 6px;
  left: 8px;
  /* Stack the scrollable viewport ABOVE .xterm-screen (which xterm renders
     as a sibling immediately after — .xterm-screen wins the default stacking
     otherwise, so a finger landing on rendered text never reaches viewport
     and native `touch-action: pan-y` scroll never fires). Transparent bg is
     required because xterm's default is opaque #000, which would hide the
     canvas beneath. See xterm.js #3613 / #512 (scrollbar is unclickable). */
  z-index: 5;
  background: transparent !important;
  touch-action: pan-y;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.term :deep(.xterm-helper-textarea) {
  caret-color: transparent;
}
.prompt-suggestions {
  position: absolute;
  left: 10px;
  right: 10px;
  z-index: 7;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 4px;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--terminal-overlay);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.32);
}
.prompt-suggestions li { min-width: 0; }
.prompt-suggestion {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-width: 0;
  height: 27px;
  padding: 0 8px;
  overflow: hidden;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-dim);
  font: 12px var(--font-mono);
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.prompt-suggestion-text {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
}
.prompt-suggestion-time {
  flex: 0 0 auto;
  color: var(--fg-dim);
  font-size: 11px;
}
.prompt-suggestion-footer {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 3px 8px 1px;
  color: var(--fg-dim);
  font: 11px var(--font-mono);
}
.prompt-suggestion:hover,
.prompt-suggestion.selected {
  background: color-mix(in srgb, var(--accent) 18%, var(--bg));
  color: var(--fg);
}
.overlay {
  position: absolute;
  top: 8px;
  right: 12px;
  background: var(--terminal-overlay);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--fg-dim);
  pointer-events: none;
}
.overlay.avoid-top-right-badge {
  top: 34px;
}
.overlay.initial-loading {
  top: 50%;
  left: 50%;
  right: auto;
  transform: translate(-50%, -50%);
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: calc(100% - 32px);
  box-sizing: border-box;
  padding: 18px 24px;
  border-radius: 10px;
  text-align: center;
  color: var(--fg);
}
.terminal-loading-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  vertical-align: middle;
  animation: terminal-loading-spin 800ms linear infinite;
}
.overlay:not(.initial-loading) > .terminal-loading-spinner {
  margin-right: 6px;
}
.initial-loading > .terminal-loading-spinner {
  width: 22px;
  height: 22px;
  margin-bottom: 4px;
}
@keyframes terminal-loading-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .terminal-loading-spinner { animation: none; }
  .overlay .progress-fill { transition: none; }
}
:global(.session-route-indicator) {
  display: inline-flex;
  align-items: center;
  color: var(--fg-dim);
  pointer-events: auto;
}
:global(.session-route-indicator)::before {
  content: "\00b7";
  margin-right: 6px;
  color: var(--fg-dim);
}
:global(.session-route-indicator.route-connecting-direct) {
  color: #d29922;
}
:global(.session-route-indicator.route-direct) {
  color: #3fb950;
}
:global(.session-route-indicator.route-connecting-lan) {
  color: #d29922;
}
:global(.session-route-indicator.route-lan) {
  color: #58a6ff;
}
.viewer-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  user-select: none;
  z-index: 5;
}
.viewer-overlay-card {
  background: var(--terminal-overlay);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 22px;
  text-align: center;
  pointer-events: auto;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
}
.viewer-overlay-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--fg);
}
.viewer-overlay-host {
  margin-top: 4px;
  font-size: 12px;
  color: var(--fg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  opacity: 0.85;
}
.viewer-overlay-hint {
  margin-top: 6px;
  font-size: 12px;
  color: var(--fg-dim);
}
.viewer-overlay-btn {
  margin-top: 8px;
  padding: 6px 14px;
  border: none;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: var(--accent);
  color: #fff;
  font-weight: 600;
  pointer-events: auto;
  cursor: pointer;
}
.viewer-overlay-btn:disabled {
  cursor: wait;
  opacity: 0.75;
}
.viewer-overlay-btn .terminal-loading-spinner {
  border-color: currentColor;
  border-top-color: transparent;
}
.overlay .warn { color: #d29922; }
.overlay .bad { color: var(--bad); }
.overlay .dim { color: var(--fg-dim); }
.peer-connection-failure {
  display: block;
  max-width: 360px;
  margin-top: 4px;
  color: var(--fg-dim);
  line-height: 1.45;
  white-space: normal;
}
.peer-route-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  margin-top: 8px;
  padding: 5px 10px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 14%, var(--bg));
  color: var(--fg);
  cursor: pointer;
  pointer-events: auto;
}
.progress-track {
  width: 190px;
  height: 4px;
  margin-top: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.24);
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--accent), #4ade80);
  transition: width 120ms ease;
}
.term-link-target, .term-link-address {
  font-size: 12px;
  color: var(--fg);
  padding: 4px 8px;
  unicode-bidi: isolate;
}
.term-link-target {
  position: absolute;
  left: 0;
  z-index: 4;
  pointer-events: none;
  max-width: 100%;
  box-sizing: border-box;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  background: var(--terminal-bg);
  border: 1px solid var(--border);
  border-radius: 0 5px 0 0;
}
.term-link-address {
  overflow-wrap: anywhere;
  max-height: 6em;
  overflow-y: auto;
  border-bottom: 1px solid var(--border);
}
.term-context-menu {
  position: fixed;
  min-width: 190px;
  max-width: min(340px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  padding: 4px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(13, 17, 23, 0.96);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  z-index: 1000;
}
.term-context-item {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  width: 100%;
  border: none;
  background: transparent;
  color: var(--fg);
  text-align: left;
  padding: 8px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.term-context-item .ctx-icon {
  width: 15px;
  height: 15px;
  stroke-width: 1.8;
}
.ctx-icon-placeholder {
  width: 15px;
  height: 15px;
}
.term-context-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
}
.term-context-item:disabled {
  color: var(--fg-dim);
  cursor: default;
}
.term-view.focused::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 10;
  box-shadow: inset 0 0 0 1px var(--accent);
  pointer-events: none;
}
</style>
