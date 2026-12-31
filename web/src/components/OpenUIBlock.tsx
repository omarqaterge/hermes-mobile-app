import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { BlockHandle, BlockProps, OpenUIApi } from '../openui-entry' // types only: erased, OpenUI stays lazy
import { runLazy } from '../lazy'
import { actionMessage, isCommandText, loadUiState, safeHttpUrl, saveUiState, type UiAction } from '../openui-msg'
import { guardedCall, makeToolClient } from '../openui-query'
import { api } from '../api'
import { haptic } from '../bridge'
import { dropRemoteStrings, openChecked, useGuard } from '../phone-data-taint'
import { sendPrompt } from '../gateway'
import { getState, toast } from '../store'
import { screenChat } from '../chatview'
import { hashText } from '../tasks'
import { Icon } from './icons'

/** Set by Markdown: is the message still streaming, and may its buttons send (chat replies only, not canvas/files). */
export const OpenUICtx = createContext({ streaming: false, interactive: false })

function getOpenUI(): Promise<OpenUIApi> {
  if (!import.meta.env.DEV) return runLazy<OpenUIApi>('hm-openui', '__hmOpenUI')
  // react-lang mounts OpenUI's devtools from a CDN in development builds; this flag says "already mounted".
  ;(globalThis as Record<symbol, unknown>)[Symbol.for('openui.devtools.autoMount')] = true
  return import('../openui-entry').then(() => (window as unknown as { __hmOpenUI: OpenUIApi }).__hmOpenUI)
}

/** The sites of a card's held pictures, as the line under it names them: three at most, then how many more. */
export const siteList = (sites: string[]): string =>
  sites.length <= 3 ? sites.join(', ') : `${sites.slice(0, 3).join(', ')} and ${sites.length - 3} more`

/** Parser results that mean "nothing to draw": show the code instead. */
const FATAL = new Set(['parse-failed', 'parse-exception', 'no-root'])

const themeKind = (): 'light' | 'dark' | 'oled' => {
  const t = document.documentElement.dataset.theme
  return t === 'light' ? 'light' : t === 'oled' ? 'oled' : 'dark'
}
function useThemeKind() {
  const [kind, setKind] = useState(themeKind)
  useEffect(() => {
    const o = new MutationObserver(() => setKind(themeKind()))
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => o.disconnect()
  }, [])
  return kind
}

const chatId = () => screenChat(getState()) // while a chat opens, the screen shows IT (active is still the previous chat)

