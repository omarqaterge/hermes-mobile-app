// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { REASONING_EFFORT_VALUES, type ReasoningEffortValue } from '@hermes/shared/reasoning-effort'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const hapticMock = vi.hoisted(() => vi.fn())

vi.mock('./bridge', async () => {
  const actual = await vi.importActual<typeof import('./bridge')>('./bridge')
  return {
    ...actual,
    haptic: (...args: unknown[]) => hapticMock(...args),
    scrubHaptic: vi.fn((level?: Parameters<typeof actual.scrubHaptic>[0]) => actual.scrubHaptic(level)),
  }
})

import { SCRUB_HAPTIC_KEY, scrubHaptic, setScrubHaptic } from './bridge'
import { ReasoningSlider } from './components/ReasoningSlider'
import { setMotionLevel } from './motion'
import { DEFAULT_SLIDER_PREF, type ReasoningSliderPref } from './reasoning-slider'

function dispatchPointer(el: HTMLElement, type: string, clientX: number, pointerId = 1): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(ev, 'clientX', { value: clientX })
  Object.defineProperty(ev, 'pointerId', { value: pointerId })
  Object.defineProperty(ev, 'button', { value: 0 })
  Object.defineProperty(ev, 'pointerType', { value: 'touch' })
  el.dispatchEvent(ev)
}

