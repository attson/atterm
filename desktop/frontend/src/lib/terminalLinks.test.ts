import { describe, expect, it } from "vitest";
import {
  cellInLink,
  detectLinks,
  shouldActivateLink,
  linkSegmentsAtBufferRow,
  mapBufferLineCells,
  mapWrappedLogicalLine,
  normalizeLinkMatch,
  normalizeForOpen,
  isPathWithinRoot,
  resolveFileLocationForReveal,
  resolvePathForReveal,
  type BufferLineLike,
  type LinkMatch,
} from "./terminalLinks";

// Build a BufferLineLike from a string; CJK ideographs count as 2-cell glyphs
// (one width-2 cell + a width-0 spacer), mirroring xterm's buffer layout.
function fakeLine(s: string): { line: BufferLineLike; cols: number } {
  const cells: Array<{ chars: string; width: number }> = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    const w = cp >= 0x1100 && cp <= 0x9fff ? 2 : 1;
    cells.push({ chars: ch, width: w });
    for (let i = 1; i < w; i++) cells.push({ chars: "", width: 0 });
  }
  return {
    cols: cells.length,
    line: {
      getCell(x: number) {
        const c = cells[x];
        if (!c) return undefined;
        return { getChars: () => c.chars, getWidth: () => c.width };
      },
    },
  };
}

describe("detectLinks — URL schemes", () => {
  it("matches a bare https URL", () => {
    expect(detectLinks("see https://example.com today")).toEqual([
      { start: 4, end: 23, text: "https://example.com", kind: "http" },
    ]);
  });

  it("matches http URL", () => {
    expect(detectLinks("http://x.test")).toEqual([
      { start: 0, end: 13, text: "http://x.test", kind: "http" },
    ]);
  });

  it("matches file:// URI", () => {
    expect(detectLinks("open file:///tmp/x.log please")).toEqual([
      { start: 5, end: 22, text: "file:///tmp/x.log", kind: "file" },
    ]);
  });

  it("matches multiple URLs on one line", () => {
    const line = "a https://a.test and https://b.test end";
    const got = detectLinks(line);
    expect(got.map((m) => m.text)).toEqual(["https://a.test", "https://b.test"]);
  });

  it("preserves URL query + fragment", () => {
    const line = "go https://x.test/p?a=1&b=2#z!";
    expect(detectLinks(line)).toEqual([
      { start: 3, end: 29, text: "https://x.test/p?a=1&b=2#z", kind: "http" },
    ]);
  });

  it("returns empty for non-URL line", () => {
    expect(detectLinks("nothing here")).toEqual([]);
  });

  it("returns empty for empty / nullish input", () => {
    expect(detectLinks("")).toEqual([]);
    expect(detectLinks(null as unknown as string)).toEqual([]);
    expect(detectLinks(undefined as unknown as string)).toEqual([]);
  });
});

describe("detectLinks — trailing punctuation", () => {
  it("strips a Markdown closing paren before CJK sentence punctuation", () => {
    const line = "已发布 v0.6.41 (https://github.com/attson/atterm/releases/tag/v0.6.41)。";
    const url = "https://github.com/attson/atterm/releases/tag/v0.6.41";
    expect(detectLinks(line)).toEqual([
      { start: line.indexOf(url), end: line.indexOf(url) + url.length, text: url, kind: "http" },
    ]);
  });

  it.each(["，", "；", "：", "！", "？", "”", "’", "」", "』"])(
    "strips CJK trailing punctuation %s",
    (suffix) => {
      expect(detectLinks(`https://x.test${suffix}`)[0]?.text).toBe("https://x.test");
    },
  );

  it.each([
    ["（", "）"],
    ["【", "】"],
  ])("strips an outer CJK bracket pair %s%s", (open, close) => {
    expect(detectLinks(`${open}https://x.test${close}`)[0]?.text).toBe("https://x.test");
  });

  it("strips trailing period", () => {
    expect(detectLinks("Visit https://x.test.")).toEqual([
      { start: 6, end: 20, text: "https://x.test", kind: "http" },
    ]);
  });

  it("strips trailing comma and semicolon", () => {
    expect(detectLinks("a https://x.test, then b")).toEqual([
      { start: 2, end: 16, text: "https://x.test", kind: "http" },
    ]);
    expect(detectLinks("https://x.test;")).toEqual([
      { start: 0, end: 14, text: "https://x.test", kind: "http" },
    ]);
  });

  it("strips closing paren when URL is inside (parens)", () => {
    expect(detectLinks("(see https://x.test)")).toEqual([
      { start: 5, end: 19, text: "https://x.test", kind: "http" },
    ]);
  });

  it("keeps closing paren when it balances a paren inside the URL", () => {
    const line = "https://en.wikipedia.org/wiki/Foo_(bar)";
    expect(detectLinks(line)).toEqual([
      {
        start: 0,
        end: line.length,
        text: "https://en.wikipedia.org/wiki/Foo_(bar)",
        kind: "http",
      },
    ]);
  });

  it("strips trailing quote", () => {
    expect(detectLinks(`hit "https://x.test"`)).toEqual([
      { start: 5, end: 19, text: "https://x.test", kind: "http" },
    ]);
  });
});

