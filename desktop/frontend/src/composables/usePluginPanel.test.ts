import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { computed, defineComponent, h, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setPlatformForTests } from "../platform";
import { createFakePlatform } from "../platform/__tests__/_fakePlatform";
import { usePluginConfigStore } from "../plugins/configStore";
import FileExplorer from "../plugins/fileExplorer/FileExplorer.vue";
import { useFileRevealStore } from "../plugins/fileExplorer/fileReveal";
import { usePluginPanel } from "./usePluginPanel";

afterEach(() => __setPlatformForTests(null));

async function mountPanel() {
  const platform = createFakePlatform();
  __setPlatformForTests(platform);
  setActivePinia(createPinia());
  const store = usePluginConfigStore();
  await store.load();
  await store.setEnabled("file-explorer", true);
  vi.mocked(platform.pluginHost!.fs.listDir).mockResolvedValue([{ name: "file.txt", isDir: false }]);
  const save = vi.mocked(platform.pluginHost!.setPluginConfig);
  save.mockClear();
  const activeSessionId = ref<string | null>("a");
  const openSessionIds = ref(new Set(["a", "b"]));
  const wrapper = mount(defineComponent({
    setup() {
      const terminalThemeId = computed(() => "classic" as const);
      const activeIsRemote = computed(() => false);
      const panel = usePluginPanel({ terminalThemeId, activeSessionId, openSessionIds, activeIsRemote });
      const context = {
        activePane: ref(null), activeSessionId: computed(() => activeSessionId.value),
        activeIsRemote, activeSessionConnection: computed(() => null),
        activeEndpoint: computed(() => null), activeCwd: computed(() => "/project"),
        terminalThemeId, send: vi.fn(), showToast: vi.fn(),
      };
      return () => h("div", [
        h("button", { class: "toggle", onClick: panel.togglePanel }),
        panel.panelMounted.value
          ? h(FileExplorer, { context, style: { display: panel.panelCollapsed.value ? "none" : "" } })
          : null,
      ]);
    },
  }), { attachTo: document.body, global: { stubs: { FileEditor: true } } });
  const visible = () => wrapper.find(".file-explorer").exists() && wrapper.get(".file-explorer").isVisible();
  async function selectScope(scope: "global" | "session") {
    await wrapper.get('[data-test="file-actions-menu"]').trigger("click");
    const option = wrapper.get(`[data-test="panel-scope-${scope}"]`);
    expect(option.attributes("aria-pressed")).toBe("false");
    expect(wrapper.findAll('.panel-scope [aria-pressed="true"]')).toHaveLength(1);
    await option.trigger("click");
    await flushPromises();
    expect(wrapper.find(".header-menu").exists()).toBe(false);
  }
  return { wrapper, activeSessionId, openSessionIds, visible, selectScope, save };
}

describe("file explorer panel visibility", () => {
  it("defaults to global, then independently remembers open sessions and returns to global", async () => {
    const { wrapper, activeSessionId, visible, selectScope, save } = await mountPanel();
    try {
      await wrapper.get(".toggle").trigger("click");
      await flushPromises();
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(false);
      await wrapper.get(".toggle").trigger("click");
      await flushPromises();
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(true);
      await selectScope("session");
      expect(visible()).toBe(true);
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
        fileExplorer: expect.objectContaining({ panelPerSession: true }),
      }));
      save.mockClear();
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(false);
      await wrapper.get(".toggle").trigger("click");
      expect(visible()).toBe(true);
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(true);
      await wrapper.get(".toggle").trigger("click");
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(true);
      expect(save).not.toHaveBeenCalled();
      await selectScope("global");
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  it("opens only the active session for a terminal reveal and forgets closed sessions", async () => {
    const { wrapper, activeSessionId, openSessionIds, visible, selectScope, save } = await mountPanel();
    try {
      await selectScope("session");
      await wrapper.get(".toggle").trigger("click");
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(false);
      save.mockClear();
      useFileRevealStore().request("/project/file.txt");
      await flushPromises();
      expect(visible()).toBe(true);
      expect(wrapper.get(".file-tabs .active").text()).toContain("file.txt");
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(false);
      openSessionIds.value = new Set(["a"]);
      await flushPromises();
      openSessionIds.value = new Set(["a", "b"]);
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(false);
      expect(save).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps unsaved local edits mounted when switching to a collapsed local session", async () => {
    const { wrapper, activeSessionId, visible, selectScope } = await mountPanel();
    try {
      await selectScope("session");
      useFileRevealStore().request("/project/file.txt");
      await flushPromises();
      const editor = wrapper.getComponent({ name: "FileEditor" });
      editor.vm.$emit("dirty-change", true);
      await flushPromises();
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(false);
      expect(wrapper.find(".tree-scroll .tree-wrap").exists()).toBe(false);
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(true);
      expect(wrapper.getComponent({ name: "FileEditor" }).vm).toBe(editor.vm);
      expect(wrapper.find('[data-test="dirty-dot"]').exists()).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  it("dismisses scope choices with Escape and discards a failed switch", async () => {
    const { wrapper, activeSessionId, visible, selectScope, save } = await mountPanel();
    try {
      await wrapper.get('[data-test="file-actions-menu"]').trigger("click");
      await wrapper.get('[data-test="panel-scope-session"]').trigger("keydown", { key: "Escape" });
      expect(wrapper.find(".header-menu").exists()).toBe(false);
      expect(save).not.toHaveBeenCalled();

      save.mockRejectedValueOnce(new Error("cannot save"));
      await selectScope("session");
      activeSessionId.value = "b";
      await flushPromises();
      expect(visible()).toBe(true);
      await selectScope("session");
      activeSessionId.value = "a";
      await flushPromises();
      expect(visible()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });
});
