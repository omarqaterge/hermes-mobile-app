// Lazy loader for `hm-dragtree` (dragtree.ts + dragdropfx.ts): kept out of the initial index.html bundle
// and prefetched as soon as the side-panel session list mounts so drag-reordering is ready before any long press.
import type { DropFxController, DropLandingPlan } from './dragdropfx'
import type { DragTreeBundle } from './dragtree-entry'
import { runLazy } from './lazy'
import { ensureLazyHost } from './lazy-host'

let mod: DragTreeBundle | null = null
let pending: Promise<DragTreeBundle> | null = null

export function getDragTree(): DragTreeBundle | null {
  return mod
}

export function loadDragTree(): Promise<DragTreeBundle> {
  if (mod) return Promise.resolve(mod)
  if (!pending) {
    let p: Promise<DragTreeBundle>
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
      p = import('./dragtree-entry').then(m => m.default)
    } else {
      ensureLazyHost()
      p = runLazy<DragTreeBundle>('hm-dragtree', '__hmDragTree')
    }
    pending = p.then(b => {
      mod = b
      return b
    })
    pending.catch(() => {
      pending = null
    })
  }
  return pending
}

export type GhostSnap = ReturnType<DropFxController['armGhost']>

export interface LazyDropFx {
  cancelAll(): void
  armGhost(el: HTMLElement | null): GhostSnap
  play(scroller: HTMLElement, ghostSnap: NonNullable<GhostSnap>, plan: DropLandingPlan): Promise<void>
}

/** Thin facade over DropFxController that instantiates the real controller only once `hm-dragtree` has loaded. */
export function createLazyDropFx(): LazyDropFx {
  let real: DropFxController | null = null
  const ensure = (): DropFxController | null => {
    if (real) return real
    if (!mod) return null
    real = new mod.DropFxController()
    return real
  }
  return {
    cancelAll() {
      real?.cancelAll()
    },
    armGhost(el) {
      return ensure()?.armGhost(el) ?? null
    },
    play(scroller, ghostSnap, plan) {
      const r = ensure()
      return r ? r.play(scroller, ghostSnap, plan) : Promise.resolve()
    }
  }
}
