// Server-side paginated chat history (GET /api/sessions/{id}/messages?limit=51&offset=0&order=latest&include_compacted=true).
// Pure helpers for normalizing Hermes REST wire rows into TranscriptMessage[], parsing Hermes's real offset
// pagination metadata (with overfetch-by-1 and order-echo guards), deduplicating prepended pages, and merging
// reconnect tails without wiping already-loaded older pages.
import type { TranscriptMessage } from '@hermes/shared/gateway-contract.generated'
import { addsToScreen, type ChatItem } from './store'

/** Messages shown per REST page on chat open and on each "Load earlier messages" request. */
export const HISTORY_PAGE_SIZE = 50

/** Upper bound on older pages fetched automatically when jumping to a global message-search hit. */
export const MAX_JUMP_PAGES = 8

/** Maximum rows requested in a single page when jumping via the scrubber (leaves 1 slot for the +1 sentinel under Hermes's 500-row cap). */
export const MAX_SCRUB_PAGE_SIZE = 499

/** Extra rows loaded above an unloaded scrubber target so surrounding turns are present and the top sentinel stays off-screen. */
export const SCRUB_LOAD_BUFFER = 24

/** Upper bound on pages fetched automatically when jumping to an unloaded scrubber mark. */
export const MAX_SCRUB_PAGES = 20

/** Row count to request in the next `order=latest` page to reach an unloaded scrubber mark at `fromEnd`. */
export function scrubPageSize(currentOffset: number, fromEnd?: number, minPageSize = HISTORY_PAGE_SIZE): number {
  const min = Math.min(MAX_SCRUB_PAGE_SIZE, Math.max(1, Math.floor(minPageSize)))
  if (typeof fromEnd !== 'number' || !Number.isFinite(fromEnd) || fromEnd <= 0) return min
  const needed = Math.ceil(fromEnd) + SCRUB_LOAD_BUFFER - Math.max(0, Math.floor(currentOffset))
  return Math.min(MAX_SCRUB_PAGE_SIZE, Math.max(min, needed))
}

export interface HistoryPagination {
  limit?: number
  offset?: number
  order?: string
  returned?: number
}

export interface HistoryPageResponse {
  session_id?: string
  profile?: string
  messages?: unknown
  pagination?: HistoryPagination | null
}

export interface ParsedHistoryPage {
  messages: TranscriptMessage[]
  hasMore: boolean
  nextOffset: number | null
}

/** REST path for one latest-order transcript page (profile= is appended by caller or api()).
 *  Requests `limit + 1` rows (capped at Hermes's 500-row ceiling) so exact-multiple chats do not show a dead button. */
export function messagesEndpoint(storedId: string, offset = 0, limit = HISTORY_PAGE_SIZE): string {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)) + 1)
  const safeOffset = Math.max(0, Math.floor(offset))
  return `/api/sessions/${encodeURIComponent(storedId)}/messages?limit=${safeLimit}&offset=${safeOffset}&order=latest&include_compacted=true`
}

const TEXT_PART_KINDS = new Set(['text', 'input_text', 'output_text'])
const IMAGE_PART_KINDS = new Set(['image_url', 'input_image', 'image'])
const AUDIO_PART_KINDS = new Set(['input_audio', 'audio'])

function partToText(part: unknown): string {
  if (typeof part === 'string') return part
  if (!part || typeof part !== 'object') return ''
  const p = part as Record<string, unknown>
  if (typeof p.text === 'string') return p.text
  const kind = typeof p.type === 'string' ? p.type : ''
  if (TEXT_PART_KINDS.has(kind)) return typeof p.content === 'string' ? p.content : ''
  if (IMAGE_PART_KINDS.has(kind)) return '[image]'
  if (AUDIO_PART_KINDS.has(kind)) return '[audio]'
  if (kind) return `[${kind}]`
  return ''
}

function coerceContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const out: string[] = []
    for (const part of content) {
      const rendered = partToText(part)
      if (!rendered) continue
      const kind = part && typeof part === 'object' ? String((part as { type?: unknown }).type || '') : ''
      out.push(kind && !TEXT_PART_KINDS.has(kind) && out.length ? `\n${rendered}` : rendered)
    }
    return out.join('')
  }
  if (content && typeof content === 'object') return partToText(content)
  return ''
}

function parseToolArgs(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function previewFromArgs(args: Record<string, unknown> | null): string | undefined {
  if (!args) return undefined
  for (const key of ['command', 'path', 'file_path', 'query', 'pattern', 'url', 'goal', 'prompt']) {
    const v = args[key]
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 80)
  }
  return undefined
}

