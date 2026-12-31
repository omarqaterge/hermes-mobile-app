// The canvas panel: documents beside the chat that Hermes writes and you read, edit, run and keep.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { canShare, copyText, haptic, openExternal, shareText as nativeShare } from '../bridge'
import { sendPrompt, errText } from '../gateway'
import { toast } from '../store'
import { confirmDialog, promptDialog } from '../dialog'
import { useBackHandler } from '../backstack'
import { api, ApiError } from '../api'
import { askUnlock, lockView } from '../lockview'
import {
  canvasSaveBlockReason,
  closeCanvas,
  closeDoc,
  createDoc,
  editDoc,
  flushSave,
  getVersion,
  keepMine,
  lineDiff,
  loadDoc,
  renameDoc,
  restoreVersion,
  saveToFile,
  selectDoc,
  setCanvasSize,
  setMode,
  takeTheirs,
  unsavedFor,
  useCanvas,
  type Doc,
  type DocMeta,
  type DocType
} from '../canvas'
import { DocView } from './DocView'
import { CodeEditor } from './CodeEditor'
import { DiffView } from './Diff'
import { Row, Section } from './ui'
import { setState, useStore } from '../store'
import { useSheetDrag } from './useSheetDrag'
import { Spinner } from './Spinner'
import { DOCK, claimEdge, dividerStart, dragCancel, dragEnd, dragTo, dragging, nudgeSplit, resetSplit, useDock, useSplitPercent } from '../splitview'
import { openChatCanvas } from '../swipe'
import { openLibrary } from '../library'
import { lessMotion, motionLevel } from '../motion'
import { t as tr, useLang } from '../i18n'
import { Icon, type IconName } from './icons'
import { Sheetish, TYPE_ICON } from './Shell'

export { Sheetish, TYPE_ICON }
// Maps (never plain objects) so prototype property names like `constructor`, `__proto__` or `toString` can never match.
const EXT = new Map<string, string>([
  ['markdown', 'md'],
  ['html', 'html'],
  ['code', 'txt'],
  ['text', 'txt'],
  ['json', 'json'],
  ['csv', 'csv'],
  ['svg', 'svg'],
  ['mermaid', 'mmd']
])
const CODE_EXT = new Map<string, string>([
  ['python', 'py'],
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['tsx', 'tsx'],
  ['jsx', 'jsx'],
  ['bash', 'sh'],
  ['rust', 'rs'],
  ['go', 'go'],
  ['java', 'java'],
  ['kotlin', 'kt'],
  ['c', 'c'],
  ['cpp', 'cpp'],
  ['css', 'css'],
  ['sql', 'sql'],
  ['yaml', 'yml'],
  ['toml', 'toml'],
  ['ruby', 'rb'],
  ['xml', 'xml'],
  ['php', 'php'],
  ['swift', 'swift'],
  ['lua', 'lua'],
  ['r', 'r'],
  ['latex', 'tex']
])
const TYPE_ALT_EXT = new Map<string, readonly string[]>([
  ['markdown', ['md', 'markdown']],
  ['html', ['html', 'htm']],
  ['text', ['txt', 'log']],
  ['csv', ['csv', 'tsv']],
  ['mermaid', ['mmd', 'mermaid']]
])
const CODE_ALT_EXT = new Map<string, readonly string[]>([
  ['yaml', ['yml', 'yaml']],
  ['javascript', ['js', 'jsx']],
  ['typescript', ['ts', 'tsx']],
  ['c', ['c', 'h']],
  ['cpp', ['cpp', 'cc', 'cxx', 'hpp', 'h']],
  ['kotlin', ['kt', 'kts']]
])
const RESERVED_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_EXPORT_BYTES = 200
const MAX_EXPORT_TRIES = 20
const UTF8 = new TextEncoder()

const ago = (t: number) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - t))
  return s < 10
    ? tr('canvas.justNow')
    : s < 60
      ? tr('canvas.secsAgo', { n: s })
      : s < 3600
        ? tr('canvas.minsAgo', { n: Math.round(s / 60) })
        : s < 86400
          ? tr('canvas.hoursAgo', { n: Math.round(s / 3600) })
          : tr('canvas.daysAgo', { n: Math.round(s / 86400) })
}

// ── content renderers ────────────────────────────────────────

// ── editor ───────────────────────────────────────────────────

type Wrap = { pre: string; post?: string; block?: boolean; ph?: string }
const SHORTCUTS: Array<{ label: ReactNode; title: string; w: Wrap }> = [
  { label: 'B', title: 'Bold', w: { pre: '**', post: '**', ph: 'bold' } },
  { label: 'I', title: 'Italic', w: { pre: '_', post: '_', ph: 'italic' } },
  { label: 'H', title: 'Heading', w: { pre: '## ', block: true, ph: 'Heading' } },
  { label: <Icon n="list" />, title: 'Bullet list', w: { pre: '- ', block: true, ph: 'item' } },
  { label: <Icon n="checklist" />, title: 'Checklist', w: { pre: '- [ ] ', block: true, ph: 'task' } },
  { label: '“', title: 'Quote', w: { pre: '> ', block: true, ph: 'quote' } },
  { label: '</>', title: 'Code', w: { pre: '`', post: '`', ph: 'code' } },
  { label: <Icon n="link" />, title: 'Link', w: { pre: '[', post: '](https://)', ph: 'text' } }
]

