import { btwDone, openBtw } from './btw'
import { bootMark } from './boot'
import { isAppAway, onAppAway } from './motion'
import { appendStreamTail, clearStreamTail, getStreamTail, setStreamTps, takeStreamTail } from './stream-tail'
import { noteThoughtStart } from './turnfold'
import { PANEL_VALUES_TTL_MS } from './panelvalues'
import { fmtDuration } from './text'
import { markSeen, noteSessions, touchSession } from './unread'
import { onChatSent } from './chatsnapshot'
import { isAway, latestItemAt, markVisit, noteAway, noteBack } from './visit'
import { rememberPrompt } from './recent'
import { clearQueue, isPaused, queuedFor, restoreFirst, setPaused, takeFirst } from './queue'
import { api } from './api'
import { scheduleSettingsMirror } from './settings-sync'
import { noteCloseReason, noteConn, noteConnFail, noteRpc, noteWsClose } from './diaglog'
import { flushDiagToPlugin } from './diagnostics-prefs'
import { approvalNeedsConfirm, confirmAllow, forgetApprovalConfirm } from './approval-lock'
import { lineageOf, noteLineage, noteListRow } from './lineage'
import { detachedRefusal, detachedWork, hermesCommand, hermesSlash, lockSafeCommand, loosensApprovals, yoloOffArg } from './slashwords'
import { confirmChatAccess, confirmLooseApprovals } from './access-confirm'
import { accessUnsureOff, autoRestoreOffNotice, currentApprovalsMode, doneOffToast, readProfileConfig, recheckApprovalsMode, setApprovalsStartupWait } from './approvals-mode'
import { mintPhoneDataGrant, phoneDataTextOf, phoneDataView, setPhoneDataFullAccess } from './phone-data-request'
import { forgetCheckpoints } from './checkpoints'
import { quietStatus } from './quietstatus'
import { noteTurnEnd, queueGoesOn, takeTurnEnd, turnOver, turnSent, turnStarted, type TurnEnd } from './turn'
import { cachedChat, forgetChat, rememberChat, saveChatToDisk } from './chatcache'
import { canvasCallStarted, canvasToolDone, canvasWritingDone, canvasWritingStarted } from './canvas'
import { applyDraftRead, autoReadFor, liveBridge, setDraftRead, speak } from './voice'
import { JsonRpcGatewayClient, type GatewayEvent } from '@hermes/shared/json-rpc-gateway'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import type {
  CommandsCatalogResult,
  MessageCompletePayload,
  SessionControlReadResult,
  SessionControlUpdatePayload,
  PromptSubmitResult,
  ProfilesListResult,
  SessionCompressResult,
  SessionCreateResult,
  SessionListResult,
  SessionListRow,
  SessionResumeResult,
  SubagentEventPayload,
  ToolCompletePayload,
  ToolStartPayload,
  TranscriptMessage,
  Usage
} from '@hermes/shared/gateway-contract.generated'
import { BEAT_MS, DEADLINE_MS, beatDecision, retryBanner, retryDelayMs, retryHermesSteps } from './conn'
import { createAgentBuilds } from './agentbuild'
import { askUnlock, lockView } from './lockview'
import type { SubagentInterruptResult, SubagentListResult, SubagentSteerResult, SubagentTailResult } from '@hermes/shared/gateway-contract.generated'
import { findSubAgentByChild, forgetChat as forgetNestedChat, getSubAgent, isLive, itemChanged, itemFields, keyOfEvent, loadStored, moveChat, nestedOf, noteEvent, noteItems, noteOpenedSubAgent, noteRoster, onNestedChange, resolveChat, storedParentChain, subAgentsOf, subSheetChat, withSubItems, type SubAgent } from './subagents'
import { noteArrived } from './waiting'
import { chatReadState, clearUnknownTaintCache, engageRemoteHoldForSwitch, idsReadState, isTaintedItems, recheckRemoteBlock } from './phone-data-taint'
import { onChatOpen, runChatOpen } from './chatopen'
import { viewSettled } from './chatview'
import { HISTORY_PAGE_SIZE, MAX_SCRUB_PAGE_SIZE, MAX_SCRUB_PAGES, mergePrependedItems, mergeReconnectTail, messagesEndpoint, parseHistoryPage, scrubPageSize, type HistoryPageResponse, type ParsedHistoryPage } from './history-paging'
import { parseUserMarksResponse, type ScrubMark } from './scrub'
import { applyInflight, finalTailForTurn } from './inflight'
import { t } from './i18n'
import { ctxFromStatText, stripCtxStat } from './ctxring'
import { appInBackground, cancelNotification, chatSeen, lastTokenTimedOut, notify, setLastChat, startHermes, watchHermes, wsUrl } from './bridge'
import {
  type ActiveSession,
  type Attachment,
  type ChatItem,
  type Ctx,
  getState,
  hydrate,
  newId,
  setState,
  subscribe,
  toast,
  type Todo,
  updateActive
} from './store'

// The client's own heartbeat is off (interval 0): see "liveness" below.
export const client = new JsonRpcGatewayClient({
  requestTimeoutMs: 120_000,
  heartbeatIntervalMs: 0,
  onSocketClose: event => {
    noteWsClose(event.code)
    return false
  }
})

const SERVER_REQUESTS = new Set(['approval', 'clarify', 'secret', 'sudo', 'otp', 'connection.request'])

// ── connection lifecycle ────────────────────────────────────

let attempt = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let started = false
let readySeen = false // Hermes answered while a connect was under way: if that one fails, the next goes at once

declare global {
  interface Window {
    __hmHermesReady?: () => void
  }
}

// On a phone Hermes answered session.list / session.resume in 30–70 ms alone but in ~1.2 s when the app's other
// start-up requests (status, commands, skills, model, config, plugin routes) reached the dashboard with them: they
// share one Python. Those wait for this: the connection's start-up chat open (or none to open), 3 s at most.
let chatOpened: Promise<void> = Promise.resolve()
let openChatDone = (): void => {}
/** Resolves once this connection's start-up chat is open (or there is none to open), or after 3 s. */
export const afterChatOpens = (): Promise<void> => chatOpened
setApprovalsStartupWait(afterChatOpens)

let aliveAt = Date.now()
let lastBeat = Date.now()
let beatTimer: ReturnType<typeof setInterval> | null = null

client.onState(conn => {
  setState({ conn })
  noteConn(conn)
  if (conn === 'open') {
    flushDiagToPlugin()
    bootMark('socket')
    aliveAt = Date.now()
    attempt = 0
    readySeen = false
    setState({ connDetail: '' })
  }
  syncBeat()
  if ((conn === 'closed' || conn === 'error') && started) scheduleReconnect()
})

function scheduleReconnect(): void {
  if (reconnectTimer) return
  const delay = retryDelayMs(attempt, readySeen)
  readySeen = false
  attempt++
  const steps = retryHermesSteps(attempt)
  setState({ connDetail: retryBanner(attempt) })
  if (steps.watch) watchHermes() // once per outage; these steps stay as the fallback
  if (steps.start) startHermes()
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void connect()
  }, delay)
}

// The shell saw Hermes's dashboard answer (bridge watchHermes): don't wait for the next backoff step. attempt stays as
// it is, so a dashboard that answers while the socket keeps failing falls back to the backoff instead of looping here.
window.__hmHermesReady = () => {
  if (!started || getState().conn === 'open') return
  if (!reconnectTimer) {
    readySeen = true
    return
  }
  clearTimeout(reconnectTimer)
  reconnectTimer = null
  void connect()
}

let connectInFlight: Promise<void> | null = null

export async function connect(): Promise<void> {
  if (getState().conn === 'open') return
  if (connectInFlight) return connectInFlight
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const run = (async () => {
    if (!started && getState().sessions.length === 0) {
      const cached = cachedSessions(getState().profile)
      if (cached.length) setState({ sessions: cached })
    }
    started = true
    chatOpened = new Promise(resolve => {
      openChatDone = resolve
      setTimeout(resolve, 3000)
    })
    const url = await wsUrl()
    if (!url) {
      noteConnFail(lastTokenTimedOut() ? 'token_timeout' : 'no_token')
      setState({ conn: 'error', connDetail: 'Hermux is not running yet' })
      scheduleReconnect()
      return
    }
    for (const w of warm.splice(0)) chatClosed(w.runtimeId) // runtimes of the old socket: Hermes reaps those itself once it sees the socket gone
    try {
      await client.connect(url)
      await afterConnect()
    } catch (err) {
      noteConnFail(err)
      setState({ connDetail: err instanceof Error ? err.message : String(err) })
      scheduleReconnect()
    }
  })()
  connectInFlight = run
  try {
    await run
  } finally {
    if (connectInFlight === run) connectInFlight = null
  }
}

/** Connects now; the promise settles when this try has ended (connected, or failed and the next one scheduled). */
export function reconnectNow(start = true): Promise<void> {
  attempt = 0
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = null
  if (start) startHermes()
  return connect()
}

/** A notification answer woke the page from the background. The socket may be dead by now: timers are
 *  frozen while the app sleeps, and the client's heartbeat drops the socket on its first late tick, taking
 *  an in-flight send with it ("Send failed: WebSocket closed"). True when a ping gets through. */
export async function connectionAlive(): Promise<boolean> {
  if (getState().conn !== 'open') return false
  try {
    await rpc('gateway.ping', {}, 5000)
    return true
  } catch {
    return false
  }
}

// ── liveness ────────────────────────────────────────────────
// The client's built-in heartbeat dropped the socket after 45 s without an inbound frame, judged by a timer. While
// the app is hidden Chromium freezes the page (~1 min in), so on return the first late tick saw a minute of
// "silence" and closed a healthy socket: "offline", a reconnect, and a reload of the chat mid-turn. This one gives
// the socket a fresh window after a frozen gap, and pings as soon as the page is shown again.
client.onAny(() => {
  aliveAt = Date.now()
})

function stopBeat(): void {
  if (beatTimer) {
    clearInterval(beatTimer)
    beatTimer = null
  }
}

function syncBeat(): void {
  if (getState().conn !== 'open' || document.visibilityState !== 'visible' || isAppAway()) {
    stopBeat()
    return
  }
  if (beatTimer) return
  lastBeat = Date.now()
  beatTimer = setInterval(() => {
    const now = Date.now()
    const beat = beatDecision(now, lastBeat, aliveAt)
    lastBeat = now
    if (getState().conn !== 'open' || document.visibilityState !== 'visible' || isAppAway()) {
      stopBeat()
      return
    }
    if (beat === 'fresh-window') aliveAt = now
    else if (beat === 'dead') {
      noteCloseReason('heartbeat')
      client.invalidate('WebSocket heartbeat timed out')
      return
    }
    rpc('gateway.ping', {}, DEADLINE_MS).then(
      () => (aliveAt = Date.now()),
      () => {}
    )
  }, BEAT_MS)
}

/** Back in front: a socket that died while the page was frozen is replaced now, not after the deadline. */
async function checkSocket(): Promise<void> {
  if (getState().conn !== 'open') return
  try {
    await rpc('gateway.ping', {}, 10_000)
  } catch {
    if (getState().conn === 'open') {
      noteCloseReason('ping_failed')
      client.invalidate('WebSocket closed')
    }
  }
}

/** Keep a message for `chat` in the outbox and reconnect; afterConnect's flushOutbox sends it. */
export function queueAndReconnect(chat: string, text: string, opts?: { atts?: Attachment[]; runtime?: string }): void {
  const s = getState()
  const a = s.active && s.active.storedId === chat ? s.active : null
  const prev = s.queued && s.queued.chat === chat ? s.queued : null
  const atts = (opts?.atts ?? (a?.attachments.length ? a.attachments : prev?.atts) ?? []).map(({ preview: _p, ...x }) => x)
  const runtime = opts?.runtime ?? (a?.runtimeId || prev?.runtime)
  saveOutbox({ chat, text, ...(atts.length ? { atts } : {}), ...(runtime ? { runtime } : {}) })
  reconnectNow(false)
}

async function afterConnect(): Promise<void> {
  void loadSessions()
  void afterChatOpens().then(() => loadDefaultModel())
  // profiles.list walks every profile's skill tree (~2.5 s on a phone) and slowed the chat's own resume and
  // session.list when sent alongside them; only the drawer's profile switcher needs it, so it goes last.
  let profilesAsked = false
  const askProfiles = () => {
    if (profilesAsked) return
    profilesAsked = true
    clearTimeout(profilesTimer)
    void loadProfiles()
  }
  const profilesTimer = setTimeout(askProfiles, 3000)
  setTimeout(() => void import('./hermes-update').then(m => m.checkHermes()), 5000) // is this Hermes the build the app was made for?
  const a = getState().active
  const last = a?.storedId || rememberedSession()
  const seq0 = openSeq
  if (last) {
    // Re-attach to the session we were showing (the backend may have restarted,
    // or Android killed the app while it was in the background).
    try {
      await resumeSession(last, { keepItemsIfSame: true, auto: true })
    } catch (err) {
      const gone = /not found|no such|unknown session|does not exist/i.test(errText(err))
      // Forget the chat only when Hermes says it is gone. A timeout right after start-up must not
      // drop you on an empty home screen: try once more shortly.
      if (!a && gone) rememberSession(null)
      setState({ opening: null })
      const cur = getState().active
      if (gone && a && cur?.runtimeId === a.runtimeId && openSeq === seq0 && !cur.items.some(i => i.kind === 'user')) {
        await recreateDraft(cur).catch(e => toast(`Couldn't reopen the new chat: ${errText(e)}`, 'error', 6000))
      } else if (!gone) {
        setTimeout(() => {
          if (getState().conn === 'open' && !getState().active && openSeq === seq0) void resumeSession(last, { keepItemsIfSame: true, auto: true }).catch(() => {})
        }, 4000)
      }
    }
  } else setState({ opening: null })
  openChatDone()
  askProfiles()
  void flushOutbox()
}

// ── outbox: one message typed while Hermes was offline ──
function saveOutbox(q: AppStateQueued): void {
  setState({ queued: q })
  try {
    if (q) localStorage.setItem('hm.outbox.v1', JSON.stringify(q))
    else localStorage.removeItem('hm.outbox.v1')
  } catch {
    /* ignore */
  }
}
type AppStateQueued = { chat: string | null; text: string; atts?: Attachment[]; runtime?: string } | null

/** Offline: keep the message for the chat it was typed in and send it once connected. What is attached
 * goes with it (kept in the composer too; the copy here is for a page that reloads before it is sent). */
export function queueMessage(text: string): void {
  const s = getState()
  const atts = (s.active?.attachments ?? []).map(({ preview: _p, ...x }) => x)
  saveOutbox({ chat: s.active?.storedId || s.opening || null, text, ...(atts.length ? { atts, runtime: s.active?.runtimeId } : {}) })
}

/** Take the queued message back (✕ on its chip): it returns to the composer. */
export function unqueueMessage(): string {
  const q = getState().queued
  saveOutbox(null)
  return q?.text || ''
}

/** Send the outbox message once connected (called after every connect; exported for tests). */
export async function flushOutbox(): Promise<void> {
  const q = getState().queued
  if (!q || getState().conn !== 'open') return
  saveOutbox(null)
  try {
    if (q.chat && getState().active?.storedId !== q.chat) await resumeSession(q.chat)
    if (!q.chat && getState().active) startDraft()
    // The page reloaded since it was queued: the composer lost what was attached, the outbox kept it.
    const a = getState().active
    if (q.atts?.length && a && a.storedId === q.chat && !a.attachments.length) {
      const atts = await carryAttachments(q.atts, q.runtime, a.runtimeId)
      updateActive(x => (x.runtimeId === a.runtimeId ? { attachments: atts } : null))
    }
    // A failed send does not throw (sendPrompt shows its own "Send failed" notice): only toast "Sent" when it went out.
    if (await sendPrompt(q.text)) toast('Sent the message you queued')
    else composerPrefill.set(q.text)
  } catch (err) {
    composerPrefill.set(q.text)
    toast(`Couldn't send the queued message: ${errText(err)}`, 'error', 6000)
  }
}

/** Tapped a Hermes notification: show that chat (now, or right after connecting). */
/** `draft`: an answer typed into a notification that couldn't be delivered goes into the composer. */
export function openSessionFromNotification(storedId: string, draft?: string): void {
  rememberSession(storedId)
  setState({ screen: null, sheet: null, drawer: false })
  const fill = () => draft && composerPrefill.set(draft)
  if (getState().conn === 'open') void resumeSession(storedId).then(fill, e => toast(errText(e), 'error'))
  else setTimeout(fill, 300)
}

function rememberedSession(): string | null {
  try {
    const raw = localStorage.getItem('hm.lastSession')
    const v = raw ? (JSON.parse(raw) as { id: string; profile: string }) : null
    return v && v.profile === getState().profile ? v.id : null
  } catch {
    return null
  }
}

function rememberSession(id: string | null): void {
  try {
    if (id) localStorage.setItem('hm.lastSession', JSON.stringify({ id, profile: getState().profile }))
    else localStorage.removeItem('hm.lastSession')
  } catch {
    /* ignore */
  }
}

// ── requests ────────────────────────────────────────────────

export function rpc<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  if (method === 'session.close') chatClosed(String(params.session_id || ''))
  const profile = getState().profile
  const at = Date.now()
  const answer = client.request<T>(method, { profile, ...params }, timeoutMs)
  void Promise.resolve(answer).then(
    () => noteRpc(method, Date.now() - at),
    e => noteRpc(method, Date.now() - at, e)
  )
  return answer
}

export async function loadProfiles(): Promise<void> {
  try {
    const r = await rpc<ProfilesListResult>('profiles.list')
    setState({ profiles: r.profiles ?? [] })
  } catch {
    /* non-fatal */
  }
}

let sessionsTimer: ReturnType<typeof setTimeout> | null = null
/** How many chats the drawer asks for; "Show more" raises it (session.list has a limit but no paging). */
const SESSIONS_PAGE = 80
let sessionLimit = SESSIONS_PAGE
/** True when the last session.list filled its page (survives optimistic archive/delete removals until refreshed). */
let sessionsPageFull = false
/** True when local sessions lack an unarchived row until the next session.list completes. */
let sessionsListStale = false
/** The last list filled the whole page, so older chats may exist. */
export const moreSessionsMayExist = (): boolean => sessionsPageFull || getState().sessions.length >= sessionLimit
export function loadMoreSessions(): Promise<void> {
  sessionLimit += 100
  return loadSessions(true)
}
export function loadSessionsSoon(): void {
  if (sessionsTimer) return
  sessionsTimer = setTimeout(() => {
    sessionsTimer = null
    void loadSessions()
  }, 800)
}

const SESSIONS_CACHE = (p: string) => `hm.sessions.v1.${p}`
let sessionsSeq = 0
const sessionsCacheMem = new Map<string, { raw: string | null; rows: SessionListRow[] }>()
const pendingSessionsCache = new Map<string, SessionListRow[]>()
let sessionsCacheTimer: ReturnType<typeof setTimeout> | null = null

/** The last chat list we saw, so the drawer isn't empty while Hermes is (re)starting. */
export function cachedSessions(profile: string): SessionListRow[] {
  try {
    const raw = localStorage.getItem(SESSIONS_CACHE(profile))
    const hit = sessionsCacheMem.get(profile)
    if (hit && hit.raw === raw) return hit.rows
    const v = JSON.parse(raw || '[]')
    const rows = Array.isArray(v) ? v : []
    sessionsCacheMem.set(profile, { raw, rows })
    return rows
  } catch {
    return []
  }
}

