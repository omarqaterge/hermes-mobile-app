import { describe, expect, test } from 'vitest'
import {
  activityTimes,
  dayLabel,
  frozenActivity,
  groupByDate,
  mergeListed,
  orderChats,
  orderSection,
  removeManualId,
  replaceSectionOrder,
  restoreAside,
  sameTimes,
  SECTION_ORDER_TAG,
  sectionManualIds
} from './chatorder'

const rows = [
  { id: 'a', started_at: 300 },
  { id: 'b', started_at: 200 },
  { id: 'c', started_at: 100 }
]
const H = 3_600_000
const DAY = 24 * H
const NOW = new Date(2026, 11, 13, 12, 0).getTime()

describe('chat order', () => {
  test('without activity times the default order is creation time, newest first, whatever the server order', () => {
    expect(orderChats([rows[2], rows[0], rows[1]], null, undefined, 500_000).map(r => r.id)).toEqual(['a', 'b', 'c'])
  })
  test('the default order is last activity, newest first: a chat created long ago that got a message comes first', () => {
    const act: Record<string, number> = { a: NOW - 4 * DAY, b: NOW - 2 * DAY, c: NOW - 1000 }
    expect(orderChats(rows, null, r => act[r.id], NOW).map(r => r.id)).toEqual(['c', 'b', 'a'])
  })
  test('the same activity time falls back to the newer creation, then the id, so the order is stable', () => {
    expect(orderChats([rows[2], rows[1], rows[0]], null, () => NOW, NOW).map(r => r.id)).toEqual(['a', 'b', 'c'])
    const twins = [{ id: 'y', started_at: 1 }, { id: 'x', started_at: 1 }]
    expect(orderChats(twins, null, () => NOW, NOW).map(r => r.id)).toEqual(['x', 'y'])
  })
  test('legacy flat manual arrays without SECTION_ORDER_TAG are ignored so chats always sort by recent and keep date groups', () => {
    const act: Record<string, number> = { a: NOW - 4 * DAY, b: NOW - 2 * DAY, c: NOW - 1000 }
    expect(sectionManualIds(['a', 'b', 'c'])).toEqual([])
    const groups = groupByDate(rows, ['a', 'b', 'c'], r => act[r.id], NOW)
    expect(groups.map(g => [g.group, g.rows.map(r => r.id)])).toEqual([
      ['Today', ['c']],
      ['This week', ['b', 'a']]
    ])
  })
  test('within-section order keeps custom places inside each section, without crossing sections', () => {
    const items = [
      { id: 't1', started_at: 1 },
      { id: 't2', started_at: 2 },
      { id: 'w1', started_at: 3 },
      { id: 'w2', started_at: 4 }
    ]
    const act: Record<string, number> = {
      t1: NOW - 1 * H,
      t2: NOW - 2 * H,
      w1: NOW - 3 * DAY,
      w2: NOW - 4 * DAY
    }
    let manual = replaceSectionOrder(null, ['t2', 't1'])
    manual = replaceSectionOrder(manual, ['w2', 'w1'])
    const groups = groupByDate(items, manual, r => act[r.id], NOW)
    expect(groups.map(g => [g.group, g.rows.map(r => r.id)])).toEqual([
      ['Today', ['t2', 't1']],
      ['This week', ['w2', 'w1']]
    ])
    // New activity in w1 removes it from manual and moves it to the top of Today above t2, t1.
    manual = removeManualId(manual, 'w1')
    act.w1 = NOW
    const after = groupByDate(items, manual, r => act[r.id], NOW)
    expect(after.map(g => [g.group, g.rows.map(r => r.id)])).toEqual([
      ['Today', ['w1', 't2', 't1']],
      ['This week', ['w2']]
    ])
  })
  test('orderSection puts newer unplaced chats above the placed block and older loaded chats below it', () => {
    const items = [
      { id: 'newest', started_at: 1 },
      { id: 'a', started_at: 1 },
      { id: 'b', started_at: 1 },
      { id: 'older', started_at: 1 }
    ]
    const act: Record<string, number> = { newest: 400, a: 300, b: 200, older: 100 }
    const manual = [SECTION_ORDER_TAG, 'b', 'a']
    expect(orderSection(items, manual, r => act[r.id]).map(r => r.id)).toEqual(['newest', 'b', 'a', 'older'])
  })
})

