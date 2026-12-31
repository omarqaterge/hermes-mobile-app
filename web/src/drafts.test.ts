// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushDrafts, getDraft, resetDraftsForTest, setDraft } from './drafts'

describe('drafts', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDraftsForTest()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('caches drafts in memory and debounces localStorage writes by 350ms', () => {
    vi.useFakeTimers()
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
    const setSpy = vi.spyOn(Storage.prototype, 'setItem')

    setDraft('c1', 'h')
    setDraft('c1', 'he')
    setDraft('c1', 'hello')
    expect(getDraft('c1')).toBe('hello')
    // Loaded once from localStorage; not written yet during debounce window
    expect(getSpy).toHaveBeenCalledTimes(2) // hm.drafts.v1 + legacy hm.draft check
    expect(setSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(349)
    expect(setSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')).toEqual({ c1: 'hello' })
  })

  test('flushes immediately on flushDrafts(), pagehide, and hidden visibilitychange', () => {
    vi.useFakeTimers()
    setDraft('c1', 'first')
    flushDrafts()
    expect(JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')).toEqual({ c1: 'first' })

    setDraft('c2', 'second')
    window.dispatchEvent(new Event('pagehide'))
    expect(JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')).toEqual({ c1: 'first', c2: 'second' })

    setDraft('c1', '')
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')).toEqual({ c2: 'second' })
  })

  test('keeps only the 100 most recently updated drafts and migrates legacy hm.draft', () => {
    localStorage.setItem('hm.draft', 'legacy text')
    localStorage.setItem('hm.profile', 'work')
    expect(getDraft('new:work')).toBe('legacy text')
    expect(localStorage.getItem('hm.draft')).toBeNull()

    for (let i = 0; i < 105; i++) setDraft(`k${i}`, `v${i}`)
    flushDrafts()
    const stored = JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')
    expect(Object.keys(stored)).toHaveLength(100)
    expect(stored.k0).toBeUndefined()
    expect(stored.k104).toBe('v104')
  })

  test('synchronous flushDrafts cancels pending debounce write so backgrounding does not lose or double-write drafts', () => {
    vi.useFakeTimers()
    const setSpy = vi.spyOn(localStorage, 'setItem')
    setDraft('c-pause', 'unsaved before pause')
    expect(localStorage.getItem('hm.drafts.v1')).toBeNull()
    flushDrafts()
    expect(JSON.parse(localStorage.getItem('hm.drafts.v1') || '{}')).toEqual({ 'c-pause': 'unsaved before pause' })
    const callsAfterFlush = setSpy.mock.calls.length
    vi.advanceTimersByTime(1000)
    expect(setSpy.mock.calls.length).toBe(callsAfterFlush)
  })
})
