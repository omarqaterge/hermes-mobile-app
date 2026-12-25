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
  }
})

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

  it('triggers haptic vibrations while scrubbing across stops and commits once on release', () => {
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
    let fakeNow = 1000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    try {
      // Start on low -> tap haptic
      act(() => { dispatchPointer(bar, 'pointerdown', xFor('low')) })
      expect(hapticMock).toHaveBeenCalledWith('tap')
      expect(changes).toEqual([])

      // Scrub mid-segment (+20px, +80ms) -> subtle scrub tick
      fakeNow += 80
      act(() => { dispatchPointer(bar, 'pointermove', xFor('low') + 20) })
      expect(hapticMock).toHaveBeenCalledWith('tick')

      // Cross into medium -> notch tick + slot roll up
      fakeNow += 80
      act(() => { dispatchPointer(bar, 'pointermove', xFor('medium')) })
      expect(bar.getAttribute('data-effort')).toBe('medium')
      expect(bar.querySelector('.rs-layer.base .rs-slot-inner')?.classList.contains('rs-roll-up')).toBe(true)

      // Cross into high -> notch tick, still uncommitted until release
      fakeNow += 80
      act(() => { dispatchPointer(bar, 'pointermove', xFor('high')) })
      expect(bar.getAttribute('data-effort')).toBe('high')
      expect(changes).toEqual([])

      // Release -> commits once with commit haptic
      fakeNow += 80
      act(() => { dispatchPointer(bar, 'pointerup', xFor('high')) })
      expect(changes).toEqual(['high'])
      expect(hapticMock).toHaveBeenLastCalledWith('commit')
      expect(hapticMock.mock.calls.length).toBeGreaterThanOrEqual(5)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('triggers commit haptic and rolls label on keyboard arrow steps', () => {
    const changes: ReasoningEffortValue[] = []
    act(() => {
      root.render(<ReasoningSlider value="medium" onChange={v => changes.push(v)} />)
    })
    const bar = host.querySelector('.rs-bar') as HTMLDivElement
    act(() => {
      bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(changes).toEqual(['high'])
    expect(hapticMock).toHaveBeenCalledWith('commit')
    expect(bar.getAttribute('data-effort')).toBe('high')
    expect(bar.querySelector('.rs-layer.base .rs-slot-inner')?.classList.contains('rs-roll-up')).toBe(true)
  })
})
