import { describe, expect, it } from 'vitest'
import type { RemoteSession } from '../platform/types'
import {
  DEFAULT_VOICE_PREFERENCES,
  type VoicePreferences,
} from './voiceTypes'
import {
  VoiceAnnouncementEngine,
  VoiceAnnouncementQueue,
  type VoiceAnnouncementContext,
} from './voiceAnnouncements'

const DEFAULTS_ON: VoicePreferences = {
  ...DEFAULT_VOICE_PREFERENCES,
  announcementsEnabled: true,
}

const background: VoiceAnnouncementContext = {
  documentFocused: false,
  documentVisible: false,
  activeSessionId: undefined,
  mutedSessionIds: new Set(),
}

function ai(
  sessionId: string,
  state: NonNullable<RemoteSession['task_state']>,
  overrides: Partial<RemoteSession> = {},
): RemoteSession {
  return {
    session_id: sessionId,
    host_id: 'host-1',
    host: 'mac',
    user: 'you',
    title: 'codex',
    current_command: 'codex',
    cols: 80,
    rows: 24,
    type: 'ai',
    task_state: state,
    ...overrides,
  }
}

describe('VoiceAnnouncementEngine', () => {
  it('uses the first sighting of each session only as a silent baseline', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)

    expect(engine.update([ai('s1', 'waiting_input')], background)).toEqual([])
    expect(engine.update([
      ai('s1', 'waiting_input'),
      ai('s2', 'completed', { command_ended_at: 10 }),
    ], background)).toEqual([])
  })

  it('announces only eligible AI state edges', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([
      ai('waiting', 'running'),
      ai('completed', 'running'),
      ai('failed', 'running'),
      ai('shell', 'running', { type: 'shell' }),
    ], background)

    expect(engine.update([
      ai('waiting', 'waiting_input', { attention_at: 9 }),
      ai('completed', 'completed', { command_ended_at: 10 }),
      ai('failed', 'failed', { command_ended_at: 11 }),
      ai('shell', 'waiting_input', { type: 'shell', attention_at: 12 }),
    ], background)).toEqual([
      { id: 'waiting:waiting_input:9', sessionId: 'waiting', state: 'waiting_input', label: 'codex' },
      { id: 'completed:completed:10', sessionId: 'completed', state: 'completed', label: 'codex' },
      { id: 'failed:failed:11', sessionId: 'failed', state: 'failed', label: 'codex' },
    ])
  })

  it('honors the selected trigger switches while continuing to refresh baselines', () => {
    const engine = new VoiceAnnouncementEngine({
      ...DEFAULTS_ON,
      announceWaitingInput: false,
      announceCompleted: false,
      announceFailed: true,
    })
    engine.update([
      ai('waiting', 'running'),
      ai('completed', 'running'),
      ai('failed', 'running'),
    ], background)

    expect(engine.update([
      ai('waiting', 'waiting_input', { attention_at: 1 }),
      ai('completed', 'completed', { command_ended_at: 2 }),
      ai('failed', 'failed', { command_ended_at: 3 }),
    ], background)).toEqual([
      { id: 'failed:failed:3', sessionId: 'failed', state: 'failed', label: 'codex' },
    ])
  })

  it('deduplicates timestamped events but allows later events for the same state', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([ai('s1', 'running')], background)
    expect(engine.update([ai('s1', 'waiting_input', { attention_at: 9 })], background)).toHaveLength(1)
    engine.update([ai('s1', 'running', { attention_at: 9 })], background)
    expect(engine.update([ai('s1', 'waiting_input', { attention_at: 9 })], background)).toEqual([])
    engine.update([ai('s1', 'running', { attention_at: 9 })], background)
    expect(engine.update([ai('s1', 'waiting_input', { attention_at: 10 })], background)).toEqual([
      { id: 's1:waiting_input:10', sessionId: 's1', state: 'waiting_input', label: 'codex' },
    ])
  })

  it('uses in-memory edges for legacy sessions without event timestamps', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([ai('s1', 'running')], background)

    expect(engine.update([ai('s1', 'completed')], background)).toEqual([
      { id: 's1:completed:legacy:1', sessionId: 's1', state: 'completed', label: 'codex' },
    ])
    engine.update([ai('s1', 'running')], background)
    expect(engine.update([ai('s1', 'completed')], background)).toEqual([
      { id: 's1:completed:legacy:2', sessionId: 's1', state: 'completed', label: 'codex' },
    ])
  })

  it('suppresses muted and focused sessions without replaying their old edge later', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([ai('focused', 'running'), ai('muted', 'running')], background)

    const focused: VoiceAnnouncementContext = {
      documentFocused: true,
      documentVisible: true,
      activeSessionId: 'focused',
      mutedSessionIds: new Set(['muted']),
    }
    expect(engine.update([
      ai('focused', 'waiting_input', { attention_at: 1 }),
      ai('muted', 'waiting_input', { attention_at: 2 }),
    ], focused)).toEqual([])

    expect(engine.update([
      ai('focused', 'waiting_input', { attention_at: 1 }),
      ai('muted', 'waiting_input', { attention_at: 2 }),
    ], background)).toEqual([])
  })

  it('remembers a timestamped event even when focus suppresses its first edge', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([ai('s1', 'running')], background)
    const focused: VoiceAnnouncementContext = {
      documentFocused: true,
      documentVisible: true,
      activeSessionId: 's1',
      mutedSessionIds: new Set(),
    }

    expect(engine.update([
      ai('s1', 'waiting_input', { attention_at: 8 }),
    ], focused)).toEqual([])
    engine.update([ai('s1', 'running', { attention_at: 8 })], background)
    expect(engine.update([
      ai('s1', 'waiting_input', { attention_at: 8 }),
    ], background)).toEqual([])
  })

  it('allows an inactive pane while the document is focused', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    engine.update([ai('s1', 'running')], background)

    expect(engine.update([ai('s1', 'waiting_input', { attention_at: 4 })], {
      ...background,
      documentFocused: true,
      documentVisible: true,
      activeSessionId: 'another-session',
    })).toHaveLength(1)
  })

  it('bounds the resolved sidebar label before returning an announcement', () => {
    const engine = new VoiceAnnouncementEngine(DEFAULTS_ON)
    const title = 'x'.repeat(120)
    engine.update([ai('s1', 'running', { title })], background)

    const [announcement] = engine.update([
      ai('s1', 'waiting_input', { title, attention_at: 1 }),
    ], background)
    expect(announcement?.label).toBe('x'.repeat(80))
  })
})

