// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { BACK_GRACE_MS, firstUnseen, isAway, lastBack, lastVisit, latestItemAt, markVisit, newWhileAway, noteAway, noteBack, onBack } from './visit'
import type { ChatItem } from './store'

const u = (id: string, at?: number, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text: id, at, ...extra })
const a = (id: string, at?: number, extra: Partial<Extract<ChatItem, { kind: 'assistant' }>> = {}): ChatItem => ({ kind: 'assistant', id, text: id, reasoning: '', streaming: false, at, ...extra })
const tool = (id: string): ChatItem => ({ kind: 'tool', id, name: 't', status: 'done' } as unknown as ChatItem)

describe('firstUnseen', () => {
  const items = [u('1', 100), a('2', 200), u('3', 300), a('4', 400)]
  it('is -1 without a last visit', () => expect(firstUnseen(items, null)).toBe(-1))
  it('is -1 when the first item is already new', () => expect(firstUnseen(items, 50)).toBe(-1))
  it('finds the first newer message', () => {
    expect(firstUnseen(items, 250)).toBe(2)
    expect(firstUnseen(items, 100)).toBe(1)
  })
  it('is -1 when everything was seen', () => expect(firstUnseen(items, 400)).toBe(-1))
  it('skips items without a time', () => {
    expect(firstUnseen([u('1', 100), tool('t'), a('2'), a('3', 300)], 150)).toBe(3)
  })
  it('skips items already watched live in the chat', () => {
    expect(firstUnseen([u('1', 100), u('2', 300, { seen: true }), a('3', 400, { seen: true })], 150)).toBe(-1)
    expect(firstUnseen([u('1', 100), u('2', 300, { seen: true }), a('3', 400)], 150)).toBe(2)
  })
})

describe('latestItemAt', () => {
  it('returns the newest user/assistant timestamp or 0', () => {
    expect(latestItemAt([])).toBe(0)
    expect(latestItemAt([tool('t')])).toBe(0)
    expect(latestItemAt([u('1', 100), tool('t'), a('2', 500), u('3', 300)])).toBe(500)
  })
})

describe('visit marks', () => {
  beforeEach(() => localStorage.clear())
  it('stores and reads a time', () => {
    expect(lastVisit('s-1')).toBeNull()
    markVisit('s-1', 1234)
    expect(lastVisit('s-1')).toBe(1234)
    markVisit('s-1')
    expect(lastVisit('s-1')!).toBeGreaterThan(1234)
  })
  it('keeps the newest 500', () => {
    for (let i = 0; i < 510; i++) markVisit(`c${i}`, i + 1)
    expect(lastVisit('c0')).toBeNull()
    expect(lastVisit('c9')).toBeNull()
    expect(lastVisit('c10')).toBe(11)
    expect(Object.keys(JSON.parse(localStorage.getItem('hm.visit.v1')!))).toHaveLength(500)
  })
  it('survives broken storage content', () => {
    localStorage.setItem('hm.visit.v1', '[1')
    expect(lastVisit('x')).toBeNull()
    markVisit('x', 5)
    expect(lastVisit('x')).toBe(5)
  })
})

describe('away and back with the same chat open', () => {
  beforeEach(() => localStorage.clear())
  it('newWhileAway matches hydrated items strictly between awayAt and backAt, and whileAway/replayed items', () => {
    const items = [u('1', 100), a('2', 200), u('3', 300), a('4', 400)]
    expect(newWhileAway(items, 250, 320)).toBe(2) // arrived while away
    expect(newWhileAway(items, 350, 400)).toBe(3) // arrived right up to return
    expect(newWhileAway(items, 250, 280)).toBe(-1) // non-replayed item after return: watched live
    expect(newWhileAway(items, 50, 120)).toBe(-1) // never index 0
    expect(newWhileAway([u('1', 100), tool('t'), a('2', 250, { whileAway: true })], 200, 300)).toBe(2)
    expect(newWhileAway([u('1', 100), tool('t'), a('2', 300 + BACK_GRACE_MS, { replayed: true })], 200, 300)).toBe(2)
    expect(newWhileAway([u('1', 100), tool('t'), a('2', 300 + BACK_GRACE_MS + 1, { replayed: true })], 200, 300)).toBe(-1)
  })
  it('newWhileAway never matches live messages watched in the chat right after returning', () => {
    const items = [
      u('1', 100),
      a('2', 200),
      u('3', 350, { seen: true }),
      a('4', 400, { seen: true })
    ]
    expect(newWhileAway(items, 250, 300)).toBe(-1)
    expect(newWhileAway([u('1', 100), a('2', 301)], 200, 300)).toBe(-1) // after return, not replayed
  })
  it('noteAway marks the visit once (respecting seenAt); noteBack tells listeners which chat and when', () => {
    const seen: Array<ReturnType<typeof lastBack>> = []
    const off = onBack(() => seen.push(lastBack()))
    noteBack() // not away: nothing
    expect(seen).toHaveLength(0)
    const future = Date.now() + 60_000
    noteAway('s-1', future)
    const t = lastVisit('s-1')
    expect(isAway()).toBe(true)
    expect(t).toBe(future)
    noteAway('s-2') // second signal (visibilitychange after hermesPause) is ignored
    expect(lastVisit('s-2')).toBeNull()
    noteBack()
    noteBack() // second return signal is ignored
    expect(isAway()).toBe(false)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.chat).toBe('s-1')
    expect(seen[0]?.at).toBe(t)
    off()
  })
})
