// Lightweight preference store for the reasoning slider (kept in main bundle for settings-sync & host singleton).
// The full ASCII/block style definitions live in `reasoning-slider.ts` (bundled inside lazy hm-settings / hm-modals).
import { useEffect, useState } from 'react'
import { markSettingsDirty } from './settings-dirty'

export const SLIDER_STYLE_IDS = [
  'pure-ascii',
  'liquid-capsule',
  'ansi-block',
  'flow-classic',
  'flow-chevrons',
  'flow-hatch',
  'flow-geo',
  'flow-syntax',
  'block-crt',
  'block-quad',
  'block-tiles',
  'block-eq',
  'block-braille',
] as const

export type SliderStyleId = (typeof SLIDER_STYLE_IDS)[number]

export type SliderEngine =
  | 'pure'
  | 'liquid'
  | 'ansi-block'
  | 'flow'
  | 'block-crt'
  | 'block-quad'
  | 'block-tiles'
  | 'block-eq'
  | 'block-braille'

export type SliderFamily = 'pure' | 'liquid' | 'flow' | 'block'
export type SliderPalette = 'gold' | 'spectrum' | 'thermal' | 'mono'
export type SliderSpeed = 'calm' | 'normal' | 'fast'

export interface SliderCharset {
  name: string
  preview: string
  idle: string
  spin?: string[]
  chars?: string[]
  ramp?: string[]
  shades?: string[]
  quads?: string[]
  levels?: string[]
}

export interface SliderStyleSpec {
  id: SliderStyleId
  family: SliderFamily
  short: string
  badge: string
  engine: SliderEngine
  dualInk?: boolean
  pillLabels?: boolean
  rows?: number
  cellW: number
  fontSize: number
  charsets: [SliderCharset, SliderCharset, SliderCharset]
}

export interface ReasoningSliderPref {
  style: SliderStyleId
  charset: 0 | 1 | 2
  palette: SliderPalette
  speed: SliderSpeed
}

export const REASONING_SLIDER_KEY = 'hm.reasoningSlider'

export const DEFAULT_SLIDER_PREF: ReasoningSliderPref = {
  style: 'block-quad',
  charset: 0,
  palette: 'spectrum',
  speed: 'normal',
}

export const SLIDER_PALETTES: readonly SliderPalette[] = ['gold', 'spectrum', 'thermal', 'mono']
export const SLIDER_SPEEDS: readonly SliderSpeed[] = ['calm', 'normal', 'fast']

export const SLIDER_SPEED_MULT: Record<SliderSpeed, number> = {
  calm: 0.55,
  normal: 1.0,
  fast: 1.65,
}

const VALID_STYLES = new Set<string>(SLIDER_STYLE_IDS)
const VALID_PALETTES = new Set<string>(SLIDER_PALETTES)
const VALID_SPEEDS = new Set<string>(SLIDER_SPEEDS)

const listeners = new Set<() => void>()
const notify = () => { listeners.forEach(fn => fn()) }

export function isValidSliderStyle(v: unknown): v is SliderStyleId {
  return typeof v === 'string' && VALID_STYLES.has(v)
}

export function isValidSliderPalette(v: unknown): v is SliderPalette {
  return typeof v === 'string' && VALID_PALETTES.has(v)
}

export function isValidSliderSpeed(v: unknown): v is SliderSpeed {
  return typeof v === 'string' && VALID_SPEEDS.has(v)
}

export function normalizeSliderPref(raw: unknown): ReasoningSliderPref | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const style = isValidSliderStyle(o.style) ? o.style : null
  const charset = typeof o.charset === 'number' && Number.isInteger(o.charset) && o.charset >= 0 && o.charset <= 2
    ? (o.charset as 0 | 1 | 2)
    : null
  const palette = isValidSliderPalette(o.palette) ? o.palette : null
  const speed = isValidSliderSpeed(o.speed) ? o.speed : null
  if (style === null && charset === null && palette === null && speed === null) return null
  return {
    style: style ?? DEFAULT_SLIDER_PREF.style,
    charset: charset ?? DEFAULT_SLIDER_PREF.charset,
    palette: palette ?? DEFAULT_SLIDER_PREF.palette,
    speed: speed ?? DEFAULT_SLIDER_PREF.speed,
  }
}

export function savedReasoningSlider(): ReasoningSliderPref {
  try {
    const raw = localStorage.getItem(REASONING_SLIDER_KEY)
    if (raw) {
      const parsed = normalizeSliderPref(JSON.parse(raw))
      if (parsed) return parsed
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_SLIDER_PREF }
}

export function applyReasoningSlider(_pref?: ReasoningSliderPref): void {
  notify()
}

export function setReasoningSlider(patch: Partial<ReasoningSliderPref>): ReasoningSliderPref {
  const cur = savedReasoningSlider()
  const next: ReasoningSliderPref = {
    style: patch.style && isValidSliderStyle(patch.style) ? patch.style : cur.style,
    charset: typeof patch.charset === 'number' && patch.charset >= 0 && patch.charset <= 2
      ? (patch.charset as 0 | 1 | 2)
      : cur.charset,
    palette: patch.palette && isValidSliderPalette(patch.palette) ? patch.palette : cur.palette,
    speed: patch.speed && isValidSliderSpeed(patch.speed) ? patch.speed : cur.speed,
  }
  try { localStorage.setItem(REASONING_SLIDER_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  applyReasoningSlider(next)
  markSettingsDirty()
  return next
}

export function useReasoningSlider(): ReasoningSliderPref {
  const [pref, setPref] = useState<ReasoningSliderPref>(() => savedReasoningSlider())
  useEffect(() => {
    const onChange = () => setPref(savedReasoningSlider())
    listeners.add(onChange)
    return () => { listeners.delete(onChange) }
  }, [])
  return pref
}