describe("detectLinks — paths", () => {
  it.each([
    ["(docs/tasks/2026-11-25/platform-asset-library-canvas/p1/spec.html)"],
    ["（docs/tasks/2026-11-25/platform-asset-library-canvas/p1/spec.html）"],
  ])("strips Markdown wrappers from a relative file path: %s", (wrapped) => {
    const path = "docs/tasks/2026-11-25/platform-asset-library-canvas/p1/spec.html";
    const line = `打开 P1 详细技术方案 HTML ${wrapped}`;

    expect(detectLinks(line)).toEqual([
      {
        start: line.indexOf(path),
        end: line.indexOf(path) + path.length,
        text: path,
        kind: "path",
      },
    ]);
  });

  it("matches an absolute POSIX path", () => {
    expect(detectLinks("log: /var/log/x.log here")).toEqual([
      { start: 5, end: 19, text: "/var/log/x.log", kind: "path" },
    ]);
  });

  it("matches a home-anchored path", () => {
    expect(detectLinks("cd ~/Projects/foo")).toEqual([
      { start: 3, end: 17, text: "~/Projects/foo", kind: "path" },
    ]);
  });

  it("matches '~/' alone", () => {
    expect(detectLinks("home is ~/")).toEqual([
      { start: 8, end: 10, text: "~/", kind: "path" },
    ]);
  });

  it("matches '/' alone (root)", () => {
    expect(detectLinks("disk / is full")).toEqual([
      { start: 5, end: 6, text: "/", kind: "path" },
    ]);
  });

  it("matches explicit and file-like relative paths", () => {
    const got = detectLinks(
      "open desktop/frontend/src/lib/terminalLinks.ts then ./src/main.ts and ../docs/README.md",
    );
    expect(got.map((m) => m.text)).toEqual([
      "desktop/frontend/src/lib/terminalLinks.ts",
      "./src/main.ts",
      "../docs/README.md",
    ]);
    expect(got.every((m) => m.kind === "path")).toBe(true);
  });

  it("does NOT match shorthand ~user", () => {
    expect(detectLinks("cd ~foo")).toEqual([]);
  });

  it("does NOT match numeric expressions like 12/24", () => {
    expect(detectLinks("date 12/24/2025")).toEqual([]);
  });

  it("does not treat ordinary slash text as a path", () => {
    expect(detectLinks("choose read/write mode")).toEqual([]);
  });

  it("does not duplicate a relative-looking path inside a URL", () => {
    const got = detectLinks("see https://x.test/src/main.ts");
    expect(got).toEqual([
      { start: 4, end: 30, text: "https://x.test/src/main.ts", kind: "http" },
    ]);
  });

  it("strips trailing punct on paths too", () => {
    expect(detectLinks("see /var/log,")).toEqual([
      { start: 4, end: 12, text: "/var/log", kind: "path" },
    ]);
  });

  it("does not double-match path inside a URL", () => {
    const got = detectLinks("file:///tmp/x and /etc/hosts");
    expect(got.map((m) => m.text)).toEqual(["file:///tmp/x", "/etc/hosts"]);
  });
});

