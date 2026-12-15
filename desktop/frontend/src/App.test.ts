import { describe, expect, test, it, beforeEach, afterEach, vi } from "vitest";
import { defineComponent, markRaw } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { __setPlatformForTests } from "./platform";
import { createFakePlatform, fakeEventBus } from "./platform/__tests__/_fakePlatform";
import { __setBindingsForTest } from "./lib/api";
import { TYPE, NIL_SID, encodeFrame, encodeText } from "./lib/proto";
import type { SessionInfo } from "./lib/connection";
import { __resetForTests as __resetPinsForTests } from "./composables/useSessionPins";
import * as api from "./lib/api";
import { saveSnapshot } from "./lib/webTabsSnapshot";
import App from "./App.vue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// jsdom does not implement matchMedia; stub it so xterm's ScreenDprMonitor
// does not throw unhandled rejections when mounting App.
if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

// useRecoverySnapshot subscribes via wailsjs/runtime EventsOn → window.runtime;
// jsdom has neither, so stub a no-op runtime once for the whole file.
if (typeof window !== "undefined" && !(window as any).runtime) {
  (window as any).runtime = {
    EventsOnMultiple: vi.fn(() => () => {}),
    EventsOn: vi.fn(() => () => {}),
    EventsOff: vi.fn(),
    EventsOffAll: vi.fn(),
    EventsEmit: vi.fn(),
  };
}
import source from "./App.vue?raw";
import closeConfirmSource from "./composables/useCloseSessionConfirm.ts?raw";
import settingsSource from "./components/SettingsDialog.vue?raw";
import capacitorMainSource from "./main.capacitor.ts?raw";
import wailsMainSource from "./main.ts?raw";
import zhCNSource from "./i18n/messages/zh-CN.ts?raw";

