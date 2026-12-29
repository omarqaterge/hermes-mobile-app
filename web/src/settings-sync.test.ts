// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.fn()
vi.mock('./api', () => ({
  api: (...args: unknown[]) => apiMock(...args)
}))

import {
  MIRROR_KEYS,
  SYNCED_KEY,
  applyMirroredSettings,
  collectMirroredSettings,
  resetSettingsSyncForTest,
  scheduleSettingsMirror,
  syncSettingsOnConnect
} from './settings-sync'
import { getState, setState } from './store'
import { applyLang } from './i18n'
import { glassOn, motionLevel } from './motion'
import { modelBarMode, resetTrayForTests } from './tray'

describe('settings-sync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    apiMock.mockReset()
    localStorage.clear()
    resetSettingsSyncForTest()
    resetTrayForTests()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-oled')
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.removeAttribute('data-motion')
    document.documentElement.removeAttribute('dir')
    document.documentElement.removeAttribute('lang')
    document.documentElement.style.removeProperty('--scale')
    applyLang('en')
    setState({
      conn: 'open',
      profile: 'default',
      profiles: [
        { name: 'default', is_default: true, path: '/root/.hermes' },
        { name: 'work', is_default: false, path: '/root/.hermes/profiles/work' }
      ],
      textScale: 1,
      toasts: []
    })
  })

  afterEach(() => {
    resetSettingsSyncForTest()
    vi.useRealTimers()
  })

  it('excludes hm.yolo.v1, approval keys, caches, and drafts from MIRROR_KEYS and collection', () => {
    expect(MIRROR_KEYS).not.toContain('hm.yolo.v1')
    expect(MIRROR_KEYS).not.toContain('hm.drafts.v1')
    expect(MIRROR_KEYS).not.toContain('hm.outbox.v1')
    expect(MIRROR_KEYS).not.toContain('hm.chatcache.v1')

    localStorage.setItem('hm.theme', 'oled')
    localStorage.setItem('hm.glass', '0')
    localStorage.setItem('hm.motion', 'reduced')
    localStorage.setItem('hm.scrubHaptic', '25')
    localStorage.setItem('hm.modelBar', 'open')
    localStorage.setItem('hm.yolo.v1', '{"s-1":true}')
    localStorage.setItem('hm.drafts.v1', '{"s-1":"secret"}')
    localStorage.setItem('hm.outbox.v1', '{"text":"secret"}')

    expect(collectMirroredSettings()).toEqual({
      'hm.theme': 'oled',
      'hm.glass': '0',
      'hm.motion': 'reduced',
      'hm.scrubHaptic': '25',
      'hm.modelBar': 'open'
    })
  })

  it('auto-restores settings (including glass, motion, modelBar) on fresh APK reinstall and shows a toast', async () => {
    const onProfile = vi.fn()
    apiMock.mockResolvedValueOnce({
      at: 1700000000000,
      settings: {
        'hm.theme': 'oled',
        'hm.textScale': '1.2',
        'hm.glass': '0',
        'hm.motion': 'reduced',
        'hm.scrubHaptic': 'strong',
        'hm.modelBar': 'open',
        'hm.favModels.v1': JSON.stringify([{ p: 'anthropic', m: 'claude-sonnet-4-5' }]),
        'hm.profile': 'work',
        'hm.yolo.v1': '{"s-1":true}'
      }
    })

    const outcome = await syncSettingsOnConnect({ onProfile })
    expect(outcome).toBe('restored')
    expect(localStorage.getItem('hm.theme')).toBe('oled')
    expect(localStorage.getItem('hm.textScale')).toBe('1.2')
    expect(localStorage.getItem('hm.glass')).toBe('0')
    expect(localStorage.getItem('hm.motion')).toBe('reduced')
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('70')
    expect(localStorage.getItem('hm.modelBar')).toBe('open')
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
    expect(localStorage.getItem(SYNCED_KEY)).toBe('1700000000000')
    expect(document.documentElement.dataset.theme).toBe('oled')
    expect(document.documentElement.dataset.glass).toBe('off')
    expect(document.documentElement.dataset.motion).toBe('reduced')
    expect(glassOn()).toBe(false)
    expect(motionLevel()).toBe('reduced')
    expect(modelBarMode()).toBe('open')
    expect(getState().textScale).toBe(1.2)
    expect(document.documentElement.style.getPropertyValue('--scale')).toBe('1.2')
    expect(onProfile).toHaveBeenCalledWith('work')
    expect(getState().toasts.some(t => t.text === 'Your Hermux settings were restored.')).toBe(true)
  })

  it('never overwrites an established install with server data', async () => {
    localStorage.setItem('hm.theme', 'light')
    apiMock.mockResolvedValueOnce({
      at: 1700000000000,
      settings: { 'hm.theme': 'oled', 'hm.textScale': '1.35', 'hm.glass': '0' }
    })

    const outcome = await syncSettingsOnConnect()
    expect(outcome).toBe('noop')
    expect(localStorage.getItem('hm.theme')).toBe('light')
    expect(localStorage.getItem('hm.textScale')).toBeNull()
    expect(localStorage.getItem('hm.glass')).toBeNull()
    expect(getState().toasts).toHaveLength(0)
  })

  it('seeds server once when established install has local settings and server at === 0', async () => {
    localStorage.setItem('hm.theme', 'light')
    localStorage.setItem('hm.textScale', '1.1')
    apiMock
      .mockResolvedValueOnce({ at: 0, settings: {} })
      .mockResolvedValueOnce({ at: 12345, settings: { 'hm.theme': 'light', 'hm.textScale': '1.1' } })

    const outcome = await syncSettingsOnConnect()
    expect(outcome).toBe('seeded')
    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(apiMock.mock.calls[1][0]).toBe('PUT')
    expect(apiMock.mock.calls[1][1]).toBe('/api/plugins/hermes-mobile/app-settings')
    expect((apiMock.mock.calls[1][2] as { settings: Record<string, string> }).settings).toEqual({
      'hm.theme': 'light',
      'hm.textScale': '1.1'
    })
    expect(localStorage.getItem(SYNCED_KEY)).toBeTruthy()
  })

  it('debounces PUT on setting changes and skips when unchanged or offline', async () => {
    apiMock.mockResolvedValue({ at: 1000, settings: {} })

    localStorage.setItem('hm.theme', 'oled')
    scheduleSettingsMirror()
    localStorage.setItem('hm.textScale', '1.1')
    scheduleSettingsMirror()

    expect(apiMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock.mock.calls[0][0]).toBe('PUT')
    expect((apiMock.mock.calls[0][2] as { settings: Record<string, string> }).settings).toEqual({
      'hm.theme': 'oled',
      'hm.textScale': '1.1'
    })

    // Calling again with no change does not trigger another PUT
    scheduleSettingsMirror()
    await vi.advanceTimersByTimeAsync(2000)
    expect(apiMock).toHaveBeenCalledTimes(1)

    // Offline skips scheduling
    setState({ conn: 'closed' })
    localStorage.setItem('hm.theme', 'light')
    scheduleSettingsMirror()
    await vi.advanceTimersByTimeAsync(2000)
    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('ignores malformed JSON and invalid values in applyMirroredSettings', () => {
    const count = applyMirroredSettings({
      'hm.theme': 'not-a-theme',
      'hm.glass': 'maybe',
      'hm.motion': 'turbo',
      'hm.scrubHaptic': 'extreme',
      'hm.modelBar': 'floating',
      'hm.textScale': 'NaN',
      'hm.favModels.v1': '{broken json',
      'hm.customModels.v1': '{"not":"array"}',
      'hm.tts': '[1,2,3]',
      'hm.autoread.chats': 'not-json',
      'hm.yolo.v1': '{"s-1":true}',
      'hm.live.pause': '3.5'
    })
    expect(count).toBe(1)
    expect(localStorage.getItem('hm.live.pause')).toBe('3.5')
    expect(localStorage.getItem('hm.theme')).toBeNull()
    expect(localStorage.getItem('hm.glass')).toBeNull()
    expect(localStorage.getItem('hm.motion')).toBeNull()
    expect(localStorage.getItem('hm.scrubHaptic')).toBeNull()
    expect(localStorage.getItem('hm.modelBar')).toBeNull()

    // Out-of-range numeric scrub haptic values are rejected; valid numeric and legacy values migrate cleanly
    expect(applyMirroredSettings({ 'hm.scrubHaptic': '-5' })).toBe(0)
    expect(applyMirroredSettings({ 'hm.scrubHaptic': '101' })).toBe(0)
    expect(applyMirroredSettings({ 'hm.scrubHaptic': 'light' })).toBe(1)
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('15')
    expect(applyMirroredSettings({ 'hm.scrubHaptic': 'medium' })).toBe(1)
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('35')
    expect(applyMirroredSettings({ 'hm.scrubHaptic': 'off' })).toBe(1)
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('0')
    expect(applyMirroredSettings({ 'hm.scrubHaptic': '42' })).toBe(1)
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('42')
    expect(localStorage.getItem('hm.favModels.v1')).toBeNull()
    expect(localStorage.getItem('hm.tts')).toBeNull()
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
  })

  it('validates and applies hm.lang immediately on restore while rejecting invalid values', () => {
    expect(applyMirroredSettings({ 'hm.lang': 'xx-invalid' })).toBe(0)
    expect(localStorage.getItem('hm.lang')).toBeNull()

    expect(applyMirroredSettings({ 'hm.lang': 'ar' })).toBe(1)
    expect(localStorage.getItem('hm.lang')).toBe('ar')
    expect(document.documentElement.dir).toBe('rtl')
    expect(document.documentElement.lang).toBe('ar')

    applyLang('en')
  })

  it('fails open quietly when older plugin returns 404', async () => {
    apiMock.mockRejectedValueOnce(new Error('HTTP 404'))
    const outcome = await syncSettingsOnConnect()
    expect(outcome).toBe('failed')
    expect(getState().toasts).toHaveLength(0)
  })
})
