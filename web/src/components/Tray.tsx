// The composer's tray (tray.ts holds its state): its handle on the top edge of the bar below the chat, the hint shown
// once beside it, the tray's body attached directly above the text box (the live status line and the model row), and
// the two figures that live in it (the status line, the last reply's speed).
//
// Movement (docs/decisions/redesign-costs-no-speed-or-battery.md, rules 4, 6, 7): the composer is laid out once at its
// final height when the tray opens or once it has closed, so `.bar-bottom` pushes the chat upward in normal flex flow.
// The tray's layer, handle, bottom-bar glass, pushed chat messages and jump button move together by `translate` and
// `opacity` only, following the finger during a drag (on the handle or downward on the tray body) and settling with
// the shared spring (motion.css tokens). Nothing in the closed tray is rendered, so nothing in it ticks or redraws.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useStore, type ChatItem } from '../store'
import { useVoice, fmtClock } from '../voice'
import { ctxLevel } from '../ctxring'
import { motionLevel } from '../motion'
import { refreshBarInsets } from '../barinsets'
import { dismissTrayHint, setTrayOpen, takeTrayJump, trayState, useTray } from '../tray'
import { useLang } from '../i18n'
import { useStreamTps } from '../stream-tail'
import { Spinner } from './Spinner'

/** Finger travel (px) under which a press on the handle or tray is a tap. */
const TAP_SLOP = 6
/** A release faster than this (px per ms) settles the way the finger went: a short flick is enough. */
const FLICK = 0.3
/** Share of the tray's height the finger must travel to settle the other way without a flick. */
const PAST = 0.3
/** Without Full animations the tray does not follow the finger; a drag this long (px) opens or closes it. */
const STEP_DRAG = 16

/** Closed `.composer-wrap.tray-closed` has 10 px top padding vs 8 px open, so the bar's top edge travels `h - 2` px. */
const CLOSED_PAD_DELTA = 2

// The moving layers, shared by the handle (App.tsx), the body (Composer.tsx), the bottom bar's glass surface and `.chat`.
const els: {
  body: HTMLElement | null
  handle: HTMLElement | null
  bar: HTMLElement | null
  chat: HTMLElement | null
  chatPush: number
  above: HTMLElement[]
  h: number
  offset: number
} = {
  body: null,
  handle: null,
  bar: null,
  chat: null,
  chatPush: 0,
  above: [],
  h: 0,
  offset: 0,
}
/** A drag on the handle that opened the tray: the body, when it mounts, starts where the finger is (`dy`, px). */
let dragOpening: { dy: number } | null = null
let settleTimer: ReturnType<typeof setTimeout> | undefined

/** Distance (px) the bar's top edge, handle and tray travel between open (0) and closed. */
function travelSpan(): number {
  return els.h > CLOSED_PAD_DELTA ? els.h - CLOSED_PAD_DELTA : els.h
}

function releaseVelocity(trail: Array<{ y: number; t: number }>, y: number, t: number): number {
  const first = trail[0]
  if (!first) return 0
  const dt = t - first.t
  return dt > 0 ? (y - first.y) / Math.max(dt, 1) : 0
}

function bottomBar(): HTMLElement | null {
  const bar = els.body?.closest<HTMLElement>('.bar-bottom') ?? els.handle?.closest<HTMLElement>('.bar-bottom') ?? null
  if (bar) els.bar = bar
  return els.bar
}

function chatEl(): HTMLElement | null {
  const stage = bottomBar()?.parentElement
  const chat = stage?.querySelector<HTMLElement>(':scope > .chat-wrap > .chat') ?? null
  if (chat) els.chat = chat
  return chat
}

/** How far (px) the chat's messages will drop when `.bar-bottom` shrinks by `span` on tray unmount. */
function closePushFor(chat: HTMLElement | null, span: number): number {
  if (!chat || span <= 0) return 0
  const nextMax = Math.max(0, chat.scrollHeight - span - chat.clientHeight)
  return Math.max(0, chat.scrollTop - Math.min(chat.scrollTop, nextMax))
}

