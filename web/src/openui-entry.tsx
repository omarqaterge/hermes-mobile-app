// The OpenUI renderer, OpenUI's chat component library, its CSS and its OWN React copy. vite.config.ts (lazyBundle)
// builds this file on its own into an inert <script type="text/hm-lazy" id="hm-openui"> in index.html, and
// components/OpenUIBlock.tsx runs it on the first ```openui-lang block (lazy.ts). Each block gets its own React root in
// its own shadow root: the app's `.md` CSS can't leak in, and OpenUI's CSS stays out of the app.
import { Component, createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Renderer, createParser, type ActionEvent, type ComponentRenderer, type McpClientLike, type OpenUIError } from '@openuidev/react-lang'
// The package root, not '@openuidev/react-ui/ThemeProvider': that deep path breaks under vitest's node ESM.
import { ThemeProvider } from '@openuidev/react-ui'
import css from '@openuidev/react-ui/components.css?inline'
import { library as base } from './openui-lib'
import { DatePicker } from './openui-date'
import { holdProps } from './openui-hold'

/** While a card's web pictures are held back: `hold`, and where each component reports the sites it left out. */
const HoldCtx = createContext<{ hold: boolean; held: (sites: string[]) => void }>({ hold: false, held: () => {} })

const PURE_IMAGE_COMPONENTS = new Set(['Image', 'ImageBlock', 'ImageGallery'])

function hasEmptyHeldMedia(name: string, props: Record<string, unknown>): boolean {
  if (!PURE_IMAGE_COMPONENTS.has(name)) return false
  if (name === 'ImageGallery') {
    const imgs = props.images
    if (!Array.isArray(imgs) || imgs.length === 0) return true
    return imgs.every(x => !x || typeof x !== 'object' || !String((x as { src?: unknown }).src || '').trim())
  }
  return !String(props.src || '').trim()
}

/** A component's renderer that, while the card is held, gets its props with every web address emptied (openui-hold.ts).
 *  It runs on the props the card's expressions produced, so an address joined from pieces or taken from a Query answer
 *  is caught as well as a literal one, whichever component would draw it. Pure image components whose src was emptied
 *  collapse cleanly instead of drawing an empty bordered broken <img> box. */
type Render = ComponentRenderer<Record<string, unknown>>
function holding(Inner: Render, name: string): Render {
  const Held: Render = p => {
    const { hold, held } = useContext(HoldCtx)
    const [props, sites] = useMemo(() => {
      if (!hold) return [p.props, [] as string[]]
      const s = new Set<string>()
      return [holdProps(p.props, s), [...s]]
    }, [p.props, hold])
    const key = sites.join('\n')
    useEffect(() => {
      if (key) held(sites)
    }, [key, held])
    if (hold && hasEmptyHeldMedia(name, props)) return null
    return <Inner {...p} props={props} />
  }
  Held.displayName = `Held(${Inner.displayName || Inner.name || 'Component'})`
  return Held
}

// OpenUI's chat library, with its DatePicker replaced by openui-date.tsx's (a picked day failed "required"), and every
// component's renderer wrapped by `holding` (same name and schema, so the prompt and the parser are unchanged).
const dated = base.extend!({ components: { override: [DatePicker] } })
const library = dated.extend!({
  components: { override: Object.values(dated.components).map(c => ({ ...c, component: holding(c.component, c.name) })) }
})

// A field bound to a $variable, Select("role", items, null, rules, $role), keeps its value in the card's variables
// ($role), not under the form's field names, so the form's values would reach Hermes without it. Before a button's
// action goes out, copy each such variable into its form's state under the field's name.
// Lazily compiled on first form action so card mount avoids walking every component's Zod schema eagerly.
let parser: ReturnType<typeof createParser> | null = null
const getParser = () => (parser ??= createParser(library.toJSONSchema()))
type Node = { type?: string; typeName?: string; props?: Record<string, unknown> }
function boundFields(code: string, formName: string): [string, string][] {
  const out: [string, string][] = []
  const walk = (n: unknown, inForm: boolean): void => {
    if (Array.isArray(n)) return n.forEach(x => walk(x, inForm))
    if (!n || typeof n !== 'object') return
    const el = n as Node
    if (el.type !== 'element' || !el.props) return
    const here = inForm || (el.typeName === 'Form' && el.props.name === formName)
    const v = el.props.value as { k?: string; n?: string } | undefined
    if (here && typeof el.props.name === 'string' && v?.k === 'StateRef' && typeof v.n === 'string') out.push([el.props.name, v.n])
    for (const c of Object.values(el.props)) walk(c, here)
  }
  try {
    walk(getParser().parse(code).root, false)
  } catch {
    /* unparsable code: nothing to add */
  }
  return out
}
export function withBoundValues(e: ActionEvent, code: string): ActionEvent {
  const name = e.formName
  const state = e.formState
  if (!name || !state) return e
  const form = { ...((state[name] as Record<string, unknown> | undefined) ?? {}) }
  let changed = false
  for (const [field, variable] of boundFields(code, name)) {
    if (form[field] === undefined && state[variable] !== undefined) {
      form[field] = { value: state[variable] }
      changed = true
    }
  }
  return changed ? { ...e, formState: { ...state, [name]: form } } : e
}

