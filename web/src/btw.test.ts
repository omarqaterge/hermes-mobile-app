// @vitest-environment happy-dom
// The /btw side chat's state: Clear empties it for good, so the next question carries no earlier side answers.
import { beforeEach, expect, test, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('./gateway', () => ({ rpc: (...a: unknown[]) => rpc(...a), errText: (e: unknown) => String(e) }))

import { askBtw, btwDone, clearBtw, closeBtw, closeBtwTab, lastMainMessage, MAX_TABS, newBtwTab, openBtw, pickBtwTab, plainLine, useBtw } from './btw'
import { setState, type ActiveSession } from './store'

// useBtw reads the module's state through useSyncExternalStore; outside React, its snapshot getter is what we need.
vi.mock('react', async orig => ({
  ...(await orig<typeof import('react')>()),
  useSyncExternalStore: (_s: unknown, get: () => unknown) => get(),
}))

const snap = () => useBtw()
let task = 0
beforeEach(() => {
  setState({ active: { runtimeId: 'rt-btw' } as ActiveSession })
  rpc.mockReset()
  rpc.mockImplementation(async () => ({ task_id: `t${++task}` }))
  openBtw()
  while (snap().tabs.length > 1) closeBtwTab(snap().tabs.length - 1)
  clearBtw()
})

test('Clear empties the side chat and the next question has no earlier answers', async () => {
  await askBtw('first?')
  expect(btwDone(`t${task}`, 'first answer')).toBe(true)
  expect(snap().msgs).toHaveLength(1)
  clearBtw()
  expect(snap().msgs).toEqual([])
  expect(snap().open).toBe(true)
  await askBtw('second?')
  expect(rpc).toHaveBeenLastCalledWith('prompt.btw', { session_id: 'rt-btw', text: 'second?' })
})

test('Clear survives closing and reopening on the same chat', async () => {
  await askBtw('q?')
  btwDone(`t${task}`, 'a')
  expect(snap().msgs).toHaveLength(1)
  clearBtw()
  closeBtw()
  openBtw()
  expect(snap().msgs).toEqual([])
})

test('an answer that arrives after Clear is dropped, not shown in the main chat or the side chat', async () => {
  await askBtw('slow?')
  const late = `t${task}`
  clearBtw()
  expect(btwDone(late, 'late answer')).toBe(true)
  expect(snap().msgs).toEqual([])
})

test('the side sheet closes when the app is shown over the lock screen, and Clear does nothing there', async () => {
  await askBtw('kept?')
  expect(btwDone(`t${task}`, 'kept answer')).toBe(true)
  expect(snap().open).toBe(true)
  window.hermesLockView?.(true)
  try {
    expect(snap().open).toBe(false)
    clearBtw()
    expect(snap().msgs).toHaveLength(1)
    openBtw()
    expect(snap().open).toBe(false)
  } finally {
    window.hermesLockView?.(false)
  }
  openBtw()
  expect(snap().open).toBe(true)
  expect(snap().msgs).toHaveLength(1)
})

// ── tabs: several side chats per chat, each saying which main-chat message it started from ──
const items = (...xs: Array<[string, string]>) => xs.map(([kind, text], i) => ({ kind, id: `i${i}`, text })) as never

test('a tab notes the main chat\'s last message at its first question, and keeps it', async () => {
  setState({ active: { runtimeId: 'rt-btw', items: items(['user', 'plan the trip'], ['assistant', '**Day 1:** fly to [Rome](https://x.example)']) } as unknown as ActiveSession })
  await askBtw('which airline?')
  expect(snap().tabs[0].from).toEqual({ who: 'hermux', text: 'Day 1: fly to Rome' })
  setState({ active: { runtimeId: 'rt-btw', items: items(['user', 'plan the trip'], ['assistant', 'later reply']) } as unknown as ActiveSession })
  await askBtw('and the hotel?')
  expect(snap().tabs[0].from?.text).toBe('Day 1: fly to Rome')
})

test('each tab has its own exchanges and earlier answers; answers land in their own tab', async () => {
  await askBtw('a1?')
  const t1 = `t${task}`
  expect(newBtwTab()).toBe(true)
  expect(snap().at).toBe(1)
  expect(snap().msgs).toEqual([])
  await askBtw('b1?')
  expect(rpc).toHaveBeenLastCalledWith('prompt.btw', { session_id: 'rt-btw', text: 'b1?' }) // nothing from tab 1
  btwDone(t1, 'answer a1')
  expect(snap().msgs[0].a).toBeNull() // still waiting in tab 2
  pickBtwTab(0)
  expect(snap().msgs[0].a).toBe('answer a1')
  await askBtw('a2?')
  expect(rpc.mock.lastCall?.[1].text).toContain('Q: a1?\nA: answer a1')
})

test('a new tab reuses an empty one, and there are at most MAX_TABS', async () => {
  newBtwTab()
  expect(snap().tabs).toHaveLength(1)
  for (let i = 0; i < MAX_TABS + 2; i++) {
    await askBtw(`q${i}`)
    newBtwTab()
  }
  expect(snap().tabs).toHaveLength(MAX_TABS)
  expect(newBtwTab()).toBe(false)
})

test('/btw with a question starts a new tab when the one on screen has exchanges', async () => {
  await askBtw('first topic')
  openBtw('second topic')
  expect(snap().tabs).toHaveLength(2)
  expect(snap().msgs.map(m => m.q)).toEqual(['second topic'])
})

test('closing a tab drops its late answers; the last tab is emptied instead', async () => {
  await askBtw('keep?')
  newBtwTab()
  await askBtw('drop?')
  const late = `t${task}`
  closeBtwTab(1)
  expect(snap().tabs).toHaveLength(1)
  expect(btwDone(late, 'late')).toBe(true) // still ours: never shown in the main chat
  expect(snap().msgs.map(m => m.q)).toEqual(['keep?'])
  closeBtwTab(0)
  expect(snap().tabs).toHaveLength(1)
  expect(snap().msgs).toEqual([])
  expect(snap().tabs[0].from).toBeNull()
})

test('another chat starts with one empty tab', async () => {
  await askBtw('here?')
  newBtwTab()
  setState({ active: { runtimeId: 'rt-other' } as ActiveSession })
  openBtw()
  expect(snap().tabs).toHaveLength(1)
  expect(snap().msgs).toEqual([])
  setState({ active: { runtimeId: 'rt-btw' } as ActiveSession })
  openBtw()
})

test('switching active chat closes the previous chat\'s side sheet and drops its tabs immediately', async () => {
  await askBtw('secret from chat A?')
  expect(btwDone(`t${task}`, 'private answer from chat A')).toBe(true)
  newBtwTab()
  expect(snap().open).toBe(true)
  setState({ active: { runtimeId: 'rt-other' } as ActiveSession })
  expect(snap().open).toBe(false)
  expect(snap().tabs).toHaveLength(1)
  expect(snap().msgs).toEqual([])
  openBtw()
  await askBtw('clean question in B?')
  expect(rpc).toHaveBeenLastCalledWith('prompt.btw', { session_id: 'rt-other', text: 'clean question in B?' })
  setState({ active: { runtimeId: 'rt-btw' } as ActiveSession })
  openBtw()
})

test('opening another chat immediately closes /btw', async () => {
  await askBtw('before open?')
  expect(snap().open).toBe(true)
  setState({ opening: 'stored-other' })
  expect(snap().open).toBe(false)
  expect(snap().msgs).toEqual([])
  setState({ opening: null })
})

test('plainLine and lastMainMessage', () => {
  expect(plainLine('a ```code\nblock``` b')).toBe('a b')
  expect(plainLine('x'.repeat(150)).length).toBe(100)
  expect(lastMainMessage(items(['user', 'hi'], ['tool', 'ls'], ['assistant', '   ']))).toEqual({ who: 'you', text: 'hi' })
  expect(lastMainMessage(undefined)).toBeNull()
})
