<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useVoiceRuntime, loadVoicePreferences, saveVoicePreferences } from '../composables/useVoiceRuntime'
import { useI18n } from '../i18n/useI18n'
import { normalizeVoicePreferences, type VoiceCapabilities, type VoicePreferences } from '../lib/voiceTypes'
import { usePlatform } from '../platform'

const platform = usePlatform()
const { t, resolvedLocale } = useI18n()
const runtime = useVoiceRuntime()
const preferences = ref<VoicePreferences>(normalizeVoicePreferences(runtime.preferences.value))
const capabilities = ref<VoiceCapabilities | null>(null)
const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const error = ref('')

const recognitionLocales = computed(() => capabilities.value?.recognitionLocales ?? [])
const synthesisVoices = computed(() => capabilities.value?.synthesisVoices ?? [])
const synthesisLocales = computed(() => Array.from(new Set(
  synthesisVoices.value.map((voice) => voice.locale).filter(Boolean),
)))

onMounted(async () => {
  if (!platform.voice) {
    loading.value = false
    return
  }
  try {
    const [loaded, nextCapabilities] = await Promise.all([
      loadVoicePreferences(platform.voice),
      platform.voice.capabilities(),
    ])
    preferences.value = normalizeVoicePreferences(loaded)
    capabilities.value = nextCapabilities
  } catch {
    error.value = t('voice.settings.loadFailed')
  } finally {
    loading.value = false
  }
})

async function persist(next: VoicePreferences): Promise<void> {
  if (!platform.voice || saving.value) return
  const previous = preferences.value
  const normalized = normalizeVoicePreferences(next)
  preferences.value = normalized
  saving.value = true
  error.value = ''
  try {
    preferences.value = await saveVoicePreferences(platform.voice, normalized)
  } catch {
    preferences.value = previous
    error.value = t('voice.settings.saveFailed')
  } finally {
    saving.value = false
  }
}

function onBooleanChange(key: keyof VoicePreferences, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  void persist({ ...preferences.value, [key]: checked })
}

function onStringChange(key: keyof VoicePreferences, event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  void persist({ ...preferences.value, [key]: value })
}

function onRateChange(event: Event): void {
  void persist({
    ...preferences.value,
    synthesisRate: Number((event.target as HTMLInputElement).value),
  })
}

