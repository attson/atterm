import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { MessageKey } from '../i18n'
import { useI18n } from '../i18n/useI18n'
import {
  VoiceAnnouncementEngine,
  VoiceAnnouncementQueue,
  type VoiceAnnouncement,
} from '../lib/voiceAnnouncements'
import type { RemoteSession, EventBus } from '../platform/types'
import type { VoiceBridge } from '../lib/voiceTypes'
import { loadVoicePreferences, useVoiceRuntime } from './useVoiceRuntime'

export interface UseVoiceAnnouncementsOptions {
  voice: VoiceBridge
  sessions: Readonly<Ref<readonly RemoteSession[]>>
  activeSessionId: Readonly<Ref<string | null | undefined>>
  events: EventBus
}

const announcementKeys: Record<VoiceAnnouncement['state'], MessageKey> = {
  waiting_input: 'voice.announcements.waitingInput',
  completed: 'voice.announcements.completed',
  failed: 'voice.announcements.failed',
}

function boundedUtterance(value: string): string {
  return Array.from(value).slice(0, 120).join('')
}

export function useVoiceAnnouncements(options: UseVoiceAnnouncementsOptions): void {
  const { t, resolvedLocale } = useI18n()
  const runtime = useVoiceRuntime()
  const documentFocused = ref(document.hasFocus())
  const documentVisible = ref(!document.hidden)
  const synthesisAvailable = ref(false)
  const engine = new VoiceAnnouncementEngine(runtime.preferences.value)
  const queue = new VoiceAnnouncementQueue()

  let activeAnnouncement: VoiceAnnouncement | undefined
  let draining = false
  let disposed = false
  let appStateOff: (() => void) | undefined

  function context() {
    return {
      documentFocused: documentFocused.value,
      documentVisible: documentVisible.value,
      activeSessionId: options.activeSessionId.value ?? undefined,
      mutedSessionIds: runtime.mutedSessionIds.value,
    }
  }

  function refreshEngine(): void {
    engine.setPreferences({
      ...runtime.preferences.value,
      announcementsEnabled: runtime.announcementsEnabled.value && synthesisAvailable.value,
    })
  }

  function stopActiveSpeech(): void {
    if (activeAnnouncement) void options.voice.stopSpeaking().catch(() => undefined)
  }

  function clearAndStop(): void {
    queue.clear()
    void options.voice.stopSpeaking().catch(() => undefined)
  }

  function removeFocusedSession(): void {
    if (!documentFocused.value || !documentVisible.value) return
    const sessionId = options.activeSessionId.value
    if (!sessionId) return
    queue.removeSession(sessionId)
    if (activeAnnouncement?.sessionId === sessionId) stopActiveSpeech()
  }

  async function drain(): Promise<void> {
    if (draining || disposed) return
    draining = true
    try {
      while (!disposed && runtime.announcementsEnabled.value && synthesisAvailable.value) {
        const next = queue.shift()
        if (!next) return
        activeAnnouncement = next
        const preferences = runtime.preferences.value
        try {
          await options.voice.speak({
            id: next.id,
            text: boundedUtterance(t(announcementKeys[next.state], { session: next.label })),
            locale: preferences.synthesisLocale || (resolvedLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US'),
            ...(preferences.synthesisVoiceId ? { voiceId: preferences.synthesisVoiceId } : {}),
            rate: preferences.synthesisRate,
          })
        } catch {
          // Stable native errors only control queue progression; utterance text is never logged.
        } finally {
          activeAnnouncement = undefined
        }
      }
    } finally {
      draining = false
    }
  }

  function updateSessions(): void {
    refreshEngine()
    const announcements = engine.update(options.sessions.value, context())
    for (const announcement of announcements) queue.enqueue(announcement)
    void drain()
  }

  function onVisibilityChange(): void {
    documentVisible.value = !document.hidden
    if (documentVisible.value) documentFocused.value = document.hasFocus()
    removeFocusedSession()
    updateSessions()
  }

  function onFocus(): void {
    documentFocused.value = true
    removeFocusedSession()
    updateSessions()
  }

  function onBlur(): void {
    documentFocused.value = false
    updateSessions()
  }

  watch(options.sessions, updateSessions, { deep: true, immediate: true })
  watch(runtime.preferences, updateSessions, { deep: true })
  watch(runtime.announcementsEnabled, (enabled) => {
    refreshEngine()
    if (!enabled) clearAndStop()
    updateSessions()
  })
  watch(runtime.mutedSessionIds, (muted) => {
    for (const sessionId of muted) queue.removeSession(sessionId)
    if (activeAnnouncement && muted.has(activeAnnouncement.sessionId)) stopActiveSpeech()
    updateSessions()
  })
  watch(options.activeSessionId, () => {
    removeFocusedSession()
    updateSessions()
  })
  watch(runtime.voiceInputStartSequence, clearAndStop)

  onMounted(async () => {
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    appStateOff = options.events.on('app:state', (data) => {
      const active = (data as { isActive?: boolean })?.isActive
      if (typeof active !== 'boolean') return
      documentVisible.value = active
      documentFocused.value = active
      if (active) removeFocusedSession()
      updateSessions()
    })

    const [, capabilities] = await Promise.all([
      loadVoicePreferences(options.voice),
      options.voice.capabilities().catch(() => null),
    ])
    if (disposed) return
    synthesisAvailable.value = capabilities?.synthesis === true
    updateSessions()
  })

  onBeforeUnmount(() => {
    disposed = true
    queue.clear()
    stopActiveSpeech()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', onBlur)
    appStateOff?.()
  })
}
