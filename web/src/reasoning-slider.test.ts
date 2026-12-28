// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SLIDER_PREF,
  REASONING_SLIDER_KEY,
  SLIDER_PALETTES,
  SLIDER_SPEEDS,
  SLIDER_STYLES,
  getSliderStyle,
  normalizeSliderPref,
  savedReasoningSlider,
  setReasoningSlider,
  stepSliderStyle,
} from './reasoning-slider'
import { applyMirroredSettings, collectMirroredSettings } from './settings-sync'

describe('reasoning-slider preferences', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('ships all 13 styles (including v2 Liquid Fill Capsule and Retro ANSI Block-Shade) with 3 variations each and 4 color palettes', () => {
    expect(SLIDER_STYLES).toHaveLength(13)
    expect(SLIDER_STYLES[0].id).toBe('pure-ascii')
    expect(SLIDER_STYLES[1].id).toBe('liquid-capsule')
    expect(SLIDER_STYLES[1].badge).toContain('v2 Liquid Fill Capsule')
    expect(SLIDER_STYLES[2].id).toBe('ansi-block')
    expect(SLIDER_STYLES[2].badge).toContain('Retro ANSI Block-Shade')
    for (const s of SLIDER_STYLES) {
      expect(s.charsets).toHaveLength(3)
      for (const cs of s.charsets) {
        expect(cs.name.length).toBeGreaterThan(0)
        expect(cs.preview.length).toBeGreaterThan(0)
      }
    }
    expect(SLIDER_PALETTES).toEqual(['gold', 'spectrum', 'thermal', 'mono'])
    expect(SLIDER_SPEEDS).toEqual(['calm', 'normal', 'fast'])
  })

  it('defaults to 4B Quadrant with Quadrants charset, full molten spectrum, and normal speed', () => {
    expect(savedReasoningSlider()).toEqual(DEFAULT_SLIDER_PREF)
    expect(DEFAULT_SLIDER_PREF).toEqual({
      style: 'block-quad',
      charset: 0,
      palette: 'spectrum',
      speed: 'normal',
    })
    const spec = getSliderStyle(DEFAULT_SLIDER_PREF.style)
    expect(spec.badge).toContain('4B')
    expect(spec.badge).toContain('Quadrant')
    expect(spec.charsets[DEFAULT_SLIDER_PREF.charset].name).toBe('Quadrants')
  })

  it('persists partial updates and rejects invalid values', () => {
    setReasoningSlider({ style: 'flow-chevrons', charset: 2, palette: 'gold', speed: 'fast' })
    expect(savedReasoningSlider()).toEqual({
      style: 'flow-chevrons',
      charset: 2,
      palette: 'gold',
      speed: 'fast',
    })

    setReasoningSlider({ palette: 'thermal' })
    expect(savedReasoningSlider().style).toBe('flow-chevrons')
    expect(savedReasoningSlider().palette).toBe('thermal')

    expect(normalizeSliderPref(null)).toBeNull()
    expect(normalizeSliderPref({ style: 'nope', palette: 'rainbow' })).toBeNull()
    expect(normalizeSliderPref({ palette: 'mono' })).toEqual({
      ...DEFAULT_SLIDER_PREF,
      palette: 'mono',
    })
  })

  it('steps cleanly forward and backward across all 13 styles and wraps around', () => {
    setReasoningSlider({ style: 'pure-ascii' })
    expect(savedReasoningSlider().style).toBe('pure-ascii')
    stepSliderStyle(1)
    expect(savedReasoningSlider().style).toBe('liquid-capsule')
    stepSliderStyle(1)
    expect(savedReasoningSlider().style).toBe('ansi-block')
    stepSliderStyle(1)
    expect(savedReasoningSlider().style).toBe('flow-classic')
    stepSliderStyle(-1)
    expect(savedReasoningSlider().style).toBe('ansi-block')
    stepSliderStyle(-1)
    expect(savedReasoningSlider().style).toBe('liquid-capsule')
    stepSliderStyle(-1)
    expect(savedReasoningSlider().style).toBe('pure-ascii')
    stepSliderStyle(-1)
    expect(savedReasoningSlider().style).toBe('block-braille')
    expect(getSliderStyle('block-braille').badge).toContain('Braille')
  })

  it('persists and normalizes ansi-block (Retro ANSI Block-Shade) preferences', () => {
    const next = setReasoningSlider({ style: 'ansi-block', charset: 1, palette: 'thermal', speed: 'fast' })
    expect(next).toEqual({ style: 'ansi-block', charset: 1, palette: 'thermal', speed: 'fast' })
    expect(savedReasoningSlider()).toEqual(next)
    expect(normalizeSliderPref({ style: 'ansi-block', charset: 2 })).toEqual({
      style: 'ansi-block',
      charset: 2,
      palette: 'spectrum',
      speed: 'normal',
    })
  })

  it('persists and normalizes liquid-capsule style preferences', () => {
    const next = setReasoningSlider({ style: 'liquid-capsule', charset: 2, palette: 'gold', speed: 'fast' })
    expect(next).toEqual({ style: 'liquid-capsule', charset: 2, palette: 'gold', speed: 'fast' })
    expect(savedReasoningSlider()).toEqual(next)
    expect(normalizeSliderPref({ style: 'liquid-capsule', charset: 1 })).toEqual({
      style: 'liquid-capsule',
      charset: 1,
      palette: 'spectrum',
      speed: 'normal',
    })
  })

  it('round-trips through settings-sync mirror and restore', () => {
    expect(collectMirroredSettings()[REASONING_SLIDER_KEY]).toBeUndefined()
    setReasoningSlider({ style: 'block-crt', charset: 1, palette: 'gold', speed: 'calm' })
    const snap = collectMirroredSettings()
    expect(JSON.parse(snap[REASONING_SLIDER_KEY])).toEqual({
      style: 'block-crt',
      charset: 1,
      palette: 'gold',
      speed: 'calm',
    })

    localStorage.removeItem(REASONING_SLIDER_KEY)
    const applied = applyMirroredSettings({
      [REASONING_SLIDER_KEY]: JSON.stringify({ style: 'flow-geo', charset: 2, palette: 'mono', speed: 'fast' }),
    })
    expect(applied).toBe(1)
    expect(savedReasoningSlider()).toEqual({
      style: 'flow-geo',
      charset: 2,
      palette: 'mono',
      speed: 'fast',
    })
  })
})
