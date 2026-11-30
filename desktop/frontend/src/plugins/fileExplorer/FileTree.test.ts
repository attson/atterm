import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { ref, computed } from "vue";
import FileTree from "./FileTree.vue";
import { __setPlatformForTests } from '../../platform';
import { createFakePlatform } from '../../platform/__tests__/_fakePlatform';
import { createLocalFSBridge, type FileSystemBridge } from "./fsBridge";
import type { PluginContext } from "../types";

function makeStubContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    activePane: ref(null),
    activeSessionId: computed(() => null),
    activeIsRemote: computed(() => false),
    activeSessionConnection: computed(() => null),
    activeEndpoint: computed(() => null),
    activeCwd: computed(() => "/proj"),
    terminalThemeId: computed(() => "classic"),
    send: vi.fn(),
    showToast: vi.fn(),
    ...overrides,
  };
}

let platform: ReturnType<typeof createFakePlatform>;
let fs: FileSystemBridge;

beforeEach(() => {
  vi.clearAllMocks();
  platform = createFakePlatform();
  __setPlatformForTests(platform);
  fs = createLocalFSBridge(platform.pluginHost!, platform.events);
  (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
    if (path === "/proj") {
      return [
        { name: "src", isDir: true },
        { name: ".git", isDir: true },
        { name: "README.md", isDir: false, size: 100 },
      ];
    }
    return [];
  });
});

afterEach(() => {
  __setPlatformForTests(null);
});

function installDirChangeEmitter() {
  const handlers = new Set<(data: unknown) => void>();
  (platform.events.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, handler: (data: unknown) => void) => {
    if (event !== "plugin-fs:dir-changed") return () => {};
    handlers.add(handler);
    return () => handlers.delete(handler);
  });
  return (path: string) => handlers.forEach((handler) => handler(path));
}

