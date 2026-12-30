// External per-item streaming tail channel: pure text/reasoning deltas append here and notify ONLY the active
// streaming AssistantMsg + a rAF-batched scroll pin, avoiding `active.items` reallocation and full `Chat` re-renders
// on every 80 ms flush. Structural events, turn end, reconnect, and persistence commit the tail back into `store.ts`.
import { useSyncExternalStore } from 'react'

export interface StreamTail {
  text: string
  reasoning: string
}

const tails = new Map<string, StreamTail>()
const itemSubs = new Map<string, Set<() => void>>()
const changeSubs = new Set<() => void>()

let liveTps: number | null = null
let liveTpsAt = 0
const tpsSubs = new Set<() => void>()
const TPS_MIN_MS = 500

function notifyItem(id: string): void {
  const set = itemSubs.get(id)
  if (set) set.forEach(fn => fn())
}

function notifyChange(): void {
  changeSubs.forEach(fn => fn())
}

/** Appends streamed text/reasoning for `id` without touching the main store. */
export function appendStreamTail(id: string, text: string, reasoning: string): void {
  if (!id || (!text && !reasoning)) return
  const prev = tails.get(id)
  tails.set(id, {
    text: prev ? prev.text + text : text,
    reasoning: prev ? prev.reasoning + reasoning : reasoning
  })
  notifyItem(id)
  notifyChange()
}

/** Current uncommitted tail for `id`, if any. */
export function getStreamTail(id: string): StreamTail | undefined {
  return tails.get(id)
}

/** Removes and returns the uncommitted tail for `id` (used when committing back into `store.ts`). */
export function takeStreamTail(id: string): StreamTail | undefined {
  const t = tails.get(id)
  if (!t) return undefined
  tails.delete(id)
  return t
}

/** Clears any uncommitted tail for `id` (or all tails when `id` is omitted) and notifies subscribers. */
export function clearStreamTail(id?: string): void {
  if (id !== undefined) {
    if (!tails.delete(id)) return
    notifyItem(id)
    return
  }
  if (!tails.size) return
  const ids = [...tails.keys()]
  tails.clear()
  for (const k of ids) notifyItem(k)
}

/** Subscribes a streaming AssistantMsg to its own delta tail. No-op when `active` is false. */
export function useStreamTail(id: string, active: boolean): StreamTail | undefined {
  return useSyncExternalStore(
    cb => {
      if (!active) return () => {}
      let set = itemSubs.get(id)
      if (!set) {
        set = new Set()
        itemSubs.set(id, set)
      }
      set.add(cb)
      return () => {
        const cur = itemSubs.get(id)
        if (!cur) return
        cur.delete(cb)
        if (!cur.size) itemSubs.delete(id)
      }
    },
    () => (active ? tails.get(id) : undefined)
  )
}

/** Notified whenever any streaming tail grows (used by `Chat` for rAF-batched stick-to-bottom). */
export function onStreamTailChange(fn: () => void): () => void {
  changeSubs.add(fn)
  return () => changeSubs.delete(fn)
}

/** Throttled live tok/s for `StatusLine` without triggering main-store notifications on every delta. */
export function setStreamTps(tps: number | null, force = false): void {
  if (tps === liveTps) return
  const now = performance.now()
  if (!force && tps !== null && liveTps !== null && now - liveTpsAt < TPS_MIN_MS) return
  liveTps = tps
  liveTpsAt = tps === null ? 0 : now
  tpsSubs.forEach(fn => fn())
}

export function useStreamTps(): number | null {
  return useSyncExternalStore(
    cb => {
      tpsSubs.add(cb)
      return () => tpsSubs.delete(cb)
    },
    () => liveTps
  )
}
