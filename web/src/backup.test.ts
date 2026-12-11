// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyImportedState,
  defaultBackupFilename,
  filenameFromDisposition,
  formatBackupSize,
  importBackup,
  inspectBackup,
  MAX_BACKUP_BYTES,
  summarizePreview,
  type BackupPreview
} from './backup'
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

  it('finds Backup & restore under About & help via Settings search keywords', () => {
    for (const q of ['backup', 'restore', 'import', 'export']) {
      const hit = searchSettings(q).find(h => h.title === 'Backup & restore')
      expect(hit).toBeDefined()
      expect(hit?.page).toBe('about')
      expect(hit?.where).toBe('About & help → Backup')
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
        'hm.yolo.v1': '{"s-1":true}',
        'unknown.key': 'nope'
      } as Record<string, string>
    })
    expect(localStorage.getItem('hm.theme')).toBe('light')
    expect(localStorage.getItem('hm.textScale')).toBe('1.2')
    expect(localStorage.getItem('hm.glass')).toBe('0')
    expect(localStorage.getItem('hm.motion')).toBe('reduced')
    expect(localStorage.getItem('hm.yolo.v1')).toBeNull()
    expect(localStorage.getItem('unknown.key')).toBeNull()
  })
})
