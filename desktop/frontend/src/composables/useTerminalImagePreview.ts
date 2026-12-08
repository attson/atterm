import type { IBuffer, IDisposable, IMarker, Terminal } from "xterm";
import { terminalImagePreviewBus } from "../lib/terminalImagePreviewBus";
import { cellCoordsAt } from "../lib/terminalCellCoords";
import {
  mapWrappedLogicalLine,
  type BufferLike,
} from "../lib/terminalLinks";

const MAX_LOGICAL_ROWS = 50;
const MAX_CACHED_IMAGES = 32;
const MAX_CACHED_BYTES = 64 * 1024 * 1024;
const PENDING_REANCHOR_MS = 5_000;
const HISTORY_SUBMISSION_WINDOW_MS = 30_000;
const IMAGE_PLACEHOLDER_RE = /\[Image #\d+\]/g;
const AGY_IMAGE_GROUP_RE = /\b([1-9]\d*) (?:image\(s\)|media attached) \([^()\r\n]*\)  \([^()\r\n]*\)/g;

export interface ImagePlaceholderMatch {
  start: number;
  end: number;
  text: string;
}

export interface ImagePlaceholderSegment {
  match: ImagePlaceholderMatch;
  occurrence: number;
  logicalFirstRow: number;
  row: number;
  startCell: number;
  endCell: number;
}

export interface TerminalImagePreviewTarget {
  kind: "classic" | "agy";
  start: number;
  end: number;
  text: string;
  count: number;
  slotStart: number;
}

export interface TerminalImagePreviewTargetSegment {
  target: TerminalImagePreviewTarget;
  logicalFirstRow: number;
  row: number;
  startCell: number;
  endCell: number;
}

export function detectImagePlaceholders(text: string): ImagePlaceholderMatch[] {
  const matches: ImagePlaceholderMatch[] = [];
  IMAGE_PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMAGE_PLACEHOLDER_RE.exec(text)) !== null) {
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
    });
  }
  return matches;
}

export function detectTerminalImagePreviewTargets(text: string): TerminalImagePreviewTarget[] {
  const candidates: Omit<TerminalImagePreviewTarget, "slotStart">[] =
    detectImagePlaceholders(text).map((match) => ({
      ...match,
      kind: "classic",
      count: 1,
    }));

  AGY_IMAGE_GROUP_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AGY_IMAGE_GROUP_RE.exec(text)) !== null) {
    const count = Number(match[1]);
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CACHED_IMAGES) continue;
    candidates.push({
      kind: "agy",
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      count,
    });
  }

  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const targets: TerminalImagePreviewTarget[] = [];
  let slotStart = 0;
  let occupiedUntil = -1;
  for (const candidate of candidates) {
    if (candidate.start < occupiedUntil) continue;
    targets.push({ ...candidate, slotStart });
    slotStart += candidate.count;
    occupiedUntil = candidate.end;
  }
  return targets;
}

function logicalFirstRow(buffer: BufferLike, row: number, maxRows: number): number {
  let first = row;
  for (let steps = 0; steps < maxRows && first > 0; steps++) {
    const line = buffer.getLine(first);
    if (!line?.isWrapped) break;
    first--;
  }
  return first;
}

export function imagePlaceholderSegmentsAtBufferRow(
  buffer: BufferLike,
  row: number,
  cols: number,
  maxRows: number,
): ImagePlaceholderSegment[] {
  const firstRow = logicalFirstRow(buffer, row, maxRows);
  const mapped = mapWrappedLogicalLine(buffer, firstRow, cols, maxRows);
  const wantedRelativeRow = row - firstRow;
  const segments: ImagePlaceholderSegment[] = [];

  detectImagePlaceholders(mapped.text).forEach((match, occurrence) => {
    let start = match.start;
    while (start < match.end) {
      const relativeRow = mapped.cellY[start];
      if (relativeRow === undefined) break;
      let end = start + 1;
      while (end < match.end && mapped.cellY[end] === relativeRow) end++;
      if (relativeRow === wantedRelativeRow) {
        segments.push({
          match,
          occurrence,
          logicalFirstRow: firstRow,
          row,
          startCell: mapped.cellStart[start],
          // Image placeholders are ASCII, so every visible character is one
          // cell even when the logical line also contains wide glyphs.
          endCell: mapped.cellStart[end - 1] + 1,
        });
      }
      start = end;
    }
  });

  return segments;
}

