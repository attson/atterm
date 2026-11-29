export type VoiceErrorCode =
  | 'permission-denied'
  | 'permission-restricted'
  | 'recognizer-unavailable'
  | 'locale-unavailable'
  | 'microphone-busy'
  | 'no-speech'
  | 'interrupted'
  | 'internal'

export interface VoiceInfo {
  id: string
  name: string
  locale: string
  default?: boolean
}

export interface VoiceCapabilities {
  recognition: boolean
  synthesis: boolean
  onDeviceRecognition: boolean
  recognitionLocales: string[]
  synthesisVoices: VoiceInfo[]
}

export type VoiceRecognitionEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'ended' }
  | { type: 'error'; code: VoiceErrorCode }

export interface VoiceRecognitionSession {
  stop(): Promise<void>
  cancel(): Promise<void>
}

export interface VoiceRecognitionOptions {
  locale: string
}

export interface VoiceSpeakRequest {
  id: string
  text: string
  locale: string
  voiceId?: string
  rate: number
}

export interface VoicePreferences {
  announcementsEnabled: boolean
  announceWaitingInput: boolean
  announceCompleted: boolean
  announceFailed: boolean
  onlyWhenUnfocused: boolean
  recognitionLocale: string
  synthesisLocale: string
  synthesisVoiceId: string
  synthesisRate: number
}

export const DEFAULT_VOICE_PREFERENCES: Readonly<VoicePreferences> = Object.freeze({
  announcementsEnabled: false,
  announceWaitingInput: true,
  announceCompleted: true,
  announceFailed: true,
  onlyWhenUnfocused: true,
  recognitionLocale: '',
  synthesisLocale: '',
  synthesisVoiceId: '',
  synthesisRate: 1,
})

const MAX_IDENTIFIER_LENGTH = 128

function normalizedBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function normalizedIdentifier(value: unknown, fallback: string): string {
  return typeof value === 'string'
    ? value.trim().slice(0, MAX_IDENTIFIER_LENGTH)
    : fallback
}

export function normalizeVoicePreferences(
  value?: Partial<VoicePreferences> | null,
): VoicePreferences {
  const rate = typeof value?.synthesisRate === 'number' && Number.isFinite(value.synthesisRate)
    ? Math.min(2, Math.max(0.5, value.synthesisRate))
    : DEFAULT_VOICE_PREFERENCES.synthesisRate

  return {
    announcementsEnabled: normalizedBoolean(
      value?.announcementsEnabled,
      DEFAULT_VOICE_PREFERENCES.announcementsEnabled,
    ),
    announceWaitingInput: normalizedBoolean(
      value?.announceWaitingInput,
      DEFAULT_VOICE_PREFERENCES.announceWaitingInput,
    ),
    announceCompleted: normalizedBoolean(
      value?.announceCompleted,
      DEFAULT_VOICE_PREFERENCES.announceCompleted,
    ),
    announceFailed: normalizedBoolean(
      value?.announceFailed,
      DEFAULT_VOICE_PREFERENCES.announceFailed,
    ),
    onlyWhenUnfocused: normalizedBoolean(
      value?.onlyWhenUnfocused,
      DEFAULT_VOICE_PREFERENCES.onlyWhenUnfocused,
    ),
    recognitionLocale: normalizedIdentifier(
      value?.recognitionLocale,
      DEFAULT_VOICE_PREFERENCES.recognitionLocale,
    ),
    synthesisLocale: normalizedIdentifier(
      value?.synthesisLocale,
      DEFAULT_VOICE_PREFERENCES.synthesisLocale,
    ),
    synthesisVoiceId: normalizedIdentifier(
      value?.synthesisVoiceId,
      DEFAULT_VOICE_PREFERENCES.synthesisVoiceId,
    ),
    synthesisRate: rate,
  }
}

export interface VoiceBridge {
  capabilities(): Promise<VoiceCapabilities>
  loadPreferences(): Promise<VoicePreferences>
  savePreferences(preferences: VoicePreferences): Promise<void>
  startRecognition(
    options: VoiceRecognitionOptions,
    onEvent: (event: VoiceRecognitionEvent) => void,
  ): Promise<VoiceRecognitionSession>
  speak(request: VoiceSpeakRequest): Promise<void>
  stopSpeaking(): Promise<void>
}
