<script lang="ts" setup>
import { ref } from "vue";
import type { SSHConnectReq } from "../lib/api";

const props = defineProps<{ initialRequest?: SSHConnectReq }>();

const emit = defineEmits<{
  (e: "connect", request: SSHConnectReq): void;
  (e: "cancel"): void;
}>();

const initial = props.initialRequest;
const host = ref(initial?.host ?? "");
const port = ref(initial?.port || "22");
const user = ref(initial?.user ?? "");
const authKind = ref<"password" | "key">(initial?.auth_kind ?? "password");
const password = ref(initial?.password ?? "");
const privateKey = ref(initial?.private_key ?? "");
const passphrase = ref(initial?.passphrase ?? "");

function buildReq(): SSHConnectReq {
  return {
    host: host.value,
    port: port.value || "22",
    user: user.value,
    auth_kind: authKind.value,
    password: authKind.value === "password" ? password.value : undefined,
    private_key: authKind.value === "key" ? privateKey.value : undefined,
    passphrase: authKind.value === "key" ? passphrase.value : undefined,
  };
}

function connect() {
  emit("connect", buildReq());
}
</script>

<template>
  <div class="backdrop" @click.self="$emit('cancel')">
    <div class="dialog">
      <h2>New SSH Connection</h2>

      <label>Host
        <input data-test="ssh-host" v-model="host" autocomplete="off" />
      </label>
      <label>Port
        <input data-test="ssh-port" v-model="port" autocomplete="off" />
      </label>
      <label>User
        <input data-test="ssh-user" v-model="user" autocomplete="off" />
      </label>

      <div class="row">
        <label class="inline">
          <input type="radio" value="password" v-model="authKind" data-test="ssh-auth-password" />
          Password
        </label>
        <label class="inline">
          <input type="radio" value="key" v-model="authKind" data-test="ssh-auth-key" />
          Private key
        </label>
      </div>

      <label v-if="authKind === 'password'">Password
        <input data-test="ssh-password" type="password" v-model="password" autocomplete="off" />
      </label>

      <template v-else>
        <label>Private key (PEM)
          <textarea data-test="ssh-private-key" v-model="privateKey" rows="4"></textarea>
        </label>
        <label>Passphrase (optional)
          <input data-test="ssh-passphrase" type="password" v-model="passphrase" autocomplete="off" />
        </label>
      </template>

      <div class="row end">
        <button @click="$emit('cancel')">Cancel</button>
        <button class="primary" data-test="ssh-connect" @click="connect">
          Connect
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed; inset: 0; background: rgba(0, 0, 0, 0.6);
  display: flex; align-items: center; justify-content: center; z-index: 110;
}
.dialog {
  background: var(--panel); border: 1px solid var(--border);
  border-radius: 8px; padding: 20px 24px; width: 460px;
  max-width: calc(100vw - 32px);
  display: flex; flex-direction: column; gap: 10px;
}
.dialog h2 {
  margin: 0; font-size: 14px; font-weight: 600;
  letter-spacing: 0.05em; text-transform: uppercase; color: var(--fg-dim);
}
.dialog label {
  display: flex; flex-direction: column; gap: 4px;
  font-size: 12px; color: var(--fg-dim);
}
.dialog label.inline {
  flex-direction: row; align-items: center; gap: 6px; color: var(--fg);
}
.dialog input, .dialog textarea {
  background: var(--bg); border: 1px solid var(--border); border-radius: 4px;
  padding: 6px 8px; color: var(--fg); font-size: 13px;
}
.row { display: flex; gap: 12px; }
.row.end { justify-content: flex-end; margin-top: 4px; }
.primary {
  background: var(--accent); color: #0d1117; border-color: var(--accent);
  font-weight: 600;
}
</style>
