import { describe, expect, it } from "vitest";

import { parseFileLocation } from "./fileLocation";

describe("parseFileLocation", () => {
  it("separates a 1-based line from an absolute path", () => {
    expect(parseFileLocation("/home/attson/project/docs/intent.md:12")).toEqual({
      path: "/home/attson/project/docs/intent.md",
      line: 12,
    });
  });

  it("separates a 1-based line and column from a relative path", () => {
    expect(parseFileLocation("src/main.ts:20:8")).toEqual({
      path: "src/main.ts",
      line: 20,
      column: 8,
    });
  });

  it("preserves file URIs while separating their location", () => {
    expect(parseFileLocation("file:///tmp/main.ts:7:3")).toEqual({
      path: "file:///tmp/main.ts",
      line: 7,
      column: 3,
    });
  });

  it.each([
    "/tmp/main.ts",
    "/tmp/main.ts:0",
    "/tmp/main.ts:12:0",
    "/tmp/main.ts:not-a-line",
    "/tmp/main.ts:9007199254740992",
  ])("leaves an invalid or absent location unchanged: %s", (path) => {
    expect(parseFileLocation(path)).toEqual({ path });
  });
});
