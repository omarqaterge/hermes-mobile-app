// Shared open/close state for the "Report a problem" sheet so callers never pull Report.tsx into the main bundle.
import { useSyncExternalStore } from 'react'

let shown = false
const subs = new Set<() => void>()

export const setReportOpen = (v: boolean): void => {
  if (shown === v) return
  shown = v
  subs.forEach(f => f())
}

/** Opens the sheet from anywhere (error states, Settings). */
export const openReport = (): void => setReportOpen(true)

export const closeReport = (): void => setReportOpen(false)

export function useReportOpen(): boolean {
  return useSyncExternalStore(
    cb => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => shown
  )
}
