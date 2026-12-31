// A chat that has read phone data. Text the agent read (an SMS, a calendar note) can tell it to leak the rows: a remote
// image whose address carries them loads with no tap, and a link or a card's open_url sends them with one. So in such a
// chat, what the agent writes can't fetch anything from the network until the user taps, and can't open an address
// until the user has seen it in full. This holds in every access mode, Full access included. Other chats are unchanged.
//
// "Tainted" = the chat's items hold a phone_data tool call, whatever its outcome (allowed, denied, failed). It is derived
// from the items, so it survives a reload or a resume (the history brings the tool items back) and nothing is stored.
import { createContext, useContext, useLayoutEffect } from 'react'
import { openExternal } from './bridge'
import { confirmDialog } from './dialog'
import { lineageOf } from './lineage'
import { resolveChat } from './subagents'
import { getState, subscribe, useStore, type AppState, type ChatItem } from './store'

/** True inside an assistant message of a chat that has read phone data (set by Markdown). */
export const GuardCtx = createContext(false)

const TOOL = 'phone_data'

/** A tool item for phone_data, also when it was called through Hermes's Tool Search bridge (`tool_call`). */
export function isPhoneDataCall(it: ChatItem): boolean {
  // A subagent counts only when its own events named the tool (gateway.ts sets `phoneData`); one that never did is left alone.
  if (it.kind === 'subagent') return it.phoneData === true
  if (it.kind !== 'tool') return false
  if (it.name === TOOL) return true
  if (it.name !== 'tool_call') return false
  return bridgedNames(it.args).includes(TOOL)
}

/** The tool names a `tool_call` runs, read as the pinned Hermes reads them (normalize_tool_call_entries): `calls` as a list,
 *  one object or a JSON string of either; with no `calls`, a top-level `name`; each name with the spaces around it trimmed. */
export function bridgedNames(args: unknown): string[] {
  const a = args && typeof args === 'object' ? (args as { calls?: unknown; name?: unknown }) : {}
  let calls: unknown = a.calls
  if (calls == null) calls = [{ name: a.name }]
  if (typeof calls === 'string') {
    try {
      calls = JSON.parse(calls)
    } catch {
      return []
    }
  }
  const list = Array.isArray(calls) ? calls : calls && typeof calls === 'object' ? [calls] : []
  return list.map(c => (c && typeof c === 'object' ? String((c as { name?: unknown }).name ?? '').trim() : '')).filter(Boolean)
}

const memo = new WeakMap<readonly ChatItem[], boolean>()

/** Do these items hold a phone_data call? Cached per array (the store replaces the array on every change), so a long chat
 *  is scanned once per change and a tainted one stops at the first hit. */
export function isTaintedItems(items: readonly ChatItem[] | null | undefined): boolean {
  if (!items || !items.length) return false
  let v = memo.get(items)
  if (v === undefined) {
    v = items.some(isPhoneDataCall)
    memo.set(items, v)
  }
  return v
}

/** The items on screen: a preview of the chat being opened, else the active chat's. */
const shownItems = (s: AppState): readonly ChatItem[] | null =>
  s.opening && s.preview?.storedId === s.opening ? s.preview.items : s.active?.items ?? null

type SessionLineageRow = { id?: unknown; resolved_id?: unknown; parent_session_id?: unknown; _lineage_ids?: unknown }

/** Extra lineage ids already present in `s.sessions` for `id` (available immediately before `session.resume` lands). */
function sessionRowLineage(s: AppState, id: string): string[] {
  const out: string[] = []
  for (const raw of s.sessions) {
    const r = raw as SessionLineageRow
    if (r.id !== id && r.resolved_id !== id) continue
    if (typeof r.id === 'string' && r.id) out.push(r.id)
    if (typeof r.resolved_id === 'string' && r.resolved_id) out.push(r.resolved_id)
    if (typeof r.parent_session_id === 'string' && r.parent_session_id) out.push(r.parent_session_id)
    if (Array.isArray(r._lineage_ids)) {
      for (const x of r._lineage_ids.slice(0, 24)) if (typeof x === 'string' && x) out.push(x)
    }
  }
  return out
}

