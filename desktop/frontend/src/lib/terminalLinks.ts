import { parseFileLocation, type FileLocation } from "./fileLocation";

export type LinkKind = "http" | "file" | "path";

export interface LinkMatch {
  /** Inclusive column index in the source line. */
  start: number;
  /** Exclusive column index in the source line. */
  end: number;
  /** Matched text (already trimmed of trailing punctuation). */
  text: string;
  kind: LinkKind;
  /** The visible link has a checked closing delimiter, not just a token boundary. */
  closed?: boolean;
}

// URL scheme regex: http(s)://… and file://…
// Body chars: anything that is not whitespace or a control character. Trailing
// punctuation is trimmed in a second pass so we can keep balanced `()` inside
// (e.g. Wikipedia titles) while still dropping a stray sentence-end `)`.
const URL_RE = /\b(https?|file):\/\/[^\s\x00-\x1f]+/g;

// Path candidates start at the line boundary or after a delimiter. Capturing
// the delimiter avoids lookbehind, which older WebKit rejects at module load.
// Classification below keeps this token sweep conservative for bare relative
// paths while still accepting explicit ./ and ../ forms.
const PATH_TOKEN_RE = /(^|[\s(){}\[\]<>"'`（）【】]+)([^\s\x00-\x1f]+)/g;

const TRAILING_TRIM = new Set([
  ".", ",", ";", ":", "!", "?", '"', "'",
  "\u3002", "\uff0c", "\uff1b", "\uff1a", "\uff01", "\uff1f",
  "\u201d", "\u2019", "\u300d", "\u300f",
]);

const BALANCED_CLOSERS: Record<string, string> = {
  ")": "(",
  "]": "[",
  "\uff09": "\uff08",
  "\u3011": "\u3010",
};

function trimTrailing(text: string): string {
  let end = text.length;
  while (end > 0) {
    const ch = text[end - 1];
    if (TRAILING_TRIM.has(ch)) {
      end--;
      continue;
    }
    const open = BALANCED_CLOSERS[ch];
    if (open) {
      const opens = countChar(text.slice(0, end - 1), open);
      const closes = countChar(text.slice(0, end - 1), ch);
      if (opens <= closes) {
        end--;
        continue;
      }
    }
    break;
  }
  return text.slice(0, end);
}

function trimPathToken(text: string): { text: string; leadingTrim: number } {
  let trimmed = trimTrailing(text);
  let leadingTrim = 0;
  while (trimmed.length >= 2) {
    const open = trimmed[0];
    const close = trimmed[trimmed.length - 1];
    if (BALANCED_CLOSERS[close] !== open) break;
    trimmed = trimTrailing(trimmed.slice(1, -1));
    leadingTrim++;
  }
  return { text: trimmed, leadingTrim };
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n++;
  return n;
}

function isPathCandidate(text: string): boolean {
  if (
    text.startsWith("/") ||
    text.startsWith("~/") ||
    text.startsWith("./") ||
    text.startsWith("../")
  ) {
    return true;
  }
  if (!text.includes("/") || text.includes("://")) return false;

  const segments = text.split("/").filter(Boolean);
  if (segments.length < 2 || segments.every((segment) => /^\d+$/.test(segment))) {
    return false;
  }
  const last = segments[segments.length - 1];
  const slashCount = countChar(text, "/");
  return slashCount >= 2 || (last.includes(".") && last !== "." && last !== "..");
}

export function detectLinks(line: string | null | undefined): LinkMatch[] {
  if (!line) return [];
  const out: LinkMatch[] = [];

  URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_RE.exec(line)) !== null) {
    const raw = m[0];
    const trimmed = trimTrailing(raw);
    if (!trimmed) continue;
    const start = m.index;
    out.push({
      start,
      end: start + trimmed.length,
      text: trimmed,
      kind: m[1] === "file" ? "file" : "http",
    });
  }

  PATH_TOKEN_RE.lastIndex = 0;
  while ((m = PATH_TOKEN_RE.exec(line)) !== null) {
    // Group 1 is the consumed leading delimiter (empty at start-of-line);
    // drop it so start/text describe just the path itself.
    const lead = m[1];
    const raw = m[2];
    const { text: trimmed, leadingTrim } = trimPathToken(raw);
    if (!trimmed || !isPathCandidate(trimmed)) continue;
    const start = m.index + lead.length + leadingTrim;
    const end = start + trimmed.length;
    // Skip if this overlaps with any URL match already produced.
    if (out.some((u) => start < u.end && end > u.start)) continue;
    out.push({ start, end, text: trimmed, kind: "path" });
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}

/** Canonicalize a detected/OSC link before any user action consumes it. */
export function normalizeLinkMatch(match: LinkMatch): LinkMatch | null {
  const text = stripEncodedMarkdownSuffix(match.text);
  const normalized = detectLinks(text).find((candidate) =>
    candidate.kind === match.kind && (match.kind === "path" || candidate.start === 0),
  );
  if (!normalized) return null;
  return {
    start: 0,
    end: normalized.text.length,
    text: normalized.text,
    kind: normalized.kind,
  };
}

function stripEncodedMarkdownSuffix(text: string): string {
  let parenDepth = 0;
  for (let index = 0; index < text.length;) {
    const encoded = text.slice(index, index + 3).toLowerCase();
    const tokenLength = encoded === "%28" || encoded === "%29" ? 3 : 1;
    const ch = encoded === "%28" ? "(" : encoded === "%29" ? ")" : text[index];
    if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
      } else if (startsEncodedProseSuffix(text.slice(index + tokenLength))) {
        return text.slice(0, index);
      }
    }
    index += tokenLength;
  }
  return text;
}

