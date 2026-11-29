import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { __setPlatformForTests } from "../platform";
import { initI18n, resetI18nForTest } from "../i18n";
import { createFakePlatform, createFakeVoiceBridge } from "../platform/__tests__/_fakePlatform";
import { __resetVoiceRuntimeForTests, useVoiceRuntime } from "../composables/useVoiceRuntime";
import TitleBar from "./TitleBar.vue";
import titleBarSource from "./TitleBar.vue?raw";
import windowControlsSource from "./WindowControls.vue?raw";

let platform: ReturnType<typeof createFakePlatform>;

const baseProps = {
  status: "ready" as const,
  errorMsg: "",
  sessionCount: 0,
  remoteEndpoint: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  platform = createFakePlatform();
  __setPlatformForTests(platform);
  __resetVoiceRuntimeForTests();
});

afterEach(() => {
  __setPlatformForTests(null);
  resetI18nForTest();
  __resetVoiceRuntimeForTests();
});

async function mountForPlatform(platformName: string, props = {}) {
  (platform.system.getEnvironment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    platform: platformName,
    arch: "x64",
    buildType: "dev",
  });
  const w = mount(TitleBar, { props: { ...baseProps, ...props } });
  await flushPromises();
  return w;
}

describe("TitleBar platform variants", () => {
  it("on darwin, root has padding-left: 80px and no WindowControls", async () => {
    const w = await mountForPlatform("darwin");
    expect(w.get('[data-testid="titlebar-root"]').attributes("style")).toContain(
      "padding-left: 80px",
    );
    expect(w.find('[data-testid="window-min"]').exists()).toBe(false);
  });

  it("on windows, renders WindowControls and no left padding", async () => {
    const w = await mountForPlatform("windows");
    const style = w.get('[data-testid="titlebar-root"]').attributes("style") ?? "";
    expect(style).not.toContain("padding-left: 80px");
    expect(w.find('[data-testid="window-min"]').exists()).toBe(true);
    expect(w.find('[data-testid="window-max"]').exists()).toBe(true);
    expect(w.find('[data-testid="window-close"]').exists()).toBe(true);
  });

  it("on linux, renders WindowControls and no left padding", async () => {
    const w = await mountForPlatform("linux");
    const style = w.get('[data-testid="titlebar-root"]').attributes("style") ?? "";
    expect(style).not.toContain("padding-left: 80px");
    expect(w.find('[data-testid="window-min"]').exists()).toBe(true);
  });

  it("falls back to linux rendering if getEnvironment rejects", async () => {
    (platform.system.getEnvironment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("no runtime"),
    );
    const w = mount(TitleBar, { props: baseProps });
    await flushPromises();
    expect(w.find('[data-testid="window-min"]').exists()).toBe(true);
  });
});

describe("TitleBar status rendering", () => {
  it("status=loading renders 'starting…'", async () => {
    const w = await mountForPlatform("darwin", { status: "loading" });
    expect(w.text()).toContain("starting");
  });

  it("status=error renders errorMsg in bad span", async () => {
    const w = await mountForPlatform("darwin", { status: "error", errorMsg: "boom" });
    expect(w.find(".bad").text()).toBe("boom");
  });

  it("renders '3 sessions' (plural) for sessionCount=3", async () => {
    const w = await mountForPlatform("darwin", { sessionCount: 3 });
    expect(w.text()).toContain("3 sessions");
  });

  it("renders '1 session' (singular) for sessionCount=1", async () => {
    const w = await mountForPlatform("darwin", { sessionCount: 1 });
    expect(w.text()).toContain("1 session");
    expect(w.text()).not.toContain("1 sessions");
  });

  it("renders Chinese session counts without an English plural suffix", async () => {
    await initI18n({
      loadPreference: async () => "zh-CN",
      getLanguages: () => ["zh-CN"],
      listenLanguageChange: () => () => undefined,
    });

    const w = await mountForPlatform("darwin", { sessionCount: 2 });

    expect(w.text()).toContain("2 个会话");
    expect(w.text()).not.toContain("会话s");
  });

  it("renders '· uplink on' when remoteEndpoint is truthy", async () => {
    const w = await mountForPlatform("darwin", {
      remoteEndpoint: { url: "wss://x", token: "t" },
    });
    expect(w.text()).toContain("uplink on");
  });
});

describe("TitleBar buttons", () => {
  it("shows a native-only runtime announcement toggle without persisting settings", async () => {
    platform.voice = createFakeVoiceBridge();
    __setPlatformForTests(platform);
    const w = await mountForPlatform("darwin");
    const button = w.get('[data-testid="titlebar-voice-toggle"]');
    expect(useVoiceRuntime().announcementsEnabled.value).toBe(false);
    await button.trigger("click");
    expect(useVoiceRuntime().announcementsEnabled.value).toBe(true);
    expect(platform.voice.savePreferences).not.toHaveBeenCalled();
  });

  it("no longer renders a remote button (feature removed; sidebar host groups are the entry point)", async () => {
    const w = await mountForPlatform("darwin", {
      remoteEndpoint: { url: "wss://x", token: "t" },
    });
    expect(w.find('[data-testid="titlebar-remote"]').exists()).toBe(false);
  });

  it("no longer renders a settings button (moved to TabBar so it's reachable regardless of caps.windowControls)", async () => {
    const w = await mountForPlatform("darwin");
    expect(w.find('[data-testid="titlebar-settings"]').exists()).toBe(false);
  });
});