function Editor({ doc, onChange, onSelect }: { doc: Doc; onChange: (t: string) => void; onSelect: (s: string) => void }) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(() => unsavedFor(doc.id) ?? doc.content)
  const hist = useRef<{ stack: string[]; i: number }>({ stack: [text], i: 0 })
  const last = useRef(0)
  // Hermes (or a restore) replaced the text while you weren't typing: follow it.
  useEffect(() => {
    if (unsavedFor(doc.id) == null && doc.content !== text) {
      setText(doc.content)
      hist.current = { stack: [doc.content], i: 0 }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.rev])

  const push = (t: string) => {
    setText(t)
    onChange(t)
    const h = hist.current
    const now = Date.now()
    if (now - last.current < 700 && h.i === h.stack.length - 1 && h.stack.length > 1) h.stack[h.i] = t // group fast typing
    else {
      h.stack = [...h.stack.slice(0, h.i + 1), t].slice(-100)
      h.i = h.stack.length - 1
    }
    last.current = now
  }
  const step = (d: number) => {
    const h = hist.current
    const i = h.i + d
    if (i < 0 || i >= h.stack.length) return
    h.i = i
    setText(h.stack[i])
    onChange(h.stack[i])
  }
  const wrap = (w: Wrap) => {
    const el = ta.current
    if (!el) return
    const { selectionStart: a, selectionEnd: b } = el
    const sel = text.slice(a, b) || w.ph || ''
    let out: string
    let caret: number
    if (w.block) {
      const start = text.lastIndexOf('\n', a - 1) + 1
      const lines = (text.slice(a, b) || w.ph || '').split('\n').map(l => w.pre + l).join('\n')
      out = text.slice(0, start) + lines + text.slice(Math.max(b, start))
      caret = start + lines.length
    } else {
      out = text.slice(0, a) + w.pre + sel + (w.post || '') + text.slice(b)
      caret = a + w.pre.length + sel.length
    }
    push(out)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(caret, caret)
    })
  }
  const md = doc.type === 'markdown'
  return (
    <div className="editor">
      <div className="editor-bar">
        <button onClick={() => step(-1)} aria-label="Undo" disabled={hist.current.i === 0}>
          <Icon n="undo" />
        </button>
        <button onClick={() => step(1)} aria-label="Redo" disabled={hist.current.i >= hist.current.stack.length - 1}>
          <Icon n="redo" />
        </button>
        {md && <span className="editor-sep" />}
        {md && SHORTCUTS.map(s => (
          <button key={s.title} title={s.title} aria-label={s.title} className="fmt" onClick={() => wrap(s.w)}>
            {s.label}
          </button>
        ))}
      </div>
      <textarea
        ref={ta}
        className={`editor-text${md ? '' : ' mono'}`}
        value={text}
        spellCheck={md}
        autoCapitalize={md ? 'sentences' : 'none'}
        autoCorrect={md ? 'on' : 'off'}
        onChange={e => push(e.target.value)}
        onSelect={e => {
          const t = e.currentTarget
          onSelect(t.selectionStart !== t.selectionEnd ? t.value.slice(t.selectionStart, t.selectionEnd) : '')
        }}
      />
    </div>
  )
}

// ── history ──────────────────────────────────────────────────

