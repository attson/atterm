import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LastOutputIndicator from "./LastOutputIndicator.vue";
import source from "./LastOutputIndicator.vue?raw";

const NOW = 1_800_000_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("LastOutputIndicator", () => {
  it("renders the compact clock label and tooltip", async () => {
    const w = mount(LastOutputIndicator, {
      props: { lastOutputAt: NOW / 1000 - 60, taskState: "idle" },
    });
    const indicator = w.get('[data-test="last-output"]');
    expect(indicator.text()).toBe("1m");
    await indicator.trigger("focus");
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Last output 1m ago");
    expect(indicator.find("svg").exists()).toBe(true);
  });

  it("keeps live blue without a perpetual clock animation", () => {
    const w = mount(LastOutputIndicator, {
      props: { lastOutputAt: NOW / 1000 - 1, taskState: "running" },
    });
    expect(w.get('[data-test="last-output"]').classes()).toContain("live");
    expect(vi.getTimerCount()).toBe(0);
    expect(source).not.toMatch(/animation[^;]*infinite/);
  });

  it("updates only when the compact relative label reaches its next boundary", async () => {
    const w = mount(LastOutputIndicator, {
      props: { lastOutputAt: NOW / 1000 - 59, taskState: "idle" },
    });
    expect(w.get('[data-test="last-output"]').text()).toBe("now");
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(w.get('[data-test="last-output"]').text()).toBe("now");
    await vi.advanceTimersByTimeAsync(1);
    expect(w.get('[data-test="last-output"]').text()).toBe("1m");
    expect(vi.getTimerCount()).toBe(1);
  });
});
