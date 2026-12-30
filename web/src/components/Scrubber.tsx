import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { scrubHaptic } from '../bridge'
import { SCRUB_DEFAULT_TICKS, scrubMarkForY, scrubTickCount, type Mark } from '../scrub'

const railTicksCache = new WeakMap<HTMLElement, { count: number; ticks: HTMLElement[] }>()

function getRailTicks(el: HTMLElement): HTMLElement[] {
  const rail = el.firstElementChild
  const expected = rail ? rail.childElementCount : 0
  const cached = railTicksCache.get(el)
  if (cached && cached.count === expected && (!expected || cached.ticks[0]?.isConnected)) {
    return cached.ticks
  }
  const ticks = Array.from(el.querySelectorAll<HTMLElement>('.scrub-tick'))
  railTicksCache.set(el, { count: expected, ticks })
  return ticks
}

/**
 * Full-height dynamic index wave rail on the right edge of a scrollable chat: evenly-spaced micro-dashes sized to
 * the rail height (~15 px pitch via `scrubTickCount`) with no vertical bar. While scrolling, the dashes themselves
 * carry a travelling amber wave crest (`data-crest` 0..2)
 * tracking the reading position. Hovering with a mouse ripples the proximity wave under the cursor; touching anchors
 * relative scrubbing at the current message and opens a centered borderless glass preview card without scrolling the
 * page, then dragging steps relative to the touch point and lifting commits only if the user scrubbed. Drag logic uses
 * pointer events (they also fire for touch because the rail has `touch-action: none`); the touch handlers only keep
 * swipe/pull gestures and list scrolling away from it.
 */
