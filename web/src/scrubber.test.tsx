// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bridge')>()
  return {
    ...actual,
    haptic: vi.fn(),
    scrubHaptic: vi.fn((level?: Parameters<typeof actual.scrubHaptic>[0]) => actual.scrubHaptic(level))
  }
})

import { SCRUB_HAPTIC_DEFAULT, SCRUB_HAPTIC_KEY, normalizeScrubHaptic, savedScrubHaptic, scrubHaptic, setScrubHaptic } from './bridge'
import { Scrubber, paintRail } from './components/Scrubber'
import { ScrubVibrationSlider } from './components/Settings'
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
    expect(host.querySelector('.scrub-bubble')).toBeNull()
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

  test('tapping any spot along the rail starts at current, renders centered sibling card without inline top, and does not jump on release', () => {
    const { el, onPick, onWake } = mountScrubber()
    for (const [idx, y] of [110, 300, 490].entries()) {
      dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 20 + idx, clientX: 354, clientY: y })
      const bubble = host.querySelector<HTMLElement>('.scrub-bubble')
      expect(bubble).not.toBeNull()
      expect(el.querySelector('.scrub-bubble')).toBeNull()
      expect(bubble!.style.top).toBe('')
      expect(bubble!.textContent).toContain('8 / 8')
      expect(bubble!.textContent).toContain('Prompt 8')
      dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 20 + idx, clientX: 354, clientY: y })
      expect(host.querySelector('.scrub-bubble')).toBeNull()
      expect(onPick).not.toHaveBeenCalled()
      expect(onWake).toHaveBeenCalled()
    }
    // Sub-step jitter in the middle does not step or trigger onPick
    dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 30, clientX: 354, clientY: 300 })
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 30, clientX: 354, clientY: 296 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('8 / 8')
    dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 30, clientX: 354, clientY: 296 })
    expect(onPick).not.toHaveBeenCalled()
  })

  test('mouse click-drag prevents text selection, updates centered preview card without inline top, and commits on release', () => {
    const { el, onPick, onWake, onHoverChange } = mountScrubber()
    const down = dispatchPointer(el, 'pointerdown', { pointerId: 4, clientX: 354, clientY: 480 })
    expect(down.defaultPrevented).toBe(true)
    expect(el.classList.contains('active')).toBe(true)
    expect(document.documentElement.hasAttribute('data-scrubbing')).toBe(true)
    const bubble = host.querySelector<HTMLElement>('.scrub-bubble')
    expect(bubble?.textContent).toContain('Prompt 8')
    expect(bubble?.style.top).toBe('')

    // Drag horizontally off the strip while moving up to the first message
    dispatchPointer(el, 'pointermove', { pointerId: 4, clientX: 120, clientY: 102 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 8')
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('Prompt 1')
    expect(host.querySelector<HTMLElement>('.scrub-bubble')?.style.top).toBe('')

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
    dispatchPointer(el, 'pointermove', { pointerId: 9, clientX: 354, clientY: 160 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('6 / 8')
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
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 2')
    expect(el.querySelectorAll('.scrub-tick.wave-1').length).toBeGreaterThanOrEqual(1)
    dispatchPointer(el, 'pointermove', { pointerId: 2, clientX: 354, clientY: 300 })
    expect(ticks[15].classList.contains('wave-0') || ticks[14].classList.contains('wave-0')).toBe(true)
    dispatchPointer(el, 'pointermove', { pointerId: 2, clientX: 354, clientY: 110 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 2')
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

  test('scrubbing from top, middle, or bottom touch point steps in <= 20 px increments on short chats with fixed initial anchor', () => {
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
    // Touch near top of the rail while current is 3: stays on 4 / 4 (no tap-to-jump), drags up 20 px -> 3 / 4
    dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 6, clientX: 354, clientY: 160 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    expect(host.querySelector<HTMLElement>('.scrub-bubble')?.style.top).toBe('')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 6, clientX: 354, clientY: 140 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 6, clientX: 354, clientY: 140 })
    expect(onPick).toHaveBeenLastCalledWith(2)

    // Touch near bottom (4 / 4), move 20 px up -> 3 / 4, drag 40 px more -> 1 / 4, overshoot stays clamped until re-entering anchored band
    dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 740 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('4 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 720 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('3 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 680 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 500 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 520 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 4')
    dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 700 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('2 / 4')
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('Short 2')
    expect(host.querySelector<HTMLElement>('.scrub-bubble')?.style.top).toBe('')
    dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 7, clientX: 354, clientY: 700 })
    expect(onPick).toHaveBeenLastCalledWith(1)
  })

  test('scales smoothly on a 150-message chat to reach 0 and 149 from a middle touch point', () => {
    const rail = createRef<HTMLDivElement>()
    const pos = { current: 75 }
    const onPick = vi.fn()
    const manyMarks: Mark[] = Array.from({ length: 150 }, (_, i) => ({ idx: i * 2, text: `Msg ${i + 1}` }))
    act(() => {
      root.render(<Scrubber marks={manyMarks} current={75} rail={rail} pos={pos} onPick={onPick} />)
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    el.getBoundingClientRect = () => ({
      left: 340, right: 368, top: 100, bottom: 500, width: 28, height: 400, x: 340, y: 100, toJSON: () => ({}),
    })
    dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 11, clientX: 354, clientY: 300 })
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('76 / 150')
    for (let y = 296; y >= 104; y -= 4) {
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 354, clientY: y })
    }
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('1 / 150')
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('Msg 1')
    // Reverse all the way down to 149
    for (let y = 108; y <= 496; y += 4) {
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 354, clientY: y })
    }
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('150 / 150')
    expect(host.querySelector('.scrub-bubble')?.textContent).toContain('Msg 150')
    expect(host.querySelector<HTMLElement>('.scrub-bubble')?.style.top).toBe('')
    dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 11, clientX: 354, clientY: 496 })
    expect(onPick).toHaveBeenCalledWith(149)
  })

  test('vibrates on each message step while scrubbing and stays silent when set to off', () => {
    const origAndroid = window.HermesAndroid
    const origVibrate = navigator.vibrate
    const vibrateScrubMock = vi.fn()
    const legacyHapticMock = vi.fn()
    const navVibrateMock = vi.fn(() => true)
    try {
      localStorage.clear()
      vi.mocked(scrubHaptic).mockClear()
      window.HermesAndroid = { vibrateScrub: vibrateScrubMock, haptic: legacyHapticMock } as unknown as typeof window.HermesAndroid
      Object.defineProperty(navigator, 'vibrate', { value: navVibrateMock, configurable: true })

      const { el } = mountScrubber()
      // Touch down without stepping produces no scrub vibration
      dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 400 })
      expect(scrubHaptic).not.toHaveBeenCalled()
      expect(vibrateScrubMock).not.toHaveBeenCalled()

      // Sub-step jitter stays on message 8 / 8 and does not vibrate
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 396 })
      expect(vibrateScrubMock).not.toHaveBeenCalled()

      // Stepping across three messages triggers default intensity (20) once per transition
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 380 })
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 360 })
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 340 })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(3)
      expect(vibrateScrubMock).toHaveBeenNthCalledWith(1, '20')
      expect(vibrateScrubMock).toHaveBeenNthCalledWith(2, '20')
      expect(vibrateScrubMock).toHaveBeenNthCalledWith(3, '20')
      dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 50, clientX: 354, clientY: 340 })

      // Switching intensity to 15 and 75 forwards numeric string to native vibrateScrub
      vibrateScrubMock.mockClear()
      setScrubHaptic(15)
      expect(savedScrubHaptic()).toBe(15)
      expect(localStorage.getItem(SCRUB_HAPTIC_KEY)).toBe('15')
      dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 51, clientX: 354, clientY: 400 })
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 51, clientX: 354, clientY: 380 })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(vibrateScrubMock).toHaveBeenCalledWith('15')
      dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 51, clientX: 354, clientY: 380 })

      vibrateScrubMock.mockClear()
      setScrubHaptic(75)
      dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 52, clientX: 354, clientY: 400 })
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 52, clientX: 354, clientY: 380 })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(vibrateScrubMock).toHaveBeenCalledWith('75')
      dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 52, clientX: 354, clientY: 380 })

      // Setting 0 suppresses every vibration path (native vibrateScrub, legacy haptic, navigator.vibrate)
      vibrateScrubMock.mockClear()
      legacyHapticMock.mockClear()
      navVibrateMock.mockClear()
      setScrubHaptic(0)
      dispatchPointer(el, 'pointerdown', { pointerType: 'touch', pointerId: 53, clientX: 354, clientY: 400 })
      dispatchPointer(el, 'pointermove', { pointerType: 'touch', pointerId: 53, clientX: 354, clientY: 340 })
      dispatchPointer(el, 'pointerup', { pointerType: 'touch', pointerId: 53, clientX: 354, clientY: 340 })
      expect(vibrateScrubMock).not.toHaveBeenCalled()
      expect(legacyHapticMock).not.toHaveBeenCalled()
      expect(navVibrateMock).not.toHaveBeenCalled()

      // Legacy string values migrate cleanly to numeric intensities and invalid values fall back to default 20
      expect(normalizeScrubHaptic('off')).toBe(0)
      expect(normalizeScrubHaptic('light')).toBe(15)
      expect(normalizeScrubHaptic('medium')).toBe(35)
      expect(normalizeScrubHaptic('strong')).toBe(70)
      expect(normalizeScrubHaptic('-10')).toBe(0)
      expect(normalizeScrubHaptic('150')).toBe(100)
      expect(normalizeScrubHaptic('turbo')).toBe(SCRUB_HAPTIC_DEFAULT)

      localStorage.setItem(SCRUB_HAPTIC_KEY, 'light')
      expect(savedScrubHaptic()).toBe(15)
      localStorage.setItem(SCRUB_HAPTIC_KEY, 'medium')
      expect(savedScrubHaptic()).toBe(35)
      localStorage.setItem(SCRUB_HAPTIC_KEY, 'strong')
      expect(savedScrubHaptic()).toBe(70)
      localStorage.setItem(SCRUB_HAPTIC_KEY, 'off')
      expect(savedScrubHaptic()).toBe(0)
      localStorage.setItem(SCRUB_HAPTIC_KEY, 'turbo')
      expect(savedScrubHaptic()).toBe(20)

      // Older shell without vibrateScrub falls back to native.haptic()
      window.HermesAndroid = { haptic: legacyHapticMock } as unknown as typeof window.HermesAndroid
      scrubHaptic(35)
      expect(legacyHapticMock).toHaveBeenCalledTimes(1)
      expect(navVibrateMock).not.toHaveBeenCalled()
      scrubHaptic(0)
      expect(legacyHapticMock).toHaveBeenCalledTimes(1)

      // Plain browser falls back to navigator.vibrate with perceptual curve duration
      delete window.HermesAndroid
      scrubHaptic(1)
      scrubHaptic(15)
      scrubHaptic(35)
      scrubHaptic(70)
      scrubHaptic(100)
      scrubHaptic(0)
      expect(navVibrateMock.mock.calls).toEqual([[3], [4], [7], [12], [18]])
    } finally {
      window.HermesAndroid = origAndroid
      Object.defineProperty(navigator, 'vibrate', { value: origVibrate, configurable: true })
      localStorage.clear()
    }
  })

  test('ScrubVibrationSlider gives live throttled haptic feedback while scrubbing, pulses on settle, and stays silent at 0', () => {
    const origAndroid = window.HermesAndroid
    const vibrateScrubMock = vi.fn()
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    try {
      localStorage.clear()
      vi.mocked(scrubHaptic).mockClear()
      window.HermesAndroid = { vibrateScrub: vibrateScrubMock } as unknown as typeof window.HermesAndroid

      act(() => {
        root.render(<ScrubVibrationSlider />)
      })
      const input = host.querySelector('input.slider') as HTMLInputElement
      const readValue = () => host.querySelector('.set-value')?.textContent
      expect(input).toBeTruthy()
      expect(input.min).toBe('0')
      expect(input.max).toBe('100')
      expect(input.step).toBe('1')
      expect(input.value).toBe('20')
      expect(readValue()).toBe('20%')
      expect(host.querySelector('.set-title')?.textContent).toBe('Vibration strength')
      expect(host.querySelector('.set-sub')?.textContent).toBe('Vibration strength for the chat scrub bar and reasoning slider')

      const setSlider = (v: number) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(input, String(v))
        act(() => {
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
      }

      // First scrub change fires instant preview vibration
      setSlider(30)
      expect(readValue()).toBe('30%')
      expect(localStorage.getItem(SCRUB_HAPTIC_KEY)).toBe('30')
      expect(vibrateScrubMock.mock.calls).toEqual([['30']])

      // Rapid drags within 55 ms throttle intermediate pulses
      vi.advanceTimersByTime(15)
      setSlider(35)
      vi.advanceTimersByTime(25)
      setSlider(42)
      expect(vibrateScrubMock.mock.calls).toEqual([['30']])

      // Releasing after throttled drag emits an unthrottled settle pulse for the final value
      act(() => {
        input.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      expect(vibrateScrubMock.mock.calls).toEqual([['30'], ['42']])

      // Duplicate release event (e.g. touchend after pointerup) does not double-fire
      act(() => {
        const touchEnd = new Event('touchend', { bubbles: true })
        Object.defineProperty(touchEnd, 'touches', { value: [] })
        input.dispatchEvent(touchEnd)
      })
      expect(vibrateScrubMock.mock.calls).toEqual([['30'], ['42']])

      // After >= 55 ms, dragging fires live again without extra settle pulse
      vi.advanceTimersByTime(60)
      setSlider(65)
      expect(vibrateScrubMock.mock.calls).toEqual([['30'], ['42'], ['65']])
      act(() => {
        input.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      expect(vibrateScrubMock.mock.calls).toEqual([['30'], ['42'], ['65']])

      // Scrubbing to 0 displays Off, persists '0', and stays completely silent
      vi.advanceTimersByTime(60)
      setSlider(0)
      expect(readValue()).toBe('Off')
      expect(localStorage.getItem(SCRUB_HAPTIC_KEY)).toBe('0')
      act(() => {
        input.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      expect(vibrateScrubMock.mock.calls).toEqual([['30'], ['42'], ['65']])
    } finally {
      vi.useRealTimers()
      window.HermesAndroid = origAndroid
      localStorage.clear()
    }
  })
})