function writeSessionsCache(profile: string, rows: SessionListRow[]): void {
  pendingSessionsCache.delete(profile)
  const sliced = rows.slice(0, SESSIONS_PAGE)
  try {
    const raw = JSON.stringify(sliced)
    const hit = sessionsCacheMem.get(profile)
    if (hit && hit.raw === raw) {
      sessionsCacheMem.set(profile, { raw, rows: sliced })
      return
    }
    localStorage.setItem(SESSIONS_CACHE(profile), raw)
    sessionsCacheMem.set(profile, { raw, rows: sliced })
  } catch {
    /* ignore */
  }
}

export function flushSessionsCache(): void {
  if (sessionsCacheTimer) {
    clearTimeout(sessionsCacheTimer)
    sessionsCacheTimer = null
  }
  if (!pendingSessionsCache.size) return
  const entries = [...pendingSessionsCache.entries()]
  pendingSessionsCache.clear()
  for (const [profile, rows] of entries) writeSessionsCache(profile, rows)
}

function scheduleSessionsCacheWrite(profile: string, rows: SessionListRow[]): void {
  pendingSessionsCache.set(profile, rows)
  if (sessionsCacheTimer) return
  sessionsCacheTimer = setTimeout(flushSessionsCache, 150)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushSessionsCache)
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSessionsCache()
  })
}

type SessionRowExt = SessionListRow & {
  last_active?: unknown
  parent_session_id?: unknown
  model?: unknown
  archived?: unknown
  hidden?: unknown
}

function sameSessionRows(a: SessionListRow[], b: SessionListRow[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as SessionRowExt
    const y = b[i] as SessionRowExt
    if (
      x.id !== y.id ||
      x.resolved_id !== y.resolved_id ||
      x.title !== y.title ||
      x.preview !== y.preview ||
      x.started_at !== y.started_at ||
      x.last_active !== y.last_active ||
      x.message_count !== y.message_count ||
      x.source !== y.source ||
      x.parent_session_id !== y.parent_session_id ||
      x.model !== y.model ||
      x.archived !== y.archived ||
      x.hidden !== y.hidden
    ) {
      return false
    }
  }
  return true
}

function removeFromSessionsCache(profile: string, storedId: string): void {
  const prev = cachedSessions(profile)
  const next = prev.filter(x => x.id !== storedId)
  if (next.length !== prev.length) writeSessionsCache(profile, next)
}

/** What new chats start with (model + reasoning level), for the header before a chat exists. Also updates `approvals.mode` from the same config read. */
export async function loadDefaultModel(fresh = false): Promise<void> {
  const profile = getState().profile
  try {
    const [info, cfg] = await Promise.all([
      api<{ model?: string }>('GET', '/api/model/info'),
      readProfileConfig(profile, { force: fresh })
    ])
    const model = info?.model || ''
    const ag = (cfg as { agent?: { reasoning_effort?: string; reasoning_overrides?: Record<string, string> } } | null)?.agent
    // A per-model override (agent.reasoning_overrides) beats the general default.
    const effort = (model && ag?.reasoning_overrides?.[model]) || ag?.reasoning_effort || ''
    // No config (offline, or the read failed): keep the last reasoning level instead of clearing it.
    setState({ defaultModel: model || getState().defaultModel, defaultEffort: cfg ? effort : getState().defaultEffort })
  } catch {
    /* keep the last one */
  }
}

export async function loadSessions(showLoading = false): Promise<void> {
  const seq = ++sessionsSeq
  const profile = getState().profile
  if (showLoading || getState().sessions.length === 0) setState({ sessionsLoading: true })
  try {
    const r = await rpc<SessionListResult>('session.list', { limit: sessionLimit, profile })
    // Discard stale responses overtaken by a delete, archive, rename, profile switch or newer load.
    if (seq !== sessionsSeq || getState().profile !== profile) return
    bootMark('sessions')
    const rows = r.sessions ?? []
    sessionsPageFull = rows.length >= sessionLimit
    sessionsListStale = false
    const unchanged = sameSessionRows(getState().sessions, rows)
    for (const row of rows) noteListRow(row) // the chat's other ids, for the phone-data record (lineage.ts)
    const curActive = getState().active
    const matchedRow = curActive && !curActive.title ? rows.find(x => x.id === curActive.storedId || x.resolved_id === curActive.storedId) : null
    if (!unchanged) {
      setState({
        sessions: rows,
        sessionsLoading: false,
        ...(matchedRow?.title && curActive ? { active: { ...curActive, title: matchedRow.title } } : {})
      })
      noteSessions(rows)
      scheduleSessionsCacheWrite(profile, rows)
    } else {
      if (getState().sessionsLoading || (matchedRow?.title && curActive)) {
        setState({
          sessionsLoading: false,
          ...(matchedRow?.title && curActive ? { active: { ...curActive, title: matchedRow.title } } : {})
        })
      }
      noteSessions(rows)
    }
    recheckRemoteBlock()
  } catch {
    /* keep old list */
  } finally {
    if (seq === sessionsSeq && getState().sessionsLoading) setState({ sessionsLoading: false })
  }
}

const sameChat = (a: string | null | undefined, b: string | null | undefined): boolean =>
  Boolean(a && b && (a === b || resolveChat(a) === resolveChat(b)))

/** Close the sub-agent sheet whenever navigation changes the chat on screen away from the sheet's chat. */
function closeSubSheetIf(stayFor?: string | null): { sheet?: null } {
  if (getState().sheet !== 'subagent') return {}
  return sameChat(stayFor, subSheetChat()) ? {} : { sheet: null }
}

export async function switchProfile(profile: string): Promise<void> {
  if (profile === getState().profile) return
  openSeq++
  sessionsSeq++
  const prev = getState().active
  const prevWaiting = prev ? getState().waiting.some(w => sameChat(w.session, prev.storedId)) : false
  const prevStreaming = prev ? Boolean(prev.openAssistantId) || prev.items.some(i => i.kind === 'assistant' && i.streaming) : false
  keepPreview(prev)
  for (const w of warm.splice(0)) closeLater(w.runtimeId, 0, w.storedId, w.profile)
  invalidateArchivedCache()
  try {
    localStorage.setItem('hm.profile', profile)
  } catch {
    /* ignore */
  }
  scheduleSettingsMirror()
  sessionLimit = SESSIONS_PAGE
  sessionsPageFull = false
  sessionsListStale = false
  setState({ profile, active: null, opening: null, sessions: cachedSessions(profile), sessionsLoading: false, drawer: false, defaultModel: '', ...closeSubSheetIf() })
  void loadSessions()
  void loadDefaultModel(true)
  if (prev && !stillWorking(prev) && !prevStreaming && !prevWaiting) {
    closeLater(prev.runtimeId, 300, prev.storedId, prev.profile)
  }
}

// Chats you just left stay live in Hermes for a while: switching back is then Hermes's instant "already live"
// path, and closing one is not on the way of opening the next. session.close runs on Hermes's WebSocket read
// loop (not its worker pool) and finalizes the chat there (memory commit, end hooks, up to 5 s waiting for
// a background review), so while it runs every later request waits. It used to be awaited BEFORE each
// session.resume, which made opening a chat right after a reply take seconds.
const WARM = 2
const warm: Array<{ storedId: string; runtimeId: string; profile: string }> = []
const closingLater = new Map<string, { storedId: string; profile: string; timer: ReturnType<typeof setTimeout> }>()

function closeLater(runtimeId: string, ms = 3000, storedId = '', profile = getState().profile): void {
  const prev = closingLater.get(runtimeId)
  if (prev) clearTimeout(prev.timer)
  const timer = setTimeout(() => {
    closingLater.delete(runtimeId)
    // Reopened meanwhile (Hermes handed the same live session back) or still kept for running work: keep it.
    if (followed(runtimeId)) return
    void rpc('session.close', { session_id: runtimeId, profile }).catch(() => {})
  }, ms)
  closingLater.set(runtimeId, { storedId, profile, timer })
}

/** Is this live session still followed: on screen, warm or kept? */
const followed = (runtimeId: string): boolean =>
  getState().active?.runtimeId === runtimeId || warm.some(w => w.runtimeId === runtimeId) || kept.some(k => k.runtimeId === runtimeId)

/** `prev` is no longer on screen: keep it warm (an idle one) and close the oldest warm chats. */
/** Closing a chat stops what it started, so one whose reply has ended counts as working while its sub-agents run. */
const stillWorking = (a: ActiveSession): boolean => a.running || nestedOf(a.storedId).live > 0

function retire(prev: ActiveSession | null): void {
  if (!prev) return
  if (stillWorking(prev)) return keepWhileWorking(prev) // stays open: it finishes and notifies, then becomes a warm one
  warmUp(prev)
}

function warmUp(prev: { storedId: string; runtimeId: string; profile: string }): void {
  if (getState().active?.runtimeId === prev.runtimeId) return
  const i = warm.findIndex(w => w.storedId === prev.storedId && w.profile === prev.profile)
  if (i >= 0) warm.splice(i, 1)
  warm.unshift({ storedId: prev.storedId, runtimeId: prev.runtimeId, profile: prev.profile })
  for (const w of warm.splice(WARM)) closeLater(w.runtimeId, 3000, w.storedId, w.profile)
}

/** This chat leaves the warm and kept ones (it opens, is deleted or replaced). */
function unwarm(storedId: string, profile?: string): void {
  for (let i = warm.length - 1; i >= 0; i--) {
    if ((!profile || warm[i].profile === profile) && sameChat(warm[i].storedId, storedId)) warm.splice(i, 1)
  }
  for (let i = kept.length - 1; i >= 0; i--) {
    if ((!profile || kept[i].profile === profile) && sameChat(kept[i].storedId, storedId)) kept.splice(i, 1)
  }
}

// Chats left while they worked (their reply, or sub-agents after it). They are not closed then, since closing stops what
// they started; once that has ended they join the warm ones and are closed in turn like any other.
const KEPT_MAX = 50
const kept: Array<{ storedId: string; runtimeId: string; profile: string; running: boolean }> = []

function keepWhileWorking(a: ActiveSession): void {
  if (kept.some(k => k.runtimeId === a.runtimeId)) return
  kept.push({ storedId: a.storedId, runtimeId: a.runtimeId, profile: a.profile, running: a.running })
  if (kept.length > KEPT_MAX) kept.shift() // stays open as it was, no longer followed
}

/** Kept chats whose work has ended become warm ones. */
function releaseKept(): void {
  for (const k of [...kept]) {
    if (k.running || nestedOf(k.storedId).live > 0) continue
    kept.splice(kept.indexOf(k), 1)
    warmUp(k)
  }
}
onNestedChange(() => releaseKept())

function keepPreview(a: ActiveSession | null): void {
  if (a) rememberChat(a.profile, a.storedId, a.title, a.items)
}

function baseActive(
  r: SessionCreateResult | SessionResumeResult,
  storedId: string,
  page?: ParsedHistoryPage | null,
  scrubMarks?: ScrubMark[] | null
): ActiveSession {
  const resumed = r as SessionResumeResult
  const running = Boolean(resumed.running ?? r.info?.running)
  const items = hydrate(page ? page.messages : (r.messages ?? []))
  const openAssistantId = running ? applyInflight(items, resumed.inflight, { historyHasMore: Boolean(page?.hasMore) }) : null
  return {
    runtimeId: r.session_id,
    storedId: r.stored_session_id || storedId,
    profile: getState().profile,
    title: r.info?.title || '',
    info: r.info ?? {},
    items,
    running,
    status: '',
    usage: r.info?.usage ?? null,
    ctx: null,
    tps: null,
    todos: (resumed.todo_state?.todos as Todo[] | undefined) ?? [],
    openAssistantId,
    attachments: [],
    // Hermes reports the start in epoch seconds; an older build doesn't, so count from now.
    turnStart: running ? (resumed.turn_started_at ? resumed.turn_started_at * 1000 : Date.now()) : null,
    goal: null,
    historyHasMore: page ? page.hasMore : false,
    historyOffset: page ? page.nextOffset : null,
    loadingEarlier: false,
    earlierError: null,
    scrubMarks: page?.hasMore && scrubMarks?.length ? scrubMarks : undefined
  }
}

const USER_MARKS_API = '/api/plugins/hermes-mobile/user-marks'

function fetchUserMarksSafe(storedId: string, profile: string): Promise<ScrubMark[] | null> {
  return api<unknown>(
    'GET',
    `${USER_MARKS_API}?session=${encodeURIComponent(storedId)}&profile=${encodeURIComponent(profile)}`,
    undefined,
    { profile: false }
  )
    .then(parseUserMarksResponse)
    .catch(() => null)
}

async function fetchHistoryPage(
  storedId: string,
  profile: string,
  offset = 0,
  pageSize = HISTORY_PAGE_SIZE
): Promise<ParsedHistoryPage> {
  const res = await api<HistoryPageResponse>(
    'GET',
    `${messagesEndpoint(storedId, offset, pageSize)}&profile=${encodeURIComponent(profile)}`,
    undefined,
    { profile: false }
  )
  const parsed = parseHistoryPage(res, offset, pageSize)
  if (!parsed) throw new Error('Invalid history page response')
  return parsed
}

function fetchLatestPageSafe(storedId: string, profile: string): Promise<ParsedHistoryPage | null> {
  return fetchHistoryPage(storedId, profile, 0).catch(() => null)
}

interface ResumeHistoryResult {
  r: SessionResumeResult
  page: ParsedHistoryPage | null
  scrubMarks: ScrubMark[] | null
  scrubMarksPromise: Promise<ScrubMark[] | null> | null
}

/** Resume a session using `omit_messages: true` + the latest REST `/messages` page, falling back seamlessly
 *  to full `session.resume` messages on older Hermes builds or if `/messages` fails. Also prefetches the
 *  lightweight full-chat user-message index (`GET /user-marks`) in parallel without ever blocking chat open. */
async function resumeWithHistory(
  storedId: string,
  profile: string,
  timeoutMs: number
): Promise<ResumeHistoryResult> {
  const knownCount = getState().sessions.find(s => s.id === storedId)?.message_count
  const shouldPrefetchMarks = typeof knownCount === 'number' && knownCount > HISTORY_PAGE_SIZE
  let prefetchedMarks: ScrubMark[] | null | undefined
  const prefetchedPromise = shouldPrefetchMarks
    ? fetchUserMarksSafe(storedId, profile).then(m => {
        prefetchedMarks = m
        return m
      })
    : null
  const pagePromise = fetchLatestPageSafe(storedId, profile)
  const r = await rpc<SessionResumeResult>('session.resume', { session_id: storedId, source: 'mobile', omit_messages: true }, timeoutMs)
  if (r.messages_omitted !== true) {
    return { r, page: null, scrubMarks: null, scrubMarksPromise: null }
  }
  const resolvedId = r.stored_session_id || r.resumed || storedId
  const resolvedProfile = typeof r.info?.profile === 'string' && r.info.profile ? r.info.profile : profile
  let page: ParsedHistoryPage | null = null
  if (resolvedId !== storedId || resolvedProfile !== profile) {
    page = (await fetchLatestPageSafe(resolvedId, resolvedProfile)) ?? (await pagePromise)
  } else {
    page = await pagePromise
  }
  if (page) {
    if (!page.hasMore) return { r, page, scrubMarks: null, scrubMarksPromise: null }
    if (resolvedId === storedId && resolvedProfile === profile && prefetchedPromise) {
      return {
        r,
        page,
        scrubMarks: prefetchedMarks ?? null,
        scrubMarksPromise: prefetchedMarks === undefined ? prefetchedPromise : null
      }
    }
    return { r, page, scrubMarks: null, scrubMarksPromise: fetchUserMarksSafe(resolvedId, resolvedProfile) }
  }
  // Fallback when Hermes omitted messages on resume but REST /messages failed: fetch full transcript over RPC.
  const full = await rpc<SessionResumeResult>('session.resume', { session_id: storedId, source: 'mobile' }, timeoutMs)
  return { r: full, page: null, scrubMarks: null, scrubMarksPromise: null }
}

/** Folder a chat was started in on purpose (project chats), by runtime id: an empty chat replaced for a model pick keeps it. */
const chosenCwd = new Map<string, string>()

export async function newSession(opts: { cwd?: string; model?: string; provider?: string; effort?: string } = {}): Promise<ActiveSession> {
  openSeq++ // a chat still loading must not replace this one
  const prev = getState().active
  const r = await rpc<SessionCreateResult>('session.create', {
    source: 'mobile',
    ...(opts.cwd ? { cwd: opts.cwd, cwd_explicit: true } : {}),
    // A model picked before the first message is the chat's own model from the start (as Desktop's composer does).
    ...(opts.model ? { model: opts.model, provider: opts.provider || undefined } : {}),
    ...(opts.model && opts.effort ? { reasoning_effort: opts.effort } : {})
  })
  const active = baseActive(r, r.stored_session_id)
  noteLineage([active.storedId, r.stored_session_id], active.runtimeId)
  if (opts.cwd) chosenCwd.set(active.runtimeId, opts.cwd)
  agents.trackBuild(active.runtimeId)
  keepPreview(prev)
  setState({ active, opening: null, preview: null, drawer: false, ...closeSubSheetIf(active.storedId) })
  retire(prev)
  rememberSession(active.storedId)
  applyDraftRead(active.storedId) // a read-aloud choice made on the empty screen
  runChatOpen({ chat: active, kind: 'new' }) // goal, access mode… (each feature's own step)
  return active
}

/** Bumped whenever the user navigates (new chat, open a chat, switch profile). A chat still loading checks it so it
 * can't replace the one the user went to meanwhile (the start-up resume just stops, the others go warm). */
let openSeq = 0

// Tell the Android service which chat is on screen whenever that changes, however it happened (opened, or a new chat
// created by the first message): returning to the app then counts as having seen it (sticky Done chip + badge).
let shownChat: string | null | undefined
subscribe(() => {
  const s = getState()
  const id = s.active?.storedId ?? (s.opening ? shownChat ?? null : null)
  if (id === shownChat) return
  shownChat = id
  chatSeen(id || '')
})

const watchingChat = () => document.visibilityState === 'visible' && !isAway()

// The visit mark (visit.ts): leaving a chat (another one opens, a new draft starts) counts as having seen it.
let visitedChat: string | undefined
let visitedLatestAt = 0
subscribe(() => {
  const a = getState().active
  const id = a?.storedId
  if (id === visitedChat) {
    if (a && watchingChat()) {
      const t = latestItemAt(a.items)
      if (t > visitedLatestAt) visitedLatestAt = t
    }
    return
  }
  if (visitedChat && watchingChat()) markVisit(visitedChat, Math.max(Date.now(), visitedLatestAt))
  visitedChat = id
  visitedLatestAt = a && watchingChat() ? latestItemAt(a.items) : 0
})

export function startDraft(): void {
  if (liveBridge.active) liveBridge.stop() // live mode belongs to the chat it started in
  commitDeltas()
  clearStreamTail()
  setStreamTps(null, true)
  setDraftRead(null)
  void loadDefaultModel()
  openSeq++
  const prev = getState().active
  keepPreview(prev)
  rememberSession(null)
  setState({ active: null, opening: null, preview: null, drawer: false, ...closeSubSheetIf() })
  retire(prev)
}

