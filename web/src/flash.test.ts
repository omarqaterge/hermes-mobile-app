// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findSettingsTarget, flashClass, flashElement } from './flash'

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('flash helpers', () => {
  it('finds a Settings row or section by normalized title or leading badge match', () => {
    document.body.innerHTML = `
      <section class="set-section">
        <h3 class="set-heading">Phone data for the agent</h3>
        <div class="set-card">
          <div class="set-row"><span class="set-title">File checkpoints <span>Changed</span></span></div>
        </div>
      </section>
    `
    const row = findSettingsTarget(document, 'File checkpoints')
    expect(row?.classList.contains('set-row')).toBe(true)
    const sec = findSettingsTarget(document, 'Phone data for the agent')
    expect(sec?.classList.contains('set-section')).toBe(true)
  })

  it('restarts the flash class and cancels the previous timer when triggered again', () => {
    vi.useFakeTimers()
    const el = document.createElement('div')
    document.body.appendChild(el)

    flashClass(el, 'scrub-flash', 2200)
    expect(el.classList.contains('scrub-flash')).toBe(true)

    vi.advanceTimersByTime(1500)
    flashClass(el, 'scrub-flash', 2200)
    expect(el.classList.contains('scrub-flash')).toBe(true)

    // Old timer would have fired at 2200 ms (700 ms later); class must still be present.
    vi.advanceTimersByTime(1000)
    expect(el.classList.contains('scrub-flash')).toBe(true)

    vi.advanceTimersByTime(1200)
    expect(el.classList.contains('scrub-flash')).toBe(false)
  })

  it('scrolls into view and flashes hit-flash for 2.5 s in flashElement', () => {
    vi.useFakeTimers()
    const el = document.createElement('div')
    const scrollIntoView = vi.fn()
    el.scrollIntoView = scrollIntoView
    document.body.appendChild(el)

    flashElement(el)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(el.classList.contains('hit-flash')).toBe(true)

    vi.advanceTimersByTime(2500)
    expect(el.classList.contains('hit-flash')).toBe(false)
  })
})
