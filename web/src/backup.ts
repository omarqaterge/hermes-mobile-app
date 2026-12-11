// Export, inspect, and restore Hermux .tar.gz backups from Settings.
// Works both through the Android native bridge (JSON base64 over httpAsync) and in desktop/E2E
// browsers (raw gzip/octet-stream over /__api).
import { ApiError, api } from './api'
import { loadProfiles, loadSessions } from './gateway'
import { modelsChanged } from './modelcache'
import { clearProviderUsageCache } from './provider-usage'
import { applyMirroredSettings, collectMirroredSettings } from './settings-sync'

export const MAX_BACKUP_BYTES = 50 * 1024 * 1024
export const BACKUP_EXPORT_PATH = '/api/plugins/hermes-mobile/backup/export'
export const BACKUP_INSPECT_PATH = '/api/plugins/hermes-mobile/backup/inspect'
export const BACKUP_IMPORT_PATH = '/api/plugins/hermes-mobile/backup/import'

export interface BackupPreview {
  valid: boolean
  files: number
  chats_db: boolean
  memories: number
  skills: number
  profiles: string[]
  has_keys: boolean
  has_app_settings: boolean
  skipped: number
  size_bytes: number
}

export interface BackupImportResult {
  ok: boolean
  restored_files: number
  skipped: number
  profiles: string[]
  restored_keys: boolean
  app_settings: Record<string, string> | null
}

interface NativeExportResponse {
  filename?: string
  data_base64?: string
  size_bytes?: number
}

function hasNativeHttp(): boolean {
  return Boolean(typeof window !== 'undefined' && (window.HermesAndroid as unknown as { httpAsync?: unknown } | undefined)?.httpAsync)
}

export function defaultBackupFilename(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `hermux-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.tar.gz`
}

export function filenameFromDisposition(header: string | null, fallback = defaultBackupFilename()): string {
  if (!header) return fallback
  const m = header.match(/filename="?([^";\r\n]+)"?/i)
  const name = m?.[1]?.trim()
  if (!name || /[/\\]/.test(name)) return fallback
  return name
}

export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function summarizePreview(p: BackupPreview): string[] {
  const items: string[] = []
  items.push(p.chats_db ? 'Chats database included' : 'No chats database')
  items.push(p.memories === 1 ? '1 memory file' : `${p.memories} memory files`)
  items.push(p.skills === 1 ? '1 skill file' : `${p.skills} skill files`)
  items.push(p.profiles.length ? `Profiles: ${p.profiles.join(', ')}` : 'Default profile only')
  if (p.has_app_settings) items.push('App settings included')
  items.push(p.has_keys ? 'API keys and sign-ins present' : 'No API keys or sign-ins')
  if (p.skipped > 0) items.push(`${p.skipped} unsupported ${p.skipped === 1 ? 'entry' : 'entries'} will be skipped`)
  return items
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunks: string[] = []
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)))
  }
  return btoa(chunks.join(''))
}

function base64ToBlob(b64: string, type = 'application/gzip'): Blob {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return new Blob([out], { type })
}

async function parseErrorResponse(r: Response): Promise<ApiError> {
  const text = await r.text().catch(() => '')
  let detail = ''
  try {
    const parsed = text ? (JSON.parse(text) as { detail?: unknown }) : null
    if (typeof parsed?.detail === 'string') detail = parsed.detail
  } catch {
    /* ignore */
  }
  return new ApiError(detail || `HTTP ${r.status}`, r.status)
}

/** Export a .tar.gz backup of ~/.hermes plus mirrored non-secret app settings and trigger download. */
export async function exportBackup(includeKeys: boolean): Promise<{ filename: string; sizeBytes: number }> {
  const settings = collectMirroredSettings()
  if (hasNativeHttp()) {
    const res = await api<NativeExportResponse>(
      'POST',
      BACKUP_EXPORT_PATH,
      { include_keys: includeKeys, settings, encoding: 'base64' },
      { profile: false }
    )
    if (!res?.data_base64) throw new ApiError('Empty backup response', 500)
    const filename = res.filename || defaultBackupFilename()
    const blob = base64ToBlob(res.data_base64, 'application/gzip')
    triggerBlobDownload(blob, filename)
    return { filename, sizeBytes: res.size_bytes ?? blob.size }
  }

  const r = await fetch(`/__api${BACKUP_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ include_keys: includeKeys, settings })
  })
  if (!r.ok) throw await parseErrorResponse(r)
  const blob = await r.blob()
  const filename = filenameFromDisposition(r.headers.get('content-disposition'))
  triggerBlobDownload(blob, filename)
  return { filename, sizeBytes: blob.size }
}

/** Upload a backup file for server-side validation and content preview (no disk changes). */
export async function inspectBackup(file: File): Promise<BackupPreview> {
  if (!file.size) throw new ApiError('The selected backup file is empty.', 400)
  if (file.size > MAX_BACKUP_BYTES) throw new ApiError('Backup file exceeds the 50 MB limit.', 413)

  if (hasNativeHttp()) {
    const data_base64 = await fileToBase64(file)
    return api<BackupPreview>('POST', BACKUP_INSPECT_PATH, { data_base64 }, { profile: false })
  }

  const r = await fetch(`/__api${BACKUP_INSPECT_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file
  })
  if (!r.ok) throw await parseErrorResponse(r)
  return (await r.json()) as BackupPreview
}

/** Apply restored allowlisted app settings and refresh live caches/lists after a successful import. */
export function applyImportedState(res: BackupImportResult): void {
  if (res.app_settings && typeof res.app_settings === 'object') {
    applyMirroredSettings(res.app_settings)
  }
  modelsChanged()
  clearProviderUsageCache()
  void loadProfiles().catch(() => {})
  void loadSessions().catch(() => {})
}

/** Restore a validated backup archive into ~/.hermes (keys off by default) and sync client state. */
export async function importBackup(file: File, restoreKeys: boolean): Promise<BackupImportResult> {
  if (!file.size) throw new ApiError('The selected backup file is empty.', 400)
  if (file.size > MAX_BACKUP_BYTES) throw new ApiError('Backup file exceeds the 50 MB limit.', 413)

  const path = `${BACKUP_IMPORT_PATH}?restore_keys=${restoreKeys ? 'true' : 'false'}`
  let res: BackupImportResult
  if (hasNativeHttp()) {
    const data_base64 = await fileToBase64(file)
    res = await api<BackupImportResult>('POST', path, { data_base64 }, { profile: false })
  } else {
    const r = await fetch(`/__api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file
    })
    if (!r.ok) throw await parseErrorResponse(r)
    res = (await r.json()) as BackupImportResult
  }

  applyImportedState(res)
  return res
}
