// Scroll a Settings row or section into view and flash it briefly, or trigger a restartable CSS flash class on any element.
import { lessMotion } from './motion'

const norm = (s: string | null) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase()
const timers = new WeakMap<HTMLElement, Map<string, ReturnType<typeof setTimeout>>>()

/** The row or section whose title (`.set-title`) or heading (`.set-heading`) is `text`, inside `root`. */
export function findSettingsTarget(root: ParentNode, text: string): HTMLElement | null {
  const want = norm(text)
  for (const n of root.querySelectorAll<HTMLElement>('.set-title, .set-heading')) {
    const got = norm(n.textContent)
    // A title may carry a badge after its words (for example "Changed"), so a leading match counts.
    if (got === want || got.startsWith(`${want} `)) return (n.closest('.set-row') || n.closest('.set-section')) as HTMLElement | null
  }
  return null
}

/** Apply `cls` to `el` for `ms`, restarting the CSS animation and replacing any pending cleanup timer. */
export function flashClass(el: HTMLElement, cls: string, ms: number): void {
  let map = timers.get(el)
  if (!map) {
    map = new Map()
    timers.set(el, map)
  }
  const prev = map.get(cls)
  if (prev !== undefined) clearTimeout(prev)
  el.classList.remove(cls)
  void el.offsetWidth // restart the animation when it is flashed twice in a row
  el.classList.add(cls)
  map.set(
    cls,
    setTimeout(() => {
      el.classList.remove(cls)
      map?.delete(cls)
    }, ms)
  )
}

/** Centre `el` and flash it for 2.5 s. */
export function flashElement(el: HTMLElement): void {
  const reduced = lessMotion() // Reduced or Off in Appearance, or the phone asks for reduced motion
  el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
  flashClass(el, 'hit-flash', 2500)
}
