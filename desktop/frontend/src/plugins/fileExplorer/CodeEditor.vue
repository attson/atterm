<script lang="ts" setup>
import { nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  redoDepth,
  selectAll,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import {
  ClipboardPaste,
  Copy,
  FolderSearch,
  ListOrdered,
  Redo2,
  Save,
  Scissors,
  TextSelect,
  Undo2,
} from "lucide-vue-next";
import { languageForPath } from "./languageMap";
import { highlightExtensionFor } from "./highlight";
import { useI18n } from "../../i18n/useI18n";
import type { FileSystemBridge } from "./fsBridge";
import { usePlatform } from "../../platform";
import { copyTextToClipboard } from "../../lib/terminalCopy";
import { clampContextMenuPosition } from "../../lib/terminalContextMenu";
import { errText, logWarn } from "../../lib/log";
import type { FileNavigation } from "../../lib/fileLocation";

const { t } = useI18n();
const platform = usePlatform();

const MAX_BYTES_FRONTEND = 2 * 1024 * 1024;

const props = withDefaults(defineProps<{
  fs: FileSystemBridge;
  path: string;
  showLineNumbers: boolean;
  readOnly?: boolean;
  theme: "dimmed" | "light";
  showToast?: (message: string) => void;
  navigation?: FileNavigation | null;
}>(), { readOnly: false, showToast: undefined, navigation: null });

const emit = defineEmits<{
  (e: "dirty-change", dirty: boolean): void;
  (e: "toggle-show-line-numbers", value: boolean): void;
}>();

const host = ref<HTMLDivElement | null>(null);
const state = ref<"loading" | "tooLarge" | "binary" | "ok" | "error">("loading");
const errorMsg = ref<string>("");
const reloadPending = ref(false);
const loadedAt = ref<number | null>(null);
const dirty = ref(false);
const conflict = ref<{ currentModTime: number } | null>(null);
const saveError = ref<string>("");
const cursor = ref({ line: 1, column: 1 });
const saveState = ref<"idle" | "saving" | "saved">("idle");
type EditorMenuState = {
  x: number;
  y: number;
  hasSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
};
const contextMenu = ref<EditorMenuState | null>(null);
const contextMenuEl = ref<HTMLElement | null>(null);
const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

let view: EditorView | null = null;
let off: (() => void) | null = null;
let disposed = false;
let loadGeneration = 0;
let originalText = "";
const lineNumbersCompartment = new Compartment();

function isCurrent(
  fs: FileSystemBridge,
  path: string,
  readOnly: boolean,
  theme: "dimmed" | "light",
  request: number,
): boolean {
  return !disposed
    && loadGeneration === request
    && props.fs === fs
    && props.path === path
    && props.readOnly === readOnly
    && props.theme === theme;
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined" || !host.value) return fallback;
  return getComputedStyle(host.value).getPropertyValue(name).trim() || fallback;
}

function decodeFileBytes(data: unknown): string {
  let bytes: Uint8Array;
  if (typeof data === "string") {
    const bin = atob(data);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else if (data instanceof Uint8Array) {
    bytes = data;
  } else if (Array.isArray(data)) {
    bytes = new Uint8Array(data as number[]);
  } else {
    throw new Error(t("plugins.fileExplorer.unexpectedContentType"));
  }
  return new TextDecoder().decode(bytes);
}

function makeThemeExt(theme: "dimmed" | "light"): Extension {
  return EditorView.theme(
    {
      "&": {
        backgroundColor: cssVar("--ed-editor-bg", "#22272e"),
        color: cssVar("--ed-editor-fg", "#adbac7"),
        height: "100%",
      },
      ".cm-gutters": {
        backgroundColor: cssVar("--ed-gutter-bg", "#22272e"),
        color: cssVar("--ed-gutter-fg", "#545d68"),
        border: "none",
      },
      ".cm-activeLine": { backgroundColor: "transparent" },
      ".cm-activeLineGutter": { backgroundColor: "transparent" },
      ".cm-content": {
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        fontSize: "13px",
        padding: "8px 0",
      },
      ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px" },
    },
    { dark: theme !== "light" },
  );
}

function setDirty(next: boolean) {
  if (dirty.value === next) return;
  dirty.value = next;
  emit("dirty-change", next);
}

function updateCursor(next: EditorView) {
  const pos = next.state.selection.main.head;
  const line = next.state.doc.lineAt(pos);
  cursor.value = { line: line.number, column: pos - line.from + 1 };
}

function applyNavigation(navigation: FileNavigation | null | undefined) {
  if (!view || !navigation || navigation.path !== props.path) return;
  const lineNumber = Math.max(1, Math.min(navigation.line, view.state.doc.lines));
  const line = view.state.doc.line(lineNumber);
  const column = Math.max(1, navigation.column ?? 1);
  const pos = Math.min(line.to, line.from + column - 1);
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

function closeContextMenu() {
  contextMenu.value = null;
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") closeContextMenu();
}

function openContextMenu(event: MouseEvent) {
  event.preventDefault();
  if (!view || state.value !== "ok") return;
  const selection = view.state.selection.main;
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    hasSelection: selection.from !== selection.to,
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
  };
  void nextTick(() => {
    if (!contextMenu.value || !contextMenuEl.value) return;
    const rect = contextMenuEl.value.getBoundingClientRect();
    const pos = clampContextMenuPosition(
      contextMenu.value.x,
      contextMenu.value.y,
      rect.width,
      rect.height,
    );
    contextMenu.value = { ...contextMenu.value, x: pos.left, y: pos.top };
  });
}

function selectedText(editorState: EditorState): string {
  const { from, to } = editorState.selection.main;
  return from === to ? "" : editorState.sliceDoc(from, to);
}

async function copySelection(editorState: EditorState): Promise<boolean> {
  const text = selectedText(editorState);
  if (!text) return false;
  const clipboard = platform.system.setClipboardText
    ? { writeText: (value: string) => platform.system.setClipboardText!(value) }
    : undefined;
  return copyTextToClipboard(text, clipboard);
}

function showActionError(message: string) {
  props.showToast?.(message);
}

async function onContextMenuAction(
  action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll" | "save" | "toggleLineNumbers" | "revealInOS",
) {
  closeContextMenu();
  const currentView = view;
  if (!currentView) return;
  const actionState = currentView.state;
  try {
    if (action === "undo") { if (!props.readOnly) undo(currentView); return; }
    if (action === "redo") { if (!props.readOnly) redo(currentView); return; }
    if (action === "selectAll") { selectAll(currentView); return; }
    if (action === "copy") {
      if (!await copySelection(actionState)) showActionError(t("plugins.fileExplorer.copyFailed"));
      return;
    }
    if (action === "cut") {
      if (props.readOnly || !await copySelection(actionState)) {
        if (!props.readOnly) showActionError(t("plugins.fileExplorer.copyFailed"));
        return;
      }
      if (view !== currentView || currentView.state !== actionState) return;
      const { from, to } = actionState.selection.main;
      currentView.dispatch({ changes: { from, to, insert: "" }, selection: { anchor: from } });
      return;
    }
    if (action === "paste") {
      if (props.readOnly) return;
      const payload = await platform.system.getClipboardPaste();
      if (payload.kind !== "text" || typeof payload.text !== "string" || !payload.text) {
        showActionError(t("plugins.fileExplorer.clipboardNoText"));
        return;
      }
      if (view !== currentView || currentView.state !== actionState) return;
      const { from, to } = actionState.selection.main;
      currentView.dispatch({
        changes: { from, to, insert: payload.text },
        selection: { anchor: from + payload.text.length },
      });
      return;
    }
    if (action === "save") { await save(); return; }
    if (action === "toggleLineNumbers") {
      emit("toggle-show-line-numbers", !props.showLineNumbers);
      return;
    }
    if (action === "revealInOS") {
      await props.fs.revealInOS?.(props.path);
    }
  } catch (err) {
    logWarn("file-explorer", `editor context action ${action} failed`, {
      path: props.path,
      error: errText(err),
    });
    showActionError(errText(err));
  }
}

async function load() {
  const fs = props.fs;
  const path = props.path;
  const readOnly = props.readOnly;
  const theme = props.theme;
  const request = ++loadGeneration;
  if (disposed) return;
  state.value = "loading";
  view?.destroy();
  view = null;
  try {
    const meta = (await fs.fileMeta(path)) as { size: number; modTime: number; isBinary: boolean };
    if (!isCurrent(fs, path, readOnly, theme, request)) return;
    loadedAt.value = meta.modTime;
    reloadPending.value = false;
    if (meta.isBinary) { state.value = "binary"; setDirty(false); return; }
    if (meta.size > MAX_BYTES_FRONTEND) { state.value = "tooLarge"; setDirty(false); return; }
    const result = (await fs.readFile(path, MAX_BYTES_FRONTEND)) as { data: unknown };
    if (!isCurrent(fs, path, readOnly, theme, request)) return;
    const text = decodeFileBytes(result.data);

    originalText = text;
    setDirty(false);
    conflict.value = null;
    saveError.value = "";

    const dirtyListener = EditorView.updateListener.of((v) => {
      if (!v.docChanged) return;
      setDirty(v.state.doc.toString() !== originalText);
      updateCursor(v.view);
    });
    const selectionListener = EditorView.updateListener.of((v) => {
      if (v.selectionSet || v.docChanged) updateCursor(v.view);
    });

    const saveKey = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          void save();
          return true;
        },
      },
    ]);

    const exts: Extension[] = [
      makeThemeExt(theme),
      highlightExtensionFor(theme),
      history(),
      search({ top: true }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      dirtyListener,
      selectionListener,
    ];
    if (!props.readOnly) exts.push(saveKey);
    if (props.readOnly) exts.push(EditorState.readOnly.of(true));
    const langExt = await languageForPath(path);
    if (langExt) exts.push(langExt);
    exts.push(lineNumbersCompartment.of(props.showLineNumbers ? lineNumbers() : []));

    if (!isCurrent(fs, path, readOnly, theme, request) || !host.value) return;
    const nextView = new EditorView({
      state: EditorState.create({ doc: text, extensions: exts }),
      parent: host.value,
    });
    if (!isCurrent(fs, path, readOnly, theme, request)) {
      nextView.destroy();
      return;
    }
    view = nextView;
    updateCursor(nextView);
    saveState.value = "idle";
    state.value = "ok";
    applyNavigation(props.navigation);
  } catch (err) {
    if (!isCurrent(fs, path, readOnly, theme, request)) return;
    state.value = "error";
    errorMsg.value = (err as Error).message;
  }
}

