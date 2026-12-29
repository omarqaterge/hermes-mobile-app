import { useEffect, type RefObject } from 'react'

const MAX_TOUCH_PULL = 72
const TOUCH_RESIST = 160
const MAX_WHEEL_PULL = 56
const WHEEL_RESIST = 140
const SPRING = 'transform 360ms cubic-bezier(0.22, 1.12, 0.36, 1)'
const WHEEL_IDLE_MS = 120
const EDGE_EPS = 1.5

const damp = (raw: number, max: number, resist: number) =>
  Math.sign(raw) * max * (1 - 1 / (1 + Math.abs(raw) / resist))

const motionOff = () => document.documentElement.dataset.motion === 'off'

const INTERACTIVE_SKIP = 'input[type="range"], .slider, .rs-track, .sheet-backdrop, .dialog-backdrop'

const resolveElement = (t: EventTarget | null): Element | null =>
  t instanceof Element ? t : t instanceof Node ? t.parentElement : null

const scrollsVertically = (el: Element | null, root: HTMLElement): boolean => {
  for (let n = el; n && n !== root && n !== document.body; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 2) {
      const oy = getComputedStyle(n).overflowY
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true
    }
  }
  return false
}

const shouldSkipTarget = (t: EventTarget | null, root: HTMLElement, extraSkip?: string): boolean => {
  const el = resolveElement(t)
  if (!el) return false
  if (el.closest(INTERACTIVE_SKIP)) return true
  if (extraSkip && el.closest(extraSkip)) return true
  return scrollsVertically(el, root)
}

export type OverscrollEdges = 'both' | 'top' | 'bottom'

export type OverscrollTarget =
  | { kind: 'element'; el: HTMLElement }
  | { kind: 'css-var'; el: HTMLElement }

export interface OverscrollOptions {
  edges?: OverscrollEdges
  extraSkip?: string
  canStart?: (e: TouchEvent | WheelEvent) => boolean
  maxTouchPull?: number
  touchResist?: number
  maxWheelPull?: number
  wheelResist?: number
}

/** Imperative rubber-band overscroll installer for Settings screens and the side-panel chat list (both edges), and the
 *  Chat list (top edge only). Pulls smoothly past enabled edges on touch drag and wheel scroll, then springs back on
 *  release. Respects `html[data-motion="off"]`. */
