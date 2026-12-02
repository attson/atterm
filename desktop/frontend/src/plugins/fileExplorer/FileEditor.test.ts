import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { defineComponent } from "vue";
import FileEditor from "./FileEditor.vue";
import { __setPlatformForTests } from "../../platform";
import { createFakePlatform } from "../../platform/__tests__/_fakePlatform";
import { createLocalFSBridge, type FileSystemBridge } from "./fsBridge";

let platform: ReturnType<typeof createFakePlatform>;
let fs: FileSystemBridge;

beforeEach(() => {
  vi.clearAllMocks();
  platform = createFakePlatform();
  __setPlatformForTests(platform);
  fs = createLocalFSBridge(platform.pluginHost!, platform.events);
});
afterEach(() => __setPlatformForTests(null));

function mountFE(path: string, meta: { size: number; isBinary: boolean }) {
  (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    path, size: meta.size, modTime: 1, isBinary: meta.isBinary,
  });
  return mount(FileEditor, {
    props: { fs, path, showLineNumbers: false, theme: "dimmed", viewMode: "code" },
    global: {
      stubs: {
        CodeEditor: { template: '<div data-test="kind-code" />' },
        ImagePreview: { template: '<div data-test="kind-image" />' },
        MediaPreview: { template: '<div data-test="kind-media" />' },
        PdfPreview: { template: '<div data-test="kind-pdf" />' },
        MarkdownPreview: { template: '<div data-test="kind-markdown" />' },
        BinaryBanner: { template: '<div data-test="kind-banner" />' },
      },
    },
  });
}