async function save(): Promise<boolean> {
  if (props.readOnly || !view || state.value !== "ok") return false;
  const text = view.state.doc.toString();
  const bytes = new TextEncoder().encode(text);
  saveError.value = "";
  saveState.value = "saving";
  try {
    const meta = await props.fs.writeFile(props.path, bytes, loadedAt.value);
    originalText = text;
    loadedAt.value = meta.modTime;
    reloadPending.value = false;
    conflict.value = null;
    setDirty(false);
    saveState.value = "saved";
    return true;
  } catch (err) {
    const msg = (err as Error).message ?? "";
    const m = /stale_modtime: current=(\d+)/.exec(msg);
    if (m) {
      conflict.value = { currentModTime: Number(m[1]) };
    } else {
      saveError.value = msg;
    }
    saveState.value = "idle";
    return false;
  }
}

async function overwriteWithServerModTime() {
  if (!conflict.value) return;
  loadedAt.value = conflict.value.currentModTime;
  conflict.value = null;
  await save();
}

function reloadDiscardChanges() {
  conflict.value = null;
  void load();
}

async function checkDirChanged(fs: FileSystemBridge, dir: string) {
  const path = props.path;
  const request = loadGeneration;
  if (!path.startsWith(dir + "/") && path !== dir) return;
  try {
    const meta = (await fs.fileMeta(path)) as { modTime: number };
    if (disposed || props.fs !== fs || props.path !== path || loadGeneration !== request) return;
    if (loadedAt.value && meta.modTime > loadedAt.value) reloadPending.value = true;
  } catch { /* ignore */ }
}