function captureAbove(): HTMLElement[] {
  const trayEl = els.body?.parentElement
  const out: HTMLElement[] = []
  if (trayEl) {
    for (let n = trayEl.previousElementSibling; n; n = n.previousElementSibling) {
      if (n instanceof HTMLElement && !n.classList.contains('slash-menu')) out.push(n)
    }
  }
  els.above = out
  return out
}

function startMoving(): void {
  els.body?.parentElement?.classList.add('tray-moving')
  if (motionLevel() === 'full') {
    bottomBar()?.classList.add('tray-bar-moving')
    const chat = chatEl()
    if (chat) {
      if (els.chatPush > 0) chat.classList.add('tray-chat-moving')
      if (chat.querySelector(':scope > .jump')) chat.classList.add('tray-jump-moving')
    }
  }
  captureAbove()
}

/** Length of the settle in ms: the --motion-settle token of the current level (0 under Off). */
function settleMs(): number {
  if (motionLevel() === 'off') return 0
  const v = getComputedStyle(document.documentElement).getPropertyValue('--motion-settle').trim()
  const n = parseFloat(v)
  return Number.isFinite(n) ? (v.endsWith('s') && !v.endsWith('ms') ? n * 1000 : n) : 0
}

/** Puts the tray's layer, handle, bottom-bar glass and pushed chat messages `offset` px below open (0 = open, `travelSpan()` = closed). */
function place(offset: number, fade = true): void {
  const { body, handle, above } = els
  const span = travelSpan()
  els.offset = offset
  const travel = motionLevel() === 'full'
  if (body) {
    body.style.translate = travel ? `0 ${offset}px` : ''
    body.style.opacity = fade && span ? String(Math.max(0, Math.min(1, 1 - offset / span))) : ''
  }
  if (handle) handle.style.translate = travel ? `0 ${offset}px` : ''
  for (const row of above) row.style.translate = travel ? `0 ${offset}px` : ''
  const bar = bottomBar()
  if (bar) {
    if (travel) bar.style.setProperty('--tray-offset', `${offset}px`)
    else bar.style.removeProperty('--tray-offset')
  }
  const chat = els.chat
  if (chat) {
    if (travel && chat.classList.contains('tray-chat-moving')) {
      const chatOffset = span > 0 ? (offset / span) * els.chatPush : 0
      chat.style.setProperty('--tray-chat-offset', `${chatOffset}px`)
    } else {
      chat.style.removeProperty('--tray-chat-offset')
    }
    if (travel && chat.classList.contains('tray-jump-moving')) {
      chat.style.setProperty('--tray-jump-offset', `${offset}px`)
    } else {
      chat.style.removeProperty('--tray-jump-offset')
    }
  }
}

/** Clears what a movement left: no translate stays behind (a transformed tray would become the frame of the Auto
 *  picker and the Model sheet's fixed layers). */
function rest(): void {
  clearTimeout(settleTimer)
  settleTimer = undefined
  els.offset = 0
  for (const el of [els.body, els.handle]) {
    if (!el) continue
    el.classList.remove('tray-settle')
    el.style.translate = ''
    el.style.opacity = ''
  }
  for (const row of els.above) {
    row.classList.remove('tray-above-settle')
    row.style.translate = ''
  }
  els.above = []
  els.body?.parentElement?.classList.remove('tray-moving')
  const bar = bottomBar()
  if (bar) {
    bar.classList.remove('tray-bar-moving', 'tray-bar-settle')
    bar.style.removeProperty('--tray-offset')
  }
  if (els.chat) {
    els.chat.classList.remove('tray-chat-moving', 'tray-chat-settle', 'tray-jump-moving', 'tray-jump-settle')
    els.chat.style.removeProperty('--tray-chat-offset')
    els.chat.style.removeProperty('--tray-jump-offset')
    els.chat = null
  }
  els.chatPush = 0
}

