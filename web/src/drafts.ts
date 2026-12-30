// Unsent text per chat (localStorage hm.drafts.v1: chat id → text; "new:<profile>" is the new-chat screen).
const KEY = 'hm.drafts.v1'
const FLUSH_DEBOUNCE_MS = 350

let cache: Record<string, string> | null = null
let dirty = false
let flushTimer: ReturnType<typeof setTimeout> | null = null

function all(): Record<string, string> {
  if (cache) {
    if (!dirty && localStorage.length === 0 && Object.keys(cache).length > 0) {
      cache = null
    } else {
      return cache
    }
  }
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}')
    const m: Record<string, string> = parsed && typeof parsed === 'object' ? parsed : {}
    // One global draft before 0.7.76: it becomes the new-chat draft of the current profile.
    const old = localStorage.getItem('hm.draft')
    if (old !== null) {
      localStorage.removeItem('hm.draft')
      if (old) m[`new:${localStorage.getItem('hm.profile') || 'default'}`] = old
      localStorage.setItem(KEY, JSON.stringify(m))
    }
    cache = m
    return m
  } catch {
    cache = {}
    return cache
  }
}

/** Persist any pending draft edits to localStorage immediately. */
export function flushDrafts(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty || !cache) return
  dirty = false
  try {
    localStorage.setItem(KEY, JSON.stringify(cache))
  } catch {
    /* ignore */
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null) clearTimeout(flushTimer)
  flushTimer = setTimeout(flushDrafts, FLUSH_DEBOUNCE_MS)
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('pagehide', flushDrafts)
}
if (typeof document !== 'undefined') {
  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDrafts()
  })
}

export function getDraft(key: string): string {
  return all()[key] || ''
}

export function setDraft(key: string, text: string): void {
  const m = all()
  if (text) {
    const keys = Object.keys(m)
    if (m[key] === text && keys[keys.length - 1] === key) return
    delete m[key] // re-insert last: the oldest drafts are dropped first
    m[key] = text
  } else {
    if (!(key in m)) return
    delete m[key]
  }
  const keys = Object.keys(m)
  for (const k of keys.slice(0, Math.max(0, keys.length - 100))) delete m[k]
  dirty = true
  scheduleFlush()
}

export function resetDraftsForTest(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  dirty = false
  cache = null
}