function subscribeToDirChanges(fs: FileSystemBridge) {
  off?.();
  off = fs.onDirChanged((dir) => {
    void checkDirChanged(fs, dir);
  });
}

onMounted(() => {
  disposed = false;
  void load();
  subscribeToDirChanges(props.fs);
  document.addEventListener("pointerdown", closeContextMenu);
  document.addEventListener("keydown", onDocumentKeydown);
});

watch(
  () => [props.path, props.fs, props.readOnly, props.theme],
  () => { void load(); },
);

watch(() => props.showLineNumbers, (show) => {
  view?.dispatch({ effects: lineNumbersCompartment.reconfigure(show ? lineNumbers() : []) });
});

watch(
  () => [
    props.navigation?.requestId,
    props.navigation?.path,
    props.navigation?.line,
    props.navigation?.column,
  ],
  () => applyNavigation(props.navigation),
);

watch(() => props.fs, (fs) => subscribeToDirChanges(fs));

onBeforeUnmount(() => {
  disposed = true;
  loadGeneration++;
  view?.destroy();
  view = null;
  if (off) off();
  document.removeEventListener("pointerdown", closeContextMenu);
  document.removeEventListener("keydown", onDocumentKeydown);
});

// testAppend is used by unit tests to simulate a doc edit without a live
// DOM keyboard event. It's a thin no-op wrapper in production.
defineExpose({
  save,
  testAppend: (text: string) => {
    if (!view) return;
    view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
  },
  testDoc: () => view?.state.doc.toString() ?? "",
  testUndo: () => view ? undo(view) : false,
  testSelect: (from: number, to: number) => {
    view?.dispatch({ selection: { anchor: from, head: to } });
  },
  testSelection: () => {
    const selection = view?.state.selection.main;
    return { from: selection?.from ?? 0, to: selection?.to ?? 0 };
  },
});
</script>