describe("FileTree", () => {
  it("lists root entries on mount; filters hidden by default", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const items = w.findAll(".node-name").map((n) => n.text());
    expect(items).toContain("src");
    expect(items).toContain("README.md");
    expect(items).not.toContain(".git");
  });

  it("includes hidden entries when showHidden=true", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: true } });
    await flushPromises();
    const items = w.findAll(".node-name").map((n) => n.text());
    expect(items).toContain(".git");
  });

  it("recursively searches file names under the root and opens a result", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/proj") {
        return [
          { name: "src", isDir: true },
          { name: "node_modules", isDir: true },
          { name: "README.md", isDir: false },
        ];
      }
      if (path === "/proj/src") {
        return [
          { name: "SearchPanel.vue", isDir: false },
          { name: "unrelated.ts", isDir: false },
        ];
      }
      if (path === "/proj/node_modules") {
        return [{ name: "search-package.js", isDir: false }];
      }
      return [];
    });
    const w = mount(FileTree, {
      props: { fs, root: "/proj", showHidden: false, searchQuery: "search" } as any,
    });
    await flushPromises();

    expect(w.find('[data-test="file-search-results"]').exists()).toBe(true);
    expect(w.text()).toContain("SearchPanel.vue");
    expect(w.text()).not.toContain("search-package.js");

    await w.find('[data-test="file-search-result"]').trigger("click");
    expect(w.emitted("file-clicked")?.[0]?.[0]).toBe("/proj/src/SearchPanel.vue");
  });

  it("clicking a file emits file-clicked", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.findAll(".node[data-type=file]")[0].trigger("click");
    expect(w.emitted("file-clicked")).toBeTruthy();
  });

  it("clicking a file twice rapidly emits file-double-clicked", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const node = w.findAll(".node[data-type=file]")[0];
    await node.trigger("dblclick");
    expect(w.emitted("file-double-clicked")).toBeTruthy();
  });

  it("unwatches a directory when an in-flight watch resolves after unmount", async () => {
    let resolveWatch!: (id: number) => void;
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<number>((resolve) => { resolveWatch = resolve; }),
    );
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();

    void w.find('.node[data-type="dir"]').trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(1));
    w.unmount();
    resolveWatch(42);
    await flushPromises();

    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(42);
  });

  it("unwinds directory watches when the root changes", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    void w.find('.node[data-type="dir"]').trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(1));

    await w.setProps({ root: "/other" });
    await flushPromises();

    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(1);
  });

  it("cancels a pending expansion when the directory is clicked again", async () => {
    let resolveChildren!: (entries: Array<{ name: string; isDir: boolean }>) => void;
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj") return Promise.resolve([
        { name: "src", isDir: true },
        { name: "README.md", isDir: false },
      ]);
      return new Promise((resolve) => { resolveChildren = resolve; });
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const dir = w.find('.node[data-type="dir"]');

    void dir.trigger("click");
    void dir.trigger("click");
    await vi.waitFor(() => expect(resolveChildren).toBeTypeOf("function"));
    resolveChildren([]);
    await flushPromises();
    expect(platform.pluginHost!.fs.watchDir).not.toHaveBeenCalled();
    w.unmount();
  });

  it("unwatches an older pending watch after the directory is collapsed and re-expanded", async () => {
    const resolvers: Array<(id: number) => void> = [];
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<number>((resolve) => { resolvers.push(resolve); }),
    );
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const dir = w.find('.node[data-type="dir"]');

    void dir.trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(1));
    await dir.trigger("click");
    void dir.trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(2));

    resolvers[0](11);
    await flushPromises();
    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(11);

    resolvers[1](12);
    await flushPromises();
    w.unmount();
    await flushPromises();
    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(12);
  });

  it("unwatches expanded descendants removed by a parent refresh", async () => {
    const emitDirChanged = installDirChangeEmitter();
    let parentReads = 0;
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj") return Promise.resolve([{ name: "parent", isDir: true }]);
      if (path === "/proj/parent") {
        parentReads++;
        return Promise.resolve(parentReads === 1
          ? [{ name: "child", isDir: true }]
          : [{ name: "replacement.txt", isDir: false }]);
      }
      return Promise.resolve([]);
    });
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(20);
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/parent"]').trigger("click");
    await flushPromises();
    await w.find('.node[data-path="/proj/parent/child"]').trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(2));

    emitDirChanged("/proj/parent");
    await flushPromises();

    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(20);
    expect(w.text()).toContain("replacement.txt");
  });

  it("keeps the latest parent refresh when directory reads resolve out of order", async () => {
    const emitDirChanged = installDirChangeEmitter();
    const refreshResolvers: Array<(entries: Array<{ name: string; isDir: boolean }>) => void> = [];
    let parentReads = 0;
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj") return Promise.resolve([{ name: "parent", isDir: true }]);
      if (path === "/proj/parent") {
        parentReads++;
        if (parentReads === 1) return Promise.resolve([]);
        return new Promise((resolve) => { refreshResolvers.push(resolve); });
      }
      return Promise.resolve([]);
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/parent"]').trigger("click");
    await flushPromises();

    emitDirChanged("/proj/parent");
    emitDirChanged("/proj/parent");
    await vi.waitFor(() => expect(refreshResolvers).toHaveLength(2));
    refreshResolvers[1]([{ name: "new.txt", isDir: false }]);
    await flushPromises();
    refreshResolvers[0]([{ name: "old.txt", isDir: false }]);
    await flushPromises();

    expect(w.text()).toContain("new.txt");
    expect(w.text()).not.toContain("old.txt");
  });

  it("does not let a removed node's pending watch replace a recreated node's live watch", async () => {
    const emitDirChanged = installDirChangeEmitter();
    let parentReads = 0;
    const childWatchResolvers: Array<(id: number) => void> = [];
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj") return Promise.resolve([{ name: "parent", isDir: true }]);
      if (path === "/proj/parent") {
        parentReads++;
        return Promise.resolve([{ name: "child", isDir: true }]);
      }
      return Promise.resolve([]);
    });
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj/parent") return Promise.resolve(10);
      return new Promise<number>((resolve) => { childWatchResolvers.push(resolve); });
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/parent"]').trigger("click");
    await flushPromises();
    void w.find('.node[data-path="/proj/parent/child"]').trigger("click");
    await vi.waitFor(() => expect(childWatchResolvers).toHaveLength(1));

    emitDirChanged("/proj/parent");
    await flushPromises();
    void w.find('.node[data-path="/proj/parent/child"]').trigger("click");
    await vi.waitFor(() => expect(childWatchResolvers).toHaveLength(2));
    childWatchResolvers[1](22);
    await flushPromises();
    childWatchResolvers[0](11);
    await flushPromises();

    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(11);
    expect(platform.pluginHost!.fs.unwatchDir).not.toHaveBeenCalledWith(22);
    w.unmount();
    await flushPromises();
    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(22);
  });

  it("releases expanded descendants when a parent is collapsed", async () => {
    const emitDirChanged = installDirChangeEmitter();
    const listDir = platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>;
    listDir.mockImplementation((path: string) => {
      if (path === "/proj") return Promise.resolve([{ name: "parent", isDir: true }]);
      if (path === "/proj/parent") return Promise.resolve([{ name: "child", isDir: true }]);
      return Promise.resolve([]);
    });
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(20);
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const parent = w.find('.node[data-path="/proj/parent"]');
    await parent.trigger("click");
    await flushPromises();
    await w.find('.node[data-path="/proj/parent/child"]').trigger("click");
    await vi.waitFor(() => expect(platform.pluginHost!.fs.watchDir).toHaveBeenCalledTimes(2));
    const childReadsBeforeCollapse = listDir.mock.calls.filter(([path]) => path === "/proj/parent/child").length;

    await parent.trigger("click");
    await flushPromises();
    emitDirChanged("/proj/parent/child");
    await flushPromises();

    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(10);
    expect(platform.pluginHost!.fs.unwatchDir).toHaveBeenCalledWith(20);
    expect(listDir.mock.calls.filter(([path]) => path === "/proj/parent/child")).toHaveLength(childReadsBeforeCollapse);
  });
});