async function testVoice(): Promise<void> {
  if (!platform.voice || !capabilities.value?.synthesis || testing.value) return
  testing.value = true
  error.value = ''
  try {
    await platform.voice.stopSpeaking()
    await platform.voice.speak({
      id: 'settings-test',
      text: t('voice.settings.testPhrase'),
      locale: preferences.value.synthesisLocale || (resolvedLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US'),
      ...(preferences.value.synthesisVoiceId ? { voiceId: preferences.value.synthesisVoiceId } : {}),
      rate: preferences.value.synthesisRate,
    })
  } catch {
    error.value = t('voice.settings.testFailed')
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="voice-settings" data-testid="settings-voice">
    <p v-if="loading" class="status">{{ t('common.loading') }}</p>
    <template v-else>
      <label class="setting-toggle">
        <input
          type="checkbox"
          data-testid="voice-enabled"
          :checked="preferences.announcementsEnabled"
          :disabled="saving || !capabilities?.synthesis"
          @change="onBooleanChange('announcementsEnabled', $event)"
        />
        <span>{{ t('voice.settings.enabled') }}</span>
      </label>
      <p class="hint">{{ t('voice.settings.localOnlyHint') }}</p>

      <section class="voice-section">
        <h4>{{ t('voice.settings.triggers') }}</h4>
        <label class="setting-toggle">
          <input type="checkbox" :checked="preferences.announceWaitingInput" :disabled="saving" @change="onBooleanChange('announceWaitingInput', $event)" />
          <span>{{ t('voice.settings.waitingInput') }}</span>
        </label>
        <label class="setting-toggle">
          <input type="checkbox" :checked="preferences.announceCompleted" :disabled="saving" @change="onBooleanChange('announceCompleted', $event)" />
          <span>{{ t('voice.settings.completed') }}</span>
        </label>
        <label class="setting-toggle">
          <input type="checkbox" :checked="preferences.announceFailed" :disabled="saving" @change="onBooleanChange('announceFailed', $event)" />
          <span>{{ t('voice.settings.failed') }}</span>
        </label>
        <label class="setting-toggle">
          <input type="checkbox" :checked="preferences.onlyWhenUnfocused" :disabled="saving" @change="onBooleanChange('onlyWhenUnfocused', $event)" />
          <span>{{ t('voice.settings.onlyWhenUnfocused') }}</span>
        </label>
      </section>

      <section class="voice-section fields">
        <h4>{{ t('voice.settings.voiceAndLanguage') }}</h4>
        <label v-if="capabilities?.recognition" class="setting-field">
          <span>{{ t('voice.settings.recognitionLocale') }}</span>
          <select :value="preferences.recognitionLocale" :disabled="saving" @change="onStringChange('recognitionLocale', $event)">
            <option value="">{{ t('voice.settings.automatic') }}</option>
            <option v-for="locale in recognitionLocales" :key="locale" :value="locale">{{ locale }}</option>
          </select>
        </label>
        <p v-else class="capability-note">{{ t('voice.settings.recognitionUnavailable') }}</p>

        <label class="setting-field">
          <span>{{ t('voice.settings.synthesisLocale') }}</span>
          <select :value="preferences.synthesisLocale" :disabled="saving || !capabilities?.synthesis" @change="onStringChange('synthesisLocale', $event)">
            <option value="">{{ t('voice.settings.automatic') }}</option>
            <option v-for="locale in synthesisLocales" :key="locale" :value="locale">{{ locale }}</option>
          </select>
        </label>
        <label class="setting-field">
          <span>{{ t('voice.settings.synthesisVoice') }}</span>
          <select :value="preferences.synthesisVoiceId" :disabled="saving || !capabilities?.synthesis" @change="onStringChange('synthesisVoiceId', $event)">
            <option value="">{{ t('voice.settings.automatic') }}</option>
            <option v-for="voice in synthesisVoices" :key="voice.id" :value="voice.id">{{ voice.name }} · {{ voice.locale }}</option>
          </select>
        </label>
        <label class="setting-field rate-field">
          <span>{{ t('voice.settings.rate') }}</span>
          <input
            type="range"
            data-testid="voice-rate"
            min="0.5"
            max="2"
            step="0.1"
            :value="preferences.synthesisRate"
            :disabled="saving || !capabilities?.synthesis"
            @change="onRateChange"
          />
          <output>{{ preferences.synthesisRate.toFixed(1) }}×</output>
        </label>
      </section>

      <button
        type="button"
        class="test-voice"
        data-testid="voice-test"
        :disabled="testing || !capabilities?.synthesis"
        @click="testVoice"
      >{{ testing ? t('voice.settings.testing') : t('voice.settings.test') }}</button>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<style scoped>
.voice-settings { max-width: 680px; color: var(--fg); }
.voice-section { margin-top: 22px; }
.voice-section h4 { margin: 0 0 10px; font-size: 13px; }
.setting-toggle { min-height: 30px; display: flex; align-items: center; gap: 9px; font-size: 13px; }
.setting-toggle input { accent-color: var(--accent); }
.hint, .capability-note, .status { margin: 4px 0 0; color: var(--fg-dim); font-size: 12px; line-height: 1.5; }
.fields { display: grid; gap: 10px; }
.fields h4 { margin-bottom: 0; }
.setting-field { display: grid; grid-template-columns: 170px minmax(0, 1fr); align-items: center; gap: 12px; font-size: 13px; }
.setting-field select { min-width: 0; height: 30px; border: 1px solid var(--border); border-radius: 6px; padding: 0 8px; background: var(--bg); color: var(--fg); }
.rate-field { grid-template-columns: 170px minmax(0, 1fr) 42px; }
.rate-field output { color: var(--fg-dim); font: 12px var(--font-mono); text-align: right; }
.test-voice { margin-top: 18px; height: 32px; border: 1px solid var(--accent); border-radius: 6px; padding: 0 12px; background: var(--bg); color: var(--accent); cursor: pointer; }
.test-voice:disabled { opacity: 0.5; cursor: default; }
.error { margin-top: 10px; color: var(--bad); font-size: 12px; }
</style>
