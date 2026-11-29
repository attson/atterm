import { ref, type Ref } from 'vue'
import type {
  VoiceBridge,
  VoiceErrorCode,
  VoiceRecognitionEvent,
  VoiceRecognitionSession,
} from '../lib/voiceTypes'

export type VoiceInputPhase =
  | 'idle'
  | 'requesting_permission'
  | 'listening'
  | 'processing'
  | 'review'
  | 'error'

export interface UseVoiceInputOptions {
  voice: VoiceBridge
  locale: string | (() => string)
  canStart: () => boolean
  canInsert: () => boolean
  insert: (text: string) => void
}

export interface UseVoiceInput {
  phase: Ref<VoiceInputPhase>
  partialText: Ref<string>
  draft: Ref<string>
  errorCode: Ref<VoiceErrorCode | undefined>
  pressStart(): Promise<void>
  pressEnd(): Promise<void>
  cancel(): Promise<void>
  insertDraft(): boolean
  setDraft(value: string): void
  dispose(): Promise<void>
}

const VOICE_ERROR_CODES = new Set<VoiceErrorCode>([
  'permission-denied',
  'permission-restricted',
  'recognizer-unavailable',
  'locale-unavailable',
  'microphone-busy',
  'no-speech',
  'interrupted',
  'internal',
])

function stableErrorCode(error: unknown): VoiceErrorCode {
  const candidate = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : ''
  return VOICE_ERROR_CODES.has(candidate as VoiceErrorCode)
    ? candidate as VoiceErrorCode
    : 'internal'
}

export function useVoiceInput(options: UseVoiceInputOptions): UseVoiceInput {
  const phase = ref<VoiceInputPhase>('idle')
  const partialText = ref('')
  const draft = ref('')
  const errorCode = ref<VoiceErrorCode>()

  let generation = 0
  let session: VoiceRecognitionSession | undefined
  let stopWhenStarted = false

  function locale(): string {
    return typeof options.locale === 'function' ? options.locale() : options.locale
  }

  function invalidateRequest(): VoiceRecognitionSession | undefined {
    generation++
    const current = session
    session = undefined
    stopWhenStarted = false
    return current
  }

  function resetToIdle(): void {
    phase.value = 'idle'
    partialText.value = ''
    draft.value = ''
    errorCode.value = undefined
  }

  function fail(requestGeneration: number, code: VoiceErrorCode): void {
    if (requestGeneration !== generation) return
    invalidateRequest()
    phase.value = 'error'
    partialText.value = ''
    draft.value = ''
    errorCode.value = code
  }

  function handleEvent(requestGeneration: number, event: VoiceRecognitionEvent): void {
    if (requestGeneration !== generation) return

    switch (event.type) {
      case 'partial':
        partialText.value = event.text
        if (phase.value === 'requesting_permission') phase.value = 'listening'
        return
      case 'final': {
        const transcript = event.text
        if (!transcript.trim()) {
          fail(requestGeneration, 'no-speech')
          return
        }
        invalidateRequest()
        partialText.value = ''
        draft.value = transcript
        errorCode.value = undefined
        phase.value = 'review'
        return
      }
      case 'ended':
        invalidateRequest()
        resetToIdle()
        return
      case 'error':
        fail(requestGeneration, event.code)
    }
  }

  async function pressStart(): Promise<void> {
    if (!options.canStart()) return
    if (phase.value !== 'idle' && phase.value !== 'error') return

    const requestGeneration = ++generation
    session = undefined
    stopWhenStarted = false
    partialText.value = ''
    draft.value = ''
    errorCode.value = undefined
    phase.value = 'requesting_permission'

    let started: VoiceRecognitionSession
    try {
      started = await options.voice.startRecognition(
        { locale: locale() },
        (event) => handleEvent(requestGeneration, event),
      )
    } catch (error) {
      fail(requestGeneration, stableErrorCode(error))
      return
    }

    if (requestGeneration !== generation) {
      await started.cancel().catch(() => undefined)
      return
    }

    session = started
    if (!stopWhenStarted) {
      phase.value = 'listening'
      return
    }

    phase.value = 'processing'
    try {
      await started.stop()
    } catch (error) {
      fail(requestGeneration, stableErrorCode(error))
    }
  }

  async function pressEnd(): Promise<void> {
    if (phase.value === 'requesting_permission' && !session) {
      stopWhenStarted = true
      return
    }
    if (phase.value !== 'listening' || !session) return

    const requestGeneration = generation
    phase.value = 'processing'
    try {
      await session.stop()
    } catch (error) {
      fail(requestGeneration, stableErrorCode(error))
    }
  }

  async function cancel(): Promise<void> {
    const current = invalidateRequest()
    resetToIdle()
    await current?.cancel().catch(() => undefined)
  }

  function insertDraft(): boolean {
    if (phase.value !== 'review' || !draft.value || !options.canInsert()) return false
    options.insert(draft.value)
    resetToIdle()
    return true
  }

  function setDraft(value: string): void {
    draft.value = value
  }

  async function dispose(): Promise<void> {
    const current = invalidateRequest()
    resetToIdle()
    await current?.cancel().catch(() => undefined)
  }

  return {
    phase,
    partialText,
    draft,
    errorCode,
    pressStart,
    pressEnd,
    cancel,
    insertDraft,
    setDraft,
    dispose,
  }
}
