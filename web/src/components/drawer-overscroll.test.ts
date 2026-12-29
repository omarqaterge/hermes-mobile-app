// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setState } from '../store'
import { DRAWER_OVERSCROLL_OPTIONS, canStartDrawerOverscroll, installDrawerOverscroll } from './Drawer'

function makeDrawerList(opts: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
  const list = document.createElement('div')
  list.className = 'drawer-list'
  const panelRows = document.createElement('div')
  panelRows.className = 'panel-rows'
  const row = document.createElement('div')
  row.className = 'session-row'
  row.textContent = 'Chat 1'
  list.append(panelRows, row)
  document.body.append(list)

  let st = opts.scrollTop
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => st,
    set: v => { st = v }
  })
  Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => opts.clientHeight })
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => opts.scrollHeight })
  return { list, panelRows, row, setScrollTop: (v: number) => { st = v } }
}

function dispatchTouch(target: EventTarget, type: string, x: number, y: number, id = 1) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'touches', {
    value: type === 'touchend' || type === 'touchcancel' ? [] : [{ identifier: id, clientX: x, clientY: y }]
  })
  target.dispatchEvent(e)
  return e
}

function dispatchWheel(target: EventTarget, deltaY: number, deltaX = 0) {
  const e = new WheelEvent('wheel', { deltaY, deltaX, bubbles: true, cancelable: true })
  target.dispatchEvent(e)
  return e
}

