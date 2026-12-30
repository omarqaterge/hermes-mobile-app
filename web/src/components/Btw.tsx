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
  if (!open || !session) return null
  return <BtwActive session={session} msgs={msgs} tabs={tabs} at={at} />
}

export function BtwActive({ session, msgs, tabs, at }: { session: string; msgs: ReturnType<typeof useBtw>['msgs']; tabs: BtwTab[]; at: number }) {
  const activeId = useStore(s => s.active?.runtimeId || '')
  const opening = useStore(s => s.opening)
  if (opening || activeId !== session) return null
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
  const tab = tabs[at]
  const liveFrom = useStore(s => {
    if (tab?.from) return ''
    const f = lastMainMessage(s.active?.items)
    return f ? `${f.who}\0${f.text}` : ''
  })
  const sep = liveFrom.indexOf('\0')
  const from = tab?.from ?? (sep > 0 ? { who: liveFrom.slice(0, sep) as 'you' | 'hermes', text: liveFrom.slice(sep + 1) } : null)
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
              <Icon n="send" size={20} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