describe("tab activation", () => {
  test("gotoTab sets currentTabId before mutating the hash", () => {
    const body = source.match(/function\s+gotoTab\s*\(id:\s*string\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const currentIdx = body.indexOf("currentTabId.value = id");
    const hashIdx = body.indexOf("location.hash =");
    expect(currentIdx).toBeGreaterThanOrEqual(0);
    expect(hashIdx).toBeGreaterThanOrEqual(0);
    expect(currentIdx).toBeLessThan(hashIdx);
  });

  test("SSH entry surfaces feed the pending-tab attempt orchestrator", () => {
    expect(source).toContain('@connect="onSavedSshConnect"');
    expect(source).toContain('@connect="onAdHocSshConnect"');
    expect(source).toContain(':ssh-connection-for="sshConnectionFor"');
    expect(source).toContain('@ssh-accept="sshAttempts.accept"');
  });
});

describe("terminal toasts", () => {
  test("wires pane-grid toast events to the existing toast surface", () => {
    expect(source).toContain('@toast="showToast"');
  });
});

describe("voice announcements", () => {
  test("creates exactly one coordinator over the merged session list and active pane", () => {
    expect(source.match(/useVoiceAnnouncements\(/g)).toHaveLength(1);
    expect(source).toMatch(/useVoiceAnnouncements\(\{[\s\S]*?sessions:\s*sessions\.all/);
    expect(source).toMatch(/activeSessionId:\s*computed\(\(\)\s*=>\s*selectedPane\.value\?\.sessionId/);
  });
});

describe("terminal pane mounting", () => {
  test("mounts only current or previously visited tab panes", () => {
    expect(source).toContain("const mountedTabIds = reactive(new Set<string>());");
    expect(source).toMatch(/watch\(\s*currentTabId,[\s\S]*?mountedTabIds\.add\(id\)/);
    expect(source).toContain("const mountedTabs = computed(() => tabs.value.filter((t) => mountedTabIds.has(t.id)));");
    expect(source).toContain('<PaneGrid\n            v-for="t in mountedTabs"');
    expect(source).toContain('v-show="t.id === currentTabId"');
    expect(source).toContain(':active="t.id === currentTabId"');
  });
});

describe("web capability gates", () => {
  test("keeps the Wails-only SFTP workspace out of the shared App bundle", () => {
    expect(source).not.toContain('import SftpWorkspace from "./components/sftp/SftpWorkspace.vue"');
    expect(wailsMainSource).toMatch(/import\(['"]\.\/components\/sftp\/SftpWorkspace\.vue['"]\)/);
    expect(wailsMainSource).toContain("markRaw(defineAsyncComponent");
    expect(source).toContain("sftpWorkspace?: Component");
  });

  test("does not mount plugin hosts when caps.pluginHost=false", () => {
    expect(source).toContain('<template v-if="mainView === \'terminal\' && caps.pluginHost && rightPanelHasPlugin">');
    expect(source).toContain('<PluginHost\n      v-if="mainView === \'terminal\' && caps.pluginHost"');
    expect(source).toContain('<TranslatePanelHost v-if="mainView === \'terminal\' && caps.pluginHost"');
  });

  test("relay config changes refresh both desktop connection state and identity", () => {
    expect(source).toContain("function refreshDesktopRelayConfig()");
    expect(source).toContain("function onRelayConfigChanged()");
    expect(source).toContain("if (caps.wailsBindings)");
    expect(source).toContain("void refreshRelayIdentity()");
    expect(source).toContain('@relay-config-changed="onRelayConfigChanged"');
    expect(source).toContain('@close="onSettingsClose"');
    expect(source).not.toContain('@close="showSettings = false; settingsInitialTab = undefined; refreshRelayConfig()"');
  });
});

describe("capacitor uses the shared web shell", () => {
  test("Capacitor boots the shared App.vue entry instead of the legacy mobile shell", () => {
    // Both `import App from '../App.vue'` and the `createApp(App)` step live
    // inside lib/bootstrapApp.ts now — main.capacitor.ts just wires the
    // capacitor-specific hooks and calls bootstrapApp(). The absence of
    // MobileApp is the actual regression this test guards.
    expect(capacitorMainSource).toContain("bootstrapApp(");
    expect(capacitorMainSource).toContain("createCapacitorPlatform");
    expect(capacitorMainSource).not.toContain("import MobileApp");
    expect(capacitorMainSource).not.toContain("createApp(MobileApp)");
  });

  test("non-Wails app can open Settings directly to the Account tab when no attach endpoint exists", () => {
    expect(source).toContain("function openSettingsAccount()");
    expect(source).toContain('settingsInitialTab.value = "account"');
    expect(source).toContain("if (!hasRelayConfig && !caps.localPty)");
    expect(source).toContain("openSettingsAccount()");
    expect(source).toContain("const endpoint = relayCfg ? buildWebRemoteEndpoint(relayCfg) : null");
    expect(source).toContain("if (!endpoint)");
  });
});

describe("notification click routing", () => {
  test("subscribes to notification:click and focuses the matching pane", () => {
    expect(source).toContain("platform.events.on('notification:click'");
    expect(source).toContain("platform.events.on('widget:activate'");
    expect(source).toContain("function focusSessionFromNotification");
    expect(source).toContain("findPaneLocation(tabs.value, sessionId)");
    expect(source).toContain("if (!loc) {");
    expect(source).toContain("const isRemote = remoteList.value.some");
    expect(source).toContain("openRemoteAsTab(sessionId, isRemote)");
    expect(source).toContain("t.activePaneIdx = loc.paneIdx");
    expect(source).toContain("gotoTab(loc.tabId)");
    expect(source).toContain("windowUnminimize?.()");
    expect(source).toContain("windowShow?.()");
  });
});

describe("remote session discovery", () => {
  test("remote list snapshots do not clear already-open panes", () => {
    const body = source.match(/function\s+applyRemoteSessions\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(body).not.toContain("sweepMissingSessions");
  });

  test("TaskSidebar close closes the pane holding that session", () => {
    expect(source).toContain("function requestCloseSession");
    expect(source).toContain("function onSidebarClose");
    expect(source).toContain("findPaneLocation(tabs.value, s.session_id)");
    expect(source).toContain("closePaneAt(t, loc.paneIdx)");
    expect(source).toContain(':open-session-ids="openSessionIds"');
    expect(source).toContain('@close="requestCloseSession"');
  });
});

describe("auth-error banner", () => {
  test("subscribes to relay:auth-error event on mount", () => {
    expect(source).toContain("platform.events.on('relay:auth-error'");
  });

  test("banner section is gated on authError being non-null", () => {
    expect(source).toContain('v-if="authError"');
    expect(source).toContain("auth-error-banner");
  });

  test("banner references auth_invalid_token reason string", () => {
    expect(source).toContain("auth_invalid_token");
  });

  test("banner references auth_user_disabled reason string", () => {
    expect(source).toContain("auth_user_disabled");
  });

  test("banner has an Open settings action", () => {
    expect(source).toContain("app.openSettings");
    expect(source).toContain("openSettingsRelay");
  });

  test("SettingsDialog receives initial-tab prop for relay navigation", () => {
    expect(source).toContain(":initial-tab=");
    expect(source).toContain("settingsInitialTab");
  });

  test("SettingsDialog supports initialTab prop", () => {
    expect(settingsSource).toContain("initialTab");
  });
});

describe("startup fatal error", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    __setPlatformForTests(createFakePlatform());
  });

  afterEach(() => {
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
  });

  it("renders a startup failure panel and stops before opening the local endpoint", async () => {
    const getEndpoint = vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" });
    __setBindingsForTest({
      GetStartupError: vi.fn().mockResolvedValue({
        fatal: true,
        message: "start relay host: open userstore",
        log_path: "/tmp/atterm/desktop.log",
      }),
      GetEndpoint: getEndpoint,
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(10),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: true,
          TaskSidebar: true,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
        },
      },
    });
    await flushPromises();

    expect(wrapper.find('[data-testid="startup-fatal"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("start relay host: open userstore");
    expect(wrapper.text()).toContain("/tmp/atterm/desktop.log");
    expect(getEndpoint).not.toHaveBeenCalled();
  });
});

describe("quit confirmation", () => {
  test("registers the before-close listener and imports confirmQuit", () => {
    expect(source).toContain("platform.events.on('before-close'");
    expect(source).toContain("confirmQuit");
    expect(source).toContain("ConfirmQuitDialog");
  });

  test("renders ConfirmQuitDialog wired to existing session counts", () => {
    expect(source).toContain("<ConfirmQuitDialog");
    expect(source).toContain(':local-count="localSessionCount"');
    expect(source).toContain(':remote-count="remoteSessionCount"');
    expect(source).toContain('@confirm="onConfirmQuit"');
    expect(source).toContain('@cancel="onCancelQuit"');
  });

  test("gates the dialog: zero counts call confirmQuit, otherwise open dialog", () => {
    expect(source).toMatch(/localSessionCount\.value\s*===\s*0[^\n]*remoteSessionCount\.value\s*===\s*0/);
    expect(source).toContain("quitDialogOpen.value = true");
  });
});

describe("sidebar close confirmation", () => {
  test("routes sidebar closes through a confirmation request", () => {
    expect(source).toContain("ConfirmCloseSessionDialog");
    expect(source).toContain('import { useCloseSessionConfirm } from "./composables/useCloseSessionConfirm"');
    expect(source).toMatch(/=\s*useCloseSessionConfirm\(\{/);
    expect(source).toContain("pendingCloseSessions");
    expect(source).toContain("shouldConfirmCloseSession");
    expect(source).toContain("confirmCloseSession");
    expect(source).toMatch(/function\s+requestCloseSession\s*\(/);
    expect(source).toContain('@close="requestCloseSession"');
    expect(source).toContain("<ConfirmCloseSessionDialog");
    expect(source).toContain(':is-ai="pendingCloseIsAi"');
    expect(source).toContain(':is-running="pendingCloseIsRunning"');
  });

  test("confirms AI sessions and running sessions before closing", () => {
    // The AI / running-task predicate + open-dialog state now live in the
    // useCloseSessionConfirm composable; App.vue only wires the onSidebarClose
    // follow-up thunk.
    expect(closeConfirmSource).toMatch(/s\.type\s*===\s*["']ai["']/);
    expect(closeConfirmSource).toMatch(/s\.task_state\s*===\s*["']running["']/);
    expect(closeConfirmSource).toMatch(/pendingCloseSession\.value\s*=/);
    expect(source).toMatch(/onSidebarClose\(s\)/);
  });

  test("does not confirm remote session closes", () => {
    // Composable holds the "already open as remote pane → skip prompt" check;
    // App.vue's tab-close path still filters risky candidates by !pane.remote.
    expect(closeConfirmSource).toMatch(/shouldConfirmCloseSession[\s\S]*?!isOpenRemoteSession\(s\.session_id\)[\s\S]*?isCloseRiskySession\(s\)/);
    expect(source).toMatch(/riskyCloseCandidatesForPanes[\s\S]*?filter[\s\S]*?!pane\.remote/);
  });

  test("tab and pane close UI also route through close confirmation", () => {
    expect(source).toMatch(/function\s+requestCloseTab\s*\(/);
    expect(source).toMatch(/function\s+requestClosePane\s*\(/);
    expect(source).toContain('@close="requestCloseTab"');
    expect(source).toContain('@close-pane="(idx) => requestClosePane(t, idx)"');
    expect(source).toContain("requestClosePane(t, t.activePaneIdx)");
  });
});

describe("merged title bar", () => {
  test("uses TitleBar component instead of inline topbar markup", () => {
    expect(source).toContain("<TitleBar");
    expect(source).toContain('import TitleBar from "./components/TitleBar.vue"');
    expect(source).not.toContain('class="topbar"');
    expect(source).not.toContain('class="brand"');
  });

  test("passes status, errorMsg, sessionCount, remoteEndpoint props to TitleBar and updateBadge to TabBar", () => {
    expect(source).toContain(':status="status"');
    expect(source).toContain(':error-msg="errorMsg"');
    expect(source).toContain(':session-count="sessionCount"');
    expect(source).toContain(':remote-endpoint="remoteEndpoint"');
    expect(source).toContain(':update-badge="updateBadge"');
    // The removed titlebar remote-shortcut and its wiring must NOT reappear.
    expect(source).not.toContain(':available-remote-count=');
    expect(source).not.toContain('@open-remote=');
  });

  test("wires open-settings event", () => {
    expect(source).toContain('@open-settings="showSettings = true"');
  });

  test("sessionCount reflects the sidebar total, not just tab-attached sessions", () => {
    // Was: allUsedSessionIds.value.size (tab-attached only, undercount).
    // Now: sessions.all — matches what the user tallies from the host
    // group headers in the sidebar.
    expect(source).toMatch(/const\s+sessionCount\s*=\s*computed\(\(\)\s*=>\s*sessions\.all\.value\.length\)/);
  });

  test("titlebar remote-shortcut helper is gone (button removed; sidebar host groups are the entry point)", () => {
    expect(source).not.toContain("function openRemoteFromTitleBar");
    expect(source).not.toContain("setSidebarCollapsedAndPersist(false)");
  });
});

describe("TitleBar caps gate", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    __setPlatformForTests(createFakePlatform())
  })

  afterEach(() => {
    __setPlatformForTests(null)
  })

  it('renders TitleBar by default (caps.windowControls=true)', async () => {
    const w = mount(App)
    await flushPromises()
    expect(w.find('[data-testid="titlebar-root"]').exists()).toBe(true)
  })

  it('hides TitleBar when caps.windowControls is false', async () => {
    const platform = createFakePlatform()
    platform.caps = { ...platform.caps, windowControls: false }
    __setPlatformForTests(platform)
    const w = mount(App)
    await flushPromises()
    expect(w.find('[data-testid="titlebar-root"]').exists()).toBe(false)
  })
})

describe("settings button stays reachable when caps.windowControls is false (web/mobile)", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    __setPlatformForTests(null)
  })

  it('opens SettingsDialog via the TabBar settings button even with no TitleBar', async () => {
    const platform = createFakePlatform()
    platform.caps = { ...platform.caps, windowControls: false }
    __setPlatformForTests(platform)
    const w = mount(App)
    await flushPromises()

    // TitleBar (and its old settings button) is gone under this cap set.
    expect(w.find('[data-testid="titlebar-root"]').exists()).toBe(false)
    expect(w.find('.settings-dialog').exists()).toBe(false)

    const settingsBtn = w.get('[data-test="tabbar-settings"]')
    await settingsBtn.trigger("click")
    await flushPromises()

    expect(w.find('.settings-dialog').exists()).toBe(true)
  })
})

describe("local shell entrypoint caps gate", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    __setPlatformForTests(createFakePlatform())
  })

  afterEach(() => {
    __setPlatformForTests(null)
  })

  it('shows the new-local-shell button by default (caps.localPty=true)', async () => {
    const w = mount(App)
    await flushPromises()
    expect(w.find('[data-test="new-local-shell"]').exists()).toBe(true)
  })

  it('hides the new-local-shell button when caps.localPty is false', async () => {
    const platform = createFakePlatform()
    platform.caps = { ...platform.caps, localPty: false }
    __setPlatformForTests(platform)
    const w = mount(App)
    await flushPromises()
    expect(w.find('[data-test="new-local-shell"]').exists()).toBe(false)
  })
})

describe("remote tab session retention", () => {
  class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeWebSocket.CONNECTING;
    binaryType = "";
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(public url: string) {
      FakeWebSocket.instances.push(this);
    }

    send() {}
    close() {
      this.readyState = FakeWebSocket.CONNECTING;
      this.onclose?.();
    }

    emitSessions(sessions: SessionInfo[]) {
      const bytes = encodeFrame(TYPE.LIST_RESP, NIL_SID, encodeText(JSON.stringify(sessions)));
      this.onmessage?.({ data: bytes.buffer } as MessageEvent);
    }
  }

  const remoteSession: SessionInfo = {
    id: "remote-1",
    command: "claude",
    cwd: "/tmp",
    title: "claude",
    cols: 120,
    rows: 40,
    started_at: 1,
    host_id: "host-remote",
    host: "remote-host",
    user: "attson",
  };

  let listRemoteSessionsMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setActivePinia(createPinia());
    __setPlatformForTests(createFakePlatform());
    // Remote list now arrives through the Go backend (App.ListRemoteSessions)
    // — a JSON string of SessionInfo[] — rather than a webview WebSocket.
    listRemoteSessionsMock = vi.fn().mockResolvedValue(JSON.stringify([]));
    __setBindingsForTest({
      ListRemoteSessions: listRemoteSessionsMock,
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote",
        token: "token",
        session_expires_at: 0,
        allow_insecure_relay: false,
        remote_permission: "full",
        connected: true,
      }),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: vi.fn().mockResolvedValue({ session_id: "local-1" }),
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: true,
        saved_at_unix: 0,
        tabs: [],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
  });

  it("keeps an opened remote pane attached when a transient list snapshot omits it", async () => {
    // The remote list arrives via the Go-backed poll (2s interval). Drive it
    // with real timers and a controllable snapshot rather than fake timers,
    // which deadlock @vue/test-utils' setTimeout-based flushPromises.
    let remoteSnapshot = JSON.stringify([remoteSession]);
    listRemoteSessionsMock.mockImplementation(() => Promise.resolve(remoteSnapshot));

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: true,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: {
            template: `<button data-testid="open-remote" @click="$emit('open', { session_id: 'remote-1' })">open</button>`,
          },
          PaneGrid: {
            props: ["tab"],
            template: `
              <div data-testid="pane-grid">
                <div
                  v-for="pane in tab.panes"
                  :key="pane.sessionId || 'empty'"
                  :data-testid="pane.sessionId ? 'pane-session' : 'pane-empty'"
                  :data-session-id="pane.sessionId || ''"
                >{{ pane.sessionId || 'empty' }}</div>
              </div>
            `,
          },
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    const visiblePaneSessionId = () => {
      const pane = wrapper.findAll('[data-testid="pane-session"]').find((p) => p.isVisible());
      return pane?.attributes("data-session-id");
    };

    // The remote list is delivered by polling App.ListRemoteSessions; the
    // first snapshot (from the immediate poll on connect) lists remote-1.
    expect(listRemoteSessionsMock).toHaveBeenCalled();

    await wrapper.get('[data-testid="open-remote"]').trigger("click");
    await flushPromises();
    expect(visiblePaneSessionId()).toBe("remote-1");

    // A later poll whose snapshot omits remote-1 must NOT tear down the
    // already-open pane (sweepMissingSessions skips remote panes).
    remoteSnapshot = JSON.stringify([]);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await flushPromises();

    expect(visiblePaneSessionId()).toBe("remote-1");
    expect(wrapper.find('[data-testid="pane-empty"]').exists()).toBe(false);
  }, 10000);

  test("successful remote polls prune stale single-pane remote tabs after a grace window", () => {
    expect(source).toContain("REMOTE_STALE_TAB_GRACE_MS = 60_000");
    expect(source).toContain("remoteMissingSince");
    expect(source).toContain("pruneStaleRemoteTabs({");
    expect(source).toContain("remoteSessions: remoteList.value");
    expect(source).toContain("tabs.value = pruned.tabs");
    expect(source).toContain("pruned.removedTabIds.includes(currentTabId.value)");
    expect(source).toContain('location.hash = ""');
  });

  test("successful Peer polls share the remote-tab stale grace behavior", () => {
    const peerPoll = source.match(/async function pollPeerSessions\(\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(peerPoll).toContain("refreshVisibleRemoteSessions()");
    expect(peerPoll).toContain("pruneMissingRemoteTabs()");
  });

  test("sweep auto-closes a tab whose local/SSH session exited, leaving no live session", () => {
    // A terminal (local shell or adopted SSH session, both remote:false) that
    // exits gets its pane nulled by sweepMissingSessions. If the tab then holds
    // no live session in any pane, the whole tab is closed rather than left as
    // an "[empty pane]" placeholder. Decision logic lives in the pure
    // tabsToAutoCloseOnExit helper (unit-tested separately).
    expect(source).toContain("clearedTabIds");
    expect(source).toContain("if (clearedHere) clearedTabIds.push(t.id)");
    expect(source).toContain("tabsToAutoCloseOnExit(tabs.value, localIds, clearedTabIds)");
    expect(source).toContain("closeTab(tabId)");
  });
});

describe("App window title follows active AI session", () => {
  test("source declares a watcher that reads activeSession.type/title", () => {
    // Watcher must observe BOTH .type and .title so the title rewires when
    // the AI tool emits OSC 0/1/2 mid-session, not just on tab switch.
    expect(source).toContain("activeSession");
    expect(source).toMatch(/windowSetTitle\?/);
    expect(source).toMatch(/['"]AT Term['"]/);
    expect(source).toContain("'ai'");
  });

  test("source uses AT Term fallback for non-AI or empty-title cases", () => {
    // The fallback string must appear adjacent to the watcher logic so
    // shell tabs and AI-tabs-without-title both restore the default title.
    const body = source.match(/watch\([\s\S]*?windowSetTitle[\s\S]*?\)/)?.[0] ?? "";
    expect(body).toContain("'ai'");
    expect(body).toMatch(/['"]AT Term['"]/);
  });

  test("watcher initial call resolves to AT Term in the fake platform", async () => {
    setActivePinia(createPinia());
    const platform = createFakePlatform();
    const setTitle = platform.system.windowSetTitle as ReturnType<typeof vi.fn>;
    setTitle.mockClear();
    __setPlatformForTests(platform);
    try {
      mount(App, {
        global: {
          stubs: { TitleBar: true, TabBar: true, PluginHost: true, TranslatePanelHost: true, ShortcutHints: true, TaskSidebar: true, PaneGrid: true },
        },
      });
      await flushPromises();
      // No tabs yet → fallback to AT Term via immediate: true.
      expect(setTitle).toHaveBeenCalledWith("AT Term");
    } finally {
      __setPlatformForTests(null);
    }
  });
});

describe("recovery pin migration integration", () => {
  // Integration coverage for executeRestore's pin-migration slice: drives the
  // real useSessionPins module (not mocked) through a real recovery restore,
  // unlike useSessionPins.test.ts (which exercises rename/flushNow directly
  // with synthetic ids) or recoveryRestore.test.ts (which never touches
  // pins). This is the one path that proves the two wire together correctly.
  class NoopWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = NoopWebSocket.CONNECTING;
    binaryType = "";
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string) {}
    send() {}
    close() {}
  }

  let platform: ReturnType<typeof createFakePlatform>;
  beforeEach(() => {
    setActivePinia(createPinia());
    platform = createFakePlatform();
    __setPlatformForTests(platform);
    __resetPinsForTests();
    vi.stubGlobal("WebSocket", NoopWebSocket);
  });

  afterEach(() => {
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
    __resetPinsForTests();
    vi.unstubAllGlobals();
  });

  it("renames a pinned local session's id across executeRestore's respawn", async () => {
    const setPinned = vi.fn().mockResolvedValue(undefined);
    platform.sessions.getPins = vi.fn().mockResolvedValue(["old-sid"]);
    platform.sessions.setPins = setPinned;
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: vi.fn().mockResolvedValue({ session_id: "new-sid" }),
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: false,
        saved_at_unix: 0,
        active_tab_id: "t1",
        tabs: [
          {
            id: "t1",
            layout: "single",
            active_pane_idx: 0,
            col_ratio: 0.5,
            row_ratio: 0.5,
            panes: [{ slot: 0, remote: false, session_id: "old-sid", shell: "/bin/zsh", last_cwd: "/tmp" }],
          },
        ],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: true,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          PaneGrid: true,
          RecoveryDialog: {
            props: ["snapshot"],
            template: `<button data-testid="btn-restore-all" @click="$emit('restore', snapshot.tabs)">restore</button>`,
          },
        },
      },
    });
    // setupMeasureProbe() (called from boot()) resolves off a real
    // requestAnimationFrame — a bare flushPromises() only drains microtasks,
    // so without this the RecoveryDialog stub never appears in time. Matches
    // the "remote tab session retention" describe block above.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    await wrapper.get('[data-testid="btn-restore-all"]').trigger("click");
    await flushPromises();

    expect(setPinned).toHaveBeenCalled();
    const persisted = setPinned.mock.calls[setPinned.mock.calls.length - 1][0];
    expect(persisted).toContain("new-sid");
    expect(persisted).not.toContain("old-sid");
  });
});

describe("local-shell paths gated on caps.localPty (recovery + boot auto-start)", () => {
  // Covers the two non-UI callers of newSession that Task 3.1's TabBar "+"
  // gate doesn't reach: executeRestore's local-fork branch, and the
  // boot-time auto-start fallback (App.vue's onMounted, no-recovery path).
  // Both must no-op instead of forking a local shell when the platform has
  // no local PTY (the future web build — Phase 4).
  class NoopWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = NoopWebSocket.CONNECTING;
    binaryType = "";
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string) {}
    send() {}
    close() {}
  }

  let platform: ReturnType<typeof createFakePlatform>;
  beforeEach(() => {
    setActivePinia(createPinia());
    platform = createFakePlatform();
    __setPlatformForTests(platform);
    vi.stubGlobal("WebSocket", NoopWebSocket);
  });

  afterEach(() => {
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
    vi.unstubAllGlobals();
  });

  it("recovery skips local-fork panes when caps.localPty=false", async () => {
    platform.caps = { ...platform.caps, localPty: false };
    const newSessionMock = vi.fn().mockResolvedValue({ session_id: "new-sid" });
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: newSessionMock,
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: false,
        saved_at_unix: 0,
        active_tab_id: "t1",
        tabs: [
          {
            id: "t1",
            layout: "single",
            active_pane_idx: 0,
            col_ratio: 0.5,
            row_ratio: 0.5,
            panes: [{ slot: 0, remote: false, session_id: "old-sid", shell: "/bin/zsh", last_cwd: "/tmp" }],
          },
        ],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: true,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          RecoveryDialog: {
            props: ["snapshot"],
            template: `<button data-testid="btn-restore-all" @click="$emit('restore', snapshot.tabs)">restore</button>`,
          },
          PaneGrid: {
            props: ["tab"],
            template: `
              <div data-testid="pane-grid">
                <div
                  v-for="pane in tab.panes"
                  :key="pane.sessionId || 'empty'"
                  :data-testid="pane.sessionId ? 'pane-session' : 'pane-empty'"
                >{{ pane.sessionId || 'empty' }}</div>
              </div>
            `,
          },
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    await wrapper.get('[data-testid="btn-restore-all"]').trigger("click");
    await flushPromises();

    expect(newSessionMock).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="pane-empty"]').exists()).toBe(true);
  });

  it("boot auto-start is skipped when caps.localPty=false (no recovery snapshot)", async () => {
    platform.caps = { ...platform.caps, localPty: false };
    const newSessionMock = vi.fn().mockResolvedValue({ session_id: "new-sid" });
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: newSessionMock,
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      // No recovery snapshot — this is the boot path that used to fall
      // straight through to startNewTab().
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: true,
        saved_at_unix: 0,
        tabs: [],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: {
            props: ["tabs"],
            template: `<div data-testid="tabbar-stub" :data-tab-count="tabs.length"></div>`,
          },
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          PaneGrid: true,
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    expect(newSessionMock).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="tabbar-stub"]').attributes("data-tab-count")).toBe("0");
    expect(wrapper.text()).toContain("waiting for session selection...");
    expect(wrapper.text()).not.toContain("starting first session...");
    expect(zhCNSource).toContain('waitingForSessionSelection: "等待会话选择..."');
  });

  it("recovery discard does not spawn a local shell when caps.localPty=false", async () => {
    platform.caps = { ...platform.caps, localPty: false };
    const newSessionMock = vi.fn().mockResolvedValue({ session_id: "new-sid" });
    const discardMock = vi.fn().mockResolvedValue(undefined);
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: newSessionMock,
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: false,
        saved_at_unix: 0,
        active_tab_id: "t1",
        tabs: [
          {
            id: "t1",
            layout: "single",
            active_pane_idx: 0,
            col_ratio: 0.5,
            row_ratio: 0.5,
            panes: [{ slot: 0, remote: false, session_id: "old-sid", shell: "/bin/zsh", last_cwd: "/tmp" }],
          },
        ],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: discardMock,
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: {
            props: ["tabs"],
            template: `<div data-testid="tabbar-stub" :data-tab-count="tabs.length"></div>`,
          },
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          RecoveryDialog: {
            props: ["snapshot"],
            template: `<button data-testid="btn-discard" @click="$emit('discard')">discard</button>`,
          },
          PaneGrid: true,
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    await wrapper.get('[data-testid="btn-discard"]').trigger("click");
    await flushPromises();

    expect(discardMock).toHaveBeenCalled();
    expect(newSessionMock).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="tabbar-stub"]').attributes("data-tab-count")).toBe("0");
  });

  it("keyboard onNewTab shortcut is a no-op when caps.localPty=false", async () => {
    platform.caps = { ...platform.caps, localPty: false };
    const newSessionMock = vi.fn().mockResolvedValue({ session_id: "new-sid" });
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "ws://remote", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: newSessionMock,
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: true,
        saved_at_unix: 0,
        tabs: [],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: {
            props: ["tabs"],
            template: `<div data-testid="tabbar-stub" :data-tab-count="tabs.length"></div>`,
          },
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          PaneGrid: true,
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();
    // Boot auto-start already skipped (Task 3.2); reset the mock so this
    // test only observes the keyboard shortcut's own behavior.
    newSessionMock.mockClear();

    // Mirror useTerminalShortcuts' own platform detection (Meta on mac,
    // Control elsewhere) so the synthetic event matches whichever modifier
    // this test run resolves to — setting both would trip its
    // wrong-modifier rejection.
    const isMac = navigator.platform?.toLowerCase().includes("mac") ?? false;
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "t",
        code: "KeyT",
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
        cancelable: true,
      }),
    );
    await flushPromises();

    expect(newSessionMock).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="tabbar-stub"]').attributes("data-tab-count")).toBe("0");
  });
});