describe("normalizeForOpen", () => {
  const http: LinkMatch = { start: 0, end: 10, text: "http://x.t", kind: "http" };
  const file: LinkMatch = { start: 0, end: 17, text: "file:///tmp/x.log", kind: "file" };
  const abs: LinkMatch = { start: 0, end: 9, text: "/usr/local", kind: "path" };
  const home: LinkMatch = { start: 0, end: 14, text: "~/Projects/foo", kind: "path" };

  it("returns http(s) untouched", () => {
    expect(normalizeForOpen(http, "")).toBe("http://x.t");
  });

  it("returns file:// untouched", () => {
    expect(normalizeForOpen(file, "")).toBe("file:///tmp/x.log");
  });

  it("wraps absolute path in file://", () => {
    expect(normalizeForOpen(abs, "")).toBe("file:///usr/local");
  });

  it("expands ~ when homeDir provided", () => {
    expect(normalizeForOpen(home, "/Users/me")).toBe("file:///Users/me/Projects/foo");
  });

  it("returns null when ~ encountered with no homeDir", () => {
    expect(normalizeForOpen(home, "")).toBeNull();
    expect(normalizeForOpen(home, undefined)).toBeNull();
  });

  it("strips trailing slash from homeDir before joining", () => {
    expect(normalizeForOpen(home, "/Users/me/")).toBe("file:///Users/me/Projects/foo");
  });
});

describe("normalizeLinkMatch", () => {
  it("strips an encoded Markdown suffix from a copied MR target", () => {
    const url = "http://git.hzwxbz2.cn/back_end/advertisement/ad-user/merge_requests/889";

    expect(normalizeLinkMatch({
      start: 0,
      end: url.length + 10,
      text: `${url}%29, 12 个文件`,
      kind: "http",
    })).toEqual({
      start: 0,
      end: url.length,
      text: url,
      kind: "http",
    });
  });

  it("produces a cwd-resolvable target from a wrapped relative file link", () => {
    const path = "docs/tasks/2026-11-25/platform-asset-library-canvas/p1/spec.html";
    const normalized = normalizeLinkMatch({
      start: 0,
      end: path.length + 2,
      text: `(${path})`,
      kind: "path",
    });

    expect(normalized).toEqual({
      start: 0,
      end: path.length,
      text: path,
      kind: "path",
    });
    expect(resolvePathForReveal(normalized!, "", "/work/atterm")).toBe(
      `/work/atterm/${path}`,
    );
  });
});

