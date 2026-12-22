import type { Status } from "./connection";
import { stripC1Controls } from "./stripC1Controls";

export type EffectiveRemotePermission = "view" | "control" | "full";

export function effectiveRemotePermission(permission?: string): EffectiveRemotePermission {
  switch (permission) {
    case "view":
    case "control":
    case "full":
      return permission;
    default:
      return "full";
  }
}

export function isPasteAllowed(status: Status, permission?: string): boolean {
  return status === "attached" && effectiveRemotePermission(permission) !== "view";
}

export interface CanSendSelectionInput {
  hasSelection: boolean;
  status: Status;
  permission?: string;
  isDriver: boolean;
}

export function canSendSelection(input: CanSendSelectionInput): boolean {
  if (!input.hasSelection) return false;
  if (!input.isDriver) return false;
  return isPasteAllowed(input.status, input.permission);
}

export function clampContextMenuPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth = window.innerWidth,
  viewportHeight = window.innerHeight,
): { left: number; top: number } {
  const margin = 8;
  return {
    left: Math.min(Math.max(x, margin), Math.max(margin, viewportWidth - width - margin)),
    top: Math.min(Math.max(y, margin), Math.max(margin, viewportHeight - height - margin)),
  };
}

// prepareSendPayload shapes a raw xterm selection into bytes ready for
// SessionConnection.sendInput: strips C1 controls (same as typed input),
// normalizes every newline shape to \r (PTY input semantics), collapses
// any run of trailing \r down to one. Returns null if nothing meaningful
// remains — callers should treat null as "no-op".
export function prepareSendPayload(selection: string): string | null {
  const { cleaned } = stripC1Controls(selection);
  if (!cleaned) return null;
  const normalized = cleaned.replace(/\r\n?|\n/g, "\r").replace(/\r+$/, "");
  if (!normalized) return null;
  return normalized + "\r";
}

const TERMINAL_SELECTION_SUBMIT_DELAY_MS = 150;

export interface TerminalSelectionSender {
  sendSelection(selection: string): boolean;
  dispose(): void;
}

export function createTerminalSelectionSender(send: (value: string) => void): TerminalSelectionSender {
  const queue: string[] = [];
  let submitTimer: number | null = null;

  function sendNext(): void {
    const payload = queue.shift();
    if (payload === undefined) {
      submitTimer = null;
      return;
    }

    send(payload.slice(0, -1));
    submitTimer = window.setTimeout(() => {
      send("\r");
      submitTimer = null;
      sendNext();
    }, TERMINAL_SELECTION_SUBMIT_DELAY_MS);
  }

  return {
    sendSelection(selection) {
      const payload = prepareSendPayload(selection);
      if (payload === null) return false;

      queue.push(payload);
      if (submitTimer === null) sendNext();
      return true;
    },
    dispose() {
      queue.length = 0;
      if (submitTimer !== null) window.clearTimeout(submitTimer);
      submitTimer = null;
    },
  };
}
