// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { bootMark, bootSummary, flushBoot, lastBoot, onBootMark, resetBootForTest } from './boot'

describe('start-up timing marks', () => {
  beforeEach(() => {
    localStorage.clear()
    resetBootForTest()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  test('each stage is kept once (the first time), in order, coalesced to storage, and survives a reload', () => {
    vi.useFakeTimers()
    bootMark('script', 120)
    bootMark('token', 900)
    bootMark('token', 5000) // a reconnect later doesn't move the start-up mark
    bootMark('socket', 1430)
    expect(lastBoot()).toEqual([
      ['script', 120],
      ['token', 900],
      ['socket', 1430]
    ])
    // Coalesced: not written synchronously before the 300ms debounce window elapses
    expect(localStorage.getItem('hm.boot.v1')).toBeNull()
    vi.advanceTimersByTime(300)
    expect(JSON.parse(localStorage.getItem('hm.boot.v1') || '{}').marks).toHaveLength(3)
    // Survives a reload (cleared in-memory marks reads back from localStorage)
    resetBootForTest()
    expect(lastBoot()).toEqual([
      ['script', 120],
      ['token', 900],
      ['socket', 1430]
    ])
  })
  test('flushes immediately on chat-live and on explicit flushBoot()', () => {
    bootMark('script', 50)
    expect(localStorage.getItem('hm.boot.v1')).toBeNull()
    bootMark('chat-live', 420)
    expect(JSON.parse(localStorage.getItem('hm.boot.v1') || '{}').marks).toEqual([
      ['script', 50],
      ['chat-live', 420]
    ])
    bootMark('extra', 500)
    flushBoot()
    expect(JSON.parse(localStorage.getItem('hm.boot.v1') || '{}').marks).toHaveLength(3)
  })
  test('summary for Settings → About', () => {
    bootMark('script', 120)
    bootMark('chat-live', 2460)
    expect(bootSummary(lastBoot())).toBe('script 0.1s · chat-live 2.5s')
    expect(bootSummary([])).toBe('')
  })
  test('a new mark tells whoever listens, a repeated one does not', () => {
    let told = 0
    const stop = onBootMark(() => told++)
    bootMark('socket', 18200)
    bootMark('socket', 25000)
    expect(told).toBe(1)
    stop()
    bootMark('chat-live', 20400)
    expect(told).toBe(1)
  })
  test('a broken stored value reads as no marks', () => {
    localStorage.setItem('hm.boot.v1', '{oops')
    expect(lastBoot()).toEqual([])
  })
})