describe("FileEditor (dispatcher)", () => {
  it("routes .png to ImagePreview", async () => {
    const w = mountFE("/x/photo.png", { size: 1000, isBinary: true });
    await flushPromises();
    expect(w.find('[data-test="kind-image"]').exists()).toBe(true);
  });

  it("routes .mp4 to MediaPreview", async () => {
    const w = mountFE("/x/clip.mp4", { size: 100_000, isBinary: true });
    await flushPromises();
    expect(w.find('[data-test="kind-media"]').exists()).toBe(true);
  });

  it("routes .mp3 to MediaPreview", async () => {
    const w = mountFE("/x/track.mp3", { size: 100_000, isBinary: true });
    await flushPromises();
    expect(w.find('[data-test="kind-media"]').exists()).toBe(true);
  });

  it("routes .pdf to PdfPreview", async () => {
    const w = mountFE("/x/doc.pdf", { size: 200_000, isBinary: true });
    await flushPromises();
    expect(w.find('[data-test="kind-pdf"]').exists()).toBe(true);
  });

  it("routes .go to CodeEditor", async () => {
    const w = mountFE("/x/main.go", { size: 500, isBinary: false });
    await flushPromises();
    expect(w.find('[data-test="kind-code"]').exists()).toBe(true);
  });

  it("forwards file navigation to CodeEditor", async () => {
    const path = "/x/main.go";
    const navigation = { requestId: 7, path, line: 12, column: 4 };
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path, size: 500, modTime: 1, isBinary: false,
    });
    const CodeEditorStub = defineComponent({
      name: "CodeEditor",
      props: ["navigation"],
      template: '<div data-test="kind-code" />',
    });
    const w = mount(FileEditor, {
      props: {
        fs, path, showLineNumbers: false, theme: "dimmed", viewMode: "code", navigation,
      },
      global: { stubs: { CodeEditor: CodeEditorStub } },
    });
    await flushPromises();

    expect(w.getComponent(CodeEditorStub).props("navigation")).toEqual(navigation);
  });

  it("forwards the editor line-number toggle to its configuration owner", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/x/main.go", size: 10, modTime: 1, isBinary: false,
    });
    const w = mount(FileEditor, {
      props: { fs, path: "/x/main.go", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: {
        stubs: {
          CodeEditor: {
            emits: ["toggle-show-line-numbers"],
            template: '<button data-test="toggle-lines" @click="$emit(\'toggle-show-line-numbers\', true)" />',
          },
        },
      },
    });
    await flushPromises();

    await w.find('[data-test="toggle-lines"]').trigger("click");

    expect(w.emitted("toggle-show-line-numbers")).toEqual([[true]]);
  });

  it("routes unknown-binary to BinaryBanner", async () => {
    const w = mountFE("/x/blob.dat", { size: 200, isBinary: true });
    await flushPromises();
    expect(w.find('[data-test="kind-banner"]').exists()).toBe(true);
  });

  it("routes svg to CodeEditor when viewMode=code", async () => {
    const w = mountFE("/x/logo.svg", { size: 200, isBinary: false });
    await flushPromises();
    expect(w.find('[data-test="kind-code"]').exists()).toBe(true);
  });

  it("routes .md to MarkdownPreview when viewMode=render", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/x/README.md", size: 500, modTime: 1, isBinary: false,
    });
    const w = mount(FileEditor, {
      props: { fs, path: "/x/README.md", showLineNumbers: false, theme: "dimmed", viewMode: "render" },
      global: {
        stubs: {
          CodeEditor: { template: '<div data-test="kind-code" />' },
          ImagePreview: { template: '<div data-test="kind-image" />' },
          MediaPreview: { template: '<div data-test="kind-media" />' },
          PdfPreview: { template: '<div data-test="kind-pdf" />' },
          MarkdownPreview: { template: '<div data-test="kind-markdown" />' },
          BinaryBanner: { template: '<div data-test="kind-banner" />' },
        },
      },
    });
    await flushPromises();
    expect(w.find('[data-test="kind-markdown"]').exists()).toBe(true);
  });

  it("routes .md to CodeEditor when viewMode=code", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/x/README.md", size: 500, modTime: 1, isBinary: false,
    });
    const w = mount(FileEditor, {
      props: { fs, path: "/x/README.md", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: {
        stubs: {
          CodeEditor: { template: '<div data-test="kind-code" />' },
          ImagePreview: { template: '<div data-test="kind-image" />' },
          MediaPreview: { template: '<div data-test="kind-media" />' },
          PdfPreview: { template: '<div data-test="kind-pdf" />' },
          MarkdownPreview: { template: '<div data-test="kind-markdown" />' },
          BinaryBanner: { template: '<div data-test="kind-banner" />' },
        },
      },
    });
    await flushPromises();
    expect(w.find('[data-test="kind-code"]').exists()).toBe(true);
  });

  it("routes svg to ImagePreview when viewMode=render", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      path: "/x/logo.svg", size: 200, modTime: 1, isBinary: false,
    });
    const w = mount(FileEditor, {
      props: { fs, path: "/x/logo.svg", showLineNumbers: false, theme: "dimmed", viewMode: "render" },
      global: {
        stubs: {
          CodeEditor: { template: '<div data-test="kind-code" />' },
          ImagePreview: { template: '<div data-test="kind-image" />' },
          MediaPreview: { template: '<div data-test="kind-media" />' },
          PdfPreview: { template: '<div data-test="kind-pdf" />' },
          BinaryBanner: { template: '<div data-test="kind-banner" />' },
        },
      },
    });
    await flushPromises();
    expect(w.find('[data-test="kind-image"]').exists()).toBe(true);
  });

  it("shows error banner when fileMeta rejects", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("fs broken"),
    );
    const w = mount(FileEditor, {
      props: { fs, path: "/x/main.go", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: {
        stubs: {
          CodeEditor: { template: '<div data-test="kind-code" />' },
          ImagePreview: { template: '<div data-test="kind-image" />' },
          MediaPreview: { template: '<div data-test="kind-media" />' },
          PdfPreview: { template: '<div data-test="kind-pdf" />' },
          BinaryBanner: { template: '<div data-test="kind-banner" />' },
        },
      },
    });
    await flushPromises();
    expect(w.find(".err").exists()).toBe(true);
    expect(w.text()).toContain("fs broken");
    expect(w.find('[data-test="kind-code"]').exists()).toBe(false);
  });

  // Until fileMeta answers, every kind branch is false and the host renders a
  // bare background — indistinguishable from "the file is empty" or "the
  // preview silently died". Any stall or empty-message rejection therefore
  // reads to the user as a blank pane with no way to tell what went wrong.
  it("shows a loading banner while fileMeta is still in flight", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise(() => {}),
    );
    const w = mount(FileEditor, {
      props: { fs, path: "/x/.env", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: { stubs: { CodeEditor: { template: '<div data-test="kind-code" />' } } },
    });
    await flushPromises();
    expect(w.find('[data-test="kind-pending"]').exists()).toBe(true);
    expect(w.text().trim()).not.toBe("");
  });

  it("still surfaces a rejection that carries no message", async () => {
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error(""),
    );
    const w = mount(FileEditor, {
      props: { fs, path: "/x/.env", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: { stubs: { CodeEditor: { template: '<div data-test="kind-code" />' } } },
    });
    await flushPromises();
    expect(w.find(".err").exists()).toBe(true);
    expect(w.text().trim()).not.toBe("");
  });

  it("does not let a stale fileMeta response replace the newer file kind", async () => {
    let resolveFirst!: (value: { path: string; size: number; modTime: number; isBinary: boolean }) => void;
    (platform.pluginHost!.fs.fileMeta as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
      if (path === "/x/first.bin") {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ path, size: 10, modTime: 2, isBinary: false });
    });
    const w = mount(FileEditor, {
      props: { fs, path: "/x/first.bin", showLineNumbers: false, theme: "dimmed", viewMode: "code" },
      global: {
        stubs: {
          CodeEditor: { template: '<div data-test="kind-code" />' },
          ImagePreview: { template: '<div data-test="kind-image" />' },
          MediaPreview: { template: '<div data-test="kind-media" />' },
          PdfPreview: { template: '<div data-test="kind-pdf" />' },
          MarkdownPreview: { template: '<div data-test="kind-markdown" />' },
          BinaryBanner: { template: '<div data-test="kind-banner" />' },
        },
      },
    });
    await flushPromises();
    await w.setProps({ path: "/x/second.txt" });
    await flushPromises();
    resolveFirst({ path: "/x/first.bin", size: 10, modTime: 1, isBinary: true });
    await flushPromises();

    expect(w.find('[data-test="kind-code"]').exists()).toBe(true);
    expect(w.find('[data-test="kind-banner"]').exists()).toBe(false);
  });
});
