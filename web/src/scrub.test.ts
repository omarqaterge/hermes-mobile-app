import { expect, test } from 'vitest'
import { SCRUB_DEFAULT_TICKS, SCRUB_MAX_STEP_PX, SCRUB_MAX_TICKS, SCRUB_MIN, SCRUB_MIN_TICKS, SCRUB_OVERFLOW_PX, mergeScrubMarks, nearestMark, parseUserMarksResponse, railPosition, readLine, scrubMarkForY, scrubStepPx, scrubTickCount, stepScrubDrag, userMarks } from './scrub'
import type { ChatItem } from './store'

const u = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ kind: 'user', id, text, ...extra }) as ChatItem
const a = (id: string) => ({ kind: 'assistant', id, text: 'x', reasoning: '', streaming: false }) as ChatItem

test('scrubber threshold mounts on any scrollable chat with 2+ user messages', () => {
  expect(SCRUB_MIN).toBe(2)
  expect(SCRUB_OVERFLOW_PX).toBe(24)
})

test('scrubTickCount keeps ~15 px spacing and clamps between min and max ticks', () => {
  expect(scrubTickCount(0)).toBe(SCRUB_DEFAULT_TICKS)
  expect(scrubTickCount(NaN)).toBe(SCRUB_DEFAULT_TICKS)
  expect(scrubTickCount(90)).toBe(SCRUB_MIN_TICKS)
  expect(scrubTickCount(435)).toBe(30)
  expect(scrubTickCount(720)).toBe(49)
  expect(scrubTickCount(2000)).toBe(SCRUB_MAX_TICKS)
})

test('scrubStepPx caps step distance on short chats and shrinks smoothly on long chats', () => {
  expect(scrubStepPx(600, 3)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(300, 10)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(300, 150)).toBe(2)
  expect(scrubStepPx(60, 150)).toBe(1)
  expect(scrubStepPx(0, 5)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(300, 0)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(NaN, 5)).toBe(SCRUB_MAX_STEP_PX)
})

test('scrubMarkForY and stepScrubDrag stay permanently anchored to the initial touch point when overshooting and reversing', () => {
  // 4 messages on a 700 px rail: moving SCRUB_MAX_STEP_PX from any touch point steps immediately and never shifts anchorY
  for (const startY of [720, 420, 180]) {
    const up = stepScrubDrag(startY, 2, startY - SCRUB_MAX_STEP_PX, 70, 700, 4)
    expect(up.mark).toBe(1)
    expect(up.anchorY).toBe(startY)
    const down = stepScrubDrag(startY, 1, startY + SCRUB_MAX_STEP_PX, 70, 700, 4)
    expect(down.mark).toBe(2)
    expect(down.anchorY).toBe(startY)
  }

  // Starting on message 2 (of 4, max = 3) at startY = 400 -> anchored scrub band is [360, 420]
  expect(scrubMarkForY(400, 2, 420, 70, 700, 4)).toBe(3)
  expect(scrubMarkForY(400, 2, 650, 70, 700, 4)).toBe(3)
  // Reversing upward outside the anchored band stays clamped at 3
  for (const y of [600, 500, 440, 421]) {
    expect(scrubMarkForY(400, 2, y, 70, 700, 4)).toBe(3)
    expect(stepScrubDrag(400, 2, y, 70, 700, 4)).toEqual({ anchorY: 400, mark: 3 })
  }
  // Re-entering the anchored scrub band resumes scrubbing cleanly
  expect(scrubMarkForY(400, 2, 419, 70, 700, 4)).toBe(2)
  expect(scrubMarkForY(400, 2, 400, 70, 700, 4)).toBe(2)
  expect(scrubMarkForY(400, 2, 380, 70, 700, 4)).toBe(1)
  expect(scrubMarkForY(400, 2, 360, 70, 700, 4)).toBe(0)

  // Overshooting far above message 0 and reversing downward stays clamped at 0 until re-entering [360, 420]
  for (const y of [100, 150, 250, 359]) {
    expect(scrubMarkForY(400, 2, y, 70, 700, 4)).toBe(0)
  }
  expect(scrubMarkForY(400, 2, 361, 70, 700, 4)).toBe(1)
  expect(scrubMarkForY(400, 2, 381, 70, 700, 4)).toBe(2)
  expect(scrubMarkForY(400, 2, 400, 70, 700, 4)).toBe(2)

  // Starting on the last message (max = 3) at startY = 500, dragging far down, then reversing up
  for (const y of [520, 680, 650, 550, 500, 481]) {
    expect(scrubMarkForY(500, 3, y, 70, 700, 4)).toBe(3)
  }
  expect(scrubMarkForY(500, 3, 500 - SCRUB_MAX_STEP_PX, 70, 700, 4)).toBe(2)
  expect(scrubMarkForY(500, 3, 500 - 2 * SCRUB_MAX_STEP_PX, 70, 700, 4)).toBe(1)
  expect(scrubMarkForY(500, 3, 500 - 3 * SCRUB_MAX_STEP_PX, 70, 700, 4)).toBe(0)

  // Symmetric: starting on the first message (0) at startY = 300, dragging far up, then reversing down
  for (const y of [280, 120, 150, 250, 300, 319]) {
    expect(scrubMarkForY(300, 0, y, 70, 700, 4)).toBe(0)
  }
  expect(scrubMarkForY(300, 0, 300 + SCRUB_MAX_STEP_PX, 70, 700, 4)).toBe(1)

  // Returning to startY always yields startMark with zero drift
  for (const startMark of [0, 1, 2, 3]) {
    expect(scrubMarkForY(400, startMark, 400, 70, 700, 4)).toBe(startMark)
  }
})

