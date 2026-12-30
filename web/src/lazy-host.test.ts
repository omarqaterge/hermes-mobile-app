// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureLazyHost, getLazyHostKeys } from './lazy-host'
import { BrandLogo } from './components/BrandLogo'
import { CanvasPanel } from './components/CanvasCore'
import { BtwSheet, ReportHost, StarCard, StatsCard, WhatsNewAfterUpdate } from './components/ModalsCore'
import { LazySearchScreen, LazySettingsScreen, LazySetupFlow, LazySetupScreen, LazySkillsScreen } from './components/LazyScreens'

const HOSTED_EXTERNALS = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])
const ANDROID_LAZY_NAME = /^[a-z0-9._-]+\.js$/

function resolveKey(from: string, fromFile: string): string {
  if (!from.startsWith('.')) return from
  const relDir = dirname(fromFile.replace(/^src\//, ''))
  const parts = (relDir === '.' ? from : `${relDir}/${from}`).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '..') out.pop()
    else if (p !== '.') out.push(p)
  }
  return out.join('/')
}

function parseHostedBundlesFromViteConfig(): Array<{ id: string; own: string[] }> {
  const text = readFileSync('vite.config.ts', 'utf8')
  const bundles: Array<{ id: string; own: string[] }> = []
  const re = /lazyBundle\('([^']+)',\s*'[^']+',\s*\[\s*hostedByApp\(\[([\s\S]*?)\]\)\s*\]\)/g
  for (const m of text.matchAll(re)) {
    const id = m[1]
    const own = [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1])
    bundles.push({ id, own })
  }
  return bundles
}

function resolveSourcePath(key: string): string {
  for (const ext of ['.ts', '.tsx']) {
    const p = join('src', `${key}${ext}`)
    if (existsSync(p)) return p
  }
  throw new Error(`Could not find source file for hosted own key: ${key}`)
}

describe('lazy-host registry completeness', () => {
  it('registers window.__hmHost and window.__hmSubAgentHost aliases', () => {
    const host = ensureLazyHost()
    const w = window as unknown as { __hmHost?: unknown; __hmSubAgentHost?: unknown }
    expect(w.__hmHost).toBe(host)
    expect(w.__hmSubAgentHost).toBe(host)
    expect(getLazyHostKeys()).toContain('react')
    expect(getLazyHostKeys()).toContain('react/jsx-runtime')
    expect(getLazyHostKeys()).toContain('react-dom')
    expect(getLazyHostKeys()).toContain('react-dom/client')
  })

  it('provides every module and named export imported by every hostedByApp lazy bundle', () => {
    const host = ensureLazyHost()
    const bundles = parseHostedBundlesFromViteConfig()
    expect(bundles.length).toBeGreaterThanOrEqual(7)

    let checked = 0
    for (const { id, own } of bundles) {
      const ownSet = new Set(own)
      for (const ownKey of own) {
        const file = resolveSourcePath(ownKey)
        const text = readFileSync(file, 'utf8')
        // Match standard static named imports (skip `import type { ... }`)
        for (const m of text.matchAll(/^import\s+(?!type\b)\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/gms)) {
          const spec = m[2]
          if (spec.includes('?')) continue
          if (!spec.startsWith('.') && !HOSTED_EXTERNALS.has(spec)) continue
          const key = resolveKey(spec, file)
          if (ownSet.has(key)) continue
          expect(host[key], `${id} (${file}) imports missing host module '${key}'`).toBeDefined()
          for (const raw of m[1].split(',')) {
            const trimmed = raw.trim()
            if (!trimmed || trimmed.startsWith('type ')) continue
            const exportedName = trimmed.split(/\s+as\s+/)[0].trim()
            expect(host[key]?.[exportedName], `${id} (${file}) imports missing '${exportedName}' from '${key}'`).toBeDefined()
            checked++
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(200)
  })

  it('matches every __hmHost reference in built dist/lazy/*.js and Android filename allowlist', () => {
    if (!existsSync('dist/lazy')) return
    const host = ensureLazyHost()
    const files = readdirSync('dist/lazy').filter(f => f.endsWith('.js')).sort()
    expect(files.length).toBeGreaterThanOrEqual(11)
    for (const file of files) {
      expect(file, `dist/lazy/${file} must satisfy Android MainActivity allowlist`).toMatch(ANDROID_LAZY_NAME)
      const code = readFileSync(join('dist/lazy', file), 'utf8')
      for (const m of code.matchAll(/__hm(?:SubAgent)?Host(?:\["([^"]+)"\]|\['([^']+)'\]|\.([A-Za-z_$][A-Za-z0-9_$]*))/g)) {
        const key = m[1] || m[2] || m[3]
        expect(host[key], `dist/lazy/${file} references unregistered host key '${key}'`).toBeDefined()
      }
    }
  })
})

describe('lazy UI fallbacks & 1-selector gates', () => {
  let hostEl: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = null
    }
    hostEl?.remove()
    hostEl = null
  })

  const mount = async (node: React.ReactElement) => {
    hostEl = document.createElement('div')
    document.body.appendChild(hostEl)
    root = createRoot(hostEl)
    await act(async () => root!.render(node))
    return hostEl
  }

  it('keeps Wave W1 1-selector gates returning null when closed', async () => {
    const el = await mount(
      createElement(
        'div',
        null,
        createElement(CanvasPanel),
        createElement(BtwSheet),
        createElement(StatsCard),
        createElement(WhatsNewAfterUpdate),
        createElement(StarCard),
        createElement(ReportHost)
      )
    )
    expect(el.firstElementChild?.innerHTML).toBe('')
  })

  it('renders ScreenShell chrome immediately on frame 0 for lazy screen routes', async () => {
    for (const Comp of [LazySettingsScreen, LazySetupScreen, LazySetupFlow, LazySearchScreen]) {
      const el = await mount(createElement(Comp))
      expect(el.querySelector('.screen')).not.toBeNull()
      await act(async () => root!.unmount())
      root = null
      el.remove()
      hostEl = null
    }
    const skillsEl = await mount(createElement(LazySkillsScreen, { onUse: () => {} }))
    expect(skillsEl.querySelector('.screen')).not.toBeNull()
  })

  it('renders BrandLogo with fixed width/height (zero CLS) before and after lazy SVG load', async () => {
    const el = await mount(createElement(BrandLogo, { brand: 'claude', size: 20 }))
    const span = el.querySelector('.brand-logo') as HTMLElement | null
    expect(span).not.toBeNull()
    expect(span?.style.width).toBe('20px')
    expect(span?.style.height).toBe('20px')
  })
})
