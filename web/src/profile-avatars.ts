// Per-profile avatar customization: default is the first letter of the profile title,
// or the user can pick a curated Lucide icon, any emoji, or an uploaded image.
// Persisted locally in localStorage and mirrored via settings-sync so updates and reinstalls keep it.
import { useEffect, useState } from 'react'
import type { IconName } from './components/icons'
import { markSettingsDirty } from './settings-dirty'

export const PROFILE_AVATARS_KEY = 'hm.profileAvatars.v1'

export const PROFILE_ICON_NAMES = [
  'bot',
  'brain',
  'sparkles',
  'code',
  'terminal',
  'rocket',
  'flame',
  'zap',
  'star',
  'crown',
  'compass',
  'bookOpen',
  'briefcase',
  'coffee',
  'cpu',
  'gamepad',
  'graduationCap',
  'heart',
  'leaf',
  'moon',
  'sun',
  'shield',
  'wand',
  'feather',
] as const satisfies readonly IconName[]

export type ProfileIconName = (typeof PROFILE_ICON_NAMES)[number]

const VALID_PROFILE_ICONS = new Set<string>(PROFILE_ICON_NAMES)

// Built from code points so source stays pure ASCII (tools/check-no-emoji.py).
const cp = (...codes: number[]) => String.fromCodePoint(...codes)
export const PROFILE_EMOJI_PRESETS: readonly string[] = [
  cp(0x1f916), // robot
  cp(0x1f680), // rocket
  cp(0x1f9e0), // brain
  cp(0x2728),  // sparkles
  cp(0x1f525), // fire
  cp(0x26a1),  // lightning
  cp(0x1f4bb), // laptop
  cp(0x1f4da), // books
  cp(0x1f3a8), // palette
  cp(0x1f3af), // target
  cp(0x1f989), // owl
  cp(0x1f98a), // fox
  cp(0x1f431), // cat
  cp(0x1f436), // dog
  cp(0x1f419), // octopus
  cp(0x1f33f), // herb
  cp(0x1f319), // crescent moon
  cp(0x2600, 0xfe0f), // sun
  cp(0x2615),  // coffee
  cp(0x1f3ae), // game controller
  cp(0x1f3b5), // music note
  cp(0x1f4bc), // briefcase
  cp(0x1f6e1, 0xfe0f), // shield
  cp(0x1f451), // crown
]

export type ProfileAvatar =
  | { kind: 'icon'; value: ProfileIconName }
  | { kind: 'emoji'; value: string }
  | { kind: 'image'; value: string }

export type ProfileAvatarMap = Record<string, ProfileAvatar>

const SAFE_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/
const MAX_IMAGE_DATA_URL_CHARS = 12_000
const MAX_MIRROR_BYTES = 15_500
const MAX_EMOJI_CHARS = 24

export function firstProfileLetter(label: string): string {
  const trimmed = (label || '').trim()
  if (!trimmed) return '?'
  const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null
  const first = seg
    ? (seg.segment(trimmed)[Symbol.iterator]().next().value?.segment ?? '')
    : (Array.from(trimmed)[0] ?? '')
  return first ? first.toUpperCase() : '?'
}

export function firstEmojiGrapheme(raw: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null
  const first = seg
    ? (seg.segment(trimmed)[Symbol.iterator]().next().value?.segment ?? '')
    : (Array.from(trimmed)[0] ?? '')
  return first.slice(0, MAX_EMOJI_CHARS)
}

export function normalizeProfileAvatar(raw: unknown): ProfileAvatar | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.kind === 'icon' && typeof o.value === 'string' && VALID_PROFILE_ICONS.has(o.value)) {
    return { kind: 'icon', value: o.value as ProfileIconName }
  }
  if (o.kind === 'emoji' && typeof o.value === 'string') {
    const g = firstEmojiGrapheme(o.value)
    return g ? { kind: 'emoji', value: g } : null
  }
  if (
    o.kind === 'image' &&
    typeof o.value === 'string' &&
    o.value.length <= MAX_IMAGE_DATA_URL_CHARS &&
    SAFE_IMAGE_RE.test(o.value)
  ) {
    return { kind: 'image', value: o.value }
  }
  return null
}

export function normalizeProfileAvatarsMap(raw: unknown): ProfileAvatarMap | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: ProfileAvatarMap = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || k.length > 64) continue
    const norm = normalizeProfileAvatar(v)
    if (norm) out[k] = norm
  }
  return out
}