export async function resumeSession(storedId: string, opts: { keepItemsIfSame?: boolean; auto?: boolean } = {}): Promise<void> {
  // The automatic start-up resume doesn't count as navigation: if the user goes elsewhere meanwhile, it loses.
  const seq = opts.auto ? openSeq : ++openSeq
  if (opts.auto) bootMark('resume-start')
  const prev = getState().active
  // Opening another chat ends live mode: it would keep listening and send to the new chat.
  if (liveBridge.active && prev?.storedId !== storedId) liveBridge.stop()
  keepPreview(prev)
  // Engage remote-hold BEFORE switching state so cached previews and untainted->tainted transitions cannot leak.
  if (prev?.storedId !== storedId) engageRemoteHoldForSwitch(storedId)
  // Draw the chat as it was last seen right away; the resume below replaces it.
  const preview = prev?.storedId === storedId ? null : cachedChat(getState().profile, storedId)
  setState({ opening: storedId, preview, drawer: false, ...closeSubSheetIf(storedId) })
  // After a reconnect the client replays the events this chat missed; let them land first, or they would be applied
  // a second time on top of the reloaded transcript (duplicate tool cards and text).
  const replay = prev?.storedId === storedId ? client.sessionReplayBarrier(prev.runtimeId) : undefined
  if (replay) await replay
  const resumeProfile = getState().profile
  let r: SessionResumeResult
  let page: ParsedHistoryPage | null = null
  let scrubMarks: ScrubMark[] | null = null
  let scrubMarksPromise: Promise<ScrubMark[] | null> | null = null
  try {
    const res = await resumeWithHistory(storedId, resumeProfile, 60_000)
    r = res.r
    page = res.page
    scrubMarks = res.scrubMarks
    scrubMarksPromise = res.scrubMarksPromise
  } catch (err) {
    if (seq === openSeq) setState({ opening: null, preview: null })
    throw err
  }
  unwarm(storedId, typeof r.info?.profile === 'string' && r.info.profile ? r.info.profile : resumeProfile)
  agents.trackBuild(r.session_id) // a fresh resume builds its agent in the background too
  if (opts.auto && openSeq !== seq) {
    // The user went elsewhere while this was loading: the live session it opened goes warm (or kept), like any chat left.
    if (getState().active?.runtimeId !== r.session_id) retire(baseActive(r, storedId, page, scrubMarks))
    return
  }
  const next = baseActive(r, storedId, page, scrubMarks)
  // the id asked for, the one Hermes resumed and the stored one are the same chat; its live id joins them (lineage.ts)
  const lineageIds = [storedId, r.resumed, r.stored_session_id, r.info?.stored_session_id]
  noteLineage(lineageIds, next.runtimeId)
  clearUnknownTaintCache([...lineageIds.filter((x): x is string => typeof x === 'string' && Boolean(x)), next.runtimeId])
  next.items = applySavedStats(next.items, next.storedId)
  const subMeta = findSubAgentByChild(next.storedId) ?? findSubAgentByChild(storedId)
  const title =
    next.title ||
    getState().sessions.find(s => s.id === storedId || s.resolved_id === storedId || s.id === next.storedId)?.title ||
    (subMeta ? subMeta.goal || 'Sub-agent' : '')
  // Photos/files waiting in the composer stay with the chat across a reconnect.
  const attSrc = getState().active
  if (attSrc && attSrc.storedId === next.storedId && attSrc.attachments.length) {
    next.attachments = await carryAttachments(attSrc.attachments, attSrc.runtimeId, next.runtimeId)
  }
  // Another chat was opened while this one loaded: that one wins, this one just goes warm.
  if (seq !== openSeq) {
    retire({ ...next, title })
    return
  }
  // Flush any buffered deltas and compare against the live state (not pre-await `prev`), so events
  // delivered by replay or live streaming while `resumeWithHistory` ran are never rolled back or duplicated.
  commitDeltas()
  const cur = getState().active
  if (opts.keepItemsIfSame && cur && cur.storedId === next.storedId) {
    const merged = mergeReconnectTail(cur.items, next.items)
    if (!merged.changed) {
      next.items = cur.items
      if (prev?.running && cur.runtimeId === next.runtimeId && !cur.running && next.running) {
        next.running = false
        next.openAssistantId = null
        next.turnStart = null
        next.status = ''
      } else {
        // Keep streaming into the reply that was open before the reconnect.
        next.openAssistantId = next.running ? cur.openAssistantId : null
      }
      if (cur.historyOffset !== undefined) {
        next.historyHasMore = cur.historyHasMore
        next.historyOffset = cur.historyOffset
      }
    } else if (merged.keptEarlier) {
      next.items = merged.items
      next.historyHasMore = cur.historyHasMore
      next.historyOffset = cur.historyOffset
    }
    if (next.historyHasMore && !next.scrubMarks && cur.scrubMarks?.length) next.scrubMarks = cur.scrubMarks
  }
  if (next.openAssistantId !== cur?.openAssistantId) {
    pending = { id: '', text: '', reasoning: '' }
    clearStreamTail()
    setStreamTps(null, true)
  }
  setState({ active: { ...next, title }, opening: null, preview: null, drawer: false, ...closeSubSheetIf(next.storedId) })
  if (next.historyHasMore && scrubMarksPromise) {
    const targetStored = next.storedId
    const targetRuntime = next.runtimeId
    void scrubMarksPromise.then(marks => {
      if (!marks?.length) return
      updateActive(x =>
        x.storedId === targetStored && x.runtimeId === targetRuntime && x.historyHasMore
          ? { scrubMarks: marks }
          : null
      )
    })
  }
  void syncSubAgents()
  if (opts.auto) bootMark('chat-live')
  if (prev && !sameChat(prev.storedId, next.storedId)) retire(prev)
  else if (prev && prev.runtimeId !== next.runtimeId) chatClosed(prev.runtimeId) // the same chat, a new live session: the old one is gone
  rememberSession(next.storedId)
  markSeen(next.storedId)
  chatSeen(next.storedId)
  setLastChat(next.storedId, title)
  runChatOpen({ chat: next, kind: 'resume' }) // goal, access mode, context fill… (each feature's own step)
}

let earlierInFlight: Promise<boolean> | null = null

/** Fetch the next older page of messages from Hermes (`order=latest&offset=...`) and prepend them to the active chat.
 *  Returns true when a page was loaded, false when skipped (already loading, exhausted, switched chat, or failed). */
export async function loadEarlierMessages(): Promise<boolean> {
  const a = getState().active
  if (!a || !a.historyHasMore || typeof a.historyOffset !== 'number' || a.historyOffset <= 0 || a.loadingEarlier || earlierInFlight) return false
  const { storedId, runtimeId, profile } = a
  let offset = a.historyOffset
  const run = (async () => {
    updateActive(x =>
      x.storedId === storedId && x.runtimeId === runtimeId
        ? { loadingEarlier: true, earlierError: null }
        : null
    )
    try {
      // If many new rows arrived since the chat opened, the first offset page may overlap already-shown items;
      // step backward up to 5 pages until older items appear or history is exhausted.
      let older: ChatItem[] = []
      let nextOffset: number | null = null
      let hasMore = false
      for (let attempt = 0; attempt < 5; attempt++) {
        const page = await fetchHistoryPage(storedId, profile, offset)
        const cur = getState().active
        if (!cur || cur.storedId !== storedId || cur.runtimeId !== runtimeId || cur.profile !== profile) return false
        const hydrated = applySavedStats(hydrate(page.messages), storedId)
        older = older.length ? mergePrependedItems(hydrated, older) : hydrated
        hasMore = Boolean(page.hasMore && typeof page.nextOffset === 'number' && page.nextOffset > offset)
        nextOffset = hasMore ? page.nextOffset : null
        const preview = mergePrependedItems(older, cur.items)
        if (preview.length > cur.items.length || !hasMore || nextOffset == null) break
        offset = nextOffset
      }
      const cur = getState().active
      if (!cur || cur.storedId !== storedId || cur.runtimeId !== runtimeId || cur.profile !== profile) return false
      updateActive(x => {
        if (x.storedId !== storedId || x.runtimeId !== runtimeId) return null
        return {
          items: mergePrependedItems(older, x.items),
          historyHasMore: hasMore,
          historyOffset: nextOffset,
          loadingEarlier: false,
          earlierError: null,
          ...(!hasMore ? { scrubMarks: undefined } : {})
        }
      })
      return true
    } catch {
      const errMsg = t('chat.loadEarlierError')
      updateActive(x =>
        x.storedId === storedId && x.runtimeId === runtimeId
          ? { loadingEarlier: false, earlierError: errMsg }
          : null
      )
      toast(errMsg, 'error')
      return false
    }
  })()
  earlierInFlight = run
  try {
    return await run
  } finally {
    if (earlierInFlight === run) earlierInFlight = null
  }
}

/** Fetch any remaining unloaded older pages for `active` without changing scroll or store state, so transcript export
 *  includes the full chat on long paginated conversations. Falls back to `active.items` on error. */
export async function loadAllChatItems(active: ActiveSession): Promise<ChatItem[]> {
  if (!active.historyHasMore || typeof active.historyOffset !== 'number' || active.historyOffset <= 0) {
    return active.items
  }
  const { storedId, profile } = active
  let offset = active.historyOffset
  let older: ChatItem[] = []
  try {
    for (let attempt = 0; attempt < MAX_SCRUB_PAGES; attempt++) {
      const page = await fetchHistoryPage(storedId, profile, offset, MAX_SCRUB_PAGE_SIZE)
      const hydrated = applySavedStats(hydrate(page.messages), storedId)
      older = older.length ? mergePrependedItems(hydrated, older) : hydrated
      const hasMore = Boolean(page.hasMore && typeof page.nextOffset === 'number' && page.nextOffset > offset)
      if (!hasMore || page.nextOffset == null) break
      offset = page.nextOffset
    }
    return older.length ? mergePrependedItems(older, active.items) : active.items
  } catch {
    return active.items
  }
}

/** Load earlier history pages from Hermes until `targetRowId` is present (or history is exhausted),
 *  sizing each chunk with `fromEnd` so most scrubber jumps land in a single REST request. */
export async function loadEarlierToMark(targetRowId: number, fromEnd?: number): Promise<boolean> {
  const hasRow = (list: ChatItem[]) => list.some(it => 'rowId' in it && it.rowId === targetRowId)
  while (earlierInFlight) await earlierInFlight
  const a = getState().active
  if (!a) return false
  if (hasRow(a.items)) return true
  if (!a.historyHasMore || typeof a.historyOffset !== 'number' || a.historyOffset <= 0) return false
  const { storedId, runtimeId, profile } = a
  let offset = a.historyOffset
  const run = (async () => {
    updateActive(x =>
      x.storedId === storedId && x.runtimeId === runtimeId
        ? { loadingEarlier: true, earlierError: null }
        : null
    )
    let older: ChatItem[] = []
    let nextOffset: number | null = offset
    let hasMore = true
    try {
      for (let attempt = 0; attempt < MAX_SCRUB_PAGES; attempt++) {
        const pageSize = scrubPageSize(offset, fromEnd)
        const page = await fetchHistoryPage(storedId, profile, offset, pageSize)
        const cur = getState().active
        if (!cur || cur.storedId !== storedId || cur.runtimeId !== runtimeId || cur.profile !== profile) return false
        const hydrated = applySavedStats(hydrate(page.messages), storedId)
        older = older.length ? mergePrependedItems(hydrated, older) : hydrated
        hasMore = Boolean(page.hasMore && typeof page.nextOffset === 'number' && page.nextOffset > offset)
        nextOffset = hasMore ? page.nextOffset : null
        const preview = mergePrependedItems(older, cur.items)
        if (hasRow(preview) || !hasMore || nextOffset == null) break
        offset = nextOffset
      }
      const cur = getState().active
      if (!cur || cur.storedId !== storedId || cur.runtimeId !== runtimeId || cur.profile !== profile) return false
      updateActive(x => {
        if (x.storedId !== storedId || x.runtimeId !== runtimeId) return null
        return {
          items: mergePrependedItems(older, x.items),
          historyHasMore: hasMore,
          historyOffset: nextOffset,
          loadingEarlier: false,
          earlierError: null,
          ...(!hasMore ? { scrubMarks: undefined } : {})
        }
      })
      return true
    } catch {
      const errMsg = t('chat.loadEarlierError')
      updateActive(x =>
        x.storedId === storedId && x.runtimeId === runtimeId
          ? {
              ...(older.length ? { items: mergePrependedItems(older, x.items), historyHasMore: hasMore, historyOffset: nextOffset } : {}),
              loadingEarlier: false,
              earlierError: errMsg
            }
          : null
      )
      toast(errMsg, 'error')
      return false
    }
  })()
  earlierInFlight = run
  try {
    return await run
  } finally {
    if (earlierInFlight === run) earlierInFlight = null
  }
}

function isActiveSessionError(e: unknown): boolean {
  if (e && typeof e === 'object' && 'code' in e && (e as { code?: unknown }).code === 4023) return true
  return /cannot delete an active session|\b4023\b/i.test(errText(e))
}

async function closeDetachedLiveFor(storedId: string, profile: string, alreadyClosed: Set<string>): Promise<boolean> {
  try {
    const otherProfileRuntimes = new Set<string>()
    const active = getState().active
    if (active && active.profile !== profile) otherProfileRuntimes.add(active.runtimeId)
    for (const w of warm) if (w.profile !== profile) otherProfileRuntimes.add(w.runtimeId)
    for (const k of kept) if (k.profile !== profile) otherProfileRuntimes.add(k.runtimeId)
    for (const [rt, entry] of closingLater) if (entry.profile !== profile) otherProfileRuntimes.add(rt)

    const r = await rpc<{ sessions?: Array<{ id?: string; session_key?: string; profile?: string; profile_name?: string }> }>(
      'session.active_list',
      { profile }
    )
    const matches = (r?.sessions ?? []).filter(s => {
      if (!s.id || alreadyClosed.has(s.id) || otherProfileRuntimes.has(s.id)) return false
      const rowProfile = s.profile ?? s.profile_name
      if (rowProfile && rowProfile !== profile) return false
      return sameChat(s.session_key, storedId) || sameChat(s.id, storedId)
    })
    if (!matches.length) return false
    for (const m of matches) {
      alreadyClosed.add(m.id!)
      try {
        await rpc('session.close', { session_id: m.id!, profile })
      } catch {
        /* already closed */
      }
    }
    return true
  } catch {
    return false
  }
}

export async function deleteSession(storedId: string, targetProfile?: string): Promise<void> {
  if (!storedId) throw new Error('No chat id to delete')
  const profile = targetProfile || getState().profile
  const keep = (getState().active?.attachments ?? []).map(a => (a.path || a.ref || '').split('/').pop() || '').filter(Boolean)
  // Hermes refuses to delete a chat that still has a live session (error 4023): close every live runtime for THIS
  // profile first, including any warm chat already handed to closeLater().
  const open = getState().active
  const live = new Set<string>([
    ...(open && open.profile === profile && sameChat(open.storedId, storedId) ? [open.runtimeId] : []),
    ...warm.filter(w => w.profile === profile && sameChat(w.storedId, storedId)).map(w => w.runtimeId),
    ...kept.filter(k => k.profile === profile && sameChat(k.storedId, storedId)).map(k => k.runtimeId) // kept open for its sub-agents
  ])
  for (const [rt, entry] of closingLater) {
    if (entry.profile === profile && sameChat(entry.storedId, storedId)) {
      clearTimeout(entry.timer)
      closingLater.delete(rt)
      live.add(rt)
    }
  }
  const closed = new Set<string>()
  for (const id of live) {
    closed.add(id)
    try {
      await rpc('session.close', { session_id: id, profile })
    } catch {
      /* already closed */
    }
  }
  let res: { deleted?: unknown; ok?: unknown } | null | undefined
  try {
    res = await rpc<{ deleted?: unknown; ok?: unknown }>('session.delete', { session_id: storedId, profile })
  } catch (err) {
    // A detached live runtime (e.g. from before a reconnect or a kept overflow) may still hold the session: close it and retry once.
    if (!isActiveSessionError(err) || !(await closeDetachedLiveFor(storedId, profile, closed))) throw err
    res = await rpc<{ deleted?: unknown; ok?: unknown }>('session.delete', { session_id: storedId, profile })
  }
  if (res && typeof res === 'object' && (res.deleted === false || res.deleted === null || res.ok === false)) {
    throw new Error('Could not delete chat')
  }
  unwarm(storedId, profile)
  forgetChat(profile, storedId)
  invalidateArchivedCache(profile)
  const sameProfile = getState().profile === profile
  if (sameProfile) forgetNestedChat(storedId)
  if (sameProfile && sameChat(getState().opening, storedId)) {
    openSeq++
    setState({ opening: null })
  }
  if (getState().active?.profile === profile && sameChat(getState().active?.storedId, storedId)) {
    clearStreamTail()
    setStreamTps(null, true)
    setState({ active: null, ...closeSubSheetIf() })
    if (sameProfile) rememberSession(null)
  } else if (sameProfile) {
    if (getState().sheet === 'subagent' && sameChat(subSheetChat(), storedId)) setState({ sheet: null })
    if (sameChat(rememberedSession(), storedId)) rememberSession(null)
  }
  if (sameProfile) {
    sessionsSeq++
    const next = getState().sessions.filter(x => x.id !== storedId)
    setState({ sessions: next, sessionsLoading: false })
    writeSessionsCache(profile, next)
    loadSessionsSoon()
    clearQueue(storedId)
  } else {
    removeFromSessionsCache(profile, storedId)
  }
  // Its photos, attached files and canvas would otherwise stay on the phone forever. Keep whatever is
  // attached in the composer of another open chat: it isn't in any message yet.
  void api('POST', '/api/plugins/hermes-mobile/cleanup', { keep }).catch(() => {})
  void forgetCheckpoints(storedId)
}

export async function renameSession(title: string): Promise<void> {
  const a = getState().active
  if (!a) return
  await rpc('session.title', { session_id: a.runtimeId, title })
  updateActive(() => ({ title }))
  loadSessionsSoon()
}

/** Rename any chat (not only the open one) through the dashboard: PATCH /api/sessions/{id}. */
export async function renameStored(storedId: string, title: string): Promise<void> {
  const profile = getState().profile
  const r = await api<{ title?: string }>('PATCH', `/api/sessions/${encodeURIComponent(storedId)}`, { title, profile })
  const t = r?.title ?? title
  if (getState().profile === profile) {
    sessionsSeq++
    const next = getState().sessions.map(x => (x.id === storedId ? { ...x, title: t } : x))
    setState({ sessions: next, sessionsLoading: false })
    writeSessionsCache(profile, next)
    if (getState().active?.profile === profile && getState().active?.storedId === storedId) updateActive(() => ({ title: t }))
    loadSessionsSoon()
  }
}

export interface MessageHit {
  id: string
  title: string
  snippet: string
  role?: string
}

/** Full-text search inside chats (dashboard FTS). Snippets mark matches as >>>word<<<. */
export async function searchMessages(q: string): Promise<MessageHit[]> {
  const r = await api<{ results?: Array<{ session_id?: string; id?: string; title?: string; snippet?: string; role?: string }> }>(
    'GET',
    `/api/sessions/search?q=${encodeURIComponent(q)}&limit=25`
  )
  const seen = new Set<string>()
  const out: MessageHit[] = []
  for (const h of r.results ?? []) {
    const id = h.session_id || h.id || ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, title: h.title || '', snippet: h.snippet || '', role: h.role })
  }
  return out
}

/** Record activity right after the user sends a prompt or steer in the open chat, so its last-active time and
 *  date group update immediately without waiting for sessions.changed. Only asks for session.list when the chat
 *  is not in the current list yet (e.g. an older chat opened from search). */
function noteSentActivity(storedId: string): void {
  touchSession(storedId)
  onChatSent(storedId)
  if (!getState().sessions.some(r => r.id === storedId)) loadSessionsSoon()
}

/** Send a message (or run a slash command, or steer the running turn). Resolves `false` only when `prompt.submit` failed (the
 *  "Send failed" notice is already shown and the turn ended as `not-sent`); `true` otherwise. Other failures still throw. */
