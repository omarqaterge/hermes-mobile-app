// "Enjoying Hermux?": a card asking for a star on GitHub, shown rarely. It asks only after the person has used Hermux
// on STAR_DAYS different days (a message sent counts the day), only when the app starts (never in the middle of
// something), at most twice ever: "Not now" asks once more after STAR_LATER_MS and STAR_DAYS more days of use, and
// "Star on GitHub" or a second "Not now" ends it for good. Kept on this phone only (`hm.starAsk.v1`); no count leaves it.
import { useSyncExternalStore } from 'react'

export const STAR_ASK_KEY = 'hm.starAsk.v1'
export const STAR_URL = 'https://github.com/omarqaterge/hermes-mobile-app'
/** Days with a message sent before the card asks (and again before it asks a second time). */
export const STAR_DAYS = 3
/** After "Not now", the second ask waits at least this long. */
export const STAR_LATER_MS = 14 * 24 * 3600 * 1000
/** Asked this many times, it never asks again. */
export const STAR_MAX_ASKS = 2

export interface StarRecord {
  /** Local dates (YYYY-MM-DD) a message was sent on since the last ask, at most STAR_DAYS kept. */
  days: string[]
  /** Times the card was shown. */
  asked: number
  /** Not before this time (ms). */
  next: number
  /** Starred, or asked the last time: never again. */
  done: boolean
}

const EMPTY: StarRecord = { days: [], asked: 0, next: 0, done: false }

export function readStar(): StarRecord {
  try {
    const r = JSON.parse(localStorage.getItem(STAR_ASK_KEY) || 'null')
    if (!r || typeof r !== 'object') return { ...EMPTY }
    return {
      days: Array.isArray(r.days) ? r.days.filter((d: unknown) => typeof d === 'string').slice(-STAR_DAYS) : [],
      asked: Number.isFinite(r.asked) ? r.asked : 0,
      next: Number.isFinite(r.next) ? r.next : 0,
      done: r.done === true
    }
  } catch {
    return { ...EMPTY }
  }
}

function writeStar(r: StarRecord): void {
  try {
    localStorage.setItem(STAR_ASK_KEY, JSON.stringify(r))
  } catch {
    // no storage: the card may never show, nothing breaks
  }
}

const day = (now: number) => {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The record after a message is sent at `now`: today counts once. */
export function withDay(r: StarRecord, now: number): StarRecord {
  if (r.done) return r
  const today = day(now)
  if (r.days.includes(today)) return r
  return { ...r, days: [...r.days, today].slice(-STAR_DAYS) }
}

/** Whether the card should ask at a start at `now`. */
export function starDue(r: StarRecord, now: number): boolean {
  return !r.done && r.asked < STAR_MAX_ASKS && r.days.length >= STAR_DAYS && now >= r.next
}

/** The record after the card was answered: starred, or not now (the second "not now" is the last). */
export function answered(r: StarRecord, starred: boolean, now: number): StarRecord {
  const asked = r.asked + 1
  if (starred || asked >= STAR_MAX_ASKS) return { ...r, asked, done: true, days: [] }
  return { ...r, asked, days: [], next: now + STAR_LATER_MS }
}

/** Called when a message is sent: notes today as a day of use. */
export function noteStarDay(now = Date.now()): void {
  const r = readStar()
  const n = withDay(r, now)
  if (n !== r) writeStar(n)
}

let showing = false
const subs = new Set<() => void>()
const setShowing = (v: boolean) => {
  showing = v
  subs.forEach(f => f())
}
export const useStarAsk = () =>
  useSyncExternalStore(
    f => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => showing
  )

let started = false
/** Called once after the chat opens: decides for this start whether the card asks. */
export function startStarAsk(now = Date.now()): void {
  if (started) return
  started = true
  if (starDue(readStar(), now)) setShowing(true)
}

/** The card's answer: Star on GitHub (true) or Not now (false; also Back, a tap outside, a drag down). */
export function answerStarAsk(starred: boolean, now = Date.now()): void {
  if (!showing) return
  writeStar(answered(readStar(), starred, now))
  setShowing(false)
}

/** For tests: forget this start's decision. */
export function resetStarAsk(): void {
  started = false
  setShowing(false)
}
