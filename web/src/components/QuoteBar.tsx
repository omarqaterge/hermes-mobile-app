import { useEffect, useState } from 'react'
import { haptic } from '../bridge'
import { useStore } from '../store'
import { useVoice } from '../voice'
import { QUOTE_MAX, addQuote } from '../quote'
import { Icon } from './icons'

const SCOPE = '.msg.assistant .md'
const scopeOf = (n: Node | null): Element | null => ((n?.nodeType === 1 ? (n as Element) : n?.parentElement) ?? null)?.closest(SCOPE) ?? null

/** Bar above the composer while words are selected inside one of Hermes's replies: Quote or Explain them. */
export function QuoteBar({ onExplain }: { onExplain: (selection: string) => void }) {
  const [sel, setSel] = useState('')
  const chat = useStore(s => s.active?.storedId)
  const sheet = useStore(s => s.sheet)
  const live = useVoice(v => v.live)

  useEffect(() => {
    const on = () => {
      const s = window.getSelection()
      let t = ''
      if (s && !s.isCollapsed) {
        const a = scopeOf(s.anchorNode)
        if (a && a === scopeOf(s.focusNode)) t = s.toString().trim()
      }
      setSel(t.length > 2 ? t : '')
    }
    document.addEventListener('selectionchange', on)
    return () => document.removeEventListener('selectionchange', on)
  }, [])
  useEffect(() => setSel(''), [chat, sheet])

  if (!sel || sheet || live !== 'off') return null
  const tooLong = sel.length > QUOTE_MAX
  const excerpt = sel.replace(/\s+/g, ' ')
  const done = () => {
    haptic()
    setSel('')
    window.getSelection()?.removeAllRanges()
  }
  return (
    <div className={`quote-bar${tooLong ? ' too-long' : ''}`} role="region" aria-label="Selected text">
      <span className="quote-bar-mark" aria-hidden="true" />
      <span className="quote-bar-label">{tooLong ? 'Selection is too long to quote' : excerpt}</span>
      <div className="quote-bar-actions">
        <button
          className="quote-bar-btn"
          disabled={tooLong}
          // Keep the selection and the keyboard state while tapping.
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            addQuote(sel)
            done()
            document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
          }}
        >
          <Icon n="quote" size={13} />
          <span>Quote</span>
        </button>
        <button
          className="quote-bar-btn primary"
          disabled={tooLong}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            const t = sel
            done()
            onExplain(t)
          }}
        >
          <Icon n="sparkles" size={13} />
          <span>Explain</span>
        </button>
      </div>
    </div>
  )
}
