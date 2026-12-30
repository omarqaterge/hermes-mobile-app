import { useSyncExternalStore } from 'react'
import type {
  GoalSnapshot,
  ProfileRow,
  SessionListRow,
  SessionLiveInfo,
  TranscriptMessage,
  Usage
} from '@hermes/shared/gateway-contract.generated'
import type { ConnectionState } from '@hermes/shared/json-rpc-gateway'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import { cachedChat } from './chatcache'
import { initialTextScale } from './textscale'
import type { ScrubMark } from './scrub'

export interface ActivityItem {
  session: string
  text: string
  short?: string
  profile?: string
  review?: boolean
  ts: number
}

/** A request that is open in some chat (the plugin's `GET /activity`, `waiting`). */
export interface WaitingItem {
  session: string
  kind: string
  who?: string
  profile?: string
  since: number
  until: number
  /** How many requests of this kind are open in the chat, and when the newest began. */
  open?: number
  last?: number
}

export type ToolStatus = 'generating' | 'running' | 'done' | 'error'

export type ChatItem =
  | { kind: 'user'; id: string; text: string; images?: string[]; imageUrls?: string[]; imagePaths?: string[]; files?: string[]; /** the `@file:` refs sent for `files` (same order; '' when unknown), so Edit/Retry can send them again */ fileRefs?: string[]; rowId?: number; /** ms */ at?: number; /** Client-local: appeared live while the user was in the chat; never triggers New Messages. */ seen?: boolean }
  | {
      kind: 'assistant'
      id: string
      text: string
      reasoning: string
      streaming: boolean
      error?: string
      warning?: string
      /** Turn stats shown beside the actions, e.g. "~41 tok/s · ctx 2%". */
      meta?: string
      rowId?: number
      /** ms */
      at?: number
      /** Client-local: appeared live while the user was in the chat; never triggers New Messages. */
      seen?: boolean
      /** Client-local: arrived over the live socket while the app was away. */
      whileAway?: boolean
      /** Client-local: arrived via reconnect event replay (stamped when processed, not when written). */
      replayed?: boolean
    }
  | {
      kind: 'tool'
      id: string
      name: string
      context?: string
      args?: Record<string, unknown> | null
      status: ToolStatus
      duration?: number | null
      summary?: string | null
      resultText?: string | null
      inlineDiff?: string | null
      risk?: string
    }
  | { kind: 'notice'; id: string; text: string; level: 'info' | 'warn' | 'error'; rowId?: number }
  | {
      kind: 'subagent'
      id: string
      goal: string
      status: string
      detail?: string
      summary?: string | null
      tools: number
      /** The sub-agent's key in subagents.ts, and what its group needs after a reload. All optional: older cached chats have none. */
      agent?: string
      parent?: string
      depth?: number
      model?: string
      child?: string
      /** ms */
      started?: number
      secs?: number
      /** One of its own tool events named phone_data: the chat counts as having read phone data (phone-data-taint.ts). */
      phoneData?: boolean
    }

export interface Todo {
  id?: string
  content?: string
  status?: string
}

/** Something queued for the next message: a photo (held by Hermes until the turn is sent) or a file
 * staged in the chat's workspace (sent as its @file: reference in the message text). */
export interface Attachment {
  kind: 'image' | 'file'
  name: string
  /** Hermes's path for it: image.detach needs it to drop a queued photo. */
  path?: string
  /** file.attach's reference text (e.g. "@file:…"), put in front of the message. */
  ref?: string
  /** Local thumbnail (object URL) for photos. */
  preview?: string
}

