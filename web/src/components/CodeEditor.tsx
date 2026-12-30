import { useEffect, useMemo, useRef, useState } from 'react'
import { unsavedFor, type Doc } from '../canvas'
import { escapeHtml } from '../highlight'
import { useRich } from '../rich'
import { toast } from '../store'
import { Icon } from './icons'

const PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
}

const QUICK_TOKENS: { label: string; insert: string; cursorOffset?: number }[] = [
  { label: 'Tab', insert: '  ' },
  { label: '( )', insert: '()', cursorOffset: 1 },
  { label: '{ }', insert: '{}', cursorOffset: 1 },
  { label: '[ ]', insert: '[]', cursorOffset: 1 },
  { label: '" "', insert: '""', cursorOffset: 1 },
  { label: "' '", insert: "''", cursorOffset: 1 },
  { label: '=', insert: ' = ' },
  { label: ':', insert: ':' },
  { label: ';', insert: ';' },
]

function effectiveLang(doc: Doc): string {
  if (doc.type === 'json') return 'json'
  if (doc.type === 'html') return 'html'
  if (doc.type === 'svg') return 'xml'
  if (doc.type === 'mermaid') return 'markdown'
  return (doc.lang || '').trim().toLowerCase()
}

function langDisplay(doc: Doc): string {
  const raw = effectiveLang(doc)
  if (!raw) return 'CODE'
  const map: Record<string, string> = {
    py: 'PYTHON',
    python: 'PYTHON',
    js: 'JAVASCRIPT',
    javascript: 'JAVASCRIPT',
    jsx: 'JSX',
    ts: 'TYPESCRIPT',
    typescript: 'TYPESCRIPT',
    tsx: 'TSX',
    sh: 'BASH',
    bash: 'BASH',
    shell: 'SHELL',
    zsh: 'ZSH',
    kt: 'KOTLIN',
    kotlin: 'KOTLIN',
    rs: 'RUST',
    rust: 'RUST',
    html: 'HTML',
    xml: 'SVG',
    json: 'JSON',
    css: 'CSS',
    sql: 'SQL',
    go: 'GO',
    java: 'JAVA',
    yaml: 'YAML',
    yml: 'YAML',
    c: 'C',
    cpp: 'C++',
    markdown: 'MERMAID',
  }
  return map[raw] || raw.toUpperCase()
}

function cursorPosition(text: string, index: number): { line: number; col: number } {
  const before = text.slice(0, index)
  const lines = before.split('\n')
  return { line: lines.length, col: lines[lines.length - 1].length + 1 }
}

