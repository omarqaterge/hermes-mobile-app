// Main-bundle 1-selector gates for CanvasPull and CanvasPanel (Wave W1 invariant preserved).
// The full Canvas panel + CodeEditor + DocView live in `dist/lazy/hm-canvas.js` and load only when open.
import { useEffect, useSyncExternalStore, type ComponentType } from 'react'
import { useCanvas } from '../canvas'
import { runLazy } from '../lazy'
import { ensureLazyHost } from '../lazy-host'
import { claimEdge, useDock } from '../splitview'
import { useStore } from '../store'
import { openChatCanvas } from '../swipe'

export interface CanvasBundle {
  CanvasPanelInner: ComponentType
}

let mod: CanvasBundle | null = null
let pending: Promise<void> | null = null
const subs = new Set<() => void>()
export function loadCanvasUi(): Promise<void> {
  if (mod) return Promise.resolve()
  if (!pending) {
    let p: Promise<CanvasBundle>
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
      p = import('../canvas-entry').then(m => m.default)
    } else {
      ensureLazyHost()
      p = runLazy<CanvasBundle>('hm-canvas', '__hmCanvas')
    }
    pending = p.then(b => {
      mod = b
      subs.forEach(f => f())
    })
    pending.catch(() => {
      pending = null
    })
  }
  return pending
}

function useCanvasUi(wanted: boolean): CanvasBundle | null {
  const loaded = useSyncExternalStore(
    f => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => mod
  )
  useEffect(() => {
    if (wanted && !loaded) void loadCanvasUi().catch(() => {})
  }, [wanted, loaded])
  return loaded
}

/** Wide screens, canvas closed, a chat on screen: a slim tab at the right edge. Tap it, or swipe in from the right
 * edge (swipe.ts), to bring the canvas in. While it shows, the Android shell keeps its Back gesture off that strip. */
export function CanvasPull() {
  const dock = useDock()
  if (!dock) return null
  return <CanvasPullDocked />
}

function CanvasPullDocked() {
  const open = useCanvas(s => s.open)
  const show = useStore(s => !open && Boolean(s.active || s.opening) && !s.drawer && !s.screen && !s.sheet)
  useEffect(() => {
    claimEdge(show)
    return () => claimEdge(false)
  }, [show])
  return (
    <button className={`canvas-pull${show ? '' : ' off'}`} aria-label="Open the canvas" aria-hidden={!show} tabIndex={show ? 0 : -1} onClick={() => openChatCanvas()}>
      <span className="canvas-pull-grip" />
    </button>
  )
}

export function CanvasPanel() {
  const open = useCanvas(s => s.open)
  useEffect(() => {
    if (!open) document.documentElement.dataset.canvas = ''
  }, [open])
  if (!open) return null
  return <CanvasPanelLazy />
}

function CanvasPanelLazy() {
  const ui = useCanvasUi(true)
  return ui ? <ui.CanvasPanelInner /> : null
}