describe("FileTree context menu + CRUD", () => {
  it("opens the custom directory menu from blank space and suppresses the native menu", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    w.find(".tree-wrap").element.dispatchEvent(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(true);
    expect(w.find('[data-test="file-tree-menu"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-new-file"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-new-folder"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-paste"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-refresh"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-rename"]').exists()).toBe(false);
    expect(w.find('[data-test="menu-copy"]').exists()).toBe(false);
    expect(w.find('[data-test="menu-delete"]').exists()).toBe(false);
  });

  it("creates a file at the root from the blank-space menu when nothing is selected", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find(".tree-wrap").trigger("contextmenu");
    await w.find('[data-test="menu-new-file"]').trigger("click");
    await flushPromises();
    const input = w.find('[data-test="inline-edit-input"]');
    await input.setValue("new.txt");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(platform.pluginHost!.fs.createFile).toHaveBeenCalledWith("/proj/new.txt");
  });

  it("uses the selected file's directory for blank-space actions", async () => {
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>).mockResolvedValueOnce(10);
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/proj") return [{ name: "src", isDir: true }];
      if (path === "/proj/src") return [{ name: "app.ts", isDir: false }];
      return [];
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/src"]').trigger("click");
    await flushPromises();
    await w.find('.node[data-path="/proj/src/app.ts"]').trigger("click");
    await w.find(".tree-wrap").trigger("contextmenu");
    await w.find('[data-test="menu-new-file"]').trigger("click");
    await flushPromises();
    const input = w.find('[data-test="inline-edit-input"]');
    await input.setValue("new.txt");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(platform.pluginHost!.fs.createFile).toHaveBeenCalledWith("/proj/src/new.txt");
  });

  it("refreshes the selected directory from the blank-space menu", async () => {
    const listDir = platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>;
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    listDir.mockClear();
    await w.find(".tree-wrap").trigger("contextmenu");
    await w.find('[data-test="menu-refresh"]').trigger("click");
    await flushPromises();
    expect(listDir).toHaveBeenCalledWith("/proj");
  });

  it("right-click on a file opens the context menu with four items", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    expect(w.find('[data-test="file-tree-menu"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-new-file"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-new-folder"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-rename"]').exists()).toBe(true);
    expect(w.find('[data-test="menu-delete"]').exists()).toBe(true);
  });

  it("offers the view toggles, reflecting their current state", async () => {
    const w = mount(FileTree, {
      props: { fs, root: "/proj", showHidden: true, showLineNumbers: false },
    });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    const hidden = w.find('[data-test="menu-toggle-hidden"]');
    const lineNumbers = w.find('[data-test="menu-toggle-line-numbers"]');
    expect(hidden.exists()).toBe(true);
    expect(lineNumbers.exists()).toBe(true);
    expect(hidden.attributes("aria-checked")).toBe("true");
    expect(lineNumbers.attributes("aria-checked")).toBe("false");
  });

  it("emits toggle events and closes the menu, leaving the config write to the host", async () => {
    const w = mount(FileTree, {
      props: { fs, root: "/proj", showHidden: false, showLineNumbers: false },
    });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-toggle-hidden"]').trigger("click");
    await flushPromises();
    expect(w.emitted("toggle-show-hidden")).toEqual([[true]]);
    expect(w.find('[data-test="file-tree-menu"]').exists()).toBe(false);

    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-toggle-line-numbers"]').trigger("click");
    await flushPromises();
    expect(w.emitted("toggle-show-line-numbers")).toEqual([[true]]);
  });

  it("clicking Delete without Shift dispatches fs.trash", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-delete"]').trigger("click");
    await flushPromises();
    await w.find('[data-test="btn-trash"]').trigger("click");
    await flushPromises();
    expect(platform.pluginHost!.fs.trash).toHaveBeenCalledWith("/proj/README.md");
    expect(platform.pluginHost!.fs.remove).not.toHaveBeenCalled();
  });

  it("shift-right-click delete dispatches fs.remove", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu", { shiftKey: true });
    await flushPromises();
    await w.find('[data-test="menu-delete"]').trigger("click");
    await flushPromises();
    await w.find('[data-test="btn-hard"]').trigger("click");
    await flushPromises();
    expect(platform.pluginHost!.fs.remove).toHaveBeenCalledWith("/proj/README.md", false);
    expect(platform.pluginHost!.fs.trash).not.toHaveBeenCalled();
  });

  it("New File on a directory node inserts an inline row and creates on submit", async () => {
    (platform.pluginHost!.fs.watchDir as ReturnType<typeof vi.fn>).mockResolvedValueOnce(10);
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    // expand /proj/src
    await w.find('.node[data-path="/proj/src"]').trigger("click");
    await flushPromises();
    await w.find('.node[data-path="/proj/src"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-new-file"]').trigger("click");
    await flushPromises();
    const inputs = w.findAll('[data-test="inline-edit-input"]');
    expect(inputs.length).toBeGreaterThan(0);
    const input = inputs[inputs.length - 1];
    await input.setValue("new.txt");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(platform.pluginHost!.fs.createFile).toHaveBeenCalledWith("/proj/src/new.txt");
  });

  it("Rename replaces the row with an inline editor and calls rename", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-rename"]').trigger("click");
    await flushPromises();
    const input = w.find('[data-test="inline-edit-input"]');
    await input.setValue("READ.md");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(platform.pluginHost!.fs.rename).toHaveBeenCalledWith("/proj/README.md", "/proj/READ.md");
  });

  it("trash unavailable → re-prompts with hard-delete confirmation", async () => {
    (platform.pluginHost!.fs.trash as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("trash: no platform trash command available"),
    );
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-delete"]').trigger("click");
    await flushPromises();
    await w.find('[data-test="btn-trash"]').trigger("click");
    await flushPromises();
    // hard-delete confirmation now open
    expect(w.find('[data-test="btn-hard"]').exists()).toBe(true);
  });
});