/** Stops an in-flight settle transition without resetting the current position. */
function stopSettle(): void {
  clearTimeout(settleTimer)
  settleTimer = undefined
  els.body?.classList.remove('tray-settle')
  els.handle?.classList.remove('tray-settle')
  for (const row of els.above) row.classList.remove('tray-above-settle')
  els.bar?.classList.remove('tray-bar-settle')
  els.chat?.classList.remove('tray-chat-settle', 'tray-jump-settle')
}

/** Moves the layer from where it is now to `to` (0 = open, `travelSpan()` = closed) with the shared spring, then `done`. */
function settle(to: number, done: () => void): void {
  const ms = settleMs()
  clearTimeout(settleTimer)
  if (!ms || !els.body || Math.abs(els.offset - to) < 1) {
    done()
    return
  }
  const bar = bottomBar()
  const full = motionLevel() === 'full'
  if (full && bar && !bar.classList.contains('tray-bar-moving')) {
    startMoving()
    place(els.offset)
    void bar.offsetHeight // commit the starting offset on ::before and .chat before adding the settle transition
  } else {
    startMoving()
  }
  els.body.classList.add('tray-settle')
  els.handle?.classList.add('tray-settle')
  for (const row of els.above) row.classList.add('tray-above-settle')
  if (full) {
    bar?.classList.add('tray-bar-settle')
    if (els.chat?.classList.contains('tray-chat-moving')) els.chat.classList.add('tray-chat-settle')
    if (els.chat?.classList.contains('tray-jump-moving')) els.chat.classList.add('tray-jump-settle')
  }
  place(to)
  settleTimer = setTimeout(done, ms) // one timer per settle, cleared by the next movement
}

/** The tray's body attached above the text box. Open: its children, pushing the chat up smoothly in lockstep with the
 *  rising bar. Closing: they slide back into the bar while the chat settles down, then nothing is rendered. */
