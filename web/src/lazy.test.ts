// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest'
import { loadLazy, runLazy } from './lazy'

afterEach(() => {
  delete (window as unknown as { HermesAndroid?: unknown }).HermesAndroid
})

test('runs an inert script once and returns its global', async () => {
  const s = document.createElement('script')
  s.type = 'text/hm-lazy'
  s.id = 'hm-test'
  s.textContent = 'window.__hmTestRuns = (window.__hmTestRuns || 0) + 1; window.__hmTest = { ok: true }'
  document.body.append(s)
  const a = await runLazy<{ ok: boolean }>('hm-test', '__hmTest')
  const b = await runLazy<{ ok: boolean }>('hm-test', '__hmTest')
  expect(a.ok).toBe(true)
  expect(b).toBe(a)
  expect((window as unknown as { __hmTestRuns: number }).__hmTestRuns).toBe(1)
})

test('a missing bundle rejects, and a later call can retry', async () => {
  await expect(runLazy('hm-none', '__hmNone')).rejects.toThrow(/not bundled/)
  const s = document.createElement('script')
  s.type = 'text/hm-lazy'
  s.id = 'hm-none'
  s.textContent = 'window.__hmNone = 1'
  document.body.append(s)
  await expect(runLazy('hm-none', '__hmNone')).resolves.toBe(1)
})

test('external script tag uses hm-asset.invalid on native Android and ./lazy/ in browser or devserver', async () => {
  const appended: HTMLScriptElement[] = []
  const origAppend = document.head.append.bind(document.head)
  document.head.append = ((...nodes: (Node | string)[]) => {
    for (const n of nodes) {
      if (n instanceof HTMLScriptElement) {
        appended.push(n)
        setTimeout(() => n.onload?.(new Event('load')), 0)
      }
    }
  }) as typeof document.head.append
  try {
    await loadLazy('hm-browser-test')
    expect(appended[0]?.getAttribute('src')).toBe('./lazy/hm-browser-test.js')

    // devserver.py shim sets appVersion() === 'web-dev' -> still uses ./lazy/
    ;(window as unknown as { HermesAndroid: unknown }).HermesAndroid = { appVersion: () => 'web-dev' }
    await loadLazy('hm-devshim-test')
    expect(appended[1]?.getAttribute('src')).toBe('./lazy/hm-devshim-test.js')

    // http(s) page with a mocked native bridge (e.g. Playwright E2E) -> still uses ./lazy/
    ;(window as unknown as { HermesAndroid: unknown }).HermesAndroid = { appVersion: () => '0.8.0' }
    await loadLazy('hm-e2e-mock-test')
    expect(appended[2]?.getAttribute('src')).toBe('./lazy/hm-e2e-mock-test.js')

    // real Android WebView (file:///android_asset/www/index.html) -> uses https://hm-asset.invalid/lazy/
    const origHref = window.location.href
    const hdom = (window as unknown as { happyDOM?: { setURL?: (u: string) => void } }).happyDOM
    hdom?.setURL?.('file:///android_asset/www/index.html')
    try {
      expect(window.location.protocol).toBe('file:')
      await loadLazy('hm-native-test')
      expect(appended[3]?.getAttribute('src')).toBe('https://hm-asset.invalid/lazy/hm-native-test.js')
    } finally {
      hdom?.setURL?.(origHref)
    }
  } finally {
    document.head.append = origAppend
  }
})

test('external script load failure clears inflight promise so a later retry succeeds', async () => {
  let attempt = 0
  const origAppend = document.head.append.bind(document.head)
  document.head.append = ((...nodes: (Node | string)[]) => {
    for (const n of nodes) {
      if (n instanceof HTMLScriptElement) {
        attempt++
        setTimeout(() => {
          if (attempt === 1) n.onerror?.(new Event('error'))
          else {
            ;(window as unknown as { __hmRetryOk?: { ok: boolean } }).__hmRetryOk = { ok: true }
            n.onload?.(new Event('load'))
          }
        }, 0)
      }
    }
  }) as typeof document.head.append
  try {
    await expect(runLazy('hm-retry-ext', '__hmRetryOk')).rejects.toThrow(/not bundled/)
    await expect(runLazy<{ ok: boolean }>('hm-retry-ext', '__hmRetryOk')).resolves.toEqual({ ok: true })
    expect(attempt).toBe(2)
  } finally {
    document.head.append = origAppend
    delete (window as unknown as { __hmRetryOk?: unknown }).__hmRetryOk
  }
})
