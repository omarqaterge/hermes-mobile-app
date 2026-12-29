// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installOverscrollBounce } from './useOverscrollBounce'

function makeScroller(opts: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
  const scroller = document.createElement('div')
  const inner = document.createElement('div')
  const child = document.createElement('div')
  child.textContent = 'row'
  inner.append(child)
  scroller.append(inner)
  document.body.append(scroller)
  let st = opts.scrollTop
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => st,
    set: v => { st = v }
  })
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => opts.clientHeight })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => opts.scrollHeight })
  return { scroller, inner, child, setScrollTop: (v: number) => { st = v } }
}

function dispatchTouch(target: EventTarget, type: string, x: number, y: number, id = 1) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'touches', {
    value: type === 'touchend' || type === 'touchcancel' ? [] : [{ identifier: id, clientX: x, clientY: y }]
  })
  target.dispatchEvent(e)
  return e
}

function dispatchWheel(target: EventTarget, deltaY: number) {
  const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
  target.dispatchEvent(e)
  return e
}

describe('installOverscrollBounce', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    delete document.documentElement.dataset.motion
  })
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('stretches on touch drag at the top and bottom of Settings pages and springs back on release', () => {
    const { scroller, inner, child, setScrollTop } = makeScroller({ scrollTop: 0, clientHeight: 600, scrollHeight: 1200 })
    const off = installOverscrollBounce(scroller, { kind: 'element', el: inner }, { edges: 'both' })

    // Top edge: pull down from rest (scrollTop === 0) on a text node child
    dispatchTouch(child.firstChild!, 'touchstart', 100, 300)
    const m1 = dispatchTouch(child.firstChild!, 'touchmove', 100, 320)
    const m2 = dispatchTouch(child.firstChild!, 'touchmove', 100, 420)
    expect(m1.defaultPrevented).toBe(true)
    expect(m2.defaultPrevented).toBe(true)
    expect(inner.style.transform).toMatch(/^translate3d\(0, [1-9][\d.]*px, 0\)$/)
    dispatchTouch(child.firstChild!, 'touchend', 100, 420)
    expect(inner.style.transform).toBe('translate3d(0, 0, 0)')
    vi.advanceTimersByTime(450)
    expect(inner.style.transform).toBe('')

    // Bottom edge: pull up at scrollTop === scrollHeight - clientHeight
    setScrollTop(600)
    dispatchTouch(child, 'touchstart', 100, 500)
    const b1 = dispatchTouch(child, 'touchmove', 100, 480)
    const b2 = dispatchTouch(child, 'touchmove', 100, 380)
    expect(b1.defaultPrevented).toBe(true)
    expect(b2.defaultPrevented).toBe(true)
    expect(inner.style.transform).toMatch(/^translate3d\(0, -[1-9][\d.]*px, 0\)$/)
    dispatchTouch(child, 'touchend', 100, 380)
    expect(inner.style.transform).toBe('translate3d(0, 0, 0)')
    vi.advanceTimersByTime(450)
    expect(inner.style.transform).toBe('')

    off()
  })

  it('anchors cleanly when scrolling from the middle into the top edge in one swipe', () => {
    const { scroller, inner, setScrollTop } = makeScroller({ scrollTop: 100, clientHeight: 600, scrollHeight: 1200 })
    const off = installOverscrollBounce(scroller, { kind: 'element', el: inner }, { edges: 'both' })

    dispatchTouch(scroller, 'touchstart', 100, 200)
    // Still in the middle of the list
    dispatchTouch(scroller, 'touchmove', 100, 240)
    expect(inner.style.transform).toBe('')
    // Native scroll reaches top
    setScrollTop(0)
    dispatchTouch(scroller, 'touchmove', 100, 320)
    // First edge frame anchors at y=320 with zero jump
    expect(inner.style.transform).toBe('')
    // Next frame stretches smoothly from 0
    dispatchTouch(scroller, 'touchmove', 100, 380)
    expect(inner.style.transform).toMatch(/^translate3d\(0, [1-9][\d.]*px, 0\)$/)
    dispatchTouch(scroller, 'touchend', 100, 380)
    vi.advanceTimersByTime(450)
    expect(inner.style.transform).toBe('')

    off()
  })

  it('chat top-only mode bounces at the top and leaves the bottom completely free for /btw', () => {
    // Short chat: BOTH atTop and atBottom are true simultaneously
    const { scroller } = makeScroller({ scrollTop: 0, clientHeight: 600, scrollHeight: 400 })
    const off = installOverscrollBounce(scroller, { kind: 'css-var', el: scroller }, { edges: 'top' })

    // Pull down at top -> stretches via .overscrolling + --overscroll-y, springs back via .overscroll-release
    dispatchTouch(scroller, 'touchstart', 100, 300)
    const down = dispatchTouch(scroller, 'touchmove', 100, 390)
    expect(down.defaultPrevented).toBe(true)
    expect(scroller.classList.contains('overscrolling')).toBe(true)
    expect(parseFloat(scroller.style.getPropertyValue('--overscroll-y'))).toBeGreaterThan(15)
    dispatchTouch(scroller, 'touchend', 100, 390)
    expect(scroller.classList.contains('overscrolling')).toBe(false)
    expect(scroller.classList.contains('overscroll-release')).toBe(true)
    expect(scroller.style.getPropertyValue('--overscroll-y')).toBe('')
    vi.advanceTimersByTime(450)
    expect(scroller.classList.contains('overscroll-release')).toBe(false)

    // Pull up at bottom -> completely ignored so /btw owns it
    dispatchTouch(scroller, 'touchstart', 100, 500)
    const up1 = dispatchTouch(scroller, 'touchmove', 100, 480)
    const up2 = dispatchTouch(scroller, 'touchmove', 100, 300)
    expect(up1.defaultPrevented).toBe(false)
    expect(up2.defaultPrevented).toBe(false)
    expect(scroller.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(scroller, 'touchend', 100, 300)

    // Wheel up at top bounces; wheel down at bottom does not
    const wDown = dispatchWheel(scroller, 120)
    expect(wDown.defaultPrevented).toBe(false)
    expect(scroller.classList.contains('overscrolling')).toBe(false)

    const wUp = dispatchWheel(scroller, -120)
    expect(wUp.defaultPrevented).toBe(true)
    expect(scroller.classList.contains('overscrolling')).toBe(true)
    vi.advanceTimersByTime(600)
    expect(scroller.classList.contains('overscrolling')).toBe(false)
    expect(scroller.classList.contains('overscroll-release')).toBe(false)

    off()
  })

  it('ignores horizontal swipes, scrollable children, and data-motion=off', () => {
    const { scroller, inner } = makeScroller({ scrollTop: 0, clientHeight: 600, scrollHeight: 1200 })
    const nested = document.createElement('div')
    nested.style.overflowY = 'auto'
    Object.defineProperty(nested, 'clientHeight', { configurable: true, get: () => 120 })
    Object.defineProperty(nested, 'scrollHeight', { configurable: true, get: () => 400 })
    inner.append(nested)

    const off = installOverscrollBounce(scroller, { kind: 'element', el: inner }, { edges: 'both' })

    // Horizontal swipe does not trigger vertical bounce
    dispatchTouch(scroller, 'touchstart', 100, 300)
    dispatchTouch(scroller, 'touchmove', 160, 310)
    dispatchTouch(scroller, 'touchmove', 165, 380)
    expect(inner.style.transform).toBe('')
    dispatchTouch(scroller, 'touchend', 165, 380)

    // Scrollable child yields cleanly
    dispatchTouch(nested, 'touchstart', 100, 300)
    dispatchTouch(nested, 'touchmove', 100, 380)
    expect(inner.style.transform).toBe('')
    dispatchTouch(nested, 'touchend', 100, 380)

    // data-motion=off disables bounce
    document.documentElement.dataset.motion = 'off'
    dispatchTouch(scroller, 'touchstart', 100, 300)
    dispatchTouch(scroller, 'touchmove', 100, 400)
    expect(inner.style.transform).toBe('')

    off()
  })
})
