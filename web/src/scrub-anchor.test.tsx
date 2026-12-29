// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bridge')>()
  return {
    ...actual,
    scrubHaptic: vi.fn(),
  }
})

import { scrubHaptic } from './bridge'
import { Scrubber } from './components/Scrubber'
import type { Mark } from './scrub'

const FOUR_MARKS: Mark[] = Array.from({ length: 4 }, (_, i) => ({
  idx: i * 2,
  text: `Prompt ${i + 1}`,
}))

function dispatchPointer(
  el: HTMLElement,
  type: string,
  opts: { pointerType?: string; pointerId?: number; button?: number; clientX?: number; clientY?: number } = {},
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(ev, 'pointerType', { value: opts.pointerType ?? 'touch' })
  Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 })
  Object.defineProperty(ev, 'button', { value: opts.button ?? 0 })
  Object.defineProperty(ev, 'clientX', { value: opts.clientX ?? 354 })
  Object.defineProperty(ev, 'clientY', { value: opts.clientY ?? 400 })
  act(() => {
    el.dispatchEvent(ev)
  })
  return ev
}

describe('Scrubber fixed initial-touch anchor', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    vi.mocked(scrubHaptic).mockClear()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    document.documentElement.removeAttribute('data-scrubbing')
  })

  function mount(current: number, marks: Mark[] = FOUR_MARKS) {
    const rail = createRef<HTMLDivElement>()
    const pos = { current }
    const onPick = vi.fn()
    act(() => {
      root.render(<Scrubber marks={marks} current={current} rail={rail} pos={pos} onPick={onPick} />)
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    el.getBoundingClientRect = () => ({
      left: 340,
      right: 368,
      top: 70,
      bottom: 770,
      width: 28,
      height: 700,
      x: 340,
      y: 70,
      toJSON: () => ({}),
    })
    return { el, onPick }
  }

  test('overshooting far past the last message and reversing stays clamped and silent until re-entering the anchored area', () => {
    const { el, onPick } = mount(2)
    // Anchor at (startY = 400, startMark = 2) -> anchored scrub area is [360, 420]
    dispatchPointer(el, 'pointerdown', { pointerId: 1, clientY: 400 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    expect(scrubHaptic).not.toHaveBeenCalled()

    // Step down onto last message (4 / 4), then overshoot far below
    dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: 420 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: 650 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    // Reverse upward well outside the anchored area -> stays clamped on 4 / 4 with no haptics
    for (const y of [600, 500, 440, 421]) {
      dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: y })
      expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    }
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    // Re-enter the anchored scrubbing area -> resumes scrubbing cleanly
    dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: 419 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(2)

    dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: 380 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(3)

    dispatchPointer(el, 'pointermove', { pointerId: 1, clientY: 360 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(4)

    dispatchPointer(el, 'pointerup', { pointerId: 1, clientY: 360 })
    expect(onPick).toHaveBeenCalledWith(0)
  })

  test('starting on the last message, dragging far down, and reversing stays clamped until startY - stepUp', () => {
    const { el, onPick } = mount(3)
    dispatchPointer(el, 'pointerdown', { pointerId: 2, clientY: 500 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')

    // Overshoot far past the last message and reverse back past startY
    for (const y of [560, 680, 650, 550, 500, 481]) {
      dispatchPointer(el, 'pointermove', { pointerId: 2, clientY: y })
      expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    }
    expect(scrubHaptic).not.toHaveBeenCalled()

    // Stepping to startY - 20 (480) begins scrubbing upward
    dispatchPointer(el, 'pointermove', { pointerId: 2, clientY: 480 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    dispatchPointer(el, 'pointerup', { pointerId: 2, clientY: 480 })
    expect(onPick).toHaveBeenCalledWith(2)
  })

  test('overshooting far above the first message and reversing stays clamped until re-entering the anchored area', () => {
    const { el, onPick } = mount(1)
    dispatchPointer(el, 'pointerdown', { pointerId: 3, clientY: 400 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')

    dispatchPointer(el, 'pointermove', { pointerId: 3, clientY: 380 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    // Overshoot far above and reverse downward -> stays clamped on 1 / 4 until crossing 380
    for (const y of [150, 220, 300, 379]) {
      dispatchPointer(el, 'pointermove', { pointerId: 3, clientY: y })
      expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    }
    expect(scrubHaptic).toHaveBeenCalledTimes(1)

    // Re-enter anchored area -> returns to 2 / 4 at 381 and 400 (zero drift), then 3 / 4 at 420
    dispatchPointer(el, 'pointermove', { pointerId: 3, clientY: 381 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(2)

    dispatchPointer(el, 'pointermove', { pointerId: 3, clientY: 400 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(2)

    dispatchPointer(el, 'pointermove', { pointerId: 3, clientY: 420 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    expect(scrubHaptic).toHaveBeenCalledTimes(3)

    dispatchPointer(el, 'pointerup', { pointerId: 3, clientY: 420 })
    expect(onPick).toHaveBeenCalledWith(2)
  })

  test('dragging only past a clamped bound without ever changing marks does not call onPick', () => {
    const { el, onPick } = mount(3)
    dispatchPointer(el, 'pointerdown', { pointerId: 4, clientY: 500 })
    dispatchPointer(el, 'pointermove', { pointerId: 4, clientY: 680 })
    dispatchPointer(el, 'pointermove', { pointerId: 4, clientY: 520 })
    dispatchPointer(el, 'pointerup', { pointerId: 4, clientY: 520 })
    expect(scrubHaptic).not.toHaveBeenCalled()
    expect(onPick).not.toHaveBeenCalled()
  })
})