export interface ActiveSession {
  runtimeId: string
  storedId: string
  profile: string
  title: string
  info: SessionLiveInfo
  items: ChatItem[]
  running: boolean
  status: string // live "thinking.delta" spinner text
  usage: Usage | null
  /** Context window fill, from provider usage or Hermes's local estimate (context_breakdown). */
  ctx: Ctx | null
  /** Live generation speed of the running turn (tokens/s), null before the stream starts. */
  tps: number | null
  todos: Todo[]
  openAssistantId: string | null
  attachments: Attachment[] // queued for the next prompt
  /** When the running turn started (ms since epoch), null while idle. Drives the status line's elapsed time. */
  turnStart: number | null
  /** The chat's goal (Hermes's /goal), null when none or the backend can't say. */
  goal: GoalSnapshot | null
  /** Auto access (the composer's Auto button): with info.yolo, the plugin still blocks Hermes's dangerous-command list. */
  autoAccess?: boolean
  /** True when Hermes holds older pages before `items` (GET /api/sessions/{id}/messages pagination). */
  historyHasMore?: boolean
  /** Next reverse `offset` for fetching the previous `order=latest` page from Hermes, or null when exhausted. */
  historyOffset?: number | null
  /** True while `loadEarlierMessages()` is fetching an older page from Hermes. */
  loadingEarlier?: boolean
  /** Inline retry error text shown in the top sentinel if the last dynamic history fetch failed. */
  earlierError?: string | null
  /** Full-chat user-message index from the plugin's `GET /user-marks` so the scrubber spans unloaded earlier pages. */
  scrubMarks?: ScrubMark[]
  /** Monotonic revision bumped on structural item/session changes, NOT on pure streaming text/reasoning deltas. */
  structureRev?: number
}

export interface Ctx {
  used: number
  max: number
  percent: number
}

export type Sheet = null | 'model' | 'commands' | 'session-actions' | 'chat-menu' | 'draft-menu' | 'status' | 'rollback' | 'context' | 'subagent'

export type Screen = null | 'search' | 'skills' | 'memory' | 'cron' | 'library' | 'settings' | 'bots' | 'setup' | 'welcome'

export interface Toast {
  id: number
  text: string
  level: 'info' | 'warn' | 'error'
  /** One button on the toast (the "New chat" after a change that applies to new chats only, newchats.ts). */
  action?: { label: string; run: () => void }
}

export interface AppState {
  conn: ConnectionState
  connDetail: string
  profile: string
  profiles: ProfileRow[]
  sessions: SessionListRow[]
  sessionsLoading: boolean
  active: ActiveSession | null
  /** Stored id of a chat being (re)opened: the UI shows a loading state instead of an empty new chat. */
  opening: string | null
  /** A chat's last-seen items, drawn while `opening` waits for Hermes (chatcache.ts). Read-only: no actions. */
  preview: { storedId: string; title: string; items: ChatItem[] } | null
  requests: ServerRequest[]
  drawer: boolean
  sheet: Sheet
  screen: Screen
  /** Profile a Settings screen opens scoped to (from a bot's page); null = the current one. */
  screenProfile: string | null
  toasts: Toast[]
  textScale: number
  health: import('./health').Health | null
  /** What Hermes is doing right now on the phone (plugin /activity), incl. background self-review. */
  activity: ActivityItem[]
  /** Chats with an open request, from the same answer (needsyou.ts). */
  waiting: WaitingItem[]
  /** The chat just opened from Needs you: its request goes first (needsyou.ts `currentRequest`). */
  needTarget: string | null
  /** The profile's default model, shown in the header before a chat exists. */
  defaultModel: string
  /** …and its reasoning level (config agent.reasoning_effort, or the model's own override). */
  defaultEffort: string
  /** Chats with messages you haven't opened yet (unread.ts). */
  unread: string[]
  /** A message-search hit to scroll to once its chat is open (jump.ts). */
  jump: import('./jump').Jump | null
  /** In-chat search (header ⋮ → Search): the text typed and which match (0 = newest) is current; null = off. */
  find: { q: string; i: number } | null
  /** A message typed while Hermes was offline, sent on reconnect (gateway.ts outbox). chat null = a new chat.
   *  `atts`/`runtime`: what was attached when it was queued (and where), for a page that reloaded meanwhile. */
  /** The app Hermes drives on a hidden display (bgapp.ts); null = none. */
  bg: import('./bgapp').BgState | null
  queued: { chat: string | null; text: string; atts?: Attachment[]; runtime?: string } | null
}

const savedProfile = (() => {
  try {
    return localStorage.getItem('hm.profile') || 'default'
  } catch {
    return 'default'
  }
})()

const savedScale = initialTextScale() // the person's size, else the phone's font size (textscale.ts)

const lastOpen = (() => {
  try {
    const v = JSON.parse(localStorage.getItem('hm.lastSession') || 'null') as { id: string; profile: string } | null
    return v && v.profile === savedProfile ? v.id : null
  } catch {
    return null
  }
})()

