import { useEffect, useRef } from 'react'
import { haptic } from '../bridge'

/** How far down (px) a slow drag must go to close, at most: a short sheet closes at a third of its height. */
export const CLOSE_PX = 110
/** A flick this fast (px per ms) closes the sheet even when it moved little (at least FLICK_MIN_PX). */
export const FLICK_SPEED = 0.5
const FLICK_MIN_PX = 30
/** Finger travel (px) before the sheet begins following the pointer, so a plain tap never starts a bounce. */
const DRAG_SLOP = 4
/** Pulled up past its height, the sheet stretches from its bottom edge (as Android's overscroll does), at most this. */
export const STRETCH_MAX = 0.04

/** Where a sheet goes when let go: back to its height or closed (its two resting places).
 *  When `velocity` (trailing px/ms over the end of the drag) is given, a flick back up cancels closing unless the sheet
 *  was already pulled most of the way off-screen. */
export function sheetRest(dy: number, ms: number, height: number, velocity?: number): 'open' | 'closed' {
  if (velocity !== undefined && velocity < -FLICK_SPEED && dy <= height * 0.6) return 'open'
  const fast = dy / Math.max(1, ms) > FLICK_SPEED
  return dy > Math.min(CLOSE_PX, height / 3) || (fast && dy > FLICK_MIN_PX) ? 'closed' : 'open'
}

/** The stretch for an upward pull of `up` px: grows ever more slowly, never past STRETCH_MAX. */
export function sheetStretch(up: number, height: number): number {
  if (up <= 0 || height <= 0) return 0
  return STRETCH_MAX * (1 - Math.exp(-up / Math.max(120, height)))
}

/** A motion token's length in ms (motion.css; 0 when Animations is Off). */
function tokenMs(name: string, fallback: number): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return fallback
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n
}

type DragState = {
  y0: number
  t0: number
  dy: number
  id: number
  h: number
  armed: boolean
  moved: boolean
  samples: Array<{ y: number; t: number }>
}

// A bottom sheet's height is its most: drag its top strip (grip + title) down and it follows the finger; let go and it
// snaps back to that height with the bounce spring, or closes when it went far or fast enough. Pulled up, it stretches
// a little from its bottom edge and springs back. The phone gives one tick as the drag crosses the point where letting
// go would close it, either way.
export function useSheetDrag(onClose: () => void) {
  const el = useRef<HTMLDivElement>(null)
  const st = useRef<DragState | null>(null)
  const closing = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const settleClean = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      clearTimeout(closeTimer.current)
      clearTimeout(settleTimer.current)
      settleClean.current?.()
    },
    []
  )

  const set = (dy: number, how: 'finger' | 'back' | 'away', height?: number) => {
    const n = el.current
    if (!n) return
    n.style.willChange = 'transform'
    n.style.transition =
      how === 'finger' ? 'none' : how === 'back' ? 'transform var(--motion-bounce) var(--spring-bounce)' : 'transform var(--motion-base) var(--spring-gentle)'
    n.style.transformOrigin = '50% 100%'
    const h = height ?? st.current?.h ?? n.getBoundingClientRect().height
    n.style.transform = dy > 0 ? `translateY(${dy}px)` : dy < 0 ? `scaleY(${1 + sheetStretch(-dy, h)})` : ''
  }

  const settle = (moved: boolean) => {
    // Once back in place the sheet's own styles take over again (its arrival, a later height change).
    const n = el.current
    if (!n) return
    settleClean.current?.()
    clearTimeout(settleTimer.current)
    const done = (e?: TransitionEvent) => {
      if (e && e.target !== n) return // a control inside the sheet finished its own transition
      clearTimeout(settleTimer.current)
      n.removeEventListener('transitionend', done)
      settleClean.current = null
      if (st.current || closing.current) return
      n.style.transition = ''
      n.style.transform = ''
      n.style.transformOrigin = ''
      n.style.willChange = ''
    }
    const ms = tokenMs('--motion-bounce', 480)
    if (!moved || ms === 0) return done()
    n.addEventListener('transitionend', done)
    settleClean.current = () => n.removeEventListener('transitionend', done)
    settleTimer.current = setTimeout(() => done(), ms + 60)
  }

  const bind = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      const n = el.current
      if (!n || e.button !== 0 || st.current || closing.current) return
      const rect = n.getBoundingClientRect()
      if (e.clientY - rect.top > 64) return
      // A control in the top strip (a menu header's Rename button, its title field, or horizontally scrollable BTW tabs)
      // takes its own tap/scroll: capturing the pointer here would send it to the sheet instead.
      if ((e.target as Element).closest?.('button, input, textarea, a, [role="switch"], .btw-tabs')) return
      e.stopPropagation()
      settleClean.current?.()
      clearTimeout(settleTimer.current)
      const now = Date.now()
      st.current = { y0: e.clientY, t0: now, dy: 0, id: e.pointerId, h: rect.height, armed: false, moved: false, samples: [{ y: e.clientY, t: now }] }
      try {
        n.setPointerCapture(e.pointerId)
      } catch {
        /* synthetic pointers can't be captured */
      }
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const s = st.current
      if (!s || e.pointerId !== s.id) return
      const now = Date.now()
      s.samples.push({ y: e.clientY, t: now })
      while (s.samples.length > 2 && now - s.samples[0].t > 100) s.samples.shift()
      const dy = e.clientY - s.y0
      if (!s.moved) {
        if (Math.abs(dy) < DRAG_SLOP) return
        s.moved = true
      }
      s.dy = dy
      const armed = s.dy > Math.min(CLOSE_PX, s.h / 3)
      if (armed !== s.armed) {
        s.armed = armed
        haptic()
      }
      set(s.dy, 'finger', s.h)
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      const s = st.current
      if (!s || e.pointerId !== s.id) return
      st.current = null
      if (!s.moved) return
      const now = Date.now()
      const a = s.samples[0]
      const b = s.samples[s.samples.length - 1]
      const v = b.t - a.t >= 10 ? (b.y - a.y) / (b.t - a.t) : undefined
      if (sheetRest(s.dy, now - s.t0, s.h, v) === 'closed') {
        closing.current = true
        set(Math.max(s.h, s.dy) + 40, 'away', s.h)
        const ms = tokenMs('--motion-base', 220)
        if (ms === 0) onClose()
        else closeTimer.current = setTimeout(onClose, ms)
      } else {
        set(0, 'back', s.h)
        settle(s.dy !== 0)
      }
    },
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => {
      const s = st.current
      if (!s || e.pointerId !== s.id) return
      st.current = null
      if (!s.moved) return
      set(0, 'back', s.h)
      settle(s.dy !== 0)
    },
  }
  return { ref: el, bind }
}
