// Safe, non-secret UI settings mirrored to Hermes (~/.hermes/mobile/app-settings.json)
// so a fresh APK reinstall automatically restores theme, text size, glass, motion, model bar,
// voice, favourites and other UI preferences on first connect.
//
// Security: hm.yolo.v1, approval lock settings, tokens, keys, caches, drafts and chat data
// are strictly excluded here (see docs/decisions/approval-needs-fingerprint.md).
// Battery: zero polling timers — only a single debounced PUT after a user setting changes.
import { api } from './api'
import { isValidScrubHaptic, normalizeScrubHaptic, reloadScrubHaptic, SCRUB_HAPTIC_KEY } from './bridge'
import { reloadCustoms } from './custommodels'
import { reloadFavs } from './favs'
import { applyLang, isValidLang, savedLang, t } from './i18n'
import { applyLook } from './motion'
import { registerSettingsMirror } from './settings-dirty'
import { getState, setState, toast } from './store'
import { applyTheme, savedTheme } from './theme'
import { reloadModelBarMode } from './tray'
import { reloadAutoRead } from './voice'
import { applyReasoningSlider, normalizeSliderPref, REASONING_SLIDER_KEY, savedReasoningSlider } from './reasoning-slider-store'
import { applyEmptyBg, EMPTY_BG_KEY, normalizeEmptyBgPref, savedEmptyBg } from './empty-bg'
import {
  normalizeProfileAvatarsMap,
  PROFILE_AVATARS_KEY,
  reloadProfileAvatars,
  serializeMirroredProfileAvatars
} from './profile-avatars'

export const MIRROR_KEYS = [
  'hm.theme',
  'hm.oled',
  'hm.textScale',
  'hm.tts',
  'hm.autoread',
  'hm.autoread.chats',
  'hm.favModels.v1',
  'hm.customModels.v1',
  'hm.live.pause',
  'hm.live.bargein',
  'hm.profile',
  'hm.glass',
  'hm.motion',
  SCRUB_HAPTIC_KEY,
  'hm.modelBar',
  'hm.tray',
  'hm.agentMotion',
  'hm.lang',
  REASONING_SLIDER_KEY,
  EMPTY_BG_KEY,
  PROFILE_AVATARS_KEY
] as const

export type MirrorKey = (typeof MIRROR_KEYS)[number]

const MIRROR_SET = new Set<string>(MIRROR_KEYS)
const JSON_ARRAY_KEYS = new Set<string>(['hm.favModels.v1', 'hm.customModels.v1'])
const JSON_OBJECT_KEYS = new Set<string>(['hm.tts', 'hm.autoread.chats', REASONING_SLIDER_KEY, EMPTY_BG_KEY, PROFILE_AVATARS_KEY])
const VALID_THEMES = new Set<string>(['default', 'oled', 'light', 'system'])
const VALID_MOTIONS = new Set<string>(['full', 'reduced', 'off'])
const VALID_MODEL_BARS = new Set<string>(['tucked', 'open'])

export const SYNCED_KEY = 'hm.settingsSynced.v1'
const APP_SETTINGS_PATH = '/api/plugins/hermes-mobile/app-settings'
const DEBOUNCE_MS = 1500

interface AppSettingsPayload {
  at?: number
  settings?: Record<string, unknown>
}

let mirrorTimer: ReturnType<typeof setTimeout> | null = null
let lastSyncedJson: string | null = null
let syncedThisLaunch = false

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

function snapshotOf(settings: Record<string, string>): string {
  const ordered: Record<string, string> = {}
  for (const k of MIRROR_KEYS) {
    if (k in settings) ordered[k] = settings[k]
  }
  return JSON.stringify(ordered)
}

/** Collect all allowlisted UI settings currently present in localStorage. */
export function collectMirroredSettings(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of MIRROR_KEYS) {
    const v = readLocal(k)
    if (v == null) continue
    if (k === PROFILE_AVATARS_KEY) {
      const mirrored = serializeMirroredProfileAvatars(v)
      if (mirrored != null) out[k] = mirrored
      continue
    }
    if (k === SCRUB_HAPTIC_KEY) {
      if (isValidScrubHaptic(v)) out[k] = String(normalizeScrubHaptic(v))
      continue
    }
    out[k] = v
  }
  return out
}