export function installOverscrollBounce(
  scroller: HTMLElement,
  target: OverscrollTarget,
  options: OverscrollOptions = {}
): () => void {
  const edges = options.edges ?? 'both'
  const allowTop = edges === 'both' || edges === 'top'
  const allowBottom = edges === 'both' || edges === 'bottom'
  const { extraSkip, canStart } = options
  const maxTouchPull = options.maxTouchPull ?? MAX_TOUCH_PULL
  const touchResist = options.touchResist ?? TOUCH_RESIST
  const maxWheelPull = options.maxWheelPull ?? MAX_WHEEL_PULL
  const wheelResist = options.wheelResist ?? WHEEL_RESIST

  let activeTouchId: number | null | undefined = null
  let hasActiveTouch = false
  let touchStartY = 0
  let touchStartX = 0
  let pullOriginY = 0
  let wasAtTop = false
  let wasAtBottom = false
  let touchPulling = false
  let touchLockedOut = false
  let touchOffset = 0
  let wheelRaw = 0
  let activeTransform = false
  let wheelTimer: number | null = null
  let settleTimer: number | null = null
  let endListener: (() => void) | null = null

  const findTouch = (list: TouchList, id: number | null | undefined): Touch | null => {
    if (!list.length) return null
    for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
    return id == null ? list[0] : null
  }

  const clearSettle = () => {
    if (settleTimer != null) {
      window.clearTimeout(settleTimer)
      settleTimer = null
    }
    if (endListener && target.kind === 'element') {
      target.el.removeEventListener('transitionend', endListener)
      endListener = null
    }
    if (target.kind === 'css-var') {
      target.el.classList.remove('overscroll-release')
    }
  }
  const clearWheelTimer = () => {
    if (wheelTimer != null) {
      window.clearTimeout(wheelTimer)
      wheelTimer = null
    }
  }
  const clearVisual = () => {
    activeTransform = false
    if (target.kind === 'element') {
      target.el.style.transition = ''
      target.el.style.transform = ''
      target.el.style.willChange = ''
    } else {
      target.el.classList.remove('overscrolling', 'overscroll-release')
      target.el.style.removeProperty('--overscroll-y')
    }
  }
  const resetImmediate = () => {
    clearSettle()
    clearWheelTimer()
    touchPulling = false
    touchOffset = 0
    wheelRaw = 0
    clearVisual()
  }
  const apply = (px: number) => {
    clearSettle()
    activeTransform = px !== 0
    if (target.kind === 'element') {
      target.el.style.willChange = 'transform'
      target.el.style.transition = 'none'
      target.el.style.transform = `translate3d(0, ${px.toFixed(1)}px, 0)`
    } else {
      target.el.classList.add('overscrolling')
      target.el.style.setProperty('--overscroll-y', `${px.toFixed(1)}px`)
    }
  }
  const springBack = () => {
    clearWheelTimer()
    clearSettle()
    touchPulling = false
    touchOffset = 0
    wheelRaw = 0
    if (!activeTransform) {
      clearVisual()
      return
    }
    activeTransform = false
    if (motionOff()) {
      resetImmediate()
      return
    }
    if (target.kind === 'element') {
      target.el.style.transition = SPRING
      target.el.style.transform = 'translate3d(0, 0, 0)'
      const onEnd = () => {
        clearSettle()
        clearVisual()
      }
      endListener = onEnd
      target.el.addEventListener('transitionend', onEnd, { once: true })
      settleTimer = window.setTimeout(onEnd, 420)
    } else {
      target.el.classList.remove('overscrolling')
      target.el.classList.add('overscroll-release')
      target.el.style.removeProperty('--overscroll-y')
      settleTimer = window.setTimeout(() => {
        settleTimer = null
        target.el.classList.remove('overscroll-release')
      }, 420)
    }
  }

  const atTop = () => scroller.scrollTop <= EDGE_EPS
  const atBottom = () => scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - EDGE_EPS

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      if (touchPulling || touchOffset !== 0 || activeTransform) springBack()
      hasActiveTouch = false
      activeTouchId = null
      touchLockedOut = true
      return
    }
    if (motionOff()) {
      hasActiveTouch = false
      activeTouchId = null
      return
    }
    clearSettle()
    clearWheelTimer()
    wheelRaw = 0
    if (shouldSkipTarget(e.target, scroller, extraSkip) || (canStart && !canStart(e))) {
      hasActiveTouch = false
      activeTouchId = null
      touchLockedOut = true
      return
    }
    const touch = e.touches[0]
    hasActiveTouch = true
    activeTouchId = touch.identifier
    touchStartY = touch.clientY
    touchStartX = touch.clientX
    pullOriginY = touch.clientY
    wasAtTop = atTop()
    wasAtBottom = atBottom()
    touchPulling = false
    touchLockedOut = false
    touchOffset = 0
  }
  const onTouchMove = (e: TouchEvent) => {
    if (touchLockedOut || !hasActiveTouch || e.touches.length !== 1 || motionOff()) return
    const touch = findTouch(e.touches, activeTouchId)
    if (!touch) return
    const y = touch.clientY
    const x = touch.clientX
    if (!touchPulling) {
      if (canStart && !canStart(e)) {
        touchLockedOut = true
        return
      }
      const dy = y - touchStartY
      const dx = x - touchStartX
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
        touchLockedOut = true
        return
      }
      if (Math.abs(dy) < 4 || Math.abs(dy) < Math.abs(dx)) return
      const pullTop = allowTop && dy > 0 && atTop()
      const pullBottom = allowBottom && dy < 0 && atBottom()
      if (!pullTop && !pullBottom) {
        // Pulling past a disabled edge (e.g. bottom of Chat, owned by /btw): lock out cleanly for this gesture.
        if ((!allowBottom && dy < 0 && atBottom()) || (!allowTop && dy > 0 && atTop())) {
          touchLockedOut = true
          return
        }
        touchStartY = y
        touchStartX = x
        wasAtTop = atTop()
        wasAtBottom = atBottom()
        return
      }
      touchPulling = true
      const startedAtEdge = (pullTop && wasAtTop) || (pullBottom && wasAtBottom)
      if (startedAtEdge) {
        pullOriginY = touchStartY
      } else {
        // Scrolled into the edge mid-gesture: anchor here so the next move stretches smoothly from 0.
        pullOriginY = y
        if (e.cancelable) e.preventDefault()
        return
      }
    }
    const pull = y - pullOriginY
    if (pull === 0) {
      if (touchOffset !== 0) {
        touchOffset = 0
        apply(0)
      }
      if (e.cancelable) e.preventDefault()
      return
    }
    const valid = (pull > 0 && allowTop && atTop()) || (pull < 0 && allowBottom && atBottom())
    if (!valid) {
      if (touchOffset !== 0 || activeTransform) resetImmediate()
      touchPulling = false
      touchStartY = y
      touchStartX = x
      wasAtTop = atTop()
      wasAtBottom = atBottom()
      return
    }
    if (e.cancelable) e.preventDefault()
    touchOffset = damp(pull, maxTouchPull, touchResist)
    apply(touchOffset)
  }
  const onTouchEnd = (e: TouchEvent) => {
    if (hasActiveTouch && findTouch(e.touches, activeTouchId)) return
    hasActiveTouch = false
    activeTouchId = null
    touchLockedOut = false
    if (touchPulling || touchOffset !== 0 || activeTransform) springBack()
  }
  const onWheel = (e: WheelEvent) => {
    if (motionOff() || shouldSkipTarget(e.target, scroller, extraSkip) || (canStart && !canStart(e)) || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
    const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY
    const pushingTop = allowTop && delta < 0 && atTop()
    const pushingBottom = allowBottom && delta > 0 && atBottom()
    const reversing = (wheelRaw > 0 && delta > 0) || (wheelRaw < 0 && delta < 0)
    if (!pushingTop && !pushingBottom && !reversing) return
    if (reversing) {
      const next = wheelRaw - delta * 0.75
      if (Math.sign(next) !== Math.sign(wheelRaw) || Math.abs(next) < 2) {
        resetImmediate()
        return
      }
      wheelRaw = next
    } else {
      const nextRaw = Math.max(-420, Math.min(420, wheelRaw - delta * 0.65))
      if ((nextRaw > 0 && !allowTop) || (nextRaw < 0 && !allowBottom)) return
      wheelRaw = nextRaw
    }
    if (e.cancelable) e.preventDefault()
    apply(damp(wheelRaw, maxWheelPull, wheelResist))
    clearWheelTimer()
    wheelTimer = window.setTimeout(springBack, WHEEL_IDLE_MS)
  }

  scroller.addEventListener('touchstart', onTouchStart, { passive: true })
  scroller.addEventListener('touchmove', onTouchMove, { passive: false })
  scroller.addEventListener('touchend', onTouchEnd, { passive: true })
  scroller.addEventListener('touchcancel', onTouchEnd, { passive: true })
  scroller.addEventListener('wheel', onWheel, { passive: false })
  return () => {
    scroller.removeEventListener('touchstart', onTouchStart)
    scroller.removeEventListener('touchmove', onTouchMove)
    scroller.removeEventListener('touchend', onTouchEnd)
    scroller.removeEventListener('touchcancel', onTouchEnd)
    scroller.removeEventListener('wheel', onWheel)
    resetImmediate()
  }
}

/** Rubber-band overscroll for Settings screens: pulls smoothly past the top or bottom edge on touch drag and wheel
 *  scroll, then springs back into place on release. Respects `html[data-motion="off"]`. */
export function useOverscrollBounce(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  resetKey?: string | number
) {
  useEffect(() => {
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!enabled || !scroller || !content) return
    return installOverscrollBounce(scroller, { kind: 'element', el: content }, { edges: 'both' })
  }, [scrollRef, contentRef, enabled])

  useEffect(() => {
    if (!enabled) return
    const scroller = scrollRef.current
    const content = contentRef.current
    if (scroller) scroller.scrollTop = 0
    if (content) {
      content.style.transition = ''
      content.style.transform = ''
      content.style.willChange = ''
    }
  }, [enabled, resetKey, scrollRef, contentRef])
}
