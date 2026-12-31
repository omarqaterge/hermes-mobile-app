import { Children, cloneElement, createContext, isValidElement, memo, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from 'react-markdown'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { visit } from 'unist-util-visit'
import type { Root, Element } from 'hast'
import { copyText, haptic } from '../bridge'
import { GuardCtx, openChecked, useGuard, useTainted } from '../phone-data-taint'
import { openSessionFromNotification } from '../gateway'
import { FileChip, Media } from './Media'
import { backgroundLuminance, chatLinks, mediaKind, prepare, tableMarkdown } from '../text'
import { DiffView, looksLikeDiff } from './Diff'
import { toast } from '../store'
import { createDoc } from '../canvas'
import { useBackHandler } from '../backstack'
import { hashText, setTask, subscribeTasks, useTask } from '../tasks'
import { runLazy } from '../lazy'
import { hasRawHtml, loadRich, needsRich, richApi, subscribeRich, type RichApi } from '../rich'
import { OpenUIBlock, OpenUICtx } from './OpenUIBlock'
import { HtmlFrame } from './HtmlFrame'
import { REMARK, splitStream, type Split } from '../mdsplit'
import { VideoEmbedTag } from './VideoEmbed'
import { MAX_VIDEOS, embedOf, frameEmbed } from '../videoembed'
import { Icon } from './icons'
import { useLang } from '../i18n'
import { lessMotion } from '../motion'

/** True while the reply being rendered is still arriving (a context, so code blocks aren't rebuilt per stream batch). */
const StreamingCtx = createContext(false)
/** False when Markdown is used solely to render a whole code/JSON document in DocView (no "Canvas" clone button). */
const CanvasBtnCtx = createContext(true)

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as { props: { children?: ReactNode } }).props.children)
  return ''
}

function langOf(children: ReactNode): string {
  const child = Array.isArray(children) ? children[0] : children
  const cls = (child as { props?: { className?: string } })?.props?.className || ''
  return /language-([\w-]+)/.exec(cls)?.[1] || ''
}

// ── Mermaid (loaded on first use; a partial/invalid diagram stays visible as code) ──
type MermaidApi = typeof import('mermaid').default
let mermaidReady: Promise<MermaidApi> | null = null
let lastMermaidTheme = ''
function getMermaid() {
  mermaidReady ||= import.meta.env.DEV
    ? import('mermaid').then(m => m.default)
    : runLazy<MermaidApi>('hm-mermaid', '__hmMermaid') // the built page carries Mermaid as inert text (lazy.ts)
  mermaidReady.catch(() => (mermaidReady = null))
  return mermaidReady
}