function startsEncodedProseSuffix(suffix: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(suffix);
  } catch {
    return false;
  }
  if (!decoded) return true;
  const punctuation = /^[.,;:!?"'\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u201d\u2019\u300d\u300f]*/;
  const afterPunctuation = decoded.slice(decoded.match(punctuation)?.[0].length ?? 0);
  return /^\s/.test(afterPunctuation);
}

/** Minimal slice of xterm's IBufferCell the cell mapper needs. */
export interface CellLike {
  getChars(): string;
  getWidth(): number;
}

/** Minimal slice of xterm's IBufferLine the cell mapper needs. */
export interface BufferLineLike {
  getCell(x: number): CellLike | undefined;
}

export interface MappedLine {
  /** Visible text, one substring per non-spacer cell (a wide glyph -> its char). */
  text: string;
  /**
   * cellStart[i] = 0-based terminal cell column where text[i] begins;
   * cellStart[text.length] = the column just past the last cell. A link
   * spanning text[a, b) therefore occupies cells [cellStart[a], cellStart[b]).
   */
  cellStart: number[];
}

/**
 * Walk a terminal buffer line cell by cell, reproducing the visible string the
 * way xterm's translateToString() does while recording which cell column each
 * string char lands on.
 *
 * This is what lets us translate detectLinks()'s *string-index* spans into the
 * *cell columns* that xterm's link ranges and mouse hit-testing speak. The two
 * diverge whenever the line holds wide glyphs (CJK, emoji): a wide glyph is one
 * string char but two cells, so without this mapping a link's underline drifts
 * left one column per preceding wide glyph.
 */
export function mapBufferLineCells(
  line: BufferLineLike,
  cols: number,
): MappedLine {
  let text = "";
  const cellStart: number[] = [];
  let endExclusive = 0;
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x);
    if (!cell) continue;
    const width = cell.getWidth();
    if (width === 0) continue; // spacer cell trailing a wide glyph
    const chars = cell.getChars() || " "; // an unwritten cell renders as a space
    for (let k = 0; k < chars.length; k++) cellStart.push(x);
    text += chars;
    endExclusive = x + width;
  }
  cellStart.push(endExclusive);
  return { text, cellStart };
}

/** True when a 0-based cell column falls within a detected link's cell span. */
export function cellInLink(
  col: number,
  m: Pick<LinkMatch, "start" | "end">,
  cellStart: number[],
): boolean {
  return col >= cellStart[m.start] && col < cellStart[m.end];
}

export interface PointerPos {
  x: number;
  y: number;
}

const DRAG_THRESHOLD_PX = 5;

