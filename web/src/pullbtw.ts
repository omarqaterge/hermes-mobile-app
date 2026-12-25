import { haptic } from './bridge'
import { openBtw, btwOpen } from './btw'
import { lockView } from './lockview'
import { getState } from './store'

// Pull up past the last message of a chat: the list stretches like a rubber band, and a firm pull opens the
// side chat (/btw) about this chat. Released early, it springs back and nothing happens.

/** Finger travel (px) that arms the gesture (raised twice by the owner: docs/decisions/btw-pull-up-harder.md). */
export const PULL_TRIGGER_PX = 230
/** The list never stretches further than this (px), however far the finger goes. */
export const PULL_MAX_PX = 120

/** Rubber-band stiffness: the share of the finger travel the list follows at first (lower = heavier). */
export const PULL_GIVE = 0.4

/** How far the list shows stretched (px) for a finger travel of `dy` px: about 40 % at first, flattening out. */
export function rubber(dy: number): number {
  if (!(dy > 0)) return 0
  return PULL_MAX_PX * (1 - 1 / ((dy / PULL_MAX_PX) * PULL_GIVE + 1))
}

export function shouldOpen(fingerDy: number, atBottomAtStart: boolean, hasChat: boolean): boolean {
  return atBottomAtStart && hasChat && fingerDy >= PULL_TRIGGER_PX
}

const SKIP = '.scrubber,.html-viewer,.inline-frame,input,textarea,select,[contenteditable],[role=dialog],.hm-openui,pre,table,.katex-display,.mermaid,.diagram,.slider,.tts-player'

function atBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 2
}

function scrollsVertically(el: Element | null, root: HTMLElement): boolean {
  for (let n = el; n && n !== root && n !== document.body; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 2) {
      const oy = getComputedStyle(n).overflowY
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true
    }
  }
  return false
}

/**
 * Adds the pull gesture to a chat scroller. The stretch is a CSS variable (`--pull`, px) on the scroller that
 * moves its children (scrollTop is never touched, so auto-scroll and the jump button are unaffected).
 * Returns the cleanup.
 */
export function installPullToBtw(el: HTMLElement): () => void {
  let start: { x: number; y: number; id: number } | null = null
  let pulling = false
  let armed = false
  let dy = 0
  let release: ReturnType<typeof setTimeout> | undefined

  const findTouch = (list: TouchList, id: number): Touch | null => {
    for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
    return null
  }

  const reset = () => {
    if (pulling || armed) {
      // One-shot spring back (CSS transition), then the helper classes go.
      el.classList.add('pull-release')
      clearTimeout(release)
      release = setTimeout(() => el.classList.remove('pull-release'), 320)
    }
    el.classList.remove('pulling', 'pull-armed')
    el.style.removeProperty('--pull')
    el.style.removeProperty('--pull-ratio')
    start = null
    pulling = false
    armed = false
    dy = 0
  }

  const down = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      if (pulling) reset()
      start = null
      return
    }
    start = null
    const s = getState()
    if (s.drawer || s.screen || s.sheet || btwOpen() || !s.active?.runtimeId || lockView()) return
    if (!atBottom(el)) return
    const raw = e.target as Node | null
    const t = raw && raw.nodeType === 1 ? (raw as Element) : raw?.parentElement ?? null
    if (!t || t.closest(SKIP) || scrollsVertically(t, el)) return
    clearTimeout(release)
    el.classList.remove('pull-release')
    const touch = e.touches[0]
    start = { x: touch.clientX, y: touch.clientY, id: touch.identifier }
  }

  const move = (e: TouchEvent) => {
    if (!start) return
    const t = findTouch(e.touches, start.id)
    if (!t) return
    const up = start.y - t.clientY
    const side = Math.abs(t.clientX - start.x)
    if (!pulling) {
      if (up < -8 || (side > 12 && side > Math.abs(up))) {
        start = null // scrolling back down, or a sideways swipe (drawer)
        return
      }
      if (up < 8) return
      pulling = true
      el.classList.add('pulling')
    }
    if (up <= 0) {
      reset() // finger went back below where it began: normal scrolling resumes
      return
    }
    dy = up
    if (e.cancelable) e.preventDefault()
    el.style.setProperty('--pull', `${-rubber(up).toFixed(1)}px`)
    el.style.setProperty('--pull-ratio', Math.min(1, up / PULL_TRIGGER_PX).toFixed(2))
    const nowArmed = up >= PULL_TRIGGER_PX
    if (nowArmed !== armed) {
      armed = nowArmed
      el.classList.toggle('pull-armed', armed)
      if (armed) haptic()
    }
  }

  const end = (e: TouchEvent) => {
    if (start && findTouch(e.touches, start.id)) return
    const open = pulling && shouldOpen(dy, true, Boolean(getState().active?.runtimeId))
    reset()
    if (open) openBtw()
  }

  el.addEventListener('touchstart', down, { passive: true })
  el.addEventListener('touchmove', move, { passive: false })
  el.addEventListener('touchend', end, { passive: true })
  el.addEventListener('touchcancel', reset, { passive: true })
  return () => {
    el.removeEventListener('touchstart', down)
    el.removeEventListener('touchmove', move)
    el.removeEventListener('touchend', end)
    el.removeEventListener('touchcancel', reset)
    clearTimeout(release)
    el.classList.remove('pulling', 'pull-armed', 'pull-release')
    el.style.removeProperty('--pull')
    el.style.removeProperty('--pull-ratio')
  }
}
