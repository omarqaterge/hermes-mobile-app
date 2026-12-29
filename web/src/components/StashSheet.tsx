import { useEffect, useRef, useState } from 'react'
import { useBackHandler } from '../backstack'
import { haptic } from '../bridge'
import { useLang } from '../i18n'
import type { Stash } from '../stash'
import { getState } from '../store'
import { ago } from '../unread'
import { Icon } from './icons'
import { plainTitle } from './Title'
import { IconChip } from './ui'
import { useSheetDrag } from './useSheetDrag'

/** Bottom sheet for reusable stashed prompts: tap to load into the composer, edit inline, delete one, or clear all. */
export function StashSheet({
  items,
  onSelect,
  onEdit,
  onDelete,
  onClearAll,
  onClose
}: {
  items: Stash[]
  onSelect: (id: string) => void
  onEdit: (id: string, text: string) => void
  onDelete: (id: string) => void
  onClearAll: () => void | Promise<void>
  onClose: () => void
}) {
  const { t } = useLang()
  const drag = useSheetDrag(onClose)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const cancelEdit = () => {
    setEditingId(null)
    setDraft('')
  }
  useBackHandler(() => {
    if (editingId) cancelEdit()
    else onClose()
  })

  return (
    <div className="sheet-backdrop picker-backdrop" onClick={onClose}>
      <div
        className="sheet picker stash-sheet"
        role="dialog"
        aria-label={t('composer.stashedDrafts')}
        ref={drag.ref}
        {...drag.bind}
        onClick={e => e.stopPropagation()}
      >
        <div className="sheet-grip" />
        <div className="sheet-title">{t('composer.stashedDrafts')}</div>
        <div className="picker-list">
          {items.length > 0 && (
            <div className="picker-card">
              {items.map(st => (
                <StashItemRow
                  key={st.id}
                  st={st}
                  editing={editingId === st.id}
                  draft={editingId === st.id ? draft : st.text}
                  onDraftChange={setDraft}
                  onSelect={() => {
                    haptic()
                    onSelect(st.id)
                  }}
                  onStartEdit={() => {
                    haptic()
                    setEditingId(st.id)
                    setDraft(st.text)
                  }}
                  onCancelEdit={cancelEdit}
                  onSaveEdit={() => {
                    const next = draft.trim()
                    if (!next) return
                    haptic()
                    onEdit(st.id, next)
                    cancelEdit()
                  }}
                  onDelete={() => {
                    haptic()
                    if (editingId === st.id) cancelEdit()
                    onDelete(st.id)
                  }}
                />
              ))}
            </div>
          )}
          {items.length > 0 && (
            <div className="picker-card">
              <button
                type="button"
                className="picker-opt danger"
                onClick={() => {
                  haptic()
                  void onClearAll()
                }}
              >
                <IconChip tone="red">trash</IconChip>
                <span className="set-text">
                  <span className="set-title">{t('composer.clearStashedDrafts')}</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function StashItemRow({
  st,
  editing,
  draft,
  onDraftChange,
  onSelect,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete
}: {
  st: Stash
  editing: boolean
  draft: string
  onDraftChange: (text: string) => void
  onSelect: () => void
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: () => void
  onDelete: () => void
}) {
  const { t } = useLang()
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ta.current
    if (!editing || !el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [editing, draft])
  useEffect(() => {
    const el = ta.current
    if (!editing || !el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [editing])

  if (editing) {
    return (
      <div className="stash-item editing">
        <div className="stash-edit">
          <textarea
            ref={ta}
            className="edit-box"
            aria-label="Stashed prompt text"
            value={draft}
            autoFocus
            onChange={e => onDraftChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onCancelEdit()
              } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                onSaveEdit()
              }
            }}
          />
          <div className="edit-bar">
            <button type="button" className="edit-cancel" onClick={onCancelEdit}>
              {t('common.cancel')}
            </button>
            <button type="button" className="edit-send" disabled={!draft.trim()} onClick={onSaveEdit}>
              {t('common.save')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const preview = (st.text.trim().split('\n')[0] || '').slice(0, 60)
  const chatTitle = st.chat && plainTitle(getState().sessions.find(x => x.id === st.chat)?.title)
  const sub = `${ago(st.at)} · ${chatTitle || t('drawer.newChat')}`

  return (
    <div className="stash-item">
      <div className="stash-row">
        <button type="button" className="picker-opt stash-pick" onClick={onSelect}>
          <span className="set-text">
            <span className="set-title">{preview}</span>
            <span className="set-sub">{sub}</span>
          </span>
        </button>
        <div className="stash-actions">
          <button
            type="button"
            className="icon-btn stash-action"
            aria-label="Edit stashed prompt"
            onClick={e => {
              e.stopPropagation()
              onStartEdit()
            }}
          >
            <Icon n="pencil" size={17} />
          </button>
          <button
            type="button"
            className="icon-btn stash-action danger"
            aria-label="Delete stashed prompt"
            onClick={e => {
              e.stopPropagation()
              onDelete()
            }}
          >
            <Icon n="trash" size={17} />
          </button>
        </div>
      </div>
    </div>
  )
}
