// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ locked: false, opened: 0 }))
vi.mock('./lockview', () => ({ lockView: () => h.locked }))
vi.mock('./btw', () => ({ btwOpen: () => false, openBtw: () => void h.opened++ }))
vi.mock('./bridge', () => ({ haptic: () => {} }))

import { installPullToBtw, PULL_GIVE, PULL_MAX_PX, PULL_TRIGGER_PX, rubber, shouldOpen } from './pullbtw'
import { setState, type ActiveSession } from './store'

test('the trigger is a firm pull: 230 px of finger travel (raised from 110, then 160)', () => {
  expect(PULL_TRIGGER_PX).toBe(230)
})

test('rubber band: starts near 40 % of the finger distance, grows monotonically, never passes the cap', () => {
  expect(rubber(0)).toBe(0)
  expect(rubber(-30)).toBe(0)
  expect(rubber(20)).toBeGreaterThan(6)
  expect(rubber(20)).toBeLessThan(9)
  let prev = 0
  for (let dy = 1; dy <= 2000; dy += 7) {
    const r = rubber(dy)
    expect(r).toBeGreaterThan(prev)
    expect(r).toBeLessThan(PULL_MAX_PX)
    prev = r
  }
})

test('heavier than before: the list follows less of the finger, but still visibly moves when armed', () => {
  expect(PULL_GIVE).toBeLessThan(0.55)
  const old = (dy: number) => PULL_MAX_PX * (1 - 1 / ((dy / PULL_MAX_PX) * 0.55 + 1))
  for (const dy of [20, 80, 160, 230, 400]) expect(rubber(dy)).toBeLessThan(old(dy))
  // At the moment it arms, the stretch is about what the old 160 px pull showed (~50 px), so the hint still reads.
  expect(rubber(PULL_TRIGGER_PX)).toBeGreaterThan(45)
  expect(rubber(PULL_TRIGGER_PX)).toBeLessThan(60)
})

test('opens only when pulled far enough, from the bottom, in an open chat', () => {
  expect(shouldOpen(PULL_TRIGGER_PX - 1, true, true)).toBe(false)
  expect(shouldOpen(40, true, true)).toBe(false)
  expect(shouldOpen(160, true, true)).toBe(false)
  expect(shouldOpen(PULL_TRIGGER_PX, true, true)).toBe(true)
  expect(shouldOpen(300, true, true)).toBe(true)
  expect(shouldOpen(300, false, true)).toBe(false)
  expect(shouldOpen(300, true, false)).toBe(false)
})

test('the pull does nothing over the lock screen, and opens the side chat otherwise', () => {
  setState({ active: { runtimeId: 'rt-pull' } as ActiveSession, drawer: false, screen: null, sheet: null } as never)
  const el = document.createElement('div')
  document.body.append(el)
  const off = installPullToBtw(el)
  const touch = (type: string, y: number) => {
    const e = new Event(type, { cancelable: true })
    Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: 100, clientY: y }] })
    el.dispatchEvent(e)
  }
  const pull = () => {
    touch('touchstart', 600)
    for (let y = 590; y >= 600 - PULL_TRIGGER_PX - 20; y -= 10) touch('touchmove', y)
    touch('touchend', 0)
  }
  h.locked = true
  pull()
  expect(h.opened).toBe(0)
  expect(el.classList.contains('pulling')).toBe(false)
  h.locked = false
  pull()
  expect(h.opened).toBe(1)
  off()
})

test('pull yields to a vertically scrollable descendant (such as an expanded chain of thought)', () => {
  h.locked = false
  h.opened = 0
  setState({ active: { runtimeId: 'rt-pull' } as ActiveSession, drawer: false, screen: null, sheet: null } as never)
  const el = document.createElement('div')
  const body = document.createElement('div')
  body.className = 'reasoning-body'
  body.style.overflowY = 'auto'
  const inner = document.createElement('span')
  inner.textContent = 'thought text'
  body.append(inner)
  el.append(body)
  document.body.append(el)

  let scrollH = 600
  Object.defineProperty(body, 'clientHeight', { configurable: true, get: () => 200 })
  Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => scrollH })

  const off = installPullToBtw(el)
  const swipeUp = (target: Node) => {
    let prevented = false
    const dispatch = (type: string, y: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ identifier: 1, clientX: 100, clientY: y }] })
      target.dispatchEvent(e)
      if (type === 'touchmove' && e.defaultPrevented) prevented = true
    }
    dispatch('touchstart', 600)
    for (let y = 590; y >= 600 - PULL_TRIGGER_PX - 20; y -= 10) dispatch('touchmove', y)
    dispatch('touchend', 0)
    return prevented
  }

  // Overflowing inner scroller (including touch on a child element or text node): pull does not intercept.
  expect(swipeUp(inner)).toBe(false)
  expect(swipeUp(inner.firstChild!)).toBe(false)
  expect(el.classList.contains('pulling')).toBe(false)
  expect(h.opened).toBe(0)

  // Short non-overflowing thought: pull still opens the side chat as normal.
  scrollH = 180
  expect(swipeUp(inner)).toBe(true)
  expect(h.opened).toBe(1)

  off()
  el.remove()
})
