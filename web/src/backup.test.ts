// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyImportedState,
  defaultBackupFilename,
  exportBackup,
  filenameFromDisposition,
  formatBackupSize,
  importBackup,
  inspectBackup,
  MAX_BACKUP_BYTES,
  summarizePreview,
  type BackupPreview
} from './backup'
import { applyLang } from './i18n'
import { searchSettings } from './settings-search'

describe('backup helpers', () => {
  it('formats sizes cleanly across B, KB, MB', () => {
    expect(formatBackupSize(0)).toBe('0 B')
    expect(formatBackupSize(512)).toBe('512 B')
    expect(formatBackupSize(2048)).toBe('2.0 KB')
    expect(formatBackupSize(5 * 1024 * 1024)).toBe('5.0 MB')
  })

  it('builds a deterministic backup filename and parses Content-Disposition safely', () => {
    const dt = new Date(2026, 11, 11, 9, 5, 7)
    expect(defaultBackupFilename(dt)).toBe('hermux-backup-20261211-090507.tar.gz')
    expect(filenameFromDisposition('attachment; filename="hermux-backup-20261211-090507.tar.gz"', 'fallback.tar.gz')).toBe(
      'hermux-backup-20261211-090507.tar.gz'
    )
    expect(filenameFromDisposition('attachment; filename="../evil.tar.gz"', 'fallback.tar.gz')).toBe('fallback.tar.gz')
    expect(filenameFromDisposition(null, 'fallback.tar.gz')).toBe('fallback.tar.gz')
  })

  it('summarizes preview counts and skipped entries clearly', () => {
    const p: BackupPreview = {
      valid: true,
      files: 12,
      chats_db: true,
      memories: 2,
      skills: 1,
      profiles: ['work'],
      has_keys: true,
      has_app_settings: true,
      skipped: 3,
      size_bytes: 4096
    }
    const lines = summarizePreview(p)
    expect(lines).toContain('Chats database included')
    expect(lines).toContain('2 memory files')
    expect(lines).toContain('1 skill file')
    expect(lines).toContain('Profiles: work')
    expect(lines).toContain('App settings included')
    expect(lines).toContain('API keys and sign-ins present')
    expect(lines).toContain('3 unsupported entries will be skipped')
  })

  it('localizes preview summary lines when switched to Arabic', () => {
    applyLang('ar')
    try {
      const lines = summarizePreview({
        valid: true,
        files: 4,
        chats_db: true,
        memories: 2,
        skills: 1,
        profiles: [],
        has_keys: false,
        has_app_settings: true,
        skipped: 0,
        size_bytes: 2048,
        unpacked_bytes: 8192
      })
      expect(lines).toContain('قاعدة بيانات المحادثات مضمّنة')
      expect(lines).toContain('2 ملفات ذاكرة')
      expect(lines).toContain('ملف مهارة واحد')
      expect(lines).toContain('الملف الشخصي الافتراضي فقط')
      expect(lines).toContain('إعدادات التطبيق مضمّنة')
      expect(lines).toContain('بدون مفاتيح API أو تسجيلات دخول')
    } finally {
      applyLang('en')
    }
  })

  it('finds Backup & restore under About & help via Settings search keywords', () => {
    for (const q of ['backup', 'restore', 'import', 'export']) {
      const hit = searchSettings(q).find(h => h.title === 'Backup & restore')
      expect(hit).toBeDefined()
      expect(hit?.page).toBe('about')
      expect(hit?.where).toBe('About & help → Backup')
    }
  })

  it('finds Vibration strength under Appearance → Effects via Settings search keywords', () => {
    for (const q of ['vibration strength', 'haptic', 'scrub bar', 'chat scrub', 'reasoning slider']) {
      const hit = searchSettings(q).find(h => h.title === 'Vibration strength')
      expect(hit).toBeDefined()
      expect(hit?.page).toBe('appearance')
      expect(hit?.where).toBe('Appearance → Effects')
    }
  })
})