export async function sendPrompt(text: string): Promise<boolean> {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (getState().opening) throw new Error('Still opening your chat — wait a moment')
  // Over the lock screen Hermes may talk but not act on its own: a chat in Auto or Full access needs an unlock first. A slash
  // command needs one unless it only shows something (lockSafeCommand, by its exact name, in a chat with access off): an
  // unknown name, an alias, a beginning Hermes would expand, a quick command and a plugin command all wait; so does /yolo
  // with anything but off. Everything is decided before anything is sent (a new chat, the command; with no chat open, the
  // chat to be made, whose access is off there, and the profile's catalog), and again after each wait, since the phone can
  // lock meanwhile. Hermes's prompt.submit runs no slash command, so text that isn't one only talks.
  const isSlash = trimmed.startsWith('/')
  const { name, arg } = hermesSlash(trimmed) // the words runSlash judges and sends
  const yoloOff = isSlash && name.toLowerCase() === 'yolo' && yoloOffArg(arg)
  const lockedOut = (why: string) => {
    askUnlock(why)
    throw new Error(why)
  }
  /** Why this can't go on in chat `a` over the lock screen; '' when it can (or the phone isn't locked). */
  const lockWhy = (a: ActiveSession | null): string => {
    if (!lockView()) return ''
    if (!isSlash) return accessOf(a) === 'off' ? '' : 'Unlock the phone to use this chat'
    return yoloOff || (accessOf(a) === 'off' && lockSafeCommand(name, arg)) ? '' : 'Unlock the phone to run this command'
  }
  const catalogWhy = async (a: ActiveSession | null): Promise<string> =>
    lockView() && isSlash && !yoloOff && (await notBuiltIn(a, name)) ? 'Unlock the phone to run this command' : lockWhy(a)
  const before = pendingNew ? null : getState().active
  const why = lockWhy(before) || (lockView() ? await catalogWhy(before) : '')
  if (why) lockedOut(why)
  if (isSlash && (name.toLowerCase() === 'context' || name.toLowerCase() === 'ctx') && !before) {
    toast('No active chat yet — send a message first to see context.')
    return true
  }
  const judged = lockView()
  rememberPrompt(trimmed)
  const a = await targetChat()
  const after = lockWhy(a) || (lockView() && (!judged || a !== before) ? await catalogWhy(a) : '')
  if (after) lockedOut(after)
  const btw = /^\/btw(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (btw) {
    openBtw(btw[1] || '')
    return true
  }
  if (isSlash) {
    await runSlash(a, trimmed)
    return true
  }

  if (a.running) {
    // Mid-turn: steer the running turn instead of queueing a new prompt.
    await rpc('session.steer', { session_id: a.runtimeId, text: trimmed })
    noteSentActivity(a.storedId)
    pushItem({ kind: 'notice', id: newId('n'), text: `Steer: ${trimmed}`, level: 'info' })
    return true
  }

  const uid = newId('u')
  const queued = a.attachments
  const images = queued.filter(x => x.kind === 'image').map(x => x.name)
  const files = queued.filter(x => x.kind === 'file')
  // Photos are already queued inside Hermes; files travel as their @file: references in the text.
  const refs = files.map(f => f.ref).filter(Boolean)
  const body = refs.length ? `${refs.join(' ')}\n\n${trimmed}` : trimmed
  pushItem({ kind: 'user', id: uid, text: trimmed, images: images.length ? images : undefined, imageUrls: queued.some(x => x.preview) ? queued.filter(x => x.kind === 'image').map(x => x.preview || '') : undefined, imagePaths: queued.some(x => x.path) ? queued.filter(x => x.kind === 'image').map(x => x.path || '') : undefined, files: files.length ? files.map(f => f.name) : undefined, fileRefs: files.length ? files.map(f => f.ref || '') : undefined, at: Date.now(), seen: true })
  if (watchingChat()) markVisit(a.storedId, Math.max(Date.now(), latestItemAt(getState().active?.items ?? [])))
  updateActive(() => ({ ...turnSent(), attachments: [] }))
  try {
    await agents.whenSwitched(a.runtimeId) // a model picked a moment ago must apply to this turn
    const r = await rpc<PromptSubmitResult>('prompt.submit', { session_id: a.runtimeId, text: body, surface: 'mobile' })
    setUserRowId(uid, r?.user_row_id)
    noteSentActivity(a.storedId)
    return true
  } catch (err) {
    // Not sent: the attachments are still queued, so show them again.
    endTurn(a.runtimeId, 'not-sent', { attachments: queued })
    pushItem({ kind: 'notice', id: newId('n'), text: `Send failed: ${errText(err)}`, level: 'error' })
    return false
  }
}

type Dispatch = {
  type?: string | null
  output?: string | null
  target?: string | null
  message?: string | null
  notice?: string | null
  display?: string | null
  warning?: string | null
}

/** Put text into the composer (dispatch type "prefill"); the Composer listens for this. */
export const composerPrefill = { set: (_text: string) => {} }

const YOLO_KEY = 'hm.yolo.v1' // stored chat id → true (Full access) or 'auto' (Auto access); absent = asks as usual
function yoloChats(): Record<string, boolean | 'auto'> {
  try {
    const m = JSON.parse(localStorage.getItem(YOLO_KEY) || '{}')
    return m && typeof m === 'object' ? m : {}
  } catch {
    return {}
  }
}
function rememberYolo(storedId: string, mode: Access): void {
  const m = yoloChats()
  if (mode === 'full') m[storedId] = true
  else if (mode === 'auto') m[storedId] = 'auto'
  else m[storedId] = false // an explicit Off beats the default in Settings
  try {
    localStorage.setItem(YOLO_KEY, JSON.stringify(m))
  } catch {
    /* quota: the flag still holds until the chat is reopened */
  }
}

/** How much a chat may do without asking (the Auto button beside the model chip):
 *  off = Hermes asks before risky commands; auto = no prompts, but Hermes's dangerous-command list is blocked (plugin);
 *  full = no prompts at all (/yolo; Hermes's hardline floor still blocks rm -rf /, mkfs, shutdown…). */
export type Access = 'off' | 'auto' | 'full'
export function accessOf(a: ActiveSession | null | undefined): Access {
  if (!a?.info.yolo) return 'off'
  return a.autoAccess ? 'auto' : 'full'
}
/** The mode this chat should be in after a resume (Hermes b8a8be18 forgets /yolo). */
function rememberedAccess(storedId: string): Access {
  const v = yoloChats()[storedId]
  if (v === undefined) return defaultAccess() // never set for this chat: Settings → Auto: default for all chats
  return v === 'auto' ? 'auto' : v ? 'full' : 'off'
}

onChatOpen('access', ({ chat, kind }) => {
  if (kind === 'new') {
    const want = lockView() ? 'off' : defaultAccess() // Settings → Auto for all chats; over the lock screen: talking only
    if (want === 'off') return
    if (want === 'auto') updateActive(x => (x.runtimeId === chat.runtimeId ? { autoAccess: true } : null))
    void setAccess(chat, want, false).catch(() => {})
    return
  }
  // Hermes (b8a8be18) forgets a chat's YOLO when it is resumed: put it back (Auto access: the plugin's list first).
  const want = rememberedAccess(chat.storedId)
  if (want === 'auto') updateActive(x => (x.runtimeId === chat.runtimeId ? { autoAccess: true } : null))
  if (want !== 'off' && !chat.info.yolo) void setAccess(chat, want, yoloChats()[chat.storedId] !== undefined).catch(() => {})
  else if (want === 'auto')
    // Hermes still has /yolo on: without the plugin's entry the chat would be in Full access while the screen says Auto.
    void setPluginAuto(chat.storedId, true).then(
      () => clearAccessNotice(chat),
      () =>
        setAccess(chat, 'off', false).then(() => accessNotice(chat, autoRestoreOffNotice(lockView() ? null : currentApprovalsMode(chat.profile))), () => {})
    )
  else if ((want === 'off' && !chat.info.yolo) || (want === 'full' && chat.info.yolo)) clearAccessNotice(chat)
})

const DEFAULT_ACCESS_KEY = 'hm.defaultAccess.v1'
/** Settings → "Auto for all chats": what a chat starts in when you haven't set Auto for it yourself (Auto access for new users). */
export function defaultAccess(): Access {
  try {
    const v = localStorage.getItem(DEFAULT_ACCESS_KEY)
    return v === 'off' || v === 'auto' || v === 'full' ? v : 'auto'
  } catch {
    return 'auto'
  }
}
export function setDefaultAccess(v: Access): void {
  try {
    localStorage.setItem(DEFAULT_ACCESS_KEY, v)
  } catch {
    /* quota: the choice is lost on restart */
  }
}

const AUTO_API = '/api/plugins/hermes-mobile/auto'
async function setPluginAuto(storedId: string, on: boolean): Promise<void> {
  await api('PUT', AUTO_API, { session: storedId, mode: on ? 'auto' : '' }, { profile: false })
}

async function yoloRpc(a: ActiveSession, on: boolean): Promise<boolean> {
  const r = await rpc<{ value?: string | boolean }>('config.set', { session_id: a.runtimeId, key: 'yolo', value: on ? '1' : '0' })
  return r?.value === '1' || r?.value === true
}

/** Switch a chat's access. Ordered so the chat is never in Full access by accident: Auto writes the plugin's
 *  block list BEFORE /yolo goes on, and leaving Auto turns /yolo off (or keeps it for Full) before the entry goes.
 *  One chat's switches run one at a time, and the newest request wins: one still waiting is dropped and one running
 *  Auto access stops before turning /yolo on, so a /yolo typed while the chat's start-up switch runs applies right after it. */
export function setAccess(a: ActiveSession, mode: Access, remember = true): Promise<Access> {
  let q = accessRuns.get(a.runtimeId)
  if (!q) accessRuns.set(a.runtimeId, (q = { tail: Promise.resolve(), gen: 0, latest: Promise.resolve('off') }))
  const run = q
  const gen = ++run.gen
  const stale = () => run.gen !== gen
  const work = run.tail.catch(() => {}).then(() => (stale() ? SUPERSEDED : setAccessNow(a, mode, remember, stale)))
  run.tail = work
  void work.catch(() => {}).then(() => {
    if (!stale()) accessRuns.delete(a.runtimeId)
  })
  // A dropped request answers with what the newer one did (never awaited by the queue itself, so no deadlock).
  const result: Promise<Access> = work.then(r => (r === SUPERSEDED ? run.latest : r))
  run.latest = result
  return result
}
const SUPERSEDED = Symbol('superseded')
/** Per chat (runtime id): the queue's tail, the newest request's number and its result. */
const accessRuns = new Map<string, { tail: Promise<unknown>; gen: number; latest: Promise<Access> }>()
/** The mode a chat was in before /yolo (or the Auto button) put it in Full access, for the next bare /yolo. */
const beforeFull = new Map<string, Access>()
async function setAccessNow(a: ActiveSession, mode: Access, remember: boolean, stale: () => boolean): Promise<Access | typeof SUPERSEDED> {
  // Over the lock screen nothing turns Auto or Full access on (a resume re-applying it, /yolo by voice): unlock first.
  if (mode !== 'off' && lockView()) {
    askUnlock('Unlock the phone to change access')
    throw new Error('Unlock the phone to change access')
  }
  const live = getState().active
  const was = accessOf(live?.runtimeId === a.runtimeId ? live : a)
  let on: boolean
  // Fail closed: any mode but Full drops the phone-data pass BEFORE the RPC, so a config.set that fails (or is made to
  // fail) leaves the chat without it. Full sets it only after Hermes confirmed the switch (below).
  if (mode !== 'full') setPhoneDataFullAccess(a.runtimeId, false)
  if (mode === 'auto') {
    try {
      await setPluginAuto(a.storedId, true)
    } catch (e) {
      throw new Error(`Auto access needs the updated Hermux plugin (${errText(e)})`)
    }
    if (stale()) {
      // Stop before /yolo changes; the newer request may fail before its own switch, so leave no entry it didn't ask for.
      if (was !== 'auto') await setPluginAuto(a.storedId, false).catch(() => {})
      return SUPERSEDED
    }
    on = await yoloRpc(a, true).catch(async e => {
      await settleAccess(a)
      throw e
    })
    if (!on) await setPluginAuto(a.storedId, false).catch(() => {})
  } else {
    on = await yoloRpc(a, mode === 'full').catch(async e => {
      await settleAccess(a)
      throw e
    }) // once /yolo changed, finish (one cheap step) so the screen matches Hermes
    await setPluginAuto(a.storedId, false).catch(() => {}) // an older plugin has no /auto: nothing to remove
  }
  const got: Access = !on ? 'off' : mode === 'auto' ? 'auto' : 'full'
  if (got === 'full' && was !== 'full') beforeFull.set(a.storedId, was)
  else if (got !== 'full') beforeFull.delete(a.storedId)
  setPhoneDataFullAccess(a.runtimeId, mode === 'full' && on) // the phone-data pass: only what the user asked for (Full), confirmed by Hermes; keyed by the live session id the plugin reads from Hermes
  updateActive(x => {
    if (x.runtimeId !== a.runtimeId) return null
    const hasAccessNotice = x.items.some(isAccessNotice)
    return {
      info: { ...x.info, yolo: on },
      autoAccess: got === 'auto',
      ...(hasAccessNotice ? { items: x.items.filter(it => !isAccessNotice(it)) } : {})
    }
  })
  if (remember) rememberYolo(a.storedId, got) // the default from Settings isn't the chat's own choice: it follows the default
  return got
}

/** A /yolo switch whose outcome is unknown (config.set failed, timed out, or the connection dropped mid-switch): Hermes
 *  may or may not have applied it, and it has no call to read the flag back. End where the screen is never safer than
 *  the chat: turn /yolo off and remove the Auto entry (Off); when Hermes doesn't confirm Off, write the Auto entry back so
 *  the chat is in Auto access at most and show that, or Full access when even that write fails. Never gives the
 *  phone-data pass, keeps the remembered mode for the next resume, and tells the user. */
async function settleAccess(a: ActiveSession): Promise<Access> {
  setPhoneDataFullAccess(a.runtimeId, false)
  beforeFull.delete(a.storedId)
  let got: Access
  try {
    if (await yoloRpc(a, false)) throw new Error('/yolo still on')
    await setPluginAuto(a.storedId, false).catch(() => {}) // with /yolo off the entry changes nothing: Hermes asks
    got = 'off'
  } catch {
    got = await setPluginAuto(a.storedId, true).then(
      () => 'auto' as const,
      () => 'full' as const
    )
  }
  updateActive(x => (x.runtimeId === a.runtimeId ? { info: { ...x.info, yolo: got !== 'off' }, autoAccess: got === 'auto' } : null))
  accessNotice(a, got === 'off' ? accessUnsureOff(lockView() ? null : currentApprovalsMode(a.profile)) : ACCESS_UNSURE[got])
  return got
}
const ACCESS_UNSURE: Record<Exclude<Access, 'off'>, string> = {
  auto: 'Couldn’t confirm this chat’s access, so it is in Auto access: dangerous commands are blocked. Tap Auto to set it again.',
  full: 'Couldn’t confirm this chat’s access: it may be in Full access. Tap Auto to set it again.'
}
const ACCESS_NOTICE_PREFIX = 'n-access-'
const isAccessNotice = (it: ChatItem): it is Extract<ChatItem, { kind: 'notice' }> =>
  it.kind === 'notice' && it.id.startsWith(ACCESS_NOTICE_PREFIX)
/** Remove any stale access-unsure notice from this chat once its access is confirmed again. */
function clearAccessNotice(a: ActiveSession): void {
  updateActive(x =>
    x.runtimeId === a.runtimeId && x.items.some(isAccessNotice) ? { items: x.items.filter(it => !isAccessNotice(it)) } : null
  )
}
/** An error notice in the chat, if it is still the one on screen. Replaces any earlier access-unsure notice
 *  so repeated drops/reconnects never stack duplicate warnings. */
function accessNotice(a: ActiveSession, text: string): void {
  updateActive(x => {
    if (x.runtimeId !== a.runtimeId) return null
    const last = x.items[x.items.length - 1]
    if (last && isAccessNotice(last) && last.text === text && x.items.filter(isAccessNotice).length === 1) return null
    return {
      items: [...x.items.filter(it => !isAccessNotice(it)), { kind: 'notice', id: newId('n-access'), text, level: 'error' }]
    }
  })
}

/** YOLO for one chat, Hermes Desktop's way (config.set, in-process, instant). Through slash.exec it ran in the
 * slash worker, a separate process: slow to start, and its flag never reached the agent that asks for approvals.
 * Hermes (b8a8be18) doesn't persist the flag, so it is remembered here and re-applied on resume.
 * `yoloTarget` says where a /yolo goes from where the chat is (`cur`, `next`), so the caller can ask before `setYolo` goes
 * there: `want` true = Full access, false = Off; a bare /yolo (null) goes to Full access from Off or Auto access, and from
 * Full access back to the mode the chat was in before (Off when unknown, e.g. after a restart). */
export function yoloTarget(a: ActiveSession, want: boolean | null): { cur: Access; next: Access } {
  const cur = a.info.yolo ? accessOf(a) : rememberedAccess(a.storedId) // info.yolo is unknown until Hermes sends session.info after a restart
  const back = lockView() ? 'off' : beforeFull.get(a.storedId) ?? 'off' // over the lock screen only Off is allowed
  return { cur, next: want === true ? 'full' : want === false ? 'off' : cur !== 'full' ? 'full' : back }
}
export async function setYolo(a: ActiveSession, next: Access): Promise<Access> {
  if (next !== 'auto') return setAccess(a, next)
  // Leaving Full access must always work: if Auto access can't be set (older plugin), go to Off instead.
  return setAccess(a, 'auto').catch(() => setAccess(a, 'off'))
}
/** The notice after /yolo: names the mode the chat is in now. */
const YOLO_NOTICE: Record<Access, string> = {
  full: 'Full access on for this chat (/yolo): Hermux runs commands without asking',
  auto: 'Back to Auto access: dangerous commands are blocked, everything else runs',
  off: 'Auto off: Hermux asks before risky commands again'
}

/** Over the lock screen: whether Hermes may run something else than its built-in command for this name, by the profile's
 *  command catalog, asked each time (for chat `a`, or with none open for the profile a new chat is made in): a quick command
 *  (config.yaml, its "User commands"), a plugin command, a skill or a bundle of that name. Fails closed: an answer that
 *  can't be had, one that isn't a well-formed catalog, or one with a `warning` (a loader failed, so a quick command, plugin
 *  command or skill of that name may be missing from the list; also Hermes's notice about skills with a built-in's name)
 *  counts as yes. A plugin command with a built-in's name isn't listed there, so it isn't seen. */
async function notBuiltIn(a: ActiveSession | null, name: string): Promise<boolean> {
  try {
    const cat = await rpc<CommandsCatalogResult>('commands.catalog', a ? { session_id: a.runtimeId } : { profile: getState().profile })
    const rows = (x: unknown): x is unknown[][] => Array.isArray(x) && x.every(r => Array.isArray(r))
    if (!cat || typeof cat !== 'object' || (cat.warning != null && cat.warning !== '')) return true
    if (!cat.skills || typeof cat.skills !== 'object' || Array.isArray(cat.skills)) return true
    if (!Array.isArray(cat.categories) || !cat.categories.every(c => c && typeof c.name === 'string' && rows(c.pairs))) return true
    const key = `/${name.toLowerCase()}`
    if (Object.keys(cat.skills).some(k => k.toLowerCase() === key)) return true
    return cat.categories.some(c => (c.name === 'User commands' || c.name === 'Plugin commands') && (c.pairs ?? []).some(r => String(r[0] || '').toLowerCase() === key))
  } catch {
    return true
  }
}

/** Same routing as Hermes Desktop: slash.exec first; skills and other routed commands go through
 * command.dispatch, whose result says what to do (exec / alias / send / skill / prefill). */
async function runSlash(a: ActiveSession, text: string, depth = 0): Promise<void> {
  // What is sent and what is judged come from one reading (hermesSlash): `body` is `name` and `arg` joined by one space,
  // and both of Hermes's readings of it give back exactly those words.
  const { name, arg, body } = hermesSlash(text)
  if (depth === 0) pushItem({ kind: 'user', id: newId('u'), text: `/${body}` })
  // The phone may lock while a command waits (a confirmation, Hermes's answer): over the lock screen only a command sendPrompt
  // let through goes on, typed directly. An alias, a fallback to command.dispatch (where a quick command comes first) and
  // a result to send as a prompt all wait for an unlock. Checked before every request.
  const refuseLocked = () => {
    askUnlock('Unlock the phone to run this command')
    pushItem({ kind: 'notice', id: newId('n'), text: 'Unlock the phone to run this command.', level: 'warn' })
  }
  const locked = (): boolean => {
    if (!lockView()) return false
    if (depth === 0 && ((name.toLowerCase() === 'yolo' && yoloOffArg(arg)) || (accessOf(a) === 'off' && lockSafeCommand(name, arg)))) return false
    refuseLocked()
    return true
  }
  if (locked()) return
  // Only a command the user typed directly (depth 0) can change access. Anything reached through an alias (depth > 0)
  // is refused, however the target is spelled (spaces, extra slashes, upper case).
  if (depth > 0 && name.toLowerCase().startsWith('yolo')) {
    pushItem({ kind: 'notice', id: newId('n'), text: 'A command alias can’t change access. Type /yolo yourself.', level: 'error' })
    return
  }
  // A command that hands text to an agent running apart from this chat, where nobody can be asked, or changes a board other
  // agents work from. In a chat that has read phone data, or when the app's record can't say, it isn't sent: the plugin
  // blocks such a task's sends anyway, this says why at once. Checked at every alias depth.
  const work = detachedWork(name, arg)
  if (work) {
    const read = chatReadState(a)
    if (read !== 'clear') {
      pushItem({ kind: 'notice', id: newId('n'), text: detachedRefusal(work, read), level: 'warn' })
      return
    }
  }
  // Approvals off, or left to a model, lets every chat of the bot run commands without asking: the same confirmation as
  // Full access, at every alias depth. Only a command the page can see is caught; a quick command the worker resolves
  // itself isn't (the user wrote it into config.yaml).
  const loosen = loosensApprovals(name, arg)
  if (loosen && !(await confirmLooseApprovals(loosen))) {
    pushItem({ kind: 'notice', id: newId('n'), text: 'Approvals not changed.', level: 'info' })
    return
  }
  if (locked()) return // locked while the confirmation was up
  if (name.toLowerCase() === 'yolo') {
    const w = arg.toLowerCase()
    const want = /^(on|1|true|yes)$/.test(w) ? true : /^(off|0|false|no)$/.test(w) ? false : null
    // A /yolo that loosens access asks for the fingerprint like the Auto button (no warning: it was typed on purpose).
    const { cur, next } = yoloTarget(a, want)
    if (!(await confirmChatAccess(cur, next, false))) {
      pushItem({ kind: 'notice', id: newId('n'), text: 'Access not changed.', level: 'info' })
      return
    }
    if (locked()) return // locked while the fingerprint prompt was up
    try {
      const now = await setYolo(a, next)
      const notice = now === 'off' ? doneOffToast(lockView() ? null : currentApprovalsMode(getState().profile)) : YOLO_NOTICE[now]
      pushItem({ kind: 'notice', id: newId('n'), text: notice, level: now === 'full' ? 'warn' : 'info' })
    } catch (err) {
      pushItem({ kind: 'notice', id: newId('n'), text: `/yolo: ${errText(err)}`, level: 'error' })
    }
    return
  }
  if (name.toLowerCase() === 'fast') {
    // Hermes's slash worker runs /fast in another process (slow to start on a phone); config.set applies it to
    // this chat's live agent directly, the way Desktop's speed switch does. Hermes answers "fast" or "normal".
    try {
      const r = await rpc<{ value?: string }>('config.set', { session_id: a.runtimeId, key: 'fast', value: arg.toLowerCase() || 'toggle' })
      const on = r?.value === 'fast'
      pushItem({ kind: 'notice', id: newId('n'), text: arg.toLowerCase() === 'status' ? `Fast mode is ${on ? 'on' : 'off'} for this chat` : on ? 'Fast mode on for this chat' : 'Fast mode off for this chat', level: 'info' })
    } catch (err) {
      pushItem({ kind: 'notice', id: newId('n'), text: `/fast: ${errText(err)}`, level: 'error' })
    }
    return
  }

  let r: Dispatch | null = null
  try {
    r = await rpc<Dispatch>('slash.exec', { session_id: a.runtimeId, command: body })
  } catch (err) {
    // "skill command: use command.dispatch" (4018) and other routed commands. Never over the lock screen: there a quick
    // command of the same name runs first.
    if (lockView()) {
      pushItem({ kind: 'notice', id: newId('n'), text: `/${name}: ${errText(err)}`, level: 'error' })
      return
    }
    try {
      r = await rpc<Dispatch>('command.dispatch', { session_id: a.runtimeId, name, arg: arg || null })
    } catch (err) {
      pushItem({ kind: 'notice', id: newId('n'), text: `/${name}: ${errText(err)}`, level: 'error' })
      return
    }
  }

  const type = String(r?.type || 'exec')
  if (type !== 'exec' && type !== 'plugin' && lockView()) {
    refuseLocked() // an alias, or a prompt to send: neither is a command that only shows something
    return
  }
  if (type === 'alias' && r?.target && depth < 3) {
    await runSlash(a, `${r.target}${arg ? ` ${arg}` : ''}`, depth + 1) // read again by hermesSlash, however the target is spelled
    return
  }
  if ((type === 'send' || type === 'prefill' || type === 'skill') && r?.notice?.trim()) {
    pushItem({ kind: 'notice', id: newId('n'), text: r.notice.trim(), level: 'info' })
  }
  if (type === 'prefill') {
    if (r?.message) composerPrefill.set(r.message)
    return
  }
  if (type === 'send' || type === 'skill') {
    const message = r?.message?.trim()
    if (!message) {
      pushItem({ kind: 'notice', id: newId('n'), text: `/${name}: ${type === 'skill' ? 'skill payload missing message' : 'empty message'}`, level: 'error' })
      return
    }
    updateActive(() => turnSent())
    try {
      await rpc('prompt.submit', { session_id: a.runtimeId, text: message, display_kind: type === 'skill' ? 'skill' : null, title_preview: r?.display || `/${body}`, surface: 'mobile' })
      noteSentActivity(a.storedId)
    } catch (err) {
      endTurn(a.runtimeId, 'not-sent')
      pushItem({ kind: 'notice', id: newId('n'), text: `Send failed: ${errText(err)}`, level: 'error' })
    }
    return
  }
  const out = r?.output || r?.notice || r?.message || r?.warning || `/${name}: done`
  pushItem({ kind: 'notice', id: newId('n'), text: out, level: r?.warning ? 'warn' : 'info' })
  if (hermesCommand(name) === 'approvals') recheckApprovalsMode(getState().profile)
}

// ── queued follow-ups (queue.ts): sent one by one when the open chat's turn ends ──
/** Any state → idle for the chat with this live id (turn.ts). A send that fails after the user opened another chat
 *  changes nothing: that chat's turn is not this one's. */
function endTurn(runtimeId: string, how: TurnEnd, extra: Partial<ActiveSession> = {}): void {
  if (getState().active?.runtimeId !== runtimeId) return
  commitDeltas()
  setStreamTps(null, true)
  if (how !== 'done') noteTurnEnd(how) // before the fields change: the queue's listener below runs inside updateActive
  updateActive(() => ({ ...turnOver(), ...extra }))
}

let seenChat: string | undefined
let seenRunning = false

subscribe(() => {
  const a = getState().active
  const chat = a?.storedId
  const running = a?.running ?? false
  const wasChat = seenChat
  const wasRunning = seenRunning
  seenChat = chat
  seenRunning = running
  if (running) return
  if (chat !== wasChat) {
    // Opening a chat never sends by surprise: a queue it holds waits for Resume.
    takeTurnEnd()
    if (chat && queuedFor(chat).length) setPaused(chat, true)
    return
  }
  if (!chat || !wasRunning) return
  if (!queueGoesOn(takeTurnEnd())) {
    if (queuedFor(chat).length) setPaused(chat, true)
    return
  }
  // Let this state change finish first: sending changes the state again.
  setTimeout(() => drainQueue(chat, false), 0)
})

/** Send the first queued message of `chat` now (`force`: also when the queue is paused). */
export function drainQueue(chat: string, force: boolean): void {
  const s = getState()
  const a = s.active
  if (!a || a.storedId !== chat || a.running || s.conn !== 'open' || s.opening) return
  if (!force) {
    if (isPaused(chat)) return
    if (s.requests.length > 0 || a.attachments.length > 0) {
      if (queuedFor(chat).length) setPaused(chat, true)
      return
    }
  }
  setPaused(chat, false)
  const q = takeFirst(chat)
  if (!q) return
  sendPrompt(q.text).catch(e => {
    restoreFirst(chat, q)
    setPaused(chat, true)
    toast(errText(e), 'error')
  })
}

export async function interrupt(): Promise<void> {
  const s = getState()
  if (!viewSettled(s)) return
  const a = s.active
  if (!a) return
  if (!a.running && lockView()) return
  if (a.running) noteTurnEnd('stopped') // the queue pauses when this turn ends
  try {
    await rpc('session.interrupt', { session_id: a.runtimeId })
  } catch (err) {
    toast(errText(err), 'error')
  }
  if (nestedOf(a.storedId).live > 0) void syncSubAgents({ afterStop: true }).catch(() => {}) // what is still running, now
}

// ── sub-agents (subagents.ts, components/SubAgents.tsx) ──
export const subAgentTail = (runtimeId: string, id: string) =>
  rpc<SubagentTailResult>('subagent.tail', { session_id: runtimeId, subagent_id: id }, 10_000)

/** True when Hermes took the text. */
export async function steerSubAgent(runtimeId: string, id: string, text: string): Promise<boolean> {
  if (lockView()) return false
  const r = await rpc<SubagentSteerResult>('subagent.steer', { session_id: runtimeId, subagent_id: id, text })
  return r?.status === 'queued'
}

/** True when it was still running. */
export async function stopSubAgent(runtimeId: string, id: string): Promise<boolean> {
  if (lockView()) return false
  const r = await rpc<SubagentInterruptResult>('subagent.interrupt', { session_id: runtimeId, subagent_id: id })
  if (getState().active?.runtimeId === runtimeId) void syncSubAgents({ afterStop: id }).catch(() => {}) // what is still running, now
  return r?.found === true
}

const ACCESS_ORDER: Access[] = ['off', 'auto', 'full']
const lowerAccess = (a: Access, b: Access): Access => ACCESS_ORDER[Math.min(ACCESS_ORDER.indexOf(a), ACCESS_ORDER.indexOf(b))]

/** Opens a sub-agent's own stored chat directly, clamping its access to never exceed its parent chat. Returns false when
 *  the sub-agent has no child session id yet (caller may fall back to the parent chat's sub-agent sheet). */
export async function openSubAgentChat(parentChat: string, key: string): Promise<boolean> {
  let a = getSubAgent(parentChat, key)
  if (!a?.child) {
    const seq0 = openSeq
    await loadStored(parentChat, getState().profile)
    if (openSeq !== seq0) return true
    a = getSubAgent(parentChat, key) ?? a
    if (a && !a.child && a.goal) {
      const byGoal = subAgentsOf(parentChat).filter(x => x.child && x.goal === a!.goal)
      if (byGoal.length === 1) a = byGoal[0]
    }
  }
  if (!a || !a.child) return false
  const child = a.child
  const parentId = resolveChat(parentChat)
  let parentAccess: Access = rememberedAccess(parentChat)
  if (parentId !== parentChat) parentAccess = lowerAccess(parentAccess, rememberedAccess(parentId))
  const curActive = getState().active
  if (curActive && (curActive.storedId === parentChat || resolveChat(curActive.storedId) === parentId)) {
    parentAccess = lowerAccess(parentAccess, accessOf(curActive))
  }
  const childAccess = rememberedAccess(child)
  const clamped = lowerAccess(childAccess, parentAccess)
  if (clamped !== childAccess) rememberYolo(child, clamped)
  noteOpenedSubAgent(child, parentId, a.goal || 'Sub-agent')
  await resumeSession(child)
  return true
}

/** An ordinary new chat that starts from a finished sub-agent's work: its stored chat is opened only to be branched. It never
 *  has more access than the chat that started the sub-agent, and is not made at all when phone data is involved, or may be:
 *  a new chat would have no record of the read. */
export async function continueSubAgent(chat: string, agent: Pick<SubAgent, 'child' | 'goal' | 'phoneData' | 'parentChild' | 'parent'>): Promise<void> {
  if (lockView() || !agent.child) return
  const profile = getState().profile
  const family = subAgentsOf(chat)
  const memAncestors: SubAgent[] = []
  for (let up: Pick<SubAgent, 'parent' | 'parentChild'> | undefined = agent, n = 0; up && n < 8; n++) {
    const from: SubAgent | undefined = family.find(x => (up!.parent && x.id === up!.parent) || (up!.parentChild && x.child === up!.parentChild))
    if (!from || memAncestors.includes(from)) break
    memAncestors.push(from)
    up = from
  }
  // Hermes's own record decides that this sub-agent belongs to this chat and gives its real parent chain (parent
  // sub-agents and verified compression segments): what the page filed under the chat is never trusted alone.
  const chain = await storedParentChain(chat, agent.child, profile)
  if (lockView()) return
  if (!chain) throw new Error('This can’t continue in a new chat: it couldn’t be confirmed that this sub-agent belongs to this chat.')
  const allIds = new Set<string>([chat, agent.child, ...chain])
  for (const m of memAncestors) if (m.child) allIds.add(m.child)
  // The chat on screen when it is one of these chats, read again at every check (an await may have changed it).
  const hereNow = () => {
    const a = getState().active
    return a && (allIds.has(a.storedId) || allIds.has(a.runtimeId)) ? a : null
  }
  /** Every id the chain is known by: lineage, the chat on screen, and the live sessions kept open here. */
  const widen = (...more: (string | null | undefined)[]) => {
    for (const id of more) if (id) allIds.add(id)
    for (const id of [...allIds]) for (const l of lineageOf(id)) allIds.add(l)
    const h = hereNow()
    if (h) allIds.add(h.storedId).add(h.runtimeId)
    for (const s of [...warm, ...kept]) if (allIds.has(s.storedId) || allIds.has(s.runtimeId)) allIds.add(s.storedId).add(s.runtimeId)
  }
  widen()
  const here = hereNow()
  const hasTaint = (): boolean =>
    agent.phoneData === true ||
    memAncestors.some(m => m.phoneData === true) ||
    isTaintedItems(here?.items) ||
    isTaintedItems(hereNow()?.items) ||
    idsReadState([...allIds]) !== 'clear'
  if (hasTaint()) throw new Error('This can’t continue in a new chat: phone data may be involved')
  const opened = await rpc<SessionResumeResult>('session.resume', { session_id: agent.child, source: 'mobile' }, 60_000)
  try {
    if (lockView()) return
    widen(opened.session_id, opened.resumed, opened.stored_session_id, opened.info?.stored_session_id)
    if (hasTaint() || isTaintedItems(hydrate(opened.messages ?? []))) {
      throw new Error('This can’t continue in a new chat: phone data may be involved')
    }
    let access: Access = defaultAccess()
    for (const h of [here, hereNow()]) if (h) access = lowerAccess(access, accessOf(h))
    for (const id of allIds) access = lowerAccess(access, rememberedAccess(id))
    const r = await rpc<{ stored_session_id: string }>('session.branch', { session_id: opened.session_id })
    rememberYolo(r.stored_session_id, access) // before it opens: opening applies this
    // No lineage link: the new chat is a different chat (lineage.ts groups ids of ONE chat, both ways). Nothing in the chain
    // read phone data (checked above), so it starts clean, and its own reads later never mark the chat it came from.
    if (lockView()) return
    const base = agent.goal.slice(0, 60) || 'Sub-agent'
    await renameStored(r.stored_session_id, `\u2387 ${base}`).catch(() => {})
    if (lockView()) return
    await resumeSession(r.stored_session_id)
    loadSessionsSoon()
  } finally {
    void rpc('session.close', { session_id: opened.session_id }).catch(() => {})
  }
}

let stopSyncTimer: ReturnType<typeof setTimeout> | null = null

/** The open chat's sub-agents as they are now. Once per opening or return, and only for a chat known to have some. */
async function syncSubAgents(opts: { afterStop?: boolean | string; skipGrace?: boolean } = {}): Promise<void> {
  const a = getState().active
  if (!a) return
  const known = nestedOf(a.storedId)
  if (!known.total && !a.items.some(i => i.kind === 'tool' && i.name === 'delegate_task')) return
  noteItems(a.storedId, a.items.filter((i): i is Extract<ChatItem, { kind: 'subagent' }> => i.kind === 'subagent'))
  await loadStored(a.storedId, a.profile)
  const r = await rpc<SubagentListResult>('subagent.list', { session_id: a.runtimeId }).catch(() => null)
  if (r) noteRoster(a.storedId, r.subagents, Date.now(), opts.afterStop || opts.skipGrace ? 0 : undefined)
  updateActive(x => {
    if (x.storedId !== a.storedId) return null
    const items = withSubItems(x.items, subAgentsOf(x.storedId))
    return items === x.items ? null : { items }
  })
  // After an explicit Stop, if Hermes still listed a stopped sub-agent while tearing it down, check once more (bounded, no loop).
  const stillStoppedLive = (chat: string): boolean => {
    if (typeof opts.afterStop === 'string') {
      const sub = getSubAgent(chat, opts.afterStop)
      return Boolean(sub && isLive(sub.state))
    }
    return nestedOf(chat).live > 0
  }
  if (opts.afterStop && stillStoppedLive(a.storedId)) {
    if (stopSyncTimer) clearTimeout(stopSyncTimer)
    const target = a.storedId
    stopSyncTimer = setTimeout(() => {
      stopSyncTimer = null
      if (getState().active?.storedId === target && stillStoppedLive(target)) void syncSubAgents({ skipGrace: true }).catch(() => {})
    }, 1500)
  }
}

export async function undoLast(): Promise<void> {
  const a = getState().active
  if (!a) return
  try {
    await rpc('session.undo', { session_id: a.runtimeId })
    await resumeSession(a.storedId)
    toast('Last turn undone')
  } catch (err) {
    toast(errText(err), 'error')
  }
}

const MAX_ATTACH_MB = 20

function readDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(file)
  })
}