describe('ReasoningSlider UI: slot-roll animation, ANSI block style, and scrubbing haptics', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    hapticMock.mockReset()
    setMotionLevel('full')
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
    localStorage.clear()
  })

  it('renders slot-roll animations (rs-roll-up / rs-roll-down) across Pure ASCII, Liquid v2, and Retro ANSI Block-Shade', () => {
    const styles: ReasoningSliderPref['style'][] = ['pure-ascii', 'liquid-capsule', 'ansi-block']
    for (const style of styles) {
      const onChange = vi.fn()
      const pref: ReasoningSliderPref = { ...DEFAULT_SLIDER_PREF, style }
      act(() => {
        root.render(<ReasoningSlider value="medium" onChange={onChange} pref={pref} />)
      })

      const bar = host.querySelector('.rs-bar') as HTMLDivElement
      expect(bar).toBeTruthy()
      const expectedNotches = REASONING_EFFORT_VALUES.length - 2
      if (style === 'ansi-block') {
        expect(bar.classList.contains('pill-labels')).toBe(true)
        expect(bar.classList.contains('dual-ink')).toBe(true)
        expect(bar.querySelectorAll('.rs-notch')).toHaveLength(expectedNotches)
      } else if (style === 'liquid-capsule') {
        expect(bar.classList.contains('is-liquid')).toBe(true)
        expect(bar.querySelectorAll('.rs-notch')).toHaveLength(0)
      } else {
        expect(bar.querySelectorAll('.rs-notch')).toHaveLength(expectedNotches)
      }

      // Initial render does not animate
      const initialInner = bar.querySelector('.rs-layer.base .rs-slot-inner') as HTMLElement
      expect(initialInner.textContent).toBe('medium')
      expect(initialInner.classList.contains('rs-roll-up')).toBe(false)
      expect(initialInner.classList.contains('rs-roll-down')).toBe(false)

      // Increasing effort rolls up
      act(() => {
        root.render(<ReasoningSlider value="high" onChange={onChange} pref={pref} />)
      })
      const upInner = bar.querySelector('.rs-layer.base .rs-slot-inner') as HTMLElement
      expect(upInner.textContent).toBe('high')
      expect(upInner.classList.contains('rs-roll-up')).toBe(true)
      expect(bar.querySelector('.rs-layer.filled .rs-slot-inner')?.classList.contains('rs-roll-up')).toBe(true)

      // Decreasing effort rolls down
      act(() => {
        root.render(<ReasoningSlider value="low" onChange={onChange} pref={pref} />)
      })
      const downInner = bar.querySelector('.rs-layer.base .rs-slot-inner') as HTMLElement
      expect(downInner.textContent).toBe('low')
      expect(downInner.classList.contains('rs-roll-down')).toBe(true)
      expect(bar.querySelector('.rs-layer.filled .rs-slot-inner')?.classList.contains('rs-roll-down')).toBe(true)

      // Reset root between style iterations so initial seq starts at 0
      act(() => { root.unmount() })
      root = createRoot(host)
    }
  })

  it('suppresses slot-roll animation classes when motion is off', () => {
    setMotionLevel('off')
    const onChange = vi.fn()
    act(() => {
      root.render(<ReasoningSlider value="low" onChange={onChange} />)
    })
    act(() => {
      root.render(<ReasoningSlider value="high" onChange={onChange} />)
    })
    const inner = host.querySelector('.rs-layer.base .rs-slot-inner') as HTMLElement
    expect(inner.textContent).toBe('high')
    expect(inner.classList.contains('rs-roll-up')).toBe(false)
    expect(inner.classList.contains('rs-roll-down')).toBe(false)
  })

  it('triggers adjustable scrub vibration once per effort stop during live drag and never re-fires within a stop', () => {
    const origAndroid = window.HermesAndroid
    const origVibrate = navigator.vibrate
    const vibrateScrubMock = vi.fn()
    const legacyHapticMock = vi.fn()
    const navVibrateMock = vi.fn(() => true)
    try {
      vi.mocked(scrubHaptic).mockClear()
      window.HermesAndroid = { vibrateScrub: vibrateScrubMock, haptic: legacyHapticMock } as unknown as typeof window.HermesAndroid
      Object.defineProperty(navigator, 'vibrate', { value: navVibrateMock, configurable: true })

      const changes: ReasoningEffortValue[] = []
      act(() => {
        root.render(<ReasoningSlider value="low" onChange={v => changes.push(v)} />)
      })
      const bar = host.querySelector('.rs-bar') as HTMLDivElement
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 300,
        bottom: 56,
        width: 300,
        height: 56,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })

      const maxIdx = REASONING_EFFORT_VALUES.length - 1
      const xFor = (lvl: ReasoningEffortValue) => (REASONING_EFFORT_VALUES.indexOf(lvl) / maxIdx) * 300

      // Touch down on current stop (low) -> no vibration
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('low')) })
      expect(vibrateScrubMock).not.toHaveBeenCalled()
      expect(hapticMock).not.toHaveBeenCalled()
      expect(changes).toEqual([])

      // Dragging within the same stop (still rounds to low) -> no vibration
      act(() => { dispatchPointer(bar, 'pointermove', xFor('low') + 10) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('low') + 20) })
      expect(vibrateScrubMock).not.toHaveBeenCalled()

      // Crossing into medium -> vibrates immediately once with default '20'
      act(() => { dispatchPointer(bar, 'pointermove', xFor('medium')) })
      expect(bar.getAttribute('data-effort')).toBe('medium')
      expect(bar.querySelector('.rs-layer.base .rs-slot-inner')?.classList.contains('rs-roll-up')).toBe(true)
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(vibrateScrubMock).toHaveBeenLastCalledWith('20')

      // Staying within medium does not re-fire
      act(() => { dispatchPointer(bar, 'pointermove', xFor('medium') + 12) })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)

      // Crossing into high -> vibrates immediately once, still uncommitted until release
      act(() => { dispatchPointer(bar, 'pointermove', xFor('high')) })
      expect(bar.getAttribute('data-effort')).toBe('high')
      expect(vibrateScrubMock).toHaveBeenCalledTimes(2)
      expect(changes).toEqual([])

      // Crossing into xhigh -> vibrates immediately once
      act(() => { dispatchPointer(bar, 'pointermove', xFor('xhigh')) })
      expect(bar.getAttribute('data-effort')).toBe('xhigh')
      expect(vibrateScrubMock).toHaveBeenCalledTimes(3)

      // Release -> commits value without firing an extra duplicate vibration
      act(() => { dispatchPointer(bar, 'pointerup', xFor('xhigh')) })
      expect(changes).toEqual(['xhigh'])
      expect(vibrateScrubMock).toHaveBeenCalledTimes(3)
      expect(hapticMock).not.toHaveBeenCalled()
      expect(legacyHapticMock).not.toHaveBeenCalled()

      // Configured intensity (numeric and migrated legacy) is forwarded on each stop crossing
      vibrateScrubMock.mockClear()
      setScrubHaptic(15)
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('xhigh')) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('high')) })
      act(() => { dispatchPointer(bar, 'pointerup', xFor('high')) })
      expect(vibrateScrubMock.mock.calls).toEqual([['15']])

      vibrateScrubMock.mockClear()
      setScrubHaptic('strong')
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('high')) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('medium')) })
      act(() => { dispatchPointer(bar, 'pointerup', xFor('medium')) })
      expect(vibrateScrubMock.mock.calls).toEqual([['70']])

      // Plain browser fallback uses navigator.vibrate with perceptual duration for configured intensity
      delete window.HermesAndroid
      navVibrateMock.mockClear()
      setScrubHaptic(70)
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('medium')) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('high')) })
      act(() => { dispatchPointer(bar, 'pointerup', xFor('high')) })
      expect(navVibrateMock.mock.calls).toEqual([[12]])
    } finally {
      window.HermesAndroid = origAndroid
      Object.defineProperty(navigator, 'vibrate', { value: origVibrate, configurable: true })
    }
  })

  it('vibrates once when tapping a different level, stays silent on same level, and respects off', () => {
    const origAndroid = window.HermesAndroid
    const origVibrate = navigator.vibrate
    const vibrateScrubMock = vi.fn()
    const legacyHapticMock = vi.fn()
    const navVibrateMock = vi.fn(() => true)
    try {
      window.HermesAndroid = { vibrateScrub: vibrateScrubMock, haptic: legacyHapticMock } as unknown as typeof window.HermesAndroid
      Object.defineProperty(navigator, 'vibrate', { value: navVibrateMock, configurable: true })

      const changes: ReasoningEffortValue[] = []
      act(() => {
        root.render(<ReasoningSlider value="low" onChange={v => changes.push(v)} />)
      })
      const bar = host.querySelector('.rs-bar') as HTMLDivElement
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 300,
        bottom: 56,
        width: 300,
        height: 56,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      const maxIdx = REASONING_EFFORT_VALUES.length - 1
      const xFor = (lvl: ReasoningEffortValue) => (REASONING_EFFORT_VALUES.indexOf(lvl) / maxIdx) * 300

      // Tapping the same level produces zero vibration
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('low')) })
      act(() => { dispatchPointer(bar, 'pointerup', xFor('low')) })
      expect(vibrateScrubMock).not.toHaveBeenCalled()

      // Tapping a different level vibrates exactly once (not again on pointerup)
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('high')) })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(vibrateScrubMock).toHaveBeenLastCalledWith('20')
      act(() => { dispatchPointer(bar, 'pointerup', xFor('high')) })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(changes.at(-1)).toBe('high')

      // Setting hm.scrubHaptic = '0' (or legacy 'off') suppresses vibration for drag, tap, and keyboard
      vibrateScrubMock.mockClear()
      legacyHapticMock.mockClear()
      navVibrateMock.mockClear()
      localStorage.setItem(SCRUB_HAPTIC_KEY, '0')
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('low')) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('medium')) })
      act(() => { dispatchPointer(bar, 'pointermove', xFor('xhigh')) })
      act(() => { dispatchPointer(bar, 'pointerup', xFor('xhigh')) })
      act(() => { bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
      expect(vibrateScrubMock).not.toHaveBeenCalled()
      expect(legacyHapticMock).not.toHaveBeenCalled()
      expect(navVibrateMock).not.toHaveBeenCalled()
      expect(hapticMock).not.toHaveBeenCalled()
    } finally {
      window.HermesAndroid = origAndroid
      Object.defineProperty(navigator, 'vibrate', { value: origVibrate, configurable: true })
    }
  })

  it('triggers scrub vibration and rolls label on keyboard arrow, Home, and End steps', () => {
    const origAndroid = window.HermesAndroid
    const vibrateScrubMock = vi.fn()
    try {
      window.HermesAndroid = { vibrateScrub: vibrateScrubMock } as unknown as typeof window.HermesAndroid
      const changes: ReasoningEffortValue[] = []
      act(() => {
        root.render(<ReasoningSlider value="medium" onChange={v => changes.push(v)} />)
      })
      const bar = host.querySelector('.rs-bar') as HTMLDivElement
      act(() => {
        bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(changes).toEqual(['high'])
      expect(vibrateScrubMock).toHaveBeenCalledTimes(1)
      expect(vibrateScrubMock).toHaveBeenLastCalledWith('20')
      expect(bar.getAttribute('data-effort')).toBe('high')
      expect(bar.querySelector('.rs-layer.base .rs-slot-inner')?.classList.contains('rs-roll-up')).toBe(true)

      // Stepping to Home vibrates once; pressing ArrowLeft at boundary does not re-fire
      act(() => {
        bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
      })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(2)
      expect(bar.getAttribute('data-effort')).toBe('none')
      act(() => {
        bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      })
      expect(vibrateScrubMock).toHaveBeenCalledTimes(2)
      expect(hapticMock).not.toHaveBeenCalled()
    } finally {
      window.HermesAndroid = origAndroid
    }
  })
})
