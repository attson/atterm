import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import SshConnectionPlaceholder from "./SshConnectionPlaceholder.vue";

afterEach(() => vi.useRealTimers());

const connecting = {
  attemptId: "a1",
  sourceKind: "saved" as const,
  label: "aws",
  endpoint: "ubuntu@18.143.159.128:22",
  phase: "connecting" as const,
  startedAt: Date.now(),
};

describe("SshConnectionPlaceholder", () => {
  it("shows connection identity and an elapsed timer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T10:00:00Z"));
    const wrapper = mount(SshConnectionPlaceholder, {
      props: { state: { ...connecting, startedAt: Date.now() }, active: true },
    });
    expect(wrapper.text()).toContain("Connecting to aws");
    expect(wrapper.text()).toContain("ubuntu@18.143.159.128:22");
    expect(wrapper.text()).toContain("Waiting 00:00");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(wrapper.text()).toContain("Waiting 00:11");
    wrapper.unmount();
  });

  it("renders the exact TOFU pair and emits accept or cancel", async () => {
    const wrapper = mount(SshConnectionPlaceholder, {
      props: {
        state: {
          ...connecting,
          phase: "confirm-host-key",
          prompt: {
            host: "[18.143.159.128]:22",
            fingerprint: "SHA256:literal",
            hopIndex: 0,
            hopName: "aws",
          },
        },
        active: true,
      },
    });
    expect(wrapper.text()).toContain("[18.143.159.128]:22");
    expect(wrapper.text()).toContain("SHA256:literal");
    await wrapper.get('[data-test="ssh-connection-accept"]').trigger("click");
    await wrapper.get('[data-test="ssh-connection-cancel"]').trigger("click");
    expect(wrapper.emitted("accept")).toEqual([[]]);
    expect(wrapper.emitted("cancel")).toEqual([[]]);
  });

  it("shows an error with retry and source-specific edit actions", async () => {
    const wrapper = mount(SshConnectionPlaceholder, {
      props: {
        state: { ...connecting, sourceKind: "adhoc", phase: "error", error: "auth failed" },
        active: true,
      },
    });
    expect(wrapper.text()).toContain("auth failed");
    await wrapper.get('[data-test="ssh-connection-retry"]').trigger("click");
    await wrapper.get('[data-test="ssh-connection-edit"]').trigger("click");
    expect(wrapper.emitted("retry")).toEqual([[]]);
    expect(wrapper.emitted("edit")).toEqual([[]]);
  });
});