describe("TitleBar drag region (frameless windows)", () => {
  // Wails v2 uses --wails-draggable on Linux/Windows frameless webviews
  // (-webkit-app-region is the Electron/Chromium property; Wails' webkit2gtk
  // and WebView2 do not honor it). Mac TitleBarHiddenInset has native drag
  // and ignores both. These guards keep us from regressing back to the
  // Electron-style property.
  it("titlebar root uses --wails-draggable: drag", () => {
    expect(titleBarSource).toContain("--wails-draggable: drag");
  });

  it("titlebar source has no -webkit-app-region CSS rule", () => {
    // Match the CSS-rule form (property followed by colon), so the
    // explanatory comment block above (which mentions the name without a
    // colon) doesn't trip this guard.
    expect(titleBarSource).not.toMatch(/-webkit-app-region\s*:/);
  });

  it("WindowControls uses --wails-draggable: no-drag", () => {
    expect(windowControlsSource).toContain("--wails-draggable: no-drag");
  });

  it("WindowControls source has no -webkit-app-region CSS rule", () => {
    expect(windowControlsSource).not.toMatch(/-webkit-app-region\s*:/);
  });
});

describe("TitleBar running indicator", () => {
  it("adds is-running class when currentTaskState === 'running'", async () => {
    const w = await mountForPlatform("darwin", { currentTaskState: "running" });
    expect(w.get('[data-testid="titlebar-root"]').classes()).toContain("is-running");
  });

  it("no is-running class for other task states", async () => {
    const w = await mountForPlatform("darwin", { currentTaskState: "idle" });
    expect(w.get('[data-testid="titlebar-root"]').classes()).not.toContain("is-running");
  });

  it("no is-running class when currentTaskState is null/undefined", async () => {
    const w = await mountForPlatform("darwin", { currentTaskState: null });
    expect(w.get('[data-testid="titlebar-root"]').classes()).not.toContain("is-running");
  });

  it("drives the running underline from the shared clock, not a CSS keyframe loop", () => {
    // The sweep moves via a --sweep-offset custom property fed by the shared
    // rAF clock (useRunningSpin). It must not reintroduce the perpetual CSS
    // keyframe animation PR #373 removed, whose moving background-position
    // repainted on the main thread every frame on GPU-less machines.
    expect(titleBarSource).toMatch(/\.titlebar\.is-running::after/);
    expect(titleBarSource).not.toMatch(/animation[^;]*infinite/);
    expect(titleBarSource).not.toContain("@keyframes titlebar-running-sweep");
    expect(titleBarSource).toContain("useRunningSpin");
    expect(titleBarSource).toContain("--sweep-offset");
  });

  it("advances the sweep offset while running as the shared clock ticks", async () => {
    const spin = await import("../composables/useRunningSpin");
    spin.__resetForTests();
    const w = await mountForPlatform("linux", { currentTaskState: "running" });
    const root = w.get('[data-testid="titlebar-root"]');
    const before = root.attributes("style") ?? "";
    expect(before).toContain("--sweep-offset");
    spin.useRunningSpin().phase.value += 1;
    await w.vm.$nextTick();
    const after = root.attributes("style") ?? "";
    expect(after).not.toBe(before);
    spin.__resetForTests();
  });

  it("does not start the shared clock when not running", async () => {
    const spin = await import("../composables/useRunningSpin");
    spin.__resetForTests();
    let scheduled = false;
    vi.stubGlobal("requestAnimationFrame", () => {
      scheduled = true;
      return 1;
    });
    await mountForPlatform("linux", { currentTaskState: "idle" });
    expect(scheduled).toBe(false);
    vi.unstubAllGlobals();
    spin.__resetForTests();
  });
});

describe("TitleBar double-click maximize (Win/Linux only)", () => {
  it("on windows, double-click on root calls windowToggleMaximize", async () => {
    const w = await mountForPlatform("windows");
    await w.get('[data-testid="titlebar-root"]').trigger("dblclick");
    expect(platform.system.windowToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("on darwin, double-click on root calls windowToggleMaximize (system zoom doesn't fire under TitleBarHiddenInset)", async () => {
    const w = await mountForPlatform("darwin");
    await w.get('[data-testid="titlebar-root"]').trigger("dblclick");
    expect(platform.system.windowToggleMaximize).toHaveBeenCalledTimes(1);
  });
});