<template>
  <div class="file-editor" data-file-editor>
    <div v-if="conflict" class="banner err conflict" data-test="conflict-banner">
      <span class="msg">{{ t("plugins.fileExplorer.staleModTime") }}</span>
      <button data-test="conflict-overwrite" @click="overwriteWithServerModTime">
        {{ t("plugins.fileExplorer.overwrite") }}
      </button>
      <button data-test="conflict-reload" @click="reloadDiscardChanges">
        {{ t("plugins.fileExplorer.reloadDiscard") }}
      </button>
      <button data-test="conflict-cancel" @click="conflict = null">
        {{ t("plugins.fileExplorer.cancel") }}
      </button>
    </div>
    <div v-if="saveError" class="banner err" data-test="save-error">
      {{ t("plugins.fileExplorer.saveFailed", { message: saveError }) }}
    </div>
    <div v-if="reloadPending" class="reload-badge">
      {{ t("plugins.fileExplorer.fileChanged") }}
      <button @click="load">
        {{ dirty ? t("plugins.fileExplorer.reloadDiscard") : t("plugins.fileExplorer.reload") }}
      </button>
    </div>
    <div v-if="state === 'tooLarge'" class="banner muted">{{ t("plugins.fileExplorer.tooLarge") }}</div>
    <div v-else-if="state === 'binary'" class="banner muted">{{ t("plugins.fileExplorer.binary") }}</div>
    <div v-else-if="state === 'error'" class="banner err">{{ t("plugins.fileExplorer.errorPrefix", { message: errorMsg }) }}</div>
    <div v-else-if="state === 'loading'" class="banner muted">{{ t("common.loading") }}</div>
    <div v-show="state === 'ok'" ref="host" class="cm-host" @contextmenu="openContextMenu" />
    <div v-if="state === 'ok'" class="editor-status" data-test="editor-status">
      <span>Ln {{ cursor.line }}, Col {{ cursor.column }}</span>
      <span>{{ path.split('/').pop() }}</span>
      <span v-if="readOnly">{{ t("plugins.fileExplorer.readOnly") }}</span>
      <span v-else-if="saveState === 'saving'">{{ t("plugins.fileExplorer.saving") }}</span>
      <span v-else-if="saveState === 'saved'">{{ t("plugins.fileExplorer.saved") }}</span>
    </div>
    <Teleport to="body">
      <div
        v-if="contextMenu"
        ref="contextMenuEl"
        class="editor-context-menu"
        :class="theme === 'light' ? 'fe-theme-light' : 'fe-theme-dimmed'"
        data-test="code-editor-menu"
        :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
        @pointerdown.stop
        @click.stop
      >
        <button data-test="editor-menu-undo" :disabled="readOnly || !contextMenu.canUndo" @click="onContextMenuAction('undo')"><Undo2 class="ctx-icon" /><span>{{ t("plugins.fileExplorer.undo") }}</span><span class="ctx-shortcut">{{ modKey }}Z</span></button>
        <button data-test="editor-menu-redo" :disabled="readOnly || !contextMenu.canRedo" @click="onContextMenuAction('redo')"><Redo2 class="ctx-icon" /><span>{{ t("plugins.fileExplorer.redo") }}</span><span class="ctx-shortcut">{{ modKey }}Shift+Z</span></button>
        <hr />
        <button data-test="editor-menu-cut" :disabled="readOnly || !contextMenu.hasSelection" @click="onContextMenuAction('cut')"><Scissors class="ctx-icon" /><span>{{ t("plugins.fileExplorer.cut") }}</span><span class="ctx-shortcut">{{ modKey }}X</span></button>
        <button data-test="editor-menu-copy" :disabled="!contextMenu.hasSelection" @click="onContextMenuAction('copy')"><Copy class="ctx-icon" /><span>{{ t("plugins.fileExplorer.copy") }}</span><span class="ctx-shortcut">{{ modKey }}C</span></button>
        <button data-test="editor-menu-paste" :disabled="readOnly" @click="onContextMenuAction('paste')"><ClipboardPaste class="ctx-icon" /><span>{{ t("plugins.fileExplorer.paste") }}</span><span class="ctx-shortcut">{{ modKey }}V</span></button>
        <button data-test="editor-menu-select-all" @click="onContextMenuAction('selectAll')"><TextSelect class="ctx-icon" /><span>{{ t("plugins.fileExplorer.selectAll") }}</span><span class="ctx-shortcut">{{ modKey }}A</span></button>
        <hr />
        <button data-test="editor-menu-save" :disabled="readOnly" @click="onContextMenuAction('save')"><Save class="ctx-icon" /><span>{{ t("plugins.fileExplorer.save") }}</span><span class="ctx-shortcut">{{ modKey }}S</span></button>
        <button data-test="editor-menu-toggle-line-numbers" role="menuitemcheckbox" :aria-checked="showLineNumbers ? 'true' : 'false'" @click="onContextMenuAction('toggleLineNumbers')"><ListOrdered class="ctx-icon" /><span>{{ t("plugins.fileExplorer.showLineNumbers") }}</span><span class="ctx-check">{{ showLineNumbers ? "✓" : "" }}</span></button>
        <button v-if="fs.revealInOS" data-test="editor-menu-reveal-in-os" @click="onContextMenuAction('revealInOS')"><FolderSearch class="ctx-icon" /><span>{{ t("plugins.fileExplorer.revealInOS") }}</span></button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.file-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--ed-editor-bg, #22272e);
}
.cm-host { flex: 1 1 auto; overflow: auto; }
.editor-status {
  display: flex;
  gap: 14px;
  flex: 0 0 auto;
  padding: 3px 10px;
  border-top: 1px solid var(--ed-border, #444c56);
  background: var(--ed-gutter-bg, #22272e);
  color: var(--ed-muted, rgba(173, 186, 199, 0.65));
  font-size: 10px;
}
.editor-status span:nth-child(2) { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-host::-webkit-scrollbar,
.cm-host :deep(.cm-scroller)::-webkit-scrollbar {
  width: 12px;
  height: 12px;
}
.cm-host::-webkit-scrollbar-track,
.cm-host :deep(.cm-scroller)::-webkit-scrollbar-track {
  background: var(--ed-editor-bg, #22272e);
}
.cm-host::-webkit-scrollbar-thumb,
.cm-host :deep(.cm-scroller)::-webkit-scrollbar-thumb {
  background: var(--ed-row-hover, rgba(173, 186, 199, 0.2));
  border-radius: 6px;
  border: 3px solid var(--ed-editor-bg, #22272e);
}
.cm-host::-webkit-scrollbar-thumb:hover,
.cm-host :deep(.cm-scroller)::-webkit-scrollbar-thumb:hover {
  background: var(--ed-chevron, rgba(173, 186, 199, 0.4));
}
.cm-host::-webkit-scrollbar-corner,
.cm-host :deep(.cm-scroller)::-webkit-scrollbar-corner {
  background: var(--ed-editor-bg, #22272e);
}
.banner { padding: 8px 12px; font-size: 13px; }
.muted { color: var(--ed-muted, rgba(173, 186, 199, 0.5)); }
.err { color: var(--ed-error, #f47067); }
.conflict {
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--ed-border, #444c56);
}
.conflict .msg { flex: 1 1 auto; }
.conflict button {
  background: var(--ed-shell-bg, #22272e);
  border: 1px solid var(--ed-border, #444c56);
  color: var(--ed-row-fg, #adbac7);
  padding: 1px 8px;
  border-radius: 3px;
  cursor: pointer;
}
.conflict button:hover { background: var(--ed-row-hover, rgba(173, 186, 199, 0.1)); }
.reload-badge {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  background: var(--ed-tab-bg, #2d333b);
  border-bottom: 1px solid var(--ed-border, #444c56);
  font-size: 11px;
  color: var(--ed-muted, rgba(173, 186, 199, 0.7));
}
.reload-badge button {
  background: var(--ed-shell-bg, #22272e);
  border: 1px solid var(--ed-border, #444c56);
  color: var(--ed-row-fg, #adbac7);
  padding: 1px 8px;
  border-radius: 3px;
  cursor: pointer;
}
.editor-context-menu {
  position: fixed;
  z-index: 120;
  display: flex;
  min-width: 230px;
  max-width: min(340px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  flex-direction: column;
  overflow-y: auto;
  padding: 4px 0;
  border: 1px solid var(--ed-border, #444c56);
  border-radius: 4px;
  background: var(--ed-shell-bg, #22272e);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.editor-context-menu button {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 5px 12px;
  border: 0;
  background: transparent;
  color: var(--ed-row-fg, #adbac7);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.editor-context-menu button:hover:not(:disabled) { background: var(--ed-row-hover, rgba(255, 255, 255, 0.06)); }
.editor-context-menu button:disabled { cursor: default; opacity: 0.45; }
.editor-context-menu hr {
  width: 100%;
  margin: 4px 0;
  border: 0;
  border-top: 1px solid var(--ed-border, #444c56);
}
.editor-context-menu .ctx-icon { width: 15px; height: 15px; stroke-width: 1.8; }
.editor-context-menu .ctx-shortcut,
.editor-context-menu .ctx-check { color: var(--ed-muted, rgba(173, 186, 199, 0.58)); }
.editor-context-menu .ctx-check { min-width: 10px; color: var(--ed-tab-active-bar, #539bf5); }
</style>
