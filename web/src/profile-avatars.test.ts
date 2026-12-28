// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PROFILE_AVATARS_KEY,
  PROFILE_EMOJI_PRESETS,
  PROFILE_ICON_NAMES,
  deleteProfileAvatar,
  firstEmojiGrapheme,
  firstProfileLetter,
  getProfileAvatar,
  normalizeProfileAvatar,
  renameProfileAvatar,
  savedProfileAvatars,
  serializeMirroredProfileAvatars,
  setProfileAvatar,
} from './profile-avatars'
import { applyMirroredSettings, collectMirroredSettings } from './settings-sync'

describe('profile avatars', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('extracts the first grapheme uppercased for default profile titles', () => {
    expect(firstProfileLetter('default')).toBe('D')
    expect(firstProfileLetter('  work bot')).toBe('W')
    expect(firstProfileLetter('')).toBe('?')
  })

  it('validates icon, emoji, and image avatars and rejects invalid payloads', () => {
    expect(PROFILE_ICON_NAMES.length).toBeGreaterThanOrEqual(12)
    expect(PROFILE_EMOJI_PRESETS.length).toBeGreaterThanOrEqual(12)
    expect(normalizeProfileAvatar({ kind: 'icon', value: 'rocket' })).toEqual({ kind: 'icon', value: 'rocket' })
    expect(normalizeProfileAvatar({ kind: 'icon', value: 'not-an-icon' })).toBeNull()
    expect(normalizeProfileAvatar({ kind: 'emoji', value: `${PROFILE_EMOJI_PRESETS[0]} extra` })).toEqual({
      kind: 'emoji',
      value: PROFILE_EMOJI_PRESETS[0],
    })
    expect(firstEmojiGrapheme('   ')).toBe('')
    const okImg = 'data:image/png;base64,iVBORw0KGgo='
    expect(normalizeProfileAvatar({ kind: 'image', value: okImg })).toEqual({ kind: 'image', value: okImg })
    expect(normalizeProfileAvatar({ kind: 'image', value: 'data:image/svg+xml;base64,PHN2Zz4=' })).toBeNull()
    expect(normalizeProfileAvatar({ kind: 'image', value: 'https://example.com/a.png' })).toBeNull()
  })

  it('persists, renames, resets to default letter, and deletes per-profile avatars', () => {
    expect(getProfileAvatar('default')).toBeNull()
    setProfileAvatar('default', { kind: 'icon', value: 'brain' })
    setProfileAvatar('work', { kind: 'emoji', value: PROFILE_EMOJI_PRESETS[1] })
    expect(getProfileAvatar('default')).toEqual({ kind: 'icon', value: 'brain' })
    expect(getProfileAvatar('work')).toEqual({ kind: 'emoji', value: PROFILE_EMOJI_PRESETS[1] })

    renameProfileAvatar('work', 'office')
    expect(getProfileAvatar('work')).toBeNull()
    expect(getProfileAvatar('office')).toEqual({ kind: 'emoji', value: PROFILE_EMOJI_PRESETS[1] })

    setProfileAvatar('default', null)
    expect(getProfileAvatar('default')).toBeNull()

    deleteProfileAvatar('office')
    expect(savedProfileAvatars()).toEqual({})
    expect(localStorage.getItem(PROFILE_AVATARS_KEY)).toBeNull()
  })

  it('keeps mirrored payload within the 16 KiB server cap by dropping large images first', () => {
    const big = `data:image/jpeg;base64,${'A'.repeat(11_000)}`
    const map = {
      a: { kind: 'image', value: big },
      b: { kind: 'image', value: big },
      c: { kind: 'icon', value: 'rocket' },
    }
    const mirrored = serializeMirroredProfileAvatars(JSON.stringify(map))
    expect(mirrored).not.toBeNull()
    expect(JSON.parse(mirrored!)).toEqual({ c: { kind: 'icon', value: 'rocket' } })
  })

  it('round-trips through settings-sync mirror and restore', () => {
    expect(collectMirroredSettings()[PROFILE_AVATARS_KEY]).toBeUndefined()
    setProfileAvatar('default', { kind: 'icon', value: 'sparkles' })
    const snap = collectMirroredSettings()
    expect(JSON.parse(snap[PROFILE_AVATARS_KEY])).toEqual({
      default: { kind: 'icon', value: 'sparkles' },
    })

    localStorage.removeItem(PROFILE_AVATARS_KEY)
    const applied = applyMirroredSettings({
      [PROFILE_AVATARS_KEY]: JSON.stringify({ work: { kind: 'emoji', value: PROFILE_EMOJI_PRESETS[0] } }),
    })
    expect(applied).toBe(1)
    expect(getProfileAvatar('work')).toEqual({ kind: 'emoji', value: PROFILE_EMOJI_PRESETS[0] })
  })
})
