import { useEffect, useState } from 'react'
import { markSettingsDirty } from './settings-dirty'

export type SliderStyleId =
  | 'pure-ascii'
  | 'liquid-capsule'
  | 'ansi-block'
  | 'flow-classic'
  | 'flow-chevrons'
  | 'flow-hatch'
  | 'flow-geo'
  | 'flow-syntax'
  | 'block-crt'
  | 'block-quad'
  | 'block-tiles'
  | 'block-eq'
  | 'block-braille'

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
  style: 'pure-ascii',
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

// Encode non-ASCII canvas glyphs from code points so source stays pure ASCII (check-no-emoji.py).
const u = (code: number): string => String.fromCharCode(code)
const seq = (...items: Array<string | number>): string[] =>
  items.map(item => (typeof item === 'number' ? String.fromCharCode(item) : item))
const MID = u(0x00b7)
const BS = u(92)

export const SLIDER_STYLES: readonly SliderStyleSpec[] = [
  {
    id: 'pure-ascii',
    family: 'pure',
    short: 'Pure',
    badge: `6 ${MID} Pure ASCII`,
    engine: 'pure',
    rows: 4,
    cellW: 9.0,
    fontSize: 11.2,
    charsets: [
      {
        name: 'Classic',
        preview: '.:-~=+*#%@',
        idle: '.',
        spin: ['-', BS, '|', '/'],
        chars: ['.', ':', '-', '~', '=', '+', '*', '#', '%', '@'],
      },
      {
        name: 'Waves',
        preview: seq('.', 0x00b7, ':', '-', '~', 0x2248, 0x2261, '#', '@').join(''),
        idle: MID,
        spin: seq('.', ':', '~', 0x2248),
        chars: seq('.', 0x00b7, ':', '-', '~', 0x223c, 0x2248, 0x2261, '#', '@'),
      },
      {
        name: 'Embers',
        preview: '.:-~^+*#%@',
        idle: '.',
        spin: ['-', '+', '*', '#'],
        chars: ['.', ':', '-', '~', '^', '+', '*', '#', '%', '@'],
      },
    ],
  },
  {
    id: 'liquid-capsule',
    family: 'liquid',
    short: 'Liquid v2',
    badge: `A ${MID} v2 Liquid Fill Capsule`,
    engine: 'liquid',
    dualInk: true,
    cellW: 9.0,
    fontSize: 11.0,
    charsets: [
      {
        name: 'Classic',
        preview: 'Liquid + ticks',
        idle: MID,
      },
      {
        name: 'Clean',
        preview: 'Smooth glass',
        idle: MID,
      },
      {
        name: 'Shimmer',
        preview: 'Glossy wave',
        idle: MID,
      },
    ],
  },
  {
    id: 'ansi-block',
    family: 'block',
    short: 'ANSI Liquid',
    badge: `4 ${MID} Retro ANSI Block-Shade`,
    engine: 'ansi-block',
    dualInk: true,
    pillLabels: true,
    rows: 4,
    cellW: 8.4,
    fontSize: 13.5,
    charsets: [
      {
        name: 'Classic ANSI',
        preview: seq(0x2591, 0x2592, 0x2593, 0x2588).join(' '),
        idle: MID,
        spin: seq(0x2591, 0x2592, 0x2593, 0x2588),
        shades: seq(0x2591, 0x2592, 0x2593, 0x2588),
      },
      {
        name: 'ASCII Shade',
        preview: '. : = # @',
        idle: '.',
        spin: [':', '=', '#', '@'],
        shades: [':', '=', '#', '@'],
      },
      {
        name: 'Heavy Block',
        preview: seq(0x2591, 0x2592, 0x2593, 0x2589).join(' '),
        idle: MID,
        spin: seq(0x2591, 0x2592, 0x2593, 0x2589),
        shades: seq(0x2591, 0x2592, 0x2593, 0x2589),
      },
    ],
  },
  // 5 Flow variations (#6A - #6E)
  {
    id: 'flow-classic',
    family: 'flow',
    short: 'Current',
    badge: `6A ${MID} Current`,
    engine: 'flow',
    rows: 3,
    cellW: 9.0,
    fontSize: 11.2,
    charsets: [
      {
        name: 'Classic',
        preview: `${MID} - ~ = + * # @`,
        idle: MID,
        spin: ['-', BS, '|', '/'],
        ramp: ['.', ':', '-', '~', '=', '+', '*', '#', '@'],
      },
      {
        name: 'Signals',
        preview: '. , : ; ! ? % & @',
        idle: '.',
        spin: ['|', '/', '-', BS],
        ramp: ['.', ',', ':', ';', '!', '?', '%', '&', '@'],
      },
      {
        name: 'Waves',
        preview: seq(0x00b7, '~', 0x2248, 0x224b, 0x2261, 0x2263, 0x2593).join(' '),
        idle: MID,
        spin: seq('~', 0x2248, 0x224b, 0x2248),
        ramp: seq('.', 0x00b7, '~', 0x2248, 0x224b, 0x2261, 0x2263, 0x2592, 0x2593),
      },
    ],
  },
  {
    id: 'flow-chevrons',
    family: 'flow',
    short: 'Chevrons',
    badge: `6B ${MID} Chevrons`,
    engine: 'flow',
    rows: 3,
    cellW: 9.4,
    fontSize: 11.2,
    charsets: [
      {
        name: 'Arrows',
        preview: seq(0x00b7, '-', '~', 0x203a, '>', 0x00bb, 0x25b8, 0x276f).join(' '),
        idle: MID,
        spin: seq('>', 0x00bb, 0x203a, '>'),
        ramp: seq('.', '-', '~', 0x203a, '>', 0x00bb, 0x25b8, 0x276f),
      },
      {
        name: 'ASCII',
        preview: '. - = > >> } ]',
        idle: '.',
        spin: ['-', '>', '=', '>'],
        ramp: ['.', ':', '-', '~', '=', '>', '}', ']'],
      },
      {
        name: 'Wind',
        preview: seq(0x00b7, 0x02d9, '~', 0x223c, 0x2248, 0x219d, 0x21e2, 0x2794).join(' '),
        idle: MID,
        spin: seq('~', 0x219d, 0x21e2, 0x2794),
        ramp: seq('.', 0x00b7, '~', 0x223c, 0x2248, 0x219d, 0x21e2, 0x2794),
      },
    ],
  },
  {
    id: 'flow-hatch',
    family: 'flow',
    short: 'Hatch',
    badge: `6C ${MID} Hatch`,
    engine: 'flow',
    rows: 3,
    cellW: 8.4,
    fontSize: 11.2,
    charsets: [
      {
        name: 'Diagonal',
        preview: seq(0x00b7, '/', 0x2571, '//', 0x2573, 0x2593).join(' '),
        idle: MID,
        spin: ['/', '|', BS, '-'],
        ramp: seq('.', ':', '/', 0x2571, '/', 0x2573, 0x2571, '#'),
      },
      {
        name: 'ASCII',
        preview: `. : / ${BS} | X #`,
        idle: '.',
        spin: ['/', '-', BS, '|'],
        ramp: ['.', ':', '/', BS, '|', 'V', 'X', '#'],
      },
      {
        name: 'Weave',
        preview: seq(0x00b7, 0x254e, 0x2506, 0x2571, 0x2572, 0x2573, 0x256c).join(' '),
        idle: MID,
        spin: seq(0x2571, 0x2573, 0x2572, 0x254e),
        ramp: seq('.', 0x254e, 0x2506, 0x2571, 0x2572, 0x2573, 0x253c, 0x256c),
      },
    ],
  },
  {
    id: 'flow-geo',
    family: 'flow',
    short: 'Geo',
    badge: `6D ${MID} Geo`,
    engine: 'flow',
    rows: 3,
    cellW: 9.8,
    fontSize: 11.0,
    charsets: [
      {
        name: 'Diamonds',
        preview: seq(0x00b7, 0x25e6, 0x2218, 0x25c7, 0x25c8, 0x25c6, 0x2726).join(' '),
        idle: MID,
        spin: seq(0x25c7, 0x25c8, 0x25c6, 0x25c8),
        ramp: seq(0x00b7, 0x2218, 0x25e6, 0x25c7, 0x25c8, 0x25c6, 0x2726),
      },
      {
        name: 'Dots',
        preview: seq(0x00b7, 0x2219, 0x2022, 0x25cb, 0x25cc, 0x25ce, 0x25cf).join(' '),
        idle: MID,
        spin: seq(0x25cb, 0x25ce, 0x25cf, 0x25ce),
        ramp: seq(0x00b7, 0x2219, 0x2022, 0x25cc, 0x25cb, 0x25ce, 0x25cf),
      },
      {
        name: 'Stars',
        preview: seq(0x00b7, '+', 0x00d7, 0x2217, 0x2727, 0x2726, 0x2738).join(' '),
        idle: MID,
        spin: seq('+', 0x00d7, 0x2727, 0x2726),
        ramp: seq(0x00b7, '+', 0x00d7, 0x2217, 0x2727, 0x2726, 0x2738),
      },
    ],
  },
  {
    id: 'flow-syntax',
    family: 'flow',
    short: 'Syntax',
    badge: `6E ${MID} Syntax`,
    engine: 'flow',
    rows: 3,
    cellW: 8.8,
    fontSize: 11.2,
    charsets: [
      {
        name: 'Code',
        preview: '; : ( ) < > [ ] { }',
        idle: MID,
        spin: ['(', '[', '{', '<'],
        ramp: ['.', ';', ':', '-', '=', '+', '(', ')', '<', '>', '[', ']', '{', '}'],
      },
      {
        name: 'Math',
        preview: seq(0x00b7, 0x00b1, 0x00d7, 0x00f7, 0x2248, 0x2260, 0x2261, 0x221e).join(' '),
        idle: MID,
        spin: seq('+', 0x00d7, 0x00f7, 0x2248),
        ramp: seq(0x00b7, '-', '+', 0x00b1, 0x00d7, 0x00f7, 0x2248, 0x2260, 0x2261, 0x221e),
      },
      {
        name: 'Binary',
        preview: `${MID} 0 1 0 1 : ; #`,
        idle: MID,
        spin: ['0', '1', '0', '1'],
        ramp: ['.', ':', '0', '1', '0', '1', '1', '0', '#'],
      },
    ],
  },
  // 5 Block-Shade variations (#4A - #4E)
  {
    id: 'block-crt',
    family: 'block',
    short: 'CRT Shade',
    badge: `4A ${MID} CRT Shade`,
    engine: 'block-crt',
    dualInk: true,
    cellW: 9.2,
    fontSize: 12,
    charsets: [
      {
        name: 'Classic ANSI',
        preview: seq(0x2591, 0x2592, 0x2593, 0x2588).join(' '),
        idle: MID,
        shades: seq(0x2591, 0x2592, 0x2593, 0x2588),
      },
      {
        name: 'ASCII Shade',
        preview: '. : = # @',
        idle: '.',
        shades: [':', '=', '#', '@'],
      },
      {
        name: 'Stipple',
        preview: seq(0x00b7, 0x2591, 0x2592, 0x2593, 0x2589).join(' '),
        idle: MID,
        shades: seq(0x2591, 0x2592, 0x2593, 0x2589),
      },
    ],
  },
  {
    id: 'block-quad',
    family: 'block',
    short: 'Quadrant',
    badge: `4B ${MID} Quadrant`,
    engine: 'block-quad',
    dualInk: true,
    cellW: 9.2,
    fontSize: 12,
    charsets: [
      {
        name: 'Quadrants',
        preview: seq(0x2596, 0x2598, 0x259a, 0x259b, 0x259f, 0x2588).join(' '),
        idle: MID,
        quads: seq(0x2596, 0x2597, 0x2598, 0x259d, 0x259a, 0x259e, 0x259b, 0x259c, 0x2599, 0x259f, 0x2588),
      },
      {
        name: 'Halves',
        preview: seq(0x2591, 0x2584, 0x2580, 0x258c, 0x2590, 0x2588).join(' '),
        idle: MID,
        quads: seq(0x2591, 0x2584, 0x2580, 0x258c, 0x2590, 0x2592, 0x2593, 0x259b, 0x259f, 0x2588, 0x2588),
      },
      {
        name: 'Slants',
        preview: seq(0x2591, 0x259a, 0x259e, 0x2592, 0x2593, 0x2588).join(' '),
        idle: MID,
        quads: seq(0x2591, 0x259a, 0x259e, 0x259a, 0x259e, 0x2592, 0x2592, 0x2593, 0x2593, 0x2588, 0x2588),
      },
    ],
  },
  {
    id: 'block-tiles',
    family: 'block',
    short: 'Tiles',
    badge: `4C ${MID} Tiles`,
    engine: 'block-tiles',
    dualInk: false,
    rows: 3,
    cellW: 9.8,
    fontSize: 10.6,
    charsets: [
      {
        name: 'Squares',
        preview: seq(0x00b7, 0x25aa, 0x25ab, 0x25a1, 0x25a3, 0x25a0).join(' '),
        idle: MID,
        ramp: seq(0x00b7, 0x25ab, 0x25aa, 0x25a1, 0x25a3, 0x25a0),
      },
      {
        name: 'Hex',
        preview: seq(0x00b7, 0x2b21, 0x2b22, 0x25c8, 0x25c6).join(' '),
        idle: MID,
        ramp: seq(0x00b7, 0x2218, 0x2b21, 0x25c7, 0x25c8, 0x2b22),
      },
      {
        name: 'Circles',
        preview: seq(0x00b7, 0x25cb, 0x25cc, 0x25ce, 0x25c9, 0x25cf).join(' '),
        idle: MID,
        ramp: seq(0x00b7, 0x2218, 0x25cc, 0x25cb, 0x25ce, 0x25c9, 0x25cf),
      },
    ],
  },
  {
    id: 'block-eq',
    family: 'block',
    short: 'Equalizer',
    badge: `4D ${MID} Equalizer`,
    engine: 'block-eq',
    dualInk: false,
    rows: 3,
    cellW: 9.0,
    fontSize: 11.4,
    charsets: [
      {
        name: 'Meters',
        preview: seq(0x2581, 0x2582, 0x2583, 0x2584, 0x2585, 0x2586, 0x2587, 0x2588).join(' '),
        idle: MID,
        levels: seq(0x2581, 0x2582, 0x2583, 0x2584, 0x2585, 0x2586, 0x2587, 0x2588),
      },
      {
        name: 'Bars',
        preview: seq(0x00b7, 0x2581, 0x2583, 0x2585, 0x2587, 0x2588).join(' '),
        idle: MID,
        levels: seq(0x00b7, 0x2581, 0x2582, 0x2584, 0x2585, 0x2586, 0x2587, 0x2588),
      },
      {
        name: 'Slabs',
        preview: seq(0x00b7, 0x2012, 0x2500, 0x2550, 0x25ac, 0x25a0).join(' '),
        idle: MID,
        levels: seq(0x00b7, 0x2012, 0x2500, 0x2550, 0x25ac, 0x2584, 0x2586, 0x25a0),
      },
    ],
  },
  {
    id: 'block-braille',
    family: 'block',
    short: 'Braille',
    badge: `4E ${MID} Braille`,
    engine: 'block-braille',
    dualInk: false,
    rows: 3,
    cellW: 8.6,
    fontSize: 12.2,
    charsets: [
      {
        name: 'Braille',
        preview: seq(0x2801, 0x2803, 0x2807, 0x280f, 0x281f, 0x283f, 0x287f, 0x28ff).join(' '),
        idle: u(0x2800),
        ramp: seq(0x2801, 0x2802, 0x2803, 0x2807, 0x280f, 0x281f, 0x283f, 0x287f, 0x28ff),
      },
      {
        name: 'Sparse',
        preview: seq(0x2801, 0x2805, 0x2807, 0x2815, 0x2817, 0x281f, 0x283f).join(' '),
        idle: u(0x2800),
        ramp: seq(0x2801, 0x2808, 0x2805, 0x2807, 0x2815, 0x2817, 0x281f, 0x283f),
      },
      {
        name: 'Dense',
        preview: seq(0x2807, 0x280f, 0x281f, 0x283f, 0x287f, 0x28fe, 0x28ff).join(' '),
        idle: u(0x2804),
        ramp: seq(0x2804, 0x2807, 0x280f, 0x281f, 0x283f, 0x287f, 0x28fe, 0x28ff),
      },
    ],
  },
]

const VALID_STYLES = new Set<string>(SLIDER_STYLES.map(s => s.id))
const VALID_PALETTES = new Set<string>(SLIDER_PALETTES)
const VALID_SPEEDS = new Set<string>(SLIDER_SPEEDS)

const listeners = new Set<() => void>()
const notify = () => { listeners.forEach(fn => fn()) }

export function getSliderStyle(id: SliderStyleId): SliderStyleSpec {
  return SLIDER_STYLES.find(s => s.id === id) ?? SLIDER_STYLES[0]
}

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

export function stepSliderStyle(delta: -1 | 1): ReasoningSliderPref {
  const cur = savedReasoningSlider()
  const i = SLIDER_STYLES.findIndex(s => s.id === cur.style)
  const nextIdx = ((i < 0 ? 0 : i) + delta + SLIDER_STYLES.length) % SLIDER_STYLES.length
  return setReasoningSlider({ style: SLIDER_STYLES[nextIdx].id, charset: 0 })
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