describe("resolvePathForReveal", () => {
  it("separates a source line from the absolute path used for reveal", () => {
    const target = "/home/attson/project/docs/intent.md:12";
    const match: LinkMatch = { start: 0, end: target.length, text: target, kind: "path" };

    expect(resolveFileLocationForReveal(match, "/home/attson", "/work/atterm")).toEqual({
      path: "/home/attson/project/docs/intent.md",
      line: 12,
    });
    expect(resolvePathForReveal(match, "/home/attson", "/work/atterm")).toBe(
      "/home/attson/project/docs/intent.md",
    );
  });

  it("resolves relative paths against the session cwd", () => {
    const relative: LinkMatch = {
      start: 0,
      end: 45,
      text: "desktop/frontend/src/lib/terminalLinks.ts",
      kind: "path",
    };
    expect(resolvePathForReveal(relative, "/Users/me", "/work/atterm")).toBe(
      "/work/atterm/desktop/frontend/src/lib/terminalLinks.ts",
    );
  });

  it("resolves a relative file location against the session cwd", () => {
    const text = "src/main.ts:20:8";
    const relative: LinkMatch = {
      start: 0,
      end: text.length,
      text,
      kind: "path",
    };

    expect(resolveFileLocationForReveal(relative, "/Users/me", "/work/atterm")).toEqual({
      path: "/work/atterm/src/main.ts",
      line: 20,
      column: 8,
    });
  });

  it("normalizes dot segments without escaping above root", () => {
    const match = (text: string): LinkMatch => ({
      start: 0,
      end: text.length,
      text,
      kind: "path",
    });
    expect(resolvePathForReveal(match("./src/main.ts"), "", "/work/app")).toBe(
      "/work/app/src/main.ts",
    );
    expect(resolvePathForReveal(match("../docs/README.md"), "", "/work/app")).toBe(
      "/work/docs/README.md",
    );
    expect(resolvePathForReveal(match("../../../etc/hosts"), "", "/work")).toBe(
      "/etc/hosts",
    );
  });

  it("requires an absolute cwd for relative paths", () => {
    const relative: LinkMatch = { start: 0, end: 11, text: "src/main.ts", kind: "path" };
    expect(resolvePathForReveal(relative, "", "")).toBeNull();
    expect(resolvePathForReveal(relative, "", "work/app")).toBeNull();
  });

  it("preserves existing absolute, home, and file URI resolution", () => {
    const pathMatch = (text: string): LinkMatch => ({
      start: 0,
      end: text.length,
      text,
      kind: "path",
    });
    const fileMatch: LinkMatch = {
      start: 0,
      end: 17,
      text: "file:///tmp/x.log",
      kind: "file",
    };
    expect(resolvePathForReveal(pathMatch("/usr/local"), "/Users/me", "/work")).toBe("/usr/local");
    expect(resolvePathForReveal(pathMatch("~/Projects/foo"), "/Users/me", "/work")).toBe(
      "/Users/me/Projects/foo",
    );
    expect(resolvePathForReveal(fileMatch, "/Users/me", "/work")).toBe("/tmp/x.log");
  });
});

describe("isPathWithinRoot", () => {
  it("accepts the root itself and descendants", () => {
    expect(isPathWithinRoot("/work/app", "/work/app")).toBe(true);
    expect(isPathWithinRoot("/work/app/src/main.ts", "/work/app/")).toBe(true);
    expect(isPathWithinRoot("/work/app2/main.ts", "/work/app")).toBe(false);
  });

  it("treats the filesystem root as containing every absolute path", () => {
    expect(isPathWithinRoot("/etc/hosts", "/")).toBe(true);
  });

  it("rejects missing or relative roots", () => {
    expect(isPathWithinRoot("/etc/hosts", undefined)).toBe(false);
    expect(isPathWithinRoot("/etc/hosts", "work/app")).toBe(false);
  });
});

describe("shouldActivateLink", () => {
  const ev = (o: Partial<MouseEvent>) =>
    ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, clientX: 0, clientY: 0, ...o }) as MouseEvent;

  it("does not open on a plain click with no drag", () => {
    expect(shouldActivateLink(ev({ clientX: 10, clientY: 10 }), { x: 10, y: 10 }, false)).toBe(false);
  });

  it("does not open on a plain click when there is no mousedown record", () => {
    expect(shouldActivateLink(ev({}), null, false)).toBe(false);
  });

  it("does not open when the pointer dragged more than the threshold", () => {
    expect(shouldActivateLink(ev({ clientX: 40, clientY: 10 }), { x: 10, y: 10 }, false)).toBe(false);
  });

  it("does not open on a small sub-threshold movement without ctrl", () => {
    expect(shouldActivateLink(ev({ clientX: 12, clientY: 11 }), { x: 10, y: 10 }, false)).toBe(false);
  });

  it("does not open when shift is held", () => {
    expect(shouldActivateLink(ev({ shiftKey: true }), null, false)).toBe(false);
  });

  it("does not open when alt is held", () => {
    expect(shouldActivateLink(ev({ altKey: true }), null, false)).toBe(false);
  });

  it("opens on ctrl-click (non-mac)", () => {
    expect(shouldActivateLink(ev({ ctrlKey: true }), null, false)).toBe(true);
  });

  it("opens on ctrl-click (mac too; this is intentionally not Cmd-click)", () => {
    expect(shouldActivateLink(ev({ ctrlKey: true }), null, true)).toBe(true);
    expect(shouldActivateLink(ev({ metaKey: true }), null, true)).toBe(false);
  });
});