/**
 * Decide whether a click on a detected link should open it. Only Ctrl+click
 * opens the link; plain clicks stay available for normal terminal selection and
 * focus. Shift/alt clicks never open, and a click preceded by a mousedown that
 * moved more than DRAG_THRESHOLD_PX is treated as a text drag-select, not an
 * activation. isMac is currently unused because the product intentionally uses
 * Ctrl+click rather than Cmd-click here.
 */
export function shouldActivateLink(
  e: Pick<MouseEvent, "shiftKey" | "altKey" | "ctrlKey" | "clientX" | "clientY">,
  downPos: PointerPos | null,
  _isMac: boolean,
): boolean {
  if (!e.ctrlKey) return false;
  if (e.shiftKey || e.altKey) return false;
  if (downPos) {
    const dx = e.clientX - downPos.x;
    const dy = e.clientY - downPos.y;
    if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) return false;
  }
  return true;
}

export function normalizeForOpen(
  match: LinkMatch,
  homeDir: string | undefined,
): string | null {
  const t = match.text;
  if (match.kind === "http" || match.kind === "file") return t;
  if (t.startsWith("~/") || t === "~/") {
    if (!homeDir) return null;
    const home = homeDir.replace(/\/+$/, "");
    return `file://${home}${t.slice(1)}`;
  }
  return `file://${t}`;
}

/** Resolve a terminal path to the absolute path consumed by file reveal. */
export function resolvePathForReveal(
  match: LinkMatch,
  homeDir: string | undefined,
  cwd: string | undefined,
): string | null {
  return resolveFileLocationForReveal(match, homeDir, cwd)?.path ?? null;
}

export function resolveFileLocationForReveal(
  match: LinkMatch,
  homeDir: string | undefined,
  cwd: string | undefined,
): FileLocation | null {
  if (match.kind === "http") return null;
  const location = parseFileLocation(match.text);
  const raw = location.path;
  let path: string;
  if (match.kind === "file") {
    path = raw.startsWith("file://") ? raw.slice("file://".length) : raw;
  } else if (raw.startsWith("/")) {
    path = raw;
  } else if (raw.startsWith("~/") || raw === "~/") {
    if (!homeDir) return null;
    path = homeDir.replace(/\/+$/, "") + raw.slice(1);
  } else {
    if (!cwd?.startsWith("/")) return null;
    path = normalizeAbsolutePath(`${cwd}/${raw}`);
  }
  return { ...location, path };
}

/** True when path is the root itself or one of its descendants. */
export function isPathWithinRoot(path: string, root: string | null | undefined): boolean {
  if (!path.startsWith("/") || !root?.startsWith("/")) return false;
  const normalizedRoot = root === "/" ? "/" : root.replace(/\/+$/, "");
  if (normalizedRoot === "/") return true;
  return path === normalizedRoot || path.startsWith(`${normalizedRoot}/`);
}

function normalizeAbsolutePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** A buffer line that also reports xterm's soft-wrap flag. */
export interface WrappedLineLike {
  isWrapped: boolean;
  getCell(x: number): CellLike | undefined;
}

/** Minimal slice of xterm's active buffer the logical-line mapper needs. */
export interface BufferLike {
  getLine(y: number): WrappedLineLike | undefined;
}

export interface MappedLogicalLine {
  /** Joined visible text across all soft-wrapped physical rows. */
  text: string;
  /** cellStart[i] = 0-based cell column within its physical row for text[i]. */
  cellStart: number[];
  /** cellEnd[i] = end-exclusive terminal cell column for text[i]. */
  cellEnd: number[];
  /** cellY[i] = 0-based physical row index (0 = firstY) for text[i]. */
  cellY: number[];
  /** Logical starting column of each row, excluding wrap padding. */
  rowOffsets: number[];
  /** Number of physical rows this logical line spans. */
  rowCount: number;
}

export interface PhysicalLinkSegment {
  match: LinkMatch;
  /** Absolute 0-based buffer row containing this visible segment. */
  row: number;
  /** 0-based terminal cell range on row, end-exclusive. */
  startCell: number;
  endCell: number;
}

type RowReader = (row: number) => MappedLine | undefined;

