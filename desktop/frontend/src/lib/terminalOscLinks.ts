import type { IBufferRange, ILinkHandler, Terminal } from "xterm";
import {
  normalizeLinkMatch,
  shouldActivateLink,
  type LinkMatch,
  type PointerPos,
} from "./terminalLinks";

export interface TerminalOscLinkControllerDeps {
  isMac: boolean;
  getTerminal?: () => Terminal | null;
  getDownPos: () => PointerPos | null;
  resolveVisibleLink: (event: MouseEvent) => LinkMatch | null;
  onHover?: (match: LinkMatch | null) => void;
  openLink: (match: LinkMatch) => void | Promise<void>;
  clearSelection: () => void;
  onError: () => void;
}

export interface TerminalOscLinkController {
  handler: ILinkHandler;
  linkAtBufferCell(row: number, col: number, visible?: LinkMatch | null): LinkMatch | null;
}

// xterm 5.3 exposes OSC 8 through mouse callbacks only. A context menu can
// arrive without a previous hover. Isolate the optional synchronous lookup
// here; undefined means unsupported, null means the cell really has no link.
function oscAtCell(term: Terminal, row: number, col: number): string | null | undefined {
  const service = (term as unknown as {
    _core?: { _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined } };
  })._core?._oscLinkService;
  if (!service?.getLinkData) return undefined;
  const cell = term.buffer.active.getLine(row)?.getCell(col) as
    { extended?: { urlId?: number } } | undefined;
  if (!cell) return null;
  const id = cell.extended?.urlId;
  if (id === undefined) return undefined;
  return id ? service.getLinkData(id)?.uri ?? null : null;
}

function httpMatch(text: string): LinkMatch | null {
  const match = normalizeLinkMatch({ start: 0, end: text.length, text, kind: "http" });
  if (!match) return null;
  try {
    const url = new URL(match.text);
    return url.protocol === "http:" || url.protocol === "https:" ? match : null;
  } catch {
    return null;
  }
}

// A closed Markdown target is stronger evidence than a hidden destination.
// A URL prefix may be extended only on the same origin. A continuation
// resembling a local path must never divert an explicit web link to file IO.
function resolveTarget(visible: LinkMatch | null, explicit: LinkMatch | null): LinkMatch | null {
  if (!explicit || visible?.closed || visible?.kind === "file") return visible;
  if (!visible || visible.kind === "path") return explicit;
  if (!explicit.text.startsWith(visible.text) || explicit.text === visible.text) return visible;
  try {
    const url = new URL(explicit.text);
    if (!url.username && !url.password && url.origin === new URL(visible.text).origin) return explicit;
  } catch {
    // Cannot establish that the hidden destination belongs to the visible host.
  }
  return visible;
}

function contains(range: IBufferRange, row: number, col: number): boolean {
  const { start, end } = range;
  return row + 1 >= start.y && row + 1 <= end.y &&
    (row + 1 !== start.y || col + 1 >= start.x) &&
    (row + 1 !== end.y || col + 1 <= end.x);
}

export function createTerminalOscLinkController(
  deps: TerminalOscLinkControllerDeps,
): TerminalOscLinkController {
  let hovered: { match: LinkMatch; range: IBufferRange } | null = null;
  return {
    handler: {
      activate(event, text) {
        if (!shouldActivateLink(event, deps.getDownPos(), deps.isMac)) return;
        const match = resolveTarget(deps.resolveVisibleLink(event), httpMatch(text));
        if (!match) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        deps.clearSelection();
        try {
          void Promise.resolve(deps.openLink(match)).catch(() => deps.onError());
        } catch {
          deps.onError();
        }
      },
      hover(event, text, range) {
        const match = httpMatch(text);
        hovered = match ? { match, range } : null;
        deps.onHover?.(resolveTarget(deps.resolveVisibleLink(event), match));
      },
      leave() {
        hovered = null;
        deps.onHover?.(null);
      },
    },
    linkAtBufferCell(row, col, visible = null) {
      const term = deps.getTerminal?.();
      const uri = term ? oscAtCell(term, row, col) : undefined;
      const explicit = uri === undefined
        ? hovered && contains(hovered.range, row, col) ? hovered.match : null
        : uri ? httpMatch(uri) : null;
      return resolveTarget(visible, explicit);
    },
  };
}