describe("mapBufferLineCells", () => {
  it("maps string indices 1:1 to cells for an all-ASCII line", () => {
    const { line, cols } = fakeLine("ab cd");
    const { text, cellStart } = mapBufferLineCells(line, cols);
    expect(text).toBe("ab cd");
    expect(cellStart).toEqual([0, 1, 2, 3, 4, 5]); // includes the past-end sentinel
  });

  it("advances two cells per wide glyph", () => {
    // 填(2) space(1) A(1)  ->  cells: 填@0, spacer@1, space@2, A@3
    const { line, cols } = fakeLine("填 A");
    const { text, cellStart } = mapBufferLineCells(line, cols);
    expect(text).toBe("填 A");
    // 填@cell0, space@cell2, A@cell3, sentinel past A = cell4
    expect(cellStart).toEqual([0, 2, 3, 4]);
  });

  it("renders unwritten cells as spaces", () => {
    const cells = [{ chars: "x", width: 1 }, { chars: "", width: 1 }];
    const line: BufferLineLike = {
      getCell(x) {
        const c = cells[x];
        return c ? { getChars: () => c.chars, getWidth: () => c.width } : undefined;
      },
    };
    expect(mapBufferLineCells(line, 2).text).toBe("x ");
  });
});

describe("cellInLink past wide glyphs", () => {
  it("hit-tests by cell column, not string index", () => {
    const { line, cols } = fakeLine("填 https://x.test");
    const { text, cellStart } = mapBufferLineCells(line, cols);
    const m = detectLinks(text)[0];
    expect(cellInLink(2, m, cellStart)).toBe(false); // would be a false hit pre-fix
    expect(cellInLink(3, m, cellStart)).toBe(true); // first cell of the URL
    expect(cellInLink(16, m, cellStart)).toBe(true); // last cell of the URL
    expect(cellInLink(17, m, cellStart)).toBe(false); // just past the URL
  });
});

// Build a fake xterm buffer from an array of {text, wrapped} physical lines.
function fakeBuffer(rows: Array<{ text: string; wrapped: boolean }>, cols: number) {
  function lineAt(idx: number) {
    const row = rows[idx];
    if (!row) return undefined;
    const cells: Array<{ chars: string; width: number }> = [];
    for (const ch of row.text) {
      const cp = ch.codePointAt(0) ?? 0;
      const w = cp >= 0x1100 && cp <= 0x9fff ? 2 : 1;
      cells.push({ chars: ch, width: w });
      for (let i = 1; i < w; i++) cells.push({ chars: "", width: 0 });
    }
    return {
      isWrapped: row.wrapped,
      getCell(x: number) {
        const c = cells[x];
        if (!c) return undefined;
        return { getChars: () => c.chars, getWidth: () => c.width };
      },
    };
  }
  return { getLine: (y: number) => lineAt(y) };
}

describe("mapWrappedLogicalLine", () => {
  it("joins a URL split across two soft-wrapped physical lines", () => {
    const cols = 20;
    const buf = fakeBuffer(
      [
        { text: "http://ex.com/aaaaa", wrapped: false }, // firstY = 0
        { text: "bbb/ccc", wrapped: true },
      ],
      cols,
    );
    const { text, cellY } = mapWrappedLogicalLine(buf, 0, cols, 50);
    expect(text.startsWith("http://ex.com/aaaaa")).toBe(true);
    expect(text).toContain("bbb/ccc");
    // the joined text detects as one link
    expect(detectLinks(text).map((m) => m.text)).toEqual(["http://ex.com/aaaaabbb/ccc"]);
    // characters from the second physical line report physical row 1
    const idx = text.indexOf("bbb");
    expect(cellY[idx]).toBe(1);
  });

  it("does not join when the next line is a hard newline (isWrapped=false)", () => {
    const cols = 20;
    const buf = fakeBuffer(
      [
        { text: "http://ex.com/aaaaa", wrapped: false },
        { text: "bbb/ccc", wrapped: false },
      ],
      cols,
    );
    const { text } = mapWrappedLogicalLine(buf, 0, cols, 50);
    expect(text).toBe("http://ex.com/aaaaa");
  });
});

