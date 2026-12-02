import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computed, defineComponent, h, ref, shallowRef } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import FileExplorer from "./FileExplorer.vue";
import source from "./FileExplorer.vue?raw";
import SelectDropdown from "../../components/SelectDropdown.vue";
import { __setPlatformForTests } from "../../platform";
import { createFakePlatform } from "../../platform/__tests__/_fakePlatform";
import { useFileRevealStore } from "./fileReveal";
import type { SessionConnection } from "../../lib/connection";
import type { PluginContext } from "../types";

describe("FileExplorer filesystem bridge", () => {
  const platform = createFakePlatform();

  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    __setPlatformForTests(platform);
  });

  afterEach(() => {
    __setPlatformForTests(null);
  });

  it("uses the project dropdown with a compact file-explorer theme", () => {
    expect(source).toContain("import SelectDropdown");
    expect(source).toContain("<SelectDropdown");
    expect(source).not.toContain("<select");
    expect(source).toMatch(/\.sort-select :deep\(\.trigger\)\s*\{[^}]*height:\s*24px;/s);
    expect(source).toMatch(/\.sort-select :deep\(\.menu\)\s*\{[^}]*background:\s*var\(--ed-editor-bg/s);
  });

  it("uses the active remote connection to render the remote directory", async () => {
    const sendFSRequest = vi.fn().mockResolvedValue({
      request_id: "list-root",
      ok: true,
      entries: [{ name: "remote-only.txt", isDir: false }],
    });
    const connection = {
      sendFSRequest,
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "remote-session"),
      activeIsRemote: computed(() => true),
      activeSessionConnection: computed(() => connection),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/remote/project"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();

    const sortDropdown = wrapper.getComponent(SelectDropdown);
    expect(sortDropdown.props("modelValue")).toBe("name");
    expect(sortDropdown.props("options")).toEqual([
      { value: "name", label: "Name" },
      { value: "modified", label: "Modified" },
      { value: "size", label: "Size" },
    ]);

    expect(sendFSRequest).toHaveBeenCalledWith({ op: "list_dir", path: "/remote/project" });
    expect(platform.pluginHost!.fs.listDir).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("remote-only.txt");
  });

  it("refreshes a remote directory from the toolbar without using the local filesystem", async () => {
    const sendFSRequest = vi.fn()
      .mockResolvedValueOnce({ ok: true, entries: [{ name: "before.txt", isDir: false }] })
      .mockResolvedValueOnce({ ok: true, entries: [{ name: "after.txt", isDir: false }] });
    const connection = { sendFSRequest, onFSEvent: vi.fn(() => () => {}) } as unknown as SessionConnection;
    const context: PluginContext = {
      activePane: ref(null), activeSessionId: computed(() => "remote-session"),
      activeIsRemote: computed(() => true), activeSessionConnection: computed(() => connection),
      activeEndpoint: computed(() => null), activeCwd: computed(() => "/remote/project"),
      terminalThemeId: computed(() => "classic"), send: vi.fn(), showToast: vi.fn(),
    };
    const wrapper = mount(FileExplorer, { props: { context } });
    try {
      await flushPromises();
      expect(wrapper.text()).toContain("before.txt");
      await wrapper.get('[data-test="refresh-tree"]').trigger("click");
      await flushPromises();
      expect(wrapper.text()).toContain("after.txt");
      expect(wrapper.text()).not.toContain("before.txt");
      expect(sendFSRequest).toHaveBeenCalledTimes(2);
      expect(sendFSRequest).toHaveBeenLastCalledWith({ op: "list_dir", path: "/remote/project" });
      expect(platform.pluginHost!.fs.listDir).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it("opens recursive filename search in an overlay while keeping the directory tree visible", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/local") {
        return [
          { name: "src", isDir: true },
          { name: "README.md", isDir: false },
        ];
      }
      if (path === "/local/src") {
        return [{ name: "nested-search.ts", isDir: false }];
      }
      return [];
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/local"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const FileEditorStub = defineComponent({
      name: "FileEditor",
      props: ["path", "navigation"],
      setup() {
        return () => h("div", { "data-test": "file-editor-stub" });
      },
    });
    useFileRevealStore().request({ path: "/local/README.md", line: 12 });

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileEditor: FileEditorStub } },
    });
    await flushPromises();
    expect(wrapper.getComponent(FileEditorStub).props("navigation")).toMatchObject({ line: 12 });
    await wrapper.find('[data-test="file-search-trigger"]').trigger("click");
    await wrapper.find('[data-test="file-name-search"]').setValue("search");
    await flushPromises();

    expect(wrapper.find('[data-test="file-search-overlay"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("nested-search.ts");
    expect(wrapper.find(".tree-scroll").text()).toContain("README.md");

    await wrapper.find('[data-test="file-search-result"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="file-search-overlay"]').exists()).toBe(false);
    expect(wrapper.find(".tree-scroll").text()).toContain("README.md");
    expect(wrapper.getComponent(FileEditorStub).props("navigation")).toBeNull();

    useFileRevealStore().request({ path: "/local/README.md", line: 15 });
    await flushPromises();
    expect(wrapper.getComponent(FileEditorStub).props("navigation")).toMatchObject({ line: 15 });

    await wrapper.get(".file-explorer").trigger("keydown", { key: "Tab", ctrlKey: true });
    expect(wrapper.getComponent(FileEditorStub).props("navigation")).toBeNull();
  });

  it("waits for the initial tree load before revealing a terminal file link", async () => {
    const target = "/home/attson/Music/demo.mp4";
    let resolveRoot!: (entries: Array<{ name: string; isDir: boolean }>) => void;
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/home/attson") {
        return new Promise((resolve) => { resolveRoot = resolve; });
      }
      if (path === "/home/attson/Music") {
        return Promise.resolve([{ name: "demo.mp4", isDir: false }]);
      }
      return Promise.resolve([]);
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/home/attson"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, { props: { context } });
    await Promise.resolve();
    expect(revealStore.pending).toEqual({ path: target });

    resolveRoot([{ name: "Music", isDir: true }]);
    await flushPromises();

    expect(revealStore.pending).toBeNull();
    expect(wrapper.get(`.node[data-path="${target}"]`).classes()).toContain("selected");
    expect(wrapper.text()).toContain("demo.mp4");
  });

  it("opens a terminal file location in source view and forwards its navigation", async () => {
    const target = "/workspace/README.md";
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/workspace") return [{ name: "README.md", isDir: false }];
      return [];
    });
    const FileEditorStub = defineComponent({
      name: "FileEditor",
      props: ["path", "viewMode", "navigation"],
      setup() {
        return () => h("div", { "data-test": "file-editor-stub" });
      },
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/workspace"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    const requestId = revealStore.request({ path: target, line: 12 });

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileEditor: FileEditorStub } },
    });
    await flushPromises();

    const editor = wrapper.getComponent(FileEditorStub);
    expect(revealStore.pending).toBeNull();
    expect(editor.props("path")).toBe(target);
    expect(editor.props("viewMode")).toBe("code");
    expect(editor.props("navigation")).toEqual({ requestId, path: target, line: 12 });
  });

  it("keeps a terminal file reveal pending until the session cwd and tree are ready", async () => {
    const target = "/workspace/src/app.ts";
    const activeCwd = ref<string | null>(null);
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
      if (path === "/workspace") return [{ name: "src", isDir: true }];
      if (path === "/workspace/src") return [{ name: "app.ts", isDir: false }];
      return [];
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileEditor: true } },
    });
    await flushPromises();

    expect(revealStore.pending).toEqual({ path: target });

    activeCwd.value = "/workspace";
    await flushPromises();

    expect(revealStore.pending).toBeNull();
    expect(wrapper.get(`.node[data-path="${target}"]`).classes()).toContain("selected");
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(true);
  });

  it("processes repeated requests for the same path without letting the older reveal consume the newer one", async () => {
    const target = "/workspace/app.ts";
    let resolveFirst!: (isFile: boolean) => void;
    let resolveSecond!: (isFile: boolean) => void;
    const revealPath = vi.fn()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveSecond = resolve; }));
    const FileTreeStub = defineComponent({
      name: "FileTree",
      setup(_props, { expose }) {
        expose({ revealPath, refresh: vi.fn(), refreshDir: vi.fn(), collapseAll: vi.fn() });
        return () => h("div", { "data-test": "file-tree-stub" });
      },
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/workspace"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileTree: FileTreeStub, FileEditor: true } },
    });
    await flushPromises();
    expect(revealPath).toHaveBeenCalledTimes(1);

    revealStore.request(target);
    await flushPromises();
    expect(revealPath).toHaveBeenCalledTimes(2);

    resolveFirst(false);
    await flushPromises();
    expect(revealStore.pending).toEqual({ path: target });
    expect(context.showToast).not.toHaveBeenCalled();

    resolveSecond(true);
    await flushPromises();
    expect(revealStore.pending).toBeNull();
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(true);
  });

  it("does not let a reveal started for an old root consume the current request", async () => {
    const target = "/workspace-a/app.ts";
    const activeCwd = ref("/workspace-a");
    let resolveFirst!: (isFile: boolean) => void;
    let resolveSecond!: (isFile: boolean) => void;
    const revealPath = vi.fn()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveSecond = resolve; }));
    const FileTreeStub = defineComponent({
      name: "FileTree",
      setup(_props, { expose }) {
        expose({ revealPath, refresh: vi.fn(), refreshDir: vi.fn(), collapseAll: vi.fn() });
        return () => h("div", { "data-test": "file-tree-stub" });
      },
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileTree: FileTreeStub, FileEditor: true } },
    });
    await flushPromises();
    expect(revealPath).toHaveBeenCalledTimes(1);

    activeCwd.value = "/workspace-b";
    await flushPromises();
    expect(revealPath).toHaveBeenCalledTimes(2);

    resolveFirst(true);
    await flushPromises();
    expect(revealStore.pending).toEqual({ path: target });
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(false);

    resolveSecond(true);
    await flushPromises();
    expect(revealStore.pending).toBeNull();
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(true);
  });

  it("surfaces a terminal file reveal that cannot locate a file", async () => {
    const target = "/workspace/missing.ts";
    const revealPath = vi.fn().mockResolvedValue(false);
    const FileTreeStub = defineComponent({
      name: "FileTree",
      setup(_props, { expose }) {
        expose({ revealPath, refresh: vi.fn(), refreshDir: vi.fn(), collapseAll: vi.fn() });
        return () => h("div", { "data-test": "file-tree-stub" });
      },
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/workspace"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileTree: FileTreeStub, FileEditor: true } },
    });
    await flushPromises();

    expect(revealStore.pending).toBeNull();
    expect(context.showToast).toHaveBeenCalledWith("Failed to open link");
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(false);
  });

  it("surfaces an error thrown while revealing a terminal file", async () => {
    const target = "/workspace/broken.ts";
    const revealPath = vi.fn().mockRejectedValue(new Error("listing failed"));
    const FileTreeStub = defineComponent({
      name: "FileTree",
      setup(_props, { expose }) {
        expose({ revealPath, refresh: vi.fn(), refreshDir: vi.fn(), collapseAll: vi.fn() });
        return () => h("div", { "data-test": "file-tree-stub" });
      },
    });
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/workspace"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const revealStore = useFileRevealStore();
    revealStore.request(target);

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileTree: FileTreeStub, FileEditor: true } },
    });
    await flushPromises();

    expect(revealStore.pending).toBeNull();
    expect(context.showToast).toHaveBeenCalledWith("Failed to open link");
    expect(wrapper.findComponent({ name: "FileEditor" }).exists()).toBe(false);
  });

  it("keeps both directory tree and editor mounted after opening a file", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: "README.md", isDir: false },
    ]);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/local"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, {
      props: { context },
      global: { stubs: { FileEditor: true } },
    });
    await flushPromises();

    await wrapper.find('.node[data-type="file"]').trigger("click");
    expect(wrapper.find(".tree-pane").exists()).toBe(true);
    expect(wrapper.find(".editor-pane").exists()).toBe(true);
    expect(wrapper.find('[data-test="file-explorer-back"]').exists()).toBe(false);
  });

  it("hides and restores the directory tree without unmounting it", async () => {
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: "README.md", isDir: false },
    ]);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "local-session"),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => null),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/local"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };
    const wrapper = mount(FileExplorer, { props: { context }, attachTo: document.body });
    await flushPromises();

    const tree = wrapper.get(".tree-pane");
    expect(tree.isVisible()).toBe(true);
    await wrapper.get('[data-test="hide-file-tree"]').trigger("click");
    expect(tree.isVisible()).toBe(false);
    expect(wrapper.find(".divider").exists()).toBe(false);
    expect(wrapper.get('[data-test="show-file-tree"]').attributes("aria-label")).toBe("Show directory tree");

    await wrapper.get('[data-test="show-file-tree"]').trigger("click");
    expect(tree.isVisible()).toBe(true);
    expect(wrapper.find('[data-test="show-file-tree"]').exists()).toBe(false);
    expect(wrapper.find(".divider").exists()).toBe(true);
    expect(wrapper.find('.node[data-path="/local/README.md"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("rebinds a remote bridge when its connection is replaced for the same session", async () => {
    const sessionID = ref<string | null>("remote-session");
    const firstUnsubscribe = vi.fn();
    const first = {
      sendFSRequest: vi.fn().mockResolvedValue({
        request_id: "first", ok: true, entries: [{ name: "first.txt", isDir: false }],
      }),
      onFSEvent: vi.fn(() => firstUnsubscribe),
    } as unknown as SessionConnection;
    const second = {
      sendFSRequest: vi.fn().mockResolvedValue({
        request_id: "second", ok: true, entries: [{ name: "second.txt", isDir: false }],
      }),
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const activeConnection = shallowRef<SessionConnection | null>(first);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => sessionID.value),
      activeIsRemote: computed(() => true),
      activeSessionConnection: computed(() => activeConnection.value),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => "/remote/project"),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();
    activeConnection.value = second;
    await flushPromises();

    expect(second.sendFSRequest).toHaveBeenCalledWith({ op: "list_dir", path: "/remote/project" });
    expect(firstUnsubscribe).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("second.txt");
  });

  it("preserves a pinned root when the same remote session reconnects", async () => {
    const activeCwd = ref<string | null>("/remote");
    const first = {
      sendFSRequest: vi.fn().mockResolvedValue({ request_id: "first", ok: true, entries: [] }),
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const second = {
      sendFSRequest: vi.fn().mockResolvedValue({ request_id: "second", ok: true, entries: [] }),
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const activeConnection = shallowRef<SessionConnection | null>(first);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "remote-session"),
      activeIsRemote: computed(() => true),
      activeSessionConnection: computed(() => activeConnection.value),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();
    await wrapper.find('[data-test="file-actions-menu"]').trigger("click");
    await wrapper.find('[data-test="file-pin-action"]').trigger("click");
    activeCwd.value = "/new-cwd";
    activeConnection.value = second;
    await flushPromises();

    await wrapper.find('[data-test="file-actions-menu"]').trigger("click");
    expect(wrapper.find('[data-test="file-pin-action"]').text()).toContain("Unpin");
    expect(wrapper.find(".root-path").text()).toBe("/remote");
  });

  it("keeps the local bridge and pinned root when switching local sessions", async () => {
    const activeSessionID = ref<string | null>("local-one");
    const activeConnection = shallowRef<SessionConnection | null>({} as SessionConnection);
    const activeCwd = ref<string | null>("/local/one");
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => activeSessionID.value),
      activeIsRemote: computed(() => false),
      activeSessionConnection: computed(() => activeConnection.value),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();
    await wrapper.find('[data-test="file-actions-menu"]').trigger("click");
    await wrapper.find('[data-test="file-pin-action"]').trigger("click");

    activeSessionID.value = "local-two";
    activeConnection.value = {} as SessionConnection;
    activeCwd.value = "/local/two";
    await flushPromises();

    expect(wrapper.find(".root-path").text()).toBe("/local/one");
    expect(platform.pluginHost!.fs.listDir).toHaveBeenCalledTimes(1);
    expect(platform.events.on).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a local cwd while a remote bridge has no cwd", async () => {
    const activeIsRemote = ref(false);
    const activeSessionID = ref<string | null>("local-session");
    const activeCwd = ref<string | null>("/local");
    const remoteSendFSRequest = vi.fn();
    const remoteConnection = {
      sendFSRequest: remoteSendFSRequest,
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const activeConnection = shallowRef<SessionConnection | null>(null);
    (platform.pluginHost!.fs.listDir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => activeSessionID.value),
      activeIsRemote: computed(() => activeIsRemote.value),
      activeSessionConnection: computed(() => activeConnection.value),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();
    expect(platform.pluginHost!.fs.listDir).toHaveBeenCalledWith("/local");

    activeCwd.value = null;
    activeSessionID.value = "remote-session";
    activeConnection.value = remoteConnection;
    activeIsRemote.value = true;
    await flushPromises();

    expect(remoteSendFSRequest).not.toHaveBeenCalled();
    expect(wrapper.find(".tree-scroll .placeholder").exists()).toBe(true);
    expect(wrapper.find(".root-path").text()).not.toBe("/local");
  });

  it("keeps a remote cwd fallback when that same remote identity briefly has no cwd", async () => {
    const activeCwd = ref<string | null>("/remote");
    const sendFSRequest = vi.fn().mockResolvedValue({ request_id: "root", ok: true, entries: [] });
    const connection = {
      sendFSRequest,
      onFSEvent: vi.fn(() => () => {}),
    } as unknown as SessionConnection;
    const context: PluginContext = {
      activePane: ref(null),
      activeSessionId: computed(() => "remote-session"),
      activeIsRemote: computed(() => true),
      activeSessionConnection: computed(() => connection),
      activeEndpoint: computed(() => null),
      activeCwd: computed(() => activeCwd.value),
      terminalThemeId: computed(() => "classic"),
      send: vi.fn(),
      showToast: vi.fn(),
    };

    const wrapper = mount(FileExplorer, { props: { context } });
    await flushPromises();
    activeCwd.value = null;
    await flushPromises();

    expect(wrapper.find(".root-path").text()).toBe("/remote");
    expect(wrapper.find(".tree-scroll .placeholder").exists()).toBe(false);
    expect(sendFSRequest).toHaveBeenCalledWith({ op: "list_dir", path: "/remote" });
  });
});
