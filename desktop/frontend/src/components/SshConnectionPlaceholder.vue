<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { CircleAlert, LoaderCircle, ShieldAlert } from "lucide-vue-next";
import type { SSHConnectionViewState } from "../lib/sshConnectionAttempts";
import { useI18n } from "../i18n/useI18n";

const props = defineProps<{ state: SSHConnectionViewState; active: boolean }>();
const emit = defineEmits<{
  (e: "accept"): void;
  (e: "retry"): void;
  (e: "cancel"): void;
  (e: "edit"): void;
}>();

const { t } = useI18n();
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;

const elapsedSeconds = computed(() => Math.max(0, Math.floor((now.value - props.state.startedAt) / 1000)));
const elapsed = computed(() =>
  `${Math.floor(elapsedSeconds.value / 60).toString().padStart(2, "0")}:${(elapsedSeconds.value % 60).toString().padStart(2, "0")}`,
);
const pending = computed(() => props.state.phase === "connecting");

const hostKeyMessage = computed(() => {
  const prompt = props.state.prompt;
  if (!prompt) return "";
  if (prompt.hopIndex === 0) return t("ssh.hostKey.direct");
  if (prompt.hopName === props.state.targetHopName) {
    return t("ssh.hostKey.targetHop", { target: props.state.label, hop: prompt.hopIndex });
  }
  return t("ssh.hostKey.jumpHop", {
    name: prompt.hopName,
    hop: prompt.hopIndex,
    target: props.state.label,
  });
});

watch(() => props.active, (active) => {
  clearInterval(timer);
  timer = undefined;
  if (!active) return;
  now.value = Date.now();
  timer = setInterval(() => { now.value = Date.now(); }, 1000);
}, { immediate: true });

onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="ssh-connection-placeholder" data-test="ssh-connection-placeholder">
    <div class="connection-copy" role="status" :aria-busy="pending">
      <LoaderCircle v-if="state.phase === 'connecting'" :size="26" class="spinner" aria-hidden="true" />
      <ShieldAlert v-else-if="state.phase === 'confirm-host-key'" :size="26" class="warning" aria-hidden="true" />
      <CircleAlert v-else :size="26" class="error-icon" aria-hidden="true" />

      <template v-if="state.phase === 'connecting'">
        <h2>{{ t("ssh.connection.connectingTitle", { label: state.label }) }}</h2>
        <p>{{ t("ssh.connection.connectingReason") }}</p>
      </template>
      <template v-else-if="state.phase === 'confirm-host-key' && state.prompt">
        <h2>{{ t("ssh.hostKey.title") }}</h2>
        <p>{{ hostKeyMessage }}</p>
        <code>{{ state.prompt.host }}</code>
        <code class="fingerprint">{{ state.prompt.fingerprint }}</code>
        <p v-if="state.prompt.hopIndex > 0" class="note">{{ t("ssh.hostKey.chainNote") }}</p>
      </template>
      <template v-else>
        <h2>{{ t("ssh.connection.errorTitle") }}</h2>
        <p class="error-message">{{ state.error }}</p>
      </template>

      <span class="endpoint">{{ state.endpoint }}</span>
    </div>

    <span v-if="state.phase === 'connecting'" class="elapsed">
      {{ t("ssh.connection.elapsed", { duration: elapsed }) }}
    </span>
    <p v-if="state.phase === 'connecting' && elapsedSeconds >= 10" class="long-wait">
      {{ t("ssh.connection.longWait") }}
    </p>

    <div v-if="state.phase === 'confirm-host-key'" class="actions">
      <button data-test="ssh-connection-cancel" @click="emit('cancel')">{{ t("ssh.hostKey.reject") }}</button>
      <button class="primary" data-test="ssh-connection-accept" @click="emit('accept')">{{ t("ssh.hostKey.accept") }}</button>
    </div>
    <div v-else-if="state.phase === 'error'" class="actions">
      <button data-test="ssh-connection-cancel" @click="emit('cancel')">{{ t("ssh.connection.close") }}</button>
      <button data-test="ssh-connection-edit" @click="emit('edit')">
        {{ state.sourceKind === "saved" ? t("ssh.connection.editSaved") : t("ssh.connection.editAdHoc") }}
      </button>
      <button class="primary" data-test="ssh-connection-retry" @click="emit('retry')">{{ t("ssh.connection.retry") }}</button>
    </div>
    <button v-else class="cancel-link" data-test="ssh-connection-cancel" @click="emit('cancel')">
      {{ t("ssh.connection.cancel") }}
    </button>
  </div>
</template>

<style scoped>
.ssh-connection-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  overflow: auto;
  color: var(--fg-dim);
  text-align: center;
  font-size: 12px;
}
.connection-copy { display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 520px; }
h2 { margin: 0; color: var(--fg); font-size: 15px; font-weight: 600; }
p { margin: 0; line-height: 1.6; }
code { color: var(--fg-dim); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.fingerprint { color: var(--fg); font-weight: 600; }
.endpoint { color: var(--fg-dim); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.spinner { color: var(--accent); animation: ssh-connection-spin 1s linear infinite; }
.warning { color: var(--warn, #d29922); }
.error-icon, .error-message { color: var(--bad, #f85149); }
.elapsed { font-variant-numeric: tabular-nums; }
.long-wait, .note { max-width: 480px; }
.actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
button {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--fg);
  cursor: pointer;
  font: inherit;
}
button:hover { border-color: var(--accent); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button.primary { border-color: var(--accent); background: var(--accent); color: #07111f; font-weight: 600; }
.cancel-link { background: transparent; }
@keyframes ssh-connection-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
