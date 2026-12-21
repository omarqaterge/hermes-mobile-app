// Reconciling Hermes's live `inflight` snapshot and terminal `message.complete` text with a chat's
// already-stored items, without duplicating earlier assistant commentary or cloning the user's message.
import type { SessionResumeResult } from '@hermes/shared/gateway-contract.generated'
import { newId, splitAttachments, type ChatItem } from './store'

export interface InflightOptions {
  /** True when `items` is only the newest page of a longer chat (older turns sit before index 0). */
  historyHasMore?: boolean
}

function normText(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function sameList(a?: readonly string[], b?: readonly string[]): boolean {
  const x = a ?? []
  const y = b ?? []
  return x.length === y.length && x.every((v, i) => v === y[i])
}

function skipWs(s: string, pos: number): number {
  while (pos < s.length && /\s/.test(s[pos])) pos++
  return pos
}

/** True when `pos` sits at the start of `text` or right after a newline (allowing leading horizontal spaces). */
function atLineStart(text: string, from: number, pos: number): boolean {
  if (pos <= from) return true
  for (let i = pos - 1; i >= from; i--) {
    if (text[i] === '\n') return true
    if (text[i] !== ' ' && text[i] !== '\t') return false
  }
  return from === 0 || text[from - 1] === '\n'
}

/** True when `end` sits at the end of `text` or before a newline (allowing trailing horizontal spaces). */
function atLineEnd(text: string, end: number): boolean {
  for (let i = end; i < text.length; i++) {
    if (text[i] === '\n') return true
    if (text[i] !== ' ' && text[i] !== '\t') return false
  }
  return true
}

/** Locate `seg` inside `text` at or after `from`, bounded by line starts and ends so short phrases inside a new
 *  sentence cannot false-match. */
function findSegmentAtBoundary(text: string, from: number, seg: string): number {
  let at = text.indexOf(seg, from)
  while (at >= 0) {
    if (atLineStart(text, from, at) && atLineEnd(text, at + seg.length)) return at
    at = text.indexOf(seg, at + 1)
  }
  return -1
}

/** Remove already-stored assistant commentary segments from Hermes's flat `inflight.assistant` snapshot.
 *  Hermes (`agent/stream_delivery.py`) prepends `"\n\n"` before the first streamed delta after each tool round
 *  and concatenates the whole turn into one string, while SQLite stores each iteration as its own row without
 *  those separators. Consumes each stored segment in order, tolerating whitespace/paragraph breaks, DB-ahead
 *  prefixes, and paginated pages whose start fell mid-turn. */
export function stripShownAssistant(
  rawPartial: string,
  storedSegs: readonly string[],
  truncatedTurn = false
): string {
  const text = rawPartial.replace(/\r\n?/g, '\n')
  if (!text.trim()) return ''
  if (!storedSegs.length) return text

  let pos = 0
  let matchedAny = false

  for (let i = 0; i < storedSegs.length; i++) {
    const seg = storedSegs[i].replace(/\r\n?/g, '\n').trim()
    if (!seg) continue
    const start = skipWs(text, pos)
    if (start >= text.length) return ''

    // 1. Exact next segment at cursor (after any "\n\n" / whitespace separator).
    if (text.startsWith(seg, start)) {
      pos = start + seg.length
      matchedAny = true
      continue
    }

    // 2. DB ran ahead of `inflight` (parallel REST fetch captured a completed segment while `inflight` had a prefix).
    const rest = text.slice(start).trimEnd()
    if (rest && seg.startsWith(rest)) {
      return ''
    }

    // 3. Forward scan on clean line boundaries when the page started mid-turn, the segment is long enough not to
    //    collide with incidental prose, or the next stored segment also follows immediately after it.
    const idx = findSegmentAtBoundary(text, start, seg)
    if (idx >= 0) {
      const nextSeg = storedSegs
        .slice(i + 1)
        .map(s => s.replace(/\r\n?/g, '\n').trim())
        .find(Boolean)
      const nextMatchesAfter = Boolean(nextSeg && text.startsWith(nextSeg, skipWs(text, idx + seg.length)))
      if ((!matchedAny && truncatedTurn) || seg.length >= 24 || nextMatchesAfter) {
        pos = idx + seg.length
        matchedAny = true
        continue
      }
    }
  }

  const tail = text.slice(skipWs(text, pos))
  if (!tail.trim()) return ''
  if (!matchedAny) {
    const lastSeg = storedSegs[storedSegs.length - 1]?.replace(/\r\n?/g, '\n').trim() || ''
    if (lastSeg && lastSeg.includes(tail.trim())) return ''
  }
  return tail
}

function userMatches(
  item: Extract<ChatItem, { kind: 'user' }>,
  parsed: ReturnType<typeof splitAttachments>,
  normUser: string
): boolean {
  if (normUser) return normText(item.text) === normUser
  if (parsed.images.length && sameList(item.images, parsed.images)) return true
  if (parsed.files.length && sameList(item.files, parsed.files)) return true
  return false
}

/** Opening or reconnecting to a chat while Hermes is still answering: add the question (only if it isn't already
 *  stored in this turn) and any unpersisted assistant text from the resume's `inflight` snapshot.
 *  Returns the reply's item id when its text is still streaming, so the next deltas continue it. */
export function applyInflight(
  items: ChatItem[],
  live: SessionResumeResult['inflight'],
  opts: InflightOptions = {}
): string | null {
  if (!live) return null
  const rawUser = typeof live.user === 'string' ? live.user : ''
  const parsedUser = splitAttachments(rawUser)
  const normUser = normText(parsedUser.text)
  const hasUserPayload = Boolean(normUser || parsedUser.images.length || parsedUser.files.length)
  const hiddenUser = live.display_kind === 'hidden'
  const corrections = new Set(
    (live.corrections ?? [])
      .map(c => normText(splitAttachments(String(c || '')).text))
      .filter(Boolean)
  )

  let lastUser = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'user') {
      lastUser = i
      break
    }
  }

  let turnStart = lastUser
  let truncatedTurn = false

  if (hasUserPayload && !hiddenUser) {
    let found = -1

    // 1. Normal stored turn: the last user item matches `live.user` (after attachment/whitespace normalization).
    if (lastUser >= 0 && userMatches(items[lastUser] as Extract<ChatItem, { kind: 'user' }>, parsedUser, normUser)) {
      found = lastUser
    }

    // 2. Mid-turn `/steer`: Hermes stores steer rows as `role: "user"` after the original prompt while
    //    `live.user` still holds the original prompt and `live.corrections` lists the steers.
    if (found < 0 && lastUser > 0) {
      for (let i = lastUser - 1; i >= 0; i--) {
        const it = items[i]
        if (it.kind !== 'user') continue
        if (!userMatches(it, parsedUser, normUser)) continue
        const laterUsers = items
          .slice(i + 1)
          .filter((x): x is Extract<ChatItem, { kind: 'user' }> => x.kind === 'user')
        const allAreCorrections =
          corrections.size > 0 && laterUsers.every(u => corrections.has(normText(u.text)))
        if (allAreCorrections) {
          found = i
          break
        }
        // Fallback for older Hermes builds without `inflight.corrections`: stored commentary after `i` matches
        // the start of `live.assistant`, proving `i` is the live turn.
        const segsAfter = items
          .slice(i + 1)
          .filter((x): x is Extract<ChatItem, { kind: 'assistant' }> => x.kind === 'assistant' && Boolean(x.text.trim()))
          .map(x => x.text)
        if (segsAfter.length && typeof live.assistant === 'string' && live.assistant.trim()) {
          const firstSeg = segsAfter[0].replace(/\r\n?/g, '\n').trim()
          const rawAsst = live.assistant.replace(/\r\n?/g, '\n').trimStart()
          if (firstSeg.length >= 16 && (rawAsst.startsWith(firstSeg) || firstSeg.startsWith(rawAsst))) {
            found = i
            break
          }
        }
      }
    }

    // 3. Skill / routed slash command: stored row uses display text (e.g. "/my-skill") while `live.user` holds
    //    the expanded prompt with `display_kind: "skill"`.
    if (found < 0 && lastUser >= 0 && live.display_kind === 'skill') {
      const stored = items[lastUser] as Extract<ChatItem, { kind: 'user' }>
      if (stored.text.trim().startsWith('/')) found = lastUser
    }

    // 4. Paginated history cutoff: the latest page starts mid-turn (no user message on the page, or only mid-turn
    //    steers on the page). The original prompt sits on an earlier page — never clone it at the bottom.
    const onlyCorrectionsOnPage =
      lastUser >= 0 &&
      corrections.size > 0 &&
      items
        .filter((x): x is Extract<ChatItem, { kind: 'user' }> => x.kind === 'user')
        .every(u => corrections.has(normText(u.text)))

    if (found < 0 && opts.historyHasMore && items.length > 0 && (lastUser < 0 || onlyCorrectionsOnPage)) {
      turnStart = -1
      truncatedTurn = true
    } else if (found >= 0) {
      turnStart = found
    } else {
      const imagePaths = parsedUser.images.length
        ? [...rawUser.matchAll(/^@image:(.+)$/gm)].map(m => m[1].trim())
        : undefined
      items.push({
        kind: 'user',
        id: newId('u'),
        text: parsedUser.text,
        ...(parsedUser.images.length ? { images: parsedUser.images } : {}),
        ...(imagePaths?.length ? { imagePaths } : {}),
        ...(parsedUser.files.length ? { files: parsedUser.files, fileRefs: parsedUser.fileRefs } : {})
      })
      turnStart = items.length - 1
    }
  } else if (lastUser < 0 && opts.historyHasMore && items.length > 0) {
    turnStart = -1
    truncatedTurn = true
  }

  const storedSegs = items
    .slice(turnStart + 1)
    .filter((i): i is Extract<ChatItem, { kind: 'assistant' }> => i.kind === 'assistant' && Boolean(i.text.trim()))
    .map(i => i.text)

  const partial = stripShownAssistant(live.assistant || '', storedSegs, truncatedTurn)
  if (!partial.trim()) return null
  const id = newId('a')
  items.push({ kind: 'assistant', id, text: partial, reasoning: '', streaming: Boolean(live.streaming) })
  return live.streaming ? id : null
}

/** When `message.complete` arrives with no open streaming reply (`openAssistantId == null`), decide whether
 *  `finalText` still needs a new assistant item or was already rendered in the current turn. */
export function finalTailForTurn(
  items: readonly ChatItem[],
  finalText: string,
  responsePreviewed = false
): string {
  const trimmed = finalText.trim()
  if (!trimmed) return ''
  let lastUser = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'user') {
      lastUser = i
      break
    }
  }
  const tailItems = items.slice(lastUser + 1)
  const storedSegs = tailItems
    .filter((i): i is Extract<ChatItem, { kind: 'assistant' }> => i.kind === 'assistant' && Boolean(i.text.trim()))
    .map(i => i.text)
  if (!storedSegs.length) return finalText

  const last = tailItems[tailItems.length - 1]
  if (last?.kind === 'assistant' && normText(last.text) === normText(finalText)) return ''

  if (responsePreviewed || storedSegs.length >= 2) {
    const rest = stripShownAssistant(finalText, storedSegs, false)
    return rest.trim() ? rest : ''
  }
  return finalText
}
