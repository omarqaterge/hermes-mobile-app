import { useEffect, useRef, useState } from 'react'
import { drainQueue, errText, sendPrompt } from '../gateway'
import { haptic } from '../bridge'
import { clearQueue, editQueued, removeQueued, restoreFirst, setPaused, useQueue, type Queued } from '../queue'
import { toast, useStore } from '../store'
import { Icon } from './icons'
import { Linked } from './Linked'

/** Collapsible queued follow-up dock anchored above the composer inside `.bar-bottom` (returns null when empty). */
export function QueuedDock() {
  const chat = useStore(s => s.active?.storedId)
  const running = useStore(s => s.active?.running ?? false)
  const { items, paused } = useQueue(chat)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    setExpanded(false)
  }, [chat])

  useEffect(() => {
    if (!items.length) setExpanded(false)
  }, [items.length])

  if (!chat || !items.length) return null

  const toggle = () => {
    haptic()
    setExpanded(e => !e)
  }

  return (
    <div className={`queued-dock${paused ? ' paused' : ''}${expanded ? ' expanded' : ''}`}>
      <div className="queued-dock-bar">
        <button
          type="button"
          className="queued-dock-toggle"
          aria-expanded={expanded}
          aria-controls="queued-dock-list"
          onClick={toggle}
        >
          <span className="queued-dock-badge">
            <Icon n={paused ? 'pause' : 'clock'} size={14} />
            {paused ? (
              <>
                <span>Queue paused</span>
                <span className="queued-dock-count">{items.length}</span>
              </>
            ) : (
              <span>{`Queued · ${items.length}`}</span>
            )}
          </span>
          {!expanded && <span className="queued-dock-preview">{items[0].text}</span>}
        </button>
        <div className="queued-dock-bar-right">
          {paused && (
            <button
              type="button"
              className="queued-dock-resume"
              onClick={e => {
                e.stopPropagation()
                haptic()
                if (running) setPaused(chat, false)
                else drainQueue(chat, true)
              }}
            >
              <Icon n="play" size={12} />
              <span>Resume</span>
            </button>
          )}
          <button
            type="button"
            className="queued-dock-chev"
            aria-label={expanded ? 'Collapse queued messages' : 'Expand queued messages'}
            aria-expanded={expanded}
            aria-controls="queued-dock-list"
            onClick={toggle}
          >
            <Icon n="down" size={15} />
          </button>
        </div>
      </div>
      {expanded && (
        <div id="queued-dock-list" className="queued-dock-list">
          {items.map((q, i) => (
            <QueuedDockItem key={q.id} chat={chat} q={q} index={i} total={items.length} paused={paused} />
          ))}
          {items.length > 1 && (
            <div className="queued-dock-foot">
              <span className="queued-dock-foot-note">{`${items.length} queued · FIFO`}</span>
              <button
                type="button"
                className="queued-dock-clear"
                aria-label="Clear all queued messages"
                onClick={() => {
                  haptic()
                  clearQueue(chat)
                }}
              >
                Clear all
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function QueuedDockItem({
  chat,
  q,
  index,
  total,
  paused
}: {
  chat: string
  q: Queued
  index: number
  total: number
  paused: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(q.text)
  const ta = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ta.current
    if (!editing || !el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [editing, draft])

  const label = `Queued · ${index + 1} of ${total}`

  if (editing) {
    return (
      <div className="queued-dock-item editing">
        <div className="queued-dock-item-top">
          <span className="queued-dock-num" title={label} aria-label={label}>
            {index + 1}
          </span>
          <div className="queued-dock-edit">
            <textarea
              ref={ta}
              className="edit-box"
              value={draft}
              autoFocus
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setEditing(false)
                  setDraft(q.text)
                }
              }}
            />
            <div className="edit-bar">
              <button
                type="button"
                className="edit-cancel"
                onClick={() => {
                  setEditing(false)
                  setDraft(q.text)
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="edit-send"
                disabled={!draft.trim()}
                onClick={() => {
                  haptic()
                  editQueued(chat, q.id, draft.trim())
                  setEditing(false)
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="queued-dock-item">
      <div className="queued-dock-item-top">
        <span className="queued-dock-num" title={label} aria-label={label}>
          {index + 1}
        </span>
        <div className="queued-dock-text">
          <Linked text={q.text} />
        </div>
      </div>
      <div className="queued-dock-actions">
        {index === 0 ? (
          <span className="queued-dock-next">{paused ? 'Paused next' : 'Sends next'}</span>
        ) : (
          <span />
        )}
        <div className="queued-dock-btns">
          <button
            type="button"
            className="queued-dock-btn steer"
            aria-label="Send queued message now"
            onClick={() => {
              haptic()
              removeQueued(chat, q.id)
              sendPrompt(q.text).catch(e => {
                restoreFirst(chat, q)
                toast(errText(e), 'error')
              })
            }}
          >
            <Icon n="arrowUp" size={16} />
          </button>
          <button
            type="button"
            className="queued-dock-btn"
            aria-label="Edit queued message"
            onClick={() => {
              haptic()
              setDraft(q.text)
              setEditing(true)
            }}
          >
            <Icon n="pencil" size={16} />
          </button>
          <button
            type="button"
            className="queued-dock-btn remove"
            aria-label="Remove queued message"
            onClick={() => {
              haptic()
              removeQueued(chat, q.id)
            }}
          >
            <Icon n="close" size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
