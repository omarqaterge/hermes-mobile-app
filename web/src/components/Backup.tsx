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
import { useLang } from '../i18n'
import { toast } from '../store'
import { Sheet } from './Screens'
import { Row, Section, ToggleRow } from './ui'

export function BackupSection() {
  const { t } = useLang()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Section title={t('settings.section.backup')} footer={t('backup.footer')}>
        <Row
          icon="save"
          tone="blue"
          title={t('backup.title')}
          sub={t('backup.rowSub')}
          chevron
          onClick={() => setOpen(true)}
        />
      </Section>
      {open && <BackupSheet onClose={() => setOpen(false)} />}
    </>
  )
}

export function BackupSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang()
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
      const res = await exportBackup(includeKeys)
      if (res.cancelled) return
      toast(res.location ? t('backup.savedToToast', { location: res.location }) : t('backup.savedToast'))
    } catch (e) {
      const msg = errText(e)
      setErr(msg)
      toast(t('backup.saveError', { msg }), 'error', 6000)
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
      toast(t('backup.invalidBackup', { msg }), 'error', 6000)
    } finally {
      setInspecting(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const onRestore = async () => {
    if (busy || !file || !preview) return
    haptic()
    const ok = await confirmDialog({
      title: t('backup.restoreConfirmTitle'),
      message: t('backup.restoreConfirmMsg'),
      confirmLabel: t('backup.restoreBtn'),
      danger: true
    })
    if (!ok) return
    setRestoring(true)
    setErr('')
    try {
      await importBackup(file, preview.has_keys && restoreKeys)
      toast(t('backup.restoredToast'))
      setFile(null)
      setPreview(null)
      setRestoreKeys(false)
    } catch (e) {
      const msg = errText(e)
      setErr(msg)
      toast(t('backup.restoreError', { msg }), 'error', 6000)
    } finally {
      setRestoring(false)
    }
  }

  const summary = preview ? summarizePreview(preview) : []

  return (
    <Sheet title={t('backup.title')} onClose={onClose} tall={false}>
      <div className="sheet-scroll backup-sheet">
        <Section title={t('backup.saveSection')}>
          <ToggleRow
            icon="key"
            tone="gold"
            title={t('backup.includeKeys')}
            sub={t('backup.includeKeysSub')}
            on={includeKeys}
            onChange={setIncludeKeys}
          />
          <div className="backup-action-row">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void onSave()}>
              {saving ? t('backup.saving') : t('backup.saveBtn')}
            </button>
          </div>
        </Section>

        <Section title={t('backup.restoreSection')}>
          <input
            ref={fileRef}
            type="file"
            accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
            aria-label={t('backup.fileInputAria')}
            hidden
            onChange={e => void onFileSelected(e.target.files?.[0] ?? null)}
          />
          <div className="backup-action-row">
            <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
              {inspecting ? t('backup.inspecting') : t('backup.chooseFile')}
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
                {preview.files === 1 ? t('backup.previewFilesOne') : t('backup.previewFilesMany', { count: preview.files })}
                {preview.unpacked_bytes != null && preview.unpacked_bytes > 0
                  ? ` · ${t('backup.previewUnpackedSize', { size: formatBackupSize(preview.unpacked_bytes) })}`
                  : ''}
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
              title={t('backup.alsoRestoreKeys')}
              sub={t('backup.alsoRestoreKeysSub')}
              on={restoreKeys}
              onChange={setRestoreKeys}
            />
          )}

          {preview && file && (
            <div className="backup-action-row">
              <button type="button" className="btn danger-solid" disabled={busy} onClick={() => void onRestore()}>
                {restoring ? t('backup.restoring') : t('backup.restoreBtn')}
              </button>
            </div>
          )}
        </Section>
      </div>
      <div className="sheet-actions">
        <button type="button" className="btn" disabled={restoring} onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </Sheet>
  )
}
