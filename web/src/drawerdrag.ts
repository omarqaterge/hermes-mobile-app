import { setState } from './store'
import { motionLevel } from './motion'
import { panelOpenGestureEnded, panelOpenGestureStarted } from './chatsnapshot'

// The side panel (the sheet over the chat) follows the finger (swipe.ts): a swipe inward pulls it in from the edge,
// a swipe outward on the open panel or its backdrop pushes it back. While the finger is down the panel, the backdrop
// and (Full motion) the chat stepping back are moved by inline styles (transform and opacity only, no React render per
// frame); on release it always finishes opening or closing, never stays half open: it goes the way the finger was
// flicking, or, without a clear flick, to whichever side is nearer. The sheet sits 8 px from the edge (panel.css), so
// a drag travels its width plus those 8 px.

const FLICK = 0.3 // px/ms: faster than this decides the direction on its own
const SNAP_MS = 420 // longer than --motion-settle (400 ms, motion.css) so .stage finishes its spring before styles drop
const GAP = 8 // the sheet's distance from the screen edge (panel.css)
const STEP_BACK = 0.965 // how far the chat steps back behind the open panel (panel.css)

type Els = { drawer: HTMLElement; backdrop: HTMLElement; stage: HTMLElement | null }
type Drag = {
  els: Els
  x0: number
  p0: number
  w: number
  p: number
  rtl: boolean
  sign: number
  samples: { x: number; t: number }[]
}

let drag: Drag | null = null
let clearTimer = 0
let settling: Els | null = null

function els(): Els | null {
  const drawer = document.querySelector<HTMLElement>('.drawer')
  const backdrop = document.querySelector<HTMLElement>('.drawer-backdrop')
  // A docked chat list (wide screens) has no backdrop and never slides.
  if (!drawer || !backdrop || getComputedStyle(backdrop).display === 'none') return null
  return { drawer, backdrop, stage: motionLevel() === 'full' ? document.querySelector<HTMLElement>('.stage') : null }
}

function closedTransform(rtl: boolean): string {
  return rtl ? 'translateX(calc(100% + 44px))' : 'translateX(calc(-100% - 44px))'
}

/** `off` is how far the panel travels: its width plus the 8 px it sits from the edge. */
function paint(e: Els, p: number, off: number, rtl: boolean) {
  const tx = rtl ? off - p : p - off
  e.drawer.style.transform = `translateX(${tx}px)`
  e.backdrop.style.opacity = String(p / off)
  if (e.stage) e.stage.style.scale = String(1 - (1 - STEP_BACK) * (p / off))
}

function clearInline(e: Els) {
  e.drawer.classList.remove('drawer-moving')
  e.drawer.style.transform = ''
  e.drawer.style.willChange = ''
  e.backdrop.style.opacity = ''
  if (e.stage) {
    e.stage.style.scale = ''
    e.stage.style.willChange = ''
  }
}

/** Whether the drawer can slide over the chat (phones, or a hidden chat list on wide screens). */
export function drawerSlides(): boolean {
  return els() !== null
}

export function drawerDragging(): boolean {
  return drag !== null
}

/** Start following the finger at x; `open` is whether the drawer is open now. */
export function drawerDragStart(x: number, open: boolean): void {
  const e = els()
  if (!e) return
  const catching = clearTimer !== 0
  clearTimeout(clearTimer)
  clearTimer = 0
  settling = null
  const rtl = document.documentElement.dir === 'rtl'
  const sign = rtl ? -1 : 1
  const w = (e.drawer.offsetWidth || 1) + GAP
  let p0 = open ? w : 0
  if (catching) {
    try {
      const m41 = new DOMMatrix(getComputedStyle(e.drawer).transform).m41
      if (Number.isFinite(m41)) p0 = Math.max(0, Math.min(w, rtl ? w - m41 : w + m41))
    } catch {
      /* fallback to open/closed resting position */
    }
  }
  if (!open) panelOpenGestureStarted() // the chats are put in order before the panel comes into view (chatsnapshot.ts)
  e.drawer.classList.add('drawer-moving')
  e.drawer.style.transition = 'none'
  e.drawer.style.willChange = 'transform'
  e.backdrop.style.transition = 'none'
  if (e.stage) {
    e.stage.style.transition = 'none'
    e.stage.style.willChange = 'transform'
  }
  drag = { els: e, x0: x, p0, w, p: p0, rtl, sign, samples: [{ x, t: performance.now() }] }
}

export function drawerDragTo(x: number): void {
  if (!drag) return
  const t = performance.now()
  drag.samples.push({ x, t })
  while (drag.samples.length > 2 && t - drag.samples[0].t > 100) drag.samples.shift()
  drag.p = Math.max(0, Math.min(drag.w, drag.p0 + (x - drag.x0) * drag.sign))
  paint(drag.els, drag.p, drag.w, drag.rtl)
}

/** Let go: finish opening or closing. `cancelled` (the touch was taken away) returns to where it started. */
export function drawerDragEnd(cancelled = false): void {
  if (!drag) return
  const { els: e, p, p0, w, rtl, sign, samples } = drag
  drag = null
  const a = samples[0]
  const b = samples[samples.length - 1]
  const v = b.t - a.t >= 10 ? ((b.x - a.x) * sign) / (b.t - a.t) : 0
  const open = cancelled ? p0 > w / 2 : Math.abs(v) > FLICK ? v > 0 : p > w / 2
  const off = motionLevel() === 'off'
  e.drawer.style.transition = ''
  e.backdrop.style.transition = ''
  if (e.stage) e.stage.style.transition = ''
  if (off) {
    clearInline(e)
  } else {
    e.drawer.style.transform = open ? 'none' : closedTransform(rtl)
    e.backdrop.style.opacity = open ? '1' : '0'
    if (e.stage) e.stage.style.scale = open ? String(STEP_BACK) : '1'
    settling = e
    clearTimer = window.setTimeout(() => {
      clearTimer = 0
      if (settling === e) {
        settling = null
        clearInline(e)
      }
    }, SNAP_MS)
  }
  setState({ drawer: open })
  panelOpenGestureEnded()
}
