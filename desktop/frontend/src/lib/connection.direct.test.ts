import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setAccountKeyProvider } from "./account-key";
import { sealUnsequenced } from "./opaque";
import {
  SessionConnection,
  type DirectTransport,
  type Endpoint,
} from "./connection";
import type { DirectClientOptions } from "./directClient";
import {
  TYPE,
  decodeFrame,
  decodeText,
  encodeFrame,
  encodeText,
  uuidParse,
} from "./proto";

const sessionId = "11111111-2222-3333-4444-555555555555";
const relayEndpoint: Endpoint = { url: "ws://127.0.0.1:1234", session_token: "relay-token" };
const directEndpoint: Endpoint = { url: "wss://relay.example", session_token: "relay-token" };

function encodeOutPayload(seq: number, text: string): Uint8Array {
  const data = encodeText(text);
  const payload = new Uint8Array(8 + data.length);
  const view = new DataView(payload.buffer);
  view.setUint32(0, Math.floor(seq / 0x100000000), false);
  view.setUint32(4, seq >>> 0, false);
  payload.set(data, 8);
  return payload;
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event?: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string, public protocols?: string[]) {
    FakeWebSocket.instances.push(this);
  }

  send(data: Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(type: number, payload: Uint8Array): void {
    const bytes = encodeFrame(type as (typeof TYPE)[keyof typeof TYPE], uuidParse(sessionId), payload);
    this.onmessage?.({ data: bytes.buffer } as MessageEvent);
  }

  emitJSON(type: number, value: unknown): void {
    this.emit(type, encodeText(JSON.stringify(value)));
  }
}

class FakeDirectTransport implements DirectTransport {
  sent: Uint8Array[] = [];
  started = false;
  closed = false;

  constructor(readonly options: DirectClientOptions) {}

  start(): void {
    this.started = true;
  }

  sendFrame(frame: Uint8Array): boolean {
    if (this.closed) return false;
    this.sent.push(frame);
    return true;
  }

  close(): void {
    this.closed = true;
  }

  authenticate(): void {
    this.options.callbacks.onAuthenticated?.();
  }

  emitFrame(type: number, payload: Uint8Array): void {
    this.options.callbacks.onFrame(
      encodeFrame(type as (typeof TYPE)[keyof typeof TYPE], uuidParse(sessionId), payload),
    );
  }

  ready(seq: number): void {
    this.options.callbacks.onReady(seq);
  }

  fail(message = "direct lost"): void {
    this.closed = true;
    this.options.callbacks.onFailure(new Error(message));
  }
}

