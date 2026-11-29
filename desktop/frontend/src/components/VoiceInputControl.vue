<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Mic, Square, X } from 'lucide-vue-next'
import { useVoiceInput } from '../composables/useVoiceInput'
import { notifyVoiceInputStarted } from '../composables/useVoiceRuntime'
import type { MessageKey } from '../i18n'
import { useI18n } from '../i18n/useI18n'
import type { VoiceErrorCode } from '../lib/voiceTypes'
import { usePlatform } from '../platform'

const props = defineProps<{
  canStart: boolean
  canInsert: boolean
  locale: string
}>()

const emit = defineEmits<{
  (event: 'insert', text: string): void
  (event: 'toast', key: MessageKey): void
}>()

const platform = usePlatform()
const { t } = useI18n()
const recognitionAvailable = ref(false)
let mounted = true
let activePointerId: number | undefined

const input = platform.voice
  ? useVoiceInput({
    voice: platform.voice,
    locale: () => props.locale,
    canStart: () => props.canStart,
    canInsert: () => props.canInsert,
    insert: (text) => emit('insert', text),
  })
  : undefined

const phase = computed(() => input?.phase.value ?? 'idle')
const draft = computed(() => input?.draft.value ?? '')
const recording = computed(() => (
  phase.value === 'requesting_permission'
  || phase.value === 'listening'
  || phase.value === 'processing'
))
const buttonLabel = computed(() => t(
  recording.value ? 'voice.input.stop' : 'voice.input.start',
))

const errorMessageKeys: Record<VoiceErrorCode, MessageKey> = {
  'permission-denied': 'voice.errors.permissionDenied',
  'permission-restricted': 'voice.errors.permissionRestricted',
  'recognizer-unavailable': 'voice.errors.recognizerUnavailable',
  'locale-unavailable': 'voice.errors.localeUnavailable',
  'microphone-busy': 'voice.errors.microphoneBusy',
  'no-speech': 'voice.errors.noSpeech',
  'interrupted': 'voice.errors.interrupted',
  'internal': 'voice.errors.internal',
}

onMounted(async () => {
  if (!platform.voice) return
  try {
    const capabilities = await platform.voice.capabilities()
    if (mounted) recognitionAvailable.value = capabilities.recognition
  } catch {
    if (mounted) recognitionAvailable.value = false
  }
})

watch(() => props.canStart, (allowed) => {
  if (allowed || !input || phase.value === 'review' || phase.value === 'idle' || phase.value === 'error') return
  void input.cancel()
})

watch(() => input?.errorCode.value, (code) => {
  if (code) emit('toast', errorMessageKeys[code])
})

function capturePointer(event: PointerEvent): void {
  activePointerId = event.pointerId
  event.currentTarget instanceof Element && event.currentTarget.setPointerCapture(event.pointerId)
}

function releasePointer(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return
  const target = event.currentTarget
  if (target instanceof Element && target.hasPointerCapture(event.pointerId)) {
    target.releasePointerCapture(event.pointerId)
  }
  activePointerId = undefined
}

function onPointerDown(event: PointerEvent): void {
  if (!input || event.button !== 0 || !props.canStart) return
  if (phase.value !== 'idle' && phase.value !== 'error') return
  event.preventDefault()
  event.stopPropagation()
  capturePointer(event)
  notifyVoiceInputStarted()
  void input.pressStart()
}

function onPointerUp(event: PointerEvent): void {
  if (!input || activePointerId !== event.pointerId) return
  event.preventDefault()
  event.stopPropagation()
  releasePointer(event)
  void input.pressEnd()
}

function onPointerCancel(event: PointerEvent): void {
  if (!input || activePointerId !== event.pointerId) return
  releasePointer(event)
  void input.cancel()
}

function onDraftInput(event: Event): void {
  input?.setDraft((event.target as HTMLTextAreaElement).value)
}

function insertDraft(): void {
  input?.insertDraft()
}

function cancelDraft(): void {
  void input?.cancel()
}

onBeforeUnmount(() => {
  mounted = false
  void input?.dispose()
})
</script>

<template>
  <div v-if="recognitionAvailable" class="voice-input-control">
    <button
      v-if="phase !== 'review'"
      type="button"
      class="voice-input-button"
      :class="{ recording }"
      data-testid="voice-input-button"
      :disabled="!canStart || phase === 'processing'"
      :aria-label="buttonLabel"
      v-tooltip="buttonLabel"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
    >
      <Square v-if="recording" :size="13" aria-hidden="true" />
      <Mic v-else :size="15" aria-hidden="true" />
    </button>

    <div
      v-else
      class="voice-review-panel"
      data-testid="voice-review-panel"
      @pointerdown.stop
      @click.stop
    >
      <textarea
        class="voice-review-input"
        data-testid="voice-review-input"
        :value="draft"
        :placeholder="t('voice.input.reviewPlaceholder')"
        rows="2"
        @input="onDraftInput"
      ></textarea>
      <button
        type="button"
        class="voice-review-cancel"
        data-testid="voice-review-cancel"
        :aria-label="t('common.cancel')"
        v-tooltip="t('common.cancel')"
        @click="cancelDraft"
      ><X :size="15" aria-hidden="true" /></button>
      <button
        type="button"
        class="voice-review-insert"
        data-testid="voice-review-insert"
        :disabled="!canInsert || !draft"
        @click="insertDraft"
      >{{ t('voice.input.insert') }}</button>
    </div>
  </div>
</template>

<style scoped>
.voice-input-control {
  position: absolute;
  right: 8px;
  width: 26px;
  height: 26px;
  z-index: 9;
}
.voice-input-button {
  width: 26px;
  height: 26px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--fg-dim);
  cursor: pointer;
  touch-action: none;
}
.voice-input-button:hover:not(:disabled),
.voice-input-button:focus-visible {
  color: var(--accent);
  border-color: var(--accent);
  outline: none;
}
.voice-input-button.recording {
  color: var(--bad);
  border-color: var(--bad);
}
.voice-input-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.voice-review-panel {
  position: absolute;
  right: 0;
  bottom: 32px;
  width: min(420px, calc(100vw - 24px));
  display: grid;
  grid-template-columns: minmax(0, 1fr) 30px auto;
  gap: 6px;
  align-items: center;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.voice-review-input {
  min-width: 0;
  resize: vertical;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 6px 8px;
  background: var(--terminal-bg);
  color: var(--fg);
  font: 0.78rem var(--font-mono);
}
.voice-review-cancel,
.voice-review-insert {
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--fg);
  cursor: pointer;
}
.voice-review-cancel { width: 30px; padding: 0; }
.voice-review-insert { padding: 0 10px; border-color: var(--accent); color: var(--accent); }
.voice-review-insert:disabled { opacity: 0.5; cursor: default; border-color: var(--border); color: var(--fg-dim); }
</style>
