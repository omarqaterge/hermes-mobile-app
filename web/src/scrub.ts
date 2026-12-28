// Chat scrubber (components/Scrubber.tsx): one tick per message the user sent, positioned by message order.
import type { ChatItem } from './store'

/** Lightweight index entry for a user message from the plugin's `GET /user-marks` endpoint (covers unloaded pages). */
export interface ScrubMark {
  /** Durable SQLite message row id in Hermes's state.db. */
  rowId: number
  /** Whitespace-collapsed preview of the message (max 180 chars), or the first attachment's name. */
  text: string
  /** 1-based distance from the end of the session's stored rows (reverse offset hint for loading). */
  fromEnd: number
}

export interface Mark {
  /** Index in the currently loaded chat's `items`, or `null` when the message is in an unloaded earlier page. */
  idx: number | null
  /** Durable SQLite row id when known (used to match unloaded marks once their page loads). */
  rowId?: number
  /** Reverse row distance hint from the end of the session when unloaded. */
  fromEnd?: number
  /** Whitespace-collapsed preview of the message (max 180 chars), or the first attachment's name. */
  text: string
}

/** The rail shows from this many user messages once the list scrolls. */
export const SCRUB_MIN = 2
/** Minimum vertical overflow (px) before the rail mounts when all history is already drawn. */
export const SCRUB_OVERFLOW_PX = 24
/** Target spacing (px) between adjacent micro-dashes along the full-height wave rail. */
export const SCRUB_TICK_GAP_PX = 15
/** Minimum, fallback, and maximum visual dash counts drawn along the full-height wave rail. */
export const SCRUB_MIN_TICKS = 12
export const SCRUB_DEFAULT_TICKS = 30
export const SCRUB_MAX_TICKS = 80
/** Maximum vertical drag distance (px) per message step while scrubbing so short chats stay responsive on tall rails. */
export const SCRUB_MAX_STEP_PX = 20

/** Evenly spaced dash count for a rail of `heightPx` so every screen keeps ~SCRUB_TICK_GAP_PX spacing. */
export function scrubTickCount(heightPx: number): number {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return SCRUB_DEFAULT_TICKS
  const count = Math.round(heightPx / SCRUB_TICK_GAP_PX) + 1
  return Math.min(SCRUB_MAX_TICKS, Math.max(SCRUB_MIN_TICKS, count))
}

/** Vertical drag distance (px) needed to step one message given `availPx` of travel room and `remainingSteps` left. */
export function scrubStepPx(availPx: number, remainingSteps: number): number {
  if (!Number.isFinite(availPx) || availPx <= 0 || remainingSteps <= 0) return SCRUB_MAX_STEP_PX
  return Math.min(SCRUB_MAX_STEP_PX, Math.max(1, availPx / remainingSteps))
}

/** Advance a finger-anchored scrub drag from `(anchorY, mark)` to `clientY`, returning the updated `(anchorY, mark)`.
 *  Stepping is relative to where the finger landed (and advances the anchor on each step) with a directional step
 *  size based on remaining messages and remaining rail room, so short chats use crisp `SCRUB_MAX_STEP_PX` steps,
 *  long chats scale smoothly to reach 0/max from any touch point, and reversing at either end has zero dead zone. */
export function stepScrubDrag(
  anchorY: number,
  mark: number,
  clientY: number,
  railTop: number,
  railHeight: number,
  markCount: number,
): { anchorY: number; mark: number } {
  if (markCount <= 1) return { anchorY: clientY, mark: 0 }
  const max = markCount - 1
  const cur = Math.min(max, Math.max(0, mark))
  const edge = Math.min(2, railHeight * 0.05)
  if (clientY <= railTop + edge && clientY < anchorY) return { anchorY: clientY, mark: 0 }
  if (clientY >= railTop + railHeight - edge && clientY > anchorY) return { anchorY: clientY, mark: max }
  const dy = clientY - anchorY
  if (dy === 0) return { anchorY, mark: cur }
  if ((cur === 0 && dy < 0) || (cur === max && dy > 0)) return { anchorY: clientY, mark: cur }
  const avail = dy < 0 ? Math.max(1, anchorY - railTop - 4) : Math.max(1, railTop + railHeight - anchorY - 4)
  const rem = dy < 0 ? cur : max - cur
  const step = scrubStepPx(avail, rem)
  const delta = Math.trunc(dy / step)
  if (delta === 0) return { anchorY, mark: cur }
  const next = Math.min(max, Math.max(0, cur + delta))
  if (next === 0 && cur + delta <= 0) return { anchorY: clientY, mark: 0 }
  if (next === max && cur + delta >= max) return { anchorY: clientY, mark: max }
  return { anchorY: anchorY + delta * step, mark: next }
}
/** How long the scroll bar stays visible after scrolling stops before fading away (ms). */
export const SCROLL_FADE_MS = 900
const MAX_TEXT = 180

