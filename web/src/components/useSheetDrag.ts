import { useRef } from 'react'
import { haptic } from '../bridge'

/** How far down (px) a slow drag must go to close, at most: a short sheet closes at a third of its height. */
export const CLOSE_PX = 110
/** A flick this fast (px per ms) closes the sheet even when it moved little (at least FLICK_MIN_PX). */
export const FLICK_SPEED = 0.5
const FLICK_MIN_PX = 30
/** Pulled up past its height, the sheet stretches from its bottom edge (as Android's overscroll does), at most this. */
export const STRETCH_MAX = 0.04

/** Where a sheet goes when let go: back to its height or closed (its two resting places). */
export function sheetRest(dy: number, ms: number, height: number): 'open' | 'closed' {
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

// A bottom sheet's height is its most: drag its top strip (grip + title) down and it follows the finger; let go and it
// snaps back to that height with the bounce spring, or closes when it went far or fast enough. Pulled up, it stretches
// a little from its bottom edge and springs back. The phone gives one tick as the drag crosses the point where letting
// go would close it, either way.
export function useSheetDrag(onClose: () => void) {
  const el = useRef<HTMLDivElement>(null)
  const st = useRef<{ y0: number; t0: number; dy: number; id: number; h: number; armed: boolean } | null>(null)
  const set = (dy: number, how: 'finger' | 'back' | 'away') => {
    const n = el.current
    if (!n) return
    n.style.transition =
      how === 'finger' ? 'none' : how === 'back' ? 'transform var(--motion-bounce) var(--spring-bounce)' : 'transform var(--motion-settle) var(--spring-gentle)'
    n.style.transformOrigin = '50% 100%'
    const h = st.current?.h ?? n.getBoundingClientRect().height
    n.style.transform = dy > 0 ? `translateY(${dy}px)` : dy < 0 ? `scaleY(${1 + sheetStretch(-dy, h)})` : ''
  }
  const settle = (moved: boolean) => {
    // Once back in place the sheet's own styles take over again (its arrival, a later height change).
    const n = el.current
    if (!n) return
    const done = (e?: TransitionEvent) => {
      if (e && e.target !== n) return // a control inside the sheet finished its own transition
      n.removeEventListener('transitionend', done)
      if (st.current) return
      n.style.transition = ''
      n.style.transform = ''
      n.style.transformOrigin = ''
    }
    if (!moved || tokenMs('--motion-bounce', 480) === 0) return done()
    n.addEventListener('transitionend', done)
  }
  const bind = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      const n = el.current
      if (!n || e.clientY - n.getBoundingClientRect().top > 64) return
      // A control in the top strip (a menu header's Rename button, its title field) takes its own tap: capturing the
      // pointer here would send the tap to the sheet instead.
      if ((e.target as Element).closest?.('button, input, textarea, a, [role="switch"]')) return
      st.current = { y0: e.clientY, t0: Date.now(), dy: 0, id: e.pointerId, h: n.getBoundingClientRect().height, armed: false }
      n.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const s = st.current
      if (!s) return
      s.dy = e.clientY - s.y0
      const armed = s.dy > Math.min(CLOSE_PX, s.h / 3)
      if (armed !== s.armed) {
        s.armed = armed
        haptic()
      }
      set(s.dy, 'finger')
    },
    onPointerUp: () => {
      const s = st.current
      st.current = null
      if (!s) return
      if (sheetRest(s.dy, Date.now() - s.t0, s.h) === 'closed') {
        set(Math.max(s.h, s.dy) + 40, 'away')
        setTimeout(onClose, Math.min(tokenMs('--motion-settle', 400), 260))
      } else {
        set(0, 'back')
        settle(s.dy !== 0)
      }
    },
    onPointerCancel: () => {
      const moved = !!st.current?.dy
      st.current = null
      set(0, 'back')
      settle(moved)
    },
  }
  return { ref: el, bind }
}
