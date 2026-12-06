// The page's side of the diagnostic log: what happened, never what was said. An event is an area, a name and short
// fields; each part is checked here and again in DiagLog.java, so free text (a message, a path, an error's words) can't
// get in. In the app events are kept on the phone by DiagLog.java, so they outlive a crash; in a plain browser (the
// browser tests, development) they stay in memory. Nothing here sends anything: see diagnostics.ts.
import { diagBridge, isNative } from './bridge'

const NAME = /^[a-z][a-z0-9_]{0,23}$/
const VALUE = /^[A-Za-z0-9_.:+-]{1,32}$/
const MAX_STACK = 400
const STACK = /^[A-Za-z0-9_.:$<>,-]{1,400}$/ // only for `at`: file:line:column,file:line:column
const OFF = 'hm.diagOff'
const MAX_MEMORY = 300
const SLOW_RPC_MS = 10_000
const memory: string[] = []

export type Fields = Record<string, string | number | boolean | null | undefined>

function offInBrowser(): boolean {
  try {
    return localStorage.getItem(OFF) === '1'
  } catch {
    return false
  }
}

/** Fields as ["name", "value", …], each checked; the wrong shape becomes "?". */
export function checkedFields(fields: Fields): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(fields)) {
    if (v == null || out.length >= 16) continue
    const text = String(v)
    out.push(NAME.test(k) ? k : 'unknown', (k === 'at' ? STACK : VALUE).test(text) ? text : '?')
  }
  return out
}

/** Adds one event. Never throws. */
export function logEvent(area: string, event: string, fields: Fields = {}): void {
  try {
    const flat = checkedFields(fields)
    const a = NAME.test(area) ? area : 'unknown'
    const e = NAME.test(event) ? event : 'unknown'
    if (isNative) {
      diagBridge.event(a, e, flat)
      return
    }
    if (offInBrowser()) return
    const parts = flat.reduce<string[]>((all, p, i) => (i % 2 ? [...all.slice(0, -1), `${all[all.length - 1]}=${p}`] : [...all, p]), [])
    const at = new Date().toISOString()
    memory.push(`${at.slice(5, 10)} ${at.slice(11, 19)} ${[a, e, ...parts].join(' ')}`)
    if (memory.length > MAX_MEMORY) memory.splice(0, memory.length - MAX_MEMORY)
  } catch {
    /* logging must never get in the way */
  }
}

/** A plain browser's events. */
export const memoryEvents = (): string[] => [...memory]
export const clearMemoryEvents = (): void => {
  memory.length = 0
  resetConnLog()
}

/** Where an error happened (in the app that's index.html: the whole page is one file): script file names and places, up to 6, only from the stack's "at" lines: the first lines
 *  hold the error's words, which can look like a place too. Bounded to MAX_STACK so a long name is cut, not turned into "?". */
export function stackFrames(e: Error, skip = 0): string {
  const out: string[] = []
  let len = 0
  const frames = (e.stack || '').split('\n').filter(l => /^\s+at\s/.test(l))
  for (const line of frames.slice(skip)) {
    const m = /([\w.-]+\.(?:js|mjs|ts|tsx|html)):(\d+):(\d+)\)?\s*$/.exec(line)
    if (!m) continue
    const f = `${m[1]}:${m[2]}:${m[3]}`
    if (out.includes(f)) continue
    const next = len + (out.length ? 1 : 0) + f.length
    if (next > MAX_STACK) break
    out.push(f)
    len = next
    if (out.length === 6) break
  }
  return out.join(',') || 'none'
}

/** Fixed failure class of a gateway connect() error (never free text from the message). */
export function classifyConnectError(err: unknown): { why: string; code?: number; error?: string } {
  const msg = err instanceof Error ? err.message : ''
  if (msg.includes('WebSocket error before open')) return { why: 'before_open' }
  const close = /WebSocket closed during handshake:\s*code\s+(\d{1,5})\b/.exec(msg)
  if (close) return { why: 'handshake_close', code: Number(close[1]) }
  if (/no WebSocket open within \d+ ms/.test(msg)) return { why: 'timeout' }
  if (msg.includes('requires a ws:// or wss:// URL')) return { why: 'bad_url' }
  return { why: 'other', error: err instanceof Error ? err.name : 'other' }
}

