import { computed, ref } from 'vue'
import {
  DEFAULT_VOICE_PREFERENCES,
  normalizeVoicePreferences,
  type VoiceBridge,
  type VoicePreferences,
} from '../lib/voiceTypes'

const preferences = ref<VoicePreferences>({ ...DEFAULT_VOICE_PREFERENCES })
const runtimeEnabledOverride = ref<boolean | null>(null)
const mutedSessionIds = ref<ReadonlySet<string>>(new Set())
const voiceInputStartSequence = ref(0)
const announcementsEnabled = computed(
  () => runtimeEnabledOverride.value ?? preferences.value.announcementsEnabled,
)

let loadedBridge: VoiceBridge | undefined
let loadPromise: Promise<VoicePreferences> | undefined

export function useVoiceRuntime() {
  return {
    preferences,
    announcementsEnabled,
    runtimeEnabledOverride,
    mutedSessionIds,
    voiceInputStartSequence,
  }
}

export function loadVoicePreferences(voice: VoiceBridge): Promise<VoicePreferences> {
  if (voice === loadedBridge && loadPromise) return loadPromise
  loadedBridge = voice
  loadPromise = voice.loadPreferences()
    .then((value) => {
      const normalized = normalizeVoicePreferences(value)
      preferences.value = normalized
      return normalized
    })
    .catch(() => preferences.value)
  return loadPromise
}

export async function saveVoicePreferences(
  voice: VoiceBridge,
  value: Partial<VoicePreferences>,
): Promise<VoicePreferences> {
  const normalized = normalizeVoicePreferences(value)
  await voice.savePreferences(normalized)
  preferences.value = normalized
  runtimeEnabledOverride.value = null
  return normalized
}

export function setRuntimeAnnouncementsEnabled(enabled: boolean): void {
  runtimeEnabledOverride.value = enabled
}

export function toggleRuntimeAnnouncements(): void {
  runtimeEnabledOverride.value = !announcementsEnabled.value
}

export function muteVoiceSession(sessionId: string): void {
  const next = new Set(mutedSessionIds.value)
  next.add(sessionId)
  mutedSessionIds.value = next
}

export function unmuteVoiceSession(sessionId: string): void {
  const next = new Set(mutedSessionIds.value)
  next.delete(sessionId)
  mutedSessionIds.value = next
}

export function toggleVoiceSessionMute(sessionId: string): void {
  if (mutedSessionIds.value.has(sessionId)) unmuteVoiceSession(sessionId)
  else muteVoiceSession(sessionId)
}

export function notifyVoiceInputStarted(): void {
  voiceInputStartSequence.value++
}

export function __resetVoiceRuntimeForTests(): void {
  preferences.value = { ...DEFAULT_VOICE_PREFERENCES }
  runtimeEnabledOverride.value = null
  mutedSessionIds.value = new Set()
  voiceInputStartSequence.value = 0
  loadedBridge = undefined
  loadPromise = undefined
}
