import { expect, test } from 'vitest'
import { SCRUB_DEFAULT_TICKS, SCRUB_MAX_STEP_PX, SCRUB_MAX_TICKS, SCRUB_MIN, SCRUB_MIN_TICKS, SCRUB_OVERFLOW_PX, mergeScrubMarks, nearestMark, parseUserMarksResponse, railPosition, readLine, scrubStepPx, scrubTickCount, stepScrubDrag, userMarks } from './scrub'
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
  expect(scrubStepPx(700, 4)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(700, 10)).toBe(SCRUB_MAX_STEP_PX)
  expect(scrubStepPx(700, 80)).toBeLessThan(10)
  expect(scrubStepPx(0, 5)).toBe(SCRUB_MAX_STEP_PX)
})

test('stepScrubDrag steps from the touch point within SCRUB_MAX_STEP_PX and reverses with zero dead zone', () => {
  // 4 messages on a 700 px rail: moving just SCRUB_MAX_STEP_PX up steps immediately
  const s1 = stepScrubDrag(500, 2, 500 - SCRUB_MAX_STEP_PX, 70, 700, 4)
  expect(s1.mark).toBe(1)
  expect(s1.anchorY).toBe(500 - SCRUB_MAX_STEP_PX)
  // Keep dragging past the top message -> anchor follows finger so reversing takes only one step
  const s2 = stepScrubDrag(s1.anchorY, s1.mark, 200, 70, 700, 4)
  expect(s2.mark).toBe(0)
  expect(s2.anchorY).toBe(200)
  const s3 = stepScrubDrag(s2.anchorY, s2.mark, 200 + SCRUB_MAX_STEP_PX, 70, 700, 4)
  expect(s3.mark).toBe(1)
  // Long chat: reaching the rail edges always reaches first and last messages
  expect(stepScrubDrag(400, 40, 71, 70, 700, 80).mark).toBe(0)
  expect(stepScrubDrag(400, 40, 769, 70, 700, 80).mark).toBe(79)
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