describe("SessionConnection direct route handover", () => {
  let directInstances: FakeDirectTransport[];
  let directFactory: (options: DirectClientOptions) => DirectTransport;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    directInstances = [];
    directFactory = (options) => {
      const transport = new FakeDirectTransport(options);
      directInstances.push(transport);
      return transport;
    };
    vi.stubGlobal("WebSocket", FakeWebSocket);
    setAccountKeyProvider(() => new Uint8Array(32).fill(0x42));
  });

  afterEach(() => {
    setAccountKeyProvider(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("stays Relay-only unless preferDirect is explicitly enabled", () => {
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, {
      remote: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });
    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    expect(directInstances).toHaveLength(0);
    expect(relay.readyState).toBe(FakeWebSocket.OPEN);
  });

  test("keeps takeover on Relay when the runtime has no WebRTC", () => {
    const routes: string[] = [];
    const conn = new SessionConnection(relayEndpoint, sessionId, {
      onRouteChange: (diagnostics) => routes.push(`${diagnostics.route}:${diagnostics.fallbackReason ?? ""}`),
    }, {
      clientName: "viewer-device",
      remote: true,
      preferDirect: true,
      directEndpoint,
    });

    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(routes.at(-1)).toBe("relay:webrtc_unavailable");
    expect(conn.claimDriver()).toBe(true);
    expect(decodeFrame(relay.sent.at(-1)!).type).toBe(TYPE.CLAIM_DRIVER);
  });

  test("queues a takeover while Relay reconnects and sends it before input", () => {
    vi.useFakeTimers();
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, { remote: true });
    conn.attach();
    const firstRelay = FakeWebSocket.instances[0];
    firstRelay.open();
    firstRelay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });
    firstRelay.close();

    expect(conn.claimDriver()).toBe(false);
    vi.runAllTimers();
    const reconnectedRelay = FakeWebSocket.instances[1];
    conn.sendInput("after-takeover");
    reconnectedRelay.open();

    expect(reconnectedRelay.sent.map((frame) => decodeFrame(frame).type)).toEqual([
      TYPE.ATTACH,
      TYPE.CLAIM_DRIVER,
    ]);
    const attach = JSON.parse(decodeText(decodeFrame(reconnectedRelay.sent[0]).payload)) as { client_id: string };
    reconnectedRelay.emitJSON(TYPE.META, { driver_client_id: attach.client_id });
    expect(reconnectedRelay.sent.map((frame) => decodeFrame(frame).type)).toEqual([
      TYPE.ATTACH,
      TYPE.CLAIM_DRIVER,
      TYPE.IN,
    ]);
  });

  test("deduplicates overlap, transfers driver, and resumes Relay after direct loss", () => {
    const output: string[] = [];
    const statuses: string[] = [];
    const routes: string[] = [];
    const conn = new SessionConnection(relayEndpoint, sessionId, {
      onOutput: (bytes) => output.push(decodeText(bytes)),
      onStatus: (status) => statuses.push(status),
      onRouteChange: (diagnostics) => routes.push(`${diagnostics.route}:${diagnostics.fallbackReason ?? ""}`),
    }, {
      clientName: "viewer-device",
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });

    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    const attach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.META, { driver_client_id: attach.client_id, driver_client_name: "viewer-device" });
    relay.emit(TYPE.OUT, encodeOutPayload(10, "ten"));
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 10 });

    expect(directInstances).toHaveLength(1);
    const direct = directInstances[0];
    expect(direct.started).toBe(true);
    expect(direct.options.signalURL).toBe("wss://relay.example/direct-signal");
    expect(direct.options.sinceSeq).toBe(10);
    expect(direct.options.clientInstanceId).toBe(attach.client_id);
    expect(routes.at(-1)).toBe("connecting-direct:");

    direct.authenticate();
    relay.emit(TYPE.OUT, encodeOutPayload(11, "eleven"));
    relay.emit(TYPE.OUT, encodeOutPayload(12, "twelve"));
    direct.ready(10);
    expect(relay.readyState).toBe(FakeWebSocket.OPEN);

    direct.emitFrame(TYPE.OUT, encodeOutPayload(11, "duplicate-eleven"));
    expect(relay.readyState).toBe(FakeWebSocket.OPEN);
    direct.emitFrame(TYPE.OUT, encodeOutPayload(12, "duplicate-twelve"));

    expect(output).toEqual(["ten", "eleven", "twelve"]);
    expect(relay.readyState).toBe(FakeWebSocket.CLOSED);
    expect(decodeFrame(direct.sent[0]).type).toBe(TYPE.CLAIM_DRIVER);
    expect(routes.at(-1)).toBe("direct:");
    expect(JSON.parse(decodeText(decodeFrame(direct.sent[0]).payload))).toEqual({
      client_id: attach.client_id,
      client_name: "viewer-device",
    });

    conn.sendInput("direct-input");
    expect(decodeFrame(direct.sent[1]).type).toBe(TYPE.IN);
    expect(decodeText(decodeFrame(direct.sent[1]).payload)).toBe("direct-input");

    direct.fail();
    expect(routes.at(-1)).toBe("relay:direct_disconnected");
    expect(FakeWebSocket.instances).toHaveLength(2);
    const fallback = FakeWebSocket.instances[1];
    conn.sendInput("queued-during-fallback");
    fallback.open();
    expect(JSON.parse(decodeText(decodeFrame(fallback.sent[0]).payload))).toMatchObject({
      session_id: sessionId,
      since_seq: 12,
    });
    expect(fallback.sent).toHaveLength(1);

    fallback.emitJSON(TYPE.META, { driver_client_id: "", driver_client_name: "" });
    expect(fallback.sent).toHaveLength(1);
    fallback.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 12 });

    expect(fallback.sent.map((frame) => decodeFrame(frame).type)).toEqual([
      TYPE.ATTACH,
      TYPE.CLAIM_DRIVER,
    ]);
    fallback.emitJSON(TYPE.META, {
      driver_client_id: attach.client_id,
      driver_client_name: "viewer-device",
    });
    expect(fallback.sent.map((frame) => decodeFrame(frame).type)).toEqual([
      TYPE.ATTACH,
      TYPE.CLAIM_DRIVER,
      TYPE.IN,
    ]);
    expect(decodeText(decodeFrame(fallback.sent[2]).payload)).toBe("queued-during-fallback");
    expect(statuses.at(-1)).toBe("attached");
  });

  test("keeps viewer writes queued until a direct takeover is confirmed", () => {
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, {
      clientName: "viewer-device",
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });

    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    const attach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.META, { driver_client_id: "other-client", driver_client_name: "other-device" });
    conn.sendResize(100, 30);
    conn.sendInput("queued-before-direct");
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    const direct = directInstances[0];
    direct.authenticate();
    direct.ready(0);
    conn.sendResize(132, 44);
    conn.sendInput("queued-after-direct");

    expect(relay.readyState).toBe(FakeWebSocket.CLOSED);
    expect(direct.sent).toEqual([]);

    expect(conn.claimDriver()).toBe(true);
    expect(direct.sent.map((frame) => decodeFrame(frame).type)).toEqual([TYPE.CLAIM_DRIVER]);
    direct.emitFrame(TYPE.META, encodeText(JSON.stringify({
      driver_client_id: attach.client_id,
      driver_client_name: "viewer-device",
    })));

    expect(direct.sent.map((frame) => decodeFrame(frame).type)).toEqual([
      TYPE.CLAIM_DRIVER,
      TYPE.RESIZE,
      TYPE.IN,
      TYPE.IN,
    ]);
    expect(direct.sent.slice(2).map((frame) => decodeText(decodeFrame(frame).payload))).toEqual([
      "queued-before-direct",
      "queued-after-direct",
    ]);
  });

  test("holds the Relay writer during rich paste and rejects a paste reservation after direct activation", () => {
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, {
      remote: true, preferDirect: true, directEndpoint, directTransportFactory: directFactory,
    });
    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    expect(conn.beginHistoryPaste()).toBeNull();
    const attach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.META, { driver_client_id: attach.client_id });
    const release = conn.beginHistoryPaste();
    expect(release).toBeTypeOf("function");
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });
    const direct = directInstances[0];
    direct.authenticate();
    direct.ready(0);
    expect(relay.readyState).toBe(FakeWebSocket.OPEN);
    conn.sendInput("still on Relay");
    expect(decodeText(decodeFrame(relay.sent.at(-1)!).payload)).toBe("still on Relay");
    release!();
    expect(relay.readyState).toBe(FakeWebSocket.CLOSED);
    expect(conn.beginHistoryPaste()).toBeNull();
    release!();
    conn.detach();
  });

  test("requests and opens input history over the active direct route", async () => {
    const accountKey = new Uint8Array(32).fill(0x42);
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, {
      clientName: "viewer-device",
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });

    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    const attach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.META, { driver_client_id: attach.client_id, driver_client_name: "viewer-device" });
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    const direct = directInstances[0];
    direct.authenticate();
    direct.ready(0);
    const requestID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(requestID);

    const pending = conn.requestInputHistory();
    const request = decodeFrame(direct.sent.at(-1)!);
    expect(request.type).toBe(TYPE.INPUT_HISTORY_REQUEST);
    expect(JSON.parse(decodeText(request.payload))).toEqual({ request_id: requestID });

    const body = {
      request_id: requestID,
      items: [{ text: "direct prompt", submitted_at_unix_ms: 1234 }],
      truncated: false,
    };
    const sealed = sealUnsequenced(
      accountKey,
      sessionId,
      TYPE.INPUT_HISTORY_RESPONSE,
      encodeText(JSON.stringify(body)),
    );
    direct.emitFrame(TYPE.INPUT_HISTORY_RESPONSE, encodeText(JSON.stringify({
      request_id: requestID,
      ok: true,
      sealed: btoa(String.fromCharCode(...sealed)),
    })));

    await expect(pending).resolves.toEqual({ items: body.items, truncated: false });
  });

  test("rejects cross-route late callbacks through one hundred route flaps", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const output: string[] = [];
    const expectedOutput: string[] = [];
    const conn = new SessionConnection(relayEndpoint, sessionId, {
      onOutput: (bytes) => output.push(decodeText(bytes)),
    }, {
      clientName: "flap-device",
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });
    const countInput = (frames: Uint8Array[], value: string): number => frames.reduce((count, frame) => {
      const decoded = decodeFrame(frame);
      return decoded.type === TYPE.IN && decodeText(decoded.payload) === value ? count + 1 : count;
    }, 0);
    const countAllInputs = (value: string): number =>
      FakeWebSocket.instances.reduce((count, socket) => count + countInput(socket.sent, value), 0) +
      directInstances.reduce((count, direct) => count + countInput(direct.sent, value), 0);

    conn.attach();
    let relay = FakeWebSocket.instances[0];
    relay.open();
    const initialAttach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.META, {
      driver_client_id: initialAttach.client_id,
      driver_client_name: "flap-device",
    });
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    let direct = directInstances[0];
    direct.authenticate();
    direct.ready(0);
    let seq = 0;

    for (let cycle = 0; cycle < 100; cycle++) {
      const directInput = `direct-input-${cycle}`;
      const relaySentBefore = relay.sent.length;
      conn.sendInput(directInput);
      expect(countInput(direct.sent, directInput)).toBe(1);
      expect(relay.sent).toHaveLength(relaySentBefore);

      seq++;
      const directOutput = `direct-output-${cycle}`;
      expectedOutput.push(directOutput);
      direct.emitFrame(TYPE.OUT, encodeOutPayload(seq, directOutput));
      expect(output).toEqual(expectedOutput);

      direct.fail(`route flap ${cycle}`);
      expect(FakeWebSocket.instances).toHaveLength(cycle + 2);
      const fallback = FakeWebSocket.instances.at(-1)!;
      const queuedInput = `queued-input-${cycle}`;
      conn.sendInput(queuedInput);
      expect(countAllInputs(queuedInput)).toBe(0);

      // The retired transport and Relay socket can still dispatch callbacks
      // already queued by the browser. Neither may advance the cursor, emit
      // output, or allocate another fallback route.
      direct.emitFrame(TYPE.OUT, encodeOutPayload(seq + 1, `late-direct-${cycle}`));
      direct.ready(seq + 1);
      direct.authenticate();
      direct.fail(`late direct failure ${cycle}`);
      relay.emit(TYPE.OUT, encodeOutPayload(seq + 1, `late-relay-${cycle}`));
      relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: seq + 1 });
      relay.onclose?.();

      expect(output).toEqual(expectedOutput);
      expect(FakeWebSocket.instances).toHaveLength(cycle + 2);
      expect(directInstances).toHaveLength(cycle + 1);

      fallback.open();
      expect(fallback.sent.map((frame) => decodeFrame(frame).type)).toEqual([TYPE.ATTACH]);
      expect(JSON.parse(decodeText(decodeFrame(fallback.sent[0]).payload))).toMatchObject({
        session_id: sessionId,
        since_seq: seq,
      });

      seq++;
      const relayOutput = `relay-output-${cycle}`;
      expectedOutput.push(relayOutput);
      fallback.emit(TYPE.OUT, encodeOutPayload(seq, relayOutput));
      fallback.emitJSON(TYPE.META, { driver_client_id: "", driver_client_name: "" });
      fallback.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq });

      expect(output).toEqual(expectedOutput);
      expect(fallback.sent.map((frame) => decodeFrame(frame).type)).toEqual([
        TYPE.ATTACH,
        TYPE.CLAIM_DRIVER,
      ]);
      fallback.emitJSON(TYPE.META, {
        driver_client_id: initialAttach.client_id,
        driver_client_name: "flap-device",
      });
      expect(countAllInputs(queuedInput)).toBe(1);
      expect(fallback.sent.map((frame) => decodeFrame(frame).type)).toEqual([
        TYPE.ATTACH,
        TYPE.CLAIM_DRIVER,
        TYPE.IN,
      ]);

      const relayInput = `relay-input-${cycle}`;
      conn.sendInput(relayInput);
      expect(countAllInputs(relayInput)).toBe(1);
      expect(decodeFrame(fallback.sent.at(-1)!).type).toBe(TYPE.IN);

      if (cycle === 99) break;
      conn.setPreferDirect(false);
      conn.setPreferDirect(true);
      expect(directInstances).toHaveLength(cycle + 2);
      relay = fallback;
      direct = directInstances.at(-1)!;
      direct.authenticate();
      direct.ready(seq);
      expect(relay.readyState).toBe(FakeWebSocket.CLOSED);
    }

    expect(output).toEqual(expectedOutput);
    expect(output).toHaveLength(200);
    conn.detach();
  });

  test("keeps Relay as the writer when a direct attempt fails before activation", () => {
    const conn = new SessionConnection(relayEndpoint, sessionId, {}, {
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });
    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    const attach = JSON.parse(decodeText(decodeFrame(relay.sent[0]).payload)) as { client_id: string };
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });
    directInstances[0].fail("ICE unavailable");

    conn.sendInput("relay-input");
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(decodeFrame(relay.sent.at(-1)!).type).toBe(TYPE.ATTACH);

    relay.emitJSON(TYPE.META, { driver_client_id: attach.client_id });
    expect(decodeFrame(relay.sent.at(-1)!).type).toBe(TYPE.IN);
    expect(decodeText(decodeFrame(relay.sent.at(-1)!).payload)).toBe("relay-input");
  });

  test("retries a failed direct attempt for an existing Relay session", () => {
    vi.useFakeTimers();
    const routes: string[] = [];
    const conn = new SessionConnection(relayEndpoint, sessionId, {
      onRouteChange: (diagnostics) => routes.push(`${diagnostics.route}:${diagnostics.fallbackReason ?? ""}`),
    }, {
      remote: true,
      preferDirect: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });

    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });
    directInstances[0].fail("host_offline");

    expect(routes.at(-1)).toBe("relay:host_unavailable");
    expect(relay.readyState).toBe(FakeWebSocket.OPEN);

    vi.advanceTimersByTime(30_000);

    expect(directInstances).toHaveLength(2);
    const retry = directInstances[1];
    retry.authenticate();
    retry.ready(0);
    expect(routes.at(-1)).toBe("direct:");

    vi.advanceTimersByTime(5 * 60_000);
    expect(directInstances).toHaveLength(2);
    conn.detach();
  });

  test("can enable after Relay replay and disable an active direct route", () => {
    const routes: string[] = [];
    const conn = new SessionConnection(relayEndpoint, sessionId, {
      onRouteChange: (diagnostics) => routes.push(`${diagnostics.route}:${diagnostics.fallbackReason ?? ""}`),
    }, {
      remote: true,
      directEndpoint,
      directTransportFactory: directFactory,
    });
    conn.attach();
    const relay = FakeWebSocket.instances[0];
    relay.open();
    relay.emitJSON(TYPE.REPLAY_PROGRESS, { phase: "end", seq: 0 });

    conn.setPreferDirect(true);
    expect(directInstances).toHaveLength(1);
    directInstances[0].authenticate();
    directInstances[0].ready(0);
    expect(routes.at(-1)).toBe("direct:");

    conn.setPreferDirect(false);
    expect(directInstances[0].closed).toBe(true);
    expect(routes.at(-1)).toBe("relay:preference_disabled");
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