export interface BlockProps {
  code: string
  streaming: boolean
  mode: 'light' | 'dark'
  /** True when the app is in pure-black OLED theme so OpenUI card surfaces harmonize cleanly. */
  oled?: boolean
  initialState?: Record<string, unknown>
  onAction: (e: ActionEvent) => void
  onState: (state: Record<string, unknown>) => void
  onErrors: (errors: OpenUIError[]) => void
  /** Phase 2: live Query() data through the plugin. */
  toolProvider?: McpClientLike | null
  /** Draw the card without its web pictures (every chat until the user taps Load images; always after a phone-data read). */
  holdImages?: boolean
  /** The sites of web pictures held back so far (each call has the whole list for this block). */
  onHeld?: (sites: string[]) => void
}
export interface BlockHandle {
  update(p: BlockProps): void
  unmount(): void
}
export interface OpenUIApi {
  mount(host: HTMLElement, p: BlockProps): BlockHandle
}

// Hermux palette overrides for OpenUI: amber/gold primary accent (#d18f2c dark/OLED, #b57a10 light) instead of
// default bright blue, plus pure-black OLED card surfaces.
const HM_LIGHT_THEME = {
  background: '#f6f5f1',
  foreground: '#ffffff',
  popoverBackground: '#ffffff',
  textBrand: '#b57a10',
  textAccentPrimary: '#ffffff',
  interactiveAccentDefault: '#b57a10',
  interactiveAccentHover: '#a16b0d',
  interactiveAccentPressed: '#8f5f0b',
  interactiveAccentDisabled: 'rgba(181, 122, 16, 0.4)',
  borderAccent: 'rgba(181, 122, 16, 0.25)',
  borderAccentEmphasis: 'rgba(181, 122, 16, 0.5)'
}
const HM_DARK_THEME = {
  background: '#161a20',
  foreground: '#1c2129',
  popoverBackground: '#1e232c',
  textBrand: '#d18f2c',
  textAccentPrimary: '#141008',
  interactiveAccentDefault: '#d18f2c',
  interactiveAccentHover: '#e09e3a',
  interactiveAccentPressed: '#be7f22',
  interactiveAccentDisabled: 'rgba(209, 143, 44, 0.4)',
  borderAccent: 'rgba(209, 143, 44, 0.35)',
  borderAccentEmphasis: 'rgba(209, 143, 44, 0.6)'
}
const HM_OLED_THEME = {
  ...HM_DARK_THEME,
  background: '#000000',
  foreground: '#0b0c0e',
  popoverBackground: '#101215',
  borderDefault: 'rgba(255, 255, 255, 0.08)',
  borderInteractive: 'rgba(255, 255, 255, 0.14)'
}

// Shadow-only overrides: isolate bidi so English labels in Arabic RTL never flip punctuation (:Live, *Name),
// and collapse empty broken <img> containers when images are held back.
const HM_SHADOW_CSS = `
:host {
  unicode-bidi: isolate;
}
.hm-openui-inner {
  unicode-bidi: isolate;
}
.hm-openui-inner label,
.hm-openui-inner p,
.hm-openui-inner h1,
.hm-openui-inner h2,
.hm-openui-inner h3,
.hm-openui-inner h4,
.hm-openui-inner span,
.hm-openui-inner button,
.hm-openui-inner th,
.hm-openui-inner td,
.hm-openui-inner li,
.hm-openui-inner input,
.hm-openui-inner textarea {
  unicode-bidi: plaintext;
}
:host([data-hold-images="1"]) img[src=""],
:host([data-hold-images="1"]) img:not([src]) {
  display: none !important;
}
:host([data-hold-images="1"]) .openui-image-text__image-container:has(> img[src=""]),
:host([data-hold-images="1"]) .openui-image-text-large__image-wrap:has(> img[src=""]),
:host([data-hold-images="1"]) .openui-image-block-wrapper:has(> img[src=""]),
:host([data-hold-images="1"]) [data-radix-aspect-ratio-wrapper]:has(img[src=""]) {
  display: none !important;
}
`