/** Queue a photo or file for the next message. Photos go to Hermes's image queue (it sees them); any other
 * file (PDF, text, spreadsheet…) is copied into the chat's workspace and referenced as @file: in the message. */
export async function attachFile(file: File): Promise<void> {
  if (file.size > MAX_ATTACH_MB * 1024 * 1024) throw new Error(`${file.name}: too large (max ${MAX_ATTACH_MB} MB)`)
  const a = await targetChat()
  const dataUrl = await readDataUrl(file)
  let att: Attachment
  if (file.type.startsWith('image/')) {
    const r = await rpc<{ attached?: boolean; name?: string | null; path?: string | null; message?: string | null }>('image.attach_bytes', {
      session_id: a.runtimeId,
      content_base64: dataUrl.split(',')[1] || '',
      filename: file.name || 'photo.jpg'
    })
    if (r?.attached === false) throw new Error(r.message || 'Image not attached')
    att = { kind: 'image', name: r?.name || file.name || 'image', path: r?.path || undefined, preview: URL.createObjectURL(file) }
  } else {
    const r = await rpc<{ attached?: boolean; name?: string; path?: string; ref_text?: string }>('file.attach', {
      session_id: a.runtimeId,
      data_url: dataUrl,
      name: file.name || 'file'
    })
    if (!r?.attached || !r.ref_text) throw new Error(`${file.name}: not attached`)
    att = { kind: 'file', name: r.name || file.name, path: r.path, ref: r.ref_text }
  }
  const runtimeId = a.runtimeId
  updateActive(x => (x.runtimeId === runtimeId ? { attachments: [...x.attachments, att] } : null))
}