/** Apply text scale CSS custom property immediately. */
export function applyTextScale(scale: number): void {
  if (typeof document === 'undefined') return
  document.documentElement.style.setProperty('--scale', String(scale))
}

function isValidSettingValue(key: string, value: string): boolean {
  if (key === 'hm.theme') return VALID_THEMES.has(value)
  if (key === 'hm.lang') return isValidLang(value)
  if (key === 'hm.glass') return value === '1' || value === '0'
  if (key === 'hm.motion') return VALID_MOTIONS.has(value)
  if (key === SCRUB_HAPTIC_KEY) return isValidScrubHaptic(value)
  if (key === 'hm.modelBar') return VALID_MODEL_BARS.has(value)
  if (key === REASONING_SLIDER_KEY) {
    try {
      return normalizeSliderPref(JSON.parse(value)) !== null
    } catch {
      return false
    }
  }
  if (key === EMPTY_BG_KEY) {
    try {
      return normalizeEmptyBgPref(JSON.parse(value)) !== null
    } catch {
      return false
    }
  }
  if (key === PROFILE_AVATARS_KEY) {
    try {
      return normalizeProfileAvatarsMap(JSON.parse(value)) !== null
    } catch {
      return false
    }
  }
  if (key === 'hm.textScale') {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0.5 && n <= 2
  }
  if (JSON_ARRAY_KEYS.has(key)) {
    try {
      return Array.isArray(JSON.parse(value))
    } catch {
      return false
    }
  }
  if (JSON_OBJECT_KEYS.has(key)) {
    try {
      const parsed = JSON.parse(value)
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    } catch {
      return false
    }
  }
  return true
}

/**
 * Safely apply allowlisted settings into localStorage and update live runtime state
 * immediately without requiring a reload. Ignores unknown/disallowed keys and malformed values.
 * Returns the number of keys applied.
 */
export function applyMirroredSettings(
  settings: Record<string, unknown>,
  opts?: { onProfile?: (profile: string) => void }
): number {
  if (!settings || typeof settings !== 'object') return 0
  const applied = new Set<string>()
  for (const [k, v] of Object.entries(settings)) {
    if (!MIRROR_SET.has(k) || typeof v !== 'string') continue
    if (!isValidSettingValue(k, v)) continue
    const stored = k === SCRUB_HAPTIC_KEY ? String(normalizeScrubHaptic(v)) : v
    writeLocal(k, stored)
    applied.add(k)
  }
  if (applied.size === 0) return 0

  if (applied.has('hm.theme') || applied.has('hm.oled')) {
    applyTheme(savedTheme())
  }
  if (applied.has('hm.lang')) {
    applyLang(savedLang())
  }
  if (applied.has('hm.glass') || applied.has('hm.motion')) {
    applyLook()
  }
  if (applied.has(SCRUB_HAPTIC_KEY)) {
    reloadScrubHaptic()
  }
  if (applied.has('hm.modelBar')) {
    reloadModelBarMode()
  }
  if (applied.has(REASONING_SLIDER_KEY)) {
    applyReasoningSlider(savedReasoningSlider())
  }
  if (applied.has(EMPTY_BG_KEY)) {
    applyEmptyBg(savedEmptyBg())
  }
  if (applied.has(PROFILE_AVATARS_KEY)) {
    reloadProfileAvatars()
  }
  if (applied.has('hm.textScale')) {
    const n = Number(readLocal('hm.textScale'))
    if (Number.isFinite(n) && n >= 0.5 && n <= 2) {
      setState({ textScale: n })
      applyTextScale(n)
    }
  }
  if (applied.has('hm.favModels.v1')) reloadFavs()
  if (applied.has('hm.customModels.v1')) reloadCustoms()
  if (applied.has('hm.tts') || applied.has('hm.autoread') || applied.has('hm.autoread.chats')) {
    reloadAutoRead()
  }
  if (applied.has('hm.profile') && opts?.onProfile) {
    const target = readLocal('hm.profile')
    const st = getState()
    if (target && target !== st.profile && st.profiles.some(p => p.name === target)) {
      opts.onProfile(target)
    }
  }
  return applied.size
}