/** The chat ids of what is on screen: the preview's stored id, or the active chat's stored and live ids, and every other id the
 *  page knows for the same chat (lineage.ts: the segments before a context compression, earlier live ids). A chat that read in an
 *  earlier segment has no phone_data item in the tip segment and a new live id after a restart, so its own two ids know nothing. */
const shownIds = (s: AppState): string[] => {
  const own = s.opening && s.preview?.storedId === s.opening ? [s.opening] : s.active ? [s.active.storedId, s.active.runtimeId] : s.opening ? [s.opening] : []
  const expanded = own.flatMap(id => {
    const to = resolveChat(id)
    const rowIds = sessionRowLineage(s, id)
    return [id, to, ...rowIds, ...lineageOf(id), ...lineageOf(to), ...rowIds.flatMap(r => lineageOf(r))]
  })
  return [...new Set(expanded.filter(Boolean))]
}

/** Switching to another chat or drawing a cached preview before `session.resume` confirms its full items and lineage:
 *  fail closed until the live session lands so a 60-item preview or switch race can never leak remote loads. */
const isUnverifiedSwitch = (s: AppState): boolean =>
  Boolean(s.opening && (s.preview?.storedId === s.opening || s.active?.storedId !== s.opening))

// The app's own record (PhoneDataChats.java): the items can't tell when the phone_data call is older than the 60 cached items
// of a preview, outside the tip segment Hermes resumes, or in a subagent whose parent this is. The shell answers at once.
// A yes is kept for good (a chat never becomes unread); a no is cached only briefly within a render burst and cleared on
// chat switches / lineage changes so a freshly recorded read is never missed.
const known = new Set<string>()
const unknown = new Map<string, number>()
const RECHECK_MS = 50

/** Drop cached negative native-taint answers (e.g. on chat switch or new compression lineage). */
export function clearUnknownTaintCache(ids?: readonly string[]): void {
  if (!ids) {
    unknown.clear()
    return
  }
  for (const id of ids) {
    if (!id) continue
    unknown.delete(id)
    for (const rel of lineageOf(id)) unknown.delete(rel)
  }
}

/** Did a phone_data read request for this chat id ever reach the app? Fails closed: a bridge call that throws means yes. Without
 *  a shell (a browser run) the answer is no. With a shell that lacks the method (it ships with the page, so this is a broken
 *  install) it is `strict`: yes for a document or a chat whose items can't be judged, no for a chat the page can see. */
export function nativeTainted(id: string | null | undefined, strict = false, fresh = false): boolean {
  if (!id) return false
  if (known.has(id)) return true
  const b = remoteBridge()
  if (!b) return false
  const t = Date.now()
  if (!fresh) {
    const last = unknown.get(id)
    if (last !== undefined && t - last < RECHECK_MS) return false
  }
  let yes = false
  try {
    if (typeof b.phoneDataTainted !== 'function') return strict
    yes = b.phoneDataTainted(id) === true
  } catch {
    return true // the record could not answer: closed (not remembered, asked again next time)
  }
  if (yes) {
    known.add(id)
    unknown.delete(id)
  } else {
    if (unknown.size > 200) unknown.clear()
    unknown.set(id, t)
  }
  return yes
}

export type ReadState = 'read' | 'clear' | 'unknown'

/** For a decision that must not fail open: has any of these chat ids read phone data? Asks the app's record now, with nothing
 *  remembered (a yes is kept: 'read' is final), and follows each id's lineage. 'unknown' when a shell is there and its record
 *  can't answer. Without a shell (a browser) there is no record: 'clear'. */
export function idsReadState(ids: readonly (string | null | undefined)[]): ReadState {
  const b = remoteBridge()
  if (!b) return 'clear'
  if (typeof b.phoneDataTainted !== 'function') return 'unknown'
  let unsure = false
  for (const id of new Set(ids.flatMap(i => (i ? [i, ...lineageOf(i)] : [])))) {
    try {
      const yes = b.phoneDataTainted(id) as unknown
      if (yes === true) {
        known.add(id)
        return 'read'
      }
      if (yes !== false) unsure = true
    } catch {
      unsure = true
    }
  }
  return unsure ? 'unknown' : 'clear'
}