describe("linkSegmentsAtBufferRow", () => {
  it("reconstructs a parenthesized relative path hard-wrapped in a table cell", () => {
    const path = "docs/tasks/2026-12-15/skill-slimming/production-v105/unpacked/01-precheck.sql";
    const chunks = [
      "docs/",
      "tasks/2026-12-",
      "15/skill-",
      "slimming/",
      "production-v105/",
      "unpacked/01-",
      "precheck.sql",
    ];
    const rows = chunks.map((chunk, index) => ({
      text: `${" ".repeat(index === 0 ? 7 : 8)}${index === 0 ? "(" : ""}${chunk}${index === chunks.length - 1 ? ")" : ""}`,
      wrapped: false,
    }));
    const buffer = fakeBuffer(rows, 40);

    for (let row = 0; row < rows.length; row++) {
      expect(linkSegmentsAtBufferRow(buffer, row, 40, 50)).toEqual([
        expect.objectContaining({
          row,
          match: { start: 0, end: path.length, text: path, kind: "path", closed: true },
        }),
      ]);
    }
  });

  it("does not absorb a new parenthesized path into an unclosed candidate", () => {
    const buffer = fakeBuffer(
      [
        { text: "(docs/old/", wrapped: false },
        { text: " (next/new/file.sql)", wrapped: false },
        { text: " tail.txt)", wrapped: false },
      ],
      32,
    );

    expect(linkSegmentsAtBufferRow(buffer, 0, 32, 50).map((segment) => segment.match.text)).toEqual([
      "(docs/old/",
    ]);
    expect(linkSegmentsAtBufferRow(buffer, 1, 32, 50).map((segment) => segment.match.text)).toEqual([
      "next/new/file.sql",
    ]);
    expect(linkSegmentsAtBufferRow(buffer, 2, 32, 50)).toEqual([]);
  });

  it("keeps adjacent hard-wrapped relative paths in separate table lanes", () => {
    const left = ["docs/", "tasks/a/", "file.sql"];
    const right = ["src/", "modules/b/", "main.ts"];
    const laneStart = 32;
    const rows = left.map((chunk, index) => ({
      text: `${`${" ".repeat(index === 0 ? 4 : 5)}${index === 0 ? "(" : ""}${chunk}${index === 2 ? ")" : ""}`.padEnd(laneStart)}${" ".repeat(index === 0 ? 0 : 1)}${index === 0 ? "(" : ""}${right[index]}${index === 2 ? ")" : ""}`,
      wrapped: false,
    }));
    const cols = Math.max(...rows.map((row) => row.text.length));
    const buffer = fakeBuffer(rows, cols);

    for (let row = 0; row < rows.length; row++) {
      expect(linkSegmentsAtBufferRow(buffer, row, cols, 50).map((segment) => segment.match)).toEqual([
        { start: 0, end: 21, text: "docs/tasks/a/file.sql", kind: "path", closed: true },
        { start: 0, end: 21, text: "src/modules/b/main.ts", kind: "path", closed: true },
      ]);
    }
  });

  it("reconstructs Markdown links hard-wrapped inside adjacent table columns", () => {
    const cols = 94;
    const dev = [
      "!60 (http://git.example.cn/back_end/",
      "advertisement/ad-toolkit/team-hub/",
      "team-hub-root/merge_requests/60)",
    ];
    const master = [
      "!61 (http://git.example.cn/back_end/",
      "advertisement/ad-toolkit/team-hub/",
      "team-hub-root/merge_requests/61)",
    ];
    const rows = dev.map((left, i) => ({
      text: `    ${left.padEnd(43)}${master[i]}`,
      wrapped: false,
    }));
    const buffer = fakeBuffer(rows, cols);

    for (let row = 0; row < rows.length; row++) {
      const segments = linkSegmentsAtBufferRow(buffer, row, cols, 50);
      expect(segments.map((segment) => segment.match.text)).toEqual([
        "http://git.example.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-root/merge_requests/60",
        "http://git.example.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-root/merge_requests/61",
      ]);
    }
  });

  it("does not join a bare URL to an unrelated following hard line", () => {
    const cols = 40;
    const buffer = fakeBuffer(
      [
        { text: "https://example.test/incomplete", wrapped: false },
        { text: "next-command", wrapped: false },
      ],
      cols,
    );
    expect(linkSegmentsAtBufferRow(buffer, 0, cols, 50).map((s) => s.match.text)).toEqual([
      "https://example.test/incomplete",
    ]);
    expect(linkSegmentsAtBufferRow(buffer, 1, cols, 50)).toEqual([]);
  });

  it("keeps the existing xterm soft-wrap behavior", () => {
    const cols = 20;
    const buffer = fakeBuffer(
      [
        { text: "http://ex.com/aaaaa", wrapped: false },
        { text: "bbb/ccc", wrapped: true },
      ],
      cols,
    );
    expect(linkSegmentsAtBufferRow(buffer, 1, cols, 50).map((s) => s.match.text)).toEqual([
      "http://ex.com/aaaaabbb/ccc",
    ]);
  });

  it("keeps a file line and column suffix across an xterm soft wrap", () => {
    const cols = 20;
    const buffer = fakeBuffer(
      [
        { text: "desktop/frontend/sr", wrapped: false },
        { text: "c/App.vue:42:7", wrapped: true },
      ],
      cols,
    );
    const expected = "desktop/frontend/src/App.vue:42:7";

    for (const row of [0, 1]) {
      expect(linkSegmentsAtBufferRow(buffer, row, cols, 50).map((s) => s.match.text)).toEqual([
        expected,
      ]);
    }
  });

  it("reconstructs each Markdown table URL when its continuation carries a wrap flag", () => {
    const devPrefix =
      "!371 (http://git.hzwxbz2.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-platform/";
    const masterPrefix =
      "!372 (http://git.hzwxbz2.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-platform/";
    const laneStart = 96;
    const rows = [
      {
        text: `    ${devPrefix.padEnd(laneStart - 4)}${masterPrefix}`,
        wrapped: false,
      },
      {
        text: `    ${"merge_requests/371)".padEnd(laneStart - 4)}merge_requests/372)`,
        wrapped: true,
      },
    ];
    const cols = Math.max(...rows.map((row) => row.text.length));
    const buffer = fakeBuffer(rows, cols);
    const expected = [
      "http://git.hzwxbz2.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-platform/merge_requests/371",
      "http://git.hzwxbz2.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-platform/merge_requests/372",
    ];

    for (let row = 0; row < rows.length; row++) {
      expect(linkSegmentsAtBufferRow(buffer, row, cols, 50).map((s) => s.match.text)).toEqual(expected);
    }
  });

  it("reconstructs a Markdown URL when both hard lines also soft-wrap", () => {
    const cols = 40;
    const hardLines = [
      "    !72 (http://git.example.cn/back_end/advertisement/ad-toolkit/team-hub/",
      "    team-hub-root/merge_requests/72)",
    ];
    const rows = hardLines.flatMap((text) => {
      const chunks: Array<{ text: string; wrapped: boolean }> = [];
      for (let start = 0; start < text.length; start += cols) {
        chunks.push({ text: text.slice(start, start + cols), wrapped: start > 0 });
      }
      return chunks;
    });
    const buffer = fakeBuffer(rows, cols);
    const expected =
      "http://git.example.cn/back_end/advertisement/ad-toolkit/team-hub/team-hub-root/merge_requests/72";

    for (let row = 0; row < rows.length; row++) {
      expect(linkSegmentsAtBufferRow(buffer, row, cols, 50).map((s) => s.match.text)).toEqual([expected]);
    }
  });

  it("uses the full cell width when a path ends in a wide glyph", () => {
    const buffer = fakeBuffer([{ text: "open /tmp/文", wrapped: false }], 12);

    expect(linkSegmentsAtBufferRow(buffer, 0, 12, 50)).toEqual([
      {
        match: { start: 5, end: 11, text: "/tmp/文", kind: "path" },
        row: 0,
        startCell: 5,
        endCell: 12,
      },
    ]);
  });
});
