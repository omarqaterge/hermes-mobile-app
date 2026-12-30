// Shared chat menu header (title + inline rename), used by SessionList.tsx and lazy ChatMenu.tsx.
import { useState, type ReactNode } from 'react'
import { haptic } from '../bridge'
import { errText, renameStored } from '../gateway'
import { useLang } from '../i18n'
import { toast } from '../store'
import { Icon } from './icons'
import { Title, keepBranch, plainTitle } from './Title'
import { MenuHeader } from './ui'

/** The chat's title (the branch icon for a branch), the dim line under it, and the Rename button (a pencil), which swaps
 *  the header for the field "Chat title" and Save. Save closes the menu (`onDone`) and renames through the dashboard,
 *  keeping a branch's mark; toast "Renamed". */
export function ChatMenuHeader({ id, title, fallback, sub, onDone }: { id: string; title?: string | null; fallback: string; sub?: ReactNode; onDone: () => void }) {
  const { t } = useLang()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(plainTitle(title))
  if (editing)
    return (
      <form
        className="menu-rename"
        onSubmit={e => {
          e.preventDefault()
          onDone()
          renameStored(id, keepBranch(title, draft.trim()))
            .then(() => toast('Renamed'))
            .catch(err => toast(errText(err), 'error'))
        }}
      >
        <input className="sheet-input" autoFocus aria-label={t('chatMenu.chatTitle')} value={draft} onChange={e => setDraft(e.target.value)} placeholder={t('chatMenu.chatTitle')} />
        <button className="btn" type="submit">
          {t('common.save')}
        </button>
      </form>
    )
  return (
    <MenuHeader
      title={<Title text={title} fallback={fallback} />}
      sub={sub}
      action={
        <button
          className="icon-btn menu-head-btn"
          aria-label={t('chatMenu.rename')}
          onClick={() => {
            haptic()
            setEditing(true)
          }}
        >
          <Icon n="pencil" />
        </button>
      }
    />
  )
}
