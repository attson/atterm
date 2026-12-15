<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from '../i18n/useI18n';
import type { TermiusKeyChoice, TermiusKeyConflict } from '../lib/api';

const props = defineProps<{ conflicts: TermiusKeyConflict[] }>();
const emit = defineEmits<{ cancel: []; confirm: [choices: TermiusKeyChoice[]] }>();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement>();
const step = ref(0);
const conflict = computed(() => props.conflicts[step.value]);
const choices = ref<TermiusKeyChoice[]>([]);
const last = computed(() => step.value === props.conflicts.length - 1);
function taken(id: string) {
  return choices.value.some((item, i) => i !== step.value && item.target_id === id);
}
function advance() {
  if (!choices.value[step.value]) return;
  if (last.value) emit('confirm', choices.value);
  else step.value++;
}
onMounted(() => dialog.value?.showModal?.());
</script>

<template>
  <dialog ref="dialog" aria-labelledby="termius-conflict-title" @keydown.esc.stop @cancel.prevent="emit('cancel')">
    <header>
      <strong id="termius-conflict-title">{{ t('ssh.termius.conflictTitle') }}</strong>
      <span aria-live="polite">{{ step + 1 }} / {{ conflicts.length }}</span>
    </header>
    <section :key="step">
      <strong>{{ conflict.name }}</strong>
      <div class="incoming">
        {{ t('ssh.termius.incoming') }} · {{ conflict.key_type }}
        <code>{{ conflict.fingerprint }}</code>
      </div>
      <fieldset>
        <legend>{{ t('ssh.termius.chooseAction') }}</legend>
        <label v-for="target in conflict.targets" :key="target.id">
          <input v-model="choices[step]" name="resolution" type="radio"
            :data-test="'termius-replace-' + target.id"
            :disabled="target.reused || taken(target.id)"
            :value="{ source_id: conflict.source_id, action: 'replace', target_id: target.id }" />
          <span>
            {{ t('ssh.termius.replace') }} · {{ target.key_type }}
            <code>{{ target.fingerprint }}</code>
            <small v-if="target.reused">{{ t('ssh.termius.reused') }}</small>
            <small v-else-if="taken(target.id)">{{ t('ssh.termius.taken') }}</small>
            <small v-else-if="target.hosts?.length">{{ t('ssh.termius.affected', { hosts: target.hosts.join(', ') }) }}</small>
            <small v-else>{{ t('ssh.termius.unbound') }}</small>
          </span>
        </label>
        <label>
          <input v-model="choices[step]" type="radio" name="resolution" data-test="termius-keep"
            :value="{ source_id: conflict.source_id, action: 'keep' }" />
          {{ t('ssh.termius.keep') }}
        </label>
        <label>
          <input v-model="choices[step]" type="radio" name="resolution" data-test="termius-skip"
            :value="{ source_id: conflict.source_id, action: 'skip' }" />
          <span>{{ t('ssh.termius.skip') }}
            <small v-if="conflict.skip_hosts?.length">{{ t('ssh.termius.skippedHosts', { hosts: conflict.skip_hosts.join(', ') }) }}</small>
          </span>
        </label>
      </fieldset>
    </section>
    <footer>
      <button data-test="termius-cancel-conflicts" @click="emit('cancel')">{{ t('common.cancel') }}</button>
      <button v-if="step" data-test="termius-previous" @click="step--">{{ t('ssh.termius.previous') }}</button>
      <button class="primary" data-test="termius-advance" :disabled="!choices[step]" @click="advance">
        {{ last ? t('ssh.termius.confirm') : t('ssh.termius.next') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog { width: min(520px, 92vw); padding: 0; margin: auto; color: var(--fg); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; font: 13px/1.55 var(--font-sans); }
dialog[open] { display: flex; flex-direction: column; max-height: 88vh; }
dialog::backdrop { background: rgba(0,0,0,.5); }
header, footer { display: flex; align-items: center; gap: 10px; padding: 14px 20px; flex: none; }
header { justify-content: space-between; border-bottom: 1px solid var(--border); font-size: 14px; }
header span { color: var(--fg-dim); font-variant-numeric: tabular-nums; }
section { overflow: auto; padding: 18px 20px; overflow-wrap: anywhere; }
fieldset, legend { border: 0; margin: 0; padding: 0; min-width: 0; }
legend { font-weight: 600; }
label, .incoming { margin-top: 8px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; }
.incoming { background: var(--bg); margin-bottom: 16px; }
label { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
label:has(:checked), label:hover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
label:has(:disabled) { opacity: .65; cursor: default; border-color: var(--border); background: transparent; }
input { flex: none; margin: 4px 0; accent-color: var(--accent); }
code, small { display: block; margin-top: 3px; font-size: 12px; }
code { color: var(--fg-dim); font-family: var(--font-mono-strict); }
small { color: var(--warn); }
footer { justify-content: flex-end; border-top: 1px solid var(--border); flex-wrap: wrap; }
button { min-height: 32px; padding: 5px 12px; cursor: pointer; color: var(--fg); background: var(--panel); border: 1px solid var(--border); border-radius: 6px; font: inherit; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: .5; cursor: not-allowed; }
.primary { background: var(--accent); color: var(--bg); }
</style>
