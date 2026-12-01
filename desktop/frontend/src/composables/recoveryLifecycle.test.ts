import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { useRecoverySnapshot } from "./useRecoverySnapshot";
import { useRecoveryRestore } from "./useRecoveryRestore";
import { useSessionPins, __resetForTests } from "./useSessionPins";
import { mergeLocalSessions } from "../lib/localListMerge";
import type { SessionInfo } from "../lib/connection";
import type { Tab } from "../lib/types";
import * as api from "../lib/api";
import { __setPlatformForTests } from "../platform";
import { createFakePlatform, fakeEventBus } from "../platform/__tests__/_fakePlatform";

vi.mock("../lib/api", () => ({
  saveRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
  discardRecoverySnapshot: vi.fn().mockResolvedValue(undefined),
  listShells: vi.fn().mockResolvedValue(["/bin/sh"]),
  newSession: vi.fn().mockResolvedValue({ session_id: "new-local" }),
  newSshSessionByID: vi.fn(),
  restoreSessionInputHistory: vi.fn(),
}));

afterEach(() => {
  __resetForTests();
  __setPlatformForTests(null);
  vi.clearAllMocks();
});

// Test the real composables together, mocking only persistence/spawn boundaries.
// The three pane states must survive serialization without sharing pin semantics.
describe.each(["local", "remote", "sidebar-viewer"] as const)("%s recovery lifecycle", (mode) => {
  it.each(["claude", "codex", "agy", "unresolved"] as const)("preserves %s identity through snapshot, restore and stale LIST_RESP", async (kind) => {
    const platform = { ...createFakePlatform(), events: fakeEventBus() };
    __setPlatformForTests(platform);
    vi.spyOn(platform.sessions, "getPins").mockResolvedValue(["old-session"]);
    let finishPinWrite!: () => void;
    const writePins = vi.spyOn(platform.sessions, "setPins").mockImplementation(
      () => new Promise<void>((resolve) => { finishPinWrite = resolve; }),
    );
    const pins = useSessionPins();
    await pins.ready();
    const info: SessionInfo = {
      id: "old-session", command: "/bin/sh", cwd: "/work/shared", title: "same title",
      type: "ai", current_command: "codex --dangerously-bypass-approvals-and-sandbox",
      cols: 80, rows: 24, started_at: 1, host_id: mode === "remote" ? "other-host" : "this-host",
    };
    const tabs = ref<Tab[]>([{
      id: "saved-tab", layout: "single", activePaneIdx: 0, colRatio: 0.5, rowRatio: 0.5,
      panes: [{ sessionId: info.id, remote: mode !== "local" }],
    }]);
    const localList = ref<SessionInfo[]>([]);
    const scope = effectScope();
    const snapshotter = scope.run(() => useRecoverySnapshot({
      tabs, currentTabId: ref("saved-tab"), localHostID: ref("this-host"),
      sessionInfoFor: () => info, onEvent: platform.events.on,
    }))!;
    try {
      platform.events.emit("recovery:ai-sid", {
        session_id: info.id, kind: kind === "unresolved" ? "codex" : kind, ai_session_id: "exact-conversation-id",
      });
      if (kind === "unresolved") {
        // A new generation clears the previous credential. A shared cwd/title
        // must not turn that old credential into a fallback resume target.
        platform.events.emit("recovery:ai-sid", { session_id: info.id, kind: "codex", ai_session_id: "" });
      }
      const saved = JSON.parse(JSON.stringify(snapshotter.buildSnapshot()));
      const pane = saved.tabs[0].panes[0];
      expect(pane.session_id).toBe(mode === "sidebar-viewer" ? undefined : info.id);
      expect(pane.remote === true).toBe(mode === "remote");
      expect(pane.ai?.session_id).toBe(kind === "unresolved" ? undefined : "exact-conversation-id");
      tabs.value = [];
      const pendingLocalIds = new Set<string>();
      const restore = useRecoveryRestore({
        tabs, localList, pendingLocalIds, pins, localHostID: ref("this-host"), hasLocalPty: true,
        newId: () => "restored-tab", gotoTab: vi.fn(), startNewTab: vi.fn(),
        predictCellDims: () => ({ cols: 100, rows: 30 }), pauseRecoverySnapshot: snapshotter.pause,
      });
      restore.recoveryDialogState.value = { open: true, snapshot: saved };
      let finished = false;
      const done = restore.onRecoveryRestore(saved.tabs).then(() => { finished = true; });
      await vi.waitFor(() => expect(writePins).toHaveBeenCalledOnce());
      expect(finished).toBe(false); // restore must await the durable pin flush
      expect(writePins).toHaveBeenCalledWith([mode === "local" ? "new-local" : "old-session"]);
      finishPinWrite();
      await done;

      if (mode === "remote") {
        expect(api.newSession).not.toHaveBeenCalled();
        expect(tabs.value[0].panes[0]).toMatchObject({ sessionId: info.id, remote: true });
        expect(localList.value).toEqual([]);
        expect(pendingLocalIds.size).toBe(0);
      } else {
        expect(api.newSession).toHaveBeenCalledOnce();
        expect(api.newSession).toHaveBeenCalledWith(expect.objectContaining({
          command: "/bin/sh", cwd: info.cwd, cols: 100, rows: 30, recovered: true,
          ai_kind: kind === "unresolved" ? "" : kind,
          initial_ai_session_id: kind === "unresolved" ? "" : "exact-conversation-id",
          initial_ai_command_line: info.current_command,
          input_history_from_session_id: mode === "local" ? info.id : "",
        }));
        expect(tabs.value[0].panes[0]).toMatchObject({ sessionId: "new-local", remote: false });
        const stale = mergeLocalSessions([], localList.value, pendingLocalIds);
        expect(stale.localList).toEqual([expect.objectContaining({ id: "new-local", cwd: info.cwd })]);
        expect([...stale.pending]).toEqual(["new-local"]);
        const acknowledged = mergeLocalSessions(stale.localList, stale.localList, stale.pending);
        expect(acknowledged.pending.size).toBe(0);
      }
      expect(api.restoreSessionInputHistory).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });
});