function mapRow(buffer: BufferLike, row: number, line: WrappedLineLike, cols: number) {
  // When the next glyph needs two cells, xterm wraps it early and leaves
  // a null cell behind. A printed space in the same position is significant.
  const last = line.getCell(cols - 1);
  if (last?.getWidth() === 1 && last.getChars() === "") {
    const next = buffer.getLine(row + 1);
    if (next?.isWrapped && next.getCell(0)?.getWidth() === 2) cols--;
  }
  return mapBufferLineCells(line, cols);
}

/** Keep UTF-16 offsets for detection, and use terminal cells for geometry. */
function joinRows(firstRow: number, limit: number, read: RowReader): MappedLogicalLine {
  const line: MappedLogicalLine = {
    text: "", cellStart: [], cellEnd: [], cellY: [], rowOffsets: [], rowCount: 0,
  };
  let offset = 0;
  for (let y = 0; y < limit; y++) {
    const part = read(firstRow + y);
    if (!part) break;
    line.rowOffsets.push(offset);
    offset += part.cellStart[part.text.length];
    line.rowCount++;
    line.text += part.text;
    for (let i = 0; i < part.text.length;) {
      const start = part.cellStart[i];
      let end = i + 1;
      while (part.cellStart[end] === start) end++;
      // All code units of a combining sequence share one terminal cell.
      for (; i < end; i++) {
        line.cellStart.push(start);
        line.cellEnd.push(part.cellStart[end]);
        line.cellY.push(y);
      }
    }
  }
  return line;
}

export function mapWrappedLogicalLine(
  buffer: BufferLike,
  firstY: number,
  cols: number,
  maxRows: number,
): MappedLogicalLine {
  return joinRows(firstY, maxRows, (row) => {
    const line = buffer.getLine(row);
    if (!line || (row !== firstY && !line.isWrapped)) return undefined;
    return mapRow(buffer, row, line, cols);
  });
}

interface LineRange {
  row: number;
  line: MappedLogicalLine;
  start: number;
  end: number;
}

function segmentAtRow(
  { row, line, start, end }: LineRange,
  wanted: number,
  match: LinkMatch,
): PhysicalLinkSegment | undefined {
  const y = wanted - row;
  if (start >= end || y < line.cellY[start] || y > line.cellY[end - 1]) return;
  while (line.cellY[start] < y) start++;
  while (line.cellY[end - 1] > y) end--;
  if (start >= end) return;
  return { row: wanted, match, startCell: line.cellStart[start], endCell: line.cellEnd[end - 1] };
}

// A table column is a display offset from the start of its logical line.
// After reflow it can be on the second (or later) physical row.
function columnAt(line: MappedLogicalLine, index: number): number {
  return line.rowOffsets[line.cellY[index]] + line.cellStart[index];
}

function tokenAtColumn(line: MappedLogicalLine, column: number): number {
  const index = line.cellStart.findIndex((_, i) => columnAt(line, i) === column);
  if (index < 0 || /\s/.test(line.text[index])) return -1;
  if (index > 0 && !/\s/.test(line.text[index - 1])) return -1;
  return index;
}

type LineReader = (row: number) => MappedLogicalLine | undefined;