/** Things waiting in the composer, moved to the runtime a resume returned. Hermes reattaches a parked runtime
 * when it can (the photos are still queued there); a new one needs each photo queued again with image.attach.
 * Files are only their @file: reference, so they always carry over. A photo Hermes can't find any more is dropped. */
async function carryAttachments(atts: Attachment[], from: string | undefined, to: string): Promise<Attachment[]> {
  if (from === to) return atts
  const out: Attachment[] = []
  for (const att of atts) {
    if (att.kind === 'file') {
      if (att.ref) out.push(att)
      continue
    }
    if (!att.path) continue
    try {
      await rpc('image.attach', { session_id: to, path: att.path })
      out.push(att)
    } catch {
      /* gone from Hermes: drop it */
    }
  }
  if (out.length < atts.length) toast(`${atts.length - out.length} attachment(s) couldn't be kept`, 'error')
  return out
}

/** A chat with nothing sent yet has no row in Hermes's database (a "draft"): when Hermes restarts it is gone and
 * resuming it answers "session not found", so the next send failed with that error. Make a fresh chat in the same
 * folder with the same model and move what was waiting in the composer (and a message queued offline) to it. */
async function recreateDraft(a: ActiveSession): Promise<void> {
  const fresh = await newSession({ cwd: chosenCwd.get(a.runtimeId), model: a.info.model, provider: a.info.provider, effort: a.info.reasoning_effort })
  chosenCwd.delete(a.runtimeId)
  const atts = a.attachments.length ? await carryAttachments(a.attachments, a.runtimeId, fresh.runtimeId) : []
  if (atts.length) updateActive(x => (x.runtimeId === fresh.runtimeId ? { attachments: atts } : null))
  const q = getState().queued
  if (q && q.chat === a.storedId) saveOutbox({ ...q, chat: fresh.storedId, ...(q.atts ? { runtime: fresh.runtimeId } : {}) })
}

/** Take something back out of the next message. A photo must also leave Hermes's queue (image.detach),
 * or it would still be sent; a file just loses its reference. */
export async function detachAttachment(att: Attachment): Promise<void> {
  const a = getState().active
  if (!a) return
  if (att.kind === 'image') {
    if (!att.path) throw new Error(`Can't remove ${att.name}: Hermux didn't say where it is queued`)
    await rpc('image.detach', { session_id: a.runtimeId, path: att.path })
  }
  updateActive(x => (x.runtimeId === a.runtimeId ? { attachments: x.attachments.filter(y => y !== att) } : null))
}

export async function clearAttachments(): Promise<void> {
  for (const att of [...(getState().active?.attachments ?? [])]) await detachAttachment(att)
}

/** A new chat's agent is built in the background (~2 s); Hermes announces it with the first `session.info`.
 * A model switch sent before that is silently lost: the build finishes with the profile default and every turn
 * runs on it, although `config.set` answered OK and the chat row stores the pick (seen 2026-10-03: a "Sonnet"
 * chat ran entirely on Gemini). So a switch waits for the build, and a send waits for the switch. */
const agents = createAgentBuilds()

/** True when a model pick should make a new chat instead of switching this one: nothing sent yet. A switch on an
 * empty chat leaves Hermes's "[System: The active model … changed]" marker as the first history row, Hermes then
 * folds the first message into it, and the next model switch deletes that marker together with the message (seen
 * 2026-10-10: the chat lost its first question, and editing it later appended the edit at the end). */
/** A chat being created for a model pick (from the new-chat screen, or replacing an empty chat). */
let pendingNew: Promise<ActiveSession> | null = null

/** The chat a send/attach should go to: waits for a chat that a model pick is creating right now. */
async function targetChat(): Promise<ActiveSession> {
  if (pendingNew) await pendingNew.catch(() => {})
  return getState().active ?? (await newSession())
}

/** The model each live chat last had applied by Hermes (a failed pick goes back to it), seen by `setModel`. */
const appliedModel = new Map<string, { model?: string; provider?: string }>()

function replaceableForModel(a: ActiveSession | null): boolean {
  return !!a && !a.running && a.attachments.length === 0 && !a.items.some(i => i.kind === 'user')
}

export async function setModel(provider: string, model: string, effort?: string): Promise<void> {
  if (pendingNew) await pendingNew.catch(() => {}) // a second quick pick goes to the chat the first one made
  const cur = getState().active
  if (!cur || replaceableForModel(cur)) {
    if (cur) updateActive(x => (x.runtimeId === cur.runtimeId ? { info: { ...x.info, model, provider } } : null))
    const run = (async () => {
      const a = await newSession({ cwd: cur ? chosenCwd.get(cur.runtimeId) : undefined, model, provider, effort })
      if (cur) {
        unwarm(cur.storedId, cur.profile)
        chosenCwd.delete(cur.runtimeId)
        void rpc('session.close', { session_id: cur.runtimeId, profile: cur.profile }).catch(() => {})
      }
      return a
    })()
    pendingNew = run
    try {
      await run
    } catch (e) {
      if (cur) updateActive(x => (x.runtimeId === cur.runtimeId ? { info: { ...x.info, model: cur.info.model, provider: cur.info.provider } } : null))
      throw e
    } finally {
      if (pendingNew === run) pendingNew = null
    }
    toast(`Model: ${model}`)
    return
  }
  const a = cur
  // Show the pick at once; Hermes needs a few seconds to rebuild the agent. Undone below if it fails.
  // With no switch in flight the screen shows what the chat runs on (it may have changed since the last pick: a slash
  // command, a fallback): take it afresh. While one is in flight the screen shows a pick, so keep what was confirmed.
  if (agents.buildState(a.runtimeId) !== 'switching' || !appliedModel.has(a.runtimeId)) appliedModel.set(a.runtimeId, { model: a.info.model, provider: a.info.provider })
  updateActive(x => (x.runtimeId === a.runtimeId ? { info: { ...x.info, model, provider } } : null))
  try {
    await agents.runSwitch(a.runtimeId, async () => {
      await agents.whenBuilt(a.runtimeId)
      await rpc('config.set', { session_id: a.runtimeId, key: 'model', value: `${model} --provider ${provider} --session` })
      appliedModel.set(a.runtimeId, { model, provider })
      if (effort) await rpc('config.set', { session_id: a.runtimeId, key: 'reasoning', value: effort })
    })
  } catch (e) {
    // Back to what the chat really runs on, but only if the screen still shows this pick: a newer pick made meanwhile owns it.
    const ran = appliedModel.get(a.runtimeId)
    updateActive(x => (x.runtimeId === a.runtimeId && x.info.model === model && x.info.provider === provider ? { info: { ...x.info, ...ran } } : null))
    throw e
  }
  if (effort) updateActive(x => (x.runtimeId === a.runtimeId ? { info: { ...x.info, reasoning_effort: effort } } : null))
  toast(`Model: ${model}`)
}

export async function setReasoning(effort: string): Promise<void> {
  const a = getState().active ?? (await newSession())
  await rpc('config.set', { session_id: a.runtimeId, key: 'reasoning', value: effort })
  updateActive(x => ({ info: { ...x.info, reasoning_effort: effort } }))
  toast(`Reasoning: ${effort}`)
}

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err)
}

// ── server → client requests (approval, clarify, secret, sudo, otp) ─────

client.onRequest((req: ServerRequest) => {
  if (!SERVER_REQUESTS.has(req.method)) return false
  noteArrived(req.id, Date.now() / 1000) // who asks is named only from a feed entry this new (waiting.ts)
  setState(s => ({ requests: [...s.requests.filter(r => r.id !== req.id), req] }))
  if (req.method === 'approval' && liveBridge.active) liveBridge.onApproval(req)
  // Approvals and questions are notified by the hermes-mobile plugin on the phone (works while
  // the app is closed); only masked prompts (password / secret / code) are notified from here.
  if (appInBackground() && req.method !== 'approval' && req.method !== 'clarify') {
    notify('Hermux needs your input', 'Open Hermux to continue', `req-${req.id}`)
  }
  return true
})

/** Stored chat id of each live Hermes session opened here (the newest, after a compression), for routing an approval or a
 *  sub-agent event to its chat. Not used for the fingerprint confirmation, which is filed under the live session itself. */
const chatOfRuntime = new Map<string, string>()
const RUNTIMES_MAX = 64 // routes kept, the newest last: past it the oldest goes (its approvals then name the live session)
function setChatOfRuntime(runtimeId: string, storedId: string): void {
  if (!runtimeId || !storedId) return
  chatOfRuntime.delete(runtimeId)
  chatOfRuntime.set(runtimeId, storedId)
  if (chatOfRuntime.size > RUNTIMES_MAX) chatOfRuntime.delete(chatOfRuntime.keys().next().value as string)
}
onChatOpen('chat-route', ({ chat }) => setChatOfRuntime(chat.runtimeId, chat.storedId))
/** The live session is gone: drop what the page kept for it. Nothing here is needed for the fingerprint rule (a closed live
 *  session's id never comes back); it only tidies. */
function chatClosed(runtimeId: string): void {
  appliedModel.delete(runtimeId)
  setPhoneDataFullAccess(runtimeId, false) // the live session is gone: the Full access pass for phone data goes with it
  chatOfRuntime.delete(runtimeId)
  forgetApprovalConfirm(runtimeId)
}
// A page that (re)loads doesn't know which chats were in Full access: start with none (the shell also clears every pass
// when a page starts). Each chat's access is re-applied by setAccess when it opens, and the pass comes back only
// through that. The pass is keyed by the live session id (runtimeId), which the plugin reads from Hermes and which a
// context compression does not change.
setPhoneDataFullAccess('', false)
// A chat opening (new or resumed) starts without the pass: Hermes forgets /yolo on a resume. A chat the user left in
// Full access that Hermes still has in yolo gets setAccess run again, which is the only thing that gives the pass.
onChatOpen('phone-data-pass', ({ chat }) => {
  setPhoneDataFullAccess(chat.runtimeId, false)
  if (chat.info.yolo && rememberedAccess(chat.storedId) === 'full' && !lockView()) void setAccess(chat, 'full', false).catch(() => {})
})
/** The stored chat id an approval came from (Hermes names the live session). */
function approvalChat(req: ServerRequest): string {
  const sid = String(req.params.session_id || '')
  const a = getState().active
  if (a && (!sid || a.runtimeId === sid)) return a.storedId
  return chatOfRuntime.get(sid) || warm.find(w => w.runtimeId === sid)?.storedId || kept.find(k => k.runtimeId === sid)?.storedId || sid
}

/** The live session (runtime id) an approval came from: its fingerprint confirmation is filed under this. Hermes always names
 *  it; one that doesn't gets '' and asks every time. */
const approvalSession = (req: ServerRequest): string => String(req.params.session_id || '')

/** The stored chat a request belongs to, for the chat list's "Needs you" (needsyou.ts). */
export const requestChat = approvalChat

/** Answers a request from Hermes. Over the lock screen (lockview.ts) only Deny goes through: anything else asks for an
 *  unlock and returns false, the request stays open. The first Allow in a chat session asks for the fingerprint or
 *  screen lock (approval-lock.ts): it returns false and answers once that is confirmed. */
export function answerRequest(req: ServerRequest, result: Record<string, unknown>): boolean {
  if (lockView() && !(req.method === 'approval' && result.choice === 'deny')) {
    askUnlock(req.method === 'approval' ? 'Unlock the phone to allow this' : 'Unlock the phone to answer')
    return false
  }
  const pd = req.method === 'approval' ? phoneDataTextOf(req.params) : null
  if (pd !== null && result.choice !== 'deny') {
    // A phone-data read is only ever allowed once, for exactly what the app wrote out: anything else (this chat, always,
    // or text that doesn't parse) is not an Allow. The one-use grant is made in respondNow.
    if (!phoneDataView(pd).ok) {
      toast('Can’t allow this phone data request: Hermux can’t read it. Deny it.', 'error')
      return false
    }
    result = { ...result, choice: 'once' }
  }
  if (req.method === 'approval' && result.choice !== 'deny') {
    const live = approvalSession(req)
    if (approvalNeedsConfirm(live)) {
      const what = (pd !== null ? phoneDataView(pd).text : String(req.params.command || req.params.description || 'a command')).slice(0, 160)
      void confirmAllow(live, what).then(ok => {
        if (!ok || !getState().requests.some(r => r.id === req.id)) return
        if (lockView()) askUnlock('Unlock the phone to allow this') // locked while the prompt was up: nothing is allowed
        else respondNow(req, result)
      })
      return false
    }
  }
  return respondNow(req, result)
}
/** The last step of every answer: Hermes hears it here. An Allow for a phone-data read first asks the shell for the
 *  one-use grant (PhoneDataGrants), BEFORE the answer reaches Hermes, because the read starts the moment Hermes hears
 *  it. If the shell can't make the grant the Allow is not sent and the request stays open. Deny makes no grant. */
function respondNow(req: ServerRequest, result: Record<string, unknown>): boolean {
  const pd = req.method === 'approval' ? phoneDataTextOf(req.params) : null
  if (pd !== null && result.choice !== 'deny') {
    if (result.choice !== 'once' || !phoneDataView(pd).ok || !mintPhoneDataGrant(pd)) {
      toast('Can’t allow phone data here: update or reopen Hermux, or deny it', 'error')
      return false
    }
  }
  req.respond(result)
  cancelNotification(`req-${req.id}`)
  setState(s => ({ requests: s.requests.filter(r => r.id !== req.id) }))
  return true
}

export function rejectRequest(req: ServerRequest): void {
  req.fail(-32000, 'cancelled by user')
  cancelNotification(`req-${req.id}`)
  setState(s => ({ requests: s.requests.filter(r => r.id !== req.id) }))
}

// ── streaming events → chat items ───────────────────────────

function pushItem(item: ChatItem): void {
  updateActive(a => ({ items: [...a.items, item] }))
}

function patchItems(items: ChatItem[], id: string, fn: (item: ChatItem) => ChatItem): ChatItem[] {
  const last = items.length - 1
  if (last >= 0 && items[last].id === id) {
    const next = items.slice()
    next[last] = fn(items[last])
    return next
  }
  return items.map(it => (it.id === id ? fn(it) : it))
}

function patchItem(id: string, fn: (item: ChatItem) => ChatItem): void {
  updateActive(a => ({ items: patchItems(a.items, id, fn) }))
}

/** The assistant segment that deltas append to; opened lazily, closed by tools. */
function openAssistant(opts?: { away?: boolean; replayed?: boolean }): string {
  const a = getState().active!
  if (a.openAssistantId && a.items.some(i => i.id === a.openAssistantId)) return a.openAssistantId
  const id = newId('a')
  const tag = opts?.away ? { whileAway: true as const } : opts?.replayed ? { replayed: true as const } : { seen: true as const }
  updateActive(x => ({
    items: [...x.items, { kind: 'assistant', id, text: '', reasoning: '', streaming: true, at: Date.now(), ...tag }],
    openAssistantId: id
  }))
  return id
}

function closeAssistant(): void {
  commitDeltas()
  const a = getState().active
  if (!a?.openAssistantId) return
  const id = a.openAssistantId
  clearStreamTail(id)
  updateActive(x => ({
    openAssistantId: null,
    items: x.items
      .map(it => (it.id === id && it.kind === 'assistant' ? { ...it, streaming: false } : it))
      .filter(it => !(it.id === id && it.kind === 'assistant' && !it.text.trim() && !it.reasoning.trim()))
  }))
}

let lastEventAt = Date.now()

// Streamed text is applied in small batches, not per token: each change re-renders the reply's markdown,
// which gets slow on long answers. Pure text/reasoning deltas stream through `stream-tail.ts` so only the
// active streaming `AssistantMsg` re-renders; any structural event commits the tail back into `store.ts`.
let pending = { id: '', text: '', reasoning: '' }
let flushTimer: ReturnType<typeof setTimeout> | null = null

function flushDeltas(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  const p = pending
  pending = { id: p.id, text: '', reasoning: '' }
  if (!p.id || (!p.text && !p.reasoning)) return
  const curActive = getState().active
  if (!curActive) return
  const last = curActive.items.length - 1
  const target = last >= 0 && curActive.items[last].id === p.id ? curActive.items[last] : curActive.items.find(it => it.id === p.id)
  // Transitioning from empty -> non-empty text or reasoning affects rail/actions/thought timing (structural);
  // all subsequent streaming chunks go through `stream-tail` without cloning `active.items` or re-rendering `Chat`.
  const tail = getStreamTail(p.id)
  const hasText = target?.kind === 'assistant' && Boolean(target.text.trim() || tail?.text.trim())
  const hasReasoning = target?.kind === 'assistant' && Boolean(target.reasoning.trim() || tail?.reasoning.trim())
  const structural =
    target?.kind !== 'assistant' ||
    Boolean((p.text && !hasText) || (p.reasoning && !hasReasoning))
  const nextTps = stream.ms > 400 ? estTps() : undefined
  if (!structural) {
    appendStreamTail(p.id, p.text, p.reasoning)
    if (nextTps !== undefined) setStreamTps(nextTps)
    return
  }
  const prevTail = takeStreamTail(p.id)
  const addText = (prevTail?.text ?? '') + p.text
  const addReasoning = (prevTail?.reasoning ?? '') + p.reasoning
  updateActive(a => ({
    items: patchItems(a.items, p.id, it =>
      it.kind === 'assistant' ? { ...it, text: it.text + addText, reasoning: it.reasoning + addReasoning } : it
    )
  }))
  if (nextTps !== undefined) setStreamTps(nextTps)
}

/** Commits both `pending` and any external `stream-tail` back into `store.ts` before structural events, persistence, or turn end. */
function commitDeltas(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  const p = pending
  const curActive = getState().active
  const id = p.id || curActive?.openAssistantId || ''
  pending = { id: '', text: '', reasoning: '' }
  if (!id) {
    clearStreamTail()
    return
  }
  const tail = takeStreamTail(id)
  const addText = (tail?.text ?? '') + p.text
  const addReasoning = (tail?.reasoning ?? '') + p.reasoning
  if (!curActive || (!addText && !addReasoning)) return
  updateActive(a => ({
    items: patchItems(a.items, id, it =>
      it.kind === 'assistant' ? { ...it, text: it.text + addText, reasoning: it.reasoning + addReasoning } : it
    )
  }))
}

function queueDelta(kind: 'text' | 'reasoning', t: string, opts?: { away?: boolean; replayed?: boolean }): void {
  const id = openAssistant(opts)
  if (pending.id !== id) {
    commitDeltas()
    pending = { id, text: '', reasoning: '' }
  }
  if (kind === 'text') pending.text += t
  else {
    if (!opts?.replayed && t.trim()) noteThoughtStart(id)
    pending.reasoning += t
  }
  countStream(t)
  if (!flushTimer) {
    const items = getState().active?.items
    const last = items && items.length > 0 ? items[items.length - 1] : undefined
    const cur = last?.id === id ? last : items?.find(i => i.id === id)
    const curLen = (cur?.kind === 'assistant' ? cur.text.length : 0) + (getStreamTail(id)?.text.length ?? 0)
    const long = curLen > 6000
    flushTimer = setTimeout(flushDeltas, long ? 150 : 80)
  }
}

