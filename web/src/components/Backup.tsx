// Settings → About & help → Backup & restore: save and restore Hermux .tar.gz backups anytime (not only during Uninstall).
import { useRef, useState } from 'react'
import {
  exportBackup,
  formatBackupSize,
  importBackup,
  inspectBackup,
  summarizePreview,
  type BackupPreview
} from '../backup'
import { haptic } from '../bridge'
import { confirmDialog } from '../dialog'
import { errText } from '../gateway'
import { toast } from '../store'
import { Sheet } from './Screens'
import { Row, Section, ToggleRow } from './ui'

export function BackupSection() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Section title="Backup" footer="Save a backup file of your chats, memories, skills and settings, or restore one anytime.">
        <Row
          icon="save"
          tone="blue"
          title="Backup & restore"
          sub="Save or restore chats, memories, skills and settings"
          chevron
          onClick={() => setOpen(true)}
        />
      </Section>
      {open && <BackupSheet onClose={() => setOpen(false)} />}
    </>
  )
}

export function BackupSheet({ onClose }: { onClose: () => void }) {
  const [includeKeys, setIncludeKeys] = useState(false)
  const [saving, setSaving] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<BackupPreview | null>(null)
  const [restoreKeys, setRestoreKeys] = useState(false)
  const [err, setErr] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)

  const busy = saving || inspecting || restoring

  const onSave = async () => {
    if (busy) return
    haptic()
    setSaving(true)
    setErr('')
    try {
      await exportBackup(includeKeys)
      toast('Backup saved')
    } catch (e) {
      const msg = errText(e)
      setErr(msg)
      toast(`Couldn’t save backup: ${msg}`, 'error', 6000)
    } finally {
      setSaving(false)
    }
  }

  const onFileSelected = async (picked: File | null) => {
    if (!picked) return
    setFile(picked)
    setPreview(null)
    setRestoreKeys(false)
    setErr('')
    setInspecting(true)
    try {
      const res = await inspectBackup(picked)
      setPreview(res)
    } catch (e) {
      const msg = errText(e)
      setFile(null)
      setErr(msg)
      toast(`Invalid backup: ${msg}`, 'error', 6000)
    } finally {
      setInspecting(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const onRestore = async () => {
    if (busy || !file || !preview) return
    haptic()
    const ok = await confirmDialog({
      title: 'Restore this backup?',
      message: 'This replaces your current chats, memories, and settings with the backup.',
      confirmLabel: 'Restore backup',
      danger: true
    })
    if (!ok) return
    setRestoring(true)
    setErr('')
    try {
      await importBackup(file, preview.has_keys && restoreKeys)
      toast('Backup restored')
      setFile(null)
      setPreview(null)
      setRestoreKeys(false)
    } catch (e) {
      const msg = errText(e)
      setErr(msg)
      toast(`Couldn’t restore backup: ${msg}`, 'error', 6000)
    } finally {
      setRestoring(false)
    }
  }

  const summary = preview ? summarizePreview(preview) : []

  return (
    <Sheet title="Backup & restore" onClose={onClose}>
      <div className="sheet-scroll backup-sheet">
        <Section title="Save a backup">
          <ToggleRow
            icon="key"
            tone="gold"
            title="Include API keys and sign-ins"
            sub="Keep off unless moving to a trusted device"
            on={includeKeys}
            onChange={setIncludeKeys}
          />
          <div className="backup-action-row">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void onSave()}>
              {saving ? 'Saving…' : 'Save backup'}
            </button>
          </div>
        </Section>

        <Section title="Restore from backup">
          <input
            ref={fileRef}
            type="file"
            accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
            aria-label="Backup file"
            hidden
            onChange={e => void onFileSelected(e.target.files?.[0] ?? null)}
          />
          <div className="backup-action-row">
            <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
              {inspecting ? 'Inspecting…' : 'Choose backup file'}
            </button>
          </div>

          {err && <div className="backup-err">{err}</div>}

          {preview && file && (
            <div className="backup-preview">
              <div className="backup-preview-head">
                <span className="backup-preview-name">{file.name}</span>
                <span className="backup-preview-size">{formatBackupSize(preview.size_bytes)}</span>
              </div>
              <div className="backup-preview-meta">
                {preview.files} {preview.files === 1 ? 'file' : 'files'} ready to restore
              </div>
              <ul className="backup-preview-list">
                {summary.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          {preview?.has_keys && (
            <ToggleRow
              icon="key"
              tone="gold"
              title="Also restore API keys and sign-ins"
              sub="Off by default. Turn on only for a backup you trust"
              on={restoreKeys}
              onChange={setRestoreKeys}
            />
          )}

          {preview && file && (
            <div className="backup-action-row">
              <button type="button" className="btn danger-solid" disabled={busy} onClick={() => void onRestore()}>
                {restoring ? 'Restoring…' : 'Restore backup'}
              </button>
            </div>
          )}
        </Section>
      </div>
      <div className="sheet-actions">
        <button type="button" className="btn" disabled={restoring} onClick={onClose}>
          Close
        </button>
      </div>
    </Sheet>
  )
}