describe('VoiceAnnouncementQueue', () => {
  it('keeps FIFO order across sessions while replacing a queued item for one session', () => {
    const queue = new VoiceAnnouncementQueue()
    queue.enqueue({ id: 'a:waiting:1', sessionId: 'a', state: 'waiting_input', label: 'A' })
    queue.enqueue({ id: 'b:waiting:1', sessionId: 'b', state: 'waiting_input', label: 'B' })
    queue.enqueue({ id: 'a:failed:2', sessionId: 'a', state: 'failed', label: 'A' })

    expect(queue.shift()?.id).toBe('a:failed:2')
    expect(queue.shift()?.id).toBe('b:waiting:1')
    expect(queue.shift()).toBeUndefined()
  })

  it('removes one session or clears every queued announcement', () => {
    const queue = new VoiceAnnouncementQueue()
    queue.enqueue({ id: 'a:waiting:1', sessionId: 'a', state: 'waiting_input', label: 'A' })
    queue.enqueue({ id: 'b:waiting:1', sessionId: 'b', state: 'waiting_input', label: 'B' })
    queue.removeSession('a')
    expect(queue.shift()?.sessionId).toBe('b')

    queue.enqueue({ id: 'c:waiting:1', sessionId: 'c', state: 'waiting_input', label: 'C' })
    queue.clear()
    expect(queue.shift()).toBeUndefined()
  })
})