/** A ```openui-lang block: OpenUI draws it (lazy bundle, own shadow root); `fallback` shows if it can't. */
export function OpenUIBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const { streaming, interactive } = useContext(OpenUICtx)
  const guarded = useGuard()
  const guard = useRef(guarded)
  guard.current = guarded
  const shown = guarded ? dropRemoteStrings(code) : code // a card's image components must not fetch an address in this chat
  // Web pictures wait for a tap in every chat, as in replies (Media's RemoteHold): the lazy bundle empties every web
  // address in the card's evaluated props (openui-hold.ts) while `holdImages`, and reports the sites it left out. After a
  // phone-data read they stay held, with no tap (the shell refuses them anyway).
  const [loadPics, setLoadPics] = useState(false)
  const [heldSites, setHeldSites] = useState<string[]>([])
  const holdImages = guarded || !loadPics
  const heldImages = shown !== code || (guarded && heldSites.length > 0)
  const kind = useThemeKind()
  const mode = kind === 'light' ? 'light' : 'dark'
  const oled = kind === 'oled'
  const host = useRef<HTMLDivElement>(null)
  const handle = useRef<BlockHandle | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [partial, setPartial] = useState(false)
  const live = useRef({ streaming, interactive })
  live.current = { streaming, interactive }
  const key = streaming ? '' : `${chatId()}:${hashText(code)}`
  const initial = useRef(key ? loadUiState(key) : undefined) // a reopened chat: what you typed before
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Query() live data: read-only tools through the plugin (POST /openui/call). Answers are saved with the card's
  // state for 15 min and one card makes at most 30 calls (openui-query.ts), so a refresh interval can't poll forever.
  const tools = useRef<ReturnType<typeof makeToolClient> | null>(null)
  tools.current ||= makeToolClient(
    // After a phone-data read a card can't send its arguments out (web_search): its call carries no chat for the plugin's ask.
    guardedCall((name, args) => api('POST', '/api/plugins/hermes-mobile/openui/call', { name, args }, { profile: false }), () => guard.current),
    chatId, // read at call time: a chat created by this very reply has no stored id when the card first mounts
    { load: loadUiState, save: (k, v, at) => saveUiState(k, v, at) }
  )

  const onAction = (e: UiAction) => {
    if (e.type === 'open_url') {
      const url = safeHttpUrl(e.params?.url)
      if (url) void openChecked(url, guard.current) // after a phone-data read: the address is shown first
      else toast('That link can’t be opened', 'error')
      return
    }
    if (e.type !== 'continue_conversation') return // the chat library has no custom actions
    if (!live.current.interactive) return toast('Open the chat to use this')
    if (getState().active?.running) return toast('Hermux is still answering. Try again when it’s done')
    const text = actionMessage(e)
    if (!text) return
    // A card is written by the agent: its text must never be a command (/yolo would turn on Full access under a
    // label that hides it), so any text that starts with "/" (after spaces and invisible characters) is refused.
    if (isCommandText(text)) return toast('Cards can’t run commands. Type the command yourself.', 'error')
    haptic()
    sendPrompt(text).catch(err => toast(err instanceof Error ? err.message : String(err), 'error'))
  }

  const props = (): BlockProps => ({
    code: shown,
    streaming,
    mode,
    oled,
    initialState: initial.current,
    toolProvider: tools.current,
    holdImages,
    onHeld: setHeldSites,
    onAction: e => onAction(e as UiAction),
    onState: s => {
      if (!key) return
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => saveUiState(key, s), 400) // one write per pause in typing
    },
    onErrors: errs => {
      if (live.current.streaming) return
      const hard = errs.filter(e => (e as { severity?: string }).severity !== 'warning')
      if (hard.some(e => FATAL.has(e.code))) setFailed(true)
      setPartial(hard.length > 0)
    }
  })
  // The bundle loads asynchronously (the first card parses ~4 MB): mount with the props of the render that is
  // current THEN, not the first one, or a reply that finished streaming meanwhile would stay half drawn.
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    let alive = true
    getOpenUI()
      .then(api => {
        if (!alive || !host.current) return
        handle.current = api.mount(host.current, latest.current())
        setReady(true)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
      clearTimeout(saveTimer.current)
      const h = handle.current
      handle.current = null
      if (h) setTimeout(() => h.unmount()) // not during the outer React's commit
    }
  }, [])
  useEffect(() => {
    handle.current?.update(props())
  }, [shown, streaming, mode, oled, interactive, holdImages])

  return (
    <>
      {failed && fallback}
      {!ready && !failed && <div className="dim">Loading card…</div>}
      {/* Taps inside the card are the card's: no time toggle, no tap-to-copy, no swipe (swipe.ts SKIP). */}
      <div ref={host} className="hm-openui" hidden={failed} onClick={e => e.stopPropagation()} />
      {heldImages && !failed && <div className="warn-line">Images from the web are held back: this chat has read phone data</div>}
      {!guarded && !loadPics && heldSites.length > 0 && !failed && (
        <div className="card-held">
          <span>Images from the web are held back ({siteList(heldSites)})</span>
          <button
            className="card-held-load"
            onClick={() => {
              haptic()
              setLoadPics(true)
            }}
          >
            Load images
          </button>
        </div>
      )}
      {partial && !failed && <div className="warn-line"><Icon n="warning" /> Part of this card couldn’t be shown</div>}
    </>
  )
}
