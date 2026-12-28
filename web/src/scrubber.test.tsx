// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./bridge', () => ({ haptic: vi.fn() }))

import { Scrubber, paintRail } from './components/Scrubber'
import type { Mark } from './scrub'

const MARKS: Mark[] = Array.from({ length: 8 }, (_, i) => ({
  idx: i * 2,
  text: `Prompt ${i + 1}`,
}))

function dispatchPointer(
  el: HTMLElement,
  type: string,
  opts: { pointerType?: string; pointerId?: number; button?: number; clientX?: number; clientY?: number } = {},
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(ev, 'pointerType', { value: opts.pointerType ?? 'mouse' })
  Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 })
  Object.defineProperty(ev, 'button', { value: opts.button ?? 0 })
  Object.defineProperty(ev, 'clientX', { value: opts.clientX ?? 354 })
  Object.defineProperty(ev, 'clientY', { value: opts.clientY ?? 200 })
  act(() => {
    el.dispatchEvent(ev)
  })
  return ev
}

describe('Scrubber mouse hover and drag', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    document.documentElement.removeAttribute('data-scrubbing')
  })

  function mountScrubber() {
    const rail = createRef<HTMLDivElement>()
    const pos = { current: 7 }
    const onPick = vi.fn()
    const onWake = vi.fn()
    const onHoverChange = vi.fn()
    act(() => {
      root.render(
        <Scrubber marks={MARKS} current={7} rail={rail} pos={pos} onPick={onPick} onWake={onWake} onHoverChange={onHoverChange} />
      )
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    el.getBoundingClientRect = () => ({
      left: 340,
      right: 368,
      top: 100,
      bottom: 500,
      width: 28,
      height: 400,
      x: 340,
      y: 100,
      toJSON: () => ({}),
    })
    return { el, onPick, onWake, onHoverChange }
  }

  test('mouse hover notifies onHoverChange and ripples the wave without setting data-scrubbing', () => {
    const { el, onHoverChange } = mountScrubber()
    dispatchPointer(el, 'pointerover', { pointerType: 'touch', clientY: 300 })
    expect(onHoverChange).not.toHaveBeenCalled()
    expect(el.classList.contains('hovering')).toBe(false)
    dispatchPointer(el, 'pointerover', { pointerType: 'mouse', clientY: 300 })
    expect(onHoverChange).toHaveBeenLastCalledWith(true)
    expect(el.classList.contains('hovering')).toBe(true)
    expect(document.documentElement.hasAttribute('data-scrubbing')).toBe(false)
    expect(el.querySelector('.scrub-bubble')).toBeNull()
    expect(el.querySelectorAll('.scrub-tick.wave-0').length).toBe(1)
    expect(el.querySelectorAll('.scrub-tick.wave-1').length).toBe(2)
    expect(el.querySelectorAll('.scrub-tick.wave-2').length).toBe(2)
    expect(el.querySelectorAll('.scrub-tick.wave-3').length).toBe(2)
    dispatchPointer(el, 'pointermove', { pointerType: 'mouse', clientY: 100 })
    const ticks = el.querySelectorAll<HTMLElement>('.scrub-tick')
    expect(ticks[0].classList.contains('wave-0')).toBe(true)
    expect(ticks[1].classList.contains('wave-1')).toBe(true)
    dispatchPointer(el, 'pointerout', { pointerType: 'mouse', clientY: 100 })
    expect(onHoverChange).toHaveBeenLastCalledWith(false)
    expect(el.classList.contains('hovering')).toBe(false)
    expect(el.querySelector('.scrub-tick.wave-0')).toBeNull()
  })

  test('mouse click-drag prevents text selection, updates preview across ticks, and commits on release', () => {
    const { el, onPick, onWake, onHoverChange } = mountScrubber()
    const down = dispatchPointer(el, 'pointerdown', { pointerId: 4, clientX: 354, clientY: 480 })
    expect(down.defaultPrevented).toBe(true)
    expect(el.classList.contains('active')).toBe(true)
    expect(document.documentElement.hasAttribute('data-scrubbing')).toBe(true)
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('Prompt 8')

    // Drag horizontally off the strip while moving up to the first message
    dispatchPointer(el, 'pointermove', { pointerId: 4, clientX: 120, clientY: 102 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('1 / 8')
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('Prompt 1')

    // Releasing outside the rail commits the jump and clears hover so the rail can fade
    dispatchPointer(el, 'pointerup', { pointerId: 4, clientX: 120, clientY: 102 })
    expect(el.classList.contains('active')).toBe(false)
    expect(document.documentElement.hasAttribute('data-scrubbing')).toBe(false)
    expect(onPick).toHaveBeenCalledWith(0)
    expect(onWake).toHaveBeenCalled()
    expect(onHoverChange).toHaveBeenLastCalledWith(false)
  })

  test('lostpointercapture exits active scrubbing without committing', () => {
    const { el, onPick } = mountScrubber()
    dispatchPointer(el, 'pointerdown', { pointerId: 9, clientX: 354, clientY: 200 })
    expect(el.classList.contains('active')).toBe(true)
    dispatchPointer(el, 'lostpointercapture', { pointerId: 9 })
    expect(el.classList.contains('active')).toBe(false)
    expect(onPick).not.toHaveBeenCalled()
  })

  test('works cleanly on a shorter 2-message chat', () => {
    const rail = createRef<HTMLDivElement>()
    const pos = { current: 1 }
    const onPick = vi.fn()
    const twoMarks: Mark[] = [
      { idx: 0, text: 'First prompt' },
      { idx: 2, text: 'Second prompt' },
    ]
    act(() => {
      root.render(<Scrubber marks={twoMarks} current={1} rail={rail} pos={pos} onPick={onPick} />)
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    el.getBoundingClientRect = () => ({
      left: 340, right: 368, top: 100, bottom: 500, width: 28, height: 400, x: 340, y: 100, toJSON: () => ({}),
    })
    const ticks = el.querySelectorAll<HTMLElement>('.scrub-tick')
    expect(ticks.length).toBe(30)
    expect(ticks[0].style.top).toBe('0%')
    expect(ticks[29].style.top).toBe('100%')
    dispatchPointer(el, 'pointerdown', { pointerId: 2, clientX: 354, clientY: 490 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('2 / 2')
    expect(el.querySelectorAll('.scrub-tick.wave-1').length).toBeGreaterThanOrEqual(1)
    dispatchPointer(el, 'pointermove', { pointerId: 2, clientX: 354, clientY: 300 })
    expect(ticks[15].classList.contains('wave-0') || ticks[14].classList.contains('wave-0')).toBe(true)
    dispatchPointer(el, 'pointermove', { pointerId: 2, clientX: 354, clientY: 110 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('1 / 2')
    dispatchPointer(el, 'pointerup', { pointerId: 2, clientX: 354, clientY: 110 })
    expect(onPick).toHaveBeenCalledWith(0)
  })

  test('paintRail drives the travelling wave crest across ticks without a vertical thumb', () => {
    const { el } = mountScrubber()
    expect(el.querySelector('.scrub-thumb')).toBeNull()
    const ticks = el.querySelectorAll<HTMLElement>('.scrub-tick')
    // Mounted at pos = 7 of 8 marks -> bottom tick is the crest peak
    expect(ticks[29].getAttribute('data-crest')).toBe('0')
    expect(ticks[28].getAttribute('data-crest')).toBe('1')
    expect(ticks[27].getAttribute('data-crest')).toBe('2')
    expect(ticks[0].hasAttribute('data-crest')).toBe(false)

    // Scroll to the top
    paintRail(el, 0, MARKS.length)
    expect(ticks[0].getAttribute('data-crest')).toBe('0')
    expect(ticks[1].getAttribute('data-crest')).toBe('1')
    expect(ticks[2].getAttribute('data-crest')).toBe('2')
    expect(ticks[29].hasAttribute('data-crest')).toBe(false)

    // Midpoint (3.5 / 7 -> center = 14.5): ticks 14 and 15 share the peak, flanked by shoulders
    paintRail(el, 3.5, MARKS.length)
    expect(ticks[14].getAttribute('data-crest')).toBe('0')
    expect(ticks[15].getAttribute('data-crest')).toBe('0')
    expect(ticks[13].getAttribute('data-crest')).toBe('1')
    expect(ticks[16].getAttribute('data-crest')).toBe('1')
    expect(ticks[12].getAttribute('data-crest')).toBe('2')
    expect(ticks[17].getAttribute('data-crest')).toBe('2')
  })

  test('adapts tick count to full rail height via ResizeObserver and repaints crest', () => {
    let cb: ResizeObserverCallback | null = null
    const origRO = globalThis.ResizeObserver
    class FakeRO {
      constructor(fn: ResizeObserverCallback) {
        cb = fn
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver
    try {
      const { el } = mountScrubber()
      expect(el.querySelectorAll('.scrub-tick').length).toBe(30)
      act(() => {
        cb?.([{ contentRect: { height: 720 } } as ResizeObserverEntry], {} as ResizeObserver)
      })
      const tall = el.querySelectorAll<HTMLElement>('.scrub-tick')
      expect(tall.length).toBe(49)
      expect(tall[48].getAttribute('data-crest')).toBe('0')
      expect(tall[47].getAttribute('data-crest')).toBe('1')

      act(() => {
        cb?.([{ contentRect: { height: 210 } } as ResizeObserverEntry], {} as ResizeObserver)
      })
      const short = el.querySelectorAll<HTMLElement>('.scrub-tick')
      expect(short.length).toBe(15)
      expect(short[14].getAttribute('data-crest')).toBe('0')
    } finally {
      globalThis.ResizeObserver = origRO
    }
  })

  test('scrubbing from touch point reaches the next message in a short drag even on a tall rail', () => {
    const rail = createRef<HTMLDivElement>()
    const pos = { current: 3 }
    const onPick = vi.fn()
    const fourMarks: Mark[] = Array.from({ length: 4 }, (_, i) => ({ idx: i * 2, text: `Short ${i + 1}` }))
    act(() => {
      root.render(<Scrubber marks={fourMarks} current={3} rail={rail} pos={pos} onPick={onPick} />)
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    el.getBoundingClientRect = () => ({
      left: 340, right: 368, top: 70, bottom: 770, width: 28, height: 700, x: 340, y: 70, toJSON: () => ({}),
    })
    // Touch near bottom (4 / 4), then move only 22 px up -> immediately hits 3 / 4 instead of needing 117+ px
    dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 740 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 718 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    // Drag 44 px more -> reaches 1 / 4, keep overshooting up, then reverse 22 px down -> immediately returns to 2 / 4
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 674 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 500 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 522 })
    expect(el.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')
    dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 522 })
    expect(onPick).toHaveBeenCalledWith(1)
  })
})
