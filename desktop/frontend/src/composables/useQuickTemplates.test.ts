import { computed, effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import { useQuickTemplates } from './useQuickTemplates'

describe('useQuickTemplates', () => {
  it('waits past paste-burst suppression before submitting a quick template', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const state = useQuickTemplates({
        send,
        confirmRequired: computed(() => false),
        focused: () => true,
        templatesBridge: {
          load: vi.fn().mockResolvedValue([]),
          save: vi.fn(),
          clear: vi.fn(),
          loadHidden: vi.fn().mockResolvedValue(false),
          saveHidden: vi.fn(),
        },
      })

      state.sendTemplate({ id: 'continue', label: 'continue', text: 'continue' })

      expect(send.mock.calls).toEqual([['continue']])
      vi.advanceTimersByTime(120)
      expect(send.mock.calls).toEqual([['continue']])
      vi.advanceTimersByTime(30)
      expect(send.mock.calls).toEqual([['continue'], ['\r']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('serializes quick templates so their text and Enter do not interleave', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const state = useQuickTemplates({
        send,
        confirmRequired: computed(() => false),
        focused: () => true,
        templatesBridge: {
          load: vi.fn().mockResolvedValue([]),
          save: vi.fn(),
          clear: vi.fn(),
          loadHidden: vi.fn().mockResolvedValue(false),
          saveHidden: vi.fn(),
        },
      })

      state.sendTemplate({ id: 'one', label: 'one', text: 'one' })
      state.sendTemplate({ id: 'two', label: 'two', text: 'two' })

      expect(send.mock.calls).toEqual([['one']])
      vi.advanceTimersByTime(150)
      expect(send.mock.calls).toEqual([['one'], ['\r'], ['two']])
      vi.advanceTimersByTime(150)
      expect(send.mock.calls).toEqual([['one'], ['\r'], ['two'], ['\r']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels pending quick-template input when its scope is disposed', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const scope = effectScope()
      const state = scope.run(() => useQuickTemplates({
        send,
        confirmRequired: computed(() => false),
        focused: () => true,
        templatesBridge: {
          load: vi.fn().mockResolvedValue([]),
          save: vi.fn(),
          clear: vi.fn(),
          loadHidden: vi.fn().mockResolvedValue(false),
          saveHidden: vi.fn(),
        },
      }))!

      state.sendTemplate({ id: 'one', label: 'one', text: 'one' })
      state.sendTemplate({ id: 'two', label: 'two', text: 'two' })
      scope.stop()
      vi.runAllTimers()

      expect(send.mock.calls).toEqual([['one']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a queued quick template that becomes shadowed before it starts', () => {
    vi.useFakeTimers()
    try {
      const blockedIDs = ref<ReadonlySet<string>>(new Set())
      const send = vi.fn()
      const state = useQuickTemplates({
        send,
        confirmRequired: computed(() => false),
        focused: () => true,
        templatesBridge: {
          load: vi.fn().mockResolvedValue([]),
          save: vi.fn(),
          clear: vi.fn(),
          loadHidden: vi.fn().mockResolvedValue(false),
          saveHidden: vi.fn(),
        },
        isEnabled: (template) => !blockedIDs.value.has(template.id),
      })

      state.sendTemplate({ id: 'one', label: 'one', text: 'one' })
      state.sendTemplate({ id: 'duplicate', label: 'Quick copy', text: 'danger' })
      blockedIDs.value = new Set(['duplicate'])
      vi.runAllTimers()

      expect(send.mock.calls).toEqual([['one'], ['\r']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides and blocks a quick template shadowed by a snippet id', async () => {
    const blockedIDs = ref<ReadonlySet<string>>(new Set(['duplicate']))
    const send = vi.fn()
    const state = useQuickTemplates({
      send,
      confirmRequired: computed(() => false),
      focused: () => true,
      templatesBridge: {
        load: vi.fn().mockResolvedValue([
          { id: 'duplicate', label: 'Quick copy', text: 'danger', hotkey: 'Alt+1' },
          { id: 'safe', label: 'Safe', text: 'safe' },
        ]),
        save: vi.fn(),
        clear: vi.fn(),
        loadHidden: vi.fn().mockResolvedValue(false),
        saveHidden: vi.fn(),
      },
      isEnabled: (template) => !blockedIDs.value.has(template.id),
    })

    await state.reload()

    expect(state.templates.value.map((template) => template.id)).toEqual(['safe'])
    state.requestTemplateSend({ id: 'duplicate', label: 'Quick copy', text: 'danger', hotkey: 'Alt+1' })
    state.onTemplateHotkey(new KeyboardEvent('keydown', { key: '1', altKey: true }))
    expect(send).not.toHaveBeenCalled()
  })
})
