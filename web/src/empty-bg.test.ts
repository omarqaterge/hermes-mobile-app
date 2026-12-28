// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_EMPTY_BG_PREF,
  EMPTY_BG_KEY,
  EMPTY_BG_MOTIONS,
  EMPTY_BG_PRESENCES,
  EMPTY_BG_STYLES,
  getEmptyBgStyle,
  normalizeEmptyBgPref,
  savedEmptyBg,
  setEmptyBg,
  stepEmptyBgStyle,
} from './empty-bg'
import { applyMirroredSettings, collectMirroredSettings } from './settings-sync'

describe('empty-bg preferences', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('ships all 6 ASCII styles plus Classic Dots and None', () => {
    expect(EMPTY_BG_STYLES.map(s => s.id)).toEqual([
      'contour',
      'molten',
      'blueprint',
      'helix',
      'braille',
      'horizon',
      'dots',
      'off',
    ])
    expect(getEmptyBgStyle('braille').badge).toContain('Braille Starfield')
    expect(EMPTY_BG_MOTIONS).toEqual(['gentle', 'still'])
    expect(EMPTY_BG_PRESENCES).toEqual(['subtle', 'balanced', 'vivid'])
  })

  it('defaults to 2 Molten ASCII Aura with gentle motion and balanced presence', () => {
    expect(savedEmptyBg()).toEqual(DEFAULT_EMPTY_BG_PREF)
    expect(DEFAULT_EMPTY_BG_PREF).toEqual({
      style: 'molten',
      motion: 'gentle',
      presence: 'balanced',
    })
  })

  it('persists partial updates and rejects invalid values', () => {
    setEmptyBg({ style: 'braille', motion: 'still', presence: 'vivid' })
    expect(savedEmptyBg()).toEqual({
      style: 'braille',
      motion: 'still',
      presence: 'vivid',
    })

    setEmptyBg({ presence: 'subtle' })
    expect(savedEmptyBg().style).toBe('braille')
    expect(savedEmptyBg().presence).toBe('subtle')

    expect(normalizeEmptyBgPref(null)).toBeNull()
    expect(normalizeEmptyBgPref({ style: 'unknown', motion: 'turbo' })).toBeNull()
    expect(normalizeEmptyBgPref({ motion: 'still' })).toEqual({
      ...DEFAULT_EMPTY_BG_PREF,
      motion: 'still',
    })
  })

  it('steps cleanly forward and backward across all styles and wraps around', () => {
    expect(savedEmptyBg().style).toBe('molten')
    stepEmptyBgStyle(-1)
    expect(savedEmptyBg().style).toBe('contour')
    stepEmptyBgStyle(-1)
    expect(savedEmptyBg().style).toBe('off')
    stepEmptyBgStyle(1)
    expect(savedEmptyBg().style).toBe('contour')
    stepEmptyBgStyle(1)
    expect(savedEmptyBg().style).toBe('molten')
    stepEmptyBgStyle(1)
    expect(savedEmptyBg().style).toBe('blueprint')
  })

  it('round-trips through settings-sync mirror and restore', () => {
    expect(collectMirroredSettings()[EMPTY_BG_KEY]).toBeUndefined()
    setEmptyBg({ style: 'blueprint', motion: 'still', presence: 'vivid' })
    const snap = collectMirroredSettings()
    expect(JSON.parse(snap[EMPTY_BG_KEY])).toEqual({
      style: 'blueprint',
      motion: 'still',
      presence: 'vivid',
    })

    localStorage.removeItem(EMPTY_BG_KEY)
    const applied = applyMirroredSettings({
      [EMPTY_BG_KEY]: JSON.stringify({ style: 'helix', motion: 'gentle', presence: 'subtle' }),
    })
    expect(applied).toBe(1)
    expect(savedEmptyBg()).toEqual({
      style: 'helix',
      motion: 'gentle',
      presence: 'subtle',
    })
  })
})