describe("FileTree — path actions", () => {
  it("reveals a local node in the system file manager", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();

    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");
    await w.find('[data-test="menu-reveal-in-os"]').trigger("click");

    expect(platform.pluginHost!.fs.revealInOS).toHaveBeenCalledWith("/proj/README.md");
  });

  it("does not offer local file-manager reveal for a remote source", async () => {
    const remoteFS: FileSystemBridge = { ...fs, identity: "remote", revealInOS: undefined };
    const w = mount(FileTree, { props: { fs: remoteFS, root: "/proj", showHidden: false } });
    await flushPromises();

    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");

    expect(w.find('[data-test="menu-reveal-in-os"]').exists()).toBe(false);
  });

  it("renders an icon for every file-tree menu action", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();

    await w.find('.node[data-path="/proj/README.md"]').trigger("contextmenu");

    const buttons = w.findAll('[data-test="file-tree-menu"] button');
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.find("svg.ctx-icon").exists())).toBe(true);
  });

  it("context menu 'send to terminal' calls context.send with the node path", async () => {
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false, context } });
    await flushPromises();
    const readme = w.findAll(".node").find((n) => n.text().includes("README.md"))!;
    await readme.trigger("contextmenu");
    const sendBtn = w.find('[data-test="menu-send-to-terminal"]');
    expect(sendBtn.exists()).toBe(true);
    await sendBtn.trigger("click");
    expect(context.send).toHaveBeenCalledWith("/proj/README.md");
  });

  it("context menu 'copy path' writes the node path and toasts", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false, context } });
    await flushPromises();
    const readme = w.findAll(".node").find((n) => n.text().includes("README.md"))!;
    await readme.trigger("contextmenu");
    await w.find('[data-test="menu-copy-path"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("/proj/README.md");
    expect(context.showToast).toHaveBeenCalled();
  });

  it("Ctrl-C copies the selected file path to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false, context } });
    await flushPromises();
    const readme = w.findAll(".node").find((n) => n.text().includes("README.md"))!;
    await readme.trigger("click"); // sets selectedPath
    await w.find(".tree-wrap").trigger("keydown", { key: "c", ctrlKey: true });
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("/proj/README.md");
  });

  it("Ctrl-C does nothing when no file is selected", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false, context } });
    await flushPromises();
    await w.find(".tree-wrap").trigger("keydown", { key: "c", ctrlKey: true });
    await flushPromises();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("FileTree — revealPath", () => {
  beforeEach(() => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/proj") return [{ name: "src", isDir: true }, { name: "README.md", isDir: false }];
      if (path === "/proj/src") return [{ name: "app.ts", isDir: false }, { name: "sub", isDir: true }];
      return [];
    });
  });

  it("expands ancestors and selects a nested file, returning true", async () => {
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    const w = mount(FileTree, {
      attachTo: document.body,
      props: { fs, root: "/proj", showHidden: false },
    });
    try {
      await flushPromises();
      const isFile = await (w.vm as any).revealPath("/proj/src/app.ts");
      await flushPromises();
      expect(isFile).toBe(true);
      const names = w.findAll(".node-name").map((n) => n.text());
      expect(names).toContain("app.ts");
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  it("waits for the root listing before resolving a reveal", async () => {
    let resolveRoot!: (entries: Array<{ name: string; isDir: boolean }>) => void;
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/proj") {
        return new Promise((resolve) => { resolveRoot = resolve; });
      }
      if (path === "/proj/src") return Promise.resolve([{ name: "app.ts", isDir: false }]);
      return Promise.resolve([]);
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });

    const reveal = (w.vm as unknown as { revealPath(path: string): Promise<boolean> })
      .revealPath("/proj/src/app.ts");
    resolveRoot([{ name: "src", isDir: true }]);

    await expect(reveal).resolves.toBe(true);
    await flushPromises();
    expect(w.get('.node[data-path="/proj/src/app.ts"]').classes()).toContain("selected");
  });

  it("returns false for a directory path", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const isFile = await (w.vm as any).revealPath("/proj/src");
    expect(isFile).toBe(false);
  });

  it("returns false for a path outside the root subtree", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const isFile = await (w.vm as any).revealPath("/other/x.ts");
    expect(isFile).toBe(false);
  });

  it("returns false for a non-existent nested path", async () => {
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();
    const isFile = await (w.vm as any).revealPath("/proj/src/missing.ts");
    expect(isFile).toBe(false);
  });

  it("temporarily reveals a requested hidden file without changing the hidden-files setting", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/proj") {
        return [
          { name: ".env", isDir: false },
          { name: ".git", isDir: true },
          { name: "README.md", isDir: false },
        ];
      }
      return [];
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();

    expect(w.find('.node[data-path="/proj/.env"]').exists()).toBe(false);
    const isFile = await (w.vm as any).revealPath("/proj/.env");
    await flushPromises();

    expect(isFile).toBe(true);
    expect(w.get('.node[data-path="/proj/.env"]').classes()).toContain("selected");
    expect(w.find('.node[data-path="/proj/.git"]').exists()).toBe(false);
    expect(w.emitted("toggle-show-hidden")).toBeUndefined();
  });

  it("reveals a file through hidden ancestors while keeping unrelated hidden entries filtered", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/proj") {
        return [
          { name: ".config", isDir: true },
          { name: ".git", isDir: true },
          { name: "README.md", isDir: false },
        ];
      }
      if (path === "/proj/.config") {
        return [
          { name: "settings.json", isDir: false },
          { name: ".secret", isDir: false },
        ];
      }
      return [];
    });
    const w = mount(FileTree, { props: { fs, root: "/proj", showHidden: false } });
    await flushPromises();

    const isFile = await (w.vm as any).revealPath("/proj/.config/settings.json");
    await flushPromises();

    expect(isFile).toBe(true);
    expect(w.get('.node[data-path="/proj/.config/settings.json"]').classes()).toContain("selected");
    expect(w.find('.node[data-path="/proj/.config/.secret"]').exists()).toBe(false);
    expect(w.find('.node[data-path="/proj/.git"]').exists()).toBe(false);
    expect(w.emitted("toggle-show-hidden")).toBeUndefined();
  });
});

