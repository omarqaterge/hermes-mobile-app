// Built separately (vite.config.ts → lazyBundle 'hm-rich') into an inert <script type="text/hm-lazy"> block of
// index.html; rich.ts runs it on the first message with math or a code block, so the phone doesn't parse KaTeX and
// highlight.js (about 1 MB with their CSS and fonts) at every start.
import rehypeRaw from 'rehype-raw'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import hljs from 'highlight.js/lib/core'
import { common } from 'lowlight'
import hljsCss from 'highlight.js/styles/github-dark.css?inline'
import katexCss from 'katex/dist/katex.min.css?inline'
import { escapeHtml } from './highlight'
import type { RichApi } from './rich'

// rehype-highlight builds its language definitions (37 of them) each time it joins a Markdown processor, and
// react-markdown makes a processor for every drawing of every message: about 1.5 ms each on a fast computer, more than
// reading a short message itself. So what it builds is kept, once per setting (LRU-capped), and handed to every processor.
type Highlight = ReturnType<typeof rehypeHighlight>
const MAX_HL_CACHE = 300
const built = new Map<string, Highlight>()
function highlightOnce(options?: Parameters<typeof rehypeHighlight>[0]): Highlight {
  const key = JSON.stringify(options ?? {})
  let made = built.get(key)
  if (made) {
    built.delete(key)
    built.set(key, made)
    return made
  }
  made = rehypeHighlight(options)
  built.set(key, made)
  if (built.size > MAX_HL_CACHE) {
    const oldest = built.keys().next().value
    if (oldest !== undefined) built.delete(oldest)
  }
  return made
}

// Reuse the highlight.js core + common grammars already bundled by lowlight/rehype-highlight for CodeEditor.
let editorHljs: ReturnType<typeof hljs.newInstance> | null = null
function highlightCodeHtml(code: string, lang?: string): string {
  const key = (lang || '').trim().toLowerCase()
  if (!key) return escapeHtml(code)
  if (!editorHljs) {
    editorHljs = hljs.newInstance()
    for (const [name, grammar] of Object.entries(common)) editorHljs.registerLanguage(name, grammar)
  }
  if (editorHljs.getLanguage(key)) {
    try {
      return editorHljs.highlight(code, { language: key, ignoreIllegals: true }).value
    } catch {
      /* fall through */
    }
  }
  return escapeHtml(code)
}

const api: RichApi = { rehypeRaw, rehypeKatex, rehypeHighlight: highlightOnce, highlightCodeHtml, css: `${hljsCss}\n${katexCss}` }
;(window as unknown as { __hmRich?: RichApi }).__hmRich = api
export default api
