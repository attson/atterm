import { describe, expect, it, test, vi } from "vitest";
import source from "./TerminalView.vue?raw";
import switcherSource from "./ServicePreviewSwitcher.vue?raw";
import quickTemplatesSource from "../composables/useQuickTemplates.ts?raw";
import paneSource from "./PaneGrid.vue?raw";
import appSource from "../App.vue?raw";
import searchBarSource from "./TerminalSearchBar.vue?raw";
import { collectContextMenuItems } from "../plugins/contextMenuItems";
import type { ContextMenuPlugin } from "../plugins/types";
import { createDeferredInputSender } from "../lib/deferredInputSender";

function styleBlockFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
}

describe("TerminalView plugin connection registry", () => {
  test("registers its live Relay or Peer FS connection and only removes its own entry", () => {
    expect(appSource).toContain(
      "reactive(new Map<string, SessionFSConnection>())",
    );
    expect(appSource).toMatch(/const selectedPane = computed<Pane \| null>/);
    expect(appSource).toMatch(/watch\(selectedPane,/);
    expect(source).toContain('"atterm:pluginSessionConnections"');
    expect(source).toMatch(/pluginSessionConnections\?\.set\(props\.sessionId, conn\)/);
    expect(source).toMatch(/pluginSessionConnections\?\.get\(props\.sessionId\) === conn/);
    expect(source).toMatch(/pluginSessionConnections\?\.delete\(props\.sessionId\)/);
    expect(source).toMatch(/pluginInputSenders\?\.set\(props\.sessionId, pluginInputSender\)/);
    expect(source).toMatch(/pluginInputSenders\?\.get\(props\.sessionId\) === pluginInputSender/);
    expect(source).toMatch(/pluginInputSenders\?\.delete\(props\.sessionId\)/);
  });

  test("registers snippet targets with live writability and removes only its own target", () => {
    expect(appSource).toContain('provide("atterm:snippetSessions", sessions.all)');
    expect(appSource).toContain('provide("atterm:snippetSessionTargets", snippetSessionTargets)');
    expect(source).toContain('"atterm:snippetSessionTargets"');
    expect(source).toMatch(/snippetSessionTarget\s*=\s*\{[\s\S]*?send:\s*terminalInputSender\.send,[\s\S]*?canSend:\s*\(\)\s*=>\s*snippetsCanSend\.value/);
    expect(source).toMatch(/snippetSessionTargets\?\.set\(props\.sessionId, snippetSessionTarget\)/);
    expect(source).toMatch(/snippetSessionTargets\?\.get\(props\.sessionId\) === snippetSessionTarget/);
    expect(source).toMatch(/snippetSessionTargets\.delete\(props\.sessionId\)/);
  });
});

describe("TerminalView voice input wiring", () => {
  test("routes reviewed text through the existing input sender without adding Enter", () => {
    const sendInput = vi.fn();
    const sender = createDeferredInputSender();
    sender.setTarget(sendInput);
    sender.send("hello");

    expect(sendInput).toHaveBeenCalledWith("hello");
    expect(sendInput).not.toHaveBeenCalledWith("hello\r");
    expect(source).toContain("<VoiceInputControl");
    expect(source).toMatch(/@insert="terminalInputSender\.send"/);
  });
});

describe("TerminalView direct transport plumbing", () => {
  test("keeps the public signaling endpoint separate from the Relay attach endpoint", () => {
    expect(appSource).toContain(':direct-endpoint="directSignalEndpoint"');
    expect(paneSource).toContain(':direct-endpoint="pane.remote ? directEndpoint : null"');
    expect(paneSource).toContain(':prefer-direct="pane.remote && preferDirect"');
    expect(source).toContain("directEndpoint: props.directEndpoint");
    expect(source).toContain("directTransportFactory: platform.directConnection.createTransport");
    expect(source).toContain("preferDirect: props.preferDirect");
  });

  test("explains restrictive NAT without presenting Rendezvous as a data relay", () => {
    expect(source).toContain('data-testid="peer-connection-failure"');
    expect(source).toContain('terminal.route.peerFailure.iceFailed');
    expect(source).toContain('props.peerDirect && routeDiagnostics.value.fallbackReason');
  });

  test("labels a selected relay ICE candidate as TURN relay", () => {
    expect(source).toContain('routeDiagnostics.value.candidateType === "relay"');
    expect(source).toContain('t("terminal.route.turnRelay")');
  });

  test("offers Quick Tunnel only after the native route cache confirms it", () => {
    expect(source).toContain('data-testid="peer-quick-tunnel-retry"');
    expect(source).toContain('platform.peer?.getSessionRouteStatus');
    expect(source).toMatch(/canRetryPeerQuickTunnel[\s\S]*peerQuickTunnelAvailable\.value/);
    expect(source).toContain('conn.setRoute("quick_tunnel")');
    expect(source).toContain("resolveQuickTunnelFallback: refreshPeerRouteStatus");
    expect(source).toContain("resolveDirectFailback: resolvePeerDirectFailback");
  });
});

describe("TerminalView submitted input history", () => {
  test("mounts one pane-scoped button and keeps the panel outside terminal sizing", () => {
    expect(paneSource).toContain('`session-input-history-controls-${pane.sessionId}`');
    expect(source).toContain("const inputHistoryTarget = computed(() => `#session-input-history-controls-${props.sessionId}`)");
    expect(source).toContain('<Teleport v-if="focused" defer :to="inputHistoryTarget">');
    expect(source).toContain('data-test="session-input-history-trigger"');
    expect(source).toContain("<SessionInputHistoryPanel");
    expect(source).toMatch(/<SessionInputHistoryPanel[\s\S]*?v-if="inputHistoryOpen"/);
  });

  test("resolves historical image placeholders through the pane-scoped preview cache", () => {
    expect(source).toMatch(/resolveInputHistoryImage[\s\S]*?imagePreviewDisposer\?\.resolveHistoryImage/);
    expect(source).toContain(':resolve-image="resolveInputHistoryImage"');
  });

  test("records user submissions and resolves AGY history attachments through the pane cache", () => {
    expect(source).toMatch(/terminalInputSender\.setTarget[\s\S]*?imagePreviewDisposer\?\.noteInput\(text\)[\s\S]*?conn\?\.sendInput\(text\)/);
    expect(source).toMatch(/resolveInputHistoryAttachments[\s\S]*?imagePreviewDisposer\?\.resolveHistoryAttachments/);
    expect(source).toContain(':resolve-attachments="resolveInputHistoryAttachments"');
  });

  test("loads local history through the platform bridge and remote history through the live connection", () => {
    expect(source).toMatch(/props\.isLocalSession[\s\S]*?platform\.sessions\.getInputHistory/);
    expect(source).toMatch(/conn instanceof SessionConnection[\s\S]*?conn\.requestInputHistory\(\)/);
    expect(source).toMatch(/inputHistoryRequestGeneration/);
    expect(source).toMatch(/SessionInputHistoryError[\s\S]*?history_locked/);
  });

  test("closes on Escape and an outside pointer without stealing panel interactions", () => {
    expect(source).toContain('document.addEventListener("pointerdown", onInputHistoryDocumentPointerDown, true)');
    expect(source).toContain('document.addEventListener("keydown", onInputHistoryDocumentKeyDown)');
    expect(source).toMatch(/onInputHistoryDocumentKeyDown[\s\S]*?event\.key !== "Escape"[\s\S]*?closeInputHistory/);
    expect(source).toMatch(/onInputHistoryDocumentPointerDown[\s\S]*?inputHistoryTriggerRef[\s\S]*?inputHistoryPanelRef[\s\S]*?closeInputHistory/);
  });

  test("closes an open history panel when its pane loses focus", () => {
    expect(source).toMatch(
      /watch\(\s*\(\)\s*=>\s*props\.focused,[\s\S]*?if\s*\(isFocused\)[\s\S]*?else\s*\{\s*closeInputHistory\(\)/,
    );
  });
});

describe("TerminalView desktop prompt history suggestions", () => {
  test("receives AI metadata from PaneGrid and gates the desktop-only sidecar", () => {
    expect(paneSource).toContain(':session-type="sessionInfoFor(pane)?.type"');
    expect(paneSource).toContain(':current-command="sessionInfoFor(pane)?.current_command"');
    expect(source).toMatch(/sessionType\?:\s*string/);
    expect(source).toMatch(/currentCommand\?:\s*string/);
    expect(source).toMatch(/platform\.caps\.wailsBindings/);
    expect(source).toMatch(/platform\.promptHistory/);
    expect(source).toMatch(/props\.focused/);
    expect(source).toMatch(/props\.isLocalSession/);
    expect(source).toMatch(/isDriver\.value/);
    expect(source).toMatch(/status\.value\s*===\s*"attached"/);
    expect(source).toMatch(/props\.sessionType\s*===\s*"ai"/);
    expect(source).toMatch(/isCodexOrClaudeCommand\(props\.currentCommand/);
    expect(source).toMatch(/!previewViewActive\.value/);
    expect(source).toMatch(/watch\(\[\(\) => props\.sessionId, \(\) => props\.currentCommand\]/);
  });

  test("intercepts suggestion navigation before xterm and sends only accepted suffix", () => {
    expect(source).toContain("createPromptDraftTracker");
    expect(source).toContain("createPromptHistoryBrowser");
    expect(source).toMatch(/promptSuggestionController\.handleKey\(e\.key\)/);
    expect(source).toMatch(/if \(action\.handled\)[\s\S]*?return false/);
    expect(source).toMatch(/sendPromptSuggestionSuffix\(action\.suffix\)/);
    expect(source).toMatch(/terminalInputSender\.send\(suffix\)/);
    expect(source).not.toMatch(/sendPromptSuggestionSuffix[\s\S]{0,300}sendInput\([^)]*\\r/);
  });

  test("renders the unified five-row history UI with timestamps and range", () => {
    expect(source).toContain("formatPromptHistoryTime");
    expect(source).toContain('class="prompt-suggestion-time"');
    expect(source).toContain('class="prompt-suggestion-footer"');
    expect(source).toContain("promptSuggestionState.rangeStart + 1");
    expect(source).toContain("promptSuggestionState.total");
    expect(source).toMatch(/platform\.promptHistory\?\.page\(prefix, cursor, limit\)/);
  });

  test("acknowledges the global history shortcut only when this focused terminal can open it", () => {
    expect(source).toContain('document.addEventListener("atterm:open-prompt-history", onPromptHistoryRequest)');
    expect(source).toContain('document.removeEventListener("atterm:open-prompt-history", onPromptHistoryRequest)');
    expect(source).toMatch(/function onPromptHistoryRequest[\s\S]*?promptSuggestionActive\.value[\s\S]*?promptSuggestionController\.open[\s\S]*?event\.preventDefault\(\)/);
    expect(appSource).toContain('new Event("atterm:open-prompt-history", { cancelable: true })');
    expect(appSource).toContain("return request.defaultPrevented");
  });

  test("observes input as a failure-isolated sidecar and disposes it on unmount", () => {
    expect(source).toContain("isPromptDraftInputData(data)");
    expect(source).toMatch(/const classifiedInput = isPromptDraftInputData\(data\)/);
    expect(source).toMatch(/const fromUser = keyOriginated \|\| classifiedInput/);
    expect(source).toMatch(/if \(cleaned && fromUser && promptSuggestionActive\.value\)/);
    expect(source).toMatch(/try\s*\{[\s\S]*?promptDraftTracker\.feed\(cleaned\)[\s\S]*?catch/);
    expect(source).toMatch(/if \(cleaned\) focusCoalescer\?\.handle\(cleaned\)/);
    expect(source).toMatch(/promptSuggestionController\.dispose\(\)/);
  });

  test("renders an absolute overlay that does not participate in terminal sizing", () => {
    expect(source).toContain('data-testid="prompt-suggestions"');
    expect(source).toContain("promptSuggestionBottomOffset");
    expect(source).toMatch(/term\.buffer\.active\.cursorY/);
    expect(styleBlockFor('.prompt-suggestions')).toMatch(/position:\s*absolute/);
    expect(styleBlockFor('.prompt-suggestions')).toMatch(/z-index:/);
    expect(styleBlockFor('.prompt-suggestions')).toMatch(/left:\s*10px/);
    expect(styleBlockFor('.prompt-suggestions')).toMatch(/right:\s*10px/);
    const suggestionBlock = source.match(/data-testid="prompt-suggestions"[\s\S]*?<\/ol>/)?.[0] ?? "";
    expect(suggestionBlock).not.toMatch(/resize|safeFit/);
  });
});

describe("TerminalView async mount lifecycle", () => {
  test("does not attach after an async mount resumes on an unmounted view", () => {
    expect(source).toContain("let isAlive = true;");
    expect(source).toMatch(/await ensureTerm\(\);\s*if \(!isAlive\) return;/);
    expect(source).toMatch(/await getHostInfo\(\);[\s\S]*?if \(!isAlive\) return;/);
    expect(source).toMatch(/if \(subscriptionActive\.value\) \{[\s\S]*?scheduleTerminalResumeAfterReveal\(/);
    expect(source).toMatch(/onBeforeUnmount\(\(\) => \{\s*isAlive = false;/);
  });

  test("suspends hidden tab connections while keeping the xterm component mounted", () => {
    expect(source).toContain("scheduleTerminalActivation");
    expect(source).toMatch(
      /watch\(\s*\[\(\) => props\.active, subscriptionActive\],[\s\S]*?if \(isActive\)[\s\S]*?scheduleTerminalResumeAfterReveal\([\s\S]*?cancelTerminalResume\(\);[\s\S]*?conn\?\.suspend\(\)/,
    );
  });

  test("does not create a second websocket if activation races async mount completion", () => {
    expect(source).toMatch(/function ensureConnection\(\)[\s\S]*?if \(conn\) return conn;/);
    expect(source).toMatch(/function startConnection\(\) \{[\s\S]*?ensureConnection\(\)[\s\S]*?connection\.attach\(\)/);
  });

  test("creates the connection before delayed activation so early input has a queue target", () => {
    const mountedBody = source.match(/onMounted\(async \(\) => \{[\s\S]*?\n\}\);/);
    expect(mountedBody).not.toBeNull();
    expect(mountedBody![0]).toMatch(
      /if \(subscriptionActive\.value\) \{[\s\S]*?ensureConnection\(\);[\s\S]*?scheduleTerminalResumeAfterReveal\(/,
    );

    const activeWatch = source.match(/watch\(\s*\[\(\) => props\.active, subscriptionActive\],[\s\S]*?\n\);/);
    expect(activeWatch).not.toBeNull();
    expect(activeWatch![0]).toMatch(
      /if \(isActive\) \{[\s\S]*?ensureConnection\(\);[\s\S]*?scheduleTerminalResumeAfterReveal\(/,
    );
    expect(source).toContain("createDeferredInputSender");
    expect(source).toMatch(/focusCoalescer\s*=\s*createFocusReportCoalescer\(\{ send: terminalInputSender\.send \}\)/);
    expect(source).toMatch(/terminalInputSender\.setTarget\(\(text\) => \{[\s\S]*?imagePreviewDisposer\?\.noteInput\(text\);[\s\S]*?conn\?\.sendInput\(text\);[\s\S]*?\}\)/);
  });

  test("checks liveness inside ensureTerm after each async dependency", () => {
    expect(source).toMatch(/function isLiveTerminal\(\): boolean/);
    expect(source).toMatch(/await getWebglRendererEnabled\(\);[\s\S]*?if \(!isLiveTerminal\(\)\) return;[\s\S]*?keyTarget\.addEventListener/);
    expect(source).toMatch(/await getUserHomeDir\(\);[\s\S]*?if \(!isLiveTerminal\(\)\) return;[\s\S]*?useTerminalLinkProvider[\s\S]*?resizeObserver\.observe/);
  });

  test("logs the renderer that attached and reports runtime WebGL loss", () => {
    expect(source).toContain('activeRenderer = "webgl"');
    expect(source).toContain('logInfo("term", "renderer active"');
    expect(source).toMatch(/webgl\.onContextLoss\(\(\) => \{[\s\S]*?logWarn\("term", "WebGL context lost, falling back to DOM"\)[\s\S]*?webgl\.dispose\(\)/);
  });
});

describe("TerminalView overlay placement", () => {
  test("merges route diagnostics into the host badge and keeps attach progress below it", () => {
    expect(source).toContain("avoidTopRightBadge?: boolean");
    expect(source).toContain("avoidTopRightBadge");
    expect(paneSource).toContain(":avoid-top-right-badge=\"pane.remote ||");

    const offsetStyle = styleBlockFor(".overlay.avoid-top-right-badge");
    expect(offsetStyle).toMatch(/top\s*:\s*34px/);
    expect(source).toContain('<Teleport v-if="!isLocalSession" defer :to="routeIndicatorTarget">');
    expect(source).toContain("const routeIndicatorTarget = computed(() => `#session-route-indicator-${props.sessionId}`)");
    expect(paneSource).toContain('class="route-indicator-slot"');
    expect(paneSource).toContain('`session-route-indicator-${pane.sessionId}`');
    expect(source).toContain('data-testid="session-route-indicator"');
  });
});

describe("TerminalView replay scroll", () => {
  test("routes output through the bounded xterm write queue", () => {
    expect(source).toContain('createTerminalWriteQueue');
    expect(source).toMatch(/terminalWriteQueue = createTerminalWriteQueue\(term\)/);
    expect(source).toMatch(/onOutput: \(data\) => \{\s*terminalWriteQueue\?\.write\(data\)/);
    expect(source).toMatch(/onClose: \(info\) => \{[\s\S]*?terminalWriteQueue\?\.write\(/);
    expect(source).not.toMatch(/onOutput: \(data\) => term\?\.write\(data\)/);
  });

  test("scrolls to the newest output after initial replay finishes", () => {
    expect(source).toMatch(/function scrollToBottomAfterWriteQueue\(done\?: \(\) => void\)/);
    expect(source).toMatch(/currentQueue\.drain\(\(\) => \{/);
    expect(source).toMatch(/progress\.phase === "start" \|\| progress\.phase === "chunk"/);
    expect(source).toMatch(/replayInputGuard\.onProgress\("end"[\s\S]*scrollToBottomAfterWriteQueue\(\(\) => \{\s*release\(\);\s*rendered\?\.\(\)/);
  });
});

describe("TerminalView resize deduplication", () => {
  test("records locally sent PTY dimensions to avoid repeated tab-activation RESIZE", () => {
    expect(source).toMatch(/conn\.sendResize\(term\.cols, term\.rows\);[\s\S]*lastResizeSent\.value = \{ cols: term\.cols, rows: term\.rows \};/);
    expect(source).toMatch(/conn\?\.sendResize\(cols, rows\);[\s\S]*ptyCols\.value = cols;[\s\S]*ptyRows\.value = rows;/);
  });
});

describe("TerminalView fit geometry", () => {
  test("puts terminal padding on xterm element so FitAddon subtracts it", () => {
    const termStyle = styleBlockFor(".term");
    expect(termStyle).not.toMatch(/padding\s*:/);
    expect(source).toMatch(/:deep\(\.xterm\)\s*\{[^}]*padding\s*:\s*6px 8px/);
  });

  test("insets xterm viewport to match root padding so scroll bounds align with rendered rows", () => {
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*top\s*:\s*6px/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*right\s*:\s*8px/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*bottom\s*:\s*6px/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*left\s*:\s*8px/);
  });

  test("keeps iOS terminal scrollback native and hides WebKit text affordances", () => {
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*touch-action\s*:\s*pan-y/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*-webkit-overflow-scrolling\s*:\s*touch/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*overscroll-behavior\s*:\s*contain/);
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[^}]*-webkit-touch-callout\s*:\s*none/);
    expect(source).toMatch(/:deep\(\.xterm-helper-textarea\)\s*\{[^}]*caret-color\s*:\s*transparent/);
  });
});

describe("TerminalView reveal redraw", () => {
  test("redraws a previously hidden terminal before its connection resumes", () => {
    const helperBody = source.match(/function\s+redrawTerminalAfterReveal\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(helperBody).not.toBeNull();
    // Viewer dimensions still come from META; revealing a tab must not bypass
    // applyViewerSize with an unconditional FitAddon call.
    expect(helperBody![0]).toMatch(/applyViewerSize\(\);[\s\S]*?term\.refresh\(0, term\.rows - 1\)/);

    const scheduleBody = source.match(/function scheduleTerminalResumeAfterReveal[\s\S]*?\n\}/);
    expect(scheduleBody).not.toBeNull();
    expect(scheduleBody![0]).toMatch(/scheduleTerminalActivation\([\s\S]*?reveal\(\)[\s\S]*?startConnection\(\)/);
  });

  test("keeps the two-frame layout settle when initially mounting a viewer", () => {
    const mountedBody = source.match(/onMounted\(async \(\) => \{[\s\S]*?\n\}\);/);
    expect(mountedBody).not.toBeNull();
    expect(mountedBody![0]).toMatch(
      /scheduleTerminalResumeAfterReveal\(\(\) => \{[\s\S]*?safeFit\(\);[\s\S]*?\}, \(\) => redrawTerminalAfterReveal\(\)\)/,
    );
  });
});

describe("TerminalView web auxiliary keys", () => {
  test("loads the mobile aux-key defaults for browser terminals only", () => {
    expect(source).toContain('effectiveAuxKeys, type AuxKey');
    expect(source).toMatch(/const\s+auxKeys\s*=\s*ref<readonly AuxKey\[\]>\(\[\]\)/);
    expect(source).toMatch(/effectiveAuxKeys\(platform\.auxKeys\)/);
    expect(source).toMatch(/const\s+showAuxKeyBar\s*=\s*computed\(\s*\(\)\s*=>\s*![^)]*platform\.caps\.wailsBindings[\s\S]*?![^)]*platform\.caps\.localPty/);
  });

  test("renders an aux-key row and sends raw sequences through the active connection", () => {
    expect(source).toContain('data-testid="terminal-aux-key-bar"');
    expect(source).toContain(':data-testid="`terminal-aux-key-${key.id}`"');
    expect(source).toContain('@pointerdown="onShortcutPointerDown"');
    expect(source).toContain('@pointermove="onShortcutPointerMove"');
    expect(source).toContain('@pointercancel="onShortcutPointerCancel"');
    expect(source).toContain('@pointerup="sendAuxPointer(key.seq, $event)"');
    expect(source).toMatch(/function\s+sendAuxPointer\s*\(\s*seq:\s*string,\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/shouldSendShortcutPointer\(event\)/);
    expect(source).toMatch(/terminalInputSender\.send\(seq\)/);
    expect(source).toMatch(/if\s*\(\s*keyboardWanted\.value\s*\)\s*focusTerminalIfDriver\(\)/);
    expect(source).toMatch(/const\s+auxKeysCanSend\s*=\s*computed/);
    expect(source).toContain(':disabled="!auxKeysCanSend"');
    expect(source).toMatch(/type="button"[\s\S]*:data-testid="`terminal-aux-key-\$\{key\.id\}`"[\s\S]*tabindex="-1"/);
  });

  test("keeps less-used image paste and file buttons after the shortcut keys", () => {
    const bar = source.match(/data-testid="terminal-aux-key-bar"[\s\S]*?<\/div>\s*<div\s+v-if="templateConfirmOpen"/);
    expect(bar).not.toBeNull();
    const text = bar![0];
    const keyboard = text.indexOf('data-testid="terminal-hide-keyboard"');
    const scroll = text.indexOf('data-testid="terminal-aux-key-scroll"');
    const aux = text.indexOf(':data-testid="`terminal-aux-key-${key.id}`"');
    const image = text.indexOf('data-testid="terminal-pick-image"');
    const paste = text.indexOf('data-testid="terminal-paste-confirm-open"');
    const file = text.indexOf('data-testid="terminal-pick-file"');
    expect(keyboard).toBeGreaterThanOrEqual(0);
    expect(scroll).toBeGreaterThan(keyboard);
    expect(aux).toBeGreaterThan(scroll);
    expect(image).toBeGreaterThan(aux);
    expect(paste).toBeGreaterThan(image);
    expect(file).toBeGreaterThan(paste);

    const scrollTrack = source.match(/data-testid="terminal-aux-key-scroll"[\s\S]*?<\/div>\s*<\/div>\s*<div\s+v-if="templateConfirmOpen"/);
    expect(scrollTrack).not.toBeNull();
    expect(scrollTrack![0]).not.toContain('data-testid="terminal-hide-keyboard"');
  });

  test("requires a second confirmation before sending mobile quick templates", () => {
    // The confirm state machine + requestTemplateSend / confirmTemplateSend /
    // cancelTemplateSend now live in composables/useQuickTemplates.ts. The
    // caps-based confirmRequired gate is passed in from TerminalView (that
    // computed still lives here so the composable stays session-agnostic).
    expect(quickTemplatesSource).toMatch(/const\s+pendingTemplateConfirm\s*=\s*ref<QuickTemplate\s*\|\s*null>\(null\)/);
    expect(quickTemplatesSource).toMatch(/const\s+templateConfirmOpen\s*=\s*computed\(\s*\(\)\s*=>\s*pendingTemplateConfirm\.value\s*!==\s*null\s*\)/);
    expect(quickTemplatesSource).toMatch(/function\s+requestTemplateSend\s*\(\s*tpl:\s*QuickTemplate\s*\)/);
    expect(quickTemplatesSource).toMatch(/function\s+confirmTemplateSend\s*\(\s*\)/);
    expect(quickTemplatesSource).toMatch(/function\s+cancelTemplateSend\s*\(\s*\)/);
    expect(source).toMatch(/useQuickTemplates\(\{[\s\S]*?platform\.caps\.wailsBindings\s*\|\|\s*platform\.caps\.localPty/);
    expect(source).toContain('@touchend="onKeyboardControlTouchEnd($event, () => requestTemplateSend(tpl))"');
    expect(source).toContain('@click="onKeyboardControlClick(() => requestTemplateSend(tpl))"');
    expect(source).toContain('data-testid="template-confirm-panel"');
    expect(source).toContain('data-testid="template-confirm-send"');
    expect(source).toContain('data-testid="template-confirm-cancel"');

    // These functions are nested inside useQuickTemplates() so their
    // closing braces sit at 2-space indent — `\n {2}\}` matches that
    // without eating the inner `if`'s 4-space `}`.
    const requestBody = quickTemplatesSource.match(/function\s+requestTemplateSend\s*\([^)]*\)[^{]*\{[\s\S]*?\n {2}\}/);
    expect(requestBody).not.toBeNull();
    expect(requestBody![0]).toMatch(/confirmRequired\.value/);
    expect(requestBody![0]).toMatch(/pendingTemplateConfirm\.value\s*=\s*tpl/);
    expect(requestBody![0]).toMatch(/sendTemplate\(tpl\)/);

    const confirmBody = quickTemplatesSource.match(/function\s+confirmTemplateSend\s*\([^)]*\)[^{]*\{[\s\S]*?\n {2}\}/);
    expect(confirmBody).not.toBeNull();
    expect(confirmBody![0]).toMatch(/pendingTemplateConfirm\.value/);
    expect(confirmBody![0]).toMatch(/pendingTemplateConfirm\.value\s*=\s*null/);
    expect(confirmBody![0]).toMatch(/sendTemplate\(tpl\)/);
  });

  test("does not send shortcut keys while the user is horizontally scrolling the shortcut bar", () => {
    expect(source).toMatch(/const\s+SHORTCUT_TAP_MOVE_PX\s*=\s*10/);
    expect(source).toMatch(/let\s+shortcutPointerState:\s*ShortcutPointerState\s*\|\s*null\s*=\s*null/);
    expect(source).toMatch(/let\s+lastShortcutTouchActionAt\s*=\s*0/);
    expect(source).toMatch(/function\s+onShortcutPointerDown\s*\(\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/function\s+onShortcutPointerMove\s*\(\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/function\s+sendAuxTouch\s*\(\s*seq:\s*string,\s*event:\s*TouchEvent\s*\)/);
    expect(source).toMatch(/function\s+shouldSendShortcutPointer\s*\(\s*event:\s*PointerEvent\s*\)/);

    const moveBody = source.match(/function\s+onShortcutPointerMove\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(moveBody).not.toBeNull();
    expect(moveBody![0]).toMatch(/SHORTCUT_TAP_MOVE_PX\s*\*\s*SHORTCUT_TAP_MOVE_PX/);
    expect(moveBody![0]).toMatch(/shortcutPointerState\.cancelled\s*=\s*true/);

    const sendGateBody = source.match(/function\s+shouldSendShortcutPointer\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(sendGateBody).not.toBeNull();
    expect(sendGateBody![0]).toMatch(/Date\.now\(\)\s*-\s*lastShortcutTouchActionAt/);
    expect(sendGateBody![0]).toMatch(/!shortcutPointerState\.cancelled/);
    expect(sendGateBody![0]).toMatch(/clearShortcutPointerState\(event\)/);

    const touchSendBody = source.match(/function\s+sendAuxTouch\s*\(\s*seq:\s*string,\s*event:\s*TouchEvent\s*\)\s*\{[\s\S]*?\n\}/);
    expect(touchSendBody).not.toBeNull();
    expect(touchSendBody![0]).toMatch(/onKeyboardControlTouchEnd\(event,\s*\(\)\s*=>\s*\{/);
    expect(touchSendBody![0]).toMatch(/lastShortcutTouchActionAt\s*=\s*Date\.now\(\)/);
    expect(touchSendBody![0]).toMatch(/terminalInputSender\.send\(seq\)/);
  });

  test("renders a local keyboard toggle button that does not send terminal input", () => {
    expect(source).toContain('data-testid="terminal-hide-keyboard"');
    expect(source).toContain('class="aux-key-btn keyboard-toggle-btn"');
    expect(source).toContain('@pointerdown.stop="onKeyboardControlPointerDown"');
    expect(source).toContain('@click.prevent.stop="onKeyboardControlClick(toggleSoftKeyboard)"');
    expect(source).toMatch(/const\s+keyboardWanted\s*=\s*ref\(false\)/);
    expect(source).toMatch(/const\s+softKeyboardOpening\s*=\s*ref\(false\)/);
    expect(source).toMatch(/const\s+softKeyboardOpen\s*=\s*computed\(\s*\(\)\s*=>\s*imeFocused\.value\s*\|\|\s*softKeyboardOpening\.value\s*\)/);
    expect(source).toMatch(/const\s+softKeyboardCollapsed\s*=\s*computed\(\s*\(\)\s*=>\s*!softKeyboardOpen\.value\s*\)/);
    expect(source).toMatch(/function\s+hideSoftKeyboard\s*\(\s*\)/);
    expect(source).toMatch(/function\s+showSoftKeyboard\s*\(\s*\)/);
    expect(source).toMatch(/function\s+toggleSoftKeyboard\s*\(\s*\)/);
    expect(source).toMatch(/const\s+SOFT_KEYBOARD_TOGGLE_DEDUP_MS\s*=\s*350/);
    expect(source).toMatch(/const\s+SOFT_KEYBOARD_OPEN_RETRY_DELAYS_MS\s*=\s*\[60,\s*180,\s*360\]/);
    expect(source).toMatch(/const\s+SOFT_KEYBOARD_OPEN_GRACE_MS\s*=\s*900/);
    expect(source).toMatch(/let\s+lastSoftKeyboardToggleAt\s*=\s*-Infinity/);
    expect(source).toMatch(/function\s+shouldRunSoftKeyboardToggle\s*\(\s*\)/);
    expect(source).toMatch(/function\s+scheduleSoftKeyboardOpenFocusRetries\s*\(\s*\)/);
    expect(source).toMatch(/platform\.system\.hideSoftKeyboard\?\.\(\)/);
    expect(source).toContain("{{ softKeyboardCollapsed ? '打开键盘 ⌃' : '折叠键盘 ⌄' }}");
    const hideBody = source.match(/function\s+hideSoftKeyboard\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(hideBody).not.toBeNull();
    expect(hideBody![0]).not.toMatch(/sendInput/);
    const toggleButton = source.match(/data-testid="terminal-hide-keyboard"[\s\S]*?<\/button>/);
    expect(toggleButton).not.toBeNull();
    expect(toggleButton![0]).not.toMatch(/onShortcutPointer/);
    const toggleCss = styleBlockFor(".keyboard-toggle-btn");
    expect(toggleCss).toMatch(/min-width\s*:\s*76px/);
    expect(toggleCss).toMatch(/font-weight\s*:\s*600/);
    const auxBarCss = styleBlockFor(".aux-key-bar");
    expect(auxBarCss).not.toMatch(/overflow-x\s*:\s*auto/);
    const auxScrollCss = styleBlockFor(".aux-key-scroll");
    expect(auxScrollCss).toMatch(/overflow-x\s*:\s*auto/);
    expect(auxScrollCss).toMatch(/min-width\s*:\s*0/);

    const dedupBody = source.match(/function\s+shouldRunSoftKeyboardToggle\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(dedupBody).not.toBeNull();
    expect(dedupBody![0]).toMatch(/Date\.now\(\)/);
    expect(dedupBody![0]).toMatch(/SOFT_KEYBOARD_TOGGLE_DEDUP_MS/);
    expect(dedupBody![0]).toMatch(/lastSoftKeyboardToggleAt\s*=\s*now/);

    const retryBody = source.match(/function\s+scheduleSoftKeyboardOpenFocusRetries\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(retryBody).not.toBeNull();
    expect(retryBody![0]).toMatch(/softKeyboardOpening\.value\s*=\s*true/);
    expect(retryBody![0]).toMatch(/SOFT_KEYBOARD_OPEN_RETRY_DELAYS_MS/);
    expect(retryBody![0]).toMatch(/focusTerminalIfDriver\(\)/);
    expect(retryBody![0]).toMatch(/scrollToBottomForKeyboardOpen\(\)/);
    expect(retryBody![0]).toMatch(/SOFT_KEYBOARD_OPEN_GRACE_MS/);
    expect(retryBody![0]).toMatch(/keyboardWanted\.value\s*=\s*false/);

    const toggleBody = source.match(/function\s+toggleSoftKeyboard\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(toggleBody).not.toBeNull();
    expect(toggleBody![0]).toMatch(/shouldRunSoftKeyboardToggle\(\)/);
  });

  test("scrolls to the newest terminal output when opening the soft keyboard", () => {
    expect(source).toMatch(/function\s+scrollToBottomForKeyboardOpen\s*\(\s*\)/);
    const scrollBody = source.match(/function\s+scrollToBottomForKeyboardOpen\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(scrollBody).not.toBeNull();
    expect(scrollBody![0]).toMatch(/term\.scrollToBottom\(\)/);
    expect(scrollBody![0]).toMatch(/restoreScrollPositionAfterKeyboardToggle\(\{/);
    expect(scrollBody![0]).toMatch(/atBottom:\s*true/);

    const showBody = source.match(/function\s+showSoftKeyboard\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(showBody).not.toBeNull();
    expect(showBody![0]).toMatch(/keyboardWanted\.value\s*=\s*true/);
    expect(showBody![0]).toMatch(/scrollToBottomForKeyboardOpen\(\)/);
    expect(showBody![0]).toMatch(/focusTerminalIfDriver\(\)/);
    expect(showBody![0]).toMatch(/scheduleSoftKeyboardOpenFocusRetries\(\)/);

    const focusBody = source.match(/function\s+onImeFocus\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(focusBody).not.toBeNull();
    expect(focusBody![0]).toMatch(/keyboardWanted\.value/);
    expect(focusBody![0]).toMatch(/scrollToBottomForKeyboardOpen\(\)/);
  });

  test("user scroll during a keyboard-open cycle cancels the snap-to-bottom + restore chain", () => {
    // Regression: on mobile, tapping to open the keyboard fires
    // scrollToBottomForKeyboardOpen (which snap-to-bottoms + queues 4
    // restore timers at 80/180/360/700 ms) and scheduleSoftKeyboardOpenFocusRetries
    // (which re-fires scrollToBottomForKeyboardOpen at 60/180/360 ms). Any
    // up-scroll the user made in that window would get yanked back to the
    // bottom. onViewportUserScrollIntent latches a flag + clears pending
    // restore timers so the user's intent wins; the snap/apply paths bail
    // on the flag; showSoftKeyboard/hideSoftKeyboard reset the flag to
    // start a fresh cycle.
    expect(source).toContain("let userScrolledDuringKeyboardCycle = false;");
    expect(source).toMatch(/function\s+onViewportUserScrollIntent\s*\([^)]*\)\s*\{[\s\S]*?userScrolledDuringKeyboardCycle\s*=\s*true[\s\S]*?clearKeyboardScrollRestoreTimers\(\)[\s\S]*?pendingKeyboardScrollPosition\s*=\s*null[\s\S]*?\}/);
    // Both scroll-forcing paths must bail on the flag.
    expect(source).toMatch(/function\s+scrollToBottomForKeyboardOpen[\s\S]*?if\s*\(\s*userScrolledDuringKeyboardCycle\s*\)/);
    expect(source).toMatch(/function\s+applyScrollPosition[\s\S]*?if\s*\(\s*userScrolledDuringKeyboardCycle\s*\)/);
    // Fresh state per open/close cycle so a new tap after user scroll re-arms the snap.
    expect(source).toMatch(/function\s+showSoftKeyboard[\s\S]*?userScrolledDuringKeyboardCycle\s*=\s*false/);
    expect(source).toMatch(/function\s+hideSoftKeyboard[\s\S]*?userScrolledDuringKeyboardCycle\s*=\s*false/);
    // Wheel on the viewport still cancels the restore (desktop). Mobile
    // touch signal is now via onTermTouchMoveForRestoreCancel on .term
    // (xterm owns the actual scroll; we only piggy-back the flag).
    expect(source).toContain('addEventListener("wheel", onViewportUserScrollIntent');
    expect(source).toContain('removeEventListener("wheel", onViewportUserScrollIntent');
    expect(source).toMatch(/function\s+onTermTouchMoveForRestoreCancel\s*\([^)]*\)\s*\{[\s\S]*?onViewportUserScrollIntent\(\)/);
  });

  test("onTermTouchStart NEVER stopPropagation — xterm's touchstart must always fire to init Viewport._lastTouchY", () => {
    // Regression root cause: any stopPropagation on .term's
    // @touchstart.capture blocks xterm's touchstart (registered on .xterm
    // root, a descendant of .term) from firing on descendants. Xterm's
    // touchstart is what sets Viewport._lastTouchY = ev.touches[0].pageY;
    // without that init, the subsequent touchmove computes deltaY against
    // 0 → huge negative → viewport.scrollTop clamped to 0 → user sees
    // "first swipe does nothing." Even scoping stopPropagation to
    // `softKeyboardOpen.value === true` isn't safe, because that computed
    // includes `imeFocused.value`, which can be stale when iOS drops a
    // blur event — the swipe silently dies on subsequent touches with no
    // visible keyboard involvement. preventDefault alone suffices to
    // stop the browser's default focus-into-IME, and xterm's touchstart
    // is registered passive so it can't preventDefault anything.
    const body = source.match(/function\s+onTermTouchStart\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    // Guard the hide-keyboard side still preventDefaults and hides.
    expect(body![0]).toMatch(/preventDefault\(\)/);
    expect(body![0]).toMatch(/hideSoftKeyboard\(\)/);
    // NO stopPropagation calls anywhere in this function.
    const stopCount = (body![0].match(/stopPropagation\(\)/g) || []).length;
    expect(stopCount).toBe(0);
  });

  test("touchmove on .term forwards user scroll intent to the keyboard-restore cancel (letting xterm own actual scroll)", () => {
    // Xterm 5.3 already handles the touchmove-to-scrollTop translation via
    // Viewport.handleTouchMove on the .xterm root. We only piggy-back to
    // set the userScrolledDuringKeyboardCycle flag so the ~1.6 s soft-
    // keyboard restore chain stops fighting the user. No delta math, no
    // scrollTop mutation here.
    expect(source).toMatch(/function\s+onTermTouchMoveForRestoreCancel\s*\([^)]*\)\s*\{[\s\S]*?onViewportUserScrollIntent\(\)[\s\S]*?\}/);
    expect(source).toContain('keyTarget.addEventListener("touchmove", onTermTouchMoveForRestoreCancel');
    expect(source).toContain('copyKeyTarget?.removeEventListener("touchmove", onTermTouchMoveForRestoreCancel');
    // The earlier misdirected manual bridge is gone (would double-scroll).
    expect(source).not.toContain("touchScrollLastY");
    expect(source).not.toContain("onTerminalTouchMoveForScroll");
    expect(source).not.toContain("onTerminalTouchStartForScroll");
  });

  test("keeps the keyboard opening state stable across transient mobile blur", () => {
    const toggleBody = source.match(/function\s+toggleSoftKeyboard\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(toggleBody).not.toBeNull();
    expect(toggleBody![0]).toMatch(/softKeyboardCollapsed\.value/);
    expect(toggleBody![0]).not.toMatch(/keyboardWanted\.value/);

    const blurBody = source.match(/function\s+onImeBlur\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(blurBody).not.toBeNull();
    expect(blurBody![0]).toMatch(/imeFocused\.value\s*=\s*false/);
    expect(blurBody![0]).toMatch(/keyboardWanted\.value\s*&&\s*softKeyboardOpening\.value/);
    expect(blurBody![0]).toMatch(/return/);
    expect(blurBody![0]).toMatch(/keyboardWanted\.value\s*=\s*false/);
  });

  test("preserves terminal scroll position while hiding the soft keyboard", () => {
    expect(source).toMatch(/function\s+captureScrollPosition\s*\(/);
    expect(source).toMatch(/function\s+restoreScrollPositionAfterKeyboardToggle\s*\(/);
    expect(source).toMatch(/const\s+scrollPosition\s*=\s*captureScrollPosition\(\)/);
    expect(source).toMatch(/restoreScrollPositionAfterKeyboardToggle\(scrollPosition\)/);
    expect(source).toMatch(/term\.scrollToBottom\(\)/);
    expect(source).toMatch(/term\.scrollToLine\(scrollPosition\.viewportY\)/);
    expect(source).toMatch(/const\s+KEYBOARD_SCROLL_RESTORE_DELAYS_MS\s*=\s*\[80,\s*180,\s*360,\s*700\]/);
    expect(source).toMatch(/function\s+restorePendingKeyboardScrollPosition\s*\(/);
    expect(source).toMatch(/keyboardScrollRestoreTimers\.push\(window\.setTimeout/);
    expect(source).toMatch(/resizeObserver\s*=\s*new ResizeObserver\(\(\)\s*=>\s*\{[\s\S]*?safeFit\(\);[\s\S]*?restorePendingKeyboardScrollPosition\(\);[\s\S]*?\}\)/);
  });

  test("lets a terminal-area tap dismiss the focused mobile keyboard without sending input", () => {
    expect(source).toContain('@pointerdown.capture="onTermPointerDown"');
    expect(source).toMatch(/function\s+onTermPointerDown\s*\(\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/document\.activeElement\s*===\s*imeInputTarget/);
    expect(source).toMatch(/event\.preventDefault\(\)/);
    expect(source).toMatch(/event\.stopPropagation\(\)/);
    expect(source).toMatch(/hideSoftKeyboard\(\)/);
    const handlerBody = source.match(/function\s+onTermPointerDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(handlerBody).not.toBeNull();
    expect(handlerBody![0]).not.toMatch(/sendInput/);
  });

  test("blocks touch focus while keyboard is collapsed but still starts long-press selection", () => {
    expect(source).toMatch(/function\s+shouldBlockTerminalPointerFocus\s*\(\s*event:\s*PointerEvent\s*\)/);
    const helperBody = source.match(/function\s+shouldBlockTerminalPointerFocus\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(helperBody).not.toBeNull();
    expect(helperBody![0]).toMatch(/platform\.caps\.wailsBindings\s*\|\|\s*platform\.caps\.localPty/);
    expect(helperBody![0]).not.toMatch(/keyboardWanted\.value/);
    expect(helperBody![0]).not.toMatch(/softKeyboardOpen\.value/);
    expect(helperBody![0]).toMatch(/event\.pointerType\s*===\s*"mouse"/);

    const handlerBody = source.match(/function\s+onTermPointerDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(handlerBody).not.toBeNull();
    expect(handlerBody![0]).toMatch(/shouldBlockTerminalPointerFocus\(event\)/);
    expect(handlerBody![0]).toMatch(/event\.preventDefault\(\)/);
    expect(handlerBody![0]).toMatch(/event\.stopPropagation\(\)/);
    expect(handlerBody![0]).toMatch(/onSelectionPointerDown\(event\)/);
  });

  test("collapses an open mobile keyboard on any terminal touch", () => {
    expect(source).toMatch(/function\s+shouldHideSoftKeyboardForTerminalPointer\s*\(\s*event:\s*PointerEvent\s*\)/);
    const hideBody = source.match(/function\s+shouldHideSoftKeyboardForTerminalPointer\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(hideBody).not.toBeNull();
    expect(hideBody![0]).toMatch(/platform\.caps\.wailsBindings\s*\|\|\s*platform\.caps\.localPty/);
    expect(hideBody![0]).toMatch(/softKeyboardOpen\.value/);
    expect(hideBody![0]).toMatch(/event\.pointerType\s*===\s*"mouse"/);
    expect(hideBody![0]).not.toMatch(/isPointerInBottomInputArea/);

    const handlerBody = source.match(/function\s+onTermPointerDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(handlerBody).not.toBeNull();
    expect(handlerBody![0]).toMatch(/shouldHideSoftKeyboardForTerminalPointer\(event\)/);
    expect(handlerBody![0]).toMatch(/hideSoftKeyboard\(\)/);
    expect(handlerBody![0]).toMatch(/onSelectionPointerDown\(event\)/);
  });

  test("blocks the touchstart and compatibility mousedown paths that can refocus xterm after collapse", () => {
    expect(source).toContain('@touchstart.capture="onTermTouchStart"');
    expect(source).toContain('@mousedown.capture="onTermMouseDown"');
    expect(source).toMatch(/let\s+lastBlockedTerminalTouchAt\s*=\s*0/);
    expect(source).toMatch(/const\s+TOUCH_COMPAT_MOUSE_BLOCK_MS\s*=\s*800/);

    const touchBody = source.match(/function\s+onTermTouchStart\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(touchBody).not.toBeNull();
    expect(touchBody![0]).toMatch(/shouldBlockTerminalTouchFocus\(event\)/);
    expect(touchBody![0]).toMatch(/lastBlockedTerminalTouchAt\s*=\s*Date\.now\(\)/);
    expect(touchBody![0]).toMatch(/event\.preventDefault\(\)/);
    // stopPropagation was intentionally removed — it blocked xterm's
    // touchstart from initializing Viewport._lastTouchY, killing the first
    // swipe. preventDefault alone stops the refocus, xterm's touchstart is
    // passive (can't preventDefault) and is safe to let through. See the
    // dedicated "onTermTouchStart NEVER stopPropagation" test above.
    expect(touchBody![0]).not.toMatch(/event\.stopPropagation\(\)/);
    expect(touchBody![0]).toMatch(/hideSoftKeyboard\(\)/);

    const mouseBody = source.match(/function\s+onTermMouseDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(mouseBody).not.toBeNull();
    expect(mouseBody![0]).toMatch(/Date\.now\(\)\s*-\s*lastBlockedTerminalTouchAt/);
    expect(mouseBody![0]).toMatch(/TOUCH_COMPAT_MOUSE_BLOCK_MS/);
    expect(mouseBody![0]).toMatch(/event\.preventDefault\(\)/);
    expect(mouseBody![0]).toMatch(/event\.stopPropagation\(\)/);
  });

  test("keeps the keyboard open only on shortcut/control surfaces", () => {
    expect(source).toMatch(/function\s+isKeyboardControlSurface\s*\(\s*target:\s*EventTarget\s*\|\s*null\s*\)/);
    const surfaceBody = source.match(/function\s+isKeyboardControlSurface\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(surfaceBody).not.toBeNull();
    expect(surfaceBody![0]).toMatch(/closest\('\.template-bar,\s*\.aux-key-bar,\s*\.template-confirm-panel,\s*\.paste-confirm-panel'\)/);

    expect(source).toMatch(/function\s+shouldHideSoftKeyboardForDocumentPointer\s*\(\s*event:\s*PointerEvent\s*\)/);
    const documentHideBody = source.match(/function\s+shouldHideSoftKeyboardForDocumentPointer\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(documentHideBody).not.toBeNull();
    expect(documentHideBody![0]).toMatch(/softKeyboardOpen\.value/);
    expect(documentHideBody![0]).toMatch(/isKeyboardControlSurface\(event\.target\)/);

    const documentPointerBody = source.match(/function\s+onDocumentPointerDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(documentPointerBody).not.toBeNull();
    expect(documentPointerBody![0]).toMatch(/shouldHideSoftKeyboardForDocumentPointer\(event\)/);
    expect(documentPointerBody![0]).toMatch(/hideSoftKeyboard\(\)/);
  });

  test("keeps keyboard intent separate from textarea focus and blur", () => {
    expect(source).toMatch(/const\s+imeFocused\s*=\s*ref\(false\)/);
    expect(source).toMatch(/let\s+lastKeyboardControlPointerAt\s*=\s*0/);
    expect(source).toMatch(/const\s+KEYBOARD_CONTROL_BLUR_GRACE_MS\s*=\s*500/);
    expect(source).toMatch(/function\s+onKeyboardControlPointerDown\s*\(\s*\)/);
    expect(source).toMatch(/function\s+shouldPreserveSoftKeyboardForControlPointer\s*\(\s*\)/);
    expect(source).toContain('@pointerdown.capture="onKeyboardControlPointerDown"');
    expect(source).toMatch(/class="template-btn"[\s\S]*tabindex="-1"[\s\S]*@touchstart="onKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*\(\)\s*=>\s*requestTemplateSend\(tpl\)\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-hide-keyboard"[\s\S]*@touchstart\.prevent\.stop="onAuxKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend\.stop="onKeyboardControlTouchEnd\(\$event,\s*toggleSoftKeyboard\)"[\s\S]*@pointerdown\.stop="onKeyboardControlPointerDown"[\s\S]*@click\.prevent\.stop="onKeyboardControlClick\(toggleSoftKeyboard\)"/);
    expect(source).toMatch(/:data-testid="`terminal-aux-key-\$\{key\.id\}`"[\s\S]*@touchstart\.prevent="onAuxKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="sendAuxTouch\(key\.seq,\s*\$event\)"[\s\S]*@pointerdown="onShortcutPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-pick-image"[\s\S]*@touchstart\.prevent="onAuxKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*openImagePicker\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-paste-confirm-open"[\s\S]*@touchstart\.prevent="onAuxKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*openPasteConfirm\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-pick-file"[\s\S]*@touchstart\.prevent="onAuxKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*openFilePicker\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="template-confirm-cancel"[\s\S]*@touchstart="onKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*cancelTemplateSend\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="template-confirm-send"[\s\S]*@touchstart="onKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*confirmTemplateSend\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-paste-cancel"[\s\S]*@touchstart="onKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*closePasteConfirm\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/data-testid="terminal-paste-confirm"[\s\S]*@touchstart="onKeyboardControlTouchStart"[\s\S]*@touchmove="onKeyboardControlTouchMove"[\s\S]*@touchend="onKeyboardControlTouchEnd\(\$event,\s*confirmMobilePaste\)"[\s\S]*@pointerdown="onKeyboardControlPointerDown"/);
    expect(source).toMatch(/let\s+keyboardControlClickSuppressedUntil\s*=\s*0/);
    expect(source).toMatch(/let\s+keyboardControlTouchState:\s*KeyboardControlTouchState\s*\|\s*null\s*=\s*null/);
    expect(source).toMatch(/const\s+KEYBOARD_CONTROL_CLICK_SUPPRESS_MS\s*=\s*800/);
    expect(source).toMatch(/function\s+onKeyboardControlTouchStart\s*\(\s*event:\s*TouchEvent\s*\)/);
    expect(source).toMatch(/function\s+onAuxKeyboardControlTouchStart\s*\(\s*event:\s*TouchEvent\s*\)/);
    expect(source).toMatch(/function\s+onKeyboardControlTouchMove\s*\(\s*event:\s*TouchEvent\s*\)/);
    expect(source).toMatch(/function\s+onKeyboardControlTouchEnd\s*\(\s*event:\s*TouchEvent,\s*action:\s*\(\)\s*=>\s*void\s*\)/);
    expect(source).toMatch(/function\s+onKeyboardControlClick\s*\(\s*action:\s*\(\)\s*=>\s*void\s*\)/);
    const touchMoveBody = source.match(/function\s+onKeyboardControlTouchMove\s*\(\s*event:\s*TouchEvent\s*\)\s*\{[\s\S]*?\n\}/);
    expect(touchMoveBody).not.toBeNull();
    expect(touchMoveBody![0]).toMatch(/SHORTCUT_TAP_MOVE_PX\s*\*\s*SHORTCUT_TAP_MOVE_PX/);
    expect(touchMoveBody![0]).toMatch(/keyboardControlTouchState\.cancelled\s*=\s*true/);
    expect(touchMoveBody![0]).toMatch(/scrollTarget\.scrollLeft\s*=/);
    const auxStartBody = source.match(/function\s+onAuxKeyboardControlTouchStart\s*\(\s*event:\s*TouchEvent\s*\)\s*\{[\s\S]*?\n\}/);
    expect(auxStartBody).not.toBeNull();
    expect(auxStartBody![0]).toMatch(/onKeyboardControlTouchStart\(event\)/);
    expect(auxStartBody![0]).toMatch(/closest\('\.aux-key-scroll'\)/);
    expect(auxStartBody![0]).toMatch(/scrollLeft/);
    const touchEndBody = source.match(/function\s+onKeyboardControlTouchEnd\s*\(\s*event:\s*TouchEvent,\s*action:\s*\(\)\s*=>\s*void\s*\)\s*\{[\s\S]*?\n\}/);
    expect(touchEndBody).not.toBeNull();
    expect(touchEndBody![0]).toMatch(/onKeyboardControlPointerDown\(\)/);
    expect(touchEndBody![0]).toMatch(/shouldRunKeyboardControlTouchAction\(event\)/);
    expect(touchEndBody![0]).toMatch(/event\.preventDefault\(\)/);
    expect(touchEndBody![0]).toMatch(/keyboardControlClickSuppressedUntil\s*=\s*Date\.now\(\)\s*\+\s*KEYBOARD_CONTROL_CLICK_SUPPRESS_MS/);
    expect(touchEndBody![0]).toMatch(/action\(\)/);
    const clickBody = source.match(/function\s+onKeyboardControlClick\s*\(\s*action:\s*\(\)\s*=>\s*void\s*\)\s*\{[\s\S]*?\n\}/);
    expect(clickBody).not.toBeNull();
    expect(clickBody![0]).toMatch(/Date\.now\(\)\s*<\s*keyboardControlClickSuppressedUntil/);
    expect(clickBody![0]).toMatch(/action\(\)/);
    const shortcutDownBody = source.match(/function\s+onShortcutPointerDown\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(shortcutDownBody).not.toBeNull();
    expect(shortcutDownBody![0]).not.toMatch(/event\.preventDefault\(\)/);
    const focusBody = source.match(/function\s+focusTerminalIfDriver\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(focusBody).not.toBeNull();
    expect(focusBody![0]).not.toMatch(/keyboardWanted\.value\s*=/);
    expect(focusBody![0]).not.toMatch(/softKeyboardCollapsed\.value\s*=/);

    const imeFocusBody = source.match(/function\s+onImeFocus\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(imeFocusBody).not.toBeNull();
    expect(imeFocusBody![0]).toMatch(/imeFocused\.value\s*=\s*true/);
    expect(imeFocusBody![0]).not.toMatch(/keyboardWanted\.value\s*=/);
    expect(imeFocusBody![0]).not.toMatch(/softKeyboardCollapsed\.value\s*=/);

    const imeBlurBody = source.match(/function\s+onImeBlur\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(imeBlurBody).not.toBeNull();
    expect(imeBlurBody![0]).toMatch(/imeFocused\.value\s*=\s*false/);
    expect(imeBlurBody![0]).toMatch(/shouldPreserveSoftKeyboardForControlPointer\(\)/);
    expect(imeBlurBody![0]).toMatch(/scheduleSoftKeyboardOpenFocusRetries\(\)/);
    expect(imeBlurBody![0]).toMatch(/keyboardWanted\.value\s*=\s*false/);
    expect(imeBlurBody![0]).not.toMatch(/softKeyboardCollapsed\.value\s*=/);
  });

  test("restores native iOS scroll momentum by stopping xterm touchmove interception", () => {
    expect(source).toMatch(/function\s+stopTerminalTouchMove\s*\(\s*event:\s*TouchEvent\s*\)/);
    expect(source).toMatch(/event\.stopPropagation\(\)/);
    expect(source).toMatch(/querySelector<HTMLElement>\("\.xterm-viewport"\)/);
    expect(source).toMatch(/addEventListener\("touchmove",\s*stopTerminalTouchMove,\s*\{\s*passive:\s*true\s*\}/);
    expect(source).toMatch(/removeEventListener\("touchmove",\s*stopTerminalTouchMove/);
  });

  test("lets browser terminals pick a file and send it over PASTE_FILE", () => {
    expect(source).toMatch(/const\s+filePicker\s*=\s*ref<HTMLInputElement \| null>\(null\)/);
    expect(source).toContain('data-testid="terminal-pick-file"');
    expect(source).toContain('data-testid="terminal-file-input"');
    expect(source).toContain('@click="onKeyboardControlClick(openFilePicker)"');
    expect(source).toContain('@change="onFilePicked"');
    expect(source).toMatch(/function\s+openFilePicker\s*\(\s*\)/);
    expect(source).toMatch(/async function\s+onFilePicked\s*\(/);
    expect(source).toMatch(/conn\?\.sendPasteFile\(file,\s*name\)/);
    expect(source).toMatch(/pasteFileBus\.emit\(name,\s*file\.size\)/);
  });

  test("lets browser terminals pick an image and send it over PASTE_IMAGE", () => {
    expect(source).toMatch(/const\s+imagePicker\s*=\s*ref<HTMLInputElement \| null>\(null\)/);
    expect(source).toContain('data-testid="terminal-pick-image"');
    expect(source).toContain('data-testid="terminal-image-input"');
    expect(source).toContain('accept="image/*"');
    expect(source).toContain('@click="onKeyboardControlClick(openImagePicker)"');
    expect(source).toContain('@change="onImagePicked"');
    expect(source).toMatch(/function\s+openImagePicker\s*\(\s*\)/);
    expect(source).toMatch(/async function\s+onImagePicked\s*\(/);
    expect(source).toMatch(/conn\?\.sendPasteImage\(file,\s*name\)/);
    expect(source).toContain("sendWithTerminalImagePreview");
  });

  test("allows full-permission Peer drivers to use image and file paste", () => {
    const gate = source.match(/const\s+pasteBlobCanSend\s*=\s*computed\(\(\)\s*=>[\s\S]*?\n\);/);
    expect(gate).not.toBeNull();
    expect(gate![0]).toMatch(/auxKeysCanSend\.value/);
    expect(gate![0]).toMatch(/effectiveRemotePermission\(props\.remotePermission\)\s*===\s*"full"/);
    expect(gate![0]).not.toMatch(/peerDirect/);
    expect(source).toMatch(/async function\s+handleImagePaste\([\s\S]*?if\s*\(!pasteBlobCanSend\.value\)\s*return/);
  });

  test("uses Capacitor Camera Prompt for native image picking when available", () => {
    expect(source).toContain("CameraSource");
    expect(source).toContain("CameraResultType");
    expect(source).toMatch(/async function\s+openNativeImagePicker\s*\(/);
    expect(source).toMatch(/Camera\.getPhoto\(\{[\s\S]*source:\s*CameraSource\.Prompt/);
    expect(source).toMatch(/resultType:\s*CameraResultType\.Base64/);
    expect(source).toMatch(/base64ToFile\(photo\.base64String/);
    expect(source).toMatch(/conn\?\.sendPasteImage\(file,\s*file\.name\)/);
    expect(source).toMatch(/openImagePicker[\s\S]*platform\.caps\.capacitor[\s\S]*openNativeImagePicker\(\)/);
  });

  test("shows a mobile paste confirmation panel before sending clipboard text", () => {
    expect(source).toMatch(/const\s+pasteConfirmOpen\s*=\s*ref\(false\)/);
    expect(source).toMatch(/async function\s+openPasteConfirm\s*\(/);
    expect(source).toMatch(/function\s+confirmMobilePaste\s*\(/);
    expect(source).toMatch(/navigator\.clipboard\?\.readText\?\.\(\)/);
    expect(source).toMatch(/data-testid="terminal-paste-confirm-panel"/);
    expect(source).toMatch(/data-testid="terminal-paste-confirm"/);
    expect(source).toMatch(/terminalInputSender\.send\(pasteConfirmText\.value\)/);
    expect(source).toMatch(/@click="onKeyboardControlClick\(openPasteConfirm\)"/);
  });

  test("keeps the terminal viewport above both bottom shortcut bars", () => {
    expect(source).toContain(':style="{ bottom: terminalBottom }"');
    expect(source).toMatch(/const\s+bottomBarCount\s*=\s*computed/);
    expect(source).toMatch(/showAuxKeyBar\.value\s*\?\s*1\s*:\s*0/);
    expect(source).toContain(':style="{ bottom: templateBarBottom }"');
  });

  test("draws the focused border above bottom shortcut bars", () => {
    expect(source).toMatch(/\.term-view\.focused::after\s*\{[^}]*position:\s*absolute/);
    expect(source).toMatch(/\.term-view\.focused::after\s*\{[^}]*inset:\s*0/);
    expect(source).toMatch(/\.term-view\.focused::after\s*\{[^}]*z-index:\s*10/);
    expect(source).toMatch(/\.term-view\.focused::after\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--accent\)/);
    expect(source).toMatch(/\.term-view\.focused::after\s*\{[^}]*pointer-events:\s*none/);
  });

  test("capture-handles mobile IME insertText without touching composition events", () => {
    expect(source).toMatch(/function\s+onImeInput\s*\(\s*event:\s*InputEvent\s*\)/);
    expect(source).toContain('event.inputType !== "insertText"');
    expect(source).toContain("event.isComposing");
    expect(source).toMatch(/terminalInputSender\.send\(data\)/);
    expect(source).toContain("stopImmediatePropagation()");
    expect(source).toContain('addEventListener("input", onImeInput');
    expect(source).toContain('removeEventListener("input", onImeInput');
  });

  test("desktop IME takeover runs before xterm while mobile input stays separate", () => {
    const handler = source.slice(source.indexOf("function onImeInput"), source.indexOf("function onImeFocus"));
    const desktopSender = source.slice(
      source.indexOf("function sendDesktopImePayload"),
      source.indexOf("function onDesktopImeCompositionStart"),
    );
    expect(handler).toContain("if (isDesktopImeTakeover()) return");
    expect(handler.indexOf("isDesktopImeTakeover()")).toBeLessThan(handler.indexOf('event.inputType !== "insertText"'));
    expect(desktopSender.match(/terminalInputSender\.send\(payload\)/g)).toHaveLength(1);
    expect(desktopSender).not.toContain("focusCoalescer?.handle(payload)");
    expect(source).toMatch(/function\s+onDesktopImeInput[\s\S]*?event\.target\s*!==\s*imeInputTarget[\s\S]*?desktopImeInputPayload\(event,\s*\{[\s\S]*?event\.stopPropagation\(\)[\s\S]*?pendingDesktopImeInputs\.push/);
    expect(source).toContain("desktopImeInputMatchesKeydown");
    expect(source).toContain("sendDesktopImePayload(item.payload)");
    expect(source).toContain('keyTarget.addEventListener("compositionend", onDesktopImeCompositionEnd, { capture: true })');
    expect(source).toMatch(/desktopImeInputPayload\(event,\s*\{[\s\S]*?compositionEndedAt:\s*lastDesktopImeCompositionEndAt/);
    expect(source).toContain('keyTarget.addEventListener("input", onDesktopImeInput as EventListener, { capture: true })');
    expect(source).toContain('removeEventListener("compositionend", onDesktopImeCompositionEnd');
    expect(source).toContain('removeEventListener("input", onDesktopImeInput as EventListener');
  });

  test("supports mobile long-press selection with copy/send/cancel and scroll/outside exit", () => {
    expect(source).toContain('import TerminalSelectionPopover from "./TerminalSelectionPopover.vue"');
    expect(source).toContain("wordBoundaryAt");
    expect(source).toContain("readXtermCellSize");
    expect(source).toMatch(/type\s+SelectionMode\s*=\s*"idle"\s*\|\s*"pressing"\s*\|\s*"selecting"\s*\|\s*"dragging"/);
    expect(source).toMatch(/const\s+LONG_PRESS_MS\s*=\s*500/);
    expect(source).toMatch(/function\s+onSelectionPointerDown\s*\(\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/setTimeout\([\s\S]*wordBoundaryAt/);
    expect(source).toMatch(/term\.select\(boundary\.start,\s*hit\.row,\s*boundary\.len\)/);
    expect(source).toMatch(/function\s+onSelectionPointerMove\s*\(\s*event:\s*PointerEvent\s*\)/);
    expect(source).toMatch(/ensureSelectionEdgeScroll\(dir\)/);
    expect(source).toMatch(/function\s+exitSelection\s*\(/);
    expect(source).toMatch(/term\.clearSelection\(\)/);
    expect(source).toMatch(/function\s+onSelectionViewportScroll\s*\(/);
    expect(source).toMatch(/function\s+onDocumentPointerDown\s*\(/);
    expect(source).toMatch(/function\s+onSelectionCopy\s*\(/);
    expect(source).toMatch(/function\s+onSelectionSend\s*\(/);
    expect(source).toContain("<TerminalSelectionPopover");
    expect(source).toContain('@copy="onSelectionCopy"');
    expect(source).toContain('@send="onSelectionSend"');
    expect(source).toContain('@cancel="exitSelection"');
  });
});

describe("TerminalView themes", () => {
  test("accepts a theme prop and uses it when creating xterm", () => {
    expect(source).toContain("theme: ITheme");
    expect(source).toMatch(/new Terminal\(\{[\s\S]*theme:\s*props\.theme/);
  });

  test("updates existing terminals without recreating the connection", () => {
    expect(source).toMatch(/watch\(\s*\(\)\s*=>\s*props\.theme/);
    expect(source).toContain("term.options.theme = theme");
    expect(source).not.toContain("watch(\n  () => props.theme,\n  () => {\n    ensureTerm()");
  });

  test("uses theme variables for terminal backgrounds", () => {
    expect(styleBlockFor(".term-view")).toMatch(/background\s*:\s*var\(--terminal-bg\)/);
    expect(source).toMatch(/background:\s*var\(--terminal-overlay\)/);
  });
});

describe("TerminalView right-click menu", () => {
  test("accepts remote permission and renders a teleported context menu", () => {
    expect(source).toContain("remotePermission?: string");
    expect(source).toContain('@contextmenu.prevent="openContextMenu"');
    expect(source).toContain('Teleport to="body"');
    expect(source).toContain('class="term-context-menu"');
    expect(source).toContain('emit("toast", result.reasonKey ? t(result.reasonKey) : result.reason');
    expect(paneSource).toContain(':remote-permission="sessionInfoFor(pane)?.remote_permission"');
  });

  test("renders copy/paste buttons with disabled state bindings", () => {
    expect(source).toContain('class="term-context-item"');
    expect(source).toContain('t("common.copy")');
    expect(source).toContain('t("common.paste")');
    expect(source).toContain(':disabled="!menuHasSelection"');
    expect(source).toContain(':disabled="!menuCanPaste || pasteBusy"');
  });

  test("uses fixed-position menu styling so overflow-hidden panes do not clip it", () => {
    const menuStyle = styleBlockFor(".term-context-menu");
    expect(menuStyle).toMatch(/position\s*:\s*fixed/);
    expect(menuStyle).toMatch(/z-index\s*:/);
  });

  test("renders a clear buffer menu item wired to onMenuClear", () => {
    expect(source).toContain('t("terminal.clearBuffer")');
    expect(source).toContain('@click="onMenuClear"');
    expect(source).toMatch(/function\s+onMenuClear\s*\(\s*\)/);
    expect(source).toContain("term.clear()");
    expect(source).not.toMatch(/const\s+MENU_HEIGHT/);
    expect(source).toContain("menuRef.value.getBoundingClientRect()");
  });

  test("renders Open Link / Copy Link buttons gated by menuLinkHit", () => {
    expect(source).toContain('t("terminal.contextMenu.openLink")');
    expect(source).toContain('t("terminal.contextMenu.copyLink")');
    expect(source).toContain('v-if="menuLinkHit"');
    expect(source).toContain('@click="onMenuOpenLink"');
    expect(source).toContain('@click="onMenuCopyLink"');
  });

  test("renders icons for built-ins and an aligned placeholder for plugin items", () => {
    expect(source).toContain('class="ctx-icon"');
    expect(source).toContain('class="ctx-icon-placeholder"');
    expect(source).toMatch(/v-for="item in pluginMenuItems"[\s\S]*?ctx-icon-placeholder/);
  });

  test("offers explicit OS reveal only for a resolved local path", () => {
    expect(source).toMatch(/const\s+menuRevealPath\s*=\s*computed/);
    expect(source).toContain("props.isLocalSession");
    expect(source).toContain("platform.pluginHost");
    expect(source).toContain("resolvePathForReveal(hit, cachedHomeDir, cwd)");
    expect(source).toContain('v-if="menuRevealPath"');
    expect(source).toContain('@click="onMenuRevealInOS"');
    expect(source).toContain("platform.pluginHost.fs.revealInOS(path)");
  });

  test("reclamps from actual dimensions after async plugin items arrive", () => {
    expect(source).toContain("await nextTick()");
    expect(source).toContain("menuRef.value.getBoundingClientRect()");
    expect(source).toMatch(/await collectContextMenuItems[\s\S]*?pluginMenuItems\.value\s*=\s*items[\s\S]*?positionContextMenu/);
  });

  test("computes link hit during openContextMenu and resets on close", () => {
    // computeLinkHit must run inside openContextMenu so the menu can decide
    // whether to show Open/Copy Link items.
    expect(source).toMatch(/menuLinkHit\.value\s*=\s*computeLinkHit\(e\)/);
    // closeContextMenu must clear it so the next right-click on plain text
    // doesn't carry over a stale hit.
    expect(source).toMatch(/menuLinkHit\.value\s*=\s*null/);
    // computeLinkHit reuses the same segment mapper as the hover provider, so
    // soft wraps and Markdown table hard wraps resolve to the same target.
    expect(source).toContain("linkSegmentsAtBufferRow(");
    // Mouse coordinates are viewport-relative; xterm buffer lines are absolute
    // within scrollback, so clicks must be offset by viewportY.
    expect(source).toContain("const bufferRow = term.buffer.active.viewportY + hit.row");
    expect(source).toContain("term.buffer.active as unknown as BufferLike");
    // Coordinates should be relative to xterm's rendered grid, not the outer
    // host that also contains padding/overlays.
    expect(source).toContain("function getTerminalGridElement()");
    expect(source).toContain('.querySelector<HTMLElement>(".xterm-rows")');
    expect(source).toContain('.querySelector<HTMLElement>(".xterm-screen")');
    expect(source).toContain("hit.col >= segment.startCell");
    expect(source).toContain("hit.col < segment.endCell");
    expect(source).toContain("cellCoordsAt(");
  });

  test("opens terminal links from a capture-phase mouseup fallback", () => {
    expect(source).toContain('@mouseup.capture="onTerminalMouseUp"');
    expect(source).toMatch(/function\s+onTerminalMouseUp\s*\(\s*e:\s*MouseEvent\s*\)/);
    expect(source).toContain("shouldActivateLink(e, linkClickDownPos, isMac())");
    expect(source).toMatch(/const\s+hit\s*=\s*computeLinkHit\(e\)/);
    expect(source).toContain("openLinkMatch(hit)");
    expect(source).toMatch(/term\?\.clearSelection\(\)/);
    expect(source).toContain("e.stopImmediatePropagation()");
  });
});

describe("TerminalView link provider wiring", () => {
  test("registers useTerminalLinkProvider with platform openExternalURL", () => {
    expect(source).toContain("useTerminalLinkProvider");
    expect(source).toContain("platform.system.openExternalURL");
    expect(source).toContain("getUserHomeDir");
    expect(source).toContain('emit("toast", t(key))');
  });

  test("injects openLink into the link provider", () => {
    expect(source).toContain("openLink: (m) => openLinkMatch(m)");
  });

  test("routes OSC 8 links through the same activation and hit-test policy", () => {
    expect(source).toContain("createTerminalOscLinkController");
    expect(source).toContain("linkHandler: oscLinkController.handler");
    expect(source).toContain("resolveVisibleLink: computeVisibleLinkHit");
    expect(source).toContain("oscLinkController.linkAtBufferCell(");
  });

  test("routes local file paths to the file reveal store, http to external URL", () => {
    expect(source).toContain("useFileRevealStore");
    expect(source).toContain("resolveFileLocationForReveal(hit, cachedHomeDir, cwd)");
    expect(source).toContain("isPathWithinRoot(target.path, cwd)");
    expect(source).toContain("platform.pluginHost.fs.revealInOS(target.path)");
    expect(source).toContain("fileRevealStore.request(target)");
    expect(source).toContain("platform.system.openExternalURL(url)");
  });

  test("prefers cwd from the attached META stream over the independently refreshed session list", () => {
    expect(source).toContain('if (typeof meta?.cwd === "string") liveCwd.value = meta.cwd');
    expect(source).toContain("liveCwd.value ?? props.currentCwd");
  });

  test("disposes link provider in onBeforeUnmount", () => {
    expect(source).toMatch(/linkProviderDisposer\?\.dispose\(\)/);
    expect(source).toMatch(/linkProviderDisposer\s*=\s*null/);
    expect(source).toMatch(/useTerminalImagePreview\(\{[\s\S]*?sessionId:\s*\(\)\s*=>\s*props\.sessionId/);
    expect(source).toMatch(/imagePreviewDisposer\?\.dispose\(\)/);
  });
});

describe("TerminalView unmount safety", () => {
  test("term.dispose is wrapped in try/catch so an xterm internal race doesn't break Vue's update batch", () => {
    // xterm's RenderService can fire a redraw via Promise.resolve().then(...)
    // during dispose; if the renderer is already half-torn-down,
    // `this._renderer.value.onRequestRedraw` throws. When this surfaces
    // synchronously inside onBeforeUnmount, Vue's update batch crashes mid-tick
    // and every subsequent reactive update hits `null component.emitsOptions`
    // — local tabs go black, the badge of the closed remote leaks onto them,
    // settings can't open. Wrap dispose so a swallowed throw stays local.
    const unmountMatch = source.match(/onBeforeUnmount\([^]*?\n\}\)/);
    expect(unmountMatch).not.toBeNull();
    const body = unmountMatch![0];
    expect(body).toMatch(/try\s*\{[^}]*term[^}]*\.dispose\(\)/);
    expect(body).toMatch(/catch/);
  });

  test("resizeObserver disconnects before conn.detach so no in-flight resize callback hits a tearing-down term", () => {
    const unmountMatch = source.match(/onBeforeUnmount\([^]*?\n\}\)/);
    expect(unmountMatch).not.toBeNull();
    const body = unmountMatch![0];
    const observerIdx = body.indexOf("resizeObserver?.disconnect");
    const connIdx = body.indexOf("conn?.detach");
    expect(observerIdx).toBeGreaterThan(-1);
    expect(connIdx).toBeGreaterThan(-1);
    expect(observerIdx).toBeLessThan(connIdx);
  });
});

describe("TerminalView driver/viewer mode", () => {
  test("tracks isDriver ref from onDriverChange", () => {
    expect(source).toMatch(/const\s+isDriver\s*=\s*ref/);
    expect(source).toMatch(/onDriverChange/);
  });

  test("remote panes default to viewer (isDriver=false) until META confirms otherwise", () => {
    // Hard-coding the default to `true` strands restored remote panes when no
    // META arrives (e.g. session left driverless after the previous client
    // disconnected): UI shows driver mode, but the relay drops IN frames, so
    // the user sees "no overlay AND no input". Defaulting on isLocalSession
    // shows the viewer overlay so the user can press Space → claimDriver().
    expect(source).not.toMatch(/const\s+isDriver\s*=\s*ref\(\s*true\s*\)/);
    expect(source).toMatch(/const\s+isDriver\s*=\s*ref\([^)]*isLocalSession[^)]*\)/);
  });

  test("locks term to META dims in viewer mode", () => {
    expect(source).toMatch(/term\.resize\(\s*cols\s*,\s*rows\s*\)/);
  });

  test("disables stdin when not driver", () => {
    expect(source).toMatch(/disableStdin/);
  });
});

describe("TerminalView viewer key handling", () => {
  test("intercepts bare Space in viewer mode and calls claimDriver", () => {
    expect(source).toMatch(/handleViewerKeydown/);
    expect(source).toMatch(/claimDriver/);
    expect(source).toMatch(/event\.key\s*===\s*" "/);
  });

  test("handleViewerKeydown is attached at document scope so it fires even when the pane's .term-container has lost focus", () => {
    // Previously scoped to keyTarget (the .term-container). In viewer mode
    // the IME textarea is blurred and focus falls to document.body, so a
    // scoped listener silently died — Space appeared dead until the user
    // clicked the take-control button. Document scope fixes that; the
    // handler self-gates on props.active so a background pane in viewer
    // mode doesn't grab Space meant for the foreground pane / input.
    expect(source).toContain('document.addEventListener("keydown", handleViewerKeydown');
    expect(source).toContain('document.removeEventListener("keydown", handleViewerKeydown');
    expect(source).not.toMatch(/keyTarget\.addEventListener\("keydown",\s*handleViewerKeydown/);
    expect(source).toMatch(/function\s+handleViewerKeydown[\s\S]*?if\s*\(\s*!props\.active\s*\)\s*return/);
    expect(source).toMatch(/function\s+handleViewerKeydown[\s\S]*?tagName\s*===\s*"INPUT"/);
    expect(source).toMatch(/function\s+handleViewerKeydown[\s\S]*?tagName\s*===\s*"TEXTAREA"/);
  });
});

describe("TerminalView viewer overlay", () => {
  test("renders a prominent viewer overlay when not driver", () => {
    expect(source).toContain('class="viewer-overlay"');
    expect(source).toContain('class="viewer-overlay-card"');
    expect(source).toContain('t("terminal.remoteHasTakenControl")');
    expect(source).toContain('"terminal.pressSpaceToTakeBack"');
    expect(source).toMatch(/v-if=["']!isDriver["']/);
  });

  test("viewer-overlay covers the term-view with a dim backdrop", () => {
    const overlayCss = styleBlockFor(".viewer-overlay");
    expect(overlayCss).toMatch(/position\s*:\s*absolute/);
    expect(overlayCss).toMatch(/inset\s*:\s*0/);
    expect(overlayCss).toMatch(/background/); // dim backdrop
    expect(overlayCss).toMatch(/pointer-events\s*:\s*none/); // card opts back in below
  });

  test("viewer-overlay-card has prominent centered content", () => {
    const cardCss = styleBlockFor(".viewer-overlay-card");
    expect(cardCss).toMatch(/border-radius/);
    expect(cardCss).toMatch(/padding/);
    expect(cardCss).toMatch(/text-align\s*:\s*center/);
    expect(cardCss).toMatch(/pointer-events\s*:\s*auto/);
  });

  test("take-control button accepts pointer clicks on touch devices", () => {
    const buttonCss = styleBlockFor(".viewer-overlay-btn");
    expect(buttonCss).toMatch(/pointer-events\s*:\s*auto/);
    expect(source).toContain('data-testid="take-control"');
    expect(source).toContain('@click="takeControl"');
  });

  test("auto-focuses take-control button on driver→viewer transition in active pane", () => {
    // Without this, syncTerminalInputMode blurs the IME textarea, focus
    // falls to document.body, and the .term-container-scoped viewer keydown
    // listener never fires — Space appears dead until the user clicks the
    // button first. The ref + programmatic focus restores the native
    // Space/Enter → button-activation path.
    expect(source).toContain('ref="takeControlBtnRef"');
    expect(source).toMatch(/takeControlBtnRef\.value\?\.focus\(\)/);
    expect(source).toMatch(/!isMe\s*&&\s*\(props\.active\s*\|\|\s*props\.focused\)/);
  });
});

describe("TerminalView bell notifications", () => {
  test("accepts a sessionLabel prop", () => {
    expect(source).toContain("sessionLabel?: string");
  });

  test("subscribes to term.onBell and wires through shouldNotify + showNotification", () => {
    expect(source).toContain("term.onBell");
    expect(source).toContain("shouldNotify");
    expect(source).toContain("showNotification");
  });

  test("passes the resolved sessionLabel into the notification body", () => {
    expect(source).toContain('t("terminal.bellNotification"');
    expect(source).toContain("props.sessionLabel");
  });
});

describe("PaneGrid session label forwarding", () => {
  test("imports extractSessionLabel and passes it to TerminalView", () => {
    expect(paneSource).toContain("extractSessionLabel");
    expect(paneSource).toContain(':session-label="extractSessionLabel(sessionInfoFor(pane))"');
  });
});

describe("TerminalView driver hostname", () => {
  test("fetches local hostname via getHostInfo and passes as clientName", () => {
    expect(source).toMatch(/getHostInfo/);
    expect(source).toMatch(/clientName:\s*localHostname\.value/);
  });

  test("tracks driverHostname from onDriverChange callback", () => {
    expect(source).toMatch(/driverHostname\s*=\s*ref/);
    expect(source).toMatch(/driverHostname\.value\s*=/);
  });

  test("overlay renders driverHostname when present", () => {
    expect(source).toContain("v-if=\"driverHostname\"");
    expect(source).toContain('class="viewer-overlay-host"');
    expect(source).toContain('t("terminal.byHost"');
  });
});

describe("TerminalView OSC 133 command notifications", () => {
  test("imports CommandTracker and shouldNotifyCommand from commandFinish", () => {
    expect(source).toContain("CommandTracker");
    expect(source).toContain("shouldNotifyCommand");
    expect(source).toContain('from "../lib/commandFinish"');
  });

  test("declares commandNotifyThresholdSec and isLocalSession props", () => {
    expect(source).toContain("commandNotifyThresholdSec");
    expect(source).toContain("isLocalSession");
  });

  test("registers OSC 133 handler on the xterm parser", () => {
    expect(source).toMatch(/term\.parser\.registerOscHandler\(\s*133\s*,/);
  });

  test("invokes showNotification with a Command-finished body when gate passes", () => {
    expect(source).toContain('t("terminal.commandFinishedNotification"');
    expect(source).toMatch(/showNotification\(/);
  });

  test("notification is gated by shouldNotifyCommand with focused, isLocal, threshold", () => {
    expect(source).toMatch(/shouldNotifyCommand\([\s\S]*focused[\s\S]*thresholdSec[\s\S]*isLocal/);
  });

  test("imports broadcastCommandFinished from api lib", () => {
    expect(source).toContain("broadcastCommandFinished");
    expect(source).toMatch(/from "\.\.\/lib\/api"/);
  });

  test("invokes broadcastCommandFinished after the local-notify gate passes", () => {
    // Must be inside the same `if (passed)` block as showNotification.
    const passedBlock = source.match(/if\s*\(\s*!\s*passed\s*\)[\s\S]*?return[\s\S]*?showNotification[\s\S]*?broadcastCommandFinished/);
    expect(passedBlock).not.toBeNull();
  });
});

describe("TerminalView close banner", () => {
  test("uses an i18n message with exit-code interpolation", () => {
    expect(source).toContain('t("terminal.sessionEndedBanner"');
    expect(source).toContain("exitCode: info.exit_code");
    expect(source).not.toContain("session ended (exit");
  });
});

// This is a wiring-level test, not a full TerminalView mount. It asserts
// that TerminalView's menu builder uses collectContextMenuItems with all
// registered + enabled context-menu plugins.

describe("TerminalView context-menu plugin merge", () => {
  it("merges plugin items after hardcoded copy/paste/clear", async () => {
    const fakePlugin: ContextMenuPlugin = {
      getMenuItems: () => [{ id: "fake-1", label: "Fake item", onClick: vi.fn() }],
    };
    const hardcoded = [
      { id: "copy", label: "Copy", onClick: vi.fn() },
      { id: "paste", label: "Paste", onClick: vi.fn() },
      { id: "clear", label: "Clear buffer", onClick: vi.fn() },
    ];
    const pluginItems = await collectContextMenuItems([fakePlugin], {} as never, "selection");
    const merged = [...hardcoded, ...pluginItems];
    expect(merged.map((i) => i.id)).toEqual(["copy", "paste", "clear", "fake-1"]);
  });
});

test("viewer overlay has a take-control button wired to claimDriver", () => {
  expect(source).toMatch(/data-testid="take-control"/);
  expect(source).toMatch(/function takeControl[\s\S]*?claimDriver/);
});

describe("TerminalView right-click send", () => {
  test("imports the send predicate and delayed selection sender", () => {
    expect(source).toMatch(/canSendSelection[\s\S]*from\s+["']\.\.\/lib\/terminalContextMenu["']/);
    expect(source).toMatch(/createTerminalSelectionSender[\s\S]*from\s+["']\.\.\/lib\/terminalContextMenu["']/);
  });

  test("renders a send menu item between paste and clear", () => {
    const pasteIdx = source.indexOf('t("common.paste")');
    const sendIdx = source.indexOf('t("terminal.sendSelection")');
    const clearIdx = source.indexOf('t("terminal.clearBuffer")');
    expect(pasteIdx).toBeGreaterThan(-1);
    expect(sendIdx).toBeGreaterThan(pasteIdx);
    expect(clearIdx).toBeGreaterThan(sendIdx);
  });

  test("binds the send button's disabled state to menuCanSend", () => {
    expect(source).toContain('@click="onMenuSend"');
    expect(source).toContain(':disabled="!menuCanSend"');
    expect(source).toMatch(/const\s+menuCanSend\s*=\s*computed/);
  });

  test("menuCanSend feeds canSendSelection with selection + status + permission + isDriver", () => {
    expect(source).toMatch(
      /canSendSelection\(\s*\{[^}]*hasSelection[^}]*status[^}]*permission[^}]*isDriver[^}]*\}\s*\)/,
    );
  });

  test("onMenuSend delegates to the delayed selection sender, not term.paste", () => {
    expect(source).toMatch(/function\s+onMenuSend\s*\(\s*\)/);
    const sendBody = source.match(/function\s+onMenuSend\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(sendBody).not.toBeNull();
    expect(sendBody![0]).toMatch(/terminalSelectionSender\.sendSelection\s*\(/);
    expect(sendBody![0]).not.toMatch(/term\.paste\b/);
    expect(sendBody![0]).not.toMatch(/conn\??\.sendInput\s*\(/);
  });

  test("disposes the delayed selection sender before the terminal disconnects", () => {
    const unmountBody = source.match(/onBeforeUnmount\(\(\)\s*=>\s*\{[\s\S]*?\n\}\);/);
    expect(unmountBody).not.toBeNull();
    expect(unmountBody![0]).toMatch(/terminalSelectionSender\.dispose\(\)[\s\S]*conn\?\.detach\(\)/);
  });
});

describe("TerminalView manual resize", () => {
  test("adds a driver-only resize action", () => {
    expect(source).toContain('t("terminal.resize")');
    expect(source).toContain(':disabled="!menuCanResize"');
    expect(source).toMatch(/const\s+menuCanResize\s*=\s*computed/);
  });

  test("force-sends the current xterm dimensions", () => {
    expect(source).toMatch(/function\s+onMenuResize[\s\S]*?conn\.sendResize\(term\.cols, term\.rows\)/);
    expect(source).toMatch(/lastResizeSent\.value\s*=\s*\{ cols: term\.cols, rows: term\.rows \}/);
  });
});

describe("TerminalView template bar", () => {
  test("includes the template bar markup and click sends directly (no preview)", () => {
    expect(source).toContain('data-testid="template-bar"');
    expect(source).not.toContain("TemplatePreviewDialog");
    // Hotkey path invokes sendTemplate(tpl) inside the composable; the
    // pointer path invokes requestTemplateSend which then either sends
    // directly or opens the confirm panel (no preview dialog).
    expect(quickTemplatesSource).toContain("sendTemplate(tpl)");
    expect(quickTemplatesSource).toMatch(/effectiveTemplates\s*\(/);
    expect(source).toMatch(/useQuickTemplates\s*\(/);
  });

  test("reloads on prefs:changed so relay-synced templates appear without a remount", () => {
    // Root cause: Go / Capacitor / Web prefsSync all write synced values
    // straight into the local adapter and then fire platform.events
    // 'prefs:changed'. Templates come down that path when the user logs
    // in on a new device. Without a subscription here the bottom bar
    // keeps rendering the pre-sync list until the user manually edits
    // a template or fully remounts the terminal.
    expect(source).toContain('platform.events.on("prefs:changed", reloadShortcutBars)');
    expect(source).toMatch(/prefsChangedOff\?\.\(\)/);
  });

  test("keeps a fixed snippets entry outside the scrolling quick-template track", () => {
    expect(source).toContain('data-testid="snippet-trigger"');
    expect(source).toContain('data-testid="snippet-panel"');
    const bar = source.match(/data-testid="template-bar"[\s\S]*?<\/div>\s*<Teleport to="body">/);
    expect(bar).not.toBeNull();
    expect(bar![0]).toContain('class="template-scroll"');
    expect(bar![0].indexOf('class="template-scroll"')).toBeLessThan(bar![0].indexOf('data-testid="snippet-trigger"'))
    expect(source).toContain('v-if="snippets.length > 0"')
    expect(source).toMatch(/\.template-bar\s*\{[\s\S]*?z-index:\s*6/)
    expect(source).toMatch(/:deep\(\.xterm-viewport\)\s*\{[\s\S]*?z-index:\s*5/)
  });

  test("opens desktop batch execution from a snippet row in a body-level drawer", () => {
    expect(source).toContain('v-if="platform.caps.wailsBindings"')
    expect(source).toContain(':data-testid="`snippet-batch-${snippet.id}`"')
    expect(source).toContain('onKeyboardControlClick(() => openBatchSnippet(snippet))')
    expect(source).toMatch(/<Teleport to="body">\s*<SnippetRunPanel/)
    expect(source).toContain(':snippet-label="batchSnippet.label"')
    expect(source).toContain(':snippet-text="batchSnippet.text"')
  });

  test("snippet actions remain browsable but disable Run and Paste when the input gate is closed", () => {
    expect(source).toContain(':disabled="!snippetsCanSend"')
    expect(source).toContain('@touchend="onKeyboardControlTouchEnd($event, () => onSnippetPaste(snippet))"')
    expect(source).toContain('@touchend="onKeyboardControlTouchEnd($event, () => onSnippetRun(snippet))"')
    expect(source).toContain('@click="onKeyboardControlClick(() => onSnippetPaste(snippet))"')
    expect(source).toContain('@click="onKeyboardControlClick(() => onSnippetRun(snippet))"')
    expect(source).toMatch(/const\s+snippetsCanSend\s*=\s*computed\([\s\S]*?isDriver\.value[\s\S]*?isPasteAllowed/)
  });

  test("keeps the snippet popover inside a narrow pane", () => {
    expect(source).toContain(':style="{ width: `${snippetPanelWidth}px` }"')
    expect(source).toMatch(/function\s+updateSnippetPanelWidth[\s\S]*?termContainer\.value\?\.clientWidth[\s\S]*?Math\.min\(440, paneWidth - 16\)/)
    expect(source).toMatch(/new ResizeObserver\(\(\) => \{[\s\S]*?updateSnippetPanelWidth\(\)/)
  });

  test("does not steal an unfocused pane control's first click into xterm", () => {
    expect(source).toMatch(/function\s+focusTerminalForPaneActivation\(\)[\s\S]*?if \(shouldPreserveSoftKeyboardForControlPointer\(\)\) return;[\s\S]*?focusTerminalIfDriver\(\)/)
    expect(source).toMatch(/function\s+onKeyboardControlPointerDown\(\)[\s\S]*?lastKeyboardControlPointerAt = Date\.now\(\)/)
  });
});

describe("TerminalView resize-suspended", () => {
  test("declares resizeSuspended prop", () => {
    expect(source).toMatch(/resizeSuspended\?:\s*boolean/);
  });

  test("term.onResize gates conn.sendResize on resizeSuspended", () => {
    // The handler must early-return when props.resizeSuspended is true so the
    // PTY child sees one SIGWINCH on mouseup instead of dozens during drag.
    expect(source).toMatch(/term\.onResize\([\s\S]*?if \(props\.resizeSuspended\) return;[\s\S]*?conn\?\.sendResize/);
  });

  test("watches resize-suspended falling edge to emit final sendResize", () => {
    expect(source).toMatch(/watch\(\s*\(\)\s*=>\s*props\.resizeSuspended,[\s\S]*?prev\s*&&\s*!next[\s\S]*?conn\.sendResize\(term\.cols,\s*term\.rows\)/);
  });
});

describe("TerminalView driver-side PTY size reconciliation", () => {
  // term.onResize is the only path that emits RESIZE, and FitAddon is a no-op
  // when our xterm already has the dims it would compute. So when another
  // client (e.g. a phone) shrinks the PTY while our WS is suspended — a
  // background tab closes the socket, so we never mirror the narrow size onto
  // our own xterm — re-claiming the driver role leaves the PTY stuck at the
  // other client's dims forever: fit() changes nothing, onResize never fires,
  // no RESIZE goes out. The driver path has to push our size explicitly
  // whenever the PTY's advertised size disagrees with ours.
  test("driver branch of applyViewerSize reconciles the PTY size after fitting", () => {
    const body = source.match(/function\s+applyViewerSize\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    expect(body![0]).toMatch(/if \(isDriver\.value\)[\s\S]*?safeFit\(\);[\s\S]*?syncPtySizeToTerm\(\);/);
  });

  test("syncPtySizeToTerm sends our dims only when the PTY disagrees", () => {
    const body = source.match(/function\s+syncPtySizeToTerm\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    // Driver-only: a viewer's RESIZE is dropped by the relay anyway.
    expect(body![0]).toMatch(/if \(!isDriver\.value\) return;/);
    // Mid pane-splitter drag the falling-edge watch emits the final RESIZE.
    expect(body![0]).toMatch(/if \(props\.resizeSuspended\) return;/);
    // Size match => stay silent, preserving the zero-SIGWINCH attach path.
    expect(body![0]).toMatch(/cols === term\.cols && rows === term\.rows/);
    // A stale META must not make the same dimensions emit RESIZE again.
    expect(body![0]).toMatch(/lastResizeSent\.value\?\.cols === term\.cols/);
    expect(body![0]).toMatch(/conn\.sendResize\(term\.cols, term\.rows\)/);
  });

  test("re-activating a suspended pane reconciles the PTY size too", () => {
    // conn already exists on tab re-activation, so startConnection() returns
    // early and its expectedCols/expectedRows comparison never runs. The
    // reveal redraw reaches applyViewerSize, whose driver branch reconciles.
    const watchBody = source.match(/watch\(\s*\[\(\) => props\.active, subscriptionActive\],[\s\S]*?\n\);/);
    expect(watchBody).not.toBeNull();
    expect(watchBody![0]).toMatch(/redrawTerminalAfterReveal\(\)/);
  });
});

describe("TerminalView paste-file dispatch", () => {
  test("delegates paste to dispatchPastedFile with a Wails-backed local-path hook", () => {
    // handleImagePaste must route through dispatchPastedFile so the local
    // NSPasteboard file-URL bypass (source path injection) can take over
    // instead of always uploading via PASTE_FILE — that upload path lands
    // in paste-files/<sid>/, which the "received files" inbox treats as
    // remote-delivered. See docs/spec/protocol.md and paste_file.go.
    expect(source).toContain("dispatchPastedFile");
    expect(source).toContain("GetPasteboardFileURLs");
    expect(source).toMatch(/isLocalSession:\s*props\.isLocalSession/);
  });
});

describe("TerminalView programmatic focus", () => {
  test("focuses a newly mounted active desktop pane after its layout is revealed", () => {
    // A newly-created SSH tab mounts already active, so the props.active
    // watcher never observes a false -> true transition. Its initial mount
    // path must therefore use the same pane-activation focus helper after the
    // reveal settles; otherwise the host picker disappears but typing still
    // goes nowhere until the user clicks inside the terminal.
    const mountedBody = source.match(/onMounted\(async \(\) => \{[\s\S]*?\n\}\);/);
    expect(mountedBody).not.toBeNull();
    expect(mountedBody![0]).toMatch(
      /if \(subscriptionActive\.value\)[\s\S]*?scheduleTerminalResumeAfterReveal\(\(\) => \{[\s\S]*?focusTerminalForPaneActivation\(\)/,
    );
  });

  test("does not focus xterm while the pane is still a viewer", () => {
    expect(source).toMatch(/function\s+focusTerminalIfDriver\s*\(/);
    expect(source).toMatch(/focusTerminalIfDriver[\s\S]*?if\s*\(\s*!isDriver\.value\s*\)\s*return/);
    const directFocusCalls = source.match(/term\?\.focus\(\)/g) ?? [];
    expect(directFocusCalls).toHaveLength(1);
  });

  test("keeps xterm textarea non-editable while the pane is still a viewer", () => {
    expect(source).toMatch(/function\s+syncTerminalInputMode\s*\(/);
    expect(source).toMatch(/imeInputTarget\.readOnly\s*=\s*!isDriver\.value/);
    expect(source).toMatch(/imeInputTarget\.tabIndex\s*=\s*isDriver\.value\s*\?\s*0\s*:\s*-1/);
    expect(source).toMatch(/addEventListener\("focus",\s*onImeFocus/);
  });

  test("watches props.focused so pane-swap inside an active tab refocuses xterm", () => {
    // Without this watch, programmatic set-active-pane (e.g. sidebar click on
    // a session that lives in a multi-pane tab) only updates activePaneIdx —
    // there's no DOM mousedown to land natural focus on xterm's textarea, so
    // the user has to click the pane manually to type after taking control.
    // The watch must go through the pane-activation helper inside a nextTick so
    // viewer panes and collapsed mobile keyboards do not summon the IME.
    expect(source).toMatch(/function\s+focusTerminalForPaneActivation\s*\(/);
    expect(source).toMatch(
      /watch\(\s*\(\)\s*=>\s*props\.focused,[\s\S]*?if\s*\(\s*isFocused\s*\)[\s\S]*?nextTick\([\s\S]*?focusTerminalForPaneActivation\(\)/,
    );
  });

  test("only desktop pane activation may focus without explicit mobile keyboard intent", () => {
    const helperBody = source.match(/function\s+focusTerminalForPaneActivation\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(helperBody).not.toBeNull();
    expect(helperBody![0]).toMatch(/platform\.caps\.wailsBindings\s*\|\|\s*platform\.caps\.localPty/);
    expect(helperBody![0]).toMatch(/keyboardWanted\.value/);
    expect(helperBody![0]).toMatch(/focusTerminalIfDriver\(\)/);
  });
});

describe("TerminalView scrollback search wiring", () => {
  test("loads the search addon on the live terminal", () => {
    expect(source).toContain('import { SearchAddon } from "xterm-addon-search"');
    expect(source).toMatch(/searchAddon = new SearchAddon\(\);\s*term\.loadAddon\(searchAddon\)/);
  });

  test("keeps allowProposedApi on, which match decorations require", () => {
    expect(source).toContain("allowProposedApi: true");
  });

  test("mirrors addon result changes into the bar's counters", () => {
    const body = source.match(/searchAddon\.onDidChangeResults\(\(\{ resultIndex, resultCount \}\) => \{[\s\S]*?\n {2}\}\);/);
    expect(body).not.toBeNull();
    expect(body![0]).toMatch(/searchResultIndex\.value = resultIndex;/);
    expect(body![0]).toMatch(/searchResultCount\.value = resultCount;/);
  });

  test("only the focused pane opens on a search request", () => {
    expect(source).toContain("searchRequestSeq?: number");
    const watchBody = source.match(/watch\(\s*\(\)\s*=>\s*props\.searchRequestSeq,[\s\S]*?\n\);/);
    expect(watchBody).not.toBeNull();
    expect(watchBody![0]).toMatch(/if \(!props\.focused\) return;/);
    expect(watchBody![0]).toMatch(/searchOpen\.value = true;/);
  });

  test("onSearchFind clears decorations and resets both counters on an empty query", () => {
    // This is the sole defense against highlights persisting after the input
    // is cleared: xterm-addon-search has no "clear query" call of its own, so
    // the empty-query branch here is what tears the decorations down.
    const body = source.match(/function\s+onSearchFind\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    expect(body![0]).toMatch(/if \(!searchAddon\) return;/);
    expect(body![0]).toMatch(/if \(!query\) \{[\s\S]*?searchAddon\.clearDecorations\(\);[\s\S]*?searchResultIndex\.value = -1;[\s\S]*?searchResultCount\.value = 0;[\s\S]*?return;[\s\S]*?\}/);
    expect(body![0]).toMatch(/if \(dir === "next"\) searchAddon\.findNext\(query, opts\);/);
    expect(body![0]).toMatch(/else searchAddon\.findPrevious\(query, opts\);/);
  });

  test("closing the search clears decorations and returns focus to the terminal", () => {
    const body = source.match(/function\s+onSearchClose\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    expect(body![0]).toMatch(/searchOpen\.value = false;/);
    expect(body![0]).toMatch(/searchAddon\?\.clearDecorations\(\);/);
    // Not term?.focus() directly — a viewer pane has disableStdin, so taking
    // xterm focus buys it nothing while risking the iOS soft-keyboard pop
    // this file guards against elsewhere. Route through the same gated path
    // as everywhere else (see "does not focus xterm while the pane is still
    // a viewer" above, which pins exactly one direct term?.focus() call).
    expect(body![0]).toMatch(/focusTerminalIfDriver\(\);/);
    expect(body![0]).not.toMatch(/term\?\.focus\(\)/);
  });

  test("renders the search bar bound to the addon-backed state", () => {
    expect(source).toContain("<TerminalSearchBar");
    expect(source).toContain(':open="searchOpen"');
    expect(source).toContain(':focus-seq="searchFocusSeq"');
    expect(source).toContain(':result-index="searchResultIndex"');
    expect(source).toContain(':result-count="searchResultCount"');
    expect(source).toContain('@find="onSearchFind"');
    expect(source).toContain('@close="onSearchClose"');
  });

  test("the search bar is positioned inside the terminal host", () => {
    // The bar is `position: absolute`, and .term-view is the ancestor that
    // establishes its positioning context (`position: absolute; inset: 0`
    // per the comment in TerminalSearchBar.vue). If .term-view ever lost its
    // `position`, the bar would resolve against a further-up ancestor and
    // land in the page corner instead of over the pane — this is the only
    // automated guard against that, since the manual visual pass was
    // deliberately skipped for this feature.
    expect(styleBlockFor(".term-view")).toMatch(/position:\s*absolute/);
    expect(searchBarSource).toMatch(/position:\s*absolute/);
  });

  test("App drills a monotonic search request through PaneGrid", () => {
    expect(appSource).toMatch(/const terminalSearchSeq = ref\(0\)/);
    expect(appSource).toMatch(/onTerminalSearch: \(\) => \{\s*terminalSearchSeq\.value\+\+;/);
    expect(appSource).toContain(':search-request-seq="terminalSearchSeq"');
    expect(paneSource).toContain("searchRequestSeq?: number");
    expect(paneSource).toContain(':search-request-seq="searchRequestSeq"');
  });
});

describe("TerminalView appearance", () => {
  test("seeds the terminal from the appearance prop instead of literals", () => {
    expect(source).toContain("appearance?: TerminalAppearance");
    // Scope to the actual `new Terminal({...})` constructor call, not the
    // whole file — the withDefaults() default factory a few dozen lines up
    // also contains a literal `scrollback: 5000`, which is legitimate there
    // (it's the prop default) but would be a bug if it showed up here.
    const ctor = source.match(/term = new Terminal\(\{[\s\S]*?\n\s*\}\);/);
    expect(ctor).not.toBeNull();
    const body = ctor![0];
    expect(source).toMatch(/let fontFamily = await resolveTerminalFontFamily\(resolvedHead\)/);
    expect(body).toMatch(/fontFamily,/);
    expect(body).toMatch(/fontSize:\s*props\.appearance\.fontSize/);
    expect(body).toMatch(/lineHeight:\s*props\.appearance\.lineHeight/);
    expect(body).toMatch(/cursorStyle:\s*props\.appearance\.cursorStyle/);
    expect(body).toMatch(/cursorBlink:\s*props\.appearance\.cursorBlink/);
    expect(body).toMatch(/scrollback:\s*props\.appearance\.scrollback/);
    // Negative side: catches reverting any one field back to a literal.
    expect(body).not.toMatch(/scrollback:\s*5000/);
    expect(body).not.toMatch(/cursorBlink:\s*true/);
  });

  test("re-fits only for metrics-affecting changes, and only as driver", () => {
    const body = source.match(/function\s+applyAppearance\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    // Pins the guard shape itself, not just that the two tokens appear
    // somewhere in the function — `metricsChanged &&` deleted from the guard
    // still satisfied the old looser regex.
    expect(body![0]).toMatch(/if\s*\(\s*metricsChanged\s*\)[\s\S]*if\s*\(\s*isDriver\.value\s*\)\s*safeFit\(\)/);
  });

  test("cursor and scrollback changes do not trigger a fit", () => {
    const body = source.match(/function\s+applyAppearance\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    expect(body).not.toBeNull();
    expect(body![0]).toMatch(/metricsChanged/);
    // The literal inverse of this test's name — folding cursorStyle,
    // cursorBlink or scrollback into the metricsChanged comparison — must
    // fail here, not just pass by virtue of the token "metricsChanged"
    // existing somewhere in the function.
    expect(body![0]).not.toMatch(/lastAppliedMetrics\.cursorStyle|lastAppliedMetrics\.cursorBlink|lastAppliedMetrics\.scrollback/);
  });

  test("App drills global appearance through PaneGrid, which resolves each pane", () => {
    expect(appSource).toMatch(/const terminalAppearance = ref</);
    expect(appSource).toContain(':appearance="terminalAppearance"');
    expect(paneSource).toContain("appearance?: TerminalAppearance");
    expect(paneSource).toContain("resolveSSHAppearance(props.appearance");
    expect(paneSource).toContain(':appearance="appearanceFor(pane)"');
  });

  // Important 1 — SettingsDialog.vue:214-215 forwards appearance-changed
  // from SettingsGeneral up to App.vue; this hop shipped dead once (nothing
  // caught it because the wire was simply never connected). Pin App.vue's
  // listener here since App.vue's own source is already loaded in this file.
  test("App listens for appearance-changed on the settings dialog", () => {
    expect(appSource).toContain('@appearance-changed="onAppearanceChanged"');
  });
});

// Task 4 (prefs-sync-l1 §7.2): a remote Pull fires the same "prefs:changed"
// event markPrefDirtyAndPush fires after a Push (see prefs_watch.go). App.vue
// must reload its own state from Go so a value that changed on another device
// shows up here without a restart or a Settings reopen.
// prefsChangedBlocks returns the source of every `events.on('prefs:changed', ...)`
// handler in App.vue. Using matchAll (not a single non-global match) matters:
// a single match only ever captures the *first* such block, so if a second
// listener is ever added, the negative assertion below would silently stop
// checking it instead of failing (M4, 2026-08-17 prefs-sync-l1 final review).
function prefsChangedBlocks(source: string): string[] {
  const re = /events\.on\(\s*["']prefs:changed["'][\s\S]*?\n\s*\}\)/g;
  return [...source.matchAll(re)].map((m) => m[0]);
}

describe("prefs:changed reload", () => {
  test("App re-reads theme, appearance, and shortcut bindings when prefs change remotely", () => {
    expect(appSource).toMatch(/events\.on\(\s*["']prefs:changed["']/);
    const blocks = prefsChangedBlocks(appSource);
    expect(blocks.length).toBeGreaterThan(0);
    const combined = blocks.join("\n");
    expect(combined).toMatch(/refreshTerminalTheme\(\)/);
    expect(combined).toMatch(/refreshTerminalAppearance\(\)/);
    // refreshShortcutBindings() is the one that matters beyond Settings: it
    // assigns the same shortcutBindings ref that feeds the live
    // useTerminalShortcuts router, so without it a remote rebind syncs but
    // never takes effect until restart.
    expect(combined).toMatch(/refreshShortcutBindings\(\)/);
  });

  // The negative assertion is the one that matters: a handler that reloads
  // state and then persists it would ping-pong forever between two devices
  // (A pulls -> writes back -> pushes -> B pulls -> writes back -> pushes ->
  // A pulls, ...). This must fail the moment anyone adds a setter call in
  // ANY prefs:changed block, not just the first one in the file.
  test("the reload path never writes back — that would ping-pong between devices", () => {
    const blocks = prefsChangedBlocks(appSource);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block).not.toMatch(/setTerminal|setDefaultShell|setShortcutBindings/);
    }
  });
});

describe("Remote Web Preview", () => {
  test("is visible only for a remote full-permission driver on a native bridge", () => {
    expect(source).toMatch(/platform\.servicePreview/);
    expect(source).toMatch(/!props\.isLocalSession/);
    expect(source).toMatch(/isDriver\.value/);
    expect(source).toMatch(/effectiveRemotePermission\(props\.remotePermission\) === "full"/);
    expect(paneSource).toContain('data-testid="remote-preview-trigger"');
  });

  test("uses an in-app port form instead of a WebView-native prompt", () => {
    expect(source).not.toContain("window.prompt");
    expect(source).not.toContain('<select v-model="previewTargetHost"');
    expect(source).toContain("<SelectDropdown");
    expect(source).toContain(':options="previewTargetHostOptions"');
    expect(source).toContain('data-testid="service-preview-port"');
    expect(source).toContain('@submit.prevent="openPreview"');
    expect(source).toContain('atterm:open-service-preview');
    expect(source).toContain('@keydown.esc.prevent.stop="cancelPreviewPortEntry"');
    expect(source).toContain('("127.0.0.1")');
    expect(source).toContain('class="service-preview-port-form"');
  });

  test("mounts preview controls in their own slot beside the host badge", () => {
    // Controls teleport into a dedicated slot, NOT into the host badge, so the
    // remote-terminal badge is never replaced when a preview opens.
    expect(source).toContain('<Teleport v-if="previews.length || previewPortEditing" :to="previewTarget">');
    expect(source).toContain("const previewTarget = computed(() => `#service-preview-controls-${props.sessionId}`)");
    expect(paneSource).toContain('class="service-preview-controls-slot"');
    expect(paneSource).toContain('`service-preview-controls-${pane.sessionId}`');
    // Host badge label is always present (not gated on preview state).
    expect(paneSource).not.toContain("servicePreviewActive.has(pane.sessionId)");
    expect(source).toContain("<ServicePreviewSwitcher");
  });

  test("uses the compact host-badge icon as the preview trigger", () => {
    expect(paneSource).toContain('class="remote-preview-trigger"');
    expect(paneSource).toContain('@click.stop="requestServicePreview(pane)"');
    expect(source).toContain('atterm:open-service-preview');
    expect(source).toContain('beginPreviewPortEntry();');
  });

  test("switches inside the pane and tears leases down on role or lifecycle loss", () => {
    expect(source).toContain('class="service-preview-frame"');
    // One iframe per preview, only the active one shown.
    expect(source).toContain('v-for="p in previews"');
    expect(source).toContain('v-show="activePreviewId === p.id"');
    expect(source).toMatch(/for \(const serviceId of running\.serviceIds\) conn\?\.closeService\(serviceId\)/);
    expect(source).toMatch(/platform\.servicePreview\?\.stop\(running\.id\)/);
    expect(source).toMatch(/if \(!isMe && previews\.value\.length\) void stopAllPreviews\(\)/);
    expect(source).toMatch(/onBeforeUnmount\(\(\) => \{[\s\S]*?void stopAllPreviews\(\)/);
    expect(source.match(/!isAlive \|\| !canOpenPreview\.value/g)).toHaveLength(2);
  });

  test("offers the active preview URL to the system browser and clipboard", () => {
    expect(source).toContain("platform.system.openExternalURL(url)");
    expect(source).toContain("copyTextToClipboard(url, clipboardWriter)");
    expect(source).toContain("platform.system.setClipboardText");
    expect(source).toContain("const url = activePreview.value?.url;");
    // The switcher emits; TerminalView wires the handlers.
    expect(source).toContain('@open-browser="openPreviewInBrowser"');
    expect(source).toContain('@copy="copyPreviewURL"');
    expect(switcherSource).toContain("terminal.preview.openInBrowser");
    expect(switcherSource).toContain("terminal.preview.copyURL");
  });

  test("persists and restores path mappings for each session", () => {
    expect(source).toContain('`atterm.service-preview.${props.sessionId}`');
    expect(source).toContain('localStorage.setItem(previewDraftKey.value');
    expect(source).toContain('watch([previewPortText, previewTargetHost, previewExtraMappings], savePreviewDraft, { deep: true })');
    expect(source).toContain('pathPrefix: normalizedPrefixes[index] || undefined');
  });
});

describe("TerminalView remote preview self-heal", () => {
  test("subscribes to pipe-dead only when the rebind bridge exists", () => {
    expect(source).toContain('if (platform.servicePreview?.rebind) {');
    expect(source).toContain('platform.events.on("service-preview:pipe-dead"');
    expect(source).toMatch(/previews\.value\.some\(\(p\) => p\.id === d\.gateway_id\)/);
    expect(source).toMatch(/reconnectPreviewMapping\(d\.gateway_id, typeof d\.mapping_index === "number" \? d\.mapping_index : 0\)/);
  });

  test("unsubscribes the pipe-dead listener on unmount", () => {
    const unmount = source.match(/onBeforeUnmount\([^]*?\n\}\)/)![0];
    expect(unmount).toContain("previewPipeDeadOff?.();");
    expect(unmount).toContain("previewPipeDeadOff = null;");
  });

  test("reconnect re-runs the control handshake then hands the fresh lease to rebind", () => {
    const fn = source.match(/async function reconnectPreviewMapping[^]*?\n\}/)![0];
    expect(fn).toContain("conn.openService(current.ports[index], current.host)");
    expect(fn).toContain("await rebind({");
    expect(fn).toContain("gatewayId,");
    expect(fn).toContain("mappingIndex: index");
    expect(fn).toContain("current.serviceIds[index] = opened.serviceId");
  });

  test("reconnect backs off and gives up when previewing is no longer possible", () => {
    const fn = source.match(/async function reconnectPreviewMapping[^]*?\n\}/)![0];
    expect(fn).toContain("const backoff = [500, 1000, 2000, 4000, 8000];");
    expect(fn).toContain("if (!conn || !canOpenPreview.value) {");
    expect(fn).toContain("await closePreview(gatewayId);");
    expect(fn).toMatch(/preview_gone/);
  });

  test("closing a preview clears its in-flight reconnect", () => {
    const fn = source.match(/async function closePreview[^]*?\n\}/)![0];
    expect(fn).toContain("clearPreviewReconnect(running);");
  });

  test("shows a reconnecting overlay over the active preview iframe", () => {
    expect(source).toContain('v-if="activePreview?.reconnecting"');
    expect(source).toContain('terminal.preview.reconnecting');
    expect(source).toContain('.service-preview-reconnecting {');
  });

  test("switcher tabs do not squish or wrap per-character", () => {
    const style = switcherSource.match(/\.sp-seg button \{([^}]*)\}/)![1];
    expect(style).toContain("white-space: nowrap");
    expect(style).toContain("flex: 0 0 auto");
  });
});

describe("PaneGrid preview badge layout", () => {
  test("keeps the host badge intact and puts preview controls in their own slot", () => {
    // The host remote-terminal badge must never be replaced/gated by preview
    // state; preview controls live in a separate sibling slot.
    expect(paneSource).not.toContain(".remote-badge:has(");
    expect(paneSource).not.toContain(".remote-badge.has-preview");
    expect(paneSource).not.toContain("servicePreviewActive.has(pane.sessionId)");
    expect(paneSource).toContain('class="service-preview-controls-slot"');
    // The host label remains unconditional and the shared Preview trigger is
    // available to both Relay and authenticated Peer panes.
    expect(paneSource).toContain('v-if="servicePreviewAvailable"');
    expect(paneSource).not.toContain('servicePreviewAvailable && !pane.peerDirect');
    expect(paneSource).toContain('<span class="sid">{{ pane.sessionId.slice(0, 8) }}</span>');
  });

  test("flushes the cell-controls shrink-to-fit width when preview state changes", () => {
    // WebKit doesn't recompute the right-anchored absolute box on the teleport
    // insert; a display off/on toggle forces the relayout a manual resize did.
    expect(paneSource).toContain("watch(servicePreviewActive, async () => {");
    expect(paneSource).toContain('.querySelectorAll<HTMLElement>(".cell-controls")');
    expect(paneSource).toContain('el.style.display = "none";');
    expect(paneSource).toContain("void el.offsetHeight;");
  });

  test("TerminalView publishes preview-open state for the controls-slot reflow", () => {
    expect(source).toContain('import { setServicePreviewActive } from "../composables/useServicePreviewActive"');
    expect(source).toContain("watch(() => previews.value.length > 0, (active) => setServicePreviewActive(props.sessionId, active))");
  });
});
