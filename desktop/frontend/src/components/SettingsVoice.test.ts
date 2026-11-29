import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { __setPlatformForTests } from '../platform'
import { createFakePlatform, createFakeVoiceBridge } from '../platform/__tests__/_fakePlatform'
import { __resetVoiceRuntimeForTests } from '../composables/useVoiceRuntime'
import SettingsVoice from './SettingsVoice.vue'

beforeEach(() => {
  __resetVoiceRuntimeForTests()
})

afterEach(() => {
  __setPlatformForTests(null)
  __resetVoiceRuntimeForTests()
})

describe('SettingsVoice', () => {
  it('loads normalized device-local defaults and saves explicit changes', async () => {
    const voice = createFakeVoiceBridge({
      loadPreferences: vi.fn().mockResolvedValue({ synthesisRate: 99 }),
    })
    __setPlatformForTests(createFakePlatform({ voice }))
    const wrapper = mount(SettingsVoice)
    await flushPromises()

    expect(wrapper.get<HTMLInputElement>('[data-testid="voice-enabled"]').element.checked).toBe(false)
    expect(wrapper.get<HTMLInputElement>('[data-testid="voice-rate"]').element.value).toBe('2')
    await wrapper.get('[data-testid="voice-enabled"]').setValue(true)
    await flushPromises()
    expect(voice.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
      announcementsEnabled: true,
      synthesisRate: 2,
    }))
  })

  it('uses the selected local voice settings for Test Voice', async () => {
    const voice = createFakeVoiceBridge()
    __setPlatformForTests(createFakePlatform({ voice }))
    const wrapper = mount(SettingsVoice)
    await flushPromises()
    await wrapper.get('[data-testid="voice-test"]').trigger('click')
    await flushPromises()

    expect(voice.speak).toHaveBeenCalledWith(expect.objectContaining({
      id: 'settings-test',
      rate: 1,
    }))
    expect(voice.stopSpeaking).toHaveBeenCalledOnce()
    expect(vi.mocked(voice.stopSpeaking).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(voice.speak).mock.invocationCallOrder[0]!,
    )
  })

  it('disables Test Voice when synthesis is unavailable', async () => {
    const voice = createFakeVoiceBridge({
      capabilities: vi.fn().mockResolvedValue({
        recognition: true,
        synthesis: false,
        onDeviceRecognition: true,
        recognitionLocales: ['en-US'],
        synthesisVoices: [],
      }),
    })
    __setPlatformForTests(createFakePlatform({ voice }))
    const wrapper = mount(SettingsVoice)
    await flushPromises()
    expect(wrapper.get<HTMLButtonElement>('[data-testid="voice-test"]').element.disabled).toBe(true)
  })
})
