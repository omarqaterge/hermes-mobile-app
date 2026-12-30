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

/** Map `clientY` to a message index relative to the fixed initial touch point `(startY, startMark)`.
 *  The scrubbing area stays permanently anchored to `(startY, startMark)` for the entire drag gesture:
 *  short chats step every `SCRUB_MAX_STEP_PX`, long chats scale smoothly across available rail room above/below
 *  `startY` so dragging to either edge reaches `0`/`max`, overshooting past either bound stays clamped without
 *  moving the anchor (reversing does not resume scrubbing until re-entering the anchored band), and returning to
 *  `startY` always yields `startMark` with zero drift. */
export function scrubMarkForY(
  startY: number,
  startMark: number,
  clientY: number,
  railTop: number,
  railHeight: number,
  markCount: number,
): number {
  if (markCount <= 1) return 0
  const max = markCount - 1
  const base = Math.min(max, Math.max(0, startMark))
  if (!Number.isFinite(startY) || !Number.isFinite(clientY)) return base
  const dy = clientY - startY
  if (dy === 0) return base
  const edge = railHeight > 0 ? Math.min(2, railHeight * 0.05) : 0
  if (dy < 0) {
    if (base <= 0) return 0
    if (railHeight > 0 && clientY <= railTop + edge) return 0
    const availUp = Math.max(1, startY - railTop - 4)
    const delta =
      availUp < base * SCRUB_MAX_STEP_PX
        ? Math.trunc((dy * base) / availUp)
        : Math.trunc(dy / SCRUB_MAX_STEP_PX)
    return Math.max(0, base + delta)
  }
  if (base >= max) return max
  if (railHeight > 0 && clientY >= railTop + railHeight - edge) return max
  const availDown = Math.max(1, railTop + railHeight - startY - 4)
  const remDown = max - base
  const delta =
    availDown < remDown * SCRUB_MAX_STEP_PX
      ? Math.trunc((dy * remDown) / availDown)
      : Math.trunc(dy / SCRUB_MAX_STEP_PX)
  return Math.min(max, base + delta)
}

/** Fixed-anchor drag step: evaluates `clientY` against the initial `(startY, startMark)` and keeps `anchorY` fixed. */
export function stepScrubDrag(
  startY: number,
  startMark: number,
  clientY: number,
  railTop: number,
  railHeight: number,
  markCount: number,
): { anchorY: number; mark: number } {
  return {
    anchorY: startY,
    mark: scrubMarkForY(startY, startMark, clientY, railTop, railHeight, markCount),
  }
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
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (tops[mid] <= line) lo = mid
    else hi = mid - 1
  }
  if (lo === n - 1) return lo
  const gap = tops[lo + 1] - tops[lo]
  return gap > 0 ? lo + Math.min(1, (line - tops[lo]) / gap) : lo
}