/** Ask the backend whether the open chat is still running; a missed message.complete otherwise leaves "thinking" on. */
async function syncRunning(): Promise<void> {
  const a = getState().active
  if (!a || !a.running || getState().conn !== 'open') return
  try {
    const { r, page, scrubMarks, scrubMarksPromise } = await resumeWithHistory(a.storedId, a.profile, 20_000)
    const cur = getState().active
    if (!cur || cur.storedId !== a.storedId || !cur.running) return
    if (Boolean(r.running ?? r.info?.running)) return
    // Finished while we weren't listening: take the stored transcript and stop the spinner.
    const next = baseActive(r, a.storedId, page, scrubMarks)
    next.items = applySavedStats(next.items, next.storedId)
    const merged = mergeReconnectTail(cur.items, next.items)
    if (merged.keptEarlier) {
      next.items = merged.items
      next.historyHasMore = cur.historyHasMore
      next.historyOffset = cur.historyOffset
    }
    if (next.historyHasMore && !next.scrubMarks && cur.scrubMarks?.length) next.scrubMarks = cur.scrubMarks
    commitDeltas()
    clearStreamTail()
    setStreamTps(null, true)
    setState({ active: { ...next, title: next.title || cur.title, goal: cur.goal } })
    if (watchingChat()) markVisit(next.storedId, Math.max(Date.now(), latestItemAt(next.items)))
    if (next.historyHasMore && scrubMarksPromise) {
      const targetStored = next.storedId
      const targetRuntime = next.runtimeId
      void scrubMarksPromise.then(marks => {
        if (!marks?.length) return
        updateActive(x =>
          x.storedId === targetStored && x.runtimeId === targetRuntime && x.historyHasMore
            ? { scrubMarks: marks }
            : null
        )
      })
    }
    if (next.runtimeId !== cur.runtimeId) {
      chatClosed(cur.runtimeId) // replaced by a new live session: no longer followed
      setChatOfRuntime(next.runtimeId, next.storedId) // approvals from the new one name this chat
    }
  } catch {
    /* keep waiting */
  }
}

let runningWatchTimer: ReturnType<typeof setTimeout> | null = null

function stopRunningWatch(): void {
  if (runningWatchTimer) {
    clearTimeout(runningWatchTimer)
    runningWatchTimer = null
  }
}

function armRunningWatch(): void {
  stopRunningWatch()
  if (!getState().active?.running || document.visibilityState !== 'visible' || isAppAway()) return
  const elapsed = Date.now() - lastEventAt
  const wait = elapsed >= 45_000 ? 15_000 : Math.max(15_000, 45_000 - elapsed)
  runningWatchTimer = setTimeout(() => {
    runningWatchTimer = null
    if (!getState().active?.running || document.visibilityState !== 'visible' || isAppAway()) return
    if (Date.now() - lastEventAt > 45_000) void syncRunning()
    armRunningWatch()
  }, wait)
}

let watchWasRunning = Boolean(getState().active?.running)
subscribe(() => {
  const running = Boolean(getState().active?.running)
  if (running === watchWasRunning) return
  watchWasRunning = running
  if (running) armRunningWatch()
  else stopRunningWatch()
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    syncBeat()
    armRunningWatch()
    noteBack()
    void checkSocket()
    void syncRunning()
    void syncSubAgents()
  } else {
    stopBeat()
    stopRunningWatch()
    commitDeltas()
    flushStorageCache()
    // Kept for the next cold start, so the chat is on screen before Hermes answers.
    const a = getState().active
    if (a) saveChatToDisk(a.profile, a.storedId, a.title, a.items)
    noteAway(a?.storedId, a ? latestItemAt(a.items) : 0)
  }
})
onAppAway(away => {
  if (away) {
    stopBeat()
    stopRunningWatch()
    commitDeltas()
    flushStorageCache()
    const a = getState().active
    if (a) saveChatToDisk(a.profile, a.storedId, a.title, a.items)
  } else if (document.visibilityState === 'visible') {
    syncBeat()
    armRunningWatch()
  }
})
window.addEventListener('pagehide', () => {
  commitDeltas()
  flushStorageCache()
  const a = getState().active
  if (a && watchingChat()) markVisit(a.storedId, Math.max(Date.now(), latestItemAt(a.items)))
})

client.onEvent((ev: GatewayEvent) => {
  lastEventAt = Date.now()
  const a = getState().active
  const type = ev.type as string
  const payload = (ev.payload ?? {}) as Record<string, unknown>
  if (type !== 'message.delta' && type !== 'reasoning.delta') commitDeltas()

  if (type === 'sessions.changed') {
    loadSessionsSoon()
    return
  }
  if (type === 'request.cancel') {
    // Answered elsewhere (the notification buttons, another client) or timed out: close the sheet.
    const id = String(payload.id || '')
    setState(s => ({ requests: s.requests.filter(r => String(r.id) !== id) }))
    return
  }
  if (type === 'notification.show') {
    const lvl = String(payload.level || 'info')
    toast(String(payload.text || ''), lvl === 'error' ? 'error' : lvl.startsWith('warn') ? 'warn' : 'info')
    return
  }
  if (type === 'session.info' && ev.session_id) agents.markBuilt(ev.session_id)
  if (!a || !ev.session_id || (ev.session_id !== a.runtimeId && ev.session_id !== a.storedId)) {
    // Another chat (one you left while it worked) compressed, renamed itself or finished: keep its lineage and sub-agents
    // under the new stored id, and refresh the drawer's counts, which is what marks it unread.
    if (type === 'session.info' && ev.session_id) {
      const sid = (payload as { stored_session_id?: unknown }).stored_session_id
      const k = kept.find(x => x.runtimeId === ev.session_id)
      const w = warm.find(x => x.runtimeId === ev.session_id)
      const prev = k?.storedId || w?.storedId || chatOfRuntime.get(ev.session_id)
      if (typeof sid === 'string' && sid && prev && sid !== prev) {
        noteLineage([prev, sid], ev.session_id)
        moveChat(prev, sid)
        if (k) k.storedId = sid
        if (w) w.storedId = sid
        setChatOfRuntime(ev.session_id, sid)
      }
    }
    if (type === 'session.title' || type === 'message.complete') loadSessionsSoon()
    // A chat kept open while its reply ran: that reply has ended.
    if (type === 'message.complete') {
      const k = kept.find(x => x.runtimeId === ev.session_id)
      if (k) {
        k.running = false
        releaseKept()
      }
    }
    // Its sub-agents go on: their rows in the chat list follow.
    if (type.startsWith('subagent.') && ev.session_id) {
      const chat = chatOfRuntime.get(ev.session_id) || kept.find(k => k.runtimeId === ev.session_id)?.storedId || warm.find(w => w.runtimeId === ev.session_id)?.storedId
      if (chat) noteEvent(chat, type, payload)
    }
    return
  }

  const awayNow = !watchingChat()
  const replayed = Boolean(ev.replayed)

  switch (type) {
    case 'message.start':
      stream = { chars: 0, ms: 0, last: 0, total: 0, start: performance.now() }
      setStreamTps(null, true)
      updateActive(a => turnStarted(a)) // more than one message.start per turn: the first start time is kept
      break
    case 'thinking.delta':
      updateActive(() => ({ status: String(payload.text || '') }))
      break
    case 'status.update':
      if (!quietStatus(String(payload.text || ''))) updateActive(() => ({ status: String(payload.text || '') }))
      break
    case 'reasoning.delta':
      queueDelta('reasoning', String(payload.text || ''), { away: awayNow, replayed })
      break
    case 'message.delta':
      queueDelta('text', String(payload.text || ''), { away: awayNow, replayed })
      break
    case 'tool.generating': {
      closeAssistant()
      const name = String(payload.name || 'tool')
      // Plugin tools (canvas) stream under the generic name until tool.start; a long one is a document being written.
      if (name === 'canvas' || name === 'tool_call' || name === 'mcp__tool_call') canvasWritingStarted()
      pushItem({ kind: 'tool', id: newId('tg'), name, status: 'generating' })
      break
    }
    case 'tool.start': {
      closeAssistant()
      const p = payload as unknown as ToolStartPayload
      const cur = getState().active!.items
      // Deferred/plugin tools stream as a generic "tool_call": the real name only arrives with tool.start.
      const gens = [...cur].reverse().filter(i => i.kind === 'tool' && i.status === 'generating')
      const gen = gens.find(i => i.kind === 'tool' && i.name === p.name) ?? gens[0]
      if (cur.some(i => i.id === p.tool_id)) {
        // Already shown (a reloaded transcript has it): a replayed start must not add a second card.
        if (gen) updateActive(x => ({ items: x.items.filter(i => i.id !== gen.id) }))
        break
      }
      const tool: ChatItem = {
        kind: 'tool',
        id: p.tool_id,
        name: p.name,
        context: p.context || p.preview || undefined,
        args: p.args ?? null,
        status: 'running'
      }
      if (gen) patchItem(gen.id, () => tool)
      else pushItem(tool)
      canvasCallStarted(p.name, p.args)
      break
    }
    case 'tool.complete': {
      const p = payload as unknown as ToolCompletePayload
      const exists = getState().active!.items.some(i => i.id === p.tool_id)
      const done = (it: ChatItem): ChatItem =>
        it.kind === 'tool'
          ? {
              ...it,
              status: 'done',
              args: p.args ?? it.args,
              duration: p.duration_s,
              summary: p.summary,
              resultText: p.result_text ?? (typeof p.result === 'string' ? p.result : p.result != null ? JSON.stringify(p.result, null, 2) : null),
              inlineDiff: p.inline_diff ?? (p as { tool_result_metadata?: { inline_diff?: string } }).tool_result_metadata?.inline_diff ?? it.inlineDiff
            }
          : it
      if (exists) patchItem(p.tool_id, done)
      else pushItem(done({ kind: 'tool', id: p.tool_id, name: p.name, status: 'done' }))
      if (p.name === 'canvas') canvasToolDone(p.result_text ?? (typeof p.result === 'string' ? p.result : p.result != null ? JSON.stringify(p.result) : null), p.args)
      break
    }
    case 'tool.output_risk': {
      const id = String(payload.tool_id || '')
      if (id) patchItem(id, it => (it.kind === 'tool' ? { ...it, risk: String(payload.reason || payload.summary || 'flagged') } : it))
      break
    }
    case 'subagent.start':
    case 'subagent.progress':
    case 'subagent.thinking':
    case 'subagent.tool':
    case 'subagent.complete': {
      // The record holds everything (subagents.ts). The chat's item changes only when what its group shows does: a new
      // step or token count reaches the one row that draws it, not the chat.
      const rec = noteEvent(getState().active!.storedId, type, payload)
      const id = `sub-${keyOfEvent(payload)}`
      const item = getState().active!.items.find(i => i.id === id)
      if (!item) {
        closeAssistant()
        pushItem({ kind: 'subagent', id, ...itemFields(rec) })
      } else if (item.kind === 'subagent' && itemChanged(item, rec)) patchItem(id, it => (it.kind === 'subagent' ? { ...it, ...itemFields(rec) } : it))
      break
    }
    case 'todo.updated':
      updateActive(() => ({ todos: ((payload.todos as unknown[]) || []) as never }))
      break
    case 'session.usage':
      updateActive(() => ({ usage: (payload.usage as never) ?? null }))
      {
        // The ring moves during long turns: usage that carries the context numbers needs no extra RPC.
        const u = payload.usage as Usage | undefined
        if (u?.context_max && u.context_used != null) void refreshCtx(u)
      }
      break
    case 'session.info':
      {
        // A context compression gives the chat a new stored id: link it to the old one before anything asks the app about it.
        const a = getState().active
        const sid = (payload as { stored_session_id?: unknown }).stored_session_id
        if (a && typeof sid === 'string' && sid && sid !== a.storedId) {
          noteLineage([a.storedId, sid], a.runtimeId)
          moveChat(a.storedId, sid)
          setChatOfRuntime(a.runtimeId, sid)
        }
      }
      updateActive(x => ({ info: { ...x.info, ...(payload as object) } }))
      break
    case 'session.title':
      updateActive(() => ({ title: String(payload.title || '') }))
      loadSessionsSoon()
      break
    case 'session.control.update':
      // Goal (or loop / heartbeat) state changed: keep the goal line current.
      updateActive(() => ({ goal: (payload as unknown as SessionControlUpdatePayload).control?.goal ?? null }))
      break
    case 'message.complete': {
      const p = payload as MessageCompletePayload
      updateActive(a => ({ items: a.items.filter(i => !(i.kind === 'tool' && i.status === 'generating')) }))
      canvasWritingDone()
      const openId = getState().active?.openAssistantId
      if (p.error || p.failure_reason) {
        pushItem({ kind: 'notice', id: newId('n'), text: String(p.error || p.failure_reason), level: 'error' })
      } else if (openId) {
        const finalText = typeof p.text === 'string' ? p.text : ''
        patchItem(openId, it =>
          it.kind === 'assistant' ? { ...it, text: fullReply(openId, it.text, finalText), warning: p.warning || undefined } : it
        )
      } else if (typeof p.text === 'string' && p.text.trim()) {
        const rest = finalTailForTurn(
          getState().active?.items ?? [],
          p.text,
          Boolean((p as { response_previewed?: unknown }).response_previewed)
        )
        if (rest) {
          const tag = awayNow ? { whileAway: true as const } : replayed ? { replayed: true as const } : { seen: true as const }
          pushItem({ kind: 'assistant', id: newId('a'), text: rest, reasoning: p.reasoning || '', streaming: false, at: Date.now(), ...tag })
        }
      }
      const lastId = lastAssistantId()
      closeAssistant()
      if (liveBridge.active) {
        // Live mode reads every reply itself, then goes back to listening.
        const it = getState().active?.items.find(x => x.id === lastId)
        liveBridge.onReply(p.error || p.failure_reason ? '' : it && it.kind === 'assistant' ? it.text : typeof p.text === 'string' ? p.text : '')
      }
      if (!liveBridge.active && !p.error && !p.failure_reason && autoReadFor(getState().active?.storedId) && !appInBackground()) {
        const it = getState().active?.items.find(x => x.id === lastId)
        if (it && it.kind === 'assistant' && it.text) speak(lastId ?? 'auto', it.text)
      }
      const turnSecs = turnStartSecs()
      const watching = getState().active?.storedId
      if (watching && watchingChat()) markVisit(watching, Math.max(Date.now(), latestItemAt(getState().active?.items ?? []))) // they watched the turn end
      if (watching && !p.error && !p.failure_reason) {
        touchSession(watching)
        if (!getState().sessions.some(r => r.id === watching)) loadSessionsSoon()
      }
      endTurn(getState().active?.runtimeId ?? '', p.error || p.failure_reason ? 'failed' : 'done', { usage: p.usage ?? getState().active?.usage ?? null })
      void finishTurnStats(lastId, p.usage, turnSecs)
      break
    }
    case 'review.summary':
      // Background self-improvement review (skills / memory learned from this chat), as Desktop shows it.
      pushItem({ kind: 'notice', id: newId('n'), text: String(payload.text || ''), level: 'info' })
      break
    case 'btw.complete':
      if (btwDone(String(payload.task_id || ''), String(payload.text || ''))) break
    // falls through: not ours, show it as a notice
    case 'background.complete':
      pushItem({ kind: 'notice', id: newId('n'), text: String(payload.text || payload.summary || 'Background task finished'), level: 'info' })
      break
    default:
      break
  }
})

const archivedCache = new Map<string, { at: number; rows: SessionListResult['sessions'] }>()

function invalidateArchivedCache(profile?: string): void {
  if (profile) archivedCache.delete(profile)
  else archivedCache.clear()
}

// ── archive (Hermes "hidden" sessions, same flag Desktop uses) ──
export async function setArchived(storedId: string, archived: boolean): Promise<void> {
  const profile = getState().profile
  await rpc('session.set_hidden', { session_id: storedId, hidden: archived, profile })
  invalidateArchivedCache(profile)
  if (getState().profile === profile) {
    sessionsSeq++
    if (archived) {
      const next = getState().sessions.filter(x => x.id !== storedId)
      setState({ sessions: next, sessionsLoading: false })
      writeSessionsCache(profile, next)
      if (getState().active?.profile === profile && getState().active?.storedId === storedId) startDraft()
    } else {
      sessionsListStale = true
      setState({ sessionsLoading: false })
    }
    loadSessionsSoon()
  } else if (archived) {
    removeFromSessionsCache(profile, storedId)
  }
}

/** Archived = listed with include_hidden but not in the normal list. */
export async function loadArchived(force = false): Promise<SessionListResult['sessions']> {
  const profile = getState().profile
  const cached = archivedCache.get(profile)
  if (!force && cached && Date.now() - cached.at < PANEL_VALUES_TTL_MS) return cached.rows
  const cur = getState().sessions
  let rows: SessionListResult['sessions']
  if (!sessionsListStale && !moreSessionsMayExist() && cur.length > 0) {
    const all = await rpc<SessionListResult>('session.list', { limit: 200, include_hidden: true, profile })
    const shown = new Set(cur.map(s => s.id))
    rows = (all.sessions || []).filter(s => !shown.has(s.id))
  } else {
    const [all, visible] = await Promise.all([
      rpc<SessionListResult>('session.list', { limit: 200, include_hidden: true, profile }),
      rpc<SessionListResult>('session.list', { limit: 200, profile })
    ])
    const shown = new Set((visible.sessions || []).map(s => s.id))
    rows = (all.sessions || []).filter(s => !shown.has(s.id))
  }
  if (getState().profile === profile) archivedCache.set(profile, { at: Date.now(), rows })
  return rows
}

function setUserRowId(itemId: string, rowId: number | null | undefined): void {
  if (typeof rowId !== 'number') return
  updateActive(a => ({ items: a.items.map(i => (i.id === itemId && i.kind === 'user' ? { ...i, rowId } : i)) }))
}

/** After an edit/retry Hermes may rewrite the kept turns as new rows and lists their user row ids. Kept user items
 * take them (matched from the end); one without a live id loses its cached id, so a later edit looks it up again. */
function rebindKeptRowIds(keptIds: string[], survivors: (number | null)[] | null | undefined): void {
  if (!Array.isArray(survivors)) return
  const ids = new Map<string, number | undefined>()
  keptIds.forEach((id, i) => {
    const row = survivors[survivors.length - keptIds.length + i]
    ids.set(id, typeof row === 'number' ? row : undefined)
  })
  updateActive(a => ({ items: a.items.map(i => (i.kind === 'user' && ids.has(i.id) ? { ...i, rowId: ids.get(i.id) } : i)) }))
}

/** Durable row id of the user item (the truncate target). Live items may lack one: read it from the
 * stored history, matching user turns by position (same filter as hydrate). */
async function userRowId(a: ActiveSession, itemId: string): Promise<number> {
  const users = a.items.filter(i => i.kind === 'user')
  const idx = users.findIndex(i => i.id === itemId)
  const own = users[idx]
  if (own?.kind === 'user' && typeof own.rowId === 'number') return own.rowId
  const h = await rpc<{ messages: TranscriptMessage[] }>('session.history', { session_id: a.runtimeId })
  const rows = (h.messages || []).filter(m => m.role === 'user' && m.display_kind !== 'hidden' && String(m.text ?? m.content ?? '').trim())
  // Stored history can hold older turns than the view (compression prefix): align from the end.
  const row = rows[rows.length - users.length + idx]
  if (typeof row?.row_id !== 'number') throw new Error('Could not find that message in the stored chat')
  return row.row_id
}

