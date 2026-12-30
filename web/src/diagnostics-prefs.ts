// Diagnostic logging toggle/clear/sync state kept in the main bundle so gateway.ts
// and Settings → About never pull report.ts / collectDiagnostics into index.html.
import { api } from './api'
import { diagBridge } from './bridge'
import { clearMemoryEvents, resetConnLog } from './diaglog'

const ROUTE = '/api/plugins/hermes-mobile/diag'
const OFF = 'hm.diagOff'
const PENDING = 'hm.diagPending' // what Hermes's side hasn't been told yet: {enabled?, clear?}

export function diagnosticsEnabled(): boolean {
  const n = diagBridge.enabled()
  if (typeof n === 'boolean') return n
  try {
    return localStorage.getItem(OFF) !== '1'
  } catch {
    return true
  }
}

function pending(): { enabled?: boolean; clear?: boolean } {
  try {
    return JSON.parse(localStorage.getItem(PENDING) || '{}') as { enabled?: boolean; clear?: boolean }
  } catch {
    return {}
  }
}
function setPending(p: { enabled?: boolean; clear?: boolean }): void {
  try {
    if (p.enabled === undefined && !p.clear) localStorage.removeItem(PENDING)
    else localStorage.setItem(PENDING, JSON.stringify(p))
  } catch {
    /* private mode */
  }
}

let flushing = false
/** Tells Hermes's side what the user chose: now, or at the next connection if it is offline. Serialised so a pending
 *  clear (including from an offline Off→On toggle) runs before re-enabling, never in parallel with it. */
export function flushDiagToPlugin(): void {
  if (flushing) return
  const run = async (): Promise<void> => {
    flushing = true
    try {
      for (;;) {
        const p = pending()
        if (p.enabled === undefined && !p.clear) return
        if (p.enabled === false) {
          // PUT {enabled: false} both sets diag-off and clears Hermes's logs.
          await api('PUT', ROUTE, { enabled: false }, { profile: false })
          const now = pending()
          if (now.enabled === false) setPending({})
          else continue
        } else if (p.clear) {
          await api('DELETE', ROUTE, undefined, { profile: false })
          const now = pending()
          setPending({ enabled: now.enabled })
          if (now.enabled !== undefined) continue
        } else if (p.enabled === true) {
          await api('PUT', ROUTE, { enabled: true }, { profile: false })
          const now = pending()
          if (now.enabled === true) setPending({ clear: now.clear })
          if (now.clear) continue
        }
        return
      }
    } catch {
      /* offline: next connect or toggle tries again */
    } finally {
      flushing = false
    }
  }
  void run()
}

export function clearDiagnostics(): void {
  diagBridge.clear()
  clearMemoryEvents()
  resetConnLog()
  setPending({ ...pending(), clear: true })
  flushDiagToPlugin()
}

/** Off stops the log on every layer and deletes what was kept. */
export function setDiagnosticsEnabled(on: boolean): void {
  diagBridge.setEnabled(on)
  try {
    if (on) localStorage.removeItem(OFF)
    else localStorage.setItem(OFF, '1')
  } catch {
    /* private mode */
  }
  if (!on) clearMemoryEvents()
  else resetConnLog()
  // Turning off implies deleting Hermes's kept log even if turned back on before Hermes reconnects.
  setPending(on ? { ...pending(), enabled: true } : { enabled: false, clear: true })
  flushDiagToPlugin()
}
