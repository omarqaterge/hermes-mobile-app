import { useEffect, useRef, useState } from 'react'
import { askBtw, clearBtw, closeBtw, closeBtwTab, lastMainMessage, MAX_TABS, newBtwTab, pickBtwTab, plainLine, useBtw, type BtwTab } from '../btw'
import { useBackHandler } from '../backstack'
import { haptic } from '../bridge'
import { confirmDialog } from '../dialog'
import { useSheetDrag } from './useSheetDrag'
import { Linked } from './Linked'
import { Markdown } from './Markdown'
import { useTainted } from '../phone-data-taint'
import { Spinner } from './Spinner'
import { Icon } from './icons'
import { motionLevel } from '../motion'
import { useStore } from '../store'

/** /btw: small side chats about the open chat, as a bottom sheet over it, one tab each. */
export function BtwSheet() {
  const { open, session, msgs, tabs, at } = useBtw()
  const activeId = useStore(s => s.active?.runtimeId || '')
  const opening = useStore(s => s.opening)
  if (!open || opening || !session || activeId !== session) return null
  return <Inner msgs={msgs} tabs={tabs} at={at} />
}

/** A tab's name: its first question, short; "New" before it has one. */
const tabName = (t: BtwTab): string => (t.msgs.length ? plainLine(t.msgs[0].q, 18) : 'New')

function Inner({ msgs, tabs, at }: { msgs: ReturnType<typeof useBtw>['msgs']; tabs: BtwTab[]; at: number }) {
  const drag = useSheetDrag(closeBtw)
  useBackHandler(closeBtw)
  const [text, setText] = useState('')
  const tainted = useTainted()
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  // Wait for the sheet's arrival spring before focusing, so the Android keyboard doesn't jump the sheet mid-rise.
  useEffect(() => {
    if (motionLevel() !== 'full') {
      input.current?.focus()
      return
    }
    const id = window.setTimeout(() => input.current?.focus(), 280)
    return () => window.clearTimeout(id)
  }, [])
  // Where this tab answers from: noted at its first question; before that, the main chat's last message now.
  const items = useStore(s => s.active?.items)
  const tab = tabs[at]
  const from = tab?.from ?? lastMainMessage(items)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [msgs])
  const send = () => {
    if (!text.trim()) return
    haptic()
    void askBtw(text)
    setText('')
  }
  const closeTab = async (i: number) => {
    const t = tabs[i]
    if (t?.msgs.length && !(await confirmDialog({ title: 'Close this side chat?', message: 'Its questions and answers go; the main chat and the other side chats stay as they are.', confirmLabel: 'Close', danger: true }))) return
    closeBtwTab(i)
  }
  const clear = async () => {
    if (await confirmDialog({ title: 'Clear this side chat?', message: 'Its questions and answers go; the main chat stays as it is.', confirmLabel: 'Clear', danger: true })) clearBtw()
  }
  return (
    <div className="sheet-backdrop" onClick={closeBtw}>
      <div className="sheet btw" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="btw-head">
          <div className="sheet-title">By the way</div>
          {/* Its own pointerdown, so the sheet's drag-to-close (top 64 px) doesn't capture the tap. */}
          <button className="btw-clear" onPointerDown={e => e.stopPropagation()} onClick={() => void clear()} disabled={!msgs.length}>
            Clear
          </button>
        </div>
        <div className="btw-tabs" role="tablist" aria-label="Side chats">
          {tabs.map((t, i) => (
            <div key={t.id} className={`btw-tab-wrap${i === at ? ' on' : ''}`}>
              <button className="btw-tab" role="tab" aria-selected={i === at} onClick={() => pickBtwTab(i)}>
                {tabName(t)}
              </button>
              {i === at && tabs.length > 1 && (
                <button className="btw-tab-close" aria-label="Close this side chat" onClick={() => void closeTab(i)}>
                  <Icon n="close" size={13} />
                </button>
              )}
            </div>
          ))}
          <button className="btw-tab-new" aria-label="New side chat" title="New side chat" onClick={() => { haptic(); newBtwTab() }} disabled={tabs.length >= MAX_TABS}>
            <Icon n="plus" size={15} />
          </button>
        </div>
        <div className="btw-hint dim small">Ask about this chat without interrupting it. Hermux sees the conversation so far.</div>
        <div className="sheet-scroll btw-list" role="tabpanel">
          {from && (
            <div className="btw-from small">
              <span className="dim">From {from.who === 'you' ? 'your message' : 'Hermux’s reply'}:</span> {from.text}
            </div>
          )}
          {msgs.map(m => (
            <div key={m.id}>
              <div className="btw-q"><Linked text={m.q} /></div>
              <div className={`btw-a${m.error ? ' err' : ''}`}>{m.a === null ? <Spinner small /> : <Markdown text={m.a} guard={tainted} />}</div>
            </div>
          ))}
          <div ref={end} />
        </div>
        <div className="composer-wrap btw-input">
          <div className="composer">
            <textarea
              ref={input}
              rows={1}
              placeholder="Ask a quick question…"
              value={text}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <button className="send" aria-label="Send" onClick={send} disabled={!text.trim()}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3.4 20.4 21.85 12.5c.8-.35.8-1.5 0-1.84L3.4 2.6c-.66-.29-1.39.2-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
