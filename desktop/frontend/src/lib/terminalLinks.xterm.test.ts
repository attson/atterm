import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Terminal } from "xterm";
import { createTerminalOscLinkController } from "./terminalOscLinks";
import { linkSegmentsAtBufferRow } from "./terminalLinks";

let Xterm: typeof Terminal;
let term: Terminal;
beforeAll(async () => {
  // xterm probes canvas at import time. The parser and buffer need no renderer.
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    Xterm = (await import("xterm")).Terminal;
  } finally {
    canvas.mockRestore();
  }
});
afterEach(() => term?.dispose());

async function render(text: string, cols = 112) {
  term = new Xterm({ cols, rows: 24, allowProposedApi: true });
  await new Promise<void>((done) => term.write(text, done));
}
function links(row: number) {
  return linkSegmentsAtBufferRow(term.buffer.active, row, term.cols, 50);
}

describe("terminal links in the xterm buffer", () => {
  it("keeps a hard-wrapped relative path whole across xterm reflow", async () => {
    const target = "docs/tasks/2026-12-15/skill-slimming/production-v105/unpacked/01-precheck.sql";
    const chunks = [
      "docs/",
      "tasks/2026-12-",
      "15/skill-",
      "slimming/",
      "production-v105/",
      "unpacked/01-",
      "precheck.sql",
    ];
    const rows = chunks.map((chunk, index) =>
      `${" ".repeat(index === 0 ? 7 : 8)}${index === 0 ? "(" : ""}${chunk}${index === chunks.length - 1 ? ")" : ""}`,
    );
    await render(`${rows.join("\r\n")}\r\n`, 40);

    for (const width of [40, 18, 40]) {
      term.resize(width, 24);
      const bufferRows = term.buffer.active.baseY + term.rows;
      const allSegments = Array.from({ length: bufferRows }, (_, row) => links(row)).flat();
      expect([...new Set(allSegments.map((segment) => segment.match.text))]).toContain(target);
      const segments = allSegments.filter((segment) => segment.match.text === target);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments.every((segment) => segment.match.closed)).toBe(true);
      expect(segments.map((segment) =>
        term.buffer.active.getLine(segment.row)!.translateToString(
          false,
          segment.startCell,
          segment.endCell,
        )).join(""),
      ).toBe(target);
    }
  });

  it("keeps all six three-line MR URLs independent after Chinese repository names", async () => {
    const projects = [
      ["根仓", "root", 510],
      ["后端", "platform", 504],
      ["前端", "front", 500],
    ] as const;
    const rows = projects.flatMap(([label, project, id]) => {
      const prefix = (n: number) => `!${n} (http://git.example.test/back_end/`;
      const body = "advertisement/ad-toolkit/team-hub/team-";
      const tail = (n: number) => `hub-${project}/merge_requests/${n})`;
      return [
        `   ${label}    f2ca37c9    ${prefix(id).padEnd(46)}${prefix(id + 1)}`,
        " ".repeat(23) + body.padEnd(46) + body,
        " ".repeat(23) + tail(id).padEnd(46) + tail(id + 1),
      ];
    });
    await render(rows.join("\r\n"));
    projects.forEach(([, project, id], i) => {
      for (let part = 0; part < 3; part++) {
        const segments = links(i * 3 + part);
        expect(segments.map(s => s.match.text)).toEqual([id, id + 1].map(n =>
          `http://git.example.test/back_end/advertisement/ad-toolkit/team-hub/team-hub-${project}/merge_requests/${n}`));
        expect(segments.map(s => s.startCell)).toEqual(part ? [23, 69] : [29, 75]);
      }
    });
  });

  it("maps three columns across reflow, including combining marks and emoji", async () => {
    const cells = ["a", "b", "c"];
    const first = cells.map(key => ("!" + key + " (https://test.example/" + key + "/").padEnd(32)).join("");
    const last = cells.map(key => ("docs/" + key + ")").padEnd(32)).join("");
    // xterm 5.3 defaults to Unicode 6, where this emoji occupies one cell.
    await render("中e\u0301😀  " + first + "\r\n      " + last + "\r\n", 110);
    for (const width of [110, 38, 110]) {
      term.resize(width, 24);
      const segments = Array.from({ length: 6 }, (_, row) => links(row)).flat();
      for (const key of cells) {
        const url = "https://test.example/" + key + "/docs/" + key;
        const text = segments.filter(s => s.match.text === url).map(s =>
          term.buffer.active.getLine(s.row)!.translateToString(false, s.startCell, s.endCell)).join("");
        expect(text).toBe(url);
      }
    }
  });

  it("excludes the empty last cell xterm inserts before wrapping a wide glyph", async () => {
    await render("https://a.test/文档", 16);
    expect(links(0)[0]).toMatchObject({ endCell: 15, match: { text: "https://a.test/文档" } });
    expect(links(1)[0]).toMatchObject({ startCell: 0, endCell: 4, match: { text: "https://a.test/文档" } });
  });

  it("does not absorb the next table row or another URL as a continuation", async () => {
    await render("仓库  !1 (https://git.test/x/\r\n      https://other.test/next)\r\n");
    expect(links(0).map(s => s.match.text)).toEqual(["https://git.test/x/"]);
    expect(links(1).map(s => s.match.text)).toEqual(["https://other.test/next"]);
  });

  it("stops at another Markdown opener instead of consuming the next MR", async () => {
    await render("!1 (https://git.test/old/\r\n!2 (https://git.test/new/\r\nrequests/2)");
    expect(links(0).map(s => s.match.text)).toEqual(["https://git.test/old/"]);
    expect(links(1).map(s => s.match.text)).toEqual(["https://git.test/new/requests/2"]);
    expect(links(2).map(s => s.match.text)).toEqual(["https://git.test/new/requests/2"]);
  });

  it("keeps URL-valued query parameters in a continuation", async () => {
    await render("!1 (https://git.test/redirect\r\n?next=https://git.test/requests/1)");
    expect(links(0).map(s => s.match.text)).toEqual(["https://git.test/redirect?next=https://git.test/requests/1"]);
  });

  it("resolves OSC 8 before hover and re-reads the cell after an overwrite", async () => {
    const url = "https://git.example.test/full/project/510";
    await render("\x1b]8;;" + url + "\x07!510\x1b]8;;\x07");
    const controller = createTerminalOscLinkController({
      getTerminal: () => term,
      isMac: false, getDownPos: () => null, resolveVisibleLink: () => null,
      openLink: vi.fn(), clearSelection: vi.fn(), onError: vi.fn(),
    });
    expect(controller.linkAtBufferCell(0, 0)?.text).toBe(url);
    expect(controller.linkAtBufferCell(0, 4)).toBeNull();
    controller.handler.hover!(new MouseEvent("mousemove"), url,
      { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } });
    await new Promise<void>(done => term.write("\rtext", done));
    expect(controller.linkAtBufferCell(0, 0)).toBeNull();
  });
});
