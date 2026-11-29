import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VOICE_PREFERENCES,
  normalizeVoicePreferences,
} from './voiceTypes'

describe('normalizeVoicePreferences', () => {
  it('defaults announcements off and clamps an excessive synthesis rate', () => {
    expect(normalizeVoicePreferences({ synthesisRate: 99 })).toEqual({
      ...DEFAULT_VOICE_PREFERENCES,
      synthesisRate: 2,
    })
  })

  it('keeps valid explicit trigger switches', () => {
    expect(normalizeVoicePreferences({
      announcementsEnabled: true,
      announceWaitingInput: false,
      announceCompleted: false,
      announceFailed: false,
      onlyWhenUnfocused: false,
    })).toMatchObject({
      announcementsEnabled: true,
      announceWaitingInput: false,
      announceCompleted: false,
      announceFailed: false,
      onlyWhenUnfocused: false,
    })
  })

  it('trims and bounds locale and voice identifiers', () => {
    const longIdentifier = `  ${'x'.repeat(140)}  `

    expect(normalizeVoicePreferences({
      recognitionLocale: '  zh-CN  ',
      synthesisLocale: longIdentifier,
      synthesisVoiceId: longIdentifier,
    })).toMatchObject({
      recognitionLocale: 'zh-CN',
      synthesisLocale: 'x'.repeat(128),
      synthesisVoiceId: 'x'.repeat(128),
    })
  })
})
