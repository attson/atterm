import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import NewSshDialog from "./NewSshDialog.vue";

const newSshSession = vi.fn();
vi.mock("../lib/api", () => ({
  newSshSession: (...args: unknown[]) => newSshSession(...args),
}));

async function fillBasics(wrapper: ReturnType<typeof mount>) {
  await wrapper.find('[data-test="ssh-host"]').setValue("h");
  await wrapper.find('[data-test="ssh-user"]').setValue("u");
  await wrapper.find('[data-test="ssh-password"]').setValue("pw");
}

describe("NewSshDialog", () => {
  it("提交时只 emit 一次完整连接草稿，不在弹窗内调用 SSH RPC", async () => {
    const wrapper = mount(NewSshDialog);
    await fillBasics(wrapper);
    await wrapper.find('[data-test="ssh-connect"]').trigger("click");

    expect(newSshSession).not.toHaveBeenCalled();
    expect(wrapper.emitted("connect")?.[0]).toEqual([{
      host: "h",
      port: "22",
      user: "u",
      auth_kind: "password",
      password: "pw",
      private_key: undefined,
      passphrase: undefined,
    }]);
    expect(wrapper.emitted("connected")).toBeUndefined();
  });

  it("key 认证草稿保留 private key 与 passphrase", async () => {
    const wrapper = mount(NewSshDialog);
    await wrapper.find('[data-test="ssh-host"]').setValue("key-host");
    await wrapper.find('[data-test="ssh-user"]').setValue("root");
    await wrapper.find('[data-test="ssh-auth-key"]').setValue(true);
    await wrapper.find('[data-test="ssh-private-key"]').setValue("PRIVATE KEY DATA");
    await wrapper.find('[data-test="ssh-passphrase"]').setValue("key-secret");
    await wrapper.find('[data-test="ssh-connect"]').trigger("click");

    expect(wrapper.emitted("connect")?.[0]?.[0]).toMatchObject({
      host: "key-host",
      user: "root",
      auth_kind: "key",
      private_key: "PRIVATE KEY DATA",
      passphrase: "key-secret",
    });
  });

  it("编辑返回时从 initialRequest 预填所有认证字段", () => {
    const wrapper = mount(NewSshDialog, {
      props: {
        initialRequest: {
          host: "edited.example",
          port: "2202",
          user: "deploy",
          auth_kind: "key",
          private_key: "PRIVATE KEY DATA",
          passphrase: "key-secret",
        },
      },
    });

    expect((wrapper.get('[data-test="ssh-host"]').element as HTMLInputElement).value).toBe("edited.example");
    expect((wrapper.get('[data-test="ssh-port"]').element as HTMLInputElement).value).toBe("2202");
    expect((wrapper.get('[data-test="ssh-user"]').element as HTMLInputElement).value).toBe("deploy");
    expect((wrapper.get('[data-test="ssh-auth-key"]').element as HTMLInputElement).checked).toBe(true);
    expect((wrapper.get('[data-test="ssh-private-key"]').element as HTMLTextAreaElement).value).toBe("PRIVATE KEY DATA");
    expect((wrapper.get('[data-test="ssh-passphrase"]').element as HTMLInputElement).value).toBe("key-secret");
  });
});
