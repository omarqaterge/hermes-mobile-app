import { useEffect, useRef } from 'react'
import { isAppAway, onAppAway } from '../motion'
import { getState, subscribe } from '../store'

// Every spinner turns on ONE shared 8 Hz tick instead of its own CSS animation. A smooth CSS spin redraws the
// WebView every frame (120 Hz screens) for as long as Hermes works, and spinners started at different moments
// never share a frame: during a turn that waits on a command that cost more battery than Hermes itself
// (docs/battery-report.md). The tick runs only while at least one visible, unoccluded spinner is mounted.
const STEP_MS = 125
const live = new Set<HTMLElement>()
const hidden = new Set<HTMLElement>()
let step = 0
let timer: ReturnType<typeof setInterval> | null = null
let offAway: (() => void) | null = null
let offStore: (() => void) | null = null
let io: IntersectionObserver | null = null

function angle(): string {
  return `rotate(${step * 45}deg)`
}

function isOccluded(el: HTMLElement): boolean {
  return Boolean(getState().screen) && Boolean(el.closest('.stage'))
}

function hasActiveSpinner(): boolean {
  for (const el of live) {
    if (!hidden.has(el) && !isOccluded(el)) return true
  }
  return false
}

function tick(): void {
  step = (step + 1) % 8
  const t = angle()
  live.forEach(el => {
    if (!hidden.has(el) && !isOccluded(el)) el.style.transform = t
  })
}

function shouldTick(): boolean {
  return live.size > 0 && !document.hidden && !isAppAway() && hasActiveSpinner()
}

function syncTimer(): void {
  if (shouldTick()) {
    if (!timer) timer = setInterval(tick, STEP_MS)
  } else if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function attachListeners(): void {
  if (offAway) return
  offAway = onAppAway(() => syncTimer())
  let prevScreen = getState().screen
  offStore = subscribe(() => {
    const next = getState().screen
    if (next !== prevScreen) {
      prevScreen = next
      syncTimer()
    }
  })
  document.addEventListener('visibilitychange', syncTimer)
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver(entries => {
      let changed = false
      for (const e of entries) {
        const target = e.target as HTMLElement
        if (!live.has(target)) continue
        if (e.isIntersecting) changed = hidden.delete(target) || changed
        else if (!hidden.has(target)) {
          hidden.add(target)
          changed = true
        }
      }
      if (changed) syncTimer()
    })
  }
}

function detachListeners(): void {
  if (offAway) {
    offAway()
    offAway = null
  }
  if (offStore) {
    offStore()
    offStore = null
  }
  if (io) {
    io.disconnect()
    io = null
  }
  hidden.clear()
  document.removeEventListener('visibilitychange', syncTimer)
}

/** Registers a spinner element with the shared tick; returns the cleanup. Exported for tests. */
export function trackSpinner(el: HTMLElement): () => void {
  live.add(el)
  el.style.transform = angle()
  attachListeners()
  io?.observe(el)
  syncTimer()
  return () => {
    live.delete(el)
    hidden.delete(el)
    io?.unobserve(el)
    if (!live.size) {
      detachListeners()
      syncTimer()
    } else {
      syncTimer()
    }
  }
}

export function spinnersTicking(): boolean {
  return timer !== null
}

export function Spinner({ small = false }: { small?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => (ref.current ? trackSpinner(ref.current) : undefined), [])
  return <span ref={ref} className={small ? 'spinner small' : 'spinner'} />
}