test('scrubMarkForY scales smoothly on 150-message chats from top, middle, or bottom touch points to reach 0 and 149', () => {
  const top = 100
  const height = 400
  const count = 150
  // Middle touch point dragging up reaches 0, returning to 300 yields 75, continuing down reaches 149
  let mark = 75
  for (let y = 296; y >= top + 4; y -= 4) {
    mark = scrubMarkForY(300, 75, y, top, height, count)
  }
  expect(mark).toBe(0)
  expect(scrubMarkForY(300, 75, 300, top, height, count)).toBe(75)
  for (let y = 304; y <= top + height - 4; y += 4) {
    mark = scrubMarkForY(300, 75, y, top, height, count)
  }
  expect(mark).toBe(149)
  // Bottom touch point dragging up reaches 0, overshooting down stays clamped at 149
  for (let y = 476; y >= top + 4; y -= 4) {
    mark = scrubMarkForY(480, 149, y, top, height, count)
  }
  expect(mark).toBe(0)
  expect(scrubMarkForY(480, 149, 650, top, height, count)).toBe(149)
  expect(scrubMarkForY(480, 149, 480, top, height, count)).toBe(149)
  // Top touch point dragging down reaches 149, overshooting up stays clamped at 0
  for (let y = 124; y <= top + height - 4; y += 4) {
    mark = scrubMarkForY(120, 0, y, top, height, count)
  }
  expect(mark).toBe(149)
  expect(scrubMarkForY(120, 0, -50, top, height, count)).toBe(0)
  expect(scrubMarkForY(120, 0, 120, top, height, count)).toBe(0)
  // Reaching the rail edges always lands on first and last messages
  expect(scrubMarkForY(300, 75, top + 1, top, height, count)).toBe(0)
  expect(scrubMarkForY(300, 75, top + height - 1, top, height, count)).toBe(149)
  // Tricky non-terminating avail/rem ratios reach exact bounds without float-truncation off-by-one
  expect(scrubMarkForY(204, 49, 104, 100, 208, 99)).toBe(0)
  expect(scrubMarkForY(204, 49, 304, 100, 208, 99)).toBe(98)
})

test('userMarks keeps only user items, with their item index', () => {
  const m = userMarks([u('1', 'one'), a('2'), u('3', 'three')])
  expect(m).toEqual([{ idx: 0, text: 'one' }, { idx: 2, text: 'three' }])
})

test('userMarks collapses line breaks for 2-line previews and shortens to 180 characters', () => {
  const m = userMarks([u('1', '\n  first line  \nsecond line'), u('2', 'x'.repeat(240))])
  expect(m[0].text).toBe('first line second line')
  expect(m[1].text.length).toBe(180)
  expect(m[1].text.endsWith('…')).toBe(true)
})

test('userMarks names attachment-only messages', () => {
  const m = userMarks([u('1', '', { imagePaths: ['/x/y/photo.jpg'] }), u('2', '', { files: ['notes.txt'] }), u('3', '', { images: ['data:'] })])
  expect(m.map(x => x.text)).toEqual(['photo.jpg', 'notes.txt', 'Photo'])
})

