import { useSyncExternalStore } from 'react'
import { rpc, errText } from './gateway'
import { askUnlock, lockView, onLockView } from './lockview'
import { getState, subscribe as subscribeStore } from './store'

/** A /btw side chat: questions about the open chat that run on a snapshot of it, detached from the main turn. */
export interface BtwMsg {
  id: string
  q: string
  a: string | null // null = waiting
  error?: boolean
}

/** Where a side chat starts: the main chat's last message when its first question was asked. */
export interface BtwFrom {
  who: 'you' | 'hermux'
  text: string // a plain one-line excerpt, at most FROM_CHARS
}

/** One tab of the side sheet: its own exchanges, and the main-chat message it started from. */
export interface BtwTab {
  id: string
  msgs: BtwMsg[]
  from: BtwFrom | null // null until its first question
}

/** At most this many side chats (tabs) per chat. */
export const MAX_TABS = 6
const FROM_CHARS = 100

let tabSeq = 0
const newTab = (): BtwTab => ({ id: `tab${++tabSeq}`, msgs: [], from: null })
interface BtwState {
  open: boolean
  session: string
  tabs: BtwTab[]
  at: number // the tab on screen
  msgs: BtwMsg[] // the tab on screen's exchanges (tabs[at].msgs)
}

let state: BtwState = { open: false, session: '', tabs: [newTab()], at: 0, msgs: [] }
const listeners = new Set<() => void>()
const set = (p: Partial<Omit<BtwState, 'msgs'>>) => {
  const next = { ...state, ...p }
  next.at = Math.max(0, Math.min(next.at, next.tabs.length - 1))
  state = { ...next, msgs: next.tabs[next.at]?.msgs ?? [] }
  listeners.forEach(l => l())
}
const patchTab = (tabId: string, f: (t: BtwTab) => BtwTab) => set({ tabs: state.tabs.map(t => (t.id === tabId ? f(t) : t)) })
function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
export const useBtw = () => useSyncExternalStore(subscribe, () => state)

const tasks = new Map<string, { tab: string; msg: string }>() // task_id → where its answer goes
let seq = 0

