import { build, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

// KaTeX's CSS lists every font as woff2, woff and ttf; everything gets inlined, so the two fallbacks were
// 1.1 MB of base64 the WebView (Chromium, woff2) never uses.
const katexWoff2Only: Plugin = {
  name: 'katex-woff2-only',
  enforce: 'pre',
  transform(code, id) {
    if (!/katex(\.min)?\.css(\?inline)?$/.test(id)) return null
    return code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g, '')
  }
}

// One self-contained index.html: the Android shell loads it from app assets
// (file://), where separate ES-module chunks would be blocked by CORS.
// Big optional bundles are built on their own (IIFE, with their own copies of what they import) and embedded as text
// the browser doesn't parse; the app runs them on first use (src/lazy.ts; import.meta.env.DEV uses import()).
// Mermaid is ~2.5 MB and only needed for diagrams; OpenUI is ~4 MB (renderer, its component library, React, CSS) and
// only needed for ```openui-lang cards; KaTeX and highlight.js (~1 MB with their CSS and fonts) only for math and
// code blocks.
// The Hermes build the vendored client (and so this app) was written against, e.g. 0.21.5+4582.gb8a8be1.
// Update it together with .hermes-commit; Settings warns when the phone's Hermes is a different build.
const hermesTested = readFileSync(fileURLToPath(new URL('./vendor/hermes-shared/.hermes-version', import.meta.url)), 'utf8').trim()
const sharedAlias = { '@hermes/shared': fileURLToPath(new URL('./vendor/hermes-shared', import.meta.url)) }
const appDefine = {
  __HERMES_TESTED__: JSON.stringify(hermesTested),
  __STATS_KEY__: JSON.stringify(process.env.HERMES_STATS_KEY || ''),
  __REPORT_URL__: JSON.stringify(process.env.HERMES_REPORT_URL || '')
}

// For a bundle that is part of the running app rather than a standalone library: every import of React, ReactDOM, or a
// module of src/, except the bundle's own files, reads from `window.__hmHost` (src/lazy-host.ts `ensureLazyHost`), so
// there is ONE React instance and ONE copy of every store.
const HOSTED_EXTERNALS = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])
function hostedByApp(own: string[]): Plugin {
  const src = fileURLToPath(new URL('./src/', import.meta.url))
  const ownSet = new Set(own)
  const hosted = (key: string) => ({ id: `\0host:${key}`, syntheticNamedExports: true })
  return {
    name: 'hosted-by-app',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null
      if (HOSTED_EXTERNALS.has(source)) return hosted(source)
      if (!source.startsWith('.') || source.includes('?')) return null
      const found = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!found?.id.startsWith(src)) return null
      const key = found.id.slice(src.length).replace(/\.tsx?$/, '')
      return ownSet.has(key) ? null : hosted(key)
    },
    load(id) {
      return id.startsWith('\0host:') ? `export default window.__hmHost[${JSON.stringify(id.slice(6))}]` : null
    }
  }
}

const lazyOutDir = fileURLToPath(new URL('./dist/lazy', import.meta.url))

// Clean and recreate dist/lazy/ once per build after Vite writes dist/index.html.
const cleanLazyDir: Plugin = {
  name: 'clean-lazy-dir',
  apply: 'build',
  writeBundle() {
    rmSync(lazyOutDir, { recursive: true, force: true })
    mkdirSync(lazyOutDir, { recursive: true })
  }
}

function lazyBundle(id: string, entry: string, extra: Plugin[] = []): Plugin {
  return {
    name: `lazy-${id}`,
    apply: 'build',
    async closeBundle() {
      const out = await build({
        configFile: false,
        logLevel: 'warn',
        plugins: [...extra, katexWoff2Only, react()],
        resolve: { alias: sharedAlias },
        // Library mode doesn't replace process.env.NODE_ENV; React reads it, and OpenUI also reads
        // process.env["NODE_ENV"] (no `process` in a WebView: it threw at load), hence the whole object too.
        define: {
          ...appDefine,
          'process.env.NODE_ENV': JSON.stringify('production'),
          'process.env': JSON.stringify({ NODE_ENV: 'production' })
        },
        build: {
          write: false,
          target: 'es2022',
          minify: true,
          assetsInlineLimit: 100_000_000, // fonts a ?inline stylesheet uses (KaTeX's) become data: URLs in it
          lib: { entry: fileURLToPath(new URL(entry, import.meta.url)), formats: ['iife'], name: `HmLazy_${id.replace(/\W/g, '_')}` },
          rollupOptions: { output: { inlineDynamicImports: true } }
        }
      })
      const outputs = (Array.isArray(out) ? out : [out]) as { output: { type: string; fileName: string; code?: string }[] }[]
      const files = outputs.flatMap(o => o.output)
      const strayCss = files.filter(f => f.type === 'asset' && f.fileName.endsWith('.css'))
      if (strayCss.length) throw new Error(`${id}: the lazy bundle emitted CSS (${strayCss.map(f => f.fileName)}); import it with ?inline`)
      const code = files.filter(c => c.type === 'chunk').map(c => c.code).join('\n')
      mkdirSync(lazyOutDir, { recursive: true })
      writeFileSync(join(lazyOutDir, `${id}.js`), code, 'utf8')
    }
  }
}

const LAZY_LOCALES = ['ar', 'de', 'es', 'fr', 'zh'] as const