let state: AppState = {
  conn: 'idle',
  connDetail: '',
  profile: savedProfile,
  profiles: [],
  sessions: [],
  sessionsLoading: false,
  active: null,
  opening: lastOpen,
  preview: lastOpen ? cachedChat(savedProfile, lastOpen) : null,
  requests: [],
  unread: [],
  jump: null,
  find: null,
  bg: null,
  queued: (() => {
    try {
      return JSON.parse(localStorage.getItem('hm.outbox.v1') || 'null')
    } catch {
      return null
    }
  })(),
  drawer: false,
  sheet: null,
  screen: null,
  screenProfile: null,
  toasts: [],
  textScale: savedScale,
  health: null,
  activity: [],
  waiting: [],
  needTarget: null,
  defaultModel: "",
  defaultEffort: ""
}

const listeners = new Set<() => void>()

/** Run `fn` on every state change (outside React). Returns an unsubscribe function. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getState(): AppState {
  return state
}

let structureRevSeq = 0
let inDeltaActiveUpdate = false

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const next = typeof patch === 'function' ? patch(state) : patch
  let changed = false
  for (const k of Object.keys(next) as (keyof AppState)[]) {
    if (!Object.is(state[k], next[k])) {
      changed = true
      break
    }
  }
  if (!changed) return
  let resolved = next
  if ('active' in next && next.active && !inDeltaActiveUpdate) {
    const prev = state.active
    const na = next.active
    const structural =
      !prev ||
      na.storedId !== prev.storedId ||
      na.runtimeId !== prev.runtimeId ||
      na.items !== prev.items ||
      na.structureRev === undefined
    if (structural) {
      resolved = { ...next, active: { ...na, structureRev: ++structureRevSeq } }
    }
  }
  state = { ...state, ...resolved }
  listeners.forEach(l => l())
}

export function updateActive(
  fn: (a: ActiveSession) => Partial<ActiveSession> | null | undefined,
  opts?: { deltaOnly?: boolean }
): void {
  const a = state.active
  if (!a) return
  const patch = fn(a)
  if (!patch) return
  let changed = false
  for (const k of Object.keys(patch) as (keyof ActiveSession)[]) {
    if (!Object.is(a[k], patch[k])) {
      changed = true
      break
    }
  }
  if (!changed) return
  if (opts?.deltaOnly) {
    inDeltaActiveUpdate = true
    try {
      setState({ active: { ...a, ...patch } })
    } finally {
      inDeltaActiveUpdate = false
    }
    return
  }
  setState({ active: { ...a, ...patch } })
}

export function useStore<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(
    cb => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => select(state)
  )
}

let toastSeq = 0
export function toast(text: string, level: Toast['level'] = 'info', ttl = 3500, action?: Toast['action']): void {
  if (state.toasts.some(t => t.text === text)) return // the same message is already on screen: don't stack copies
  const id = ++toastSeq
  setState(s => ({ toasts: [...s.toasts.slice(-2), { id, text, level, ...(action ? { action } : {}) }] }))
  setTimeout(() => setState(s => ({ toasts: s.toasts.filter(t => t.id !== id) })), ttl)
}

let itemSeq = 0
export const newId = (p: string) => `${p}-${Date.now().toString(36)}-${++itemSeq}`

function storedInlineDiff(meta: unknown): string | undefined {
  let v = meta
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return undefined
    }
  }
  const trm = (v as { tool_result_metadata?: unknown } | null)?.tool_result_metadata
  const diff = (trm as { inline_diff?: unknown } | null)?.inline_diff
  return typeof diff === 'string' && diff.trim() ? diff : undefined
}

/** A stored user message carries its attachments as text: `@file:<path>` refs in front (and Hermes's
 *  "--- Attached Context ---" block after the message), `@image:<path>` lines (each with a "[screenshot]"
 *  marker). Split them off so a resumed chat shows chips, like a message sent in this session. */