export function TrayBody({ open, tucked, children }: { open: boolean; tucked: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open)
  const ref = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  const bodyDrag = useRef<{ id: number; y0: number; moved: boolean; trail: Array<{ y: number; t: number }> } | null>(null)
  const swallowBodyClick = useRef(0)
  if (open && !shown) setShown(true)

  useLayoutEffect(() => {
    const el = ref.current
    const initial = first.current
    first.current = false
    if (!shown || !el) {
      // Removed (closed): clear transforms and refresh bar insets in the same frame so scrollTop clamps cleanly.
      rest()
      els.body = null
      refreshBarInsets()
      return
    }
    const mounting = els.body !== el
    els.body = el
    els.h = el.offsetHeight || els.h
    const chat = chatEl()
    let openPush = 0
    if (mounting) {
      const scrollBefore = chat ? chat.scrollTop : 0
      refreshBarInsets()
      openPush = chat ? Math.max(0, chat.scrollTop - scrollBefore) : 0
    }
    const jump = takeTrayJump() // another chat came on screen: no movement
    if (open) {
      // Arrives: laid out at once at its final height; the layer, handle, bar glass and pushed chat messages move up
      // into it together.
      const span = travelSpan()
      if (dragOpening) {
        // A drag opened it: it starts where the finger is and follows it (TrayHandle).
        const dy = dragOpening.dy
        dragOpening = null
        els.chatPush = openPush
        startMoving()
        place(Math.max(0, Math.min(span, span + dy)))
        return
      }
      if (el.style.translate || el.style.opacity) {
        settle(0, rest) // opened again while it was leaving: back up from where it is
        return
      }
      if (initial || jump || !settleMs()) return // already there: the page opened with it, or another chat did
      els.chatPush = openPush
      startMoving()
      place(span)
      void el.offsetHeight // the start position is drawn before the movement starts
      settle(0, rest)
      return
    }
    // Leaves: the layer, bar glass and pushed chat messages slide down together, then the body unmounts cleanly.
    if (jump) {
      rest()
      setShown(false)
      return
    }
    const span = travelSpan()
    const bar = bottomBar()
    const full = motionLevel() === 'full'
    if (full && bar && !bar.classList.contains('tray-bar-moving')) {
      // Hold open top padding before measuring closePushFor so .tray-closed's +2 px does not shrink chat.clientHeight.
      bar.classList.add('tray-bar-moving')
      els.chatPush = closePushFor(chat, span)
      startMoving()
      place(els.offset)
      void bar.offsetHeight
    } else {
      els.chatPush = closePushFor(chat, span)
    }
    settle(span, () => setShown(false))
  }, [shown, open])

  useLayoutEffect(
    () => () => {
      rest()
      els.body = null
      refreshBarInsets()
    },
    []
  )

  if (!shown) return null

  const onBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!tucked || !open || e.button !== 0 || bodyDrag.current) return
    const target = e.target instanceof Element ? e.target : null
    if (target?.closest('.sheet-backdrop, .dialog-backdrop')) return
    bodyDrag.current = { id: e.pointerId, y0: e.clientY, moved: false, trail: [{ y: e.clientY, t: e.timeStamp }] }
  }
  const onBodyPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = bodyDrag.current
    if (!d || d.id !== e.pointerId) return
    const dy = e.clientY - d.y0
    d.trail.push({ y: e.clientY, t: e.timeStamp })
    while (d.trail.length > 2 && e.timeStamp - d.trail[0].t > 100) d.trail.shift()
    if (!d.moved) {
      if (Math.abs(dy) < TAP_SLOP) return
      if (dy < 0) return // already open: only drag downward to close
      d.moved = true
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* */
      }
      if (motionLevel() !== 'full') return
      stopSettle()
      if (!bottomBar()?.classList.contains('tray-bar-moving')) {
        if (els.body) els.h = els.body.offsetHeight || els.h
        els.chatPush = closePushFor(chatEl(), travelSpan())
      }
      startMoving()
    }
    if (motionLevel() === 'full' && els.body) {
      const span = travelSpan()
      place(Math.max(0, Math.min(span, dy)))
    }
  }
  const onBodyPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = bodyDrag.current
    if (!d || d.id !== e.pointerId) return
    bodyDrag.current = null
    if (!d.moved) return
    swallowBodyClick.current = e.timeStamp + 500
    const dy = e.clientY - d.y0
    const v = releaseVelocity(d.trail, e.clientY, e.timeStamp)
    if (motionLevel() !== 'full') {
      if (dy >= STEP_DRAG || v > FLICK) setTrayOpen(false)
      return
    }
    const span = travelSpan() || 1
    const offset = Math.max(0, Math.min(span, dy))
    const toOpen = v < -FLICK ? true : v > FLICK ? false : offset < span * PAST
    if (toOpen) settle(0, rest)
    else if (trayState().open) setTrayOpen(false)
    else rest()
  }
  const onBodyPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = bodyDrag.current
    if (!d || d.id !== e.pointerId) return
    bodyDrag.current = null
    if (!d.moved) return
    settle(0, rest)
  }

  return (
    <div className={`tray${tucked ? ' tray-tucked' : ''}`}>
      <div
        className="tray-body"
        ref={ref}
        onPointerDown={onBodyPointerDown}
        onPointerMove={onBodyPointerMove}
        onPointerUp={onBodyPointerUp}
        onPointerCancel={onBodyPointerCancel}
        onClickCapture={e => {
          if (swallowBodyClick.current && e.timeStamp < swallowBodyClick.current) {
            swallowBodyClick.current = 0
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** The handle on the top edge of the bar below the chat: a button that opens and closes the tray by a tap, a keyboard
 *  or a screen reader, or by a drag up or down. Dim at rest, gold and still while a reply runs (the text box's light
 *  carries the movement), amber and still while Hermux waits for you; the context ring's colour when the context is nearly full. */
export function TrayHandle() {
  const { t } = useLang()
  const { mode, open, hint } = useTray()
  const live = useVoice(v => v.live)
  const running = useStore(s => s.active?.running ?? false)
  const waiting = useStore(s => s.requests.length > 0)
  const ctx = useStore(s => ctxLevel(s.active?.ctx ? Math.min(100, Math.max(0, s.active.ctx.percent)) : 0))
  const ref = useRef<HTMLButtonElement>(null)
  // A press on the handle: `far` once the finger went past the tap slop (either way), `moved` once it drags the tray.
  const press = useRef<{ id: number; y0: number; far: boolean; moved: boolean; opening: boolean; trail: Array<{ y: number; t: number }>; under: HTMLElement | null } | null>(null)
  const swallowClick = useRef(0) // until when a click is the end of a drag, not a tap
  const working = running && !waiting
  const shown = mode === 'tucked' && live === 'off'
  useLayoutEffect(() => {
    els.handle = ref.current
    return () => {
      if (els.handle === ref.current) els.handle = null
    }
  }, [shown])
  // A touch anywhere takes the hint away.
  useEffect(() => {
    if (!hint) return
    const off = () => dismissTrayHint()
    document.addEventListener('pointerdown', off, true)
    return () => document.removeEventListener('pointerdown', off, true)
  }, [hint])

  if (!shown) return null

  const offsetFor = (dy: number, opening: boolean) => {
    const span = travelSpan()
    return Math.max(0, Math.min(span, opening ? span + dy : dy))
  }
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || press.current) return
    swallowClick.current = 0
    press.current = { id: e.pointerId, y0: e.clientY, far: false, moved: false, opening: !trayState().open, trail: [{ y: e.clientY, t: e.timeStamp }], under: buttonUnder(e.currentTarget, e.clientX, e.clientY) }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* */
    }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    const dy = e.clientY - p.y0
    p.trail.push({ y: e.clientY, t: e.timeStamp })
    while (p.trail.length > 2 && e.timeStamp - p.trail[0].t > 100) p.trail.shift()
    if (!p.moved) {
      if (Math.abs(dy) < TAP_SLOP) return
      p.far = true
      if (p.opening ? dy > 0 : dy < 0) return // the wrong way: nothing to drag yet
      p.moved = true
      if (motionLevel() !== 'full') return // no following: the release decides
      stopSettle()
      if (p.opening) {
        dragOpening = { dy } // the body mounts where the finger is (TrayBody) and follows from here
        setTrayOpen(true)
        return
      }
      if (!bottomBar()?.classList.contains('tray-bar-moving')) {
        if (els.body) els.h = els.body.offsetHeight || els.h
        els.chatPush = closePushFor(chatEl(), travelSpan())
      }
      startMoving()
    }
    if (motionLevel() === 'full' && els.body) place(offsetFor(dy, p.opening))
  }
  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    press.current = null
    dragOpening = null
    if (!p.moved && p.far) {
      swallowClick.current = e.timeStamp + 500 // a drag the wrong way: neither a tap nor a drag
      return
    }
    if (!p.moved) {
      // A tap on the part of the target that reaches over the chat, right on one of a message's buttons: it was meant
      // for that button.
      if (p.under?.isConnected) {
        swallowClick.current = e.timeStamp + 500
        p.under.click()
      }
      return // otherwise the click that follows toggles
    }
    swallowClick.current = e.timeStamp + 500
    const dy = e.clientY - p.y0
    const v = releaseVelocity(p.trail, e.clientY, e.timeStamp)
    if (motionLevel() !== 'full') {
      if (Math.abs(dy) >= STEP_DRAG || Math.abs(v) > FLICK) setTrayOpen(p.opening)
      return
    }
    const span = travelSpan() || 1
    const offset = offsetFor(dy, p.opening)
    const toOpen = v < -FLICK ? true : v > FLICK ? false : p.opening ? span - offset > span * PAST : offset < span * PAST
    if (toOpen) {
      if (!trayState().open) setTrayOpen(true)
      settle(0, rest)
    } else if (trayState().open) setTrayOpen(false) // TrayBody settles it closed from where it is
    else rest()
  }
  const onPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    press.current = null
    dragOpening = null
    if (!p.moved) return
    // Back to where it started.
    if (p.opening && trayState().open) setTrayOpen(false)
    else settle(0, rest)
  }

  const cls = ['tray-handle', working ? 'working' : '', waiting ? 'waiting' : '', !waiting && ctx ? ctx : ''].filter(Boolean).join(' ')
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cls}
        aria-expanded={open}
        aria-label={open ? t('tray.handleOpenAria') : t('tray.handleClosedAria')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={e => {
          if (swallowClick.current && e.timeStamp < swallowClick.current) {
            swallowClick.current = 0
            return
          }
          setTrayOpen(!trayState().open)
        }}
      >
        <span className="tray-pill" aria-hidden="true" />
      </button>
      {hint && (
        <div className="tray-hint" role="status">
          {t('tray.hint')}
        </div>
      )}
    </>
  )
}

