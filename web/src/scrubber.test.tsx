// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./bridge', () => ({ haptic: vi.fn() }))

import { Scrubber } from './components/Scrubber'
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

  test('mouse hover notifies onHoverChange while touch does not', () => {
    const { el, onHoverChange } = mountScrubber()
    dispatchPointer(el, 'pointerover', { pointerType: 'touch' })
    expect(onHoverChange).not.toHaveBeenCalled()
    dispatchPointer(el, 'pointerover', { pointerType: 'mouse' })
    expect(onHoverChange).toHaveBeenLastCalledWith(true)
    dispatchPointer(el, 'pointerout', { pointerType: 'mouse' })
    expect(onHoverChange).toHaveBeenLastCalledWith(false)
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
})