/** The same for a chat: its items first (without a shell only they can tell), then the app's record about every id it has had. */
export function chatReadState(chat: { storedId: string; runtimeId: string; items: readonly ChatItem[] }): ReadState {
  if (isTaintedItems(chat.items)) return 'read'
  return idsReadState([chat.storedId, chat.runtimeId])
}

const taintedState = (s: AppState): boolean =>
  isUnverifiedSwitch(s) || isTaintedItems(shownItems(s)) || shownIds(s).some(id => nativeTainted(id))

export const useTainted = (): boolean => useStore(taintedState)

// ── a saved document drawn out of its chat (the Gallery, Files) ──
// The chat on screen says nothing about the document: the agent may have saved a page holding the rows from a chat that read,
// and the user opens it from the Gallery with another chat (or none) on screen. So such a document is judged by ITS chat:
// every id of that chat (its own and the page's lineage for it). A document whose chat is unknown (an old saved copy, a file
// from the phone) counts as tainted once the app has recorded any read at all, or when the record can't answer.
type DocBridge = { phoneDataAnyRead?: () => boolean }

/** Has the app recorded any read (or lost track of some to an overflow)? A shell that can't say, or throws: yes. No shell: no. */
function anyRead(): boolean {
  const b = remoteBridge() as (RemoteBridge & DocBridge) | undefined
  if (!b) return false
  try {
    return typeof b.phoneDataAnyRead === 'function' ? b.phoneDataAnyRead() === true : true
  } catch {
    return true
  }
}

/** Did the chat this document belongs to read phone data? `from` is that chat's stored id, or null when it is unknown. */
export function docTainted(from: string | null): boolean {
  if (!from) return anyRead() || isTaintedNow()
  const s = getState()
  if (holdsChat(s, from) && activeTainted(s)) return true
  return idsOfChat(from).some(id => nativeTainted(id, true))
}

/** Every id the page knows for this chat: its own, where a compression moved it (`resolveChat`), and the lineage of both. */
function idsOfChat(chat: string): string[] {
  const to = resolveChat(chat)
  return [...new Set([chat, to, ...lineageOf(chat), ...lineageOf(to)])]
}

/** Are `s.active`'s items this chat's? Any id it has had counts: its stored and live ids, the page's lineage of either, or where
 *  a compression moved it (`resolveChat`): after one, the chat list names the new id while `active.storedId` keeps the old. */
function holdsChat(s: AppState, chat: string): boolean {
  const a = s.active
  if (!a || !chat) return false
  const ids = new Set([a.storedId, a.runtimeId, ...lineageOf(a.storedId), ...lineageOf(a.runtimeId)])
  return ids.has(chat) || ids.has(resolveChat(chat)) || resolveChat(a.storedId) === resolveChat(chat)
}

/** The active chat itself, whatever is drawn (while another chat opens the screen shows that one's preview): its items, and
 *  the app's record for its stored and live ids and their lineage. */
function activeTainted(s: AppState): boolean {
  const a = s.active
  if (!a) return false
  return isTaintedItems(a.items) || [a.storedId, a.runtimeId, ...lineageOf(a.storedId), ...lineageOf(a.runtimeId)].some(id => nativeTainted(id))
}

/** Did this chat read phone data, for something shown on top of it (a sub-agent's sheet)? The chat on screen (none opening) is
 *  judged as every chat the page can see: its own items and ids, and every id of the chat asked about, asked the same way, so
 *  it differs from `docTainted` only for a shell whose record can't answer (a chat whose items the page sees counts as clean
 *  there). Any other chat, or while another one opens, is judged as a document (`docTainted`). */
