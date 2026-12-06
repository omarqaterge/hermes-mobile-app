// What the page itself adds to the diagnostic log (diaglog.ts): the shape of page errors, unhandled promise failures,
// console errors and error toasts, never their words, because those can hold the user's own text. It also knows the open
// chat's text, for the scrubber to take out.
import { logEvent, stackFrames } from './diaglog'
import { getState, subscribe } from './store'

const CHAT_ITEMS = 300 // of the open chat, checked against the log

/** The title and latest messages of the open chat, to keep out of the log. */
export function openChatText(): string[] {
  const a = getState().active
  return [a?.title || '', ...(a?.items || []).slice(-CHAT_ITEMS).map(i => ('text' in i && typeof i.text === 'string' ? i.text : ''))]
}

/** An error's type and where it happened, never its words. */
const keepError = (event: string, e: unknown, fallbackAt?: string): void => {
  if (e instanceof Error) logEvent('web', event, { type: e.name, at: stackFrames(e) })
  else if (fallbackAt && fallbackAt !== 'none') logEvent('web', event, { type: 'not_an_error', at: fallbackAt })
  else logEvent('web', event, { type: 'not_an_error' })
}

/** Script file:line:col from an ErrorEvent whose `error` is null (never full paths or words). */
const eventLocation = (e: ErrorEvent): string | undefined => {
  const m = /([\w.-]+\.(?:js|mjs|ts|tsx|html))(?:[?#].*)?$/.exec(e.filename || '')
  return m && e.lineno > 0 ? `${m[1]}:${e.lineno}:${e.colno || 0}` : undefined
}

let started = false
/** Starts collecting (main.tsx, once). */
export function startAppLog(): void {
  if (started) return
  started = true
  window.addEventListener('error', e => keepError('js_error', e.error, eventLocation(e)))
  window.addEventListener('unhandledrejection', e => keepError('js_error', e.reason))
  const orig = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    const err = args.find(a => a instanceof Error)
    keepError('console_error', err, err ? undefined : stackFrames(new Error(), 1))
    orig(...args)
  }
  let toastSeen = 0
  subscribe(() => {
    for (const t of getState().toasts) {
      if (t.id <= toastSeen) continue
      toastSeen = t.id
      if (t.level === 'error') logEvent('web', 'error_toast')
    }
  })
}