describe('backup import client sync & validation', () => {
  const origFetch = globalThis.fetch

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    vi.restoreAllMocks()
  })

  it('rejects empty or oversized files before uploading', async () => {
    const empty = new File([], 'empty.tar.gz', { type: 'application/gzip' })
    await expect(inspectBackup(empty)).rejects.toThrow(/empty/i)

    const huge = { size: MAX_BACKUP_BYTES + 1, name: 'huge.tar.gz' } as File
    await expect(inspectBackup(huge)).rejects.toThrow(/50 MB/i)
    await expect(importBackup(huge, false)).rejects.toThrow(/50 MB/i)
  })

  it('applies allowlisted app_settings (including glass/motion) and never writes hm.yolo.v1', () => {
    applyImportedState({
      ok: true,
      restored_files: 5,
      skipped: 0,
      profiles: [],
      restored_keys: false,
      app_settings: {
        'hm.theme': 'light',
        'hm.textScale': '1.2',
        'hm.glass': '0',
        'hm.motion': 'reduced',
        'hm.scrubHaptic': 'strong',
        'hm.yolo.v1': '{"s-1":true}',
        'unknown.key': 'nope'
      } as Record<string, string>
    })
    expect(localStorage.getItem('hm.theme')).toBe('light')
    expect(localStorage.getItem('hm.textScale')).toBe('1.2')
    expect(localStorage.getItem('hm.glass')).toBe('0')
    expect(localStorage.getItem('hm.motion')).toBe('reduced')
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('70')
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
    expect(localStorage.getItem('unknown.key')).toBeNull()

    // Numeric hm.scrubHaptic values restore directly and out-of-range values are rejected
    applyImportedState({
      ok: true,
      restored_files: 1,
      skipped: 0,
      profiles: [],
      restored_keys: false,
      app_settings: { 'hm.scrubHaptic': '42' }
    })
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('42')
    applyImportedState({
      ok: true,
      restored_files: 1,
      skipped: 0,
      profiles: [],
      restored_keys: false,
      app_settings: { 'hm.scrubHaptic': '150' }
    })
    expect(localStorage.getItem('hm.scrubHaptic')).toBe('42')
  })
})

describe('exportBackup native bridge and browser fallback', () => {
  const origFetch = globalThis.fetch
  const origAndroid = window.HermesAndroid

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('hm.theme', 'oled')
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    window.HermesAndroid = origAndroid
    delete (window as unknown as Record<string, unknown>).__hmBackup
    vi.restoreAllMocks()
  })

  it('uses native saveBackup bridge on Android (success, cancel, and error)', async () => {
    const calls: Array<{ id: number; includeKeys: boolean; settings: string }> = []
    let nextResult: Record<string, unknown> = {
      ok: true,
      filename: 'hermux-backup-20261212-010203.tar.gz',
      location: 'Downloads/Hermux/hermux-backup-20261212-010203.tar.gz',
      sizeBytes: 4096
    }

    window.HermesAndroid = {
      saveBackup(id: number, includeKeys: boolean, appSettingsJson: string) {
        calls.push({ id, includeKeys, settings: appSettingsJson })
        const cb = (window as unknown as { __hmBackup?: (id: number, json: string) => void }).__hmBackup
        queueMicrotask(() => cb?.(id, JSON.stringify(nextResult)))
      }
    } as unknown as Window['HermesAndroid']

    const okRes = await exportBackup(false)
    expect(okRes).toEqual({
      filename: 'hermux-backup-20261212-010203.tar.gz',
      sizeBytes: 4096,
      location: 'Downloads/Hermux/hermux-backup-20261212-010203.tar.gz'
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].includeKeys).toBe(false)
    expect(JSON.parse(calls[0].settings)).toEqual({ 'hm.theme': 'oled' })

    // Cancelled SAF picker on API 26-28 resolves quietly without throwing
    nextResult = { ok: false, cancelled: true, filename: 'hermux-backup-20261212-010203.tar.gz' }
    const cancelRes = await exportBackup(true)
    expect(cancelRes.cancelled).toBe(true)
    expect(calls[1].includeKeys).toBe(true)

    // Failure rejects with the native error string
    nextResult = { ok: false, error: 'Storage full' }
    await expect(exportBackup(false)).rejects.toThrow('Storage full')
  })

  it('falls back to browser fetch + blob download outside the Android shell', async () => {
    window.HermesAndroid = undefined
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const bytes = new Uint8Array([31, 139, 8, 0, 1, 2, 3])
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: { 'content-disposition': 'attachment; filename="hermux-backup-20261212-000000.tar.gz"' }
      })
    ) as unknown as typeof fetch

    const res = await exportBackup(false)
    expect(res.filename).toBe('hermux-backup-20261212-000000.tar.gz')
    expect(res.sizeBytes).toBe(bytes.length)
    expect(res.location).toBeUndefined()
    expect(createUrl).toHaveBeenCalledTimes(1)
    expect(revokeUrl).not.toThrow()
  })
})