/** Convert Hermes REST `/api/sessions/{id}/messages` wire rows (as_wire_row + display projection) or already-shaped
 *  gateway TranscriptMessage rows into TranscriptMessage[] ready for `hydrate()`. */
export function normalizeRestMessages(raw: unknown[]): TranscriptMessage[] {
  const out: TranscriptMessage[] = []
  const toolCalls = new Map<string, { name: string; args: Record<string, unknown> | null }>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const m = entry as Record<string, unknown>
    const role = typeof m.role === 'string' ? m.role : ''
    if (role !== 'user' && role !== 'assistant' && role !== 'tool' && role !== 'system') continue

    // Index assistant tool_calls before any hidden filter so their tool rows keep name + args (same as session_history.py).
    if (role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (!tc || typeof tc !== 'object') continue
        const rec = tc as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
        const tcId = typeof rec.id === 'string' ? rec.id : ''
        const fnName = typeof rec.function?.name === 'string' ? rec.function.name : ''
        if (tcId && fnName) toolCalls.set(tcId, { name: fnName, args: parseToolArgs(rec.function?.arguments) })
      }
    }

    const displayKind = typeof m.display_kind === 'string' ? m.display_kind : undefined
    if (displayKind === 'hidden') continue

    const rowId = typeof m.row_id === 'number' ? m.row_id : typeof m.id === 'number' ? m.id : undefined
    const timestamp = typeof m.timestamp === 'number' && m.timestamp > 0 ? m.timestamp : undefined

    if (role === 'tool') {
      const tcId = typeof m.tool_call_id === 'string' ? m.tool_call_id : undefined
      const linked = tcId ? toolCalls.get(tcId) : undefined
      const name =
        (typeof m.name === 'string' && m.name) ||
        linked?.name ||
        (typeof m.tool_name === 'string' && m.tool_name) ||
        'tool'
      const args = parseToolArgs(m.args) ?? linked?.args ?? null
      const context =
        (typeof m.context === 'string' && m.context) ||
        previewFromArgs(args)
      out.push({
        role: 'tool',
        name,
        ...(tcId ? { tool_call_id: tcId } : {}),
        ...(context ? { context } : {}),
        ...(args ? { args } : {}),
        ...(timestamp != null ? { timestamp } : {}),
        ...(rowId != null ? { row_id: rowId } : {}),
        ...(m.display_metadata !== undefined ? { display_metadata: m.display_metadata } : {}),
        ...(Array.isArray(m.labels) ? { labels: m.labels as TranscriptMessage['labels'] } : {})
      })
      continue
    }

    const rawText =
      typeof m.text === 'string'
        ? m.text
        : m.display_content !== undefined && m.display_content !== null
          ? coerceContentText(m.display_content)
          : coerceContentText(m.content)

    // Untyped "[System: …]" user rows are gateway recovery scaffolding, never user bubbles.
    if (role === 'user' && !displayKind && rawText.trimStart().startsWith('[System:')) continue

    const reasoning =
      (typeof m.reasoning === 'string' && m.reasoning) ||
      (typeof m.reasoning_content === 'string' && m.reasoning_content) ||
      undefined

    out.push({
      role,
      text: rawText,
      ...(reasoning ? { reasoning } : {}),
      ...(timestamp != null ? { timestamp } : {}),
      ...(rowId != null ? { row_id: rowId } : {}),
      ...(displayKind ? { display_kind: displayKind } : {}),
      ...(m.display_metadata !== undefined ? { display_metadata: m.display_metadata } : {})
    })
  }
  return out
}

/** Validate and parse a `GET /api/sessions/{id}/messages` JSON response; null when malformed or when an older
 *  backend ignored `order=latest` and returned a full oldest-order page (caller falls back to full resume). */
export function parseHistoryPage(
  res: HistoryPageResponse | null | undefined,
  requestedOffset = 0,
  pageSize = HISTORY_PAGE_SIZE
): ParsedHistoryPage | null {
  if (!res || typeof res !== 'object' || !Array.isArray(res.messages)) return null
  const pag = res.pagination
  // Pre-paging Hermes omits `pagination` and returns the complete transcript one-shot.
  if (!pag) {
    return { messages: normalizeRestMessages(res.messages), hasMore: false, nextOffset: null }
  }
  const reqOffset = typeof pag.offset === 'number' && pag.offset >= 0 ? pag.offset : Math.max(0, Math.floor(requestedOffset))
  // Order-echo guard: older Hermes backends silently drop `order=latest` and serve from the oldest end.
  if (pag.order !== 'latest') {
    if (reqOffset === 0 && typeof pag.limit === 'number' && res.messages.length < pag.limit) {
      return { messages: normalizeRestMessages(res.messages), hasMore: false, nextOffset: null }
    }
    return null
  }
  // When the backend enforced a limit <= pageSize (no sentinel row), fall back to full-page check.
  if (typeof pag.limit === 'number' && pag.limit > 0 && pag.limit <= pageSize) {
    const hasMore = res.messages.length >= pag.limit
    return {
      messages: normalizeRestMessages(res.messages),
      hasMore,
      nextOffset: hasMore ? reqOffset + res.messages.length : null
    }
  }
  // Normal overfetch-by-1 path: receiving > pageSize rows proves an older page exists; drop the oldest sentinel row.
  const hasMore = res.messages.length > pageSize
  const kept = hasMore ? res.messages.slice(res.messages.length - pageSize) : res.messages
  return {
    messages: normalizeRestMessages(kept),
    hasMore,
    nextOffset: hasMore ? reqOffset + pageSize : null
  }
}