describe("FileTree — a source whose listings cap, fail, or refuse", () => {
  // A hand-built bridge rather than the local one: the behaviours below only
  // exist on a source that caps a listing (SFTP does, at 2000 entries) or one
  // where a failed listing is an ordinary outcome rather than a bug.
  function cappingBridge(
    tree: Record<string, { entries: Array<{ name: string; isDir: boolean }>; truncated?: boolean; total?: number }>,
    overrides: Partial<FileSystemBridge> = {},
  ): FileSystemBridge {
    const listDirDetailed = vi.fn(async (path: string) => {
      const node = tree[path];
      if (!node) throw new Error(`no such directory: ${path}`);
      return {
        entries: node.entries,
        truncated: !!node.truncated,
        total: node.total ?? node.entries.length,
      };
    });
    return {
      identity: "capping",
      listDir: async (path: string) => (await listDirDetailed(path)).entries,
      listDirDetailed,
      watchDir: vi.fn(async () => "w"),
      unwatchDir: vi.fn(async () => {}),
      readFile: vi.fn(),
      fileMeta: vi.fn(),
      openExternal: vi.fn(),
      assetUrlFor: vi.fn(),
      onDirChanged: () => () => {},
      writeFile: vi.fn(),
      createFile: vi.fn(),
      rename: vi.fn(),
      remove: vi.fn(),
      mkdir: vi.fn(),
      trash: vi.fn(),
      ...overrides,
    } as unknown as FileSystemBridge;
  }

  it("drops a truncation notice once the directory it describes is collapsed", async () => {
    // The notice names rows on screen. Once the directory is closed those rows
    // are gone and the notice reads as a complaint about the current listing.
    const bridge = cappingBridge({
      "/proj": { entries: [{ name: "big", isDir: true }] },
      "/proj/big": { entries: [{ name: "a", isDir: false }], truncated: true, total: 3000 },
    });
    const w = mount(FileTree, { props: { fs: bridge, root: "/proj", showHidden: false } });
    await flushPromises();

    const big = w.find('.node[data-path="/proj/big"]');
    await big.trigger("click");
    await flushPromises();
    expect(w.find('[data-test="listing-truncated"]').exists()).toBe(true);

    await big.trigger("click");
    await flushPromises();
    expect(w.find('[data-test="listing-truncated"]').exists()).toBe(false);
  });

  it("shows why the root listing failed, and can be retried", async () => {
    const bridge = cappingBridge({});
    const w = mount(FileTree, { props: { fs: bridge, root: "/proj", showHidden: false } });
    await flushPromises();

    const banner = w.find('[data-test="tree-error"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("no such directory: /proj");

    const before = (bridge.listDirDetailed as ReturnType<typeof vi.fn>).mock.calls.length;
    await w.find('[data-test="tree-error-retry"]').trigger("click");
    await flushPromises();
    expect((bridge.listDirDetailed as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before);
  });

  it("tells the user when expanding a directory failed, not just the log", async () => {
    const bridge = cappingBridge({ "/proj": { entries: [{ name: "gone", isDir: true }] } });
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs: bridge, root: "/proj", showHidden: false, context } });
    await flushPromises();

    await w.find('.node[data-path="/proj/gone"]').trigger("click");
    await flushPromises();

    const toast = (context.showToast as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as string;
    expect(toast).toContain("/proj/gone");
    // The directory stays closed rather than pretending to be empty.
    expect(w.find('.node[data-path="/proj/gone"]').exists()).toBe(true);
  });

  it("refuses a directory delete outright when the source will not do it", async () => {
    const refusal = "deleting a directory here would be permanent";
    const bridge = cappingBridge(
      { "/proj": { entries: [{ name: "sub", isDir: true }] }, "/proj/sub": { entries: [] } },
      { dirRemovalRefusal: () => refusal },
    );
    const context = makeStubContext();
    const w = mount(FileTree, { props: { fs: bridge, root: "/proj", showHidden: false, context } });
    await flushPromises();

    await w.find('.node[data-path="/proj/sub"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-delete"]').trigger("click");
    await flushPromises();

    expect(w.find('[data-test="confirm-dialog"]').exists()).toBe(false);
    expect(bridge.remove).not.toHaveBeenCalled();
    expect(context.showToast).toHaveBeenCalledWith(refusal);
  });

  it("still offers a file delete on that same source", async () => {
    const bridge = cappingBridge(
      { "/proj": { entries: [{ name: "one.log", isDir: false }] } },
      { dirRemovalRefusal: () => "no" },
    );
    const w = mount(FileTree, { props: { fs: bridge, root: "/proj", showHidden: false, context: makeStubContext() } });
    await flushPromises();

    await w.find('.node[data-path="/proj/one.log"]').trigger("contextmenu");
    await flushPromises();
    await w.find('[data-test="menu-delete"]').trigger("click");
    await flushPromises();

    expect(w.find('[data-test="confirm-dialog"]').exists()).toBe(true);
  });
});