describe("split new pane cwd inheritance", () => {
  class FakeLocalListWebSocket {
    static instances: FakeLocalListWebSocket[] = [];
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeLocalListWebSocket.CONNECTING;
    binaryType = "";
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(public url: string) {
      FakeLocalListWebSocket.instances.push(this);
    }

    send() {}
    close() {
      this.readyState = FakeLocalListWebSocket.CONNECTING;
      this.onclose?.();
    }

    emitSessions(sessions: SessionInfo[]) {
      const bytes = encodeFrame(TYPE.LIST_RESP, NIL_SID, encodeText(JSON.stringify(sessions)));
      this.onmessage?.({ data: bytes.buffer } as MessageEvent);
    }
  }

  beforeEach(() => {
    setActivePinia(createPinia());
    __setPlatformForTests(createFakePlatform());
    FakeLocalListWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeLocalListWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
  });

  async function mountAppWithActiveLocalCwd(
    newSessionMock = vi.fn()
      .mockResolvedValueOnce({ session_id: "local-1" })
      .mockResolvedValueOnce({ session_id: "local-2" }),
    tabBarStub: any = true,
    paneGridStub: any = true,
    overrides: { bindings?: Record<string, unknown>; stubs?: Record<string, unknown> } = {},
  ) {
    __setBindingsForTest({
      GetTaskSidebarCollapsed: vi.fn().mockResolvedValue(false),
      GetEndpoint: vi.fn().mockResolvedValue({ url: "ws://local", session_token: "" }),
      GetHostInfo: vi.fn().mockResolvedValue({ host_id: "local-host", host: "local", user: "attson" }),
      GetRelayConfig: vi.fn().mockResolvedValue({
        url: "", token: "", session_expires_at: 0,
        allow_insecure_relay: false, remote_permission: "full", connected: false,
      }),
      ListRemoteSessions: vi.fn().mockResolvedValue(JSON.stringify([])),
      GetTerminalTheme: vi.fn().mockResolvedValue("classic"),
      GetShortcutBindings: vi.fn().mockResolvedValue({}),
      GetTerminalFontHead: vi.fn().mockResolvedValue(""),
      GetTerminalFontSize: vi.fn().mockResolvedValue(13),
      GetTerminalLineHeight: vi.fn().mockResolvedValue(1.0),
      GetTerminalCursorStyle: vi.fn().mockResolvedValue("block"),
      GetTerminalCursorBlink: vi.fn().mockResolvedValue(true),
      GetTerminalScrollback: vi.fn().mockResolvedValue(5000),
      GetCommandNotifyThresholdSeconds: vi.fn().mockResolvedValue(0),
      ListShells: vi.fn().mockResolvedValue(["/bin/zsh"]),
      NewSession: newSessionMock,
      CloseSession: vi.fn().mockResolvedValue(undefined),
      GetUpdateState: vi.fn().mockResolvedValue({ available: false, ready: false }),
      GetAutoCheckUpdates: vi.fn().mockResolvedValue(false),
      CheckUpdate: vi.fn().mockResolvedValue(undefined),
      ConfirmQuit: vi.fn().mockResolvedValue(undefined),
      MarkSessionsSeen: vi.fn().mockResolvedValue(undefined),
      LoadRecoverySnapshot: vi.fn().mockResolvedValue({
        version: 1,
        host_id: "",
        clean_shutdown: true,
        saved_at_unix: 0,
        tabs: [],
      }),
      SaveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      DiscardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
      GetRecoveryDialogEnabled: vi.fn().mockResolvedValue(true),
      ...overrides.bindings,
    } as any);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: tabBarStub,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          PaneGrid: paneGridStub,
          ...overrides.stubs,
        },
      },
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flushPromises();

    FakeLocalListWebSocket.instances[0].emitSessions([{
      id: "local-1",
      command: "/bin/zsh",
      cwd: "/work/repo",
      title: "repo",
      cols: 80,
      rows: 24,
      started_at: 1,
      host_id: "local-host",
      host: "local",
      user: "attson",
    }]);
    await flushPromises();
    newSessionMock.mockClear();
    return { newSessionMock, wrapper };
  }

  const sshTabBarStub = {
    props: ["tabs"],
    emits: ["new-ssh", "close"],
    template: `
      <div data-testid="ssh-tabbar" :data-tab-count="tabs.length">
        <button data-testid="open-ssh-hosts" @click="$emit('new-ssh')">ssh</button>
        <button data-testid="close-last-tab" @click="$emit('close', tabs[tabs.length - 1]?.id)">close</button>
      </div>
    `,
  };

  const sshPaneGridStub = {
    props: ["tab", "sshConnectionFor"],
    emits: ["ssh-accept", "drop-session"],
    computed: {
      pendingState(): any {
        const attemptId = (this as any).tab.panes[0]?.pendingSSH?.attemptId;
        return attemptId ? (this as any).sshConnectionFor(attemptId) : null;
      },
    },
    template: `
      <div
        data-testid="ssh-pane-grid"
        :data-pending="tab.panes[0]?.pendingSSH?.label || ''"
        :data-phase="pendingState?.phase || ''"
        :data-session="tab.panes[0]?.sessionId || ''"
      >
        <button
          v-if="tab.panes[0]?.pendingSSH"
          data-testid="accept-ssh-host-key"
          @click="$emit('ssh-accept', tab.panes[0].pendingSSH.attemptId)"
        >accept</button>
        <button
          v-if="tab.panes[0]?.pendingSSH"
          data-testid="drop-session-on-pending"
          @click="$emit('drop-session', { paneIdx: 0, sessionId: 'sidebar-session' })"
        >drop</button>
      </div>
    `,
  };

  const sshHostsStub = {
    emits: ["connect"],
    template: `
      <button
        data-testid="connect-saved-ssh"
        @click="$emit('connect', { hostId: 'host-1', label: 'aws', targetHopName: 'aws', endpoint: '18.143.159.128:22' })"
      >connect</button>
    `,
  };

  it("opens a pending SSH tab immediately and replaces that same tab after exact-pair TOFU", async () => {
    const first = deferred<{ session_id: string }>();
    const second = deferred<{ session_id: string }>();
    const connectSaved = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { wrapper } = await mountAppWithActiveLocalCwd(undefined, sshTabBarStub, sshPaneGridStub, {
      bindings: { NewSshSessionByID: connectSaved },
      stubs: { SshHostsPanel: sshHostsStub },
    });

    await wrapper.get('[data-testid="open-ssh-hosts"]').trigger("click");
    await wrapper.get('[data-testid="connect-saved-ssh"]').trigger("click");

    expect(connectSaved).toHaveBeenCalledWith("host-1", { host: "", fingerprint: "" });
    expect(wrapper.get('[data-testid="ssh-tabbar"]').attributes("data-tab-count")).toBe("2");
    const pendingGrid = wrapper.findAll('[data-testid="ssh-pane-grid"]')
      .find((grid) => grid.attributes("data-pending") === "aws");
    expect(pendingGrid?.attributes("data-session")).toBe("");

    first.reject({ Host: "[18.143.159.128]:22", Fingerprint: "SHA256:literal", HopIndex: 0, HopName: "" });
    await flushPromises();
    expect(pendingGrid?.attributes("data-phase")).toBe("confirm-host-key");
    await pendingGrid!.get('[data-testid="accept-ssh-host-key"]').trigger("click");
    expect(connectSaved).toHaveBeenLastCalledWith("host-1", {
      host: "[18.143.159.128]:22",
      fingerprint: "SHA256:literal",
    });

    second.resolve({ session_id: "ssh-session-1" });
    await flushPromises();
    expect(wrapper.get('[data-testid="ssh-tabbar"]').attributes("data-tab-count")).toBe("2");
    expect(pendingGrid?.attributes("data-pending")).toBe("");
    expect(pendingGrid?.attributes("data-session")).toBe("ssh-session-1");
  });

  it("closes a successful SSH session that arrives after its pending tab was removed", async () => {
    const attempt = deferred<{ session_id: string }>();
    const connectSaved = vi.fn().mockReturnValue(attempt.promise);
    const closeSession = vi.fn()
      .mockRejectedValueOnce(new Error("temporary close failure"))
      .mockResolvedValueOnce(undefined);
    const { wrapper } = await mountAppWithActiveLocalCwd(undefined, sshTabBarStub, sshPaneGridStub, {
      bindings: { NewSshSessionByID: connectSaved, CloseSession: closeSession },
      stubs: { SshHostsPanel: sshHostsStub },
    });

    await wrapper.get('[data-testid="open-ssh-hosts"]').trigger("click");
    await wrapper.get('[data-testid="connect-saved-ssh"]').trigger("click");
    expect(wrapper.get('[data-testid="ssh-tabbar"]').attributes("data-tab-count")).toBe("2");
    await wrapper.get('[data-testid="close-last-tab"]').trigger("click");
    expect(wrapper.get('[data-testid="ssh-tabbar"]').attributes("data-tab-count")).toBe("1");

    attempt.resolve({ session_id: "late-ssh-session" });
    await flushPromises();
    expect(closeSession).toHaveBeenCalledTimes(2);
    expect(closeSession).toHaveBeenNthCalledWith(1, "late-ssh-session");
    expect(closeSession).toHaveBeenNthCalledWith(2, "late-ssh-session");
    expect(wrapper.findAll('[data-testid="ssh-pane-grid"]')
      .some((grid) => grid.attributes("data-session") === "late-ssh-session")).toBe(false);
  });

  it("treats a pending SSH pane as occupied when a sidebar session is dropped onto it", async () => {
    const attempt = deferred<{ session_id: string }>();
    const connectSaved = vi.fn().mockReturnValue(attempt.promise);
    const { wrapper } = await mountAppWithActiveLocalCwd(undefined, sshTabBarStub, sshPaneGridStub, {
      bindings: { NewSshSessionByID: connectSaved },
      stubs: { SshHostsPanel: sshHostsStub },
    });

    await wrapper.get('[data-testid="open-ssh-hosts"]').trigger("click");
    await wrapper.get('[data-testid="connect-saved-ssh"]').trigger("click");
    const pendingGrid = wrapper.findAll('[data-testid="ssh-pane-grid"]')
      .find((grid) => grid.attributes("data-pending") === "aws");
    await pendingGrid!.get('[data-testid="drop-session-on-pending"]').trigger("click");

    expect(pendingGrid?.attributes("data-pending")).toBe("aws");
    attempt.resolve({ session_id: "ssh-session-after-drop" });
    await flushPromises();
    expect(pendingGrid?.attributes("data-session")).toBe("ssh-session-after-drop");
  });

  function dispatchModKey(key: string, code: string, extra: KeyboardEventInit = {}) {
    const isMac = navigator.platform?.toLowerCase().includes("mac") ?? false;
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code,
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    );
  }

  it("Ctrl+N starts the new local pane in the active local pane cwd", async () => {
    const { newSessionMock } = await mountAppWithActiveLocalCwd();

    dispatchModKey("n", "KeyN");
    await flushPromises();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    expect(newSessionMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/work/repo" }));
    const request = newSessionMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty("profile_id");
  });

  it("Ctrl+N fills the empty right pane in a vertical split instead of expanding to grid2x2", async () => {
    const newSessionMock = vi.fn()
      .mockResolvedValueOnce({ session_id: "local-1" })
      .mockResolvedValueOnce({ session_id: "local-2" })
      .mockResolvedValueOnce({ session_id: "local-3" });
    const paneGridStub = {
      props: ["tab"],
      emits: ["set-active-pane"],
      template: `
        <div
          data-testid="pane-grid"
          :data-layout="tab.layout"
          :data-active-pane="tab.activePaneIdx"
          :data-panes="tab.panes.map((p) => p.sessionId ?? 'empty').join(',')"
        >
          <button data-testid="focus-left" @click="$emit('set-active-pane', 0)">left</button>
        </div>
      `,
    };
    const { wrapper } = await mountAppWithActiveLocalCwd(newSessionMock, true, paneGridStub);

    // 1. Split single -> vertical [local-1, local-2].
    dispatchModKey("n", "KeyN");
    await flushPromises();
    const grid = wrapper.get('[data-testid="pane-grid"]');
    expect(grid.attributes("data-layout")).toBe("vertical");
    expect(grid.attributes("data-panes")).toBe("local-1,local-2");

    // 2. Confirm both sessions on LIST_RESP, then have local-2 exit so right pane becomes empty.
    const local1Info = {
      id: "local-1",
      command: "/bin/zsh",
      cwd: "/work/repo",
      title: "repo",
      cols: 80,
      rows: 24,
      started_at: 1,
      host_id: "local-host",
      host: "local",
      user: "attson",
    };
    const local2Info = { ...local1Info, id: "local-2" };
    FakeLocalListWebSocket.instances[0].emitSessions([local1Info, local2Info]);
    await flushPromises();
    FakeLocalListWebSocket.instances[0].emitSessions([local1Info]);
    await flushPromises();

    // Focus back on left pane (matches screenshot: left pane active, right pane empty).
    await wrapper.get('[data-testid="focus-left"]').trigger("click");
    await flushPromises();
    expect(grid.attributes("data-layout")).toBe("vertical");
    expect(grid.attributes("data-active-pane")).toBe("0");
    expect(grid.attributes("data-panes")).toBe("local-1,empty");

    // 3. Press Ctrl+N: must fill the empty right pane and stay vertical.
    newSessionMock.mockClear();
    dispatchModKey("n", "KeyN");
    await flushPromises();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    expect(newSessionMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/work/repo" }));
    expect(grid.attributes("data-layout")).toBe("vertical");
    expect(grid.attributes("data-active-pane")).toBe("1");
    expect(grid.attributes("data-panes")).toBe("local-1,local-3");
  });

  it("Ctrl+Shift+N starts the new horizontal local pane in the active local pane cwd", async () => {
    const { newSessionMock } = await mountAppWithActiveLocalCwd();

    dispatchModKey("N", "KeyN", { shiftKey: true });
    await flushPromises();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    expect(newSessionMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/work/repo" }));
    const request = newSessionMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty("profile_id");
  });

  it("Ctrl+T starts the new tab in the active local pane cwd", async () => {
    const newSessionMock = vi.fn()
      .mockResolvedValueOnce({ session_id: "local-1" })
      .mockResolvedValueOnce({ session_id: "local-2" });
    await mountAppWithActiveLocalCwd(newSessionMock);

    dispatchModKey("t", "KeyT");
    await flushPromises();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    expect(newSessionMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/work/repo" }));
    const request = newSessionMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty("profile_id");
  });

  it("manual new-tab action starts the new tab in the active local pane cwd", async () => {
    const newSessionMock = vi.fn()
      .mockResolvedValueOnce({ session_id: "local-1" })
      .mockResolvedValueOnce({ session_id: "local-2" });
    const { wrapper } = await mountAppWithActiveLocalCwd(newSessionMock, {
      template: `<button data-testid="new-tab" @click="$emit('new')">new</button>`,
    });

    await wrapper.get('[data-testid="new-tab"]').trigger("click");
    await flushPromises();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    expect(newSessionMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/work/repo" }));
    const request = newSessionMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty("profile_id");
  });
});

describe("admin view (main-area swap)", () => {
  // Minimal TabBar stub: reflects isAdmin/adminOpen props back onto a
  // data-test button (so a test can assert App wired them through) and
  // exposes two triggers — toggle-admin (mirrors the real admin button) and
  // activate (mirrors clicking a session tab, i.e. gotoTab).
  const tabBarStub = {
    props: ["isAdmin", "adminOpen", "sftpAvailable", "sftpOpen"],
    template: `
      <div>
        <button v-if="isAdmin" data-testid="toggle-admin" :class="{ active: adminOpen }" @click="$emit('toggle-admin')">admin</button>
        <button v-if="sftpAvailable" data-testid="toggle-sftp" :class="{ active: sftpOpen }" @click="$emit('toggle-sftp')">sftp</button>
        <button data-testid="activate-session-tab" @click="$emit('activate', 'tab-1')">tab</button>
      </div>
    `,
  };

  function mountAdminApp() {
    return mount(App, {
      props: {
        sftpWorkspace: markRaw(defineComponent({
          props: { active: Boolean },
          emits: ["edit-host"],
          template: `<div data-testid="sftp-workspace-stub" :data-active="active"><button data-testid="sftp-edit-host" @click="$emit('edit-host', 'host-2')">edit</button></div>`,
        })),
      },
      global: {
        stubs: {
          TitleBar: true,
          TaskSidebar: { template: `<div data-testid="task-sidebar-stub" />` },
          PluginHost: { template: `<div data-testid="plugin-host-stub" />` },
          TranslatePanelHost: true,
          ShortcutHints: true,
          PaneGrid: { template: `<div data-testid="pane-grid-stub" />` },
          AdminPanel: { template: `<div data-testid="admin-panel-stub" />` },
          SshHostsPanel: {
            props: ["editHostId"],
            template: `<div data-testid="ssh-hosts-panel-stub" :data-edit-host-id="editHostId" />`,
          },
          TabBar: tabBarStub,
        },
      },
    });
  }

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    __setBindingsForTest(undefined);
    __setPlatformForTests(null);
  });

  it("isAdmin=true + adminViewOpen=true renders AdminPanel and hides PaneGrid", async () => {
    const platform = createFakePlatform();
    platform.relay.fetchMe = vi.fn().mockResolvedValue({ user_id: "u1", email: "a@b.com", is_admin: true });
    __setPlatformForTests(platform);

    const wrapper = mountAdminApp();
    await flushPromises();

    // Closed by default — PaneGrid's absence here is coincidental (no
    // localEndpoint in this test), the real assertion is AdminPanel's gate.
    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(false);

    await wrapper.get('[data-testid="toggle-admin"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="pane-grid-stub"]').exists()).toBe(false);
  });

  it("clicking a session tab (gotoTab) closes the admin view", async () => {
    const platform = createFakePlatform();
    platform.relay.fetchMe = vi.fn().mockResolvedValue({ user_id: "u1", email: "a@b.com", is_admin: true });
    __setPlatformForTests(platform);

    const wrapper = mountAdminApp();
    await flushPromises();

    await wrapper.get('[data-testid="toggle-admin"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(true);

    await wrapper.get('[data-testid="activate-session-tab"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(false);
  });

  it("opens SFTP as a mutually exclusive main view and keeps it mounted when returning to a terminal", async () => {
    const platform = createFakePlatform();
    __setPlatformForTests(platform);
    const wrapper = mountAdminApp();
    await flushPromises();

    expect(wrapper.find('[data-testid="sftp-workspace-stub"]').exists()).toBe(false);
    await wrapper.get('[data-testid="toggle-sftp"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("data-active")).toBe("true");
    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("style") ?? "").not.toContain("display: none");
    expect(wrapper.find('[data-testid="task-sidebar-stub"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="plugin-host-stub"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(false);

    await wrapper.get('[data-testid="activate-session-tab"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="sftp-workspace-stub"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("data-active")).toBe("false");
    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("style")).toContain("display: none");
    expect(wrapper.find('[data-testid="task-sidebar-stub"]').exists()).toBe(true);
  });

  it("opens the exact SSH host editor requested by a failed SFTP job", async () => {
    const platform = createFakePlatform();
    __setPlatformForTests(platform);
    const wrapper = mountAdminApp();
    await flushPromises();
    await wrapper.get('[data-testid="toggle-sftp"]').trigger("click");
    await wrapper.get('[data-testid="sftp-edit-host"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-testid="ssh-hosts-panel-stub"]').attributes("data-edit-host-id")).toBe("host-2");
  });

  it("opening admin closes the SFTP view", async () => {
    const platform = createFakePlatform();
    platform.relay.fetchMe = vi.fn().mockResolvedValue({ user_id: "u1", email: "a@b.com", is_admin: true });
    __setPlatformForTests(platform);
    const wrapper = mountAdminApp();
    await flushPromises();

    await wrapper.get('[data-testid="toggle-sftp"]').trigger("click");
    await wrapper.get('[data-testid="toggle-admin"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-testid="admin-panel-stub"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("data-active")).toBe("false");
    expect(wrapper.get('[data-testid="sftp-workspace-stub"]').attributes("style")).toContain("display: none");
  });

  it("isAdmin transitioning true -> false auto-resets adminViewOpen", async () => {
    const platform = createFakePlatform();
    platform.relay.fetchMe = vi.fn().mockResolvedValue({ user_id: "u1", email: "a@b.com", is_admin: true });
    __setPlatformForTests(platform);

    const wrapper = mountAdminApp();
    await flushPromises();

    await wrapper.get('[data-testid="toggle-admin"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(true);

    // Simulate admin rights being revoked mid-session: App.vue exposes `me`
    // (see defineExpose at the bottom of App.vue) purely so this transition
    // is testable without a second live fetchMe() round-trip.
    (wrapper.vm as any).me = { user_id: "u1", email: "a@b.com", is_admin: false };
    await flushPromises();

    expect(wrapper.find('[data-testid="admin-panel-stub"]').exists()).toBe(false);
  });

  it("refreshes admin identity when the desktop uplink authenticates after boot", async () => {
    const platform = createFakePlatform();
    platform.events = fakeEventBus();
    platform.relay.fetchMe = vi.fn()
      .mockRejectedValueOnce(new Error("relay unavailable during boot"))
      .mockResolvedValueOnce({ user_id: "u1", email: "a@b.com", is_admin: true });
    __setPlatformForTests(platform);

    const wrapper = mountAdminApp();
    await flushPromises();
    expect(wrapper.find('[data-testid="toggle-admin"]').exists()).toBe(false);

    platform.events.emit("relay:auth-info", { user_id: "u1" });
    await flushPromises();

    expect(platform.relay.fetchMe).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-testid="toggle-admin"]').exists()).toBe(true);
  });

  it("ignores an older identity request that completes after a new relay user", async () => {
    const platform = createFakePlatform();
    platform.events = fakeEventBus();
    let resolveBootIdentity!: (value: { user_id: string; email: string; is_admin: boolean }) => void;
    const bootIdentity = new Promise<{ user_id: string; email: string; is_admin: boolean }>((resolve) => {
      resolveBootIdentity = resolve;
    });
    platform.relay.fetchMe = vi.fn()
      .mockReturnValueOnce(bootIdentity)
      .mockResolvedValueOnce({ user_id: "u2", email: "user@b.com", is_admin: false });
    __setPlatformForTests(platform);

    const wrapper = mountAdminApp();
    await vi.waitFor(() => expect(platform.relay.fetchMe).toHaveBeenCalledTimes(1));

    platform.events.emit("relay:auth-info", { user_id: "u2" });
    await flushPromises();
    resolveBootIdentity({ user_id: "u1", email: "admin@b.com", is_admin: true });
    await flushPromises();

    expect(platform.relay.fetchMe).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-testid="toggle-admin"]').exists()).toBe(false);
  });
});

describe("recovery snapshot gated on caps.wailsBindings (web)", () => {
  // Regression for the "Wails 绑定尚未就绪" uncaught error on web: App.vue used
  // to construct useRecoverySnapshot unconditionally, whose structural watcher
  // called saveRecoverySnapshot() -> lib/api's bindings() -> throws
  // synchronously because the web build has no window.go. The throw happened
  // 500ms later inside a setTimeout callback, so it escaped as uncaught.
  //
  // This test deliberately leaves bindings unstubbed (no __setBindingsForTest
  // call) so window.go stays absent, exactly reproducing the web environment.
  // It restores a web tabs snapshot (lib/webTabsSnapshot) at boot — the same
  // kind of post-mount tabs mutation that used to trigger the composable's
  // deep watcher — and asserts saveRecoverySnapshot is never invoked and
  // nothing throws once the 500ms structural debounce window has passed.
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    saveSnapshot({
      tabs: [
        {
          id: "web-t1",
          layout: "single",
          active_pane_idx: 0,
          panes: [{ slot: 0, session_id: "remote-1", host_id: "host-remote" }],
        },
      ],
      active_tab_id: "web-t1",
    });
  });

  afterEach(() => {
    __setPlatformForTests(null);
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shows restored remote connection feedback without endpoints and opens the web account settings", async () => {
    location.hash = "";
    const platform = createFakePlatform();
    platform.caps = { ...platform.caps, wailsBindings: false, localPty: false, windowControls: false };
    platform.relay.load = vi.fn().mockResolvedValue(null);
    __setPlatformForTests(platform);
    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true, TabBar: true, TaskSidebar: true,
          PluginHost: true, TranslatePanelHost: true, ShortcutHints: true,
          SettingsDialog: {
            props: ["initialTab"],
            template: `<button data-testid="settings-dialog" :data-tab="initialTab" @click="$emit('close')">close settings</button>`,
          },
        },
      },
    });
    await flushPromises();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="remote-connection-placeholder"]').exists()).toBe(true);
    });
    expect(wrapper.text()).toContain("Sign in to reconnect");
    // Boot prompts for login; close it before checking the pane's action.
    await wrapper.get('[data-testid="settings-dialog"]').trigger("click");
    await wrapper.get('[data-testid="remote-connection-settings"]').trigger("click");
    expect(wrapper.get('[data-testid="settings-dialog"]').attributes("data-tab")).toBe("account");
    wrapper.unmount();
  });

  it("never calls saveRecoverySnapshot and does not throw when restoring a web tabs snapshot", async () => {
    const saveSpy = vi.spyOn(api, "saveRecoverySnapshot");

    const platform = createFakePlatform();
    platform.caps = { ...platform.caps, wailsBindings: false, localPty: false, windowControls: false };
    platform.sessions.listRemoteSessions = vi.fn().mockResolvedValue([]);
    __setPlatformForTests(platform);

    const wrapper = mount(App, {
      global: {
        stubs: {
          TitleBar: true,
          TabBar: true,
          PluginHost: true,
          TranslatePanelHost: true,
          ShortcutHints: true,
          TaskSidebar: true,
          PaneGrid: true,
        },
      },
    });
    await flushPromises();

    // The web snapshot restore above pushes a tab post-mount — exactly the
    // kind of structural tabs mutation that used to schedule a 500ms flush
    // through the (unconditionally-constructed) recovery composable.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await flushPromises();

    expect(saveSpy).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

// The fixed-file-list version of this guard (checking only App.vue,
// SettingsDialog.vue, SettingsShortcuts.vue, ShortcutHints.vue) lived here
// and is superseded by the repo-wide glob-based guard in
// shortcutBindingsGuard.test.ts — a fixed list only protects the files
// someone remembered to add to it, which is exactly how ShortcutHints.vue
// was missed in the first pass.

describe("startup update gate", () => {
  test("gate is desktop-only and respects the auto-check preference", () => {
    expect(source).toContain("caps.autoUpdate");
    expect(source).toContain("getAutoCheckUpdates()");
    expect(source).toContain("checkForUpdateBounded");
    expect(source).toContain("BOOT_UPDATE_CHECK_TIMEOUT_MS");
  });

  test("bounded check races checkUpdate against a timeout", () => {
    expect(source).toContain("Promise.race");
    expect(source).toContain("checkUpdate()");
  });

  test("recovery/auto-start is extracted into resumeBoot and deferred by the dialog", () => {
    expect(source).toContain("function resumeBoot()");
    expect(source).toContain("function onStartupUpdateDismiss()");
    expect(source).toMatch(/onStartupUpdateDismiss[\s\S]{0,80}resumeBoot\(\)/);
  });

  test("INVARIANT: the dialog is opened in exactly one place (the boot gate)", () => {
    const opens = source.match(/startupUpdateOpen\.value\s*=\s*true/g) ?? [];
    expect(opens.length).toBe(1);
  });

  test("INVARIANT: the 5s update poll only toggles the badge, never the dialog", () => {
    // The poll interval body sets updateBadge and must not reference the dialog flag.
    const poll = source.match(/updatePollHandle\s*=\s*window\.setInterval\(([\s\S]*?)\},\s*5000\)/)?.[1] ?? "";
    expect(poll).toContain("updateBadge");
    expect(poll).not.toContain("startupUpdateOpen");
  });

  test("template renders StartupUpdateDialog gated on startupUpdateOpen", () => {
    expect(source).toContain("<StartupUpdateDialog");
    expect(source).toContain('v-if="startupUpdateOpen"');
    expect(source).toContain('@dismiss="onStartupUpdateDismiss"');
    expect(source).toContain('@install="onStartupUpdateInstall"');
  });

  test("install restart preserves the boot-loaded recovery snapshot", () => {
    const handler = source.match(/function handleBeforeClose\(\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    const installIdx = handler.indexOf("startupUpdateInstallPending.value");
    const flushIdx = handler.indexOf("recovery?.flushNow()");
    expect(installIdx).toBeGreaterThanOrEqual(0);
    expect(handler).toContain("void confirmQuit()");
    expect(installIdx).toBeLessThan(flushIdx);
  });
});
