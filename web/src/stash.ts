// Drafts put aside from the composer (localStorage hm.stash.v1): newest first, at most STASH_MAX.
import { useSyncExternalStore } from 'react'

export interface Stash {
  id: string
  text: string
  at: number
  /** The stored id of the chat the draft was written in, or null for the new-chat screen. */
  chat: string | null
}

const KEY = 'hm.stash.v1'
export const STASH_MAX = 20

const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version++
  listeners.forEach(l => l())
}

export function stashes(): Stash[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    if (!Array.isArray(v)) return []
    return v.filter((s): s is Stash => !!s && typeof s.id === 'string' && typeof s.text === 'string' && typeof s.at === 'number')
  } catch {
    return []
  }
}

function save(list: Stash[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
  notify()
}

let seq = 0
export function pushStash(text: string, chat: string | null): Stash {
  const s: Stash = { id: `${Date.now().toString(36)}${(seq++).toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0].toString(36).slice(0, 4)}`, text, at: Date.now(), chat }
  save([s, ...stashes()].slice(0, STASH_MAX))
  return s
}

/** Returns the stash with this id without removing it (null when there is none). */
export function getStash(id: string): Stash | null {
  return stashes().find(x => x.id === id) ?? null
}

/** Updates a stash's text in place (null when not found or blank). */
export function editStash(id: string, text: string): Stash | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const list = stashes()
  const idx = list.findIndex(x => x.id === id)
  if (idx < 0) return null
  const updated: Stash = { ...list[idx], text: trimmed, at: Date.now() }
  const next = list.slice()
  next[idx] = updated
  save(next)
  return updated
}

/** Removes only the stash with this id. Returns true when one was removed. */
export function deleteStash(id: string): boolean {
  const list = stashes()
  const next = list.filter(x => x.id !== id)
  if (next.length === list.length) return false
  save(next)
  return true
}

/** Removes and returns the stash with this id (null when there is none). */
export function takeStash(id: string): Stash | null {
  const list = stashes()
  const s = list.find(x => x.id === id)
  if (!s) return null
  save(list.filter(x => x.id !== id))
  return s
}

export function clearStashes(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
  notify()
}

/** Reactive stash list (only subscribes while `active` is true). */
export function useStashes(active = true): Stash[] {
  useSyncExternalStore(
    cb => {
      if (!active) return () => {}
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => version
  )
  return active ? stashes() : []
}