export function cancelSettingsMirror(): void {
  if (mirrorTimer !== null) {
    clearTimeout(mirrorTimer)
    mirrorTimer = null
  }
}

/**
 * Debounce a single PUT /app-settings (~1500 ms) when connected and the snapshot changed.
 * No periodic timers; cancelled when the page hides.
 */
export function scheduleSettingsMirror(): void {
  if (getState().conn !== 'open') return
  const snap = collectMirroredSettings()
  const serialized = snapshotOf(snap)
  if (serialized === lastSyncedJson) return

  cancelSettingsMirror()
  mirrorTimer = setTimeout(() => {
    mirrorTimer = null
    if (getState().conn !== 'open') return
    const latest = collectMirroredSettings()
    const latestJson = snapshotOf(latest)
    if (latestJson === lastSyncedJson) return
    const at = Date.now()
    api('PUT', APP_SETTINGS_PATH, { at, settings: latest }, { profile: false })
      .then(() => {
        lastSyncedJson = latestJson
        writeLocal(SYNCED_KEY, String(at))
      })
      .catch(() => {
        /* fail-open: older plugin or transient offline */
      })
  }, DEBOUNCE_MS)
}

/**
 * Run once per launch after the WebSocket connects.
 * - Fresh APK reinstall (no local mirrored keys and no sync marker, server has data): restore & toast.
 * - Existing install with local settings and empty server (at === 0): seed server once.
 * - Existing install with local settings and existing server data: keep local, never overwrite.
 */
export async function syncSettingsOnConnect(
  opts?: { onProfile?: (profile: string) => void }
): Promise<'restored' | 'seeded' | 'noop' | 'failed'> {
  if (syncedThisLaunch) return 'noop'
  syncedThisLaunch = true

  let res: AppSettingsPayload | null = null
  try {
    res = await api<AppSettingsPayload>('GET', APP_SETTINGS_PATH, undefined, { profile: false })
  } catch {
    return 'failed'
  }

  const local = collectMirroredSettings()
  const hasLocal = Object.keys(local).length > 0
  const hasSyncedMark = Boolean(readLocal(SYNCED_KEY))
  const serverAt = typeof res?.at === 'number' && Number.isFinite(res.at) && res.at > 0 ? res.at : 0
  const serverSettings = res?.settings && typeof res.settings === 'object' ? res.settings : {}
  const hasServer = serverAt > 0 && Object.keys(serverSettings).some(k => MIRROR_SET.has(k))

  if (!hasLocal && !hasSyncedMark && hasServer) {
    const applied = applyMirroredSettings(serverSettings, opts)
    if (applied > 0) {
      lastSyncedJson = snapshotOf(collectMirroredSettings())
      writeLocal(SYNCED_KEY, String(serverAt))
      toast(t('settings.restoredToast'))
      return 'restored'
    }
    return 'noop'
  }

  if (hasLocal && serverAt === 0) {
    const at = Date.now()
    try {
      await api('PUT', APP_SETTINGS_PATH, { at, settings: local }, { profile: false })
      lastSyncedJson = snapshotOf(local)
      writeLocal(SYNCED_KEY, String(at))
      return 'seeded'
    } catch {
      return 'failed'
    }
  }

  lastSyncedJson = snapshotOf(local)
  if (hasLocal && !hasSyncedMark) {
    writeLocal(SYNCED_KEY, String(serverAt || Date.now()))
  }
  return 'noop'
}

export function resetSettingsSyncForTest(): void {
  cancelSettingsMirror()
  lastSyncedJson = null
  syncedThisLaunch = false
}

registerSettingsMirror(scheduleSettingsMirror)

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') cancelSettingsMirror()
  })
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', cancelSettingsMirror)
}