test('nearestMark clamps and rounds', () => {
  const marks = Array.from({ length: 11 }, (_, i) => ({ idx: i, text: String(i) }))
  expect(nearestMark(marks, 0)).toBe(0)
  expect(nearestMark(marks, 1)).toBe(10)
  expect(nearestMark(marks, 0.5)).toBe(5)
  expect(nearestMark(marks, -3)).toBe(0)
  expect(nearestMark(marks, 7)).toBe(10)
  expect(nearestMark(marks, NaN)).toBe(0)
  expect(nearestMark([{ idx: 4, text: 'a' }], 0.9)).toBe(0)
  expect(nearestMark([], 0.5)).toBe(0)
})

test('railPosition counts marks passed, with the fraction of the gap to the next one', () => {
  const tops = [100, 300, 1300]
  expect(railPosition(tops, 0)).toBe(0)
  expect(railPosition(tops, 100)).toBe(0)
  expect(railPosition(tops, 200)).toBe(0.5)
  expect(railPosition(tops, 300)).toBe(1)
  expect(railPosition(tops, 800)).toBe(1.5)
  expect(railPosition(tops, 5000)).toBe(2)
  expect(railPosition([], 50)).toBe(0)
  // marks above the drawn window share one top: the position goes on from the last of them
  expect(railPosition([0, 0, 400], 200)).toBe(1.5)
})

test('readLine sits under the top, then slides to the end over the last screenful', () => {
  expect(readLine(0, 800, 10000)).toBe(10)
  expect(readLine(5000, 800, 10000)).toBe(5010)
  expect(readLine(9200, 800, 10000)).toBe(10000)
  expect(readLine(8800, 800, 10000)).toBe(8800 + 10 + 0.5 * 790)
})

test('mergeScrubMarks prepends unloaded marks before the loaded tail and keeps live tail authoritative', () => {
  const remote = [
    { rowId: 1, text: 'q1', fromEnd: 8 },
    { rowId: 3, text: 'q2', fromEnd: 6 },
    { rowId: 5, text: 'q3', fromEnd: 4 },
    { rowId: 7, text: 'q4', fromEnd: 2 }
  ]
  const items = [
    u('u3', 'q3', { rowId: 5 }),
    a('a3'),
    u('u4', 'q4', { rowId: 7 }),
    a('a4'),
    u('u5', 'live q5')
  ]
  expect(mergeScrubMarks(remote, items, true)).toEqual([
    { idx: null, rowId: 1, fromEnd: 8, text: 'q1' },
    { idx: null, rowId: 3, fromEnd: 6, text: 'q2' },
    { idx: 0, rowId: 5, text: 'q3' },
    { idx: 2, rowId: 7, text: 'q4' },
    { idx: 4, text: 'live q5' }
  ])
  // Once all history is loaded, loaded items alone drive the marks.
  expect(mergeScrubMarks(remote, items, false)).toEqual([
    { idx: 0, rowId: 5, text: 'q3' },
    { idx: 2, rowId: 7, text: 'q4' },
    { idx: 4, text: 'live q5' }
  ])
})

test('mergeScrubMarks still exposes earlier marks when loaded tail has no user messages (long tool run)', () => {
  const remote = [
    { rowId: 1, text: 'q1', fromEnd: 60 },
    { rowId: 3, text: 'q2', fromEnd: 55 }
  ]
  const items = [
    { kind: 'assistant', id: 'a1', text: 'working', reasoning: '', streaming: false, rowId: 10 } as ChatItem
  ]
  expect(mergeScrubMarks(remote, items, true)).toEqual([
    { idx: null, rowId: 1, fromEnd: 60, text: 'q1' },
    { idx: null, rowId: 3, fromEnd: 55, text: 'q2' }
  ])
})

test('parseUserMarksResponse validates wire entries and rejects malformed payloads', () => {
  expect(parseUserMarksResponse(null)).toBeNull()
  expect(parseUserMarksResponse({})).toBeNull()
  expect(
    parseUserMarksResponse({
      marks: [
        { row_id: 1, text: 'first', from_end: 10 },
        { row_id: 'bad', text: 'skip' },
        { row_id: 5, text: 'second', from_end: 2 }
      ]
    })
  ).toEqual([
    { rowId: 1, text: 'first', fromEnd: 10 },
    { rowId: 5, text: 'second', fromEnd: 2 }
  ])
})