export const Scrubber = memo(function Scrubber({
  marks,
  current,
  rail,
  pos,
  onPick,
  onWake,
  onHoverChange,
}: {
  marks: Mark[]
  current?: number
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
  const [tickCount, setTickCount] = useState<number>(SCRUB_DEFAULT_TICKS)
  const pickedRef = useRef<number | null>(null)
  const scrubbedRef = useRef(false)
  const dragTickRef = useRef<number | null>(null)
  const hoverTickRef = useRef<number | null>(null)
  const pointerIdRef = useRef<number | null>(null)
  const rectRef = useRef<{ top: number; height: number } | null>(null)
  const startYRef = useRef<number | null>(null)
  const startMarkRef = useRef<number | null>(null)
  const n = marks.length
  const readCurrent = () =>
    current !== undefined
      ? Math.min(Math.max(0, n - 1), Math.max(0, current))
      : Math.min(Math.max(0, n - 1), Math.max(0, Math.floor((pos.current ?? 0) + 1e-6)))

  // Keep ~15 px spacing across phone, tablet, keyboard-up, and desktop heights.
  useLayoutEffect(() => {
    const el = rail.current
    if (!el) return
    const sync = (h?: number) => {
      const measured = h ?? el.getBoundingClientRect().height
      if (measured > 0) setTickCount(scrubTickCount(measured))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(entries => {
      const h = entries[0]?.contentRect?.height
      sync(h && h > 0 ? h : undefined)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [rail])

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
  // Keep the travelling scroll crest synced with the reading position whenever not actively dragging.
  useLayoutEffect(() => {
    const el = rail.current
    if (!el || picked !== null) return
    paintRail(el, pos.current ?? 0, marks.length, true)
  }, [picked, marks.length, rail, pos, tickCount])

  const pickStart = (clientY: number) => {
    const hit = tickForY(clientY, rectRef.current)
    if (!hit) return
    if (hit.tick !== dragTickRef.current) {
      dragTickRef.current = hit.tick
      setDragTick(hit.tick)
    }
    const k = readCurrent()
    startYRef.current = clientY
    startMarkRef.current = k
    scrubbedRef.current = false
    if (k !== pickedRef.current) {
      pickedRef.current = k
      setPicked(k)
    }
  }
  const pickMove = (clientY: number) => {
    const r = rectRef.current ?? rail.current?.getBoundingClientRect()
    const hit = tickForY(clientY, r)
    if (!hit || !r || !r.height) return
    if (hit.tick !== dragTickRef.current) {
      dragTickRef.current = hit.tick
      setDragTick(hit.tick)
    }
    const startY = startYRef.current ?? clientY
    const startMark = startMarkRef.current ?? readCurrent()
    const nextMark = scrubMarkForY(startY, startMark, clientY, r.top, r.height, marks.length)
    if (nextMark !== pickedRef.current) {
      pickedRef.current = nextMark
      scrubbedRef.current = true
      setPicked(nextMark)
      scrubHaptic()
    }
  }
  const finish = (commit: boolean) => {
    const k = pickedRef.current
    const scrubbed = scrubbedRef.current
    pickedRef.current = null
    scrubbedRef.current = false
    dragTickRef.current = null
    pointerIdRef.current = null
    rectRef.current = null
    startYRef.current = null
    startMarkRef.current = null
    setPicked(null)
    setDragTick(null)
    onWake?.()
    if (commit && scrubbed && k !== null) onPick(Math.min(k, marks.length - 1))
  }

  const shown = picked ?? readCurrent()
  const rawCenter = picked !== null ? dragTick : hoverTick
  const waveCenter = rawCenter !== null ? Math.min(tickCount - 1, Math.max(0, rawCenter)) : null
  const mark = marks[Math.min(shown, n - 1)]
  return (
    <>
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
          scrubbedRef.current = false
          dragTickRef.current = null
          startYRef.current = null
          startMarkRef.current = null
          pickStart(e.clientY)
        }}
        onPointerMove={e => {
          if (pointerIdRef.current === e.pointerId) {
            e.stopPropagation()
            if (pickedRef.current !== null) pickMove(e.clientY)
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
          const cur = readCurrent()
          const back = (pos.current ?? 0) - cur > 0.02 ? 0 : -1
          const k = Math.min(n - 1, Math.max(0, cur + (e.key === 'ArrowUp' ? back : 1)))
          if (k !== cur || back === 0) onPick(k)
        }}
      >
        <div className="scrub-rail" aria-hidden="true">
          {Array.from({ length: tickCount }, (_, i) => {
            const top = tickCount > 1 ? (i / (tickCount - 1)) * 100 : 0
            const dist = waveCenter !== null ? Math.abs(i - waveCenter) : -1
            const wave = dist >= 0 && dist <= 4 ? ` wave-${dist}` : ''
            return <span key={i} className={`scrub-tick${wave}`} style={{ top: `${top}%` }} />
          })}
        </div>
      </div>
      {picked !== null && mark && (
        <div className="scrub-bubble" aria-hidden="true">
          <div className="scrub-head">
            <span className="scrub-num">
              {picked + 1} / {n}
            </span>
          </div>
          <div className="scrub-text">{mark.text}</div>
        </div>
      )}
    </>
  )
})

/** Paints the travelling amber wave crest onto the rail's ticks for scroll position `pos` (in marks), without a React
 * re-render. Writes `data-crest` (`0` peak, `1` shoulder, `2` outer ripple) directly on each `.scrub-tick`; CSS
 * yields to the pointer `wave-*` classes while hovering or scrubbing. Skipped while scrubbing unless `force`. */
export function paintRail(el: HTMLElement | null, pos: number, n: number, force = false) {
  if (!el || n < 1 || (!force && el.classList.contains('active'))) return
  const p = Math.min(n - 1, Math.max(0, Number.isFinite(pos) ? pos : 0))
  const ratio = n > 1 ? p / (n - 1) : 0
  const ticks = getRailTicks(el)
  const count = ticks.length
  if (!count) return
  const center = ratio * (count - 1)
  for (let i = 0; i < count; i++) {
    const dist = Math.abs(i - center)
    const next = dist < 0.65 ? '0' : dist < 1.7 ? '1' : dist < 2.8 ? '2' : null
    const t = ticks[i]
    if (next === null) {
      if (t.hasAttribute('data-crest')) t.removeAttribute('data-crest')
    } else if (t.getAttribute('data-crest') !== next) {
      t.setAttribute('data-crest', next)
    }
  }
}
