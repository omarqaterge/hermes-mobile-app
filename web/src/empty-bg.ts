import { useEffect, useState } from 'react'
import { markSettingsDirty } from './settings-dirty'

export type EmptyBgStyleId =
  | 'contour'
  | 'molten'
  | 'blueprint'
  | 'helix'
  | 'braille'
  | 'horizon'
  | 'dots'
  | 'off'

export type EmptyBgMotion = 'gentle' | 'still'
export type EmptyBgPresence = 'subtle' | 'balanced' | 'vivid'

export interface EmptyBgStyleSpec {
  id: EmptyBgStyleId
  badge: string
  short: string
  preview: string
  animated: boolean
}

export interface EmptyBgPref {
  style: EmptyBgStyleId
  motion: EmptyBgMotion
  presence: EmptyBgPresence
}

export const EMPTY_BG_KEY = 'hm.emptyBg'

export const DEFAULT_EMPTY_BG_PREF: EmptyBgPref = {
  style: 'braille',
  motion: 'gentle',
  presence: 'balanced',
}

export const EMPTY_BG_MOTIONS: readonly EmptyBgMotion[] = ['gentle', 'still']
export const EMPTY_BG_PRESENCES: readonly EmptyBgPresence[] = ['subtle', 'balanced', 'vivid']

// Encode non-ASCII glyphs from code points so source stays pure ASCII (check-no-emoji.py).
const u = (code: number): string => String.fromCharCode(code)
const MID = u(0x00b7)
const EM = u(0x2014)
const BS = u(92)
const BRAILLE_PREVIEW = [0x2801, 0x2802, 0x2804, 0x2810, 0x2820, 0x2806, 0x2812, 0x2832].map(u).join(' ')

export const EMPTY_BG_STYLES: readonly EmptyBgStyleSpec[] = [
  {
    id: 'contour',
    badge: `1 ${MID} ASCII Contour Halo`,
    short: 'Contour Halo',
    preview: `. ${MID} : + *`,
    animated: true,
  },
  {
    id: 'molten',
    badge: `2 ${MID} Molten ASCII Aura`,
    short: 'Molten Aura',
    preview: `${MID} . : - = + * #`,
    animated: true,
  },
  {
    id: 'blueprint',
    badge: `3 ${MID} Terminal Blueprint Grid`,
    short: 'Blueprint Grid',
    preview: `+ ${MID} : + ${MID}`,
    animated: true,
  },
  {
    id: 'helix',
    badge: `4 ${MID} Caduceus ASCII Lattice`,
    short: 'Caduceus Lattice',
    preview: `/ ${BS} ${MID} +`,
    animated: true,
  },
  {
    id: 'braille',
    badge: `5 ${MID} Braille Starfield`,
    short: 'Braille Starfield',
    preview: BRAILLE_PREVIEW,
    animated: true,
  },
  {
    id: 'horizon',
    badge: `6 ${MID} Hermes Signal Horizon`,
    short: 'Signal Horizon',
    preview: `${MID} - ~ : =`,
    animated: true,
  },
  {
    id: 'dots',
    badge: 'Classic Dots',
    short: 'Classic Dots',
    preview: `${MID} ${MID} ${MID} ${MID}`,
    animated: false,
  },
  {
    id: 'off',
    badge: 'None',
    short: 'None',
    preview: EM,
    animated: false,
  },
]

const VALID_STYLES = new Set<string>(EMPTY_BG_STYLES.map(s => s.id))
const VALID_MOTIONS = new Set<string>(EMPTY_BG_MOTIONS)
const VALID_PRESENCES = new Set<string>(EMPTY_BG_PRESENCES)

const listeners = new Set<() => void>()
const notify = () => { listeners.forEach(fn => fn()) }

export function getEmptyBgStyle(id: EmptyBgStyleId): EmptyBgStyleSpec {
  return EMPTY_BG_STYLES.find(s => s.id === id) ?? EMPTY_BG_STYLES.find(s => s.id === DEFAULT_EMPTY_BG_PREF.style) ?? EMPTY_BG_STYLES[0]
}

export function isValidEmptyBgStyle(v: unknown): v is EmptyBgStyleId {
  return typeof v === 'string' && VALID_STYLES.has(v)
}

export function isValidEmptyBgMotion(v: unknown): v is EmptyBgMotion {
  return typeof v === 'string' && VALID_MOTIONS.has(v)
}

export function isValidEmptyBgPresence(v: unknown): v is EmptyBgPresence {
  return typeof v === 'string' && VALID_PRESENCES.has(v)
}

export function normalizeEmptyBgPref(raw: unknown): EmptyBgPref | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const style = isValidEmptyBgStyle(o.style) ? o.style : null
  const motion = isValidEmptyBgMotion(o.motion) ? o.motion : null
  const presence = isValidEmptyBgPresence(o.presence) ? o.presence : null
  if (style === null && motion === null && presence === null) return null
  return {
    style: style ?? DEFAULT_EMPTY_BG_PREF.style,
    motion: motion ?? DEFAULT_EMPTY_BG_PREF.motion,
    presence: presence ?? DEFAULT_EMPTY_BG_PREF.presence,
  }
}

export function savedEmptyBg(): EmptyBgPref {
  try {
    const raw = localStorage.getItem(EMPTY_BG_KEY)
    if (raw) {
      const parsed = normalizeEmptyBgPref(JSON.parse(raw))
      if (parsed) return parsed
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_EMPTY_BG_PREF }
}

export function applyEmptyBg(_pref?: EmptyBgPref): void {
  notify()
}

export function setEmptyBg(patch: Partial<EmptyBgPref>): EmptyBgPref {
  const cur = savedEmptyBg()
  const next: EmptyBgPref = {
    style: patch.style && isValidEmptyBgStyle(patch.style) ? patch.style : cur.style,
    motion: patch.motion && isValidEmptyBgMotion(patch.motion) ? patch.motion : cur.motion,
    presence: patch.presence && isValidEmptyBgPresence(patch.presence) ? patch.presence : cur.presence,
  }
  try { localStorage.setItem(EMPTY_BG_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  applyEmptyBg(next)
  markSettingsDirty()
  return next
}

export function stepEmptyBgStyle(delta: -1 | 1): EmptyBgPref {
  const cur = savedEmptyBg()
  const i = EMPTY_BG_STYLES.findIndex(s => s.id === cur.style)
  const nextIdx = ((i < 0 ? 0 : i) + delta + EMPTY_BG_STYLES.length) % EMPTY_BG_STYLES.length
  return setEmptyBg({ style: EMPTY_BG_STYLES[nextIdx].id })
}

export function useEmptyBg(): EmptyBgPref {
  const [pref, setPref] = useState<EmptyBgPref>(() => savedEmptyBg())
  useEffect(() => {
    const onChange = () => setPref(savedEmptyBg())
    listeners.add(onChange)
    return () => { listeners.delete(onChange) }
  }, [])
  return pref
}