describe('Drawer overscroll bounce', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    delete document.documentElement.dataset.motion
    setState({ sheet: null })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
    setState({ sheet: null })
  })

  it('applies a subtle top and bottom touch bounce and springs back on release', () => {
    const { list, row, setScrollTop } = makeDrawerList({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 })
    const off = installDrawerOverscroll(list)

    // Top edge: pull down
    dispatchTouch(row, 'touchstart', 100, 200)
    const t1 = dispatchTouch(row, 'touchmove', 100, 260)
    const t2 = dispatchTouch(row, 'touchmove', 100, 500)
    expect(t1.defaultPrevented).toBe(true)
    expect(t2.defaultPrevented).toBe(true)
    expect(list.classList.contains('overscrolling')).toBe(true)
    const topPull = parseFloat(list.style.getPropertyValue('--overscroll-y'))
    expect(topPull).toBeGreaterThan(0)
    expect(topPull).toBeLessThan(DRAWER_OVERSCROLL_OPTIONS.maxTouchPull!)

    // Release springs back and cleans up classes
    dispatchTouch(row, 'touchend', 100, 500)
    expect(list.classList.contains('overscrolling')).toBe(false)
    expect(list.classList.contains('overscroll-release')).toBe(true)
    expect(list.style.getPropertyValue('--overscroll-y')).toBe('')
    vi.advanceTimersByTime(450)
    expect(list.classList.contains('overscroll-release')).toBe(false)

    // Bottom edge: pull up at scrollTop === scrollHeight - clientHeight
    setScrollTop(700)
    dispatchTouch(row, 'touchstart', 100, 450)
    const b1 = dispatchTouch(row, 'touchmove', 100, 390)
    const b2 = dispatchTouch(row, 'touchmove', 100, 150)
    expect(b1.defaultPrevented).toBe(true)
    expect(b2.defaultPrevented).toBe(true)
    expect(list.classList.contains('overscrolling')).toBe(true)
    const botPull = parseFloat(list.style.getPropertyValue('--overscroll-y'))
    expect(botPull).toBeLessThan(0)
    expect(Math.abs(botPull)).toBeLessThan(DRAWER_OVERSCROLL_OPTIONS.maxTouchPull!)

    dispatchTouch(row, 'touchend', 100, 150)
    expect(list.classList.contains('overscrolling')).toBe(false)
    expect(list.classList.contains('overscroll-release')).toBe(true)
    vi.advanceTimersByTime(450)
    expect(list.classList.contains('overscroll-release')).toBe(false)

    off()
  })

  it('applies subtle wheel overscroll at both edges and springs back after idle', () => {
    const { list, setScrollTop } = makeDrawerList({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 })
    const off = installDrawerOverscroll(list)

    const wTop = dispatchWheel(list, -200)
    expect(wTop.defaultPrevented).toBe(true)
    const topPx = parseFloat(list.style.getPropertyValue('--overscroll-y'))
    expect(topPx).toBeGreaterThan(0)
    expect(topPx).toBeLessThan(DRAWER_OVERSCROLL_OPTIONS.maxWheelPull!)
    vi.advanceTimersByTime(600)
    expect(list.classList.contains('overscrolling')).toBe(false)
    expect(list.classList.contains('overscroll-release')).toBe(false)

    setScrollTop(700)
    const wBot = dispatchWheel(list, 200)
    expect(wBot.defaultPrevented).toBe(true)
    const botPx = parseFloat(list.style.getPropertyValue('--overscroll-y'))
    expect(botPx).toBeLessThan(0)
    expect(Math.abs(botPx)).toBeLessThan(DRAWER_OVERSCROLL_OPTIONS.maxWheelPull!)
    vi.advanceTimersByTime(600)
    expect(list.classList.contains('overscrolling')).toBe(false)
    expect(list.classList.contains('overscroll-release')).toBe(false)

    off()
  })

  it('yields cleanly while drag-reordering (.is-dragging), including mid-gesture long-press lift', () => {
    const { list, row } = makeDrawerList({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 })
    const off = installDrawerOverscroll(list)

    // Already dragging before touchstart
    list.classList.add('is-dragging')
    expect(canStartDrawerOverscroll(list)).toBe(false)
    dispatchTouch(row, 'touchstart', 100, 200)
    const m1 = dispatchTouch(row, 'touchmove', 100, 320)
    expect(m1.defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(row, 'touchend', 100, 320)
    list.classList.remove('is-dragging')

    // Long-press lifts after touchstart and before touchmove
    dispatchTouch(row, 'touchstart', 100, 200)
    list.classList.add('is-dragging')
    const m2 = dispatchTouch(row, 'touchmove', 100, 320)
    expect(m2.defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(row, 'touchend', 100, 320)

    off()
  })

  it('does not interfere with horizontal drawer swipe-to-close or chat row swipes', () => {
    const { list, row } = makeDrawerList({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 })
    const off = installDrawerOverscroll(list)

    // Horizontal swipe left (drawer swipe-to-close) locks out vertical bounce even if finger drifts vertically
    dispatchTouch(list, 'touchstart', 240, 200)
    const h1 = dispatchTouch(list, 'touchmove', 180, 208)
    const h2 = dispatchTouch(list, 'touchmove', 160, 290)
    expect(h1.defaultPrevented).toBe(false)
    expect(h2.defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(list, 'touchend', 160, 290)

    // Chat row swipe (.session-row.moving) also blocks overscroll
    row.classList.add('moving')
    expect(canStartDrawerOverscroll(list)).toBe(false)
    dispatchTouch(row, 'touchstart', 100, 200)
    const r1 = dispatchTouch(row, 'touchmove', 100, 300)
    expect(r1.defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(row, 'touchend', 100, 300)

    off()
  })

  it('respects open sheets/dialogs/menus and html[data-motion="off"]', () => {
    const { list, row } = makeDrawerList({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 })
    const off = installDrawerOverscroll(list)

    // Open sheet backdrop blocks bounce
    const backdrop = document.createElement('div')
    backdrop.className = 'sheet-backdrop'
    document.body.append(backdrop)
    expect(canStartDrawerOverscroll(list)).toBe(false)
    dispatchTouch(row, 'touchstart', 100, 200)
    expect(dispatchTouch(row, 'touchmove', 100, 320).defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(row, 'touchend', 100, 320)
    backdrop.remove()

    // Open filter popover menu blocks bounce
    const menu = document.createElement('div')
    menu.className = 'drawer-filter-menu'
    list.append(menu)
    expect(canStartDrawerOverscroll(list)).toBe(false)
    menu.remove()

    // html[data-motion='off'] disables bounce
    document.documentElement.dataset.motion = 'off'
    dispatchTouch(row, 'touchstart', 100, 200)
    expect(dispatchTouch(row, 'touchmove', 100, 340).defaultPrevented).toBe(false)
    expect(list.classList.contains('overscrolling')).toBe(false)
    dispatchTouch(row, 'touchend', 100, 340)

    off()
  })
})
