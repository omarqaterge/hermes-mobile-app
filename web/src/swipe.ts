import { getState, setState, toast } from './store'
import { canvasState, openCanvas } from './canvas'
import { newSession } from './gateway'
import { DOCK, dragCancel, dragEnd, dragTo, dragging, edgePullStart } from './splitview'
import { drawerDragEnd, drawerDragStart, drawerDragTo, drawerDragging, drawerSlides } from './drawerdrag'

/** The header canvas button (and the swipe left): open the chat's canvas. The canvas belongs to a chat: on the empty
 * screen, start the chat first. A chat still opening (cold start) has its canvas already: creating a chat here would
 * abandon that resume and land on an empty chat. Before the connection opens a new chat can't start: say so. */
export function openChatCanvas(): void {
  const s = getState()
  if (s.active || s.opening) openCanvas()
  else if (s.conn !== 'open') toast('Still connecting, try again in a moment')
  else void newSession().then(() => openCanvas()).catch(() => {})
}

// Swipe right anywhere on a chat to pull the sessions drawer in (the same menu as ☰; it follows the finger, drawerdrag.ts);
// swipe left on the open drawer or its backdrop to push it back. Swipe left on a chat, or on the empty new-chat screen,
// to open the chat's canvas (the same as the header canvas button; only with the canvas closed). On wide screens a
// swipe that starts at the right edge pulls the canvas in under the finger instead (EDGE, splitview.ts).
// Ignored when the finger starts on something that scrolls or drags sideways itself (tables, code blocks,
// diagrams, the canvas, sliders, text fields, the drawer) or while a sheet, dialog or screen is open.
const SKIP = '.scrubber,.tray-handle,.tray-body,.html-viewer,.inline-frame,input,textarea,select,[contenteditable],[role=dialog],.sheet-backdrop,.canvas-panel,.drawer,.drawer-backdrop,.lightbox,.slider,.tts-player,.find-bar,pre,table,.katex-display,.mermaid,.diagram,.hm-openui'

// Wide screens: a touch that starts in this strip at the right edge pulls the canvas in (splitview.ts). The strip
// belongs to the canvas, so code blocks, tables or the scrubber under it don't stop the pull; text fields and
// anything covering the chat still do.
const EDGE = 24
// A swipe left that starts here closes the open drawer. Not on the chat rows: they swipe themselves (archive / delete).
const CLOSE_SKIP = '.drag-item,input,textarea,[contenteditable],[role=dialog],.slider'

const EDGE_SKIP = 'input,textarea,select,[contenteditable],[role=dialog],.sheet-backdrop,.canvas-panel,.drawer,.drawer-backdrop,.lightbox,.tts-player'

function scrollsSideways(el: Element | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2) {
      const ox = getComputedStyle(n).overflowX
      if (ox === 'auto' || ox === 'scroll') return true
    }
  }
  return false
}

export function installSwipeToDrawer(): () => void {
  let start: { x: number; y: number; t: number; closing: boolean; id: number; dir: number } | null = null
  let edge: { x: number; y: number; id: number } | null = null
  let dragId: number | null = null

  const findTouch = (list: TouchList, id: number): Touch | null => {
    for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
    return null
  }

  const down = (e: TouchEvent) => {
    start = null
    edge = null
    if (drawerDragging()) {
      drawerDragEnd(true) // a second finger
      dragId = null
    }
    const s = getState()
    if (e.touches.length !== 1 || s.screen || s.sheet) return
    const t = e.target as Element | null
    const touch = e.touches[0]
    const { clientX: x, clientY: y, identifier: id } = touch
    const dir = document.documentElement.dir === 'rtl' ? -1 : 1
    if (s.drawer) {
      if (t?.closest('.drawer,.drawer-backdrop') && !t.closest(CLOSE_SKIP) && drawerSlides()) start = { x, y, t: Date.now(), closing: true, id, dir }
      return
    }
    if (DOCK.matches && x >= window.innerWidth - EDGE && (s.active || s.opening) && !canvasState().open && !t?.closest(EDGE_SKIP)) {
      edge = { x, y, id }
      return
    }
    if (!t || t.closest(SKIP) || scrollsSideways(t)) return
    start = { x, y, t: Date.now(), closing: false, id, dir }
  }
  const move = (e: TouchEvent) => {
    if (edge) {
      const touch = findTouch(e.touches, edge.id)
      if (!touch) return
      const { clientX: x, clientY: y } = touch
      if (dragging()) {
        if (e.cancelable) e.preventDefault()
        dragTo(x)
      } else if (x - edge.x < -10 && edge.x - x > Math.abs(y - edge.y)) {
        if (e.cancelable) e.preventDefault()
        edgePullStart(x, openChatCanvas)
      } else if (Math.abs(y - edge.y) > 20) edge = null // a vertical scroll
      return
    }
    if (drawerDragging()) {
      const touch = dragId !== null ? findTouch(e.touches, dragId) : e.touches[0]
      if (!touch) return
      if (e.cancelable) e.preventDefault()
      drawerDragTo(touch.clientX)
      return
    }
    if (!start) return
    const touch = findTouch(e.touches, start.id)
    if (!touch) return
    const x = touch.clientX
    const y = touch.clientY
    const dx = x - start.x
    const dy = y - start.y
    const sdx = dx * start.dir
    // The drawer takes the finger as soon as the move is clearly sideways, measured from where the touch began.
    if (start.closing) {
      if (sdx < -10 && -sdx > Math.abs(dy) * 1.5) {
        if (e.cancelable) e.preventDefault()
        dragId = start.id
        drawerDragStart(start.x, true)
        drawerDragTo(x)
        start = null
      } else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) start = null // scrolling the chat list
      return
    }
    if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) start = null // a vertical scroll
    else if (sdx > 10 && sdx > Math.abs(dy) * 1.5 && drawerSlides()) {
      if (e.cancelable) e.preventDefault()
      dragId = start.id
      drawerDragStart(start.x, false)
      drawerDragTo(x)
      start = null
    } else if (sdx < -70 && -sdx > Math.abs(dy) * 2) {
      start = null
      if (!canvasState().open) openChatCanvas() // on the empty new-chat screen too: it starts the chat first
    }
  }
  const end = (e: TouchEvent) => {
    if (drawerDragging() && (dragId === null || !findTouch(e.touches, dragId))) {
      drawerDragEnd()
      dragId = null
    }
    if (edge && dragging() && !findTouch(e.touches, edge.id)) dragEnd()
    if (e.touches.length === 0) start = edge = null
  }
  const cancel = () => {
    if (drawerDragging()) drawerDragEnd(true)
    if (edge && dragging()) dragCancel()
    start = edge = null
    dragId = null
  }
  document.addEventListener('touchstart', down, { passive: true })
  document.addEventListener('touchmove', move, { passive: false })
  document.addEventListener('touchend', end, { passive: true })
  document.addEventListener('touchcancel', cancel, { passive: true })
  return () => {
    document.removeEventListener('touchstart', down)
    document.removeEventListener('touchmove', move)
    document.removeEventListener('touchend', end)
    document.removeEventListener('touchcancel', cancel)
  }
}