let downSince = 0
let attempts = 0
let pendingCloseCode: number | null = null
let pendingCloseReason: string | null = null
const seenConnFails = new Set<string>()
const seenCloseCodes = new Set<number>()

/** Clears outage tracking so a cleared log or a new connection starts fresh. */
export function resetConnLog(): void {
  downSince = 0
  attempts = 0
  pendingCloseCode = null
  pendingCloseReason = null
  seenConnFails.clear()
  seenCloseCodes.clear()
}

/** Reason for the immediately following client.invalidate() (e.g. 'heartbeat', 'ping_failed'). */
export function noteCloseReason(why: string): void {
  pendingCloseReason = why
}

/** WebSocket CloseEvent code: folded into `conn lost` when closing from open, or logged once per distinct code during an outage. */
export function noteWsClose(code: number): void {
  if (!Number.isInteger(code) || code < 0 || code > 9999) return
  if (!downSince) {
    pendingCloseCode = code
    return
  }
  if (seenCloseCodes.has(code)) return
  seenCloseCodes.add(code)
  logEvent('conn', 'ws_close', { code })
}

/** A failed connect() or missing token: logged once per distinct failure class per outage (never free text). */
export function noteConnFail(errOrWhy: unknown): void {
  const info = typeof errOrWhy === 'string' ? { why: errOrWhy } : classifyConnectError(errOrWhy)
  const key = `${info.why}:${info.code ?? ''}:${info.error ?? ''}`
  if (seenConnFails.has(key)) return
  seenConnFails.add(key)
  logEvent('conn', 'connect_failed', info)
}

/** A change of the connection, once per outage: how long it was down, and how many tries that took. */
export function noteConn(conn: string): void {
  if (conn === 'open') {
    if (downSince) logEvent('conn', 'open', { down_s: Math.round((Date.now() - downSince) / 1000), tries: attempts })
    else logEvent('conn', 'open', { first: true })
    resetConnLog()
  } else if (conn === 'closed' || conn === 'error') {
    attempts++
    const code = pendingCloseCode
    const why = pendingCloseReason
    pendingCloseCode = null
    pendingCloseReason = null
    if (!downSince) {
      downSince = Date.now()
      const fields: Fields = { state: conn }
      if (code != null) {
        fields.code = code
        seenCloseCodes.add(code)
      }
      if (why) fields.why = why
      logEvent('conn', 'lost', fields)
    } else if (code != null && !seenCloseCodes.has(code)) {
      seenCloseCodes.add(code)
      logEvent('conn', 'ws_close', { code })
    }
  }
}

/** Client-side gateway RPC error classification (fixed codes only; never message words). */
function rpcErrorCode(err: unknown): string | number {
  const e = err as { code?: unknown; name?: unknown; message?: unknown }
  if (typeof e?.code === 'number' || typeof e?.code === 'string') return e.code
  if (err instanceof Error && err.name === 'Error') {
    if (err.message === 'gateway not connected') return 'not_connected'
    if (/^WebSocket (?:closed|heartbeat\b)/.test(err.message)) return 'ws_closed'
    if (/^request timed out\b/.test(err.message)) return 'timeout'
  }
  return typeof e?.name === 'string' ? e.name : 'other'
}

/** A failed or slow gateway call: the method's name, how long it took and the error's code; never its parameters or words. */
export function noteRpc(method: string, ms: number, err?: unknown): void {
  if (err !== undefined) {
    logEvent('rpc', 'fail', { method, ms, code: rpcErrorCode(err) })
  } else if (ms >= SLOW_RPC_MS) logEvent('rpc', 'slow', { method, ms })
}

/** A dashboard path's first part after the base (`canvas`, `skills`): later parts and the query can hold names. */
export function routeName(path: string): string {
  const parts = path.split(/[?#]/)[0].split('/').filter(Boolean)
  const first = parts[0] === 'api' ? (parts[1] === 'plugins' ? parts[3] : parts[1]) : parts[0]
  return first && /^[a-z][a-z0-9_-]{0,23}$/.test(first) ? first : 'other'
}
