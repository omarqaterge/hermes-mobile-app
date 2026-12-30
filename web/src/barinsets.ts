// The heights of the chat screen's two glass bars (App.tsx: `.bar-top` holds the header, banners and find bar,
// `.bar-bottom` the activity banner, status bar, player and composer). The message list reaches under both, so the
// glass has something to show; these heights become its padding (`--bar-top`, `--bar-bottom` on `.stage`, read by
// glass.css), so the first and the last message are never hidden under a bar. Measured by a ResizeObserver: work only
// when a bar changes height, never per frame.

export interface Insets {
  top: number
  bottom: number
}

let insets: Insets = { top: 0, bottom: 0 }
const subs = new Set<(now: Insets, before: Insets) => void>()
let activeMeasure: (() => void) | null = null

/** The bars' heights now (0 before the chat screen is laid out). */
export const barInsets = (): Insets => insets

/** Re-reads the bars' heights now (used when the composer tray mounts or unmounts so `--bar-bottom` and
 *  `onBarInsets` update synchronously before paint instead of waiting for `ResizeObserver`). */
export function refreshBarInsets(): void {
  activeMeasure?.()
}

/** Calls `f` after the bars changed height (the padding is already updated). Returns the unsubscribe. */
export function onBarInsets(f: (now: Insets, before: Insets) => void): () => void {
  subs.add(f)
  return () => subs.delete(f)
}

function entryHeight(entry: ResizeObserverEntry): number | null {
  const box = entry.borderBoxSize
  if (box && box.length > 0 && Number.isFinite(box[0].blockSize)) return box[0].blockSize
  return null
}

/** Watches the two bars and writes their heights onto `stage`. Returns the cleanup. */
export function watchBars(stage: HTMLElement, top: HTMLElement, bottom: HTMLElement): () => void {
  let written = false
  const apply = (nextTop: number, nextBottom: number) => {
    const topChanged = !written || Math.abs(nextTop - insets.top) >= 0.5
    const bottomChanged = !written || Math.abs(nextBottom - insets.bottom) >= 0.5
    if (!topChanged && !bottomChanged) return
    const before = insets
    const next = { top: nextTop, bottom: nextBottom }
    insets = next
    written = true
    if (topChanged) stage.style.setProperty('--bar-top', `${next.top}px`)
    if (bottomChanged) stage.style.setProperty('--bar-bottom', `${next.bottom}px`)
    subs.forEach(f => f(next, before))
  }
  const measure = () => {
    apply(top.getBoundingClientRect().height, bottom.getBoundingClientRect().height)
  }
  const onResize = (entries?: ResizeObserverEntry[]) => {
    if (!entries || !entries.length) {
      measure()
      return
    }
    let nextTop = insets.top
    let nextBottom = insets.bottom
    let fallback = false
    for (const e of entries) {
      const h = entryHeight(e)
      if (h === null) {
        fallback = true
        break
      }
      if (e.target === top) nextTop = h
      else if (e.target === bottom) nextBottom = h
    }
    if (fallback) measure()
    else apply(nextTop, nextBottom)
  }
  activeMeasure = measure
  measure() // before the first paint, so nothing starts under a bar
  if (typeof ResizeObserver !== 'function') {
    return () => {
      if (activeMeasure === measure) activeMeasure = null
    }
  }
  const ro = new ResizeObserver(onResize)
  ro.observe(top)
  ro.observe(bottom)
  return () => {
    ro.disconnect()
    if (activeMeasure === measure) activeMeasure = null
  }
}
