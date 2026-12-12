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
import { applyLang } from './i18n'
import { getState, setState } from './store'

describe('settings-sync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    apiMock.mockReset()
    localStorage.clear()
    resetSettingsSyncForTest()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-oled')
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
    localStorage.setItem('hm.yolo.v1', '{"s-1":true}')
    localStorage.setItem('hm.drafts.v1', '{"s-1":"secret"}')
    localStorage.setItem('hm.outbox.v1', '{"text":"secret"}')

    expect(collectMirroredSettings()).toEqual({ 'hm.theme': 'oled' })
  })

  it('auto-restores settings on fresh APK reinstall and shows a toast', async () => {
    const onProfile = vi.fn()
    apiMock.mockResolvedValueOnce({
      at: 1700000000000,
      settings: {
        'hm.theme': 'oled',
        'hm.textScale': '1.2',
        'hm.favModels.v1': JSON.stringify([{ p: 'anthropic', m: 'claude-sonnet-4-5' }]),
        'hm.profile': 'work',
        'hm.yolo.v1': '{"s-1":true}'
      }
    })

    const outcome = await syncSettingsOnConnect({ onProfile })
    expect(outcome).toBe('restored')
    expect(localStorage.getItem('hm.theme')).toBe('oled')
    expect(localStorage.getItem('hm.textScale')).toBe('1.2')
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
    expect(localStorage.getItem(SYNCED_KEY)).toBe('1700000000000')
    expect(document.documentElement.dataset.theme).toBe('oled')
    expect(getState().textScale).toBe(1.2)
    expect(document.documentElement.style.getPropertyValue('--scale')).toBe('1.2')
    expect(onProfile).toHaveBeenCalledWith('work')
    expect(getState().toasts.some(t => t.text === 'Your Hermux settings were restored.')).toBe(true)
  })

  it('never overwrites an established install with server data', async () => {
    localStorage.setItem('hm.theme', 'light')
    apiMock.mockResolvedValueOnce({
      at: 1700000000000,
      settings: { 'hm.theme': 'oled', 'hm.textScale': '1.35' }
    })

    const outcome = await syncSettingsOnConnect()
    expect(outcome).toBe('noop')
    expect(localStorage.getItem('hm.theme')).toBe('light')
    expect(localStorage.getItem('hm.textScale')).toBeNull()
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
      'hm.lang': 'xx-invalid',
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
    expect(localStorage.getItem('hm.lang')).toBeNull()
    expect(localStorage.getItem('hm.favModels.v1')).toBeNull()
    expect(localStorage.getItem('hm.tts')).toBeNull()
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
  })

  it('applies valid hm.lang immediately when restored', () => {
    const count = applyMirroredSettings({ 'hm.lang': 'ar' })
    expect(count).toBe(1)
    expect(localStorage.getItem('hm.lang')).toBe('ar')
    expect(document.documentElement.lang).toBe('ar')
    expect(document.documentElement.dir).toBe('rtl')
  })

  it('fails open quietly when older plugin returns 404', async () => {
    apiMock.mockRejectedValueOnce(new Error('HTTP 404'))
    const outcome = await syncSettingsOnConnect()
    expect(outcome).toBe('failed')
    expect(getState().toasts).toHaveLength(0)
  })
})