/** The control of the chat under a press on the handle's target where it reaches above the bar, if any: such a tap goes
 *  to it, so the last reply's buttons stay easy to hit without padding the end of the chat. */
function buttonUnder(handle: HTMLElement, x: number, y: number): HTMLElement | null {
  const bar = handle.parentElement?.getBoundingClientRect()
  if (!bar || y >= bar.top) return null
  for (const el of document.elementsFromPoint(x, y)) {
    if (handle.contains(el) || !el.closest('.chat-wrap')) continue
    return (el.closest('button, a[href], [role="button"], summary, label') as HTMLElement | null) ?? null
  }
  return null
}

/** Milliseconds since `start`, redrawn once a second only while a turn runs and the page is visible (battery); it stops
 *  by itself when the page is hidden and catches up on the next tick once it is visible again. Mounted only while the
 *  status line is on screen, so a closed tray runs no timer. */
function useElapsed(start: number | null, running: boolean): number {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!running || start == null) return
    let id: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (id !== undefined) clearInterval(id)
      id = undefined
    }
    const go = () => {
      stop()
      if (document.visibilityState === 'visible') {
        tick(n => n + 1)
        id = setInterval(() => tick(n => n + 1), 1000)
      }
    }
    go()
    document.addEventListener('visibilitychange', go)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', go)
    }
  }, [start, running])
  return start == null ? 0 : Math.max(0, Date.now() - start)
}