export function terminalImagePreviewTargetSegmentsAtBufferRow(
  buffer: BufferLike,
  row: number,
  cols: number,
  maxRows: number,
): TerminalImagePreviewTargetSegment[] {
  const firstRow = logicalFirstRow(buffer, row, maxRows);
  const mapped = mapWrappedLogicalLine(buffer, firstRow, cols, maxRows);
  const wantedRelativeRow = row - firstRow;
  const segments: TerminalImagePreviewTargetSegment[] = [];

  for (const target of detectTerminalImagePreviewTargets(mapped.text)) {
    let start = target.start;
    while (start < target.end) {
      const relativeRow = mapped.cellY[start];
      if (relativeRow === undefined) break;
      let end = start + 1;
      while (end < target.end && mapped.cellY[end] === relativeRow) end++;
      if (relativeRow === wantedRelativeRow) {
        segments.push({
          target,
          logicalFirstRow: firstRow,
          row,
          startCell: mapped.cellStart[start],
          endCell: mapped.cellEnd[end - 1],
        });
      }
      start = end;
    }
  }

  return segments;
}

interface CachedImage {
  id: string;
  file: Blob;
  name: string;
  marker: IMarker | null;
  occurrence: number;
  historyOccurrence: number;
  bound: boolean;
  targetKind: TerminalImagePreviewTarget["kind"] | "";
  queuedAt: number;
  terminalSignature: string;
  historySignature: string;
  agyGroupID: string;
  agyGroupCount: number;
  agySubmittedAt: number;
  lastLine: number;
  reanchorUntil: number;
}

export interface UseTerminalImagePreviewDeps {
  term: Terminal;
  sessionId: () => string;
}

export interface SessionHistoryImagePreview {
  file: Blob;
  name: string;
}

export interface SessionHistoryImageItem {
  text: string;
  submitted_at_unix_ms: number;
}

export interface TerminalImagePreviewController extends IDisposable {
  noteInput(data: string): void;
  resolveHistoryAttachments(
    items: readonly SessionHistoryImageItem[],
  ): SessionHistoryImagePreview[][];
  resolveHistoryImage(
    text: string,
    submittedAtUnixMS: number,
    occurrence: number,
  ): SessionHistoryImagePreview | null;
}

interface XtermMouseInternals {
  screenElement?: HTMLElement;
  _mouseService?: {
    getCoords(
      event: { clientX: number; clientY: number },
      element: HTMLElement,
      cols: number,
      rows: number,
    ): [number, number] | undefined;
  };
}

function targetsOnLogicalLine(
  buffer: IBuffer,
  firstRow: number,
  cols: number,
): TerminalImagePreviewTarget[] {
  if (firstRow < 0 || firstRow >= buffer.length) return [];
  return detectTerminalImagePreviewTargets(
    mapWrappedLogicalLine(buffer as unknown as BufferLike, firstRow, cols, MAX_LOGICAL_ROWS).text,
  );
}

function targetSlotCount(targets: TerminalImagePreviewTarget[]): number {
  const last = targets[targets.length - 1];
  return last ? last.slotStart + last.count : 0;
}

function targetAtSlot(
  targets: TerminalImagePreviewTarget[],
  slot: number,
): TerminalImagePreviewTarget | null {
  return targets.find((target) =>
    slot >= target.slotStart && slot < target.slotStart + target.count,
  ) ?? null;
}

function classicOccurrenceForTarget(
  targets: TerminalImagePreviewTarget[],
  wanted: TerminalImagePreviewTarget,
): number {
  let occurrence = 0;
  for (const target of targets) {
    if (target === wanted) return target.kind === "classic" ? occurrence : -1;
    if (target.kind === "classic") occurrence++;
  }
  return -1;
}

function logicalLineText(buffer: IBuffer, firstRow: number, cols: number): string {
  if (firstRow < 0 || firstRow >= buffer.length) return "";
  return mapWrappedLogicalLine(
    buffer as unknown as BufferLike,
    firstRow,
    cols,
    MAX_LOGICAL_ROWS,
  ).text.trimEnd();
}

function imageLineSignature(text: string): string {
  const first = detectImagePlaceholders(text)[0];
  return first ? text.slice(first.start).trimEnd() : "";
}

