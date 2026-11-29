import type { RemoteSession } from '../platform/types'
import { titleOrCommand } from './sessionLabel'
import {
  normalizeVoicePreferences,
  type VoicePreferences,
} from './voiceTypes'

export type VoiceAnnouncementState = 'waiting_input' | 'completed' | 'failed'

export interface VoiceAnnouncement {
  id: string
  sessionId: string
  state: VoiceAnnouncementState
  label: string
}

export interface VoiceAnnouncementContext {
  documentFocused: boolean
  documentVisible: boolean
  activeSessionId?: string
  mutedSessionIds: ReadonlySet<string>
}

interface VoiceSessionSnapshot {
  state: RemoteSession['task_state']
}

const MAX_DEDUPE_KEYS = 512
const MAX_LABEL_LENGTH = 80

export class VoiceAnnouncementEngine {
  private preferences: VoicePreferences
  private readonly previous = new Map<string, VoiceSessionSnapshot>()
  private readonly dedupeKeys = new Set<string>()
  private readonly dedupeOrder: string[] = []
  private legacySequence = 0

  constructor(preferences: VoicePreferences) {
    this.preferences = normalizeVoicePreferences(preferences)
  }

  setPreferences(preferences: VoicePreferences): void {
    this.preferences = normalizeVoicePreferences(preferences)
  }

  update(
    sessions: readonly RemoteSession[],
    context: VoiceAnnouncementContext,
  ): VoiceAnnouncement[] {
    const announcements: VoiceAnnouncement[] = []
    const currentSessionIds = new Set<string>()

    for (const session of sessions) {
      currentSessionIds.add(session.session_id)
      const prior = this.previous.get(session.session_id)
      this.previous.set(session.session_id, { state: session.task_state })
      if (!prior) continue

      const state = this.announcementEdge(prior.state, session.task_state)
      if (!state) continue
      const timestamp = state === 'waiting_input'
        ? session.attention_at
        : session.command_ended_at
      const timestampedKey = typeof timestamp === 'number' && timestamp > 0
        ? `${session.session_id}:${state}:${timestamp}`
        : undefined
      if (timestampedKey && !this.rememberDedupeKey(timestampedKey)) continue

      if (!this.isEnabledForState(state)) continue
      if (!this.preferences.announcementsEnabled || session.type !== 'ai') continue
      if (context.mutedSessionIds.has(session.session_id)) continue
      if (this.isFocusedSession(session.session_id, context)) continue

      const id = timestampedKey ?? `${session.session_id}:${state}:legacy:${++this.legacySequence}`
      announcements.push({
        id,
        sessionId: session.session_id,
        state,
        label: Array.from(titleOrCommand(session)).slice(0, MAX_LABEL_LENGTH).join(''),
      })
    }

    for (const sessionId of this.previous.keys()) {
      if (!currentSessionIds.has(sessionId)) this.previous.delete(sessionId)
    }

    return announcements
  }

  private announcementEdge(
    previous: RemoteSession['task_state'],
    current: RemoteSession['task_state'],
  ): VoiceAnnouncementState | undefined {
    if (current === 'waiting_input' && previous !== 'waiting_input') return current
    if (previous === 'running' && current === 'completed') return current
    if (previous === 'running' && current === 'failed') return current
    return undefined
  }

  private isEnabledForState(state: VoiceAnnouncementState): boolean {
    switch (state) {
      case 'waiting_input': return this.preferences.announceWaitingInput
      case 'completed': return this.preferences.announceCompleted
      case 'failed': return this.preferences.announceFailed
    }
  }

  private isFocusedSession(
    sessionId: string,
    context: VoiceAnnouncementContext,
  ): boolean {
    return this.preferences.onlyWhenUnfocused
      && context.documentFocused
      && context.documentVisible
      && context.activeSessionId === sessionId
  }

  private rememberDedupeKey(key: string): boolean {
    if (this.dedupeKeys.has(key)) return false
    this.dedupeKeys.add(key)
    this.dedupeOrder.push(key)
    if (this.dedupeOrder.length > MAX_DEDUPE_KEYS) {
      const oldest = this.dedupeOrder.shift()
      if (oldest) this.dedupeKeys.delete(oldest)
    }
    return true
  }
}

export class VoiceAnnouncementQueue {
  private readonly items: VoiceAnnouncement[] = []

  enqueue(announcement: VoiceAnnouncement): void {
    const existingIndex = this.items.findIndex(
      (item) => item.sessionId === announcement.sessionId,
    )
    if (existingIndex >= 0) {
      this.items[existingIndex] = announcement
      return
    }
    this.items.push(announcement)
  }

  shift(): VoiceAnnouncement | undefined {
    return this.items.shift()
  }

  removeSession(sessionId: string): void {
    const index = this.items.findIndex((item) => item.sessionId === sessionId)
    if (index >= 0) this.items.splice(index, 1)
  }

  clear(): void {
    this.items.splice(0)
  }
}