describe('the snapshot', () => {
  test('frozen times keep the order while the live activity changes; a chat listed after it uses its time now', () => {
    const live: Record<string, number> = { a: NOW - 1000, b: NOW - 2000, c: NOW - 3000 }
    const snap = activityTimes(rows, r => live[r.id])
    const frozen = frozenActivity(snap, (r: { id: string }) => live[r.id])
    live.c = NOW + 5000 // a reply lands in c
    expect(orderChats(rows, null, frozen, NOW).map(r => r.id)).toEqual(['a', 'b', 'c'])
    live.n = NOW
    expect(orderChats([...rows, { id: 'n', started_at: 1 }], null, frozen, NOW).map(r => r.id)).toEqual(['n', 'a', 'b', 'c'])
    // The next snapshot takes the reply in.
    const next = frozenActivity(activityTimes(rows, r => live[r.id]), (r: { id: string }) => live[r.id])
    expect(orderChats(rows, null, next, NOW).map(r => r.id)).toEqual(['c', 'a', 'b'])
  })
  test('sameTimes: a snapshot with the same chats and times is the same (opening the panel then re-renders nothing)', () => {
    const a = new Map([['x', 1], ['y', 2]])
    expect(sameTimes(a, new Map([['y', 2], ['x', 1]]))).toBe(true)
    expect(sameTimes(a, new Map([['x', 1], ['y', 3]]))).toBe(false)
    expect(sameTimes(a, new Map([['x', 1]]))).toBe(false)
    expect(sameTimes(a, new Map([['x', 1], ['z', 2]]))).toBe(false)
  })
  test('mergeListed: chats already in the snapshot keep their times; older ones from a longer page join at the bottom', () => {
    const times = new Map([['a', 300], ['b', 200]])
    const live: Record<string, number> = { a: 999, b: 998, old: 50 }
    const merged = mergeListed(times, [{ id: 'a' }, { id: 'b' }, { id: 'old', started_at: 0.01 }], r => live[r.id])
    expect([...merged]).toEqual([['a', 300], ['b', 200], ['old', 50]])
  })
  test('mergeListed: an old chat that came into the page with a new message waits at its creation time, not on top', () => {
    const times = new Map([['a', 300_000], ['b', 200_000]])
    const back = { id: 'back', started_at: 100 } // created at 100 s, new message at 900 s
    const merged = mergeListed(times, [{ id: 'a' }, back, { id: 'b' }], r => (r.id === 'back' ? 900_000 : 0))
    expect(merged.get('back')).toBe(100_000)
    expect(orderChats([{ id: 'a' }, back, { id: 'b' }], null, r => merged.get(r.id)!, 500_000).map(r => r.id)).toEqual(['a', 'b', 'back'])
  })
  test('mergeListed: a chat no longer listed (deleted, archived, off the page) drops out', () => {
    expect([...mergeListed(new Map([['a', 3], ['b', 2]]), [{ id: 'b' }], () => 0)]).toEqual([['b', 2]])
  })
})

describe('date groups', () => {
  const now = new Date(2026, 10, 17, 10, 0).getTime()
  test('the group follows the last activity, as of the snapshot', () => {
    expect(dayLabel(now - 1 * H, now)).toBe('Today')
    expect(dayLabel(new Date(2026, 10, 16, 23, 59).getTime(), now)).toBe('Yesterday')
    expect(dayLabel(now - 5 * 24 * H, now)).toBe('This week')
    expect(dayLabel(now - 20 * 24 * H, now)).toBe('This month')
    expect(dayLabel(now - 40 * 24 * H, now)).toBe('Older')
    expect(dayLabel(0, now)).toBe('Older')
  })
  test('a chat created long ago with a new message is under Today', () => {
    const created = { id: 'old', started_at: (now - 40 * 24 * H) / 1000 }
    const frozen = frozenActivity(new Map([['old', now - 60_000]]), () => 0)
    expect(dayLabel(frozen(created), now)).toBe('Today')
  })
})

describe('an order rebuilt while chats are set aside', () => {
  const aside = new Set(['b'])
  test('a chat set aside returns to its place', () => expect(restoreAside(['c', 'a'], ['a', 'b', 'c'], aside)).toEqual(['c', 'b', 'a']))
  test('at the start and past the end too', () => {
    expect(restoreAside(['c', 'a'], ['b', 'a', 'c'], aside)).toEqual(['b', 'c', 'a'])
    expect(restoreAside(['c', 'a'], ['a', 'c', 'x', 'y', 'b'], aside)).toEqual(['c', 'a', 'b'])
  })
  test('nothing set aside: the order as shown', () => expect(restoreAside(['c', 'a'], ['a', 'c'], new Set())).toEqual(['c', 'a']))
  test('never lists a chat twice', () => expect(restoreAside(['b', 'a'], ['a', 'b'], aside)).toEqual(['a', 'b']))
})