// A Mermaid diagram can draw an image from an address (`img:` shapes, <img>/<image>, CSS @import/url()/image-set()/src()
// or CSS hex escapes like `u\72l(`) and fetches it while it draws, with no tap. So a diagram that could fetch is shown as
// code in every chat; one with only links or addresses in its text fetches nothing and is drawn. In a chat that has read
// phone data the wider rule holds: any image or address in the source shows it as code.
const MERMAID_REMOTE = /\bimg\b|<\s*img|<\s*image\b|(https?:)?\/\/|\b(?:url|image-set|src|cross-fade)\s*\(|\bhref\b|@import|\\[0-9a-f]/i
const MERMAID_IMAGE = /\bimg\s*:|<\s*img|<\s*image\b|\b(?:url|image-set|src|cross-fade)\s*\(|@import|\\[0-9a-f]/i

export const mermaidHeld = (code: string, guarded: boolean): boolean => (guarded ? MERMAID_REMOTE : MERMAID_IMAGE).test(code)

/** Post-render defense: refuse any Mermaid SVG whose markup or `<style>` could trigger an external fetch. */
export function mermaidSvgHasRemote(svg: string): boolean {
  if (/<\s*(?:image|img)\b/i.test(svg)) return true
  const styles = [...svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n')
  if (/@import|\\[0-9a-f]|\b(?:image-set|src|cross-fade)\s*\(/i.test(styles)) return true
  for (const m of styles.matchAll(/\burl\s*\(\s*(?:(['"])([^'"]*)\1|([^)]*))\)/gi)) {
    const target = (m[2] ?? m[3] ?? '').trim()
    if (target && !target.startsWith('#')) return true
  }
  return false
}

function Mermaid({ code }: { code: string }) {
  const { t } = useLang()
  const guarded = useGuard()
  const held = mermaidHeld(code, guarded)
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (held) return
    let alive = true
    const t = setTimeout(() => {
      getMermaid()
        .then(m => {
          // Only re-initialise when the theme actually changes.
          const theme = document.documentElement.dataset.theme === 'light' ? 'default' : 'dark'
          if (theme !== lastMermaidTheme) {
            m.initialize({ startOnLoad: false, theme, securityLevel: 'strict', fontFamily: 'system-ui' })
            lastMermaidTheme = theme
          }
          return m.render(id, code)
        })
        .then(r => {
          if (alive) {
            if (mermaidSvgHasRemote(r.svg)) {
              setSvg(null)
              setFailed(true)
            } else {
              setSvg(r.svg)
              setFailed(false)
            }
          }
        })
        .catch(() => {
          document.getElementById(`d${id}`)?.remove() // mermaid leaves an error node behind
          if (alive) setFailed(true)
        })
    }, 250) // debounce while the diagram is still streaming in
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [code, id, held])
  const [full, setFull] = useState(false)
  if (held)
    return (
      <div className="codeblock">
        <div className="codeblock-bar">
          <span className="codeblock-lang">{t('markdown.mermaidHeld')}</span>
        </div>
        <pre>{code}</pre>
      </div>
    )
  if (svg && !failed)
    return (
      <>
        <div className="mermaid-box tappable" role="button" aria-label={t('markdown.openDiagram')} onClick={() => setFull(true)} dangerouslySetInnerHTML={{ __html: svg }} />
        {full && <DiagramViewer svg={svg} source={code} onClose={() => setFull(false)} />}
      </>
    )
  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span className="codeblock-lang">{failed ? t('markdown.mermaidFailed') : 'mermaid'}</span>
      </div>
      <pre>{code}</pre>
    </div>
  )
}

/** Full-screen diagram: pinch or use +/− to zoom, drag to pan, copy the source. */
function DiagramViewer({ svg, source, onClose }: { svg: string; source: string; onClose: () => void }) {
  const { t } = useLang()
  const [zoom, setZoom] = useState(1)
  const innerRef = useRef<HTMLDivElement>(null)
  const pts = useRef(new Map<number, { x: number; y: number }>())
  const base = useRef<{ d: number; z: number; live: number } | null>(null)
  useBackHandler(onClose)
  const dist = () => {
    const [a, b] = [...pts.current.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const endPinch = (id: number) => {
    pts.current.delete(id)
    if (pts.current.size < 2 && base.current) {
      const next = base.current.live
      base.current = null
      if (innerRef.current) {
        innerRef.current.style.transform = ''
        innerRef.current.style.transformOrigin = ''
      }
      setZoom(next)
    }
  }
  const viewer = (
    <div className="diagram-view" onClick={onClose}>
      <div className="diagram-bar" onClick={e => e.stopPropagation()}>
        <button onClick={() => setZoom(z => Math.max(0.5, z / 1.35))} aria-label={t('markdown.zoomOut')}><Icon n="minus" /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom(z => Math.min(6, z * 1.35))} aria-label={t('markdown.zoomIn')}><Icon n="plus" /></button>
        <button onClick={() => setZoom(1)}>{t('markdown.fit')}</button>
        <button onClick={() => { void copyText(source); toast(t('markdown.diagramCopied')) }}>{t('chatMenu.copy')}</button>
        <button className="close" onClick={onClose} aria-label={t('common.close')}><Icon n="close" /></button>
      </div>
      <div
        className="diagram-scroll"
        onClick={e => e.stopPropagation()}
        onPointerDown={e => {
          if (e.button !== 0) return
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (pts.current.size === 2) {
            for (const id of pts.current.keys()) {
              try {
                e.currentTarget.setPointerCapture(id)
              } catch {
                /* synthetic pointers can't be captured */
              }
            }
            base.current = { d: Math.max(1, dist()), z: zoom, live: zoom }
          }
        }}
        onPointerMove={e => {
          if (!pts.current.has(e.pointerId)) return
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (pts.current.size === 2 && base.current) {
            const next = Math.min(6, Math.max(0.5, (base.current.z * dist()) / base.current.d))
            base.current.live = next
            if (innerRef.current) {
              innerRef.current.style.transformOrigin = '0 0'
              innerRef.current.style.transform = `scale(${next / base.current.z})`
            }
          }
        }}
        onPointerUp={e => endPinch(e.pointerId)}
        onPointerCancel={e => endPinch(e.pointerId)}
      >
        <div ref={innerRef} className="diagram-inner" style={{ width: `${zoom * 100}%` }} dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(viewer, document.body) : viewer
}

/** Full-screen view of an html preview (same offline sandbox as the inline frame). Android Back closes it. */
function HtmlViewer({ html, onClose }: { html: string; onClose: () => void }) {
  useBackHandler(onClose, true)
  const viewer = (
    <div className="html-viewer" role="dialog" aria-modal="true" aria-label="HTML preview">
      <button className="close" onClick={onClose} aria-label="Close preview"><Icon n="close" /></button>
      <HtmlFrame html={html} network={false} />
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(viewer, document.body) : viewer
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useLang()
  const streaming = useContext(StreamingCtx)
  const guarded = useGuard()
  const allowCanvas = useContext(CanvasBtnCtx)
  const [preview, setPreview] = useState(false)
  const [viewer, setViewer] = useState(false)
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)
  const [wrap, setWrap] = useState(false)
  const copyTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (copyTimer.current != null) window.clearTimeout(copyTimer.current)
  }, [])
  const lang = langOf(children)
  const lower = lang.toLowerCase()
  if (lower === 'mermaid') return <Mermaid code={textOf(children)} />
  if (lower === 'openui-lang' || lower === 'openui') {
    const src = textOf(children)
    return (
      <OpenUIBlock
        code={src}
        fallback={
          <div className="codeblock">
            <div className="codeblock-bar"><span className="codeblock-lang">{t('markdown.openuiHeld')}</span></div>
            <pre>{src}</pre>
          </div>
        }
      />
    )
  }
  const code = textOf(children)
  const isDiff = lower === 'diff' || lower === 'patch' || (!lang && looksLikeDiff(code))
  const lines = code.split('\n').length
  const long = lines > 26
  const isHtml = lower === 'html'
  const isSvg = lower === 'svg'
  const htmlHeld = guarded && isHtml
  const previewable = ((isHtml && !guarded) || isSvg) && lines >= 3
  const showing = previewable && preview
  return (
    <div className={`codeblock${long && !open ? ' collapsed' : ''}${wrap ? ' wrap' : ''}`}>
      <div className="codeblock-bar">
        <span className="codeblock-lang">{lang || (isDiff ? 'diff' : 'code')}</span>
        <div className="codeblock-actions">
          {!isDiff && (
            <button
              type="button"
              className={`codeblock-btn${wrap ? ' on' : ''}`}
              aria-pressed={wrap}
              onClick={() => { haptic(); setWrap(w => !w) }}
            >
              <Icon n="wrapText" size={12} />
              <span>Wrap</span>
            </button>
          )}
          {previewable && (
            <button
              type="button"
              className={`codeblock-btn${showing ? ' on' : ''}`}
              aria-pressed={showing}
              disabled={streaming}
              onClick={() => { haptic(); setPreview(p => !p) }}
            >
              <Icon n={showing ? 'code' : 'eye'} size={12} />
              <span>{showing ? 'Code' : 'Preview'}</span>
            </button>
          )}
          {allowCanvas && !isDiff && lines >= 3 && (
            <button
              type="button"
              className="codeblock-btn"
              onClick={() => {
                haptic()
                const type = isHtml ? 'html' : isSvg ? 'svg' : lower === 'markdown' || lower === 'md' ? 'markdown' : lower === 'json' ? 'json' : lower === 'csv' ? 'csv' : 'code'
                const title = type === 'code' ? `${lang || 'code'} snippet` : type === 'html' ? 'Web page' : `${type} snippet`
                void createDoc(title, code, type, type === 'code' ? lang : '').then(d => d && toast('Opened in the canvas'))
              }}
            >
              <Icon n="canvas" size={12} />
              <span>Canvas</span>
            </button>
          )}
          <button
            type="button"
            className={`codeblock-btn codeblock-copy${copied ? ' copied' : ''}`}
            onClick={() => {
              void copyText(code)
              haptic()
              setCopied(true)
              if (copyTimer.current != null) window.clearTimeout(copyTimer.current)
              copyTimer.current = window.setTimeout(() => {
                copyTimer.current = null
                setCopied(false)
              }, 1200)
            }}
          >
            <Icon n={copied ? 'check' : 'copy'} size={12} />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      {htmlHeld && (
        <div className="html-note">This chat has read data from your phone, so HTML previews are off here. The source is shown instead; nothing was run.</div>
      )}
      {showing ? (
        isSvg ? (
          <img className="inline-frame inline-svg" alt="SVG preview" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(code)}`} />
        ) : (
          <>
            <HtmlFrame html={code} network={false} autoHeight={{ min: 160, max: Math.round(window.innerHeight * 0.6) }} className="inline-frame" />
            <button type="button" className="codeblock-more" onClick={() => { haptic(); setViewer(true) }} aria-label="Open preview full screen">
              <Icon n="expand" size={13} />
              <span>Full screen</span>
            </button>
            {viewer && <HtmlViewer html={code} onClose={() => setViewer(false)} />}
          </>
        )
      ) : isDiff ? <DiffView text={code} /> : <pre>{children}</pre>}
      {long && !showing && (
        <button type="button" className="codeblock-more" onClick={() => { haptic(); setOpen(o => !o) }}>
          <Icon n={open ? 'up' : 'down'} size={14} />
          <span>{open ? 'Show less' : `Show all ${lines} lines`}</span>
        </button>
      )}
    </div>
  )
}

// ── interactive pieces ──────────────────────────────────────

/** A task-list checkbox you can tap. Ticks are remembered on this phone. */
function TaskBox({ seed, idx, initial }: { seed: string; idx: number; initial: boolean }) {
  const on = useTask(seed, idx, initial)
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className={`task-box${on ? ' on' : ''}`}
      onClick={e => {
        e.stopPropagation()
        haptic()
        setTask(seed, idx, !on)
      }}
    >
      {on && <Icon n="check" size={14} strokeWidth={3.4} />}
    </button>
  )
}

/** The top-level task list shows "done / total" with a bar. */
function TaskList({ className, children }: { className?: string; children?: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null)
  const [p, setP] = useState<{ done: number; total: number } | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || el.parentElement?.closest('.task-list-item')) return // a list inside a task item is counted by that task's list
    const calc = () => setP({ total: el.querySelectorAll('.task-box').length, done: el.querySelectorAll('.task-box.on').length })
    calc()
    return subscribeTasks(() => setTimeout(calc, 0))
  }, [])
  return (
    <div className="task-wrap">
      {p && p.total > 0 && (
        <div className="task-progress">
          <div className="task-bar">
            <i style={{ width: `${(p.done / p.total) * 100}%` }} />
          </div>
          <span>
            {p.done}/{p.total} done
          </span>
        </div>
      )}
      <ul ref={ref} className={className}>
        {children}
      </ul>
    </div>
  )
}

const cellText = (row: ReactElement): string[] =>
  Children.toArray((row.props as { children?: ReactNode }).children)
    .filter(isValidElement)
    .map(c => textOf((c.props as { children?: ReactNode }).children).trim())

/** Tables: tap a column heading to sort (numbers sort as numbers), Copy exports tab-separated text. */
function MdTable({ children }: { children?: ReactNode }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [copied, setCopied] = useState(false)
  const parts = Children.toArray(children).filter(isValidElement) as ReactElement[]
  const thead = parts.find(x => x.type === 'thead')
  const tbody = parts.find(x => x.type === 'tbody')
  const headRow = thead ? (Children.toArray((thead.props as { children?: ReactNode }).children).find(isValidElement) as ReactElement | undefined) : undefined
  const bodyRows = tbody ? (Children.toArray((tbody.props as { children?: ReactNode }).children).filter(isValidElement) as ReactElement[]) : []

  const sorted = useMemo(() => {
    if (!sort) return bodyRows
    const num = (t: string) => {
      const n = parseFloat(t.replace(/[,\s$€£%]/g, ''))
      return Number.isFinite(n) && /^[-+]?[\d.,\s$€£%]+$/.test(t.trim()) ? n : null
    }
    // Schwartzian transform: extract each row's sort key once instead of walking React children O(R log R) times.
    return bodyRows
      .map(row => {
        const s = cellText(row)[sort.col] ?? ''
        return { row, s, n: num(s) }
      })
      .sort((a, b) => (a.n != null && b.n != null ? a.n - b.n : a.s.localeCompare(b.s, undefined, { numeric: true, sensitivity: 'base' })) * sort.dir)
      .map(x => x.row)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, children])

  if (!thead || !tbody || !headRow) return <div className="table-wrap"><table>{children}</table></div>

  const heads = Children.toArray((headRow.props as { children?: ReactNode }).children).filter(isValidElement) as ReactElement[]
  const newHead = cloneElement(
    thead,
    {},
    cloneElement(
      headRow,
      {},
      heads.map((th, i) =>
        cloneElement(th as ReactElement<{ className?: string; onClick?: () => void; children?: ReactNode }>, {
          className: 'sortable',
          onClick: () => {
            haptic()
            setSort(sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 })
          },
          children: (
            <>
              {(th.props as { children?: ReactNode }).children}
              <span className="sort-ind"><Icon n={sort?.col === i ? (sort.dir === 1 ? 'up' : 'down') : 'sort'} size="0.9em" /></span>
            </>
          )
        })
      )
    )
  )
  const copy = () => {
    const rows = [heads.map(h => textOf((h.props as { children?: ReactNode }).children).trim()), ...sorted.map(cellText)]
    void copyText(tableMarkdown(rows))
    haptic()
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }
  return (
    <div className="table-block">
      <button className="table-copy" onClick={copy}>
        {copied ? 'Copied' : 'Copy table'}
      </button>
      <div className="table-wrap">
        <table>
          {newHead}
          {cloneElement(tbody, {}, sorted)}
        </table>
      </div>
    </div>
  )
}

// Raw HTML from the model (<kbd>, <mark>, <details>, <span style>…) is rendered, but sanitized: the
// WebView exposes a native bridge, so scripts, event handlers and unknown tags must never get through.
// Inline SVG (diagrams, icons, banners) is drawn, with no way to run or load anything: no script, foreignObject,
// use, image, a, style or animation elements, and only presentation attributes.
const SVG_TAGS = ['svg', 'g', 'defs', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'linearGradient', 'radialGradient', 'stop', 'text', 'tspan', 'title', 'filter', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feOffset', 'feFlood', 'feColorMatrix', 'feComposite']
const SVG_ATTRS = ['viewBox', 'width', 'height', 'fill', 'fillOpacity', 'fillRule', 'stroke', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeOpacity', 'opacity', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'offset', 'stopColor', 'stopOpacity', 'gradientUnits', 'gradientTransform', 'textAnchor', 'dominantBaseline', 'fontSize', 'fontFamily', 'fontWeight', 'letterSpacing', 'filter', 'stdDeviation', 'floodColor', 'floodOpacity', 'in', 'in2', 'result', 'values', 'type', 'dx', 'dy', 'preserveAspectRatio', 'id', 'className', 'xmlns']
const schema = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href || []), 'hermes-chat'] },
  tagNames: [...(defaultSchema.tagNames || []), ...SVG_TAGS, 'mark', 'u', 'small', 'big', 'abbr', 'cite', 'dfn', 'figure', 'figcaption', 'caption', 'center', 'iframe', 'video'],
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] || []), 'style'],
    ...Object.fromEntries(SVG_TAGS.map(t => [t, SVG_ATTRS])),
    // Never drawn as they are: rehypeVideoEmbeds turns each into a player card or removes it.
    iframe: ['src'],
    video: ['src'],
    code: [['className', /^language-./, 'math-inline', 'math-display']]
  }
}

// Inline styles are limited to looks (colour, spacing, borders, type); nothing that can position,
// overlay, hide, resize to the screen, or load a URL.
const STYLE_OK = /^(color|background(-color)?|padding(-(top|right|bottom|left))?|margin(-(top|right|bottom|left))?|border(-(top|right|bottom|left))?(-(width|style|color|radius))?|border-radius|font-(weight|style|size|family|variant)|text-(decoration|align|transform|shadow)|letter-spacing|line-height|white-space|vertical-align|opacity|display)$/
// CSS can fetch too: url(), image-set("…"), src(), cross-fade() and escaped spellings of them (`u\72l(`). A value is kept only when it has no
// backslash or comment and calls nothing but colour, arithmetic and gradient functions.
const STYLE_FUNCS = /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|calc|min|max|clamp|var|(?:repeating-)?(?:linear|radial|conic)-gradient)$/
export const styleCanFetch = (val: string): boolean =>
  /\\|\/\*|expression|javascript:|@import/.test(val) || [...val.matchAll(/([a-z-]*)\s*\(/g)].some(m => !STYLE_FUNCS.test(m[1]))
function rehypeSafeStyle() {
  return (tree: Root) => {
    visit(tree, 'element', (node: Element) => {
      const raw = node.properties?.style
      if (typeof raw !== 'string') return
      const kept = raw
        .split(';')
        .map(d => d.trim())
        .filter(d => {
          const [prop, ...rest] = d.split(':')
          const val = rest.join(':').toLowerCase()
          if (!prop || !val.trim() || !STYLE_OK.test(prop.trim().toLowerCase())) return false
          if (styleCanFetch(val)) return false
          return prop.trim().toLowerCase() !== 'display' || /^\s*(inline|inline-block|block|none)\s*$/.test(val)
        })
      // A card with its own background but no text colour would inherit the theme's (white on a pastel card).
      const lum = backgroundLuminance(kept.join(';'))
      if (lum !== null && !kept.some(d => /^color\s*:/i.test(d))) kept.push(lum > 0.18 ? 'color: #1c1c21' : 'color: #f2f2f4')
      if (kept.length) node.properties.style = kept.join('; ')
      else delete node.properties.style
    })
  }
}

// KaTeX draws \colorbox{yellow}{…} with the theme's text colour: white on yellow in the dark theme.
function rehypeColorboxContrast() {
  // The coloured box is a sibling of the text, so the colour goes on the nearest enclosing .mord.
  const walk = (node: Element, mord: Element | null) => {
    const cls = node.properties?.className
    const own = Array.isArray(cls) && cls.includes('mord') ? node : mord
    const style = node.properties?.style
    if (Array.isArray(cls) && cls.includes('colorbox') && typeof style === 'string' && mord) {
      const lum = backgroundLuminance(style)
      const ms = typeof mord.properties.style === 'string' ? mord.properties.style : ''
      if (lum !== null && !/(^|;)\s*color\s*:/.test(ms)) mord.properties.style = `${ms}${ms ? ';' : ''}color:${lum > 0.18 ? '#1c1c21' : '#f2f2f4'}`
    }
    for (const c of node.children) if (c.type === 'element') walk(c, own)
  }
  return (tree: Root) => {
    for (const c of tree.children) if (c.type === 'element') walk(c, null)
  }
}

// Math inside a raw HTML block (e.g. a styled <div> or <td> holding $…$ / $$…$$): remark-math never sees it (the
// whole block is one html node), and rehype-katex only converts remark-math's own output, so it stayed literal.
// Before rehype-raw parses the fragment, turn the delimiters into the <code class="language-math …"> that
// remark-math would have made (the sanitizer already allows exactly that).
const MATH_IN_HTML = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g
const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export function mathInHtml(html: string): string {
  if (!/[$\\]/.test(html)) return html
  return html
    .split(/(<[^<>]*>)/)
    .map(part => {
      if (part.startsWith('<') && part.endsWith('>')) return part
      return part.replace(MATH_IN_HTML, (_m, dd, br, par, inl) => {
        const tex = dd ?? br
        if (tex !== undefined) return `<code class="language-math math-display">${escHtml(tex.trim())}</code>`
        return `<code class="language-math math-inline">${escHtml((par ?? inl).trim())}</code>`
      })
    })
    .join('')
}
function rehypeMathInHtml() {
  return (tree: Root) => {
    visit(tree, 'raw', (node: { value: string }) => {
      node.value = mathInHtml(node.value)
    })
  }
}

// Obsidian callouts: `> [!note] Title` (+ `-` / `+` for collapsible) become a titled box.
const CALLOUT = /^\[!([\w-]+)\]([+-])?[ \t]*/
function rehypeCallouts() {
  const text = (n: Element): string => {
    const f = n.children[0]
    return f && f.type === 'text' ? f.value : ''
  }
  return (tree: Root) => {
    visit(tree, 'element', (node: Element, index, parent) => {
      if (node.tagName !== 'blockquote' || !parent || index === undefined) return
      const first = node.children.find((c): c is Element => c.type === 'element')
      if (!first || first.tagName !== 'p') return
      const m = CALLOUT.exec(text(first))
      if (!m) return
      const kind = m[1].toLowerCase()
      const head = first.children[0] as { value: string }
      let rest = head.value.slice(m[0].length)
      const nl = rest.indexOf('\n')
      const title = (nl < 0 ? rest : rest.slice(0, nl)).trim() || kind.charAt(0).toUpperCase() + kind.slice(1)
      rest = nl < 0 ? '' : rest.slice(nl + 1)
      head.value = rest
      const body = node.children.filter(c => !(c === first && !rest && first.children.length === 1))
      const fold = m[2]
      const titleEl: Element = { type: 'element', tagName: fold ? 'summary' : 'div', properties: { className: ['callout-title'] }, children: [{ type: 'text', value: title }] }
      const el: Element = {
        type: 'element',
        tagName: fold ? 'details' : 'div',
        properties: { className: ['callout', `callout-${kind}`], ...(m[2] === '+' ? { open: true } : {}) },
        children: [titleEl, { type: 'element', tagName: 'div', properties: { className: ['callout-body'] }, children: body }]
      }
      parent.children[index] = el
    })
  }
}

// The sanitizer prefixes ids (user-content-…) but not the url(#id) references to them (gradients, filters). Any other url() is dropped.
function rehypeSvgRefs() {
  const fix = (v: string) => v.replace(/url\(#(?!user-content-)([^)\s]+)\)/g, 'url(#user-content-$1)')
  return (tree: Root) => {
    visit(tree, 'element', (node: Element) => {
      if (!SVG_TAGS.includes(node.tagName)) return
      for (const [k, v] of Object.entries(node.properties || {})) {
        if (typeof v !== 'string') continue
        // A reference to anything but an element of this page (`fill="url(https://…)"`), or one written with CSS escapes, goes.
        if (/url\(\s*[^\s#]/i.test(v) || (v.includes('\\') && v.includes('('))) delete node.properties[k]
        else if (v.includes('url(#')) node.properties[k] = fix(v)
      }
    })
  }
}

// Commands models use that KaTeX lacks (e.g. from the esint/cancel packages): closest look-alikes.
const KATEX_MACROS = {
  '\\ointctrclockwise': '\\oint',
  '\\ointclockwise': '\\oint',
  '\\varointclockwise': '\\oint',
  '\\intclockwise': '\\int'
}

// Videos in a reply. A finished reply gets a player card (VideoEmbedTag) for each video link, after the paragraph or list
// item it is in, and a link that is its whole paragraph becomes the card. Links in tables, headings and code stay links.
// `<iframe src>` and `<video src>` from the model are allowed through the sanitizer only to get here: each becomes a card or
// goes, so no frame ever loads without a tap. While a reply streams they just go (a half-typed address must not draw a card).
function rehypeVideoEmbeds({ live }: { live: boolean }) {
  const card = (url: string, frame: boolean): Element => ({
    type: 'element',
    tagName: 'video-embed',
    properties: frame ? { dataUrl: url, dataFrame: 'y' } : { dataUrl: url },
    children: []
  })
  const urlOf = (el: Element, key: 'href' | 'src') => (typeof el.properties?.[key] === 'string' ? (el.properties[key] as string) : '')
  return (tree: Root) => {
    const seen = new Set<string>()
    const take = (src: string) => {
      if (seen.has(src) || seen.size >= MAX_VIDEOS) return false
      seen.add(src)
      return true
    }
    // Video links among inline content, depth first, not into nested blocks.
    const links = (el: Element, out: { url: string; bare: boolean }[]) => {
      for (const c of el.children) {
        if (c.type !== 'element' || ['ul', 'ol', 'p', 'pre', 'code', 'table', 'blockquote', 'video-embed'].includes(c.tagName)) continue
        const url = c.tagName === 'a' ? urlOf(c, 'href') : c.tagName === 'img' ? urlOf(c, 'src') : ''
        if (url) out.push({ url, bare: c.tagName === 'img' || (c.children.length === 1 && c.children[0].type === 'text' && c.children[0].value === url) })
        else links(c, out)
      }
      return out
    }
    const walk = (parent: Root | Element) => {
      for (let i = 0; i < parent.children.length; i++) {
        const c = parent.children[i]
        if (c.type !== 'element') continue
        if (c.tagName === 'iframe' || c.tagName === 'video') {
          const url = urlOf(c, 'src')
          const e = !live && url ? frameEmbed(url) : null
          if (e && take(e.src)) parent.children[i] = card(url, true)
          else parent.children.splice(i--, 1)
          continue
        }
        if (['pre', 'code', 'table', 'svg', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(c.tagName)) continue
        walk(c)
        if (live || (c.tagName !== 'p' && c.tagName !== 'li')) continue
        const found = links(c, [])
        const cards = found.flatMap(l => {
          const e = embedOf(l.url)
          // A local-file or Markdown image of a video file is already drawn by Media.
          return e && !(e.file && l.bare && urlIsImage(c, l.url)) && take(e.src) ? [card(l.url, false)] : []
        })
        if (!cards.length) continue
        const solid = c.children.filter(n => !(n.type === 'text' && !n.value.trim()))
        if (c.tagName === 'li') c.children.push(...cards)
        else if (solid.length === 1 && found.length === 1 && found[0].bare) parent.children.splice(i, 1, ...cards)
        else {
          parent.children.splice(i + 1, 0, ...cards)
          i += cards.length
        }
      }
    }
    walk(tree)
  }
}
const urlIsImage = (el: Element, url: string): boolean =>
  el.children.some(c => c.type === 'element' && ((c.tagName === 'img' && c.properties?.src === url) || urlIsImage(c, url)))

const isLocal = (href: string) => /^(\/|~\/|file:)/.test(href)
// Links to another chat: [title](hermes-chat:<session id>). A bare session id in a reply becomes one too.
const CHAT_HREF = /^hermes-chat:([\w-]{1,80})$/

// Guessing the language of an unlabelled code block is costly: while a reply streams it would run on every
// update, so it waits until the reply is complete. KaTeX and highlight.js join once their lazy bundle is loaded
// (rich.ts); until then a formula shows as its TeX and code without colours.
// In a chat that has read phone data: no <picture>, <source> or srcset (a srcset is never rewritten, so it would fetch a
// remote address the image guard doesn't see). Runs after rehype-sanitize, which stays in front of everything.
function rehypeTaintStrip() {
  return (tree: Root) => {
    const walk = (parent: Root | Element) => {
      for (let i = 0; i < parent.children.length; i++) {
        const c = parent.children[i]
        if (c.type !== 'element') continue
        if (c.tagName === 'source') {
          parent.children.splice(i--, 1)
          continue
        }
        if (c.properties) for (const k of Object.keys(c.properties)) if (/^srcset$/i.test(k)) delete c.properties[k]
        if (typeof c.properties?.style === 'string') {
          // CSS can fetch too: url(), image-set("…"), src(), cross-fade() and escaped spellings of them. Keep a declaration only when
          // its value has no backslash and calls nothing but colour and arithmetic functions.
          const kept = c.properties.style.split(';').filter(d => {
            const v = d.slice(d.indexOf(':') + 1).toLowerCase()
            if (v.includes('\\') || /\/\*|@import/.test(v)) return false
            return [...v.matchAll(/([a-z-]*)\s*\(/g)].every(m => /^(?:rgb|rgba|hsl|hsla|hwb|calc|min|max|clamp)$/.test(m[1]))
          })
          if (kept.length) c.properties.style = kept.join(';')
          else delete c.properties.style
        }
        walk(c)
        if (c.tagName === 'picture') {
          parent.children.splice(i, 1, ...c.children)
          i += c.children.length - 1
        }
      }
    }
    walk(tree)
  }
}
const HAS_STYLE_ATTR = /style\s*=/i
const HAS_SVG_TAG = /<svg\b/i
const HAS_VIDEO_TAG = /<(?:iframe|video)\b/i
const HAS_INDENT_CODE = /^(?: {4}|\t)/m

const RF_DETECT = 1 << 0
const RF_RAW = 1 << 1
const RF_STYLE = 1 << 2
const RF_VIDEO = 1 << 3
const RF_SVG = 1 << 4
const RF_CALLOUT = 1 << 5
const RF_KATEX = 1 << 6
const RF_COLORBOX = 1 << 7
const RF_HIGHLIGHT = 1 << 8
const RF_GUARDED = 1 << 9

function buildRehype(mask: number, rich: RichApi | null) {
  const detect = Boolean(mask & RF_DETECT)
  const out: unknown[] = []
  if (rich && (mask & RF_RAW)) out.push(rehypeMathInHtml, rich.rehypeRaw)
  out.push([rehypeSanitize, schema])
  if (mask & RF_STYLE) out.push(rehypeSafeStyle)
  if (mask & RF_VIDEO) out.push([rehypeVideoEmbeds, { live: !detect }])
  if (mask & RF_SVG) out.push(rehypeSvgRefs)
  if (mask & RF_CALLOUT) out.push(rehypeCallouts)
  if (rich && (mask & RF_KATEX)) out.push([rich.rehypeKatex, { throwOnError: false, strict: false, macros: KATEX_MACROS }])
  if (mask & RF_COLORBOX) out.push(rehypeColorboxContrast)
  if (rich && (mask & RF_HIGHLIGHT)) out.push([rich.rehypeHighlight, { detect, ignoreMissing: true }])
  if (mask & RF_GUARDED) out.push(rehypeTaintStrip)
  return out
}

const plainRehypeCache = new Map<number, unknown[]>()
const richRehypeCache = new WeakMap<RichApi, Map<number, unknown[]>>()

function rehypePlugins(streaming: boolean, rich: RichApi | null, guarded: boolean, prepared: string) {
  const useRaw = Boolean(rich && hasRawHtml(prepared))
  let mask = streaming ? 0 : RF_DETECT
  if (useRaw) {
    mask |= RF_RAW
    if (HAS_STYLE_ATTR.test(prepared)) mask |= RF_STYLE
    if (HAS_SVG_TAG.test(prepared)) mask |= RF_SVG
  }
  if ((useRaw && HAS_VIDEO_TAG.test(prepared)) || (!streaming && prepared.includes('://'))) mask |= RF_VIDEO
  if (prepared.includes('[!')) mask |= RF_CALLOUT
  if (rich) {
    if (prepared.includes('$') || prepared.includes('\\(') || prepared.includes('\\[')) {
      mask |= RF_KATEX
      if (prepared.includes('colorbox')) mask |= RF_COLORBOX
    }
    if (prepared.includes('```') || prepared.includes('~~~') || HAS_INDENT_CODE.test(prepared)) mask |= RF_HIGHLIGHT
  }
  if (guarded) mask |= RF_GUARDED

  let cache = rich ? richRehypeCache.get(rich) : plainRehypeCache
  if (rich && !cache) {
    cache = new Map()
    richRehypeCache.set(rich, cache)
  }
  let list = cache!.get(mask)
  if (!list) {
    list = buildRehype(mask, rich)
    cache!.set(mask, list)
  }
  return list
}

// Keep local paths (react-markdown would otherwise strip unknown schemes but leaves /paths alone).
const urlTransform = (url: string) => (isLocal(url) || CHAT_HREF.test(url) ? url : defaultUrlTransform(url))

const HAS_TASK = /^[ \t>]*[-*+][ \t]+\[[ xX]\][ \t]|^[ \t>]*\d+[.)][ \t]+\[[ xX]\][ \t]/m

function onMdClick(e: MouseEvent<HTMLDivElement>): void {
  // Tap inline code or a formula to copy it (a selection in progress is left alone).
  const t = e.target as HTMLElement
  if (t.closest('a, button, summary, .hm-openui') || window.getSelection()?.toString()) return
  const code = t.closest('code')
  if (code && !code.closest('pre')) {
    void copyText(code.textContent || '')
    haptic()
    toast('Copied')
    return
  }
  const math = t.closest('.katex')
  const tex = math?.querySelector('annotation[encoding="application/x-tex"]')?.textContent
  if (tex) {
    void copyText(tex)
    haptic()
    toast('LaTeX copied')
  }
}

function preparePart(part: string, isFirst: boolean): string {
  const linked = chatLinks(part)
  // obsidianFrontmatter() inside prepare() only applies at the start of the whole message.
  if (!isFirst && linked.startsWith('---')) return prepare('\n' + linked).slice(1)
  return prepare(linked)
}

// interactive: card buttons may send (chat replies only; canvas, files and /btw just show cards).
// guard: the chat has read phone data (phone-data-taint.ts): remote media waits for a tap and addresses are shown before opening.
export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  interactive = false,
  guard = false,
  canvasButton = true
}: {
  text: string
  streaming?: boolean
  interactive?: boolean
  guard?: boolean
  canvasButton?: boolean
}) {
  const ui = useMemo(() => ({ streaming, interactive }), [streaming, interactive])
  const tainted = useTainted() // wherever this text is shown (chat, notice, canvas, tool card), a chat that has read phone data guards it
  const guarded = guard || tainted
  const seed = useRef('')
  // Skip hashing while streaming: task seeds are only needed once the reply is complete.
  const hash = useMemo(() => (streaming ? '' : hashText(text)), [streaming, text])
  seed.current = hash
  const nextBox = useRef(0)
  // Built once per message: new component functions on every render would make React rebuild every code
  // block, table and diagram on each streamed update (losing "Show all", Wrap, a drawn diagram…).
  const components = useMemo<Components>(() => mdComponents(seed, nextBox), [])
  const rich = useSyncExternalStore(subscribeRich, richApi)
  const richScan = useRef({ len: 0, tail: '', triggered: false })
  useEffect(() => {
    if (rich || richScan.current.triggered) return
    const prev = richScan.current
    const isAppend = prev.len > 0 && text.length >= prev.len && text.slice(Math.max(0, prev.len - 16), prev.len) === prev.tail
    const from = isAppend ? Math.max(0, prev.len - 64) : 0
    const alignedFrom = from > 0 ? Math.max(0, text.lastIndexOf('\n', from) + 1) : 0
    const chunk = alignedFrom > 0 ? text.slice(alignedFrom) : text
    prev.len = text.length
    prev.tail = text.slice(Math.max(0, text.length - 16))
    if (needsRich(chunk)) {
      prev.triggered = true
      void loadRich()
    }
  }, [rich, text])
  // A reply that arrives in pieces is drawn in parts, so only its last part is read again on each update (mdsplit.ts).
  // prepare(chatLinks(...)) runs per part inside MdPart so frozen prefix parts are never re-processed on each flush.
  const split = useRef<Split | null>(null)
  if (streaming || split.current) split.current = splitStream(split.current, text)
  const parts = split.current ? split.current.parts : [text]
  const partRichCache = useRef(new Map<string, boolean>())
  return (
    <OpenUICtx.Provider value={ui}>
    <StreamingCtx.Provider value={streaming}>
    <CanvasBtnCtx.Provider value={canvasButton}>
    <GuardCtx.Provider value={guarded}>
    <div className="md" onClick={onMdClick}>
      {parts.map((part, i) => {
        const isLast = i === parts.length - 1
        // Frozen parts (i < parts.length - 1) never change again: keep them on `done` plugins immediately
        // and only pass a task `seed` to parts that actually contain task-list syntax so stream-end only
        // re-renders the final tail part.
        const partStreaming = streaming && isLast
        const partSeed = !partStreaming && hash && HAS_TASK.test(part) ? hash : ''
        let partRich: RichApi | null = null
        if (rich) {
          if (isLast) {
            partRich = needsRich(part) ? rich : null
          } else {
            let need = partRichCache.current.get(part)
            if (need === undefined) {
              need = needsRich(part)
              if (partRichCache.current.size > 128) partRichCache.current.clear()
              partRichCache.current.set(part, need)
            }
            partRich = need ? rich : null
          }
        }
        return (
          <MdPart
            key={i}
            text={part}
            isFirst={i === 0}
            streaming={partStreaming}
            rich={partRich}
            guarded={guarded}
            components={components}
            nextBox={nextBox}
            seed={partSeed}
          />
        )
      })}
    </div>
    </GuardCtx.Provider>
    </CanvasBtnCtx.Provider>
    </StreamingCtx.Provider>
    </OpenUICtx.Provider>
  )
})

// One part of a reply's text (all of it, unless it arrived in pieces). A part whose text and plugins are unchanged is not
// read again. `seed` is only here to draw the task boxes again when the reply they are keyed by has changed.
const MdPart = memo(function MdPart({
  text,
  isFirst,
  streaming,
  rich,
  guarded,
  components,
  nextBox
}: {
  text: string
  isFirst: boolean
  streaming: boolean
  rich: RichApi | null
  guarded: boolean
  components: Components
  nextBox: { current: number }
  seed: string
}) {
  nextBox.current = 0 // task boxes are numbered in document order, per drawing; mdsplit keeps them all in one part
  const prepared = useMemo(() => preparePart(text, isFirst), [text, isFirst])
  const plugins = rehypePlugins(streaming, rich, guarded, prepared)
  return (
    <ReactMarkdown
      remarkPlugins={REMARK as unknown as Options['remarkPlugins']}
      rehypePlugins={plugins as unknown as Options['rehypePlugins']}
      // Sanitize adds the user-content- prefix to ids itself; don't let remark-rehype add it too.
      remarkRehypeOptions={REMARK_REHYPE}
      urlTransform={urlTransform}
      components={components}
    >
      {prepared}
    </ReactMarkdown>
  )
})

const REMARK_REHYPE = { clobberPrefix: '' }

/** A link to the web: opens in the browser; in a chat that has read phone data, only after the address is shown in full. */
function ExtLink({ href, className, buzz, children }: { href?: string; className?: string; buzz?: boolean; children?: ReactNode }) {
  const guarded = useGuard()
  return (
    <a
      href={href}
      className={className}
      onClick={e => {
        e.preventDefault()
        if (buzz) haptic()
        if (href) void openChecked(href, guarded)
      }}
    >
      {children}
    </a>
  )
}

function mdComponents(seed: { current: string }, nextBox: { current: number }): Components {
  return {
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    input: props =>
      props.type === 'checkbox' ? <TaskBox seed={seed.current} idx={nextBox.current++} initial={Boolean(props.checked)} /> : <input {...props} />,
    ul: ({ className, children }) => (className?.includes('contains-task-list') ? <TaskList className={className}>{children}</TaskList> : <ul className={className}>{children}</ul>),
    li: ({ className, children }) =>
      className?.includes('task-list-item') ? (
        <li
          className={className}
          onClick={e => {
            const t = e.target as HTMLElement
            // Links, code, formulas and anything nested inside the item (quotes, lists…) keep their own behaviour.
            if (t.closest('a, button, code, .katex')) return
            const nested = t.closest('blockquote, ul, ol, pre, table')
            if (nested && e.currentTarget.contains(nested) && nested !== e.currentTarget) return
            e.stopPropagation()
            ;(e.currentTarget.querySelector(':scope > .task-box, :scope > p > .task-box') as HTMLElement | null)?.click()
          }}
        >
          {children}
        </li>
      ) : (
        <li className={className}>{children}</li>
      ),
    code: ({ className, children }) => {
      // Inline code that is just a web address opens it (fenced blocks end in a newline and stay plain, for copying).
      const url = !className && typeof children === 'string' && /^https?:\/\/\S+$/.test(children) ? children : ''
      if (!url) return <code className={className}>{children}</code>
      return (
        <ExtLink href={url} className="code-link" buzz>
          <code>{children}</code>
        </ExtLink>
      )
    },
    img: ({ src, alt }) => (typeof src === 'string' && src ? <Media src={src} alt={alt} /> : null),
    ...({ 'video-embed': VideoEmbedTag } as unknown as Components),
    a: ({ href, children }) => {
      if (href?.startsWith('#')) {
        // Footnotes: jump within this message (ids get the sanitizer's user-content- prefix).
        const id = decodeURIComponent(href.slice(1))
        return (
          <a
            href={href}
            onClick={e => {
              e.preventDefault()
              const box = (e.currentTarget as HTMLElement).closest('.md')
              const el = box?.querySelector(`[id="user-content-${CSS.escape(id)}"], [id="${CSS.escape(id)}"]`)
              el?.scrollIntoView({ behavior: lessMotion() ? 'auto' : 'smooth', block: 'center' })
            }}
          >
            {children}
          </a>
        )
      }
      const chat = href ? CHAT_HREF.exec(href) : null
      if (chat) {
        return (
          <a
            href={href}
            className="chat-link"
            onClick={e => {
              e.preventDefault()
              haptic()
              openSessionFromNotification(chat[1])
            }}
          >
            <Icon n="chat" size={14} />
            {children}
          </a>
        )
      }
      if (href && isLocal(href)) {
        return mediaKind(href) === 'file' ? <FileChip src={href} label={textOf(children)} /> : <Media src={href} alt={textOf(children)} />
      }
      return <ExtLink href={href}>{children}</ExtLink>
    },
    table: ({ children }) => <MdTable>{children}</MdTable>
  }
}