// One parsed stylesheet shared by the document (for Radix popups, which portal to <body>) and every block's shadow root.
let sheet: CSSStyleSheet | null = null
let hmSheet: CSSStyleSheet | null = null
function adoptCss(root: Document | ShadowRoot, withShadowOverrides = false) {
  const canAdopt = 'adoptedStyleSheets' in root && typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype
  if (css) {
    if (canAdopt) {
      if (!sheet) {
        sheet = new CSSStyleSheet()
        sheet.replaceSync(css)
      }
      if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]
    } else {
      const el = document.createElement('style') // very old WebViews
      el.textContent = css
      ;(root instanceof Document ? root.head : root).appendChild(el)
    }
  }
  if (!withShadowOverrides) return
  if (canAdopt) {
    if (!hmSheet) {
      hmSheet = new CSSStyleSheet()
      hmSheet.replaceSync(HM_SHADOW_CSS)
    }
    if (!root.adoptedStyleSheets.includes(hmSheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, hmSheet]
  } else {
    const el = document.createElement('style')
    el.textContent = HM_SHADOW_CSS
    ;(root instanceof Document ? root.head : root).appendChild(el)
  }
}

class Boundary extends Component<{ onCrash: (e: unknown) => void; children: ReactNode }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError() {
    return { bad: true }
  }
  componentDidCatch(e: unknown) {
    this.props.onCrash(e)
  }
  render() {
    return this.state.bad ? null : this.props.children
  }
}

function view(p: BlockProps, scope: string, hold: { hold: boolean; held: (sites: string[]) => void }) {
  return (
    <Boundary onCrash={e => p.onErrors([{ source: 'runtime', code: 'render-error', message: String(e) }])}>
      <HoldCtx.Provider value={hold}>
        <ThemeProvider
          mode={p.mode}
          lightTheme={HM_LIGHT_THEME}
          darkTheme={p.oled ? HM_OLED_THEME : HM_DARK_THEME}
          cssSelector={`.${scope}`}
        >
          <Renderer
            response={p.code}
            library={library}
            isStreaming={p.streaming}
            initialState={p.initialState}
            onAction={e => p.onAction(withBoundValues(e, p.code))}
            onStateUpdate={p.onState}
            onError={p.onErrors}
            toolProvider={p.toolProvider ?? null}
          />
        </ThemeProvider>
      </HoldCtx.Provider>
    </Boundary>
  )
}

let seq = 0
const api: OpenUIApi = {
  mount(host, p) {
    adoptCss(document)
    const scope = `hm-oui-${++seq}`
    host.classList.add(scope) // ThemeProvider's --openui-* vars land on the host and inherit into the shadow tree
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    adoptCss(shadow, true)
    const inner = document.createElement('div')
    inner.className = 'hm-openui-inner'
    inner.dir = 'auto'
    shadow.appendChild(inner)
    const root = createRoot(inner)
    // One list of held sites per block, reported whole; `held` keeps its identity so components don't re-run effects.
    const sites = new Set<string>()
    let cur = p
    const held = (more: string[]) => {
      const n = sites.size
      more.forEach(s => sites.add(s))
      if (sites.size !== n) cur.onHeld?.([...sites])
    }
    const holdOn = { hold: true, held }
    const holdOff = { hold: false, held }
    const draw = (q: BlockProps) => {
      cur = q
      if (q.holdImages) host.dataset.holdImages = '1'
      else delete host.dataset.holdImages
      root.render(view(q, scope, q.holdImages ? holdOn : holdOff))
    }
    draw(p)
    return {
      update: draw,
      unmount: () => {
        root.unmount()
        inner.remove()
      }
    }
  }
}
;(window as unknown as { __hmOpenUI?: OpenUIApi }).__hmOpenUI = api