/** The live status while a turn runs: spinner, what Hermux does, the elapsed time, tokens per second. */
export function StatusLine() {
  const { t } = useLang()
  const running = useStore(s => s.active?.running ?? false)
  const status = useStore(s => s.active?.status ?? '')
  const liveTps = useStreamTps()
  const storeTps = useStore(s => s.active?.tps ?? null)
  const tps = liveTps ?? storeTps
  const turnStart = useStore(s => s.active?.turnStart ?? null)
  const elapsed = useElapsed(turnStart, running)
  if (!running) return null
  return (
    <div className="status-line tray-status">
      <Spinner small /> <span className="status-text">{status || t('header.working')}</span>
      {elapsed >= 3000 ? <span className="dim small status-elapsed">{fmtClock(elapsed / 1000)}</span> : null}
      {tps ? <span className="dim small status-tps">~{tps} tok/s</span> : null}
    </div>
  )
}

const lastSpeedCache = new WeakMap<readonly ChatItem[], string>()

function speedOfItems(items: readonly ChatItem[]): string {
  const hit = lastSpeedCache.get(items)
  if (hit !== undefined) return hit
  let speed = ''
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind !== 'assistant') continue
    const m = /(~?\d+(?:\.\d+)?) tok\/s/.exec(it.meta || '')
    speed = m ? `${m[1]} tok/s` : ''
    break
  }
  lastSpeedCache.set(items, speed)
  return speed
}

/** The last reply's speed (from the line under it), dim, beside the context ring while no reply runs. */
export function LastSpeed() {
  const speed = useStore(s => {
    const a = s.active
    if (!a || a.running) return ''
    return speedOfItems(a.items)
  })
  return speed ? <span className="tray-speed dim small">{speed}</span> : null
}