export function chatTainted(chat: string): boolean {
  const s = getState()
  if (s.opening || !holdsChat(s, chat)) return docTainted(chat)
  return activeTainted(s) || idsOfChat(chat).some(id => nativeTainted(id))
}

let heldDocs = 0

/** Is this document held back (no HTML run, remote media behind a tap, addresses checked)? `from` undefined means the document
 *  is drawn inside its own chat (the chat on screen decides, as everywhere else); a string is its chat; null is unknown. While a
 *  held document is on screen the shell's request filter is on, whatever chat is open. */
export function useDocHeld(from: string | null | undefined): boolean {
  const held = useStore(() => (from === undefined ? false : docTainted(from)))
  useLayoutEffect(() => {
    if (!held) return
    heldDocs++
    reportRemoteBlock()
    return () => {
      heldDocs--
      reportRemoteBlock()
    }
  }, [held])
  return held
}
export const isTaintedNow = (): boolean => taintedState(getState())

/** Would this address be fetched by the page (an image, video, audio or frame source)? Local files and attachments are not. */
export const isRemoteUrl = (s: string): boolean => /^(?:https?:|[\\/]{2})/i.test(plainUrl(s))

/** An address as a browser reads it: whitespace and control characters are dropped (`ht\ttps:evil` is `https:evil`). */
// eslint-disable-next-line no-control-regex
const plainUrl = (s: string): string => s.replace(/[\s\u0000-\u001f\u007f]/g, '')

export interface Address {
  host: string
  full: string
  query: string
}

/** The parts of an address the user needs to judge it: the host, the whole text, and the query on its own. */
export function addressOf(raw: string): Address {
  const full = raw.trim()
  try {
    const u = new URL(full.startsWith('//') ? `https:${full}` : full)
    return { host: u.host || u.protocol, full, query: u.search }
  } catch {
    const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(full)
    const q = full.indexOf('?')
    return { host: m ? m[1] : full.slice(0, 40), full, query: q >= 0 ? full.slice(q).split('#')[0] : '' }
  }
}

const SHOWN = 1500
const cut = (s: string) => (s.length > SHOWN ? `${s.slice(0, SHOWN)}…` : s)

/** Open an address from the agent's text. In a chat that has read phone data it first shows the address in full and opens
 *  only on confirmation; elsewhere it opens at once, as before. Never uses the browser's confirm(). */
export async function openChecked(url: string, guarded: boolean): Promise<void> {
  if (!guarded) return openExternal(url)
  const a = addressOf(url)
  const list = [`Site: ${a.host}`, `Address: ${cut(a.full)}`]
  if (a.query) list.push(`Data in the address: ${cut(a.query)}`)
  const ok = await confirmDialog({
    title: 'Open this address?',
    message: 'This chat has read data from your phone. An address can carry that data out. Open it only if you expect this site.',
    list,
    icon: 'link',
    confirmLabel: 'Open',
    cancelLabel: 'Cancel'
  })
  if (ok) openExternal(url)
}

/** Same, for an address the page itself would fetch when the user plays or loads it (a video frame). */
export async function confirmAddress(url: string, guarded: boolean, title = 'Load this address?'): Promise<boolean> {
  if (!guarded) return true
  const a = addressOf(url)
  const list = [`Site: ${a.host}`, `Address: ${cut(a.full)}`]
  if (a.query) list.push(`Data in the address: ${cut(a.query)}`)
  return confirmDialog({
    title,
    message: 'This chat has read data from your phone. An address can carry that data out.',
    list,
    icon: 'link',
    confirmLabel: 'Load',
    cancelLabel: 'Cancel'
  })
}

/** A string literal's text as the card reads it: \\t \\n \\r are whitespace, \\uXXXX and \\xXX their character, any other \\c is c. */
const unescapeLiteral = (s: string): string =>
  s.replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(.))/g, (_a, u?: string, x?: string, c?: string) =>
    u || x ? String.fromCharCode(parseInt((u || x) as string, 16)) : 'tnr'.includes(c as string) ? ' ' : (c as string)
  )

