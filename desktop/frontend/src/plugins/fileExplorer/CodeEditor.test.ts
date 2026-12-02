import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { effectScope } from "vue";
import CodeEditor from "./CodeEditor.vue";
import { __setPlatformForTests } from "../../platform";
import { createFakePlatform } from "../../platform/__tests__/_fakePlatform";
import { createLocalFSBridge, type FileSystemBridge } from "./fsBridge";
import { useTerminalShortcuts } from "../../composables/useTerminalShortcuts";

let platform: ReturnType<typeof createFakePlatform>;
let fs: FileSystemBridge;

beforeEach(() => {
  vi.clearAllMocks();
  if (typeof Range.prototype.getClientRects !== "function") {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  platform = createFakePlatform();
  __setPlatformForTests(platform);
  fs = createLocalFSBridge(platform.pluginHost!, platform.events);
});

afterEach(() => {
  __setPlatformForTests(null);
});

function stubCM() {
  const meta = { path: "/x", size: 3, modTime: 100, isBinary: false };
  (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValue(meta);
  (platform.pluginHost!.fs.readFile as ReturnType<typeof vi.fn>).mockResolvedValue({
    path: "/x", data: "aGkK", isBinary: false, truncatedAt: 0,
  });
  (platform.pluginHost!.fs.writeFile as ReturnType<typeof vi.fn>).mockResolvedValue({
    path: "/x", size: 4, modTime: 200, isBinary: false,
  });
}

describe("CodeEditor", () => {
  it("Ctrl-F searches the mounted file without opening terminal search", async () => {
    stubCM();
    const terminalSearch = vi.fn();
    const scope = effectScope();
    scope.run(() => useTerminalShortcuts({
      onSplitVertical: vi.fn(), onSplitHorizontal: vi.fn(), onClosePane: vi.fn(),
      onFocusPane: vi.fn(), onNewTab: vi.fn(), onSwitchTab: vi.fn(),
      onTerminalSearch: terminalSearch,
    }, { mod: "Control" }));
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" },
    });
    try {
      await flushPromises();
      const event = new KeyboardEvent("keydown", {
        key: "f", code: "KeyF", ctrlKey: true, bubbles: true, cancelable: true,
      });
      w.get(".cm-content").element.dispatchEvent(event);
      await flushPromises();
      expect(event.defaultPrevented).toBe(true);
      expect(terminalSearch).not.toHaveBeenCalled();
      const search = w.get('.cm-search input[name="search"]');
      await search.setValue("hi");
      await search.trigger("keydown", { key: "Enter", code: "Enter", keyCode: 13 });
      expect((w.vm as unknown as { testSelection: () => unknown }).testSelection()).toEqual({ from: 0, to: 2 });
    } finally {
      w.unmount();
      scope.stop();
    }
  });

  it("shows placeholder for too-large file (size > 2 MB)", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/a.txt", size: 3_000_000, modTime: 1, isBinary: false,
    });
    const w = mount(CodeEditor, { props: { fs, path: "/a.txt", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    expect(w.text()).toContain("File too large");
    expect(platform.pluginHost!.fs.readFile).not.toHaveBeenCalled();
  });

  it("shows binary placeholder when isBinary=true", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/b.bin", size: 100, modTime: 1, isBinary: true,
    });
    const w = mount(CodeEditor, { props: { fs, path: "/b.bin", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    expect(w.text()).toContain("Binary file");
    expect(platform.pluginHost!.fs.readFile).not.toHaveBeenCalled();
  });

  it("loads file content for normal text file", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/c.txt", size: 5, modTime: 1, isBinary: false,
    });
    (platform.pluginHost!.fs.readFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/c.txt", data: new TextEncoder().encode("hello"), isBinary: false, truncatedAt: 0,
    });
    const w = mount(CodeEditor, { props: { fs, path: "/c.txt", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    expect(platform.pluginHost!.fs.readFile).toHaveBeenCalled();
    expect(w.text()).not.toContain("File too large");
    expect(w.text()).not.toContain("Binary file");
  });

  it("navigates to a requested line and column after load and on repeated requests", async () => {
    const path = "/code/main.txt";
    const text = "one\ntwo\nthree\nfour";
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValue({
      path, size: text.length, modTime: 1, isBinary: false,
    });
    (platform.pluginHost!.fs.readFile as ReturnType<typeof vi.fn>).mockResolvedValue({
      path, data: btoa(text), isBinary: false, truncatedAt: 0,
    });
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: {
        fs,
        path,
        showLineNumbers: false,
        theme: "dimmed",
        navigation: { requestId: 1, path, line: 3, column: 2 },
      },
    });
    const editor = w.vm as unknown as {
      testSelection: () => { from: number; to: number };
    };
    try {
      await vi.waitFor(() => {
        expect(editor.testSelection()).toEqual({ from: 9, to: 9 });
      });
      expect(document.activeElement).toBe(w.get(".cm-content").element);

      await w.setProps({ navigation: { requestId: 2, path, line: 99, column: 99 } });
      await flushPromises();

      expect(editor.testSelection()).toEqual({ from: text.length, to: text.length });
    } finally {
      w.unmount();
    }
  });

  it("ignores a delayed fileMeta result for the previous path", async () => {
    let resolveOld!: (value: { path: string; size: number; modTime: number; isBinary: boolean }) => void;
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/old.bin") return new Promise((resolve) => { resolveOld = resolve; });
      return Promise.resolve({ path, size: 3, modTime: 2, isBinary: false });
    });
    (platform.pluginHost!.fs.readFile as ReturnType<typeof vi.fn>).mockResolvedValue({
      path: "/new.txt", data: "bmV3IGNvbnRlbnQ=", isBinary: false, truncatedAt: 0,
    });
    const w = mount(CodeEditor, { props: { fs, path: "/old.bin", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    await w.setProps({ path: "/new.txt" });
    await flushPromises();
    resolveOld({ path: "/old.bin", size: 3, modTime: 1, isBinary: true });
    await flushPromises();

    expect(w.text()).toContain("new content");
    expect(w.text()).not.toContain("Binary file");
  });

  it("ignores a delayed readFile result for the previous path", async () => {
    let resolveOld!: (value: { path: string; data: string; isBinary: boolean; truncatedAt: number }) => void;
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockImplementation((path: string) =>
      Promise.resolve({ path, size: 10, modTime: 1, isBinary: false }),
    );
    (platform.pluginHost!.fs.readFile as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/old.txt") return new Promise((resolve) => { resolveOld = resolve; });
      return Promise.resolve({ path, data: "bmV3IGNvbnRlbnQ=", isBinary: false, truncatedAt: 0 });
    });
    const w = mount(CodeEditor, { props: { fs, path: "/old.txt", showLineNumbers: false, theme: "dimmed" } });
    await vi.waitFor(() => expect(platform.pluginHost!.fs.readFile).toHaveBeenCalledWith("/old.txt", 2 * 1024 * 1024));
    await w.setProps({ path: "/new.txt" });
    await flushPromises();
    resolveOld({ path: "/old.txt", data: "b2xkIGNvbnRlbnQ=", isBinary: false, truncatedAt: 0 });
    await flushPromises();

    expect(w.text()).toContain("new content");
    expect(w.text()).not.toContain("old content");
  });

  it("emits dirty-change=true on doc edit and false on save", async () => {
    stubCM();
    const w = mount(CodeEditor, { props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    (w.vm as unknown as { testAppend: (s: string) => void }).testAppend("y");
    await flushPromises();
    const dirtyEvents = w.emitted("dirty-change") ?? [];
    expect(dirtyEvents.some(([v]) => v === true)).toBe(true);
    const ok = await (w.vm as unknown as { save: () => Promise<boolean> }).save();
    expect(ok).toBe(true);
    expect(platform.pluginHost!.fs.writeFile).toHaveBeenCalledWith(
      "/x",
      expect.any(Array),
      100,
      false,
    );
    const finalDirty = (w.emitted("dirty-change") ?? []).slice(-1)[0]?.[0];
    expect(finalDirty).toBe(false);
  });

  it("reconfigures line numbers without reloading or losing edits and undo history", async () => {
    stubCM();
    const w = mount(CodeEditor, { props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    const editor = w.vm as unknown as {
      testAppend: (s: string) => void;
      testDoc: () => string;
      testUndo: () => boolean;
    };

    editor.testAppend("draft");
    expect(editor.testDoc()).toBe("hi\ndraft");
    await w.setProps({ showLineNumbers: true });
    await flushPromises();

    expect(platform.pluginHost!.fs.readFile).toHaveBeenCalledTimes(1);
    expect(editor.testDoc()).toBe("hi\ndraft");
    expect(editor.testUndo()).toBe(true);
    expect(editor.testDoc()).toBe("hi\n");
  });

  it("opens an icon context menu with shortcuts and local file-manager reveal", async () => {
    stubCM();
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: { fs, path: "/x", showLineNumbers: false, theme: "light" },
    });
    await flushPromises();

    await w.find(".cm-host").trigger("contextmenu", { clientX: 32, clientY: 40 });
    await flushPromises();

    const menu = document.body.querySelector('[data-test="code-editor-menu"]') as HTMLElement | null;
    expect(menu).not.toBeNull();
    expect(menu!.classList.contains("fe-theme-light")).toBe(true);
    const buttons = Array.from(menu!.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(9);
    expect(buttons.every((button) => button.querySelector("svg.ctx-icon"))).toBe(true);
    expect(menu!.querySelector('[data-test="editor-menu-undo"] .ctx-shortcut')?.textContent).toBeTruthy();
    expect(menu!.querySelector('[data-test="editor-menu-reveal-in-os"]')).not.toBeNull();

    w.unmount();
  });

  it("does not apply a delayed clipboard result to a changed editor state", async () => {
    stubCM();
    let resolveWrite!: () => void;
    let resolveRead!: (value: { kind: "text"; text: string }) => void;
    platform.system.setClipboardText = vi.fn(() => new Promise<void>((resolve) => { resolveWrite = resolve; }));
    (platform.system.getClipboardPaste as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((resolve) => { resolveRead = resolve; }),
    );
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" },
    });
    await flushPromises();
    const editor = w.vm as unknown as {
      testAppend: (text: string) => void;
      testSelect: (from: number, to: number) => void;
      testDoc: () => string;
    };

    editor.testSelect(0, 2);
    await w.find(".cm-host").trigger("contextmenu", { clientX: 20, clientY: 20 });
    (document.body.querySelector('[data-test="editor-menu-cut"]') as HTMLButtonElement).click();
    editor.testAppend("draft");
    resolveWrite();
    await flushPromises();
    expect(editor.testDoc()).toBe("hi\ndraft");

    editor.testSelect(0, 2);
    await w.find(".cm-host").trigger("contextmenu", { clientX: 20, clientY: 20 });
    (document.body.querySelector('[data-test="editor-menu-paste"]') as HTMLButtonElement).click();
    editor.testAppend(" more");
    resolveRead({ kind: "text", text: "PASTE" });
    await flushPromises();
    expect(editor.testDoc()).toBe("hi\ndraft more");

    w.unmount();
  });

  it("cuts the current selection and reads plain text only when paste is clicked", async () => {
    stubCM();
    const writeText = vi.fn().mockResolvedValue(undefined);
    platform.system.setClipboardText = writeText;
    const getClipboardPaste = platform.system.getClipboardPaste as ReturnType<typeof vi.fn>;
    getClipboardPaste.mockResolvedValue({ kind: "text", text: "PASTE" });
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" },
    });
    await flushPromises();
    const editor = w.vm as unknown as {
      testSelect: (from: number, to: number) => void;
      testDoc: () => string;
    };

    editor.testSelect(0, 2);
    await w.find(".cm-host").trigger("contextmenu", { clientX: 20, clientY: 20 });
    await flushPromises();
    expect(getClipboardPaste).not.toHaveBeenCalled();
    (document.body.querySelector('[data-test="editor-menu-cut"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("hi");
    expect(editor.testDoc()).toBe("\n");

    await w.find(".cm-host").trigger("contextmenu", { clientX: 20, clientY: 20 });
    await flushPromises();
    (document.body.querySelector('[data-test="editor-menu-paste"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(getClipboardPaste).toHaveBeenCalledTimes(1);
    expect(editor.testDoc()).toBe("PASTE\n");

    w.unmount();
  });

  it("routes undo, redo, select all, save, line-number toggle, and reveal actions", async () => {
    stubCM();
    const w = mount(CodeEditor, {
      attachTo: document.body,
      props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" },
    });
    await flushPromises();
    const editor = w.vm as unknown as {
      testAppend: (text: string) => void;
      testDoc: () => string;
      testSelection: () => { from: number; to: number };
    };
    const clickMenu = async (selector: string) => {
      await w.find(".cm-host").trigger("contextmenu", { clientX: 24, clientY: 24 });
      await flushPromises();
      (document.body.querySelector(selector) as HTMLButtonElement).click();
      await flushPromises();
    };

    editor.testAppend("draft");
    await clickMenu('[data-test="editor-menu-undo"]');
    expect(editor.testDoc()).toBe("hi\n");
    await clickMenu('[data-test="editor-menu-redo"]');
    expect(editor.testDoc()).toBe("hi\ndraft");
    await clickMenu('[data-test="editor-menu-select-all"]');
    expect(editor.testSelection()).toEqual({ from: 0, to: 8 });
    await clickMenu('[data-test="editor-menu-save"]');
    expect(platform.pluginHost!.fs.writeFile).toHaveBeenCalledTimes(1);
    await clickMenu('[data-test="editor-menu-toggle-line-numbers"]');
    expect(w.emitted("toggle-show-line-numbers")).toEqual([[true]]);
    await clickMenu('[data-test="editor-menu-reveal-in-os"]');
    expect(platform.pluginHost!.fs.revealInOS).toHaveBeenCalledWith("/x");

    w.unmount();
  });

  it("shows stale_modtime conflict banner and allows overwrite", async () => {
    stubCM();
    (platform.pluginHost!.fs.writeFile as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("stale_modtime: current=250"))
      .mockResolvedValueOnce({ path: "/x", size: 4, modTime: 250, isBinary: false });
    const w = mount(CodeEditor, { props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    (w.vm as unknown as { testAppend: (s: string) => void }).testAppend("y");
    const first = await (w.vm as unknown as { save: () => Promise<boolean> }).save();
    expect(first).toBe(false);
    expect(w.find('[data-test="conflict-banner"]').exists()).toBe(true);
    await w.find('[data-test="conflict-overwrite"]').trigger("click");
    await flushPromises();
    // second call replays with new expected_modtime = 250
    expect(platform.pluginHost!.fs.writeFile).toHaveBeenLastCalledWith(
      "/x",
      expect.any(Array),
      250,
      false,
    );
  });

  it("shows saveError banner for non-conflict write failures", async () => {
    stubCM();
    (platform.pluginHost!.fs.writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("write_denied: EACCES"));
    const w = mount(CodeEditor, { props: { fs, path: "/x", showLineNumbers: false, theme: "dimmed" } });
    await flushPromises();
    (w.vm as unknown as { testAppend: (s: string) => void }).testAppend("y");
    const ok = await (w.vm as unknown as { save: () => Promise<boolean> }).save();
    expect(ok).toBe(false);
    expect(w.find('[data-test="save-error"]').exists()).toBe(true);
  });
});
