import { describe, expect, it, vi } from 'vitest'
import type {
  VoiceBridge,
  VoiceRecognitionEvent,
  VoiceRecognitionSession,
} from '../lib/voiceTypes'
import { DEFAULT_VOICE_PREFERENCES } from '../lib/voiceTypes'
import { useVoiceInput } from './useVoiceInput'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(start?: VoiceBridge['startRecognition']) {
  let emit: ((event: VoiceRecognitionEvent) => void) | undefined
  const session: VoiceRecognitionSession = {
    stop: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
  }
  const bridge: VoiceBridge = {
    capabilities: vi.fn().mockResolvedValue({
      recognition: true,
      synthesis: true,
      onDeviceRecognition: true,
      recognitionLocales: ['en-US'],
      synthesisVoices: [],
    }),
    loadPreferences: vi.fn().mockResolvedValue({ ...DEFAULT_VOICE_PREFERENCES }),
    savePreferences: vi.fn().mockResolvedValue(undefined),
    startRecognition: start ?? vi.fn(async (_options, onEvent) => {
      emit = onEvent
      return session
    }),
    speak: vi.fn().mockResolvedValue(undefined),
    stopSpeaking: vi.fn().mockResolvedValue(undefined),
  }
  const insert = vi.fn()
  let canStart = true
  let canInsert = true
  const input = useVoiceInput({
    voice: bridge,
    locale: () => 'en-US',
    canStart: () => canStart,
    canInsert: () => canInsert,
    insert,
  })
  return {
    bridge,
    session,
    insert,
    input,
    emit: (event: VoiceRecognitionEvent) => emit?.(event),
    setCanStart: (value: boolean) => { canStart = value },
    setCanInsert: (value: boolean) => { canInsert = value },
  }
}

describe('useVoiceInput', () => {
  it('latches release while permission and native startup are pending', async () => {
    const pending = deferred<VoiceRecognitionSession>()
    let emit: ((event: VoiceRecognitionEvent) => void) | undefined
    const start = vi.fn((_options, onEvent) => {
      emit = onEvent
      return pending.promise
    }) as VoiceBridge['startRecognition']
    const { input, session } = setup(start)

    const started = input.pressStart()
    expect(input.phase.value).toBe('requesting_permission')
    await input.pressEnd()
    expect(session.stop).not.toHaveBeenCalled()

    pending.resolve(session)
    await started
    expect(session.stop).toHaveBeenCalledOnce()
    expect(input.phase.value).toBe('processing')
    emit?.({ type: 'ended' })
    expect(input.phase.value).toBe('idle')
  })

  it('shows partial and final text, then inserts the exact edited draft', async () => {
    const { input, emit, insert } = setup()
    await input.pressStart()
    expect(input.phase.value).toBe('listening')

    emit({ type: 'partial', text: 'git sta' })
    expect(input.partialText.value).toBe('git sta')
    emit({ type: 'final', text: 'git status' })
    expect(input.phase.value).toBe('review')
    expect(input.draft.value).toBe('git status')

    input.setDraft('git status --short')
    expect(input.insertDraft()).toBe(true)
    expect(insert).toHaveBeenCalledWith('git status --short')
    expect(insert.mock.calls[0]?.[0]).not.toContain('\n')
    expect(insert.mock.calls[0]?.[0]).not.toContain('\r')
    expect(input.phase.value).toBe('idle')
  })

  it('surfaces stable no-speech errors without a transcript', async () => {
    const { input, emit } = setup()
    await input.pressStart()
    emit({ type: 'error', code: 'no-speech' })

    expect(input.phase.value).toBe('error')
    expect(input.errorCode.value).toBe('no-speech')
    expect(input.partialText.value).toBe('')
    expect(input.draft.value).toBe('')
  })

  it('cancels recognition, discards partial text, and ignores late events', async () => {
    const { input, emit, session } = setup()
    await input.pressStart()
    emit({ type: 'partial', text: 'stale words' })

    await input.cancel()
    expect(session.cancel).toHaveBeenCalledOnce()
    expect(input.phase.value).toBe('idle')
    expect(input.partialText.value).toBe('')
    emit({ type: 'final', text: 'must be ignored' })
    expect(input.phase.value).toBe('idle')
    expect(input.draft.value).toBe('')
  })

  it('ignores callbacks from an older request after a new request starts', async () => {
    const handlers: Array<(event: VoiceRecognitionEvent) => void> = []
    const sessions = [0, 1].map(() => ({
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
    }))
    const start = vi.fn(async (_options, onEvent) => {
      handlers.push(onEvent)
      return sessions[handlers.length - 1]!
    }) as VoiceBridge['startRecognition']
    const { input } = setup(start)
    await input.pressStart()
    await input.cancel()
    await input.pressStart()

    handlers[0]?.({ type: 'final', text: 'old' })
    expect(input.phase.value).toBe('listening')
    handlers[1]?.({ type: 'final', text: 'new' })
    expect(input.draft.value).toBe('new')
  })

  it('preserves a review draft when insert authority is lost', async () => {
    const { input, emit, insert, setCanInsert } = setup()
    await input.pressStart()
    emit({ type: 'final', text: 'keep me' })
    setCanInsert(false)

    expect(input.insertDraft()).toBe(false)
    expect(insert).not.toHaveBeenCalled()
    expect(input.phase.value).toBe('review')
    expect(input.draft.value).toBe('keep me')
  })

  it('does not request recognition when start authority is absent', async () => {
    const { input, bridge, setCanStart } = setup()
    setCanStart(false)

    await input.pressStart()
    expect(bridge.startRecognition).not.toHaveBeenCalled()
    expect(input.phase.value).toBe('idle')
  })

  it('invalidates callbacks before dispose awaits native cancellation', async () => {
    const cancellation = deferred<void>()
    const { input, emit, session } = setup()
    vi.mocked(session.cancel).mockReturnValueOnce(cancellation.promise)
    await input.pressStart()

    const disposing = input.dispose()
    emit({ type: 'final', text: 'late' })
    expect(input.phase.value).toBe('idle')
    expect(input.draft.value).toBe('')
    cancellation.resolve()
    await disposing
  })
})
