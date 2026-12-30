// Math (KaTeX) and code colours (highlight.js) come in a lazy bundle (rich-entry.ts, built by vite.config.ts as
// 'hm-rich'), loaded the first time a message needs one. Until then Markdown renders the formula's TeX as inline code
// and code blocks without colours; once it is loaded, every message re-renders with them.
import { useEffect, useSyncExternalStore } from 'react'
import type { Options } from 'react-markdown'
import { escapeHtml } from './highlight'
import { runLazy } from './lazy'

type Plugin = NonNullable<Options['rehypePlugins']>[number]

export interface RichApi {
  rehypeRaw: Plugin
  rehypeKatex: Plugin
  rehypeHighlight: Plugin
  highlightCodeHtml: (code: string, lang?: string) => string
  /** highlight.js's dark palette and KaTeX's CSS (fonts inlined), added to the page when the bundle loads. */
  css: string
}

let api: RichApi | null = null
let loading: Promise<void> | null = null
const subs = new Set<() => void>()

export const richApi = (): RichApi | null => api

/** For Markdown's useSyncExternalStore: called once the bundle is loaded. */
export function subscribeRich(cb: () => void): () => void {
  subs.add(cb)
  return () => subs.delete(cb)
}

/** React hook: returns the loaded RichApi (or null while loading), triggering loadRich() when `want` is true. */
export function useRich(want = true): RichApi | null {
  const rich = useSyncExternalStore(subscribeRich, richApi)
  useEffect(() => {
    if (want && !rich) void loadRich()
  }, [want, rich])
  return rich
}

/** Highlight code to HTML using hm-rich's highlight.js when loaded, falling back to escaped plain text. */
export function highlightCodeHtml(code: string, lang?: string): string {
  return api ? api.highlightCodeHtml(code, lang) : escapeHtml(code)
}

// Fast check for raw HTML tags (<br>, <mark>, <details>, <div style=...>) while ignoring autolinks (<https://...>, <mailto:...>).
const RAW_HTML = /<[a-z][\w-]*(?:\s[^>]*)?\/?>/i
export const hasRawHtml = (text: string): boolean => RAW_HTML.test(text)

// Math (remark-math's $…$, $$…$$, \(…\), \[…\], also inside raw HTML), a fenced or indented code block, raw HTML, or ==highlight==.
// A false match only loads the bundle a little early.
const NEEDS = /\$|\\[([]|```|~~~|^(?: {4}|\t)\S|==(?![\s=])[^=\n]+(?<![\s=])==|^---[ \t]*\n[A-Za-z_][\w-]*:/m
export const needsRich = (text: string): boolean => NEEDS.test(text) || RAW_HTML.test(text)

async function loadRichTest(): Promise<RichApi> {
  const [{ default: rehypeRaw }, { default: rehypeKatex }, { default: rehypeHighlight }, { default: hljs }, { common }] =
    await Promise.all([
      import('rehype-raw'),
      import('rehype-katex'),
      import('rehype-highlight'),
      import('highlight.js/lib/core'),
      import('lowlight')
    ])
  const inst = hljs.newInstance()
  for (const [name, grammar] of Object.entries(common)) inst.registerLanguage(name, grammar)
  return {
    rehypeRaw,
    rehypeKatex,
    rehypeHighlight,
    highlightCodeHtml: (code, lang) => {
      const key = (lang || '').trim().toLowerCase()
      if (key && inst.getLanguage(key)) {
        try {
          return inst.highlight(code, { language: key, ignoreIllegals: true }).value
        } catch {
          /* fall through */
        }
      }
      return escapeHtml(code)
    },
    css: ''
  }
}

export function loadRich(): Promise<void> {
  loading ||= (
    import.meta.env.MODE === 'test'
      ? loadRichTest()
      : import.meta.env.DEV
        ? import('./rich-entry').then(m => m.default)
        : runLazy<RichApi>('hm-rich', '__hmRich')
  ).then(a => {
    if (api) return
    // After the page's own CSS, where main.tsx imported these before they were lazy.
    if (a.css) {
      const style = document.createElement('style')
      style.id = 'hm-rich-css'
      style.textContent = a.css
      document.head.appendChild(style)
    }
    api = a
    for (const cb of [...subs]) cb()
  })
  loading.catch(() => (loading = null)) // a failed load can be retried
  return loading
}
