// @vitest-environment happy-dom
// "Enjoying Hermux?" (starask.ts): asks after STAR_DAYS days of use, only at a start, at most twice, and never after a star.
import { beforeEach, expect, test } from 'vitest'
import { answered, answerStarAsk, noteStarDay, readStar, resetStarAsk, STAR_ASK_KEY, STAR_DAYS, STAR_LATER_MS, starDue, startStarAsk, withDay } from './starask'

const DAY = 24 * 3600 * 1000
const t0 = new Date(2026, 10, 1, 12).getTime()

beforeEach(() => {
  localStorage.clear()
  resetStarAsk()
})

test('a day counts once, however many messages', () => {
  let r = readStar()
  r = withDay(r, t0)
  r = withDay(r, t0 + 3600_000)
  expect(r.days).toHaveLength(1)
  r = withDay(r, t0 + DAY)
  expect(r.days).toHaveLength(2)
})

test('due only after STAR_DAYS days of use', () => {
  let r = readStar()
  for (let i = 0; i < STAR_DAYS - 1; i++) r = withDay(r, t0 + i * DAY)
  expect(starDue(r, t0 + 5 * DAY)).toBe(false)
  r = withDay(r, t0 + 4 * DAY)
  expect(starDue(r, t0 + 5 * DAY)).toBe(true)
})

test('Not now waits two weeks and three new days; the second Not now is the last', () => {
  let r = readStar()
  for (let i = 0; i < STAR_DAYS; i++) r = withDay(r, t0 + i * DAY)
  r = answered(r, false, t0 + 3 * DAY)
  expect(r.asked).toBe(1)
  expect(r.done).toBe(false)
  for (let i = 4; i < 4 + STAR_DAYS; i++) r = withDay(r, t0 + i * DAY)
  expect(starDue(r, t0 + 10 * DAY)).toBe(false) // days are there, two weeks are not
  expect(starDue(r, t0 + 3 * DAY + STAR_LATER_MS)).toBe(true)
  r = answered(r, false, t0 + 20 * DAY)
  expect(r.done).toBe(true)
  for (let i = 30; i < 40; i++) r = withDay(r, t0 + i * DAY)
  expect(starDue(r, t0 + 100 * DAY)).toBe(false)
})

test('a star ends it for good', () => {
  let r = readStar()
  for (let i = 0; i < STAR_DAYS; i++) r = withDay(r, t0 + i * DAY)
  r = answered(r, true, t0 + 3 * DAY)
  expect(r.done).toBe(true)
  expect(starDue(withDay(r, t0 + 99 * DAY), t0 + 100 * DAY)).toBe(false)
})

test('the start decides once; answering stores it; a damaged record reads as new', () => {
  for (let i = 0; i < STAR_DAYS; i++) noteStarDay(t0 + i * DAY)
  startStarAsk(t0 + 5 * DAY)
  // useStarAsk reads the module's flag; answering only works while it shows.
  answerStarAsk(false, t0 + 5 * DAY)
  expect(readStar().asked).toBe(1)
  answerStarAsk(true, t0 + 6 * DAY) // not showing any more: nothing changes
  expect(readStar().done).toBe(false)
  localStorage.setItem(STAR_ASK_KEY, '{bad')
  expect(readStar()).toEqual({ days: [], asked: 0, next: 0, done: false })
})