const baseName = (p: string) => p.split(/[\\/]/).pop() || p

/** One mark per user item, in order. */
export function userMarks(items: ChatItem[]): Mark[] {
  const out: Mark[] = []
  items.forEach((it, idx) => {
    if (it.kind !== 'user') return
    let text = (it.text || '').replace(/\s+/g, ' ').trim()
    if (!text) {
      const file = it.files?.[0]
      const img = it.imagePaths?.[0]
      if (file) text = baseName(file)
      else if (img) text = baseName(img)
      else if (it.images?.length || it.imageUrls?.length) text = 'Photo'
    }
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT - 1).trimEnd() + '…'
    out.push(it.rowId != null ? { idx, rowId: it.rowId, text } : { idx, text })
  })
  return out
}

/** Combine the full-chat user-message index from Hermes with the currently loaded tail `items`.
 *  Marks before the loaded tail stay unloaded (`idx: null`, carrying `rowId` and `fromEnd` so lifting the finger
 *  loads that part of the chat), while loaded items stay authoritative for the tail (live sends, edits, retries). */
export function mergeScrubMarks(remote: ScrubMark[] | undefined, items: ChatItem[], historyHasMore: boolean): Mark[] {
  const loaded = userMarks(items)
  if (!historyHasMore || !remote || !remote.length) return loaded
  const loadedRowIds = new Set<number>()
  for (const m of loaded) if (m.rowId != null) loadedRowIds.add(m.rowId)
  let cut = loadedRowIds.size > 0 ? remote.findIndex(r => loadedRowIds.has(r.rowId)) : -1
  if (cut < 0) {
    let minRowId = Infinity
    for (const it of items) {
      if ('rowId' in it && typeof it.rowId === 'number' && it.rowId < minRowId) minRowId = it.rowId
    }
    if (Number.isFinite(minRowId)) {
      cut = remote.findIndex(r => r.rowId >= minRowId)
      if (cut < 0) cut = remote.length
    } else {
      cut = remote.length
    }
  }
  if (cut <= 0) return loaded
  const prefix: Mark[] = remote.slice(0, cut).map(r => ({
    idx: null,
    rowId: r.rowId,
    fromEnd: r.fromEnd,
    text: r.text
  }))
  return [...prefix, ...loaded]
}

/** Validate and parse a `GET /api/plugins/hermes-mobile/user-marks` JSON response. */
export function parseUserMarksResponse(res: unknown): ScrubMark[] | null {
  if (!res || typeof res !== 'object') return null
  const raw = (res as { marks?: unknown }).marks
  if (!Array.isArray(raw)) return null
  const out: ScrubMark[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as { row_id?: unknown; text?: unknown; from_end?: unknown }
    if (typeof r.row_id !== 'number' || !Number.isFinite(r.row_id)) continue
    const text = typeof r.text === 'string' ? r.text : ''
    const fromEnd = typeof r.from_end === 'number' && Number.isFinite(r.from_end) && r.from_end > 0 ? Math.floor(r.from_end) : 0
    out.push({ rowId: r.row_id, text, fromEnd })
  }
  return out
}

/** The mark nearest to a finger position (0 = top of the rail, 1 = bottom); an index into `marks`. */
export function nearestMark(marks: Mark[], fraction: number): number {
  if (marks.length <= 1) return 0
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0
  return Math.round(f * (marks.length - 1))
}

/** The line read against the marks, in the list's content (px): just under the top of the screen, sliding down to the
 * end of the list over the last screenful so that the end of the chat reaches the last mark. */
export function readLine(scrollTop: number, clientHeight: number, scrollHeight: number): number {
  const left = Math.max(0, scrollHeight - clientHeight - scrollTop)
  const slide = clientHeight > 0 && left < clientHeight ? 1 - left / clientHeight : 0
  return scrollTop + 10 + slide * Math.max(0, clientHeight - 10)
}

/** Where the screen is along the rail, counted in marks: 2 is on your third message, 2.5 halfway from it to the
 * fourth. `tops` are the marks' tops in the list's content (px, in order), `line` comes from `readLine`. */
export function railPosition(tops: number[], line: number): number {
  const n = tops.length
  if (!n || !(line >= tops[0])) return 0
  let k = 0
  while (k + 1 < n && tops[k + 1] <= line) k++
  if (k === n - 1) return k
  const gap = tops[k + 1] - tops[k]
  return gap > 0 ? k + Math.min(1, (line - tops[k]) / gap) : k
}
