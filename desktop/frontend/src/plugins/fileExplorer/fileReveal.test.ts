import { describe, expect, it, beforeEach } from "vitest";
import { setActivePinia, createPinia } from "pinia";
import { useFileRevealStore } from "./fileReveal";

describe("fileReveal store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("request sets pending", () => {
    const s = useFileRevealStore();
    expect(s.pending).toBe(null);
    s.request("/a/b.txt");
    expect(s.pending).toEqual({ path: "/a/b.txt" });
  });

  it("consume returns and clears pending", () => {
    const s = useFileRevealStore();
    s.request("/a/b.txt");
    expect(s.consume()).toEqual({ path: "/a/b.txt" });
    expect(s.pending).toBe(null);
  });

  it("consume returns null when nothing pending", () => {
    const s = useFileRevealStore();
    expect(s.consume()).toBe(null);
  });

  it("distinguishes repeated requests for the same path and rejects stale consumers", () => {
    const s = useFileRevealStore();

    const first = s.request("/a/b.txt");
    const second = s.request("/a/b.txt");

    expect(second).toBe(first + 1);
    expect(s.requestSeq).toBe(second);
    expect(s.consume(first)).toBeNull();
    expect(s.pending).toEqual({ path: "/a/b.txt" });
    expect(s.consume(second)).toEqual({ path: "/a/b.txt" });
    expect(s.pending).toBeNull();
  });

  it("preserves a source location in the pending request", () => {
    const s = useFileRevealStore();
    const target = { path: "/a/b.txt", line: 12, column: 4 };

    s.request(target);

    expect(s.pending).toEqual(target);
    expect(s.consume()).toEqual(target);
  });
});