function lazyLocale(lang: (typeof LAZY_LOCALES)[number]): Plugin {
  const id = `locale-${lang}`
  const entryToken = `__hm_locale_${lang}__.js`
  const virtualId = `\0${entryToken}`
  const srcPath = fileURLToPath(new URL(`./src/locales/${lang}.ts`, import.meta.url))
  const virtualEntry: Plugin = {
    name: `virtual-${id}`,
    resolveId(source) {
      if (source === entryToken || source.endsWith(`/${entryToken}`) || source.endsWith(`\\${entryToken}`)) return virtualId
      return null
    },
    load(modId) {
      if (modId !== virtualId) return null
      return `import { ${lang} as dict } from ${JSON.stringify(srcPath)}\n;(window.__hmLocales = window.__hmLocales || {})[${JSON.stringify(lang)}] = dict\n`
    }
  }
  return {
    name: `lazy-${id}`,
    apply: 'build',
    async closeBundle() {
      const out = await build({
        configFile: false,
        logLevel: 'warn',
        plugins: [virtualEntry],
        build: {
          write: false,
          target: 'es2022',
          minify: true,
          lib: { entry: entryToken, formats: ['iife'], name: `HmLazy_${id.replace(/\W/g, '_')}` },
          rollupOptions: { output: { inlineDynamicImports: true } }
        }
      })
      const outputs = (Array.isArray(out) ? out : [out]) as { output: { type: string; fileName: string; code?: string }[] }[]
      const code = outputs
        .flatMap(o => o.output)
        .filter(c => c.type === 'chunk')
        .map(c => c.code)
        .join('\n')
      mkdirSync(lazyOutDir, { recursive: true })
      writeFileSync(join(lazyOutDir, `${id}.js`), code, 'utf8')
    }
  }
}

export default defineConfig({
  base: './',
  define: appDefine,
  plugins: [
    katexWoff2Only,
    react(),
    viteSingleFile(),
    cleanLazyDir,
    lazyBundle('hm-mermaid', './mermaid-entry.js'),
    lazyBundle('hm-openui', './src/openui-entry.tsx'),
    lazyBundle('hm-rich', './src/rich-entry.ts'),
    lazyBundle('hm-subagents', './src/subagents-ui-entry.tsx', [hostedByApp(['subagents-ui-entry', 'components/SubAgents', 'subagents-view'])]),
    lazyBundle('hm-brand-logos', './src/brand-logos-entry.ts'),
    lazyBundle('hm-dragtree', './src/dragtree-entry.ts', [hostedByApp(['dragtree-entry', 'dragtree', 'dragdropfx'])]),
    lazyBundle('hm-setup', './src/setup-entry.tsx', [hostedByApp(['setup-entry', 'components/Setup', 'setupflow'])]),
    lazyBundle('hm-canvas', './src/canvas-entry.tsx', [hostedByApp(['canvas-entry', 'components/Canvas', 'components/CodeEditor', 'components/DocView'])]),
    lazyBundle('hm-modals', './src/modals-entry.tsx', [
      hostedByApp([
        'modals-entry',
        'components/Btw',
        'components/ChatMenu',
        'components/Report',
        'components/RequestSheet',
        'components/Sheets',
        'components/StarCard',
        'components/StatsCard',
        'components/WhatsNew',
        'components/ProviderUsage',
        'components/ReasoningSlider',
        'clarify',
        'diagnostics',
        'export',
        'reasoning-slider',
        'report',
        'statusrows'
      ])
    ]),
    lazyBundle('hm-screens', './src/screens-entry.tsx', [
      hostedByApp([
        'screens-entry',
        'components/Screens',
        'components/Library',
        'components/ProjectSheet',
        'components/Gallery',
        'components/SearchScreen',
        'components/DocView',
        'components/BotTag',
        'skills-scope',
        'jobwords',
        'schedule',
        'filekind',
        'search'
      ])
    ]),
    lazyBundle('hm-settings', './src/settings-entry.tsx', [
      hostedByApp([
        'settings-entry',
        'components/Settings',
        'components/SetUi',
        'components/Bots',
        'components/Connect',
        'components/Connectors',
        'components/GoogleConnect',
        'components/HermesSettings',
        'components/NotificationsPage',
        'components/Providers',
        'components/ProviderUsage',
        'components/Rotation',
        'components/SignIn',
        'components/Backup',
        'components/Uninstall',
        'components/AboutThis',
        'components/BotTag',
        'components/DiagRows',
        'components/DynamicUI',
        'components/ReasoningSlider',
        'components/SttSettings',
        'components/WhatsNew',
        'components/StatsCard',
        'update',
        'hermes-update',
        'hermes-settings',
        'settings-search',
        'settings-live',
        'newchats',
        'providers',
        'reasoning-slider',
        'notifychoice',
        'uninstall',
        'backup',
        'connectors'
      ])
    ]),
    ...LAZY_LOCALES.map(lazyLocale)
  ],
  resolve: {
    alias: sharedAlias
  },
  server: {
    fs: {
      allow: [
        fileURLToPath(new URL('.', import.meta.url)),
        ...(existsSync(fileURLToPath(new URL('./node_modules', import.meta.url)))
          ? [realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url)))]
          : [])
      ]
    }
  },
  build: { target: 'es2022', outDir: 'dist', assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 5000 }
})
