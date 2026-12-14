import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { SSHHost } from "../../lib/api";
import SftpSourcePicker from "./SftpSourcePicker.vue";

const hosts: SSHHost[] = [
  { id: "api", alias: "API server", host: "api.example", user: "deploy", auth_kind: "password", group_path: ["Production", "Backend"] },
  { id: "db", alias: "Database", host: "db.example", user: "postgres", auth_kind: "password", group_path: ["Production", "Data"] },
  { id: "dev", alias: "Dev box", host: "dev.example", user: "alice", auth_kind: "password" },
];

describe("SftpSourcePicker", () => {
  it("groups saved hosts by group path and keeps ungrouped hosts separate", async () => {
    const wrapper = mount(SftpSourcePicker, {
      props: { source: { kind: "local" }, hosts },
    });

    await wrapper.get('[data-test="source-picker-trigger"]').trigger("click");

    expect(wrapper.findAll('[data-test="source-picker-group"]').map((group) => group.text())).toEqual([
      "Production / Backend",
      "Production / Data",
      "Ungrouped",
    ]);
    expect(wrapper.findAll('[data-test="source-picker-option"]').map((option) => option.text())).toEqual([
      "Local machine",
      "API serverdeploy@api.example",
      "Databasepostgres@db.example",
      "Dev boxalice@dev.example",
    ]);
  });

  it("searches alias, address, user, tags, and group path before selecting a host", async () => {
    const wrapper = mount(SftpSourcePicker, {
      props: { source: { kind: "local" }, hosts: [{ ...hosts[0], tags: ["critical"] }, hosts[1], hosts[2]] },
    });

    await wrapper.get('[data-test="source-picker-trigger"]').trigger("click");
    await wrapper.get('[data-test="source-picker-search"]').setValue("backend");

    const options = wrapper.findAll('[data-test="source-picker-option"]');
    expect(options.map((option) => option.text())).toEqual(["API serverdeploy@api.example"]);
    await options[0].trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual([{ kind: "ssh", hostId: "api" }]);
  });
});
