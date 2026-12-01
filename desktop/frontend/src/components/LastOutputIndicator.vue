<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { TaskState } from "../lib/taskState";
import { formatLastOutput, nextLastOutputUpdateDelay } from "../lib/lastOutput";

const props = defineProps<{
  lastOutputAt?: number;
  taskState?: TaskState | string;
}>();

const nowMs = ref(Date.now());
let updateTimer: ReturnType<typeof setTimeout> | null = null;

const display = computed(() => formatLastOutput(props.lastOutputAt, props.taskState, nowMs.value));

function scheduleNextUpdate() {
  if (updateTimer !== null) clearTimeout(updateTimer);
  updateTimer = null;
  nowMs.value = Date.now();
  const delay = nextLastOutputUpdateDelay(props.lastOutputAt, props.taskState, nowMs.value);
  if (delay === null) return;
  updateTimer = setTimeout(scheduleNextUpdate, delay);
}

watch(
  () => [props.lastOutputAt, props.taskState],
  scheduleNextUpdate,
  { immediate: true },
);

onBeforeUnmount(() => {
  if (updateTimer !== null) clearTimeout(updateTimer);
});
</script>

<template>
  <span
    v-if="display"
    class="last-output"
    :class="{ live: display.live }"
    v-tooltip="display.title"
    :aria-label="display.title"
    data-test="last-output"
  >
    <svg class="last-output-clock" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" aria-hidden="true">
      <circle cx="6" cy="6" r="4.5" />
      <path d="M6 3.3v3l2 1.2" />
    </svg>
    <span>{{ display.text }}</span>
  </span>
</template>

<style scoped>
.last-output {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  color: var(--fg-dim, #6e7681);
  white-space: nowrap;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.last-output-clock { width: 10px; height: 10px; flex: none; }
.last-output.live { color: var(--accent, #58a6ff); }
</style>