function terminalLineSignature(text: string): string {
  const targets = detectTerminalImagePreviewTargets(text);
  const first = targets[0];
  if (!first) return "";

  let signature = "";
  let cursor = first.start;
  for (const target of targets) {
    if (target.start < cursor) continue;
    signature += text.slice(cursor, target.start);
    signature += target.kind === "agy"
      ? `[atterm-agy-images:${target.count}]`
      : target.text;
    cursor = target.end;
  }
  return (signature + text.slice(cursor)).trimEnd();
}

export function useTerminalImagePreview(
  deps: UseTerminalImagePreviewDeps,
): TerminalImagePreviewController {
  const { term, sessionId } = deps;
  let entries: CachedImage[] = [];
  let disposed = false;
  let hoverKey = "";
  let hoverEntryIDs: string[] = [];
  let hoverURLs: string[] = [];
  let hoverElement: HTMLDivElement | null = null;
  let nextAgyGroupID = 1;

  function hideHover(key?: string): void {
    if (key && hoverKey !== key) return;
    hoverElement?.remove();
    hoverElement = null;
    for (const url of hoverURLs) URL.revokeObjectURL(url);
    hoverURLs = [];
    hoverEntryIDs = [];
    hoverKey = "";
  }

  function showHover(group: CachedImage[], key: string, event: MouseEvent): void {
    hideHover();
    const host = term.element;
    if (!host || !group.length) return;

    const urls: string[] = [];
    try {
      for (const entry of group) urls.push(URL.createObjectURL(entry.file));
    } catch {
      for (const url of urls) URL.revokeObjectURL(url);
      return;
    }

    const tooltip = document.createElement("div");
    tooltip.className = "xterm-hover atterm-image-hover";
    tooltip.setAttribute("role", "tooltip");
    const multiple = group.length > 1;
    Object.assign(tooltip.style, {
      position: "absolute",
      zIndex: "30",
      maxWidth: multiple ? "min(560px, calc(100% - 16px))" : "min(320px, calc(100% - 16px))",
      maxHeight: multiple ? "min(420px, calc(100% - 16px))" : "260px",
      padding: "6px",
      border: "1px solid rgba(255, 255, 255, 0.2)",
      borderRadius: "6px",
      background: "rgba(18, 18, 20, 0.96)",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
      overflow: "hidden",
      pointerEvents: "none",
    });

    const imageHost = multiple ? document.createElement("div") : tooltip;
    if (multiple) {
      const cols = Math.min(6, Math.ceil(Math.sqrt(group.length)));
      const rows = Math.ceil(group.length / cols);
      const hostRect = host.getBoundingClientRect();
      const availableWidth = Math.max(1, Math.min(540, (hostRect.width || 560) - 28));
      const availableHeight = Math.max(1, Math.min(400, (hostRect.height || 420) - 28));
      const horizontalGap = cols > 1
        ? Math.floor((availableWidth - cols) / (cols - 1))
        : 6;
      const verticalGap = rows > 1
        ? Math.floor((availableHeight - rows) / (rows - 1))
        : 6;
      const gap = Math.max(0, Math.min(6, horizontalGap, verticalGap));
      const tileWidth = Math.max(1, Math.floor((availableWidth - (cols - 1) * gap) / cols));
      const tileHeight = Math.max(1, Math.floor((availableHeight - (rows - 1) * gap) / rows));
      Object.assign(imageHost.style, {
        display: "grid",
        gridTemplateColumns: `repeat(${cols}, ${tileWidth}px)`,
        gridAutoRows: `${tileHeight}px`,
        gap: `${gap}px`,
      });
      tooltip.appendChild(imageHost);
    }

    group.forEach((entry, index) => {
      const image = document.createElement("img");
      image.src = urls[index];
      image.alt = entry.name;
      Object.assign(image.style, {
        display: "block",
        width: multiple ? "100%" : "auto",
        height: multiple ? "100%" : "auto",
        maxWidth: multiple ? "none" : "300px",
        maxHeight: multiple ? "none" : "240px",
        objectFit: "contain",
      });
      imageHost.appendChild(image);
    });

    const rect = host.getBoundingClientRect();
    host.appendChild(tooltip);
    const tooltipRect = tooltip.getBoundingClientRect();
    const fallbackWidth = multiple ? 560 : 320;
    const fallbackHeight = multiple ? 420 : 260;
    const width = Math.min(tooltipRect.width || fallbackWidth, Math.max(0, rect.width - 16));
    const height = Math.min(tooltipRect.height || fallbackHeight, Math.max(0, rect.height - 16));
    const left = Math.max(8, Math.min(
      event.clientX - rect.left + 12,
      Math.max(8, rect.width - width - 8),
    ));
    const top = Math.max(8, Math.min(
      event.clientY - rect.top + 12,
      Math.max(8, rect.height - height - 8),
    ));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    hoverKey = key;
    hoverEntryIDs = group.map((entry) => entry.id);
    hoverURLs = urls;
    hoverElement = tooltip;
  }

  function removeEntry(entry: CachedImage, disposeMarker: boolean): void {
    entries = entries.filter((candidate) => candidate !== entry);
    if (hoverEntryIDs.includes(entry.id)) hideHover();
    const marker = entry.marker;
    entry.marker = null;
    if (disposeMarker && marker && !marker.isDisposed) marker.dispose();
  }

  function removeEntryByID(id: string): void {
    const entry = entries.find((candidate) => candidate.id === id);
    if (entry) removeEntry(entry, true);
  }

  function retireTerminalBinding(entry: CachedImage): void {
    const marker = entry.marker;
    entry.marker = null;
    entry.reanchorUntil = 0;
    if (marker && !marker.isDisposed) marker.dispose();
  }

  function enforceCacheLimit(): void {
    let bytes = entries.reduce((sum, entry) => sum + entry.file.size, 0);
    while (entries.length > MAX_CACHED_IMAGES || bytes > MAX_CACHED_BYTES) {
      const oldest = entries[0];
      if (!oldest) break;
      bytes -= oldest.file.size;
      removeEntry(oldest, true);
    }
  }

  function anchorEntry(entry: CachedImage, firstRow: number, cursorRow: number): boolean {
    const marker = term.registerMarker(firstRow - cursorRow);
    if (!marker) return false;
    entry.marker = marker;
    entry.lastLine = firstRow;
    marker.onDispose(() => {
      if (entry.marker !== marker) return;
      entry.marker = null;
      entry.reanchorUntil = Date.now() + PENDING_REANCHOR_MS;
    });
    return true;
  }

  function syncAgyGroup(
    entry: CachedImage,
    target: TerminalImagePreviewTarget,
    firstRow: number,
  ): void {
    if (target.kind !== "agy") return;
    const slotEnd = target.slotStart + target.count;
    const peers = entries.filter((candidate) => {
      const marker = candidate.marker;
      return marker !== null
        && !marker.isDisposed
        && marker.line === firstRow
        && candidate.occurrence >= target.slotStart
        && candidate.occurrence < slotEnd;
    });
    const groupID = entry.agyGroupID
      || peers.find((candidate) => candidate.agyGroupID)?.agyGroupID
      || `agy-${nextAgyGroupID++}`;
    for (const peer of peers) {
      peer.agyGroupID = groupID;
      peer.agyGroupCount = target.count;
    }
    entry.agyGroupID = groupID;
    entry.agyGroupCount = target.count;
  }

  function findRedrawnLine(buffer: IBuffer, entry: CachedImage): number | null {
    if (!entry.terminalSignature) return null;
    const rows = Math.max(1, term.rows);
    const start = Math.max(0, Math.min(buffer.viewportY, entry.lastLine) - rows);
    const end = Math.min(
      buffer.length - 1,
      Math.max(buffer.viewportY + rows - 1, entry.lastLine) + rows,
    );
    let best: number | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let row = start; row <= end; row++) {
      const line = buffer.getLine(row);
      if (!line || line.isWrapped) continue;
      const signature = terminalLineSignature(logicalLineText(buffer, row, term.cols));
      if (signature !== entry.terminalSignature) continue;
      const distance = Math.abs(row - entry.lastLine);
      if (distance < bestDistance) {
        best = row;
        bestDistance = distance;
      }
    }
    return best;
  }

  function refreshBindings(): void {
    if (disposed) return;
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return;

    const cursorRow = buffer.baseY + buffer.cursorY;
    for (const entry of [...entries]) {
      let marker = entry.marker;
      if (!marker || marker.isDisposed || marker.line < 0) {
        if (Date.now() > entry.reanchorUntil) {
          if (entry.bound && (
            (entry.targetKind === "classic" && entry.historySignature)
            || (entry.targetKind === "agy" && entry.agySubmittedAt > 0)
          )) {
            retireTerminalBinding(entry);
          } else {
            removeEntry(entry, false);
          }
          continue;
        }
        const firstRow = entry.bound
          ? findRedrawnLine(buffer, entry)
          : logicalFirstRow(buffer as unknown as BufferLike, cursorRow, MAX_LOGICAL_ROWS);
        if (firstRow === null) continue;
        if (!anchorEntry(entry, firstRow, cursorRow)) continue;
        marker = entry.marker;
      }
      if (!marker) continue;
      const firstRow = logicalFirstRow(
        buffer as unknown as BufferLike,
        marker.line,
        MAX_LOGICAL_ROWS,
      );
      const targets = targetsOnLogicalLine(buffer, firstRow, term.cols);
      const target = targetAtSlot(targets, entry.occurrence);
      if (!entry.bound && target) {
        entry.bound = true;
        entry.targetKind = target.kind;
        entry.historyOccurrence = classicOccurrenceForTarget(targets, target);
        syncAgyGroup(entry, target, firstRow);
      }
      if (entry.bound) {
        if (target && target.kind === entry.targetKind) {
          // Keep the complete visible input signature current so a full-screen
          // TUI can redraw the target without losing its local Blob binding.
          entry.lastLine = firstRow;
          const text = logicalLineText(buffer, firstRow, term.cols);
          entry.terminalSignature = terminalLineSignature(text);
          entry.historySignature = entry.targetKind === "classic"
            ? imageLineSignature(text)
            : "";
          entry.historyOccurrence = classicOccurrenceForTarget(targets, target);
          syncAgyGroup(entry, target, firstRow);
          continue;
        }

        // Full-screen TUIs can erase/reuse a physical row without disposing
        // its marker. Preserve the last line signature and relocate just as we
        // do for a disposed marker; replacing it with an empty signature here
        // would make the submitted history line impossible to recover.
        entry.marker = null;
        entry.reanchorUntil = Date.now() + PENDING_REANCHOR_MS;
        if (!marker.isDisposed) marker.dispose();
        const redrawnRow = findRedrawnLine(buffer, entry);
        if (redrawnRow !== null) anchorEntry(entry, redrawnRow, cursorRow);
      } else {
        entry.lastLine = firstRow;
      }
    }
  }

  function queueImage(file: Blob, name: string, id: string): void {
    if (disposed) return;
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return;

    // A stale binding can share the current physical row after a TUI erases
    // and reuses it. Drop it before counting the new prompt's occurrences.
    for (const entry of [...entries]) {
      const marker = entry.marker;
      if (!entry.bound || !marker || marker.isDisposed) continue;
      const target = targetAtSlot(
        targetsOnLogicalLine(buffer, marker.line, term.cols),
        entry.occurrence,
      );
      if (!target || target.kind !== entry.targetKind) {
        if ((entry.targetKind === "classic" && entry.historySignature)
          || (entry.targetKind === "agy" && entry.agySubmittedAt > 0)) {
          retireTerminalBinding(entry);
        } else {
          removeEntry(entry, true);
        }
      }
    }

    const cursorRow = buffer.baseY + buffer.cursorY;
    const firstRow = logicalFirstRow(buffer as unknown as BufferLike, cursorRow, MAX_LOGICAL_ROWS);
    const existingCount = targetSlotCount(targetsOnLogicalLine(buffer, firstRow, term.cols));
    const reservedCount = entries.filter((entry) =>
      !entry.bound
      && entry.marker !== null
      && !entry.marker.isDisposed
      && entry.marker.line === firstRow,
    ).length;

    const entry: CachedImage = {
      id,
      file,
      name,
      marker: null,
      occurrence: existingCount + reservedCount,
      historyOccurrence: -1,
      bound: false,
      targetKind: "",
      queuedAt: Date.now(),
      terminalSignature: "",
      historySignature: "",
      agyGroupID: "",
      agyGroupCount: 0,
      agySubmittedAt: 0,
      lastLine: firstRow,
      reanchorUntil: Date.now() + PENDING_REANCHOR_MS,
    };
    if (!anchorEntry(entry, firstRow, cursorRow)) return;
    entries.push(entry);
    enforceCacheLimit();
    refreshBindings();
  }

  interface PreviewHit {
    entries: CachedImage[];
    key: string;
  }

  function entriesForSegment(
    segment: TerminalImagePreviewTargetSegment,
  ): CachedImage[] | null {
    const group: CachedImage[] = [];
    const firstSlot = segment.target.slotStart;
    const endSlot = firstSlot + segment.target.count;
    for (let slot = firstSlot; slot < endSlot; slot++) {
      const entry = entries.find((candidate) => {
        const marker = candidate.marker;
        return candidate.bound
          && candidate.targetKind === segment.target.kind
          && marker !== null
          && !marker.isDisposed
          && marker.line === segment.logicalFirstRow
          && candidate.occurrence === slot;
      });
      if (!entry) return null;
      group.push(entry);
    }
    return group;
  }

  function previewHitForSegment(
    segment: TerminalImagePreviewTargetSegment,
  ): PreviewHit | null {
    const group = entriesForSegment(segment);
    if (!group) return null;
    return {
      entries: group,
      key: group.map((entry) => entry.id).join("\u0000"),
    };
  }

  function previewAtCell(bufferRow: number, col: number): PreviewHit | null {
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return null;
    const segments = terminalImagePreviewTargetSegmentsAtBufferRow(
      buffer as unknown as BufferLike,
      bufferRow,
      term.cols,
      MAX_LOGICAL_ROWS,
    ).filter((segment) => col >= segment.startCell && col < segment.endCell);
    for (const segment of segments) {
      const hit = previewHitForSegment(segment);
      if (hit) return hit;
    }
    return null;
  }

  function onTerminalMouseMove(event: MouseEvent): void {
    const host = term.element;
    const internals = (term as unknown as { _core?: XtermMouseInternals })._core;
    const screen = internals?.screenElement
      ?? host?.querySelector<HTMLElement>(".xterm-screen");
    const rendererCoords = screen
      ? internals?._mouseService?.getCoords(event, screen, term.cols, term.rows)
      : undefined;
    const grid = screen ?? host?.querySelector<HTMLElement>(".xterm-rows");
    if (!grid) {
      hideHover();
      return;
    }
    // xterm applies renderer-specific padding, DPR and cell rounding here.
    // Its screen is covered by our scrollable viewport, so the link provider
    // cannot receive the event itself, but the same mouse service can still
    // resolve coordinates from the capture listener on the terminal root.
    const hit = rendererCoords
      ? { col: rendererCoords[0] - 1, row: rendererCoords[1] - 1 }
      : cellCoordsAt(event.clientX, event.clientY, term, grid);
    if (!hit) {
      hideHover();
      return;
    }
    const preview = previewAtCell(term.buffer.active.viewportY + hit.row, hit.col);
    if (!preview) {
      hideHover();
      return;
    }
    if (hoverKey !== preview.key) showHover(preview.entries, preview.key, event);
  }

  function onTerminalMouseLeave(): void {
    hideHover();
  }

  function resolveHistoryImage(
    text: string,
    submittedAtUnixMS: number,
    occurrence: number,
  ): SessionHistoryImagePreview | null {
    const signature = imageLineSignature(text);
    if (!signature || !Number.isFinite(submittedAtUnixMS) || occurrence < 0) return null;

    let best: CachedImage | null = null;
    let ambiguous = false;
    for (const entry of entries) {
      if (!entry.bound
        || entry.targetKind !== "classic"
        || entry.historySignature !== signature
        || entry.historyOccurrence !== occurrence
        || entry.queuedAt > submittedAtUnixMS) {
        continue;
      }
      if (!best || entry.queuedAt > best.queuedAt) {
        best = entry;
        ambiguous = false;
      } else if (entry.queuedAt === best.queuedAt) {
        ambiguous = true;
      }
    }
    if (!best || ambiguous) return null;
    return { file: best.file, name: best.name };
  }

  function noteInput(data: string): void {
    if (!/[\r\n]/.test(data)) return;
    const submittedAt = Date.now();
    const groups = new Map<string, CachedImage[]>();
    for (const entry of entries) {
      if (!entry.bound
        || entry.targetKind !== "agy"
        || !entry.agyGroupID
        || entry.agySubmittedAt > 0) {
        continue;
      }
      const group = groups.get(entry.agyGroupID) ?? [];
      group.push(entry);
      groups.set(entry.agyGroupID, group);
    }
    for (const group of groups.values()) {
      const count = group[0]?.agyGroupCount ?? 0;
      if (count < 1 || group.length !== count) continue;
      group.sort((a, b) => a.occurrence - b.occurrence);
      for (const entry of group) entry.agySubmittedAt = submittedAt;
    }
  }

  function resolveHistoryAttachments(
    items: readonly SessionHistoryImageItem[],
  ): SessionHistoryImagePreview[][] {
    const resolved = items.map(() => [] as SessionHistoryImagePreview[]);
    const groups = new Map<string, CachedImage[]>();
    for (const entry of entries) {
      if (entry.targetKind !== "agy" || !entry.agyGroupID || entry.agySubmittedAt <= 0) continue;
      const group = groups.get(entry.agyGroupID) ?? [];
      group.push(entry);
      groups.set(entry.agyGroupID, group);
    }

    const submissions = new Map<number, CachedImage[]>();
    for (const group of groups.values()) {
      const count = group[0]?.agyGroupCount ?? 0;
      if (count < 1 || group.length !== count) continue;
      group.sort((a, b) => a.occurrence - b.occurrence);
      const submittedAt = group[0].agySubmittedAt;
      if (!group.every((entry) => entry.agySubmittedAt === submittedAt)) continue;
      const batch = submissions.get(submittedAt) ?? [];
      batch.push(...group);
      submissions.set(submittedAt, batch);
    }

    const orderedItems = items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => a.item.submitted_at_unix_ms - b.item.submitted_at_unix_ms);
    const claimed = new Set<number>();
    for (const [submittedAt, batch] of [...submissions.entries()].sort((a, b) => a[0] - b[0])) {
      const match = orderedItems.find(({ item, index }) => {
        const delta = item.submitted_at_unix_ms - submittedAt;
        return !claimed.has(index) && delta >= 0 && delta <= HISTORY_SUBMISSION_WINDOW_MS;
      });
      if (!match) continue;
      claimed.add(match.index);
      resolved[match.index] = batch
        .sort((a, b) => a.occurrence - b.occurrence)
        .map(({ file, name }) => ({ file, name }));
    }
    return resolved;
  }

  const offPaste = terminalImagePreviewBus.on((event) => {
    if (event.sessionId !== sessionId()) return;
    if (event.kind === "cancel") {
      removeEntryByID(event.id);
      return;
    }
    queueImage(event.file, event.name, event.id);
  });
  const parsedDisposable = term.onWriteParsed(refreshBindings);
  term.element?.addEventListener("mousemove", onTerminalMouseMove, true);
  term.element?.addEventListener("mouseleave", onTerminalMouseLeave, true);

  const providerDisposable = term.registerLinkProvider({
    provideLinks(y, callback) {
      if (disposed) {
        callback(undefined);
        return;
      }
      const buffer = term.buffer.active;
      if (buffer.type !== "normal") {
        callback(undefined);
        return;
      }
      const row = y - 1;
      const segments = terminalImagePreviewTargetSegmentsAtBufferRow(
        buffer as unknown as BufferLike,
        row,
        term.cols,
        MAX_LOGICAL_ROWS,
      );
      const links = segments.flatMap((segment) => {
        const hit = previewHitForSegment(segment);
        if (!hit) return [];
        return [{
          range: {
            start: { x: segment.startCell + 1, y },
            end: { x: segment.endCell, y },
          },
          text: segment.target.text,
          decorations: { underline: true, pointerCursor: true },
          activate() {},
          hover(event: MouseEvent) { showHover(hit.entries, hit.key, event); },
          leave() { hideHover(hit.key); },
          dispose() { hideHover(hit.key); },
        }];
      });
      callback(links.length ? links : undefined);
    },
  });

  return {
    noteInput,
    resolveHistoryAttachments,
    resolveHistoryImage,
    dispose() {
      if (disposed) return;
      disposed = true;
      offPaste();
      parsedDisposable.dispose();
      providerDisposable.dispose();
      term.element?.removeEventListener("mousemove", onTerminalMouseMove, true);
      term.element?.removeEventListener("mouseleave", onTerminalMouseLeave, true);
      hideHover();
      const remaining = entries;
      entries = [];
      for (const entry of remaining) {
        const marker = entry.marker;
        entry.marker = null;
        if (marker && !marker.isDisposed) marker.dispose();
      }
    },
  };
}

