import { reactive } from "vue";
import type { AcceptedHostKey, NewSessionResp, SSHConnectReq } from "./api";
import { parseHostKeyPrompt, type HostKeyPrompt } from "./sshHostKey";

export type SSHConnectionPhase = "connecting" | "confirm-host-key" | "error";

export type SSHConnectionSource =
  | { kind: "saved"; hostId: string; label: string; targetHopName: string; endpoint: string }
  | { kind: "adhoc"; request: SSHConnectReq; label: string; targetHopName: string; endpoint: string };

export interface SSHConnectionViewState {
  attemptId: string;
  sourceKind: SSHConnectionSource["kind"];
  label: string;
  targetHopName: string;
  endpoint: string;
  phase: SSHConnectionPhase;
  startedAt: number;
  prompt?: HostKeyPrompt;
  error?: string;
}

interface AttemptTask {
  source: SSHConnectionSource;
  generation: number;
}

interface SSHConnectionAttemptDeps {
  connectSaved(id: string, accepted: AcceptedHostKey): Promise<NewSessionResp>;
  connectAdHoc(req: SSHConnectReq): Promise<NewSessionResp>;
  closeSession(sessionId: string): Promise<void>;
  onConnected(attemptId: string, sessionId: string): void;
  newAttemptId?: () => string;
}

const ACCEPT_NONE: AcceptedHostKey = { host: "", fingerprint: "" };

function defaultAttemptId(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `ssh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

export function createSSHConnectionAttempts(deps: SSHConnectionAttemptDeps) {
  // Only this map is reactive and visible to components. The source map below
  // can contain an ad-hoc password/private key and must never be exposed as a
  // prop, pane field, recovery value, or log payload.
  const states = reactive(new Map<string, SSHConnectionViewState>());
  const tasks = new Map<string, AttemptTask>();

  function currentTask(attemptId: string, generation: number): AttemptTask | null {
    const task = tasks.get(attemptId);
    return task?.generation === generation ? task : null;
  }

  async function closeStaleSession(sessionId: string): Promise<void> {
    try {
      await deps.closeSession(sessionId);
    } catch {
      // The result is already detached from every pane. A failed best-effort
      // close will be reconciled by the next local LIST_RESP just like the
      // existing optimistic tab-close path.
    }
  }

  async function run(attemptId: string, accepted: AcceptedHostKey): Promise<void> {
    const task = tasks.get(attemptId);
    const previous = states.get(attemptId);
    if (!task || !previous) return;

    const generation = ++task.generation;
    states.set(attemptId, {
      attemptId,
      sourceKind: task.source.kind,
      label: task.source.label,
      targetHopName: task.source.targetHopName,
      endpoint: task.source.endpoint,
      phase: "connecting",
      startedAt: previous.startedAt,
    });

    try {
      let response: NewSessionResp;
      if (task.source.kind === "saved") {
        response = await deps.connectSaved(task.source.hostId, accepted);
      } else {
        response = await deps.connectAdHoc({
          ...task.source.request,
          accepted_host_key_host: accepted.host || undefined,
          accepted_host_key_fingerprint: accepted.fingerprint || undefined,
        });
      }

      if (!currentTask(attemptId, generation)) {
        await closeStaleSession(response.session_id);
        return;
      }
      tasks.delete(attemptId);
      states.delete(attemptId);
      deps.onConnected(attemptId, response.session_id);
    } catch (error) {
      const live = currentTask(attemptId, generation);
      const state = states.get(attemptId);
      if (!live || !state) return;
      const prompt = parseHostKeyPrompt(error);
      if (prompt) {
        states.set(attemptId, { ...state, phase: "confirm-host-key", prompt });
        return;
      }
      states.set(attemptId, { ...state, phase: "error", error: errorText(error) });
    }
  }

  function start(source: SSHConnectionSource): string {
    const attemptId = (deps.newAttemptId ?? defaultAttemptId)();
    tasks.set(attemptId, { source, generation: 0 });
    states.set(attemptId, {
      attemptId,
      sourceKind: source.kind,
      label: source.label,
      targetHopName: source.targetHopName,
      endpoint: source.endpoint,
      phase: "connecting",
      startedAt: Date.now(),
    });
    void run(attemptId, ACCEPT_NONE);
    return attemptId;
  }

  function accept(attemptId: string): void {
    const prompt = states.get(attemptId)?.prompt;
    if (!prompt) return;
    void run(attemptId, { host: prompt.host, fingerprint: prompt.fingerprint });
  }

  function retry(attemptId: string): void {
    void run(attemptId, ACCEPT_NONE);
  }

  function cancel(attemptId: string): void {
    tasks.delete(attemptId);
    states.delete(attemptId);
  }

  function takeAdHocDraft(attemptId: string): SSHConnectReq | null {
    const source = tasks.get(attemptId)?.source;
    return source?.kind === "adhoc" ? { ...source.request } : null;
  }

  function savedHostId(attemptId: string): string {
    const source = tasks.get(attemptId)?.source;
    return source?.kind === "saved" ? source.hostId : "";
  }

  function dispose(): void {
    for (const attemptId of [...tasks.keys()]) cancel(attemptId);
  }

  return {
    states: states as ReadonlyMap<string, SSHConnectionViewState>,
    start,
    accept,
    retry,
    cancel,
    takeAdHocDraft,
    savedHostId,
    dispose,
  };
}