const listeners = new Set<() => void>()
function notify(): void {
  for (const fn of listeners) fn()
}

export function savedProfileAvatars(): ProfileAvatarMap {
  try {
    const raw = localStorage.getItem(PROFILE_AVATARS_KEY)
    if (!raw) return {}
    const parsed = normalizeProfileAvatarsMap(JSON.parse(raw))
    return parsed ?? {}
  } catch {
    return {}
  }
}

function persistMap(map: ProfileAvatarMap): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(PROFILE_AVATARS_KEY)
    else localStorage.setItem(PROFILE_AVATARS_KEY, JSON.stringify(map))
  } catch {
    /* ignore storage quota */
  }
  markSettingsDirty()
  notify()
}

export function getProfileAvatar(profileName: string): ProfileAvatar | null {
  return savedProfileAvatars()[profileName] ?? null
}

export function setProfileAvatar(profileName: string, avatar: ProfileAvatar | null): void {
  if (!profileName) return
  const next = savedProfileAvatars()
  const norm = avatar ? normalizeProfileAvatar(avatar) : null
  if (norm) next[profileName] = norm
  else delete next[profileName]
  persistMap(next)
}

export function renameProfileAvatar(oldName: string, newName: string): void {
  if (!oldName || !newName || oldName === newName) return
  const next = savedProfileAvatars()
  if (!(oldName in next)) return
  next[newName] = next[oldName]
  delete next[oldName]
  persistMap(next)
}

export function deleteProfileAvatar(profileName: string): void {
  if (!profileName) return
  const next = savedProfileAvatars()
  if (!(profileName in next)) return
  delete next[profileName]
  persistMap(next)
}

export function reloadProfileAvatars(): void {
  notify()
}

/** Serialize avatars for app-settings mirroring, staying safely under the 16 KiB per-key limit. */
export function serializeMirroredProfileAvatars(raw: string): string | null {
  try {
    const map = normalizeProfileAvatarsMap(JSON.parse(raw))
    if (!map || Object.keys(map).length === 0) return null
    const full = JSON.stringify(map)
    if (new TextEncoder().encode(full).length <= MAX_MIRROR_BYTES) return full
    // Keep non-image avatars if large image data URLs would exceed the server mirror cap.
    const compact: ProfileAvatarMap = {}
    for (const [k, v] of Object.entries(map)) {
      if (v.kind !== 'image') compact[k] = v
    }
    if (Object.keys(compact).length === 0) return null
    const compactJson = JSON.stringify(compact)
    return new TextEncoder().encode(compactJson).length <= MAX_MIRROR_BYTES ? compactJson : null
  } catch {
    return null
  }
}

export function useProfileAvatars(): ProfileAvatarMap {
  const [map, setMap] = useState<ProfileAvatarMap>(() => savedProfileAvatars())
  useEffect(() => {
    const sync = () => setMap(savedProfileAvatars())
    listeners.add(sync)
    return () => { listeners.delete(sync) }
  }, [])
  return map
}

export function useProfileAvatar(profileName: string): ProfileAvatar | null {
  const map = useProfileAvatars()
  return map[profileName] ?? null
}

/** Center-crop and resize a user-selected image file to a compact square avatar data URL. */
export async function resizeAvatarImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file')
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not read that image'))
      el.src = url
    })
    const sw = img.naturalWidth || img.width
    const sh = img.naturalHeight || img.height
    if (!sw || !sh) throw new Error('Image has no pixels')
    const side = Math.min(sw, sh)
    const sx = (sw - side) / 2
    const sy = (sh - side) / 2
    const sizes = [72, 56]
    const qualities = [0.76, 0.62, 0.48]
    for (const dim of sizes) {
      const canvas = document.createElement('canvas')
      canvas.width = dim
      canvas.height = dim
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas unavailable')
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, sx, sy, side, side, 0, 0, dim, dim)
      for (const q of qualities) {
        const webp = canvas.toDataURL('image/webp', q)
        if (webp.startsWith('data:image/webp;base64,') && webp.length <= MAX_IMAGE_DATA_URL_CHARS) return webp
        const jpeg = canvas.toDataURL('image/jpeg', q)
        if (jpeg.startsWith('data:image/jpeg;base64,') && jpeg.length <= MAX_IMAGE_DATA_URL_CHARS) return jpeg
      }
    }
    throw new Error('Image is too large to store as an avatar')
  } finally {
    URL.revokeObjectURL(url)
  }
}
