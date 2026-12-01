import type { TaskState } from "./taskState";

export interface LastOutputDisplay {
  text: string;
  live: boolean;
  title: string;
}

export function nextLastOutputUpdateDelay(
  lastOutputAt: number | undefined,
  taskState: TaskState | string | undefined,
  nowMs: number,
): number | null {
  if (!lastOutputAt || !Number.isFinite(lastOutputAt) || lastOutputAt <= 0 || taskState === "running") {
    return null;
  }

  const elapsedMs = Math.max(0, nowMs - lastOutputAt * 1000);
  let stepMs: number;
  if (elapsedMs < 60_000) stepMs = 60_000;
  else if (elapsedMs < 60 * 60_000) stepMs = 60_000;
  else if (elapsedMs < 24 * 60 * 60_000) stepMs = 60 * 60_000;
  else stepMs = 24 * 60 * 60_000;

  const nextElapsedMs = elapsedMs < stepMs
    ? stepMs
    : (Math.floor(elapsedMs / stepMs) + 1) * stepMs;
  return Math.max(1, Math.ceil(lastOutputAt * 1000 + nextElapsedMs - nowMs));
}

/**
 * Formats the wire's unix-seconds last_output_at for compact session rows.
 * Keep every threshold here so the sidebar and desk widget cannot drift.
 *
 * `live` is driven purely by task state, not by the gap since the last byte.
 * An AI session emits output in bursts with quiet gaps between them, so a
 * freshness window (e.g. "live only within 5s of the last chunk") makes the
 * indicator flip live→now→live every time the model pauses between tokens.
 * A session the backend still reports as `running` *is* live, full stop, so
 * the icon stays stable while the model works.
 */
export function formatLastOutput(
  lastOutputAt: number | undefined,
  taskState: TaskState | string | undefined,
  nowMs: number,
): LastOutputDisplay | null {
  if (!lastOutputAt || !Number.isFinite(lastOutputAt) || lastOutputAt <= 0) return null;

  // A running session is live regardless of the gap since its last chunk —
  // that gap is the model thinking, not the session going idle.
  if (taskState === "running") {
    return { text: "live", live: true, title: "Output active" };
  }

  const rawElapsedMs = nowMs - lastOutputAt * 1000;
  const elapsedMs = Math.max(0, rawElapsedMs);
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  if (elapsedSeconds < 60) {
    return { text: "now", live: false, title: "Last output just now" };
  }
  if (elapsedSeconds < 60 * 60) {
    const text = `${Math.floor(elapsedSeconds / 60)}m`;
    return { text, live: false, title: `Last output ${text} ago` };
  }
  if (elapsedSeconds < 24 * 60 * 60) {
    const text = `${Math.floor(elapsedSeconds / (60 * 60))}h`;
    return { text, live: false, title: `Last output ${text} ago` };
  }
  const text = `${Math.floor(elapsedSeconds / (24 * 60 * 60))}d`;
  return { text, live: false, title: `Last output ${text} ago` };
}