export function CodeEditor({
  doc,
  onChange,
  onSelect,
}: {
  doc: Doc
  onChange: (text: string) => void
  onSelect: (sel: string) => void
}) {
  const taRef = useRef<HTMLTextAreaElement>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(() => unsavedFor(doc.id) ?? doc.content)
  const [hist, setHist] = useState<{ stack: string[]; at: number }>(() => ({ stack: [unsavedFor(doc.id) ?? doc.content], at: 0 }))
  const [wrap, setWrap] = useState(false)
  const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 1, col: 1 })

  // Hermes (or a version restore) replaced the text while there are no unsaved edits: follow it.
  useEffect(() => {
    if (unsavedFor(doc.id) == null && doc.content !== text) {
      setText(doc.content)
      setHist({ stack: [doc.content], at: 0 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.rev])

  const push = (next: string, nextStart?: number, nextEnd?: number) => {
    setText(next)
    setHist(h => ({ stack: [...h.stack.slice(0, h.at + 1), next].slice(-50), at: Math.min(h.at + 1, 49) }))
    onChange(next)
    if (typeof nextStart === 'number') {
      const end = typeof nextEnd === 'number' ? nextEnd : nextStart
      requestAnimationFrame(() => {
        const el = taRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(nextStart, end)
        setCursor(cursorPosition(next, nextStart))
      })
    }
  }

  const undo = () => {
    if (hist.at <= 0) return
    const next = hist.stack[hist.at - 1]
    setText(next)
    setHist(h => ({ ...h, at: h.at - 1 }))
    onChange(next)
  }

  const redo = () => {
    if (hist.at >= hist.stack.length - 1) return
    const next = hist.stack[hist.at + 1]
    setText(next)
    setHist(h => ({ ...h, at: h.at + 1 }))
    onChange(next)
  }

  const syncScroll = () => {
    const ta = taRef.current
    if (!ta) return
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop
      preRef.current.scrollLeft = ta.scrollLeft
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop
    }
  }

  const updateCursorAndSelection = () => {
    const el = taRef.current
    if (!el) return
    setCursor(cursorPosition(el.value, el.selectionStart))
    const s = el.value.slice(el.selectionStart, el.selectionEnd).trim()
    onSelect(s.length >= 2 ? s : '')
  }

  const indentSelection = (outdent: boolean) => {
    const el = taRef.current
    if (!el) return
    const val = el.value
    const start = el.selectionStart
    const end = el.selectionEnd
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    const block = val.slice(lineStart, end)

    if (!outdent && start === end) {
      const next = val.slice(0, start) + '  ' + val.slice(end)
      push(next, start + 2)
      return
    }

    const lines = block.split('\n')
    let deltaFirst = 0
    let deltaTotal = 0
    const updated = lines.map((line, idx) => {
      if (outdent) {
        const rm = line.startsWith('  ') ? 2 : line.startsWith('\t') || line.startsWith(' ') ? 1 : 0
        if (idx === 0) deltaFirst = -rm
        deltaTotal -= rm
        return line.slice(rm)
      }
      if (idx === 0) deltaFirst = 2
      deltaTotal += 2
      return '  ' + line
    })
    const next = val.slice(0, lineStart) + updated.join('\n') + val.slice(end)
    push(next, Math.max(lineStart, start + deltaFirst), Math.max(lineStart, end + deltaTotal))
  }

  const insertToken = (insert: string, cursorOffset?: number) => {
    const el = taRef.current
    if (!el) return
    const val = el.value
    const start = el.selectionStart
    const end = el.selectionEnd
    if (cursorOffset === 1 && insert.length === 2 && start !== end) {
      const wrapped = insert[0] + val.slice(start, end) + insert[1]
      const next = val.slice(0, start) + wrapped + val.slice(end)
      push(next, start + 1, end + 1)
      return
    }
    const next = val.slice(0, start) + insert + val.slice(end)
    const pos = start + (typeof cursorOffset === 'number' ? cursorOffset : insert.length)
    push(next, pos)
  }

  const formatJson = () => {
    try {
      const pretty = JSON.stringify(JSON.parse(text), null, 2)
      if (pretty !== text) push(pretty)
      toast('Formatted JSON')
    } catch {
      toast('Invalid JSON')
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    const mod = e.metaKey || e.ctrlKey

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) redo()
      else undo()
      return
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      redo()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      indentSelection(e.shiftKey)
      return
    }
    if (e.key === 'Enter') {
      const val = el.value
      const start = el.selectionStart
      const end = el.selectionEnd
      const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1
      const currentLine = val.slice(lineStart, start)
      const indentMatch = currentLine.match(/^([ \t]*)/)
      const baseIndent = indentMatch ? indentMatch[1] : ''
      const trimmed = currentLine.trimEnd()
      const opensBlock = /[{\[(:]$/.test(trimmed)
      const extra = opensBlock ? '  ' : ''
      const nextChar = val[end] || ''
      const closesBlock =
        (trimmed.endsWith('{') && nextChar === '}') ||
        (trimmed.endsWith('[') && nextChar === ']') ||
        (trimmed.endsWith('(') && nextChar === ')')
      e.preventDefault()
      if (closesBlock) {
        const insertion = '\n' + baseIndent + '  \n' + baseIndent
        const next = val.slice(0, start) + insertion + val.slice(end)
        push(next, start + 1 + baseIndent.length + 2)
      } else {
        const insertion = '\n' + baseIndent + extra
        const next = val.slice(0, start) + insertion + val.slice(end)
        push(next, start + insertion.length)
      }
      return
    }
    const closing = PAIRS[e.key]
    if (closing && !mod && !e.altKey) {
      const val = el.value
      const start = el.selectionStart
      const end = el.selectionEnd
      if (start !== end) {
        e.preventDefault()
        const next = val.slice(0, start) + e.key + val.slice(start, end) + closing + val.slice(end)
        push(next, start + 1, end + 1)
        return
      }
      const nextChar = val[end] || ''
      if ((e.key === '"' || e.key === "'" || e.key === '`') && nextChar === e.key) {
        e.preventDefault()
        el.setSelectionRange(start + 1, start + 1)
        return
      }
      if (!nextChar || /[\s\)\]\},;:]/.test(nextChar)) {
        e.preventDefault()
        const next = val.slice(0, start) + e.key + closing + val.slice(end)
        push(next, start + 1)
      }
    }
  }

  const rich = useRich(true)
  const lang = effectiveLang(doc)
  const lineCount = useMemo(() => Math.max(1, text.split('\n').length), [text])
  const highlighted = useMemo(() => {
    // Append a trailing newline so scrolling past the last blank line matches textarea height.
    const src = text.endsWith('\n') ? text + ' ' : text + '\n'
    return rich ? rich.highlightCodeHtml(src, lang) : escapeHtml(src)
  }, [text, lang, rich])

  const gutterDigits = Math.max(2, String(lineCount).length)

  return (
    <div className="code-editor">
      <div className="code-editor-bar">
        <div className="code-editor-actions">
          <button type="button" onClick={undo} disabled={hist.at <= 0} aria-label="Undo" title="Undo">
            <Icon n="undo" size={16} />
          </button>
          <button type="button" onClick={redo} disabled={hist.at >= hist.stack.length - 1} aria-label="Redo" title="Redo">
            <Icon n="redo" size={16} />
          </button>
          <span className="code-bar-sep" aria-hidden="true" />
          <button type="button" onClick={() => indentSelection(true)} aria-label="Outdent" title="Outdent">
            <Icon n="outdent" size={16} />
          </button>
          <button type="button" onClick={() => indentSelection(false)} aria-label="Indent" title="Indent">
            <Icon n="indent" size={16} />
          </button>
          <button
            type="button"
            className={wrap ? 'on' : ''}
            onClick={() => setWrap(v => !v)}
            aria-label="Toggle word wrap"
            aria-pressed={wrap}
            title="Toggle word wrap"
          >
            <Icon n="wrapText" size={16} />
          </button>
          {doc.type === 'json' && (
            <button type="button" onClick={formatJson} aria-label="Format JSON" title="Format JSON">
              <Icon n="wand" size={16} />
            </button>
          )}
        </div>
        <span className="code-lang-pill">{langDisplay(doc)}</span>
      </div>

      <div className="code-editor-stage">
        <div
          ref={gutterRef}
          className="code-gutter"
          aria-hidden="true"
          style={{ width: `calc(${gutterDigits}ch + 22px)` }}
        >
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i} className={`code-ln${cursor.line === i + 1 ? ' active' : ''}`}>
              {i + 1}
            </div>
          ))}
        </div>

        <div className={`code-surface${wrap ? ' wrap' : ''}`}>
          <pre
            ref={preRef}
            className="code-highlight hljs"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
          <textarea
            ref={taRef}
            className="editor-text code-input"
            value={text}
            onChange={e => push(e.target.value)}
            onKeyDown={onKeyDown}
            onScroll={syncScroll}
            onSelect={updateCursorAndSelection}
            onKeyUp={updateCursorAndSelection}
            onClick={updateCursorAndSelection}
            onMouseUp={updateCursorAndSelection}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            placeholder="Start coding…"
          />
        </div>
      </div>

      <div className="code-keys" role="toolbar" aria-label="Code symbols">
        {QUICK_TOKENS.map(tok => (
          <button
            key={tok.label}
            type="button"
            className="code-key"
            onMouseDown={e => e.preventDefault()}
            onClick={() => insertToken(tok.insert, tok.cursorOffset)}
          >
            {tok.label}
          </button>
        ))}
      </div>

      <div className="code-status">
        <span>Ln {cursor.line}, Col {cursor.col}</span>
        <span>{lineCount} {lineCount === 1 ? 'line' : 'lines'}</span>
        <span>Spaces: 2</span>
        <span>{langDisplay(doc)}</span>
      </div>
    </div>
  )
}