/** A photo of a sent message: Hermes's path for it (image.attach re-queues it) and the preview shown in the bubble. */
export interface MsgImage {
  name: string
  path: string
  url?: string
}

/** The photos of a user message that can be sent again (the ones Hermes has a path for). */
export function imagesOf(item: ChatItem): MsgImage[] {
  if (item.kind !== 'user' || !item.imagePaths) return []
  return item.imagePaths.map((p, i) => ({ name: item.images?.[i] || p.split('/').pop() || 'image', path: p, url: item.imageUrls?.[i] || undefined })).filter(x => x.path)
}

/** An attached file of a sent message that can be sent again: its chip name and the exact `@file:` ref that went out. */
export interface MsgFile {
  name: string
  ref: string
}

/** The files of a user message that can be sent again (the ones whose reference is known). */
export function filesOf(item: ChatItem): MsgFile[] {
  if (item.kind !== 'user' || !item.fileRefs) return []
  return item.fileRefs.map((ref, i) => ({ name: item.files?.[i] || ref.replace(/^@file:/, '').split('/').pop() || 'file', ref })).filter(x => x.ref)
}

/** Over the lock screen Edit and Retry ask for an unlock with sendPrompt's words. */
const RESEND_LOCKED = 'Unlock the phone to use this chat'

/** Edit / regenerate: drop the user turn `itemId` and everything after it, then send `text` in its place. The
 * message's photos go with it (re-queued with image.attach); `images` overrides them (the edit box can drop some). */
export async function resendFrom(itemId: string, text: string, images?: MsgImage[], files?: MsgFile[]): Promise<void> {
  const trimmed = text.trim()
  const a = getState().active
  if (!a || !trimmed) return
  // Over the lock screen an edit or a retry waits for an unlock, whatever the chat's access: it starts a turn and drops the
  // later ones from Hermes's history, which talking doesn't. Checked again right before the send, since the phone can lock
  // while the message's row and photos are looked up.
  const lockedOut = () => {
    askUnlock(RESEND_LOCKED)
    throw new Error(RESEND_LOCKED)
  }
  if (lockView()) lockedOut()
  if (a.running) throw new Error('Wait for the current reply to finish')
  const cut = a.items.findIndex(i => i.id === itemId)
  if (cut < 0) return
  const imgs = images ?? imagesOf(a.items[cut])
  const fls = files ?? filesOf(a.items[cut])
  // Files travel as their @file: references in front of the text, exactly like sendPrompt.
  const body = fls.length ? `${fls.map(f => f.ref).join(' ')}\n\n${trimmed}` : trimmed
  const rowId = await userRowId(a, itemId)
  const kept = a.items.slice(0, cut).filter(i => i.kind === 'user').map(i => i.id)
  const isLast = !a.items.slice(cut + 1).some(i => i.kind === 'user')
  const uid = newId('u')
  const pics = imgs.length ? { images: imgs.map(x => x.name), imagePaths: imgs.map(x => x.path), imageUrls: imgs.some(x => x.url) ? imgs.map(x => x.url || '') : undefined } : {}
  updateActive(x => ({
    items: [...x.items.slice(0, cut), { kind: 'user', id: uid, text: trimmed, at: Date.now(), seen: true, ...pics, ...(fls.length ? { files: fls.map(f => f.name), fileRefs: fls.map(f => f.ref) } : {}) }],
    ...(x.scrubMarks ? { scrubMarks: x.scrubMarks.filter(m => m.rowId < rowId) } : {}),
    ...turnSent()
  }))
  if (watchingChat()) markVisit(a.storedId, Math.max(Date.now(), latestItemAt(getState().active?.items ?? [])))
  const queued: MsgImage[] = []
  try {
    // Hermes queued the photos for the original turn only: queue them again for this one.
    for (const im of imgs) {
      await rpc('image.attach', { session_id: a.runtimeId, path: im.path })
      queued.push(im)
    }
    let r: PromptSubmitResult
    try {
      if (lockView()) lockedOut()
      r = await rpc<PromptSubmitResult>('prompt.submit', {
        session_id: a.runtimeId,
        text: body,
        surface: 'mobile',
        truncate_before_row_id: rowId,
        confirm_truncate: true,
        // Editing the first message leaves nothing before it; that's intended here.
        confirm_empty_truncate: !a.historyHasMore && !a.items.slice(0, cut).some(i => i.kind === 'user')
      })
    } catch (err) {
      if (!/no longer in session history/i.test(errText(err))) throw err
      // A failed LAST turn (model error, interrupted) is stored but never entered Hermes's live history, so Hermes
      // can't truncate to it. Nothing live needs dropping then: send the edited text as a normal prompt. Anywhere
      // else that would put the edit after the later turns, so stop and show what Hermes really holds.
      if (!isLast) throw new Error("That message isn't in this chat's history any more. Start a new chat to begin again")
      if (lockView()) lockedOut()
      r = await rpc<PromptSubmitResult>('prompt.submit', { session_id: a.runtimeId, text: body, surface: 'mobile' })
    }
    rebindKeptRowIds(kept, r?.survivor_user_row_ids)
    setUserRowId(uid, r?.user_row_id)
    noteSentActivity(a.storedId)
  } catch (err) {
    endTurn(a.runtimeId, 'not-sent')
    // Not sent: take the photos back out of Hermes's queue, or they would ride along with the next message.
    for (const im of queued) await rpc('image.detach', { session_id: a.runtimeId, path: im.path }).catch(() => {})
    // The server may have kept the old turns: reload the truth, then say why.
    await resumeSession(a.storedId).catch(() => {})
    toast(`Send failed: ${errText(err)}`, 'error', 6000)
  }
}

/** Regenerate the reply of the turn containing `itemId` (an assistant item). Over the lock screen it waits for an unlock (resendFrom). */
export async function retryTurn(itemId: string): Promise<void> {
  const a = getState().active
  if (!a) return
  const at = a.items.findIndex(i => i.id === itemId)
  for (let i = at; i >= 0; i--) {
    const it = a.items[i]
    if (it.kind === 'user') return resendFrom(it.id, it.text)
  }
  throw new Error('No message to retry')
}

/** Fork the chat into a new session holding everything up to the end of this turn, and open it. */
export async function branchAt(itemId: string): Promise<void> {
  if (lockView()) {
    askUnlock('Unlock the phone to branch a chat')
    return
  }
  const a = getState().active
  if (!a) return
  if (a.running) throw new Error('Wait for the current reply to finish')
  const at = a.items.findIndex(i => i.id === itemId)
  let end = at
  while (end + 1 < a.items.length && a.items[end + 1].kind !== 'user') end++
  // session.branch copies visible user/assistant rows with text; count those up to the end of this turn.
  const visible = (i: ChatItem) => (i.kind === 'user' || i.kind === 'assistant') && !!i.text.trim()
  const total = a.items.filter(visible).length
  const count = a.items.slice(0, end + 1).filter(visible).length
  const isPartial = count < total
  let branchCount = count
  if (a.historyHasMore && isPartial) {
    // Only a tail of the session is loaded locally; derive the absolute visible prefix count from stored history.
    const h = await rpc<{ messages: TranscriptMessage[] }>('session.history', { session_id: a.runtimeId })
    const fullTotal = hydrate(h.messages || []).filter(visible).length
    const after = a.items.slice(end + 1).filter(visible).length
    branchCount = Math.max(1, fullTotal - after)
  }
  const r = await rpc<{ stored_session_id: string; title: string }>('session.branch', {
    session_id: a.runtimeId,
    ...(isPartial ? { count: branchCount } : {})
  })
  // It holds this chat's messages, so what the app knows about this chat's phone-data reads covers it from the first moment.
  if (chatReadState(a) !== 'clear') noteLineage([a.storedId, r.stored_session_id])
  // The branch keeps the original name, with a branch icon in front (stored as a leading "⎇").
  const base = (a.title || r.title || 'New chat').replace(/^\u2387\s*/, '')
  let named = `\u2387 ${base}`
  for (let n = 1; n <= 9; n++) {
    try {
      await renameStored(r.stored_session_id, named)
      break
    } catch {
      // Hermes wants unique titles: a second branch of the same chat becomes "⎇ name 2", and so on.
      named = `\u2387 ${base} ${n + 1}`
    }
  }
  await resumeSession(r.stored_session_id)
  loadSessionsSoon()
  toast(`Branched: ${base}`)
}

// ── turn stats (tok/s, ctx) ──────────────────────────────────

/** Streamed text of the running turn. Only gaps under 2 s count as generating, so tool runs and
 * approvals don't drag the rate down. */
let stream = { chars: 0, ms: 0, last: 0, total: 0, start: 0 }

function countStream(t: string): void {
  const now = performance.now()
  stream.total += t.length
  if (stream.last && now - stream.last < 2000) {
    stream.ms += now - stream.last
    stream.chars += t.length
  }
  stream.last = now
}

/** The streamed text normally IS the final reply. If some of it was missed (the chat was opened mid-reply),
 * the final text is longer and ends with what we have: take it, unless it also repeats text shown earlier
 * in this turn (then it is the whole turn, not this reply). */
function fullReply(openId: string, streamed: string, finalText: string): string {
  if (!streamed.trim()) return finalText
  if (finalText.length <= streamed.length || !finalText.trimEnd().endsWith(streamed.trim())) return streamed
  const items = getState().active?.items ?? []
  const at = items.findIndex(i => i.id === openId)
  for (let i = at - 1; i >= 0 && items[i].kind !== 'user'; i--) {
    const it = items[i]
    if (it.kind === 'assistant' && it.text.trim() && finalText.includes(it.text.trim())) return streamed
  }
  return finalText
}

/** ~4 characters per token: a rough measure for providers that report no usage. */
const estTps = () => Math.round(stream.chars / 4 / (stream.ms / 1000))

/** When the reply arrived in one or two big chunks (no usable gaps), fall back to the whole turn's wall time. */
function wallTps(): number | null {
  const s = (performance.now() - stream.start) / 1000
  return stream.start && stream.total > 40 && s > 0.5 ? Math.max(1, Math.round(stream.total / 4 / s)) : null
}

function lastAssistantId(): string | null {
  const items = getState().active?.items || []
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'user') break
    if (it.kind === 'assistant' && it.text.trim()) return it.id
  }
  return null
}

/** Provider ctx if reported, else Hermes's own local estimate. */
export async function refreshCtx(usage?: Usage | null): Promise<Ctx | null> {
  const a = getState().active
  if (!a) return null
  let ctx: Ctx | null = null
  if (usage?.context_max && usage.context_used != null)
    ctx = { used: usage.context_used, max: usage.context_max, percent: usage.context_percent ?? (usage.context_used / usage.context_max) * 100 }
  else {
    try {
      const b = await rpc<{ context_used: number; context_max: number; context_percent: number }>('session.context_breakdown', { session_id: a.runtimeId })
      if (b.context_max) ctx = { used: b.context_used, max: b.context_max, percent: (b.context_used / b.context_max) * 100 }
    } catch {
      /* agent not built yet */
    }
  }
  if (ctx && getState().active?.runtimeId === a.runtimeId) updateActive(() => ({ ctx }))
  if (ctx) saveCtx(a.storedId, ctx)
  return ctx
}

const CTX_KEY = 'hm.ctx.v1'
const STATS_KEY = 'hm.stats.v1'

let ctxCache: Record<string, Ctx> | null = null
let ctxCacheRaw: string | null = null
let statsCache: Record<string, string> | null = null
let statsCacheRaw: string | null = null
let ctxDirty = false
let statsDirty = false
function flushStorageCache(): void {
  if (ctxDirty && ctxCache) {
    ctxDirty = false
    try {
      const raw = JSON.stringify(ctxCache)
      localStorage.setItem(CTX_KEY, raw)
      ctxCacheRaw = raw
    } catch {
      /* storage full / unavailable */
    }
  }
  if (statsDirty && statsCache) {
    statsDirty = false
    try {
      const raw = JSON.stringify(statsCache)
      localStorage.setItem(STATS_KEY, raw)
      statsCacheRaw = raw
    } catch {
      /* storage full / unavailable */
    }
  }
}

function loadCtxs(): Record<string, Ctx> {
  if (ctxDirty && ctxCache) return ctxCache
  try {
    const raw = localStorage.getItem(CTX_KEY) || ''
    if (ctxCache && raw === ctxCacheRaw) return ctxCache
    ctxCache = JSON.parse(raw || '{}') as Record<string, Ctx>
    ctxCacheRaw = raw
  } catch {
    ctxCache = {}
    ctxCacheRaw = null
  }
  return ctxCache
}

/** Remember the chat's last context fill, so its ring shows at once when the chat is reopened. */
function saveCtx(storedId: string, ctx: Ctx): void {
  const all = loadCtxs()
  delete all[storedId] // re-insert last so the cap drops the oldest
  all[storedId] = { used: ctx.used, max: ctx.max, percent: ctx.percent }
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete all[k]
  ctxDirty = true
  flushStorageCache()
}

/** The chat's last saved context fill; for chats from before it was saved, the one in its newest reply stats. */
function savedCtx(storedId: string): Ctx | null {
  const own = loadCtxs()[storedId]
  if (own?.max) return own
  const stats = loadStats()
  let best = -1, ctx: Ctx | null = null
  for (const [k, meta] of Object.entries(stats)) {
    if (!k.startsWith(`${storedId}:`)) continue
    const row = Number(k.slice(storedId.length + 1))
    const c = ctxFromStatText(meta)
    if (c && row > best) (best = row), (ctx = c)
  }
  return ctx
}

/** Summarise older turns so the chat fits the model again (session.compress). The view keeps every turn;
 * a notice marks where Hermes's own copy was shortened. Returns what happened, for a toast. */
export async function compressChat(): Promise<string> {
  const a = getState().active
  if (!a) throw new Error('No chat open')
  if (a.running) throw new Error('Wait until Hermux has finished')
  const r = await rpc<SessionCompressResult>('session.compress', { session_id: a.runtimeId }, 300_000)
  const newSid = r.info?.stored_session_id || r.stored_session_id
  noteLineage([a.storedId, r.info?.stored_session_id, r.stored_session_id], a.runtimeId) // the compressed chat has a new stored id (lineage.ts)
  if (typeof newSid === 'string' && newSid && newSid !== a.storedId) {
    moveChat(a.storedId, newSid)
    for (const k of kept) if (k.runtimeId === a.runtimeId) k.storedId = newSid
    for (const w of warm) if (w.runtimeId === a.runtimeId) w.storedId = newSid
    setChatOfRuntime(a.runtimeId, newSid)
  }
  if (r.compressed === false || r.summary?.noop || r.summary?.aborted || r.summary?.refused_would_grow) return r.message || r.summary?.headline || 'Nothing to compress'
  const b = r.before_messages, n = r.after_messages
  const text = b != null && n != null ? `Context compressed: ${b} → ${n} messages` : 'Context compressed'
  if (getState().active?.runtimeId === a.runtimeId) pushItem({ kind: 'notice', id: newId('n'), text, level: 'info' })
  await refreshCtx(r.usage)
  return text
}

// A reopened chat fills its context ring at once from the last saved figure, then from Hermes. Until the chat's
// first turn Hermes often has no agent for it and answers 0, which keeps the saved figure.
onChatOpen('context-fill', ({ chat, kind }) => {
  if (kind !== 'resume') return
  const saved = savedCtx(chat.storedId)
  if (saved) updateActive(x => (x.runtimeId === chat.runtimeId && !x.ctx ? { ctx: saved } : null))
  void refreshCtx(chat.usage)
})

onChatOpen('goal', () => void loadGoal())

/** Read the open chat's goal (Hermes's /goal) for the goal line. Never blocks opening; older Hermes builds may not have the RPC, so errors are ignored. */
export async function loadGoal(): Promise<void> {
  const a = getState().active
  if (!a) return
  const runtimeId = a.runtimeId
  try {
    const r = await rpc<SessionControlReadResult>('session.control.read', { session_id: runtimeId })
    updateActive(x => (x.runtimeId === runtimeId ? { goal: r?.control?.goal ?? null } : null))
  } catch {
    /* no goal support */
  }
}

/** Pause, resume or clear the open chat's goal, then read it again. Errors are toasted. */
export async function goalAction(action: 'goal.pause' | 'goal.resume' | 'goal.clear'): Promise<void> {
  const a = getState().active
  if (!a) return
  try {
    await rpc('session.control', { session_id: a.runtimeId, action })
    await loadGoal()
  } catch (err) {
    toast(errText(err), 'error')
  }
}

/** Seconds the open chat's running turn has lasted, null when unknown. Read before `turnStart` is cleared. */
function turnStartSecs(): number | null {
  const t = getState().active?.turnStart
  return t ? Math.max(0, (Date.now() - t) / 1000) : null
}

async function finishTurnStats(itemId: string | null, usage?: Usage | null, secs: number | null = null): Promise<void> {
  const reported = usage?.avg_tps && usage.avg_tps > 0 ? Math.round(usage.avg_tps) : null
  const tps = reported ?? (stream.ms > 400 ? estTps() : wallTps())
  await refreshCtx(usage)
  const parts = [tps ? `${reported ? '' : '~'}${tps} tok/s` : '', secs != null && secs >= 1 ? fmtDuration(secs) : ''].filter(Boolean)
  if (!itemId || !parts.length) return
  const meta = parts.join(' · ')
  patchItem(itemId, it => (it.kind === 'assistant' ? { ...it, meta } : it))
  // Persist under the turn's user message (durable row id) so reopening the chat shows it again.
  const a = getState().active
  if (!a) return
  const at = a.items.findIndex(i => i.id === itemId)
  let userId: string | null = null
  for (let i = at; i >= 0; i--) if (a.items[i].kind === 'user') { userId = a.items[i].id; break }
  if (!userId) return
  try {
    saveStat(a.storedId, await userRowId(a, userId), meta)
  } catch {
    /* no durable row: stats stay for this view only */
  }
}

function loadStats(): Record<string, string> {
  if (statsDirty && statsCache) return statsCache
  try {
    const raw = localStorage.getItem(STATS_KEY) || ''
    if (statsCache && raw === statsCacheRaw) return statsCache
    statsCache = JSON.parse(raw || '{}') as Record<string, string>
    statsCacheRaw = raw
  } catch {
    statsCache = {}
    statsCacheRaw = null
  }
  return statsCache
}

function saveStat(storedId: string, rowId: number, meta: string): void {
  const all = loadStats()
  delete all[`${storedId}:${rowId}`] // re-insert last so the cap drops the oldest
  all[`${storedId}:${rowId}`] = meta
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete all[k]
  statsDirty = true
  flushStorageCache()
}

/** Put saved turn stats back on the last reply of each turn. */
function applySavedStats(items: ChatItem[], storedId: string): ChatItem[] {
  const all = loadStats()
  const out = items.slice()
  let meta: string | undefined
  let lastReply = -1
  const flush = () => {
    if (meta && lastReply >= 0) {
      const it = out[lastReply]
      if (it.kind === 'assistant') out[lastReply] = { ...it, meta }
    }
  }
  out.forEach((it, i) => {
    if (it.kind === 'user') {
      flush()
      const saved = it.rowId != null ? all[`${storedId}:${it.rowId}`] : undefined
      meta = saved ? stripCtxStat(saved) || undefined : undefined
      lastReply = -1
    } else if (it.kind === 'assistant' && it.text.trim()) lastReply = i
  })
  flush()
  return out
}

