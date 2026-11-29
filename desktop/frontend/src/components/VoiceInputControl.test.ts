import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { __setPlatformForTests } from '../platform'
import {
  createFakePlatform,
  createFakeVoiceBridge,
  type FakeVoiceBridge,
} from '../platform/__tests__/_fakePlatform'
import VoiceInputControl from './VoiceInputControl.vue'

if (typeof (globalThis as { PointerEvent?: unknown }).PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
    }
  }
  ;(globalThis as { PointerEvent: unknown }).PointerEvent = PointerEventPolyfill
}

function mountControl(voice?: FakeVoiceBridge, canInsert = true) {
  __setPlatformForTests(createFakePlatform(voice ? { voice } : {}))
  return mount(VoiceInputControl, {
    props: {
      canStart: true,
      canInsert,
      locale: 'en-US',
    },
  })
}

async function dispatchPointer(
  element: Element,
  type: string,
  init: PointerEventInit,
): Promise<void> {
  element.dispatchEvent(new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  }))
  await flushPromises()
}

describe('VoiceInputControl', () => {
  beforeEach(() => {
    __setPlatformForTests(createFakePlatform())
  })

  afterEach(() => {
    __setPlatformForTests(null)
  })

  it('does not render a microphone without local recognition capability', async () => {
    const withoutBridge = mountControl()
    await flushPromises()
    expect(withoutBridge.find('[data-testid="voice-input-button"]').exists()).toBe(false)

    const voice = createFakeVoiceBridge({
      capabilities: vi.fn().mockResolvedValue({
        recognition: false,
        synthesis: true,
        onDeviceRecognition: false,
        recognitionLocales: [],
        synthesisVoices: [],
      }),
    })
    const unsupported = mountControl(voice)
    await flushPromises()
    expect(unsupported.find('[data-testid="voice-input-button"]').exists()).toBe(false)
  })

  it('captures the pointer while held and stops recognition on release', async () => {
    const voice = createFakeVoiceBridge()
    const wrapper = mountControl(voice)
    await flushPromises()
    const button = wrapper.get('[data-testid="voice-input-button"]')
    const element = button.element as HTMLButtonElement
    element.setPointerCapture = vi.fn()
    element.releasePointerCapture = vi.fn()
    element.hasPointerCapture = vi.fn().mockReturnValue(true)

    await dispatchPointer(element, 'pointerdown', { pointerId: 7, button: 0 })
    expect(element.setPointerCapture).toHaveBeenCalledWith(7)
    await dispatchPointer(element, 'pointerup', { pointerId: 7, button: 0 })

    const session = await vi.mocked(voice.startRecognition).mock.results[0]?.value
    expect(session?.stop).toHaveBeenCalledOnce()
    expect(element.releasePointerCapture).toHaveBeenCalledWith(7)
  })

  it('cancels a held request and discards partial text on pointer cancellation', async () => {
    const voice = createFakeVoiceBridge()
    const wrapper = mountControl(voice)
    await flushPromises()
    const button = wrapper.get('[data-testid="voice-input-button"]')
    const element = button.element as HTMLButtonElement
    element.setPointerCapture = vi.fn()
    element.releasePointerCapture = vi.fn()
    element.hasPointerCapture = vi.fn().mockReturnValue(true)

    await dispatchPointer(element, 'pointerdown', { pointerId: 2, button: 0 })
    voice.emitRecognitionEvent({ type: 'partial', text: 'do not keep' })
    await dispatchPointer(element, 'pointercancel', { pointerId: 2 })

    expect(wrapper.find('[data-testid="voice-review-panel"]').exists()).toBe(false)
    const session = await vi.mocked(voice.startRecognition).mock.results[0]?.value
    expect(session?.cancel).toHaveBeenCalledOnce()
  })

  it('keeps the final transcript editable and emits exact text on Insert', async () => {
    const voice = createFakeVoiceBridge()
    const wrapper = mountControl(voice)
    await flushPromises()
    const button = wrapper.get('[data-testid="voice-input-button"]')
    const element = button.element as HTMLButtonElement
    element.setPointerCapture = vi.fn()
    await dispatchPointer(element, 'pointerdown', { pointerId: 3, button: 0 })
    voice.emitRecognitionEvent({ type: 'final', text: 'git status' })
    await flushPromises()

    const input = wrapper.get<HTMLTextAreaElement>('[data-testid="voice-review-input"]')
    expect(input.element.value).toBe('git status')
    await input.setValue('git status --short')
    await wrapper.get('[data-testid="voice-review-insert"]').trigger('click')
    expect(wrapper.emitted('insert')?.[0]).toEqual(['git status --short'])
  })

  it('preserves the editable review when insert authority is lost', async () => {
    const voice = createFakeVoiceBridge()
    const wrapper = mountControl(voice)
    await flushPromises()
    const button = wrapper.get('[data-testid="voice-input-button"]')
    const element = button.element as HTMLButtonElement
    element.setPointerCapture = vi.fn()
    await dispatchPointer(element, 'pointerdown', { pointerId: 4, button: 0 })
    voice.emitRecognitionEvent({ type: 'final', text: 'keep this' })
    await wrapper.setProps({ canInsert: false, canStart: false })

    const insert = wrapper.get('[data-testid="voice-review-insert"]')
    expect(insert.attributes('disabled')).toBeDefined()
    expect(wrapper.get<HTMLTextAreaElement>('[data-testid="voice-review-input"]').element.value)
      .toBe('keep this')
    await insert.trigger('click')
    expect(wrapper.emitted('insert')).toBeUndefined()
  })
})