export function splitAttachments(text: string): { text: string; images: string[]; files: string[]; fileRefs: string[] } {
  const base = (p: string) => p.trim().split('/').pop() || p.trim()
  let t = text
  const ctx = t.indexOf('\n--- Attached Context ---')
  if (ctx >= 0) t = t.slice(0, ctx)
  const files: string[] = []
  const fileRefs: string[] = []
  const lead = t.match(/^(?:@file:\S+\s*)+/)
  if (lead) {
    for (const m of lead[0].matchAll(/@file:(\S+)/g)) {
      files.push(base(m[1]))
      fileRefs.push(m[0])
    }
    t = t.slice(lead[0].length)
  }
  const images: string[] = []
  t = t.replace(/^@image:(.+)$(?:\n\[screenshot\])?/gm, (_, p: string) => {
    images.push(base(p))
    return ''
  })
  return { text: t.replace(/\n{3,}/g, '\n\n').trim(), images, files, fileRefs }
}

/** Stored transcript → chat items (user / assistant+reasoning / tool rows). */
export function hydrate(messages: TranscriptMessage[]): ChatItem[] {
  const out: ChatItem[] = []
  // Hermes' resume of a chat that is still answering appends the previous turn's tail again (same row ids and
  // tool call ids) after the live turn's rows. A stored row can't legitimately appear twice: skip repeats.
  const seen = new Set<string>()
  for (const m of messages) {
    if (m.display_kind === 'hidden') continue
    const key = m.role === 'tool' ? (typeof m.tool_call_id === 'string' && m.tool_call_id ? `t:${m.tool_call_id}` : '') : typeof m.row_id === 'number' ? `r:${m.row_id}` : ''
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    const text = typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : ''
    // Seconds on the wire (ms tolerated).
    const at = typeof m.timestamp === 'number' && m.timestamp > 0 ? (m.timestamp > 1e12 ? m.timestamp : m.timestamp * 1000) : undefined
    if (m.role === 'user') {
      const u = splitAttachments(text)
      if (u.text || u.images.length || u.files.length)
        out.push({
          kind: 'user',
          id: newId('u'),
          text: u.text,
          images: u.images.length ? u.images : undefined,
          imagePaths: u.images.length ? [...text.matchAll(/^@image:(.+)$/gm)].map(m => m[1].trim()) : undefined,
          files: u.files.length ? u.files : undefined,
          fileRefs: u.fileRefs.length ? u.fileRefs : undefined,
          rowId: typeof m.row_id === 'number' ? m.row_id : undefined,
          at
        })
    } else if (m.role === 'assistant') {
      const reasoning = (typeof m.reasoning === 'string' && m.reasoning) || ''
      if (text.trim() || reasoning.trim())
        out.push({ kind: 'assistant', id: newId('a'), text, reasoning, streaming: false, rowId: typeof m.row_id === 'number' ? m.row_id : undefined, at })
    } else if (m.role === 'tool') {
      out.push({
        kind: 'tool',
        id: (m.tool_call_id as string) || newId('t'),
        name: m.name || 'tool',
        context: typeof m.context === 'string' ? m.context : undefined,
        args: m.args ?? null,
        status: 'done',
        // The gateway stores the edit preview with the result; resumed transcripts carry it here.
        inlineDiff: storedInlineDiff(m.display_metadata)
      })
    } else if (m.role === 'system' && text.trim()) {
      out.push({ kind: 'notice', id: newId('n'), text, level: 'info', rowId: typeof m.row_id === 'number' ? m.row_id : undefined })
    }
  }
  return out
}

/** A reloaded transcript (`fresh`) shows something the screen (`shown`) lacks: a tool call, a message or reply text.
 * Otherwise the screen is kept on a reconnect, with its local notices, tool timings and live reply. */
export function addsToScreen(fresh: ChatItem[], shown: ChatItem[]): boolean {
  const tools = new Set(shown.filter(i => i.kind === 'tool').map(i => i.id))
  if (fresh.some(i => i.kind === 'tool' && !tools.has(i.id))) return true
  const count = (items: ChatItem[], kind: ChatItem['kind']) => items.filter(i => i.kind === kind).length
  if (count(fresh, 'user') > count(shown, 'user')) return true
  const text = (items: ChatItem[]) => items.reduce((n, i) => n + (i.kind === 'assistant' ? i.text.trim().length : 0), 0)
  return text(fresh) > text(shown)
}

/** Close the open full screen: every page goes back to the chat. */
export function closeScreen(): void {
  setState({ screen: null })
}
