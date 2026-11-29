import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { RemoteSession } from '../platform/types'
import { createFakeVoiceBridge, fakeEventBus } from '../platform/__tests__/_fakePlatform'
import {
  __resetVoiceRuntimeForTests,
  notifyVoiceInputStarted,
  setRuntimeAnnouncementsEnabled,
} from './useVoiceRuntime'
import { useVoiceAnnouncements } from './useVoiceAnnouncements'

type Deferred = {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
}

function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function ai(id: string, state: NonNullable<RemoteSession['task_state']>, timestamp = 0): RemoteSession {
  return {
    session_id: id,
    host_id: 'h',
    host: 'mac',
    user: 'you',
    title: id,
    current_command: 'codex',
    cols: 80,
    rows: 24,
    type: 'ai',
    task_state: state,
    ...(state === 'waiting_input' ? { attention_at: timestamp } : { command_ended_at: timestamp }),
  }
}

function setup(initial: RemoteSession[]) {
  const sessions = ref<RemoteSession[]>(initial)
  const activeSessionId = ref<string | null>(null)
  const pending: Deferred[] = []
  const voice = createFakeVoiceBridge({
    loadPreferences: vi.fn().mockResolvedValue({
      announcementsEnabled: true,
      announceWaitingInput: true,
      announceCompleted: true,
      announceFailed: true,
      onlyWhenUnfocused: true,
      recognitionLocale: '',
      synthesisLocale: 'en-US',
      synthesisVoiceId: '',
      synthesisRate: 1,
    }),
    speak: vi.fn(() => {
      const call = deferred()
      pending.push(call)
      return call.promise
    }),
  })
  const events = fakeEventBus()
  const Harness = defineComponent({
    setup() {
      useVoiceAnnouncements({ voice, sessions, activeSessionId, events })
      return () => h('div')
    },
  })
  const wrapper = mount(Harness)
  return { sessions, activeSessionId, pending, voice, events, wrapper }
}

beforeEach(() => {
  __resetVoiceRuntimeForTests()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

afterEach(() => {
  vi.restoreAllMocks()
  __resetVoiceRuntimeForTests()
})

describe('useVoiceAnnouncements', () => {
  it('waits for each utterance to finish and preserves FIFO order across sessions', async () => {
    const ctx = setup([ai('a', 'running'), ai('b', 'running')])
    await flushPromises()
    ctx.sessions.value = [ai('a', 'waiting_input', 1), ai('b', 'completed', 2)]
    await nextTick()
    await flushPromises()

    expect(ctx.voice.speak).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ctx.voice.speak).mock.calls[0]?.[0].id).toBe('a:waiting_input:1')
    ctx.pending[0]?.resolve()
    await flushPromises()
    expect(vi.mocked(ctx.voice.speak).mock.calls[1]?.[0].id).toBe('b:completed:2')
    ctx.wrapper.unmount()
  })

  it('replaces a queued announcement for the same session with its newer state', async () => {
    const ctx = setup([ai('active', 'running'), ai('queued', 'running')])
    await flushPromises()
    ctx.sessions.value = [ai('active', 'waiting_input', 1), ai('queued', 'waiting_input', 2)]
    await flushPromises()
    ctx.sessions.value = [ai('active', 'waiting_input', 1), ai('queued', 'running')]
    await flushPromises()
    ctx.sessions.value = [ai('active', 'waiting_input', 1), ai('queued', 'failed', 3)]
    await flushPromises()

    ctx.pending[0]?.resolve()
    await flushPromises()
    expect(vi.mocked(ctx.voice.speak).mock.calls[1]?.[0].id).toBe('queued:failed:3')
    ctx.wrapper.unmount()
  })

  it('advances to the next queued item when synthesis fails', async () => {
    const voice = createFakeVoiceBridge({
      loadPreferences: vi.fn().mockResolvedValue({
        announcementsEnabled: true,
        announceWaitingInput: true,
        announceCompleted: true,
        announceFailed: true,
        onlyWhenUnfocused: false,
        recognitionLocale: '', synthesisLocale: '', synthesisVoiceId: '', synthesisRate: 1,
      }),
      speak: vi.fn()
        .mockRejectedValueOnce(new Error('interrupted'))
        .mockResolvedValueOnce(undefined),
    })
    const sessions = ref([ai('a', 'running'), ai('b', 'running')])
    const Harness = defineComponent({
      setup() {
        useVoiceAnnouncements({ voice, sessions, activeSessionId: ref(null), events: fakeEventBus() })
        return () => h('div')
      },
    })
    const wrapper = mount(Harness)
    await flushPromises()
    sessions.value = [ai('a', 'waiting_input', 1), ai('b', 'failed', 2)]
    await flushPromises()
    expect(voice.speak).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('clears queued speech and stops the active utterance when globally disabled', async () => {
    const ctx = setup([ai('a', 'running'), ai('b', 'running')])
    await flushPromises()
    ctx.sessions.value = [ai('a', 'waiting_input', 1), ai('b', 'waiting_input', 2)]
    await flushPromises()

    setRuntimeAnnouncementsEnabled(false)
    await flushPromises()
    expect(ctx.voice.stopSpeaking).toHaveBeenCalledOnce()
    ctx.pending[0]?.reject(new Error('interrupted'))
    await flushPromises()
    expect(ctx.voice.speak).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })

  it('removes focused-session work and stops voice output when microphone input starts', async () => {
    const ctx = setup([ai('a', 'running'), ai('b', 'running')])
    await flushPromises()
    ctx.sessions.value = [ai('a', 'waiting_input', 1), ai('b', 'waiting_input', 2)]
    await flushPromises()

    ctx.activeSessionId.value = 'b'
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    ctx.pending[0]?.resolve()
    await flushPromises()
    expect(ctx.voice.speak).toHaveBeenCalledTimes(1)

    notifyVoiceInputStarted()
    await flushPromises()
    expect(ctx.voice.stopSpeaking).toHaveBeenCalled()
    ctx.wrapper.unmount()
  })
})
