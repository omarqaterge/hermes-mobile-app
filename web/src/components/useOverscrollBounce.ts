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

const interactiveTarget = (t: EventTarget | null) =>
  t instanceof Element && Boolean(t.closest('input[type="range"], .slider, .rs-track, .sheet-backdrop, .dialog-backdrop'))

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

    let touchStartY = 0
    let touchStartX = 0
    let touchPulling = false
    let touchOffset = 0
    let wheelRaw = 0
    let wheelTimer: number | null = null
    let settleTimer: number | null = null

    const clearSettle = () => {
      if (settleTimer != null) {
        window.clearTimeout(settleTimer)
        settleTimer = null
      }
    }
    const clearWheelTimer = () => {
      if (wheelTimer != null) {
        window.clearTimeout(wheelTimer)
        wheelTimer = null
      }
    }
    const resetImmediate = () => {
      clearSettle()
      clearWheelTimer()
      touchPulling = false
      touchOffset = 0
      wheelRaw = 0
      content.style.transition = ''
      content.style.transform = ''
      content.style.willChange = ''
    }
    const apply = (px: number) => {
      clearSettle()
      content.style.willChange = 'transform'
      content.style.transition = 'none'
      content.style.transform = `translate3d(0, ${px.toFixed(1)}px, 0)`
    }
    const springBack = () => {
      clearWheelTimer()
      clearSettle()
      touchPulling = false
      touchOffset = 0
      wheelRaw = 0
      if (!content.style.transform) return
      if (motionOff()) {
        resetImmediate()
        return
      }
      content.style.transition = SPRING
      content.style.transform = 'translate3d(0, 0, 0)'
      const onEnd = () => {
        content.removeEventListener('transitionend', onEnd)
        clearSettle()
        content.style.transition = ''
        content.style.transform = ''
        content.style.willChange = ''
      }
      content.addEventListener('transitionend', onEnd, { once: true })
      settleTimer = window.setTimeout(onEnd, 420)
    }

    const atTop = () => scroller.scrollTop <= EDGE_EPS
    const atBottom = () => scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - EDGE_EPS

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || motionOff() || interactiveTarget(e.target)) return
      clearSettle()
      clearWheelTimer()
      wheelRaw = 0
      touchStartY = e.touches[0].clientY
      touchStartX = e.touches[0].clientX
      touchPulling = false
      touchOffset = 0
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1 || motionOff() || interactiveTarget(e.target)) return
      const dy = e.touches[0].clientY - touchStartY
      const dx = e.touches[0].clientX - touchStartX
      if (!touchPulling) {
        if (Math.abs(dy) < 4 || Math.abs(dy) < Math.abs(dx)) return
        const pullTop = dy > 0 && atTop()
        const pullBottom = dy < 0 && atBottom()
        if (!pullTop && !pullBottom) {
          touchStartY = e.touches[0].clientY
          touchStartX = e.touches[0].clientX
          return
        }
        touchPulling = true
        touchStartY = e.touches[0].clientY
      }
      const pull = e.touches[0].clientY - touchStartY
      const valid = (pull > 0 && atTop()) || (pull < 0 && atBottom())
      if (!valid) {
        if (touchOffset !== 0) {
          touchOffset = 0
          apply(0)
        }
        touchPulling = false
        return
      }
      e.preventDefault()
      touchOffset = damp(pull, MAX_TOUCH_PULL, TOUCH_RESIST)
      apply(touchOffset)
    }
    const onTouchEnd = () => {
      if (touchPulling || touchOffset !== 0) springBack()
    }
    const onWheel = (e: WheelEvent) => {
      if (motionOff() || interactiveTarget(e.target) || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY
      const pushingTop = delta < 0 && atTop()
      const pushingBottom = delta > 0 && atBottom()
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
        wheelRaw = Math.max(-420, Math.min(420, wheelRaw - delta * 0.65))
      }
      e.preventDefault()
      apply(damp(wheelRaw, MAX_WHEEL_PULL, WHEEL_RESIST))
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