function delimitedLinkSegments(
  firstRow: number, wanted: number, maxRows: number, read: LineReader,
): PhysicalLinkSegment[] {
  const out: PhysicalLinkSegment[] = [];
  for (let row = firstRow; row <= wanted;) {
    const line = read(row);
    if (!line) break;
    for (const open of line.text.matchAll(/\((?=\S)/g)) {
      const start = open.index! + 1;
      const end = tokenEnd(line.text, start);
      const prefix = line.text.slice(start, end);
      if (closedDelimitedMatch(prefix)) continue;

      for (const lane of possibleLaneStarts(line.text, start - 1, start)) {
        const column = columnAt(line, lane);
        const parts: LineRange[] = [{ row, line, start, end }];
        let joined = prefix;
        let match: LinkMatch | undefined;
        for (let next = row + line.rowCount; next < row + maxRows;) {
          const continuation = read(next);
          if (!continuation) break;
          const from = tokenAtColumn(continuation, column);
          if (from < 0) break;
          const to = tokenEnd(continuation.text, from);
          const token = continuation.text.slice(from, to);
          // Stop before a fresh delimited link, URL, or another "label (target)"
          // in this lane. Query values may still contain URLs after their key.
          if (/^\(/.test(token) || /^[a-z][a-z\d+.-]*:\/\//i.test(token) ||
              /^\s+\(\S/.test(continuation.text.slice(to))) break;
          parts.push({ row: next, line: continuation, start: from, end: to });
          joined += token;
          match = closedDelimitedMatch(joined);
          if (match) break;
          next += continuation.rowCount;
        }
        if (!match) continue;
        parts[parts.length - 1].end -= joined.length - match.end;
        for (const part of parts) {
          const segment = segmentAtRow(part, wanted, match);
          if (segment) out.push(segment);
        }
        break;
      }
    }
    row += line.rowCount;
  }
  return out;
}

/**
 * Read a bounded window once per lookup. Prefer the logical view after reflow.
 * A TUI can also mark aligned table rows as wrapped, so try the same parser
 * on physical rows when the window actually contains soft wraps.
 */
export function linkSegmentsAtBufferRow(
  buffer: BufferLike, row: number, cols: number, maxRows: number,
): PhysicalLinkSegment[] {
  if (row < 0 || cols <= 0 || maxRows <= 0 || !buffer.getLine(row)) return [];
  const first = Math.max(0, row - maxRows + 1);
  const physical = new Map<number, MappedLine>();
  const logical = new Map<number, MappedLogicalLine>();
  let hasWrap = false;
  function readRow(y: number) {
    const cached = physical.get(y);
    if (cached) return cached;
    const source = buffer.getLine(y);
    if (!source) return;
    hasWrap ||= source.isWrapped;
    const mapped = mapRow(buffer, y, source, cols);
    physical.set(y, mapped);
    return mapped;
  }
  function readLogical(y: number) {
    const cached = logical.get(y);
    if (cached) return cached;
    const line = joinRows(y, maxRows, (at) =>
      at === y || buffer.getLine(at)?.isWrapped ? readRow(at) : undefined);
    if (!line.rowCount) return;
    logical.set(y, line);
    return line;
  }
  const results: PhysicalLinkSegment[] = [];
  function add(segment: PhysicalLinkSegment | undefined) {
    if (segment && !results.some(s => s.startCell < segment.endCell && segment.startCell < s.endCell)) {
      results.push(segment);
    }
  }
  delimitedLinkSegments(first, row, maxRows, readLogical).forEach(add);
  if (hasWrap) {
    delimitedLinkSegments(first, row, maxRows, (y) =>
      readRow(y) ? joinRows(y, 1, readRow) : undefined).forEach(add);
  }
  let top = row;
  while (top > first && buffer.getLine(top)?.isWrapped) top--;
  const line = readLogical(top);
  if (line) {
    for (const match of detectLinks(line.text)) {
      const closed = line.text[match.start - 1] === "(" && line.text[match.end] === ")";
      add(segmentAtRow({ row: top, line, start: match.start, end: match.end },
        row, closed ? { ...match, closed: true } : match));
    }
  }
  return results.sort((a, b) => a.startCell - b.startCell);
}

function tokenEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return end;
}

function closedDelimitedMatch(text: string): LinkMatch | undefined {
  if (!text.includes(")")) return;
  const match = detectLinks(text).find((candidate) => candidate.start === 0);
  if (match && text[match.end] === ")") return { ...match, closed: true };
}

function possibleLaneStarts(text: string, openIndex: number, targetIndex: number): number[] {
  // A Markdown table renderer can align continuation rows with the target,
  // its opening parenthesis, or an earlier cell label. Do not cross a
  // two-space cell separator while looking for that label.
  let laneFloor = openIndex;
  let spaces = 0;
  for (let i = openIndex - 1; i >= 0; i--) {
    if (/\s/.test(text[i])) {
      spaces++;
      if (spaces >= 2) {
        laneFloor = i + 2;
        break;
      }
    } else {
      spaces = 0;
      laneFloor = i;
    }
  }
  const starts = [targetIndex, openIndex];
  for (let i = openIndex - 1; i >= laneFloor; i--) {
    if (!/\s/.test(text[i]) && (i === laneFloor || /\s/.test(text[i - 1]))) starts.push(i);
  }
  return [...new Set(starts)];
}