/** A card's source (openui-lang) with every remote address in a string emptied, so the chat library's image components
 *  (Image, ImageBlock, ImageGallery, ImageText and any other that draws `<img src>` from a prop) have nothing to fetch. The
 *  address of a button's `@OpenUrl(...)` stays: it opens only through the address dialog. Returns the same text when nothing
 *  was removed. */
export function dropRemoteStrings(code: string): string {
  return code.replace(/(@OpenUrl\(\s*)?("(?:\\.|[^"\\\n])*")/g, (all, open: string | undefined, str: string) =>
    open || !/^(?:(?:https?|ftp):|[\\/]{2})/i.test(plainUrl(unescapeLiteral(str.slice(1, -1)))) ? all : `${open ?? ''}""`
  )
}

/** True inside a chat that has read phone data: the Markdown context when there is one (the chat's text, reasoning, /btw), else the
 *  chat on screen itself (tool cards, notices, the canvas and other places with no Markdown around). */
export function useGuard(): boolean {
  const ctx = useContext(GuardCtx)
  const tainted = useTainted()
  return ctx || tainted
}

// ── the shell's side: the one place that really refuses (RemoteGuard.java) ──
// While the chat on screen is tainted the shell answers every request the page makes to the internet with an empty 403 (all
// kinds: images, media, scripts, styles, frames, fonts, fetch), whatever the page renders. The guards above are what the
// user sees; this is what holds when one of them is missed. The shell starts each page load BLOCKED until this reports.

type RemoteBridge = { phoneDataTainted?: (id: string) => boolean; remoteBlock?: (on: boolean) => void; remoteAllowOnce?: (url: string) => void }
const remoteBridge = () => window.HermesAndroid as unknown as RemoteBridge | undefined

let lastReport = ''
let lastChatKey = ''

function sendRemoteBlock(on: boolean): void {
  try {
    remoteBridge()?.remoteBlock?.(on)
  } catch {
    // no shell, or an older one: the page's own guards still hold
  }
}

/** Engage remote-hold BEFORE switching to another chat so there is zero untainted->tainted async window while
 *  React renders a cached preview or `session.resume` fetches the full transcript and lineage. */
export function engageRemoteHoldForSwitch(storedId: string): void {
  unknown.clear()
  const key = `${storedId}|true`
  if (key === lastReport) return
  lastChatKey = storedId
  lastReport = key
  sendRemoteBlock(true)
}

/** Re-evaluate remote-block state immediately (e.g. after session.list adds compression parent lineage). */
export function recheckRemoteBlock(): void {
  unknown.clear()
  lastReport = ''
  reportRemoteBlock()
}

/** Test helper: reset taint caches and remoteBlock report deduplication. */
export function resetTaintForTest(): void {
  known.clear()
  unknown.clear()
  lastReport = ''
  lastChatKey = ''
}

/** Tell the shell whether the chat on screen has read phone data. On every change of chat or of the answer, and once at
 *  start (a reload): a new page load starts blocked in the shell and is only opened by this. */
function reportRemoteBlock(): void {
  const s = getState()
  const chatKey = s.opening || s.active?.runtimeId || ''
  if (chatKey !== lastChatKey) {
    lastChatKey = chatKey
    unknown.clear()
  }
  const tainted = isTaintedNow() || heldDocs > 0
  const key = `${chatKey}|${tainted}`
  if (key === lastReport) return
  lastReport = key
  sendRemoteBlock(tainted)
}

/** Start reporting (main.tsx). It subscribes to the store, so the moment the first phone_data item appears the shell is
 *  told, before the reply that follows it is drawn. */
export function startRemoteBlock(): void {
  reportRemoteBlock()
  subscribe(reportRemoteBlock)
}

/** The user tapped "Tap to load" for exactly this address: the shell lets that one request through, once, for 60 s. */
export function allowRemoteOnce(url: string): void {
  try {
    const t = url.trim()
    remoteBridge()?.remoteAllowOnce?.(new URL(t.startsWith('//') ? `https:${t}` : t).href)
  } catch {
    // not an address: nothing to allow
  }
}
