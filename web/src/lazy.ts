// Big optional bundles (Mermaid, OpenUI, Rich, SubAgents, non-English locales) ship as external classic
// IIFE scripts under dist/lazy/<id>.js (vite.config.ts) so index.html stays small and cold start never
// parses them. An inline <script id=…> fallback is checked first for unit-test fixtures.
const loaded = new Map<string, Promise<void>>()

function lazyAssetUrl(id: string): string {
  const bridge =
    typeof window !== 'undefined'
      ? (window as unknown as { HermesAndroid?: { appVersion?: () => string } }).HermesAndroid
      : undefined
  // Real Android WebView loads file:///android_asset/www/index.html and intercepts https://hm-asset.invalid/lazy/.
  // Browser, devserver (HM_DEV_SHELL=1), and E2E pages load over http(s) and always serve ./lazy/.
  const isHttp = typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')
  const useNativeHost = Boolean(bridge && bridge.appVersion?.() !== 'web-dev' && !isHttp)
  return useNativeHost ? `https://hm-asset.invalid/lazy/${id}.js` : `./lazy/${id}.js`
}

export function loadLazy(id: string): Promise<void> {
  let p = loaded.get(id)
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const fail = (err: unknown) => {
        if (loaded.get(id) === p) loaded.delete(id)
        reject(err)
      }
      const inline = document.getElementById(id)?.textContent
      if (inline) {
        setTimeout(() => {
          try {
            new Function(inline)()
            resolve()
          } catch (e) {
            fail(e)
          }
        })
        return
      }
      const url = lazyAssetUrl(id)
      const script = document.createElement('script')
      script.src = url
      script.async = true
      script.onload = () => resolve()
      script.onerror = () => {
        script.remove()
        fail(new Error(`${id} is not bundled (failed to load ${url})`))
      }
      ;(document.head || document.body || document.documentElement).append(script)
    })
    loaded.set(id, p)
    p.catch(() => {
      if (loaded.get(id) === p) loaded.delete(id)
    }) // a failed load can be retried
  }
  return p
}

export function runLazy<T>(id: string, global: string): Promise<T> {
  return loadLazy(id).then(() => {
    const v = (window as unknown as Record<string, unknown>)[global] as T | undefined
    if (v) return v
    loaded.delete(id)
    throw new Error(`${id} did not load`)
  })
}
