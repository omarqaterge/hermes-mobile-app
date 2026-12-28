import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { haptic } from '../bridge'
import { nearestMark, SCRUB_MAX_TICKS, type Mark } from '../scrub'

/**
 * Dynamic index wave rail on the right edge of a scrollable chat: SCRUB_MAX_TICKS (30) evenly-spaced micro-dashes
 * with an amber thumb that sits as a horizontal dash on a message and morphs into a vertical pill while scrolling
 * between messages. Hovering with a mouse ripples the proximity wave under the cursor; dragging snaps the amber wave
 * peak to the pointer and opens the 2-line frosted preview card without scrolling the page, then lifting jumps there.
 * Drag logic uses pointer events (they also fire for touch because the rail has `touch-action: none`); the touch
 * handlers only keep swipe/pull gestures and list scrolling away from it.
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
  const [dragTick, setDragTick] = useState<number | null>(null)
  const [hoverTick, setHoverTick] = useState<number | null>(null)
  const pickedRef = useRef<number | null>(null)
  const dragTickRef = useRef<number | null>(null)
  const hoverTickRef = useRef<number | null>(null)
  const pointerIdRef = useRef<number | null>(null)
  const rectRef = useRef<{ top: number; height: number } | null>(null)
  const n = marks.length
  const tickCount = SCRUB_MAX_TICKS

  const tickForY = (clientY: number, rect?: { top: number; height: number } | null): { frac: number; tick: number } | null => {
    const r = rect ?? rail.current?.getBoundingClientRect()
    if (!r || !r.height) return null
    const frac = Math.min(1, Math.max(0, (clientY - r.top) / r.height))
    const tick = Math.round(frac * (tickCount - 1))
    return { frac, tick }
  }
  const setHover = (next: number | null) => {
    if (hoverTickRef.current === next) return
    hoverTickRef.current = next
    setHoverTick(next)
  }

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
  // While scrubbing, pin the amber wave peak directly onto the active wave tick; otherwise follow the scroll.
  useLayoutEffect(() => {
    const el = rail.current
    if (!el) return
    if (picked !== null && dragTick !== null) {
      el.style.setProperty('--thumb', `${(dragTick / (tickCount - 1)) * 100}%`)
      el.style.setProperty('--merge', '1')
      return
    }
    paintRail(el, pos.current ?? 0, marks.length, true)
  }, [picked, dragTick, marks.length, rail, pos, tickCount])

  const pickAt = (clientY: number) => {
    const hit = tickForY(clientY, rectRef.current)
    if (!hit) return
    if (hit.tick !== dragTickRef.current) {
      dragTickRef.current = hit.tick
      setDragTick(hit.tick)
    }
    const k = nearestMark(marks, hit.frac)
    if (k !== pickedRef.current) {
      pickedRef.current = k
      setPicked(k)
      haptic()
    }
  }
  const finish = (commit: boolean) => {
    const k = pickedRef.current
    pickedRef.current = null
    dragTickRef.current = null
    pointerIdRef.current = null
    rectRef.current = null
    setPicked(null)
    setDragTick(null)
    onWake?.()
    if (commit && k !== null) onPick(Math.min(k, marks.length - 1))
  }

  const shown = picked ?? current
  const waveCenter = picked !== null ? dragTick : hoverTick
  const bubblePct = dragTick !== null ? (dragTick / (tickCount - 1)) * 100 : n > 1 ? (shown / (n - 1)) * 100 : 0
  const mark = marks[Math.min(shown, n - 1)]
  return (
    <div
      ref={rail}
      className={`scrubber${picked !== null ? ' active' : ''}${picked === null && hoverTick !== null ? ' hovering' : ''}`}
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
        if (e.pointerType !== 'mouse') return
        onHoverChange?.(true)
        if (pointerIdRef.current === null) {
          const hit = tickForY(e.clientY)
          if (hit) setHover(hit.tick)
        }
      }}
      onPointerLeave={e => {
        if (e.pointerType !== 'mouse') return
        setHover(null)
        onHoverChange?.(false)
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
        setHover(null)
        pickedRef.current = null
        dragTickRef.current = null
        pickAt(e.clientY)
      }}
      onPointerMove={e => {
        if (pointerIdRef.current === e.pointerId) {
          e.stopPropagation()
          if (pickedRef.current !== null) pickAt(e.clientY)
          return
        }
        if (e.pointerType === 'mouse' && pointerIdRef.current === null) {
          const hit = tickForY(e.clientY)
          if (hit) setHover(hit.tick)
        }
      }}
      onPointerUp={e => {
        if (pointerIdRef.current !== e.pointerId) return
        e.stopPropagation()
        if (e.pointerType === 'mouse') {
          const r = rail.current?.getBoundingClientRect()
          const inside = Boolean(r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)
          if (inside) {
            const hit = tickForY(e.clientY, r)
            setHover(hit ? hit.tick : null)
          } else {
            setHover(null)
            onHoverChange?.(false)
          }
        }
        finish(true)
      }}
      onPointerCancel={e => {
        if (pointerIdRef.current !== e.pointerId) return
        setHover(null)
        finish(false)
      }}
      onLostPointerCapture={e => {
        if (pointerIdRef.current !== e.pointerId) return
        setHover(null)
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
          const dist = waveCenter !== null ? Math.abs(i - waveCenter) : -1
          const wave = dist >= 0 && dist <= 4 ? ` wave-${dist}` : ''
          return <span key={i} className={`scrub-tick${wave}`} style={{ top: `${top}%` }} />
        })}
        <span className="scrub-thumb" />
      </div>
      {picked !== null && mark && (
        <div className="scrub-bubble" style={{ top: `clamp(38px, ${bubblePct}%, calc(100% - 38px))` }} aria-hidden="true">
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

/** Moves the amber thumb to `pos` (in marks). Near a user message it pulls onto that position and melts into a
 * horizontal dash (`--merge` 1); between messages it morphs into a vertical pill (`--merge` 0). Skipped while
 * scrubbing unless `force`. */
export function paintRail(el: HTMLElement | null, pos: number, n: number, force = false) {
  if (!el || n < 1 || (!force && el.classList.contains('active'))) return
  const p = Math.min(n - 1, Math.max(0, Number.isFinite(pos) ? pos : 0))
  const k = Math.round(p)
  const merge = Math.max(0, 1 - Math.abs(p - k) * 4)
  const shown = p + (k - p) * merge
  el.style.setProperty('--thumb', `${n > 1 ? (shown / (n - 1)) * 100 : 0}%`)
  el.style.setProperty('--merge', merge.toFixed(3))
}
