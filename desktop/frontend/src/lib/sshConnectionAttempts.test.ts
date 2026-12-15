import { describe, expect, it, vi } from "vitest";
import type { AcceptedHostKey, NewSessionResp, SSHConnectReq } from "./api";
import { createSSHConnectionAttempts } from "./sshConnectionAttempts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

function setup() {
  const savedCalls: Array<{ id: string; accepted: AcceptedHostKey; result: ReturnType<typeof deferred<NewSessionResp>> }> = [];
  const adhocCalls: Array<{ request: SSHConnectReq; result: ReturnType<typeof deferred<NewSessionResp>> }> = [];
  const closeSession = vi.fn(async () => undefined);
  const onConnected = vi.fn();
  let nextID = 1;
  const attempts = createSSHConnectionAttempts({
    connectSaved(id, accepted) {
      const result = deferred<NewSessionResp>();
      savedCalls.push({ id, accepted, result });
      return result.promise;
    },
    connectAdHoc(request) {
      const result = deferred<NewSessionResp>();
      adhocCalls.push({ request, result });
      return result.promise;
    },
    closeSession,
    onConnected,
    newAttemptId: () => `attempt-${nextID++}`,
  });
  return { attempts, savedCalls, adhocCalls, closeSession, onConnected };
}

describe("SSH connection attempts", () => {
  it("publishes only credential-free connecting state before the RPC settles", () => {
    const { attempts, adhocCalls } = setup();
    const attemptId = attempts.start({
      kind: "adhoc",
      label: "ubuntu@aws",
      targetHopName: "18.143.159.128",
      endpoint: "18.143.159.128:22",
      request: {
        host: "18.143.159.128",
        port: "22",
        user: "ubuntu",
        auth_kind: "key",
        private_key: "PRIVATE-KEY-MARKER",
        passphrase: "PASSPHRASE-MARKER",
        password: "PASSWORD-MARKER",
      },
    });

    expect(attemptId).toBe("attempt-1");
    expect(attempts.states.get(attemptId)).toEqual({
      attemptId,
      sourceKind: "adhoc",
      label: "ubuntu@aws",
      targetHopName: "18.143.159.128",
      endpoint: "18.143.159.128:22",
      phase: "connecting",
      startedAt: expect.any(Number),
    });
    expect(adhocCalls).toHaveLength(1);
    const visible = JSON.stringify([...attempts.states.values()]);
    expect(visible).not.toContain("PRIVATE-KEY-MARKER");
    expect(visible).not.toContain("PASSPHRASE-MARKER");
    expect(visible).not.toContain("PASSWORD-MARKER");
  });

  it("shows an exact host-key prompt and echoes that pair on accept", async () => {
    const { attempts, savedCalls } = setup();
    const attemptId = attempts.start({ kind: "saved", hostId: "h1", label: "db", targetHopName: "db", endpoint: "db:22" });
    savedCalls[0].result.reject({
      Host: "[10.0.0.9]:2222",
      Fingerprint: "SHA256:literal",
      HopIndex: 2,
      HopName: "bastion",
    });
    await flush();

    expect(attempts.states.get(attemptId)).toMatchObject({
      phase: "confirm-host-key",
      prompt: {
        host: "[10.0.0.9]:2222",
        fingerprint: "SHA256:literal",
        hopIndex: 2,
        hopName: "bastion",
      },
    });

    attempts.accept(attemptId);
    expect(savedCalls).toHaveLength(2);
    expect(savedCalls[1]).toMatchObject({
      id: "h1",
      accepted: { host: "[10.0.0.9]:2222", fingerprint: "SHA256:literal" },
    });
  });

  it("moves ordinary failures to error and retry starts without host-key trust", async () => {
    const { attempts, savedCalls } = setup();
    const attemptId = attempts.start({ kind: "saved", hostId: "h1", label: "db", targetHopName: "db", endpoint: "db:22" });
    savedCalls[0].result.reject(new Error("network timeout"));
    await flush();

    expect(attempts.states.get(attemptId)).toMatchObject({ phase: "error", error: "network timeout" });
    attempts.retry(attemptId);
    expect(savedCalls[1].accepted).toEqual({ host: "", fingerprint: "" });
    expect(attempts.states.get(attemptId)).toMatchObject({ phase: "connecting" });
    expect(attempts.states.get(attemptId)).not.toHaveProperty("error");
  });

  it("closes a successful session that arrives after cancel", async () => {
    const { attempts, savedCalls, closeSession, onConnected } = setup();
    const attemptId = attempts.start({ kind: "saved", hostId: "h1", label: "db", targetHopName: "db", endpoint: "db:22" });
    attempts.cancel(attemptId);
    savedCalls[0].result.resolve({ session_id: "late-session" });
    await flush();

    expect(attempts.states.has(attemptId)).toBe(false);
    expect(onConnected).not.toHaveBeenCalled();
    expect(closeSession).toHaveBeenCalledWith("late-session");
  });

  it("closes an older generation that succeeds after retry", async () => {
    const { attempts, savedCalls, closeSession, onConnected } = setup();
    const attemptId = attempts.start({ kind: "saved", hostId: "h1", label: "db", targetHopName: "db", endpoint: "db:22" });
    attempts.retry(attemptId);
    savedCalls[0].result.resolve({ session_id: "stale-session" });
    savedCalls[1].result.resolve({ session_id: "current-session" });
    await flush();

    expect(closeSession).toHaveBeenCalledWith("stale-session");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledWith(attemptId, "current-session");
  });

  it("returns ad-hoc drafts only through the private edit boundary", () => {
    const { attempts } = setup();
    const request: SSHConnectReq = {
      host: "h",
      user: "u",
      auth_kind: "password",
      password: "pw",
    };
    const adhoc = attempts.start({ kind: "adhoc", request, label: "u@h", targetHopName: "h", endpoint: "h:22" });
    const saved = attempts.start({ kind: "saved", hostId: "h1", label: "db", targetHopName: "db", endpoint: "db:22" });

    expect(attempts.takeAdHocDraft(adhoc)).toEqual(request);
    expect(attempts.takeAdHocDraft(saved)).toBeNull();
    expect(attempts.savedHostId(saved)).toBe("h1");
    expect(attempts.savedHostId(adhoc)).toBe("");
  });
});