/** A message's text as one plain line: no code blocks, Markdown marks or link targets, at most FROM_CHARS. */
export function plainLine(text: string, max = FROM_CHARS): string {
  const t = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

/** The main chat's last message with words in it (yours or Hermux's), as where a side chat starts. */
export function lastMainMessage(items: ReadonlyArray<{ kind: string; text?: unknown }> | undefined): BtwFrom | null {
  for (let i = (items?.length ?? 0) - 1; i >= 0; i--) {
    const it = items![i]
    if (it.kind !== 'user' && it.kind !== 'assistant') continue
    const text = plainLine(typeof it.text === 'string' ? it.text : '')
    if (text) return { who: it.kind === 'user' ? 'you' : 'hermux', text }
  }
  return null
}

/**
 * Open the side sheet for the current chat (a different chat starts fresh, with one empty tab), optionally asking right
 * away. A question asked this way (`/btw <question>`) is a new topic: it gets a new tab when the one on screen already
 * has exchanges and there is room.
 */
export function openBtw(question = ''): void {
  // A side question runs an agent turn: over the lock screen it waits for an unlock, like everything that acts.
  if (lockView()) return askUnlock('Unlock the phone to ask on the side')
  const sid = getState().active?.runtimeId || ''
  if (sid === state.session) set({ open: true })
  else {
    const t = newTab()
    set({ open: true, session: sid, tabs: [t], at: 0 })
  }
  if (!question.trim()) return
  if (state.msgs.length && state.tabs.length < MAX_TABS) newBtwTab()
  void askBtw(question)
}

/** Start another side chat (tab) and show it; false when there are MAX_TABS already. */
export function newBtwTab(): boolean {
  if (state.tabs.length >= MAX_TABS) return false
  // The empty tab already there is reused rather than adding a second empty one.
  const empty = state.tabs.findIndex(t => !t.msgs.length)
  if (empty >= 0) {
    set({ at: empty })
    return true
  }
  set({ tabs: [...state.tabs, newTab()], at: state.tabs.length })
  return true
}

/** Show the side chat at `index`. */
export function pickBtwTab(index: number): void {
  set({ at: index })
}

/** Close a side chat (tab): its answers still on their way are dropped. The last one left is emptied instead. */
export function closeBtwTab(index: number): void {
  if (lockView()) return askUnlock('Unlock the phone to ask on the side')
  if (state.tabs.length <= 1) return clearBtw()
  const tabs = state.tabs.filter((_, i) => i !== index)
  set({ tabs, at: index < state.at ? state.at - 1 : index === state.at ? Math.min(index, tabs.length - 1) : state.at })
}

export const btwOpen = (): boolean => state.open

export function closeBtw(): void {
  set({ open: false })
}

// The side sheet keeps its own open state (it isn't the store's `sheet`, which lockview.ts closes): when the app is shown
// over the lock screen, it closes too, so nothing of it is seen or used there. Its exchanges stay for after the unlock.
onLockView(() => {
  if (lockView() && state.open) closeBtw()
})

// Switching chats (including tapping a `hermes-chat:` link inside `/btw` or opening a notification) closes the side
// sheet and drops the previous chat's tabs, so one chat's answers never render under another chat's taint state or ride
// along as `Earlier side questions` into an untainted chat.
subscribeStore(() => {
  const s = getState()
  const sid = s.active?.runtimeId || ''
  if (state.session && (s.opening || sid !== state.session)) {
    const t = newTab()
    set({ open: false, session: '', tabs: [t], at: 0 })
  }
})

/**
 * Empty the side chat: its exchanges go, so the next question carries no earlier side answers. Hermes keeps nothing
 * of it between questions (each one runs on a fresh snapshot), so this is the whole reset. Answers still on their
 * way are dropped when they arrive (their task ids stay known, so they don't show up in the main chat).
 */
export function clearBtw(): void {
  if (lockView()) return askUnlock('Unlock the phone to ask on the side')
  const tab = state.tabs[state.at]
  if (tab) patchTab(tab.id, t => ({ ...t, msgs: [], from: null }))
}

export async function askBtw(question: string): Promise<void> {
  const s = getState()
  const a = s.active
  const q = question.trim()
  if (!a || !q || s.opening) return
  if (lockView()) return askUnlock('Unlock the phone to ask on the side')
  if (state.session && a.runtimeId !== state.session) return
  if (!state.session) set({ session: a.runtimeId })
  const id = `btw${++seq}`
  const tab = state.tabs[state.at]
  if (!tab) return
  // Each call sees a fresh snapshot of the main chat; earlier side answers in this tab ride along so follow-ups make
  // sense. The tab's first question notes the main chat's last message, which the tab shows at its top.
  const prior = tab.msgs.filter(m => m.a && !m.error).slice(-6)
  const text = prior.length ? `Earlier side questions:\n${prior.map(m => `Q: ${m.q}\nA: ${m.a}`).join('\n\n')}\n\nNew question: ${q}` : q
  const from = tab.from ?? lastMainMessage(a.items)
  patchTab(tab.id, t => ({ ...t, from, msgs: [...t.msgs, { id, q, a: null }] }))
  const patch = (p: Partial<BtwMsg>) => patchTab(tab.id, t => ({ ...t, msgs: t.msgs.map(m => (m.id === id ? { ...m, ...p } : m)) }))
  try {
    const r = await rpc<{ task_id: string }>('prompt.btw', { session_id: a.runtimeId, text })
    tasks.set(r.task_id, { tab: tab.id, msg: id })
    setTimeout(() => {
      if (tasks.delete(r.task_id)) patch({ a: 'No answer came back.', error: true })
    }, 180000)
  } catch (e) {
    patch({ a: errText(e), error: true })
  }
}

/** Called for every btw.complete event; true = it belonged to the mini chat. */
export function btwDone(taskId: string, text: string): boolean {
  const to = tasks.get(taskId)
  if (!to) return false
  tasks.delete(taskId)
  // A tab closed or cleared meanwhile no longer has the message: the answer is dropped (it is still ours, so it never
  // shows in the main chat).
  patchTab(to.tab, t => ({ ...t, msgs: t.msgs.map(m => (m.id === to.msg ? { ...m, a: text || '(empty answer)' } : m)) }))
  return true
}