function itemKey(it: ChatItem): string {
  if (it.kind === 'tool') return `t:${it.id}`
  if (it.kind === 'subagent') return `s:${it.id}`
  if ('rowId' in it && typeof it.rowId === 'number') return `${it.kind[0]}:${it.rowId}`
  return ''
}

/** Prepend `older` items before `existing`, dropping any overlap by durable row id / tool call id
 *  while preserving existing item references and React keys. */
export function mergePrependedItems(older: ChatItem[], existing: ChatItem[]): ChatItem[] {
  if (!older.length) return existing
  const seen = new Set<string>()
  for (const it of existing) {
    const k = itemKey(it)
    if (k) seen.add(k)
  }
  const prefix: ChatItem[] = []
  for (const it of older) {
    const k = itemKey(it)
    if (k && seen.has(k)) continue
    if (k) seen.add(k)
    prefix.push(it)
  }
  return prefix.length ? [...prefix, ...existing] : existing
}

/** Reconcile a fresh tail page from Hermes against the currently shown items on a same-chat reconnect.
 *  Keeps earlier pages already loaded by the user, and avoids replacing the screen when nothing new arrived. */
export function mergeReconnectTail(
  prevItems: ChatItem[],
  freshTail: ChatItem[]
): { items: ChatItem[]; changed: boolean; keptEarlier: boolean } {
  if (!prevItems.length) return { items: freshTail, changed: freshTail.length > 0, keptEarlier: false }
  if (!freshTail.length) return { items: prevItems, changed: false, keptEarlier: true }

  // Find the first durable item in freshTail that already appears in prevItems so we can compare only the tail.
  let overlapPrev = -1
  let overlapFresh = -1
  const prevIndex = new Map<string, number>()
  prevItems.forEach((it, idx) => {
    const k = itemKey(it)
    if (k && !prevIndex.has(k)) prevIndex.set(k, idx)
  })
  for (let j = 0; j < freshTail.length; j++) {
    const k = itemKey(freshTail[j])
    if (k && prevIndex.has(k)) {
      overlapPrev = prevIndex.get(k)!
      overlapFresh = j
      break
    }
  }

  if (overlapPrev >= 0) {
    const prevTail = prevItems.slice(overlapPrev)
    const freshSlice = freshTail.slice(overlapFresh)
    if (!addsToScreen(freshSlice, prevTail)) {
      return { items: prevItems, changed: false, keptEarlier: true }
    }
    const prefix = prevItems.slice(0, overlapPrev)
    if (!prefix.length) {
      return { items: freshTail, changed: true, keptEarlier: false }
    }
    if (overlapFresh === 0) {
      return {
        items: mergePrependedItems(prefix, freshTail),
        changed: true,
        keptEarlier: true
      }
    }
    // `freshTail` has items before the first shared durable anchor (typically live-streamed assistant
    // replies or optimistic user rows that lacked `rowId` in `prevItems`). Never prepend `prefix` in front
    // of the full `freshTail`, or every un-keyed item before the anchor would appear twice.
    const prefixHasDurable = prefix.some(it => Boolean(itemKey(it)))
    const freshBefore = freshTail.slice(0, overlapFresh)
    const userCount = (arr: ChatItem[]) => arr.filter(i => i.kind === 'user').length
    if (!prefixHasDurable && userCount(freshBefore) >= userCount(prefix)) {
      return { items: freshTail, changed: true, keptEarlier: false }
    }
    return {
      items: mergePrependedItems(prefix, freshSlice),
      changed: true,
      keptEarlier: true
    }
  }

  if (!addsToScreen(freshTail, prevItems)) {
    return { items: prevItems, changed: false, keptEarlier: true }
  }
  return { items: freshTail, changed: true, keptEarlier: false }
}