function HistorySheet({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const drag = useSheetDrag(onClose)
  useBackHandler(onClose)
  const [open, setOpen] = useState<number | null>(null)
  const [diff, setDiff] = useState('')
  // Always refresh the authoritative version list when opening history (POST/PUT/open-file responses omit versions).
  useEffect(() => {
    void loadDoc(doc.id, true)
  }, [doc.id])
  const versions = doc.versions ? [...doc.versions].reverse() : null
  const show = async (rev: number) => {
    if (open === rev) return setOpen(null)
    setOpen(rev)
    setDiff('…')
    try {
      const v = await getVersion(doc.id, rev)
      setDiff(lineDiff(v.content, doc.content))
    } catch (e) {
      setDiff(errText(e))
    }
  }
  return (
    <div className="sheet-backdrop picker-backdrop" onClick={onClose}>
      <div className="sheet picker" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title">Version history</div>
        <div className="picker-list">
          {versions == null ? (
            <div className="dim pad">Loading…</div>
          ) : (
            versions.map(v => (
              <div key={v.rev} className="ver">
                <button className="ver-head" onClick={() => void show(v.rev)}>
                  <span className={`by by-${v.by}`}>{v.by === 'agent' ? 'Hermux' : 'You'}</span>
                  <span className="set-text">
                    <span className="set-title">
                      Version {v.rev}
                      {v.rev === doc.rev ? ' · current' : ''}
                    </span>
                    <span className="set-sub">
                      {ago(v.at)}
                      {v.note ? ` · ${v.note}` : ''}
                    </span>
                  </span>
                  <span className="set-chev"><Icon n={open === v.rev ? 'down' : 'right'} /></span>
                </button>
                {open === v.rev && (
                  <div className="ver-body">
                    <div className="dim small">Changes from this version to the current one</div>
                    <DiffView text={diff} />
                    {v.rev !== doc.rev && (
                      <button
                        className="btn primary block"
                        onClick={() =>
                          void confirmDialog({ title: `Restore version ${v.rev}?`, message: 'The current text is kept in the history, so you can come back.', confirmLabel: 'Restore' }).then(ok => {
                            if (!ok) return
                            void restoreVersion(doc.id, v.rev)
                            onClose()
                          })
                        }
                      >
                        Restore this version
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

// ── menus ────────────────────────────────────────────────────

const NEW_TYPES: Array<{ type: DocType; label: string; sub: string; lang?: string }> = [
  { type: 'markdown', label: 'Notes / document', sub: 'Markdown with a live preview' },
  { type: 'html', label: 'Web page', sub: 'HTML you can run right here' },
  { type: 'code', label: 'Code', sub: 'A source file', lang: 'python' },
  { type: 'text', label: 'Plain text', sub: 'Just text' }
]

// Sheetish lives in ./Shell (re-exported above)

function ext(doc: Pick<DocMeta, 'type' | 'lang'>): string {
  if (doc.type === 'code') {
    const lang = String(doc.lang || '').trim().toLowerCase()
    return CODE_EXT.get(lang) ?? 'txt'
  }
  return EXT.get(doc.type) ?? 'txt'
}

/** Trim `s` to at most `maxBytes` UTF-8 bytes without splitting a surrogate pair. */
function trimUtf8(s: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  let out = ''
  let used = 0
  for (const ch of s) {
    const n = UTF8.encode(ch).length
    if (used + n > maxBytes) break
    out += ch
    used += n
  }
  return out
}

/** File name used when saving a copy to Downloads (both the menu sub-line and the uploaded path).
 *  Keeps spaces, strips filename-unsafe characters, allows only explicit safe extensions, guards Windows/FAT
 *  reserved stems, and caps the full file name at 200 UTF-8 bytes. */
export function exportFileName(doc: Pick<DocMeta, 'title' | 'type' | 'lang'>, suffix = ''): string {
  const clean = String(doc.title || '')
    .replace(/[^\p{L}\p{N}_.\- ]+/gu, '')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const base = clean || 'canvas'
  const e = ext(doc)
  const known = new Set<string>([e])
  for (const x of TYPE_ALT_EXT.get(doc.type) ?? []) known.add(x)
  if (doc.type === 'code' && doc.lang) {
    const lang = String(doc.lang).trim().toLowerCase()
    for (const x of CODE_ALT_EXT.get(lang) ?? []) known.add(x)
  }
  const dot = base.lastIndexOf('.')
  const hasKnown = dot > 0 && known.has(base.slice(dot + 1).toLowerCase())
  let stem = hasKnown ? base.slice(0, dot).replace(/[.\s]+$/g, '') : base
  const finalExt = hasKnown ? base.slice(dot + 1) : e
  if (!stem) stem = 'canvas'
  if (RESERVED_STEM.test(stem.split('.')[0].trim())) stem = `canvas-${stem}`
  const tail = `${suffix}.${finalExt}`
  const budget = Math.max(1, MAX_EXPORT_BYTES - UTF8.encode(tail).length)
  stem = trimUtf8(stem, budget).replace(/[.\s]+$/g, '')
  if (!stem || RESERVED_STEM.test(stem.split('.')[0].trim())) stem = 'canvas'
  return `${stem}${tail}`
}

/** Write a copy into the phone's Downloads folder without overwriting existing files (picks a free name on conflict). */
export async function exportCopy(doc: Pick<DocMeta, 'title' | 'type' | 'lang'>, text: string): Promise<void> {
  if (lockView()) {
    askUnlock('Unlock the phone to save files')
    return
  }
  const bytes = UTF8.encode(text)
  let bin = ''
  bytes.forEach(b => (bin += String.fromCharCode(b)))
  const dataUrl = `data:text/plain;base64,${btoa(bin)}`
  for (let n = 1; n <= MAX_EXPORT_TRIES; n++) {
    if (lockView()) {
      askUnlock('Unlock the phone to save files')
      return
    }
    const name = exportFileName(doc, n === 1 ? '' : ` (${n})`)
    try {
      await api('POST', '/api/files/upload', { path: `/sdcard/Download/${name}`, data_url: dataUrl, overwrite: false }, { profile: false })
      toast(`Saved to Downloads/${name}`)
      return
    } catch (e) {
      const exists = e instanceof ApiError && (e.status === 409 || /already exists/i.test(e.message))
      if (exists && n < MAX_EXPORT_TRIES) continue
      toast(errText(e), 'error')
      return
    }
  }
}

function shareText(title: string, text: string): void {
  if (!nativeShare(title, text)) toast('Copied')
}

function DocMenu({ doc, text, onClose, onHistory }: { doc: Doc; text: string; onClose: () => void; onHistory: () => void }) {
  const saveBlocked = doc.path ? canvasSaveBlockReason(doc.path) : null
  const showShare = canShare()
  const run = (fn: () => void) => () => {
    haptic()
    onClose()
    fn()
  }
  return (
    <Sheetish title={doc.title} onClose={onClose}>
      <Section>
        <Row icon="pencil" tone="gold" title="Rename" onClick={run(() => void promptDialog({ title: 'Rename document', value: doc.title, placeholder: 'Title', confirmLabel: 'Rename' }).then(t => t && void renameDoc(doc.id, t)))} />
        <Row icon="clock" tone="blue" title="Version history" sub={`${doc.rev} version${doc.rev === 1 ? '' : 's'}`} chevron onClick={run(onHistory)} />
      </Section>
      <Section title="Share and save">
        <Row icon="copy" tone="teal" title="Copy" onClick={run(() => void copyText(text).then(() => toast('Copied')))} />
        {showShare && <Row icon="share" tone="green" title="Share" onClick={run(() => shareText(doc.title, text))} />}
        <Row icon="download" tone="purple" title="Save a copy to Downloads" sub={exportFileName(doc)} onClick={run(() => void exportCopy(doc, text))} />
        {doc.path && (
          <Row
            icon="save"
            tone={saveBlocked ? 'gray' : 'gold'}
            title="Save to the original file"
            sub={saveBlocked || doc.path}
            disabled={Boolean(saveBlocked)}
            onClick={run(() => void saveToFile(doc.id))}
          />
        )}
      </Section>
      <Section>
        <Row icon="folderOpen" tone="blue" title="Open a file from the phone…" sub="Pick a text file in Files, then “Open in canvas”" chevron onClick={run(() => { closeCanvas(); openLibrary('files') })} />
        <Row icon="trash" danger title="Close this document" onClick={run(() => void confirmDialog({ title: `Close “${doc.title}”?`, message: 'It is removed from the canvas, with its history. A saved file on the phone is not touched.', confirmLabel: 'Close', danger: true }).then(ok => ok && void closeDoc(doc.id)))} />
      </Section>
    </Sheetish>
  )
}

function NewDocMenu({ onClose }: { onClose: () => void }) {
  return (
    <Sheetish title="New document" onClose={onClose}>
      <Section>
        {NEW_TYPES.map(t => (
          <Row
            key={t.type}
            icon={TYPE_ICON[t.type]}
            tone="gold"
            title={t.label}
            sub={t.sub}
            chevron
            onClick={() => {
              onClose()
              void promptDialog({ title: `New ${t.label.toLowerCase()}`, placeholder: 'Title', confirmLabel: 'Create' }).then(title => {
                if (title) void createDoc(title, '', t.type, t.lang || '').then(d => d && setMode(d.id, 'edit'))
              })
            }}
          />
        ))}
      </Section>
    </Sheetish>
  )
}

// ── the panel ────────────────────────────────────────────────

const ACTIONS: Array<[string, string]> = [
  ['Rewrite', 'Rewrite this so it is clearer.'],
  ['Shorter', 'Make this shorter.'],
  ['Longer', 'Expand this with more detail.'],
  ['Fix', 'Fix any mistakes in this (spelling, grammar or bugs).'],
  ['Explain', 'Explain this to me in the chat (do not change the document).']
]

function useElapsed(since: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    let t: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (t !== undefined) clearInterval(t)
      t = undefined
    }
    const go = () => {
      stop()
      if (document.visibilityState === 'visible') {
        setNow(Date.now())
        t = setInterval(() => setNow(Date.now()), 1000)
      }
    }
    go()
    document.addEventListener('visibilitychange', go)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', go)
    }
  }, [])
  return Math.max(0, Math.round((now - since) / 1000))
}

function WritingBanner({ since }: { since: number }) {
  const secs = useElapsed(since)
  return (
    <div className="canvas-writing-bar" role="status">
      <Spinner small /> Hermux is rewriting this document… {secs}s
    </div>
  )
}

/** While Hermes writes a new document: its title and text once the call starts, skeleton lines until then. */
function CanvasWriting({ since, title, preview }: { since: number; title?: string; preview?: string }) {
  const secs = useElapsed(since)
  return (
    <div className="canvas-writing" role="status" aria-live="polite">
      <div className="canvas-writing-bar">
        <Spinner small />
        <span>
          {preview != null ? 'Saving' : 'Hermux is writing'} {title ? <b>“{title}”</b> : 'a document'}… {secs}s
        </span>
      </div>
      {preview != null ? (
        <pre className="canvas-writing-preview">{preview.length > 40000 ? preview.slice(0, 40000) + '\n…' : preview}</pre>
      ) : (
        <div className="canvas-skeleton" aria-hidden="true">
          {[92, 78, 85, 40, 88, 70, 95, 55].map((w, i) => (
            <span key={i} style={{ width: `${w}%`, animationDelay: `${i * 0.12}s` }} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Re-render every 30 s so "2 min ago" stays true. Bounded: only while the panel is open, no renders while hidden. */
function useAgoTick(on: boolean): void {
  const [, set] = useState(0)
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => !document.hidden && set(n => n + 1), 30_000)
    return () => clearInterval(t)
  }, [on])
}

/** Wide screens: the divider between the chat and the canvas column. Drag it to share the width (splitview.ts); past
 * 85 % the canvas goes full screen, under 20 % it closes. Arrow keys move it, a double-tap resets it. */
function SplitHandle() {
  const dock = useDock()
  const pct = useSplitPercent()
  const pid = useRef<number | null>(null)
  if (!dock) return null
  return (
    <div
      className="canvas-split"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the canvas"
      aria-valuemin={20}
      aria-valuemax={85}
      aria-valuenow={pct ?? undefined}
      tabIndex={0}
      onPointerDown={e => {
        if (e.button !== 0 || pid.current !== null) return
        e.preventDefault()
        pid.current = e.pointerId
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* synthetic pointers can't be captured */
        }
        dividerStart(e.clientX)
      }}
      onPointerMove={e => {
        if (pid.current === e.pointerId && dragging()) dragTo(e.clientX)
      }}
      onPointerUp={e => {
        if (pid.current !== e.pointerId) return
        pid.current = null
        dragEnd()
      }}
      onPointerCancel={e => {
        if (pid.current !== e.pointerId) return
        pid.current = null
        dragCancel()
      }}
      onDoubleClick={() => resetSplit()}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          nudgeSplit(e.key === 'ArrowLeft' ? 0.05 : -0.05)
        }
      }}
    >
      <span className="canvas-split-grip" />
      <span className="canvas-split-hint hint-max">Full screen</span>
      <span className="canvas-split-hint hint-close">Close</span>
    </div>
  )
}

/** Wide screens, canvas closed, a chat on screen: a slim tab at the right edge. Tap it, or swipe in from the right
 * edge (swipe.ts), to bring the canvas in. While it shows, the Android shell keeps its Back gesture off that strip. */
export function CanvasPull() {
  const dock = useDock()
  if (!dock) return null
  return <CanvasPullDocked />
}

function CanvasPullDocked() {
  const open = useCanvas(s => s.open)
  const show = useStore(s => !open && Boolean(s.active || s.opening) && !s.drawer && !s.screen && !s.sheet)
  useEffect(() => {
    claimEdge(show)
    return () => claimEdge(false)
  }, [show])
  // Hidden, not removed: a pull that started on the tab keeps sending its touch events to it, and a removed element's
  // events no longer reach the document listener in swipe.ts.
  return (
    <button className={`canvas-pull${show ? '' : ' off'}`} aria-label="Open the canvas" aria-hidden={!show} tabIndex={show ? 0 : -1} onClick={() => openChatCanvas()}>
      <span className="canvas-pull-grip" />
    </button>
  )
}

/** A motion token's length in ms (motion.css; 0 when Animations is Off). */
function tokenMs(name: string, fallback: number): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return fallback
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n
}

export function CanvasPanel() {
  const open = useCanvas(s => s.open)
  useEffect(() => {
    if (!open) document.documentElement.dataset.canvas = ''
  }, [open])
  if (!open) return null
  return <CanvasPanelInner />
}

export function CanvasPanelInner() {
  const { t } = useLang()
  const open = useCanvas(s => s.open)
  const openSeq = useCanvas(s => s.openSeq)
  useAgoTick(open)
  const size = useCanvas(s => s.size)
  const docs = useCanvas(s => s.docs)
  const activeId = useCanvas(s => s.active)
  const loaded = useCanvas(s => s.loaded)
  const modes = useCanvas(s => s.mode)
  const save = useCanvas(s => s.save)
  const remote = useCanvas(s => s.remote)
  const writing = useCanvas(s => s.writing)
  const listLoading = useCanvas(s => s.loading)
  const [menu, setMenu] = useState<null | 'doc' | 'new' | 'history'>(null)
  const [sel, setSel] = useState('')
  const [ask, setAsk] = useState('')
  const [net, setNet] = useState<Record<string, boolean>>({})
  const body = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const activeTabRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  const drag = useRef<{ x: number; x0: number; y: number; dx: number; id: number; dir: number; lastX: number; lastT: number; v: number; on: boolean } | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const closeClean = useRef<(() => void) | null>(null)
  const closing = useRef(false)
  const lastOpenSeq = useRef(openSeq)
  const panel = useRef<HTMLDivElement>(null)

  const clearCloseStyles = (el: HTMLDivElement, keepNoAnim = false) => {
    el.style.transition = ''
    el.style.transform = ''
    el.style.willChange = ''
    el.style.pointerEvents = ''
    el.style.width = ''
    el.style.top = ''
    el.style.left = ''
    el.style.paddingTop = ''
    el.style.borderLeft = ''
    el.style.boxShadow = ''
    el.style.animation = keepNoAnim ? 'none' : ''
    el.removeAttribute('aria-hidden')
  }

  const cancelClose = (restore = false) => {
    clearTimeout(closeTimer.current)
    closeTimer.current = undefined
    closeClean.current?.()
    closeClean.current = null
    if (!closing.current) return
    closing.current = false
    if (restore) {
      document.documentElement.dataset.canvas = open ? size : ''
      if (panel.current) clearCloseStyles(panel.current, true)
    }
  }

  /** Slide the panel out to the right using its CSS motion transition, then unmount via closeCanvas(). */
  const slideClose = ({ dir = 1, fromDrag = false }: { dir?: number; fromDrag?: boolean } = {}) => {
    if (closing.current) return
    const el = panel.current
    const level = motionLevel()
    if (level === 'off' || !el) {
      cancelClose()
      if (el) clearCloseStyles(el)
      closeCanvas()
      return
    }
    const ms = tokenMs('--motion-base', level === 'reduced' ? 140 : 220)
    if (ms <= 0) {
      cancelClose()
      clearCloseStyles(el)
      closeCanvas()
      return
    }
    closing.current = true
    drag.current = null
    void flushSave()
    const cs = getComputedStyle(el)
    // Read live computed values before mutating inline styles (e.g. animation: none would reset a mid-canvas-in transform).
    const cur = cs.transform
    const padTop = cs.paddingTop
    const borderLeft = cs.borderLeft
    const docked = DOCK.matches && size === 'side'
    if (docked) {
      // Keep the docked column's exact geometry while html[data-canvas] clears so the chat expands in sync without snapping.
      const w = el.getBoundingClientRect().width
      if (w > 0) el.style.width = `${w}px`
      el.style.top = '0px'
      el.style.left = 'auto'
      if (padTop) el.style.paddingTop = padTop
      if (borderLeft) el.style.borderLeft = borderLeft
      el.style.boxShadow = 'none'
    }
    el.style.animation = 'none'
    if (!fromDrag) {
      el.style.transition = 'none'
      el.style.transform = cur && cur !== 'none' ? cur : 'translateX(0px)'
    }
    // Commit the starting transform (and pinned docked box) before enabling the transition and releasing html[data-canvas].
    void el.offsetWidth
    if (docked) document.documentElement.dataset.canvas = ''
    el.style.willChange = 'transform'
    el.style.pointerEvents = 'none'
    el.setAttribute('aria-hidden', 'true')
    el.style.transition = ''
    el.style.transform = `translateX(${dir * 100}%)`

    const finish = (e?: TransitionEvent) => {
      if (e && (e.target !== el || e.propertyName !== 'transform')) return
      clearTimeout(closeTimer.current)
      closeTimer.current = undefined
      closeClean.current?.()
      closeClean.current = null
      if (!closing.current) return
      closing.current = false
      closeCanvas()
    }
    el.addEventListener('transitionend', finish)
    closeClean.current = () => el.removeEventListener('transitionend', finish)
    closeTimer.current = setTimeout(() => finish(), ms + 60)
  }

  useEffect(() => () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = undefined
    closeClean.current?.()
    closeClean.current = null
    closing.current = false
  }, [])

  const meta: DocMeta | undefined = docs.find(d => d.id === activeId)
  const hasActiveTab = Boolean(meta)
  const doc = activeId ? loaded[activeId] : undefined
  const mode = (activeId && modes[activeId]) || 'view'

  // Wide screens put the open canvas in a column beside the chat (styles.css, html[data-canvas]).
  // Reopening while a close slide is pending cancels the close and slides the panel back into place.
  useEffect(() => {
    const reopened = openSeq !== lastOpenSeq.current
    lastOpenSeq.current = openSeq
    if (!open) {
      cancelClose()
      document.documentElement.dataset.canvas = ''
      return
    }
    if (reopened && closing.current) {
      cancelClose(true)
      return
    }
    if (!closing.current) document.documentElement.dataset.canvas = size
  }, [open, openSeq, size])
  useBackHandler(() => (size === 'max' ? setCanvasSize('side') : slideClose()), open && menu === null)
  useEffect(() => {
    if (open && activeId && !loaded[activeId]) void loadDoc(activeId)
  }, [open, activeId, loaded])

  // Keep the active tab in view when the panel opens, switches tabs, or first renders the active tab.
  // Depends on `hasActiveTab` (not `docs`), so 6 s refreshes and autosaves never yank a user-scrolled strip back.
  useEffect(() => {
    const alreadyOpen = wasOpen.current
    wasOpen.current = open
    if (!open || size === 'max' || !activeId || !hasActiveTab) return
    const tabs = tabsRef.current
    const tab = activeTabRef.current
    if (!tabs || !tab) return
    const tr = tabs.getBoundingClientRect()
    const br = tab.getBoundingClientRect()
    if (!tr.width || !br.width) return
    let target: number | null = null
    if (br.width > tr.width || br.left < tr.left) target = tabs.scrollLeft + (br.left - tr.left)
    else if (br.right > tr.right) target = tabs.scrollLeft + (br.right - tr.right)
    if (target !== null) {
      const clamped = Math.max(0, Math.min(tabs.scrollWidth - tabs.clientWidth, target))
      if (Math.abs(clamped - tabs.scrollLeft) < 0.5) return
      const behavior = !alreadyOpen || lessMotion() ? 'auto' : 'smooth'
      if (typeof tabs.scrollTo === 'function') tabs.scrollTo({ left: clamped, behavior })
      else tabs.scrollLeft = clamped
    }
  }, [open, activeId, hasActiveTab, size])

  // text selected in the preview → quick "ask Hermes" actions
  useEffect(() => {
    if (!open) return
    const on = () => {
      if (mode === 'edit') return
      const s = window.getSelection()
      const t = s && !s.isCollapsed && body.current && body.current.contains(s.anchorNode) ? s.toString().trim() : ''
      setSel(t.length > 2 ? t : '')
    }
    document.addEventListener('selectionchange', on)
    return () => document.removeEventListener('selectionchange', on)
  }, [open, mode])
  useEffect(() => setSel(''), [activeId, mode])

  if (!open) return null
  const text = doc ? unsavedFor(doc.id) ?? doc.content : ''

  const send = (instruction: string, selection?: string) => {
    if (!doc) return
    const lead = `About the canvas document “${doc.title}” (id ${doc.id}).`
    const msg = selection
      ? `${lead} ${instruction}\n\nSelected text:\n"""\n${selection}\n"""\n\nUse the canvas tool: read the document, then patch or write the change.`
      : `${lead} ${instruction}`
    haptic()
    void sendPrompt(msg).catch(e => toast(errText(e), 'error'))
    setSel('')
    window.getSelection()?.removeAllRanges()
  }

  /** Swipe outward on the header (phones): the panel follows the finger; let go past 30 % of its width or with a quick
   * flick and it closes, otherwise it slides back. The tab row scrolls sideways itself, so a swipe there only drags the
   * panel when the row is at its start. Wide screens show a column with its own divider (`SplitHandle`) instead. */
  const findTouch = (list: React.TouchList, id: number) => {
    for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
    return null
  }
  const swipeProps = {
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => {
      if (closing.current) return
      drag.current = null
      if (DOCK.matches || e.touches.length !== 1 || !panel.current) return
      const tabs = (e.target as Element).closest('.canvas-tabs')
      if (tabs && Math.abs(tabs.scrollLeft) > 1) return
      const touch = e.touches[0]
      const { clientX: x, clientY: y, identifier: id } = touch
      const dir = document.documentElement.dir === 'rtl' ? -1 : 1
      drag.current = { x, x0: x, y, dx: 0, id, dir, lastX: x, lastT: performance.now(), v: 0, on: false }
    },
    onTouchMove: (e: React.TouchEvent<HTMLElement>) => {
      const d = drag.current
      const el = panel.current
      if (!d || !el || e.touches.length !== 1) return
      const touch = findTouch(e.touches, d.id)
      if (!touch) return
      const { clientX: x, clientY: y } = touch
      const sdx = (x - d.x) * d.dir
      if (!d.on) {
        if (Math.abs(sdx) < 10 && Math.abs(y - d.y) < 10) return
        // Inward scrolls the tabs, mostly vertical is not a close swipe.
        if (sdx <= 0 || Math.abs(y - d.y) > sdx) {
          drag.current = null
          return
        }
        d.on = true
        d.x0 = d.x + 10 * d.dir
        d.lastX = x
        d.lastT = performance.now()
        el.style.willChange = 'transform'
      }
      // Finger speed over the last stretch (≥ 10 ms, so two events in the same frame don't look like a flick).
      const now = performance.now()
      if (now - d.lastT >= 10) {
        d.v = ((x - d.lastX) * d.dir) / (now - d.lastT)
        d.lastX = x
        d.lastT = now
      }
      d.dx = Math.max(0, (x - d.x0) * d.dir)
      el.style.transition = 'none'
      el.style.transform = `translateX(${d.dir * d.dx}px)`
    },
    onTouchEnd: (e: React.TouchEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || findTouch(e.touches, d.id)) return
      drag.current = null
      const el = panel.current
      if (!d.on || !el) return
      const shouldClose = d.v >= -0.5 && (d.dx > el.offsetWidth * 0.3 || d.v > 0.5)
      if (shouldClose) {
        slideClose({ dir: d.dir, fromDrag: true })
      } else {
        el.style.transition = ''
        el.style.willChange = ''
        el.style.transform = ''
      }
    },
    onTouchCancel: () => {
      drag.current = null
      if (!closing.current && panel.current) {
        panel.current.style.transition = ''
        panel.current.style.transform = ''
        panel.current.style.willChange = ''
      }
    }
  }

  return (
    <>
      <div ref={panel} className={`canvas-panel size-${size}`} role="dialog" aria-label={t('canvas.label')}>
        {size === 'side' && <SplitHandle />}
        <div className="canvas-head" {...swipeProps}>
          <div className="canvas-tabs" ref={tabsRef}>
            {docs.map(d => (
              <button key={d.id} ref={d.id === activeId ? activeTabRef : undefined} className={`canvas-tab${d.id === activeId ? ' on' : ''}`} onClick={() => selectDoc(d.id)}>
                <span aria-hidden="true"><Icon n={TYPE_ICON[d.type]} /></span>
                <span className="canvas-tab-title">{d.title}</span>
              </button>
            ))}
            <button className="canvas-tab add" aria-label={t('canvas.newDoc')} onClick={() => setMenu('new')}>
              <Icon n="plus" />
            </button>
          </div>
          <button className="canvas-x" aria-label={t('canvas.close')} onClick={() => slideClose()}>
            <Icon n="close" />
          </button>
        </div>

        {writing && (!meta || !writing.docId || writing.docId !== meta.id) ? (
          <CanvasWriting since={writing.since} title={writing.title} preview={writing.preview} />
        ) : !meta && listLoading ? (
          <div className="canvas-empty" aria-busy="true">
            <Spinner small />
            <div className="dim">{t('canvas.loading')}</div>
          </div>
        ) : !meta ? (
          <div className="canvas-empty">
            <div className="canvas-empty-icon"><Icon n="canvas" size={36} /></div>
            <div className="canvas-empty-title">{t('canvas.emptyTitle')}</div>
            <div className="dim">{t('canvas.emptySub')}</div>
            <button className="btn primary" onClick={() => setMenu('new')}>
              {t('canvas.newDoc')}
            </button>
          </div>
        ) : (
          <>
            <div className="canvas-toolbar">
              <div className="seg small">
                <button
                  className={mode === 'view' ? 'on' : ''}
                  onClick={() => {
                    void flushSave()
                    setMode(meta.id, 'view')
                  }}
                >
                  {meta.type === 'html' ? t('canvas.run') : t('canvas.view')}
                </button>
                <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode(meta.id, 'edit')}>
                  {t('canvas.edit')}
                </button>
              </div>
              <span className={`save-state s-${save}`}>
                {save === 'saving' ? (
                  t('canvas.saving')
                ) : save === 'dirty' ? (
                  t('canvas.unsaved')
                ) : save === 'saved' ? (
                  <>{t('canvas.saved')}<span style={{ marginInlineStart: '0.25em' }}><Icon n="check" /></span></>
                ) : save === 'conflict' ? (
                  t('canvas.conflict')
                ) : save === 'error' ? (
                  t('canvas.notSaved')
                ) : doc ? (
                  `${ago(doc.updated)}${doc.by === 'agent' ? ' · Hermux' : doc.by === 'user' ? ` · ${t('canvas.byYou')}` : ''}`
                ) : (
                  ''
                )}
              </span>
              {meta.type === 'html' && mode === 'view' && (
                <button className={`canvas-tool${net[meta.id] ? ' on' : ''}`} title={t('canvas.allowNetwork')} onClick={() => setNet(n => ({ ...n, [meta.id]: !n[meta.id] }))}>
                  {net[meta.id] ? <><Icon n="globe" /> {t('canvas.online')}</> : <><Icon n="off" /> {t('canvas.offline')}</>}
                </button>
              )}
              <button className="canvas-tool" aria-label={t('canvas.fullScreen')} onClick={() => setCanvasSize('max')}>
                <Icon n="expand" />
              </button>
              <button className="canvas-tool" aria-label={t('canvas.more')} onClick={() => setMenu('doc')}>
                <Icon n="dots" />
              </button>
            </div>

            {writing && writing.docId === meta.id && <WritingBanner since={writing.since} />}
            {remote === meta.id && (
              <div className="canvas-banner">
                <span>{t('canvas.remoteChanged')}</span>
                <button onClick={() => void takeTheirs(meta.id)}>{t('canvas.useTheirs')}</button>
                <button onClick={() => void keepMine(meta.id)}>{t('canvas.keepMine')}</button>
              </div>
            )}

            <div className="canvas-body" ref={body}>
              {!doc ? (
                <div className="dim pad">{t('canvas.loadingShort')}</div>
              ) : mode === 'edit' ? (
                doc.type === 'code' || doc.type === 'json' || doc.type === 'html' || doc.type === 'svg' || doc.type === 'mermaid' ? (
                  <CodeEditor key={doc.id} doc={doc} onChange={t => editDoc(doc.id, t)} onSelect={setSel} />
                ) : (
                  <Editor key={doc.id} doc={doc} onChange={t => editDoc(doc.id, t)} onSelect={setSel} />
                )
              ) : (
                <DocView type={doc.type} lang={doc.lang} title={doc.title} text={text} network={Boolean(net[doc.id])} />
              )}
            </div>

            {sel && (
              <div className="canvas-sel">
                <span className="canvas-sel-label">{t('canvas.askSelection')}</span>
                <div className="canvas-chips">
                  {ACTIONS.map(([label, instr]) => (
                    <button key={label} onClick={() => send(instr, sel)}>
                      {label}
                    </button>
                  ))}
                  <button
                    onClick={() =>
                      void promptDialog({ title: 'What should Hermux do with it?', placeholder: 'e.g. make it more formal', confirmLabel: t('composer.send') }).then(v => v && send(v, sel))
                    }
                  >
                    {t('canvas.other')}
                  </button>
                </div>
              </div>
            )}

            {mode !== 'edit' && (
            <form
              className="canvas-ask"
              onSubmit={e => {
                e.preventDefault()
                if (!ask.trim()) return
                send(ask.trim())
                setAsk('')
              }}
            >
              <input dir="auto" value={ask} onChange={e => setAsk(e.target.value)} placeholder={t('canvas.askPlaceholder', { title: `\u2068${meta.title}\u2069` })} enterKeyHint="send" />
              <button type="submit" className="canvas-send" aria-label={t('composer.send')} disabled={!ask.trim()}>
                <Icon n="send" size={20} />
              </button>
            </form>
            )}
          </>
        )}
      </div>
      {size === 'max' && (
        <button className="canvas-exit" aria-label={t('canvas.exitFullScreen')} onClick={() => setCanvasSize('side')}>
          <Icon n="shrink" />
        </button>
      )}
      {menu === 'doc' && doc && <DocMenu doc={doc} text={text} onClose={() => setMenu(null)} onHistory={() => setMenu('history')} />}
      {menu === 'history' && doc && <HistorySheet doc={doc} onClose={() => setMenu(null)} />}
      {menu === 'new' && <NewDocMenu onClose={() => setMenu(null)} />}
    </>
  )
}

