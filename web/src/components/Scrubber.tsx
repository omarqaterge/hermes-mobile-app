import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { haptic } from '../bridge'
import { nearestMark, SCRUB_MAX_TICKS, type Mark } from '../scrub'

/**
 * The rail on the right edge of a long chat: quiet evenly-spaced micro-dashes (capped at SCRUB_MAX_TICKS so long chats
 * stay airy) and an amber thumb that follows the scroll (a sleek dash on a message, morphing into a pill between
 * messages). Drag along it to browse through messages via the 2-line frosted preview card with a proximity index wave
 * without scrolling the page, then lift your finger to jump there; a tap jumps to the nearest message. Drag logic uses
 * pointer events (they also fire for touch because the rail has `touch-action: none`); the touch handlers only keep the
 * swipe/pull gestures and the list's own scrolling away from it.
 */
export function Scrubber({
  marks,
  current,
  rail,
  pos,
  onPick,
  onWake,
  onHoverChange,
}: {
  marks: Mark[]
  current: number
  /** The rail element, so `Chat` can move the thumb on every scroll frame without re-rendering. */
  rail: RefObject<HTMLDivElement | null>
  /** Where the screen is, counted in marks (`railPosition`). */
  pos: RefObject<number>
  onPick: (markIndex: number) => void
  /** Keeps the rail visible briefly after a drag/tap or keyboard move before fading away. */
  onWake?: () => void
  /** Reveals the rail on desktop mouse hover and keeps it visible while the pointer stays over it. */
  onHoverChange?: (hovering: boolean) => void
}) {
  const [picked, setPicked] = useState<number | null>(null)
  const pickedRef = useRef<number | null>(null)
  const pointerIdRef = useRef<number | null>(null)
  const rectRef = useRef<{ top: number; height: number } | null>(null)
  const n = marks.length

  // Not React's onTouchMove: that listener is passive and cannot stop the chat scrolling under the finger.
  useEffect(() => {
    const el = rail.current
    if (!el) return
    const stop = (e: TouchEvent) => {
      e.stopPropagation()
      if (e.cancelable) e.preventDefault()
    }
    el.addEventListener('touchmove', stop, { passive: false })
    return () => el.removeEventListener('touchmove', stop)
  }, [rail])
  // While a finger is on the rail, <html data-scrubbing> tells glass.css to make a toast solid (the label above the rail
  // is glass too). An attribute on <html>, not `.app:has(.scrubber.active)`: a :has() over the whole app is re-checked
  // as each streamed word arrives.
  const scrubbing = picked !== null
  useEffect(() => {
    if (!scrubbing) return
    document.documentElement.setAttribute('data-scrubbing', '')
    return () => document.documentElement.removeAttribute('data-scrubbing')
  }, [scrubbing])
  // While a finger is on the rail the thumb sits on the picked tick; otherwise it follows the scroll.
  useLayoutEffect(() => paintRail(rail.current, picked ?? pos.current ?? 0, marks.length, true), [picked, marks.length, rail, pos])

  const pickAt = (clientY: number) => {
    const r = rectRef.current ?? rail.current?.getBoundingClientRect()
    if (!r || !r.height) return
    const k = nearestMark(marks, (clientY - r.top) / r.height)
    if (k !== pickedRef.current) {
      pickedRef.current = k
      setPicked(k)
      haptic()
    }
  }
  const finish = (commit: boolean) => {
    const k = pickedRef.current
    pickedRef.current = null
    pointerIdRef.current = null
    rectRef.current = null
    setPicked(null)
    onWake?.()
    if (commit && k !== null) onPick(Math.min(k, marks.length - 1))
  }

  const shown = picked ?? current
  const at = (k: number) => (n > 1 ? (k / (n - 1)) * 100 : 0)
  const tickCount = Math.min(n, SCRUB_MAX_TICKS)
  const activeTick = picked !== null && tickCount > 1 ? Math.round((picked / Math.max(1, n - 1)) * (tickCount - 1)) : 0
  const mark = marks[Math.min(shown, n - 1)]
  return (
    <div
      ref={rail}
      className={`scrubber${picked !== null ? ' active' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label="Jump to a message"
      aria-orientation="vertical"
      aria-valuemin={1}
      aria-valuemax={n}
      aria-valuenow={shown + 1}
      aria-valuetext={mark?.text}
      onTouchStart={e => e.stopPropagation()}
      onTouchEnd={e => e.stopPropagation()}
      onPointerEnter={e => {
        if (e.pointerType === 'mouse') onHoverChange?.(true)
      }}
      onPointerLeave={e => {
        if (e.pointerType === 'mouse') onHoverChange?.(false)
      }}
      onDragStart={e => e.preventDefault()}
      onPointerDown={e => {
        if (e.button !== 0 || pointerIdRef.current !== null) return
        e.preventDefault()
        e.stopPropagation()
        pointerIdRef.current = e.pointerId
        const r = rail.current?.getBoundingClientRect()
        rectRef.current = r && r.height ? { top: r.top, height: r.height } : null
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* synthetic pointers can't be captured */
        }
        pickedRef.current = null
        pickAt(e.clientY)
      }}
      onPointerMove={e => {
        if (pointerIdRef.current !== e.pointerId) return
        e.stopPropagation()
        if (pickedRef.current !== null) pickAt(e.clientY)
      }}
      onPointerUp={e => {
        if (pointerIdRef.current !== e.pointerId) return
        e.stopPropagation()
        if (e.pointerType === 'mouse') {
          const r = rail.current?.getBoundingClientRect()
          if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
            onHoverChange?.(false)
          }
        }
        finish(true)
      }}
      onPointerCancel={e => {
        if (pointerIdRef.current !== e.pointerId) return
        finish(false)
      }}
      onLostPointerCapture={e => {
        if (pointerIdRef.current !== e.pointerId) return
        finish(false)
      }}
      onKeyDown={e => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        onWake?.()
        // Part way through a reply, ArrowUp goes back to the start of that message first.
        const back = (pos.current ?? 0) - current > 0.02 ? 0 : -1
        const k = Math.min(n - 1, Math.max(0, current + (e.key === 'ArrowUp' ? back : 1)))
        if (k !== current || back === 0) onPick(k)
      }}
    >
      <div className="scrub-rail" aria-hidden="true">
        {Array.from({ length: tickCount }, (_, i) => {
          const top = tickCount > 1 ? (i / (tickCount - 1)) * 100 : 0
          const dist = picked !== null ? Math.abs(i - activeTick) : -1
          const wave = dist >= 0 && dist <= 3 ? ` wave-${dist}` : ''
          return <span key={i} className={`scrub-tick${wave}`} style={{ top: `${top}%` }} />
        })}
        <span className="scrub-thumb" />
      </div>
      {picked !== null && mark && (
        <div className="scrub-bubble" style={{ top: `clamp(38px, ${at(picked)}%, calc(100% - 38px))` }} aria-hidden="true">
          <div className="scrub-head">
            <span className="scrub-num">
              {picked + 1} / {n}
            </span>
          </div>
          <div className="scrub-text">{mark.text}</div>
        </div>
      )}
    </div>
  )
}

/** Moves the thumb to `pos` (in marks). Near a tick it is pulled onto it and turns into the tick's shape (`--merge` 1);
 * half way between two ticks it is a full pill. Skipped while a finger is on the rail unless `force`. */
export function paintRail(el: HTMLElement | null, pos: number, n: number, force = false) {
  if (!el || n < 1 || (!force && el.classList.contains('active'))) return
  const p = Math.min(n - 1, Math.max(0, Number.isFinite(pos) ? pos : 0))
  const k = Math.round(p)
  const merge = Math.max(0, 1 - Math.abs(p - k) * 4)
  const shown = p + (k - p) * merge
  el.style.setProperty('--thumb', `${n > 1 ? (shown / (n - 1)) * 100 : 0}%`)
  el.style.setProperty('--merge', merge.toFixed(3))
}
