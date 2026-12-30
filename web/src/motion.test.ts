// @vitest-environment happy-dom
// The look's two settings and the motion helpers (motion.ts) and the bars' heights (barinsets.ts).
import { afterEach, expect, test, vi } from 'vitest'
import { applyLook, cascade, defaultGlass, defaultMotion, glassChoice, isAppAway, motionChoice, motionLevel, onAppAway, pauseWhenHidden, railCascadeClass, setAppAway, setGlass, setMotionLevel, stagger } from './motion'
import { barInsets, onBarInsets, refreshBarInsets, watchBars } from './barinsets'
import { spinnersTicking, trackSpinner } from './components/Spinner'

afterEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.motion
  delete document.documentElement.dataset.glass
  setAppAway(false)
  vi.unstubAllGlobals()
})

test('defaults: Animations follows the phone asking for no animations, glass is on', () => {
  expect(defaultMotion(true)).toBe('off')
  expect(defaultMotion(false)).toBe('full')
  expect(defaultGlass()).toBe(true)
})

test('the defaults do not depend on the phone\'s memory or cores', () => {
  vi.stubGlobal('navigator', { ...navigator, hardwareConcurrency: 2, deviceMemory: 1 })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  applyLook()
  expect(document.documentElement.dataset.motion).toBe('full')
  expect(document.documentElement.dataset.glass).toBe('on')
})

test('a choice is kept, written on <html> and wins over the default', () => {
  expect(motionChoice()).toBe(null)
  expect(glassChoice()).toBe(null)
  setMotionLevel('reduced')
  setGlass(false)
  expect(localStorage.getItem('hm.motion')).toBe('reduced')
  expect(localStorage.getItem('hm.glass')).toBe('0')
  expect(document.documentElement.dataset.motion).toBe('reduced')
  expect(document.documentElement.dataset.glass).toBe('off')
  delete document.documentElement.dataset.motion
  applyLook()
  expect(motionLevel()).toBe('reduced')
  localStorage.setItem('hm.motion', 'bogus') // an unknown value counts as no choice
  expect(motionChoice()).toBe(null)
})

test('stagger: rows arrive a step apart, the late ones together', () => {
  expect(stagger(0)).toEqual({ animationDelay: '0ms' })
  expect(stagger(3, 30)).toEqual({ animationDelay: '90ms' })
  expect(stagger(40, 30, 10)).toEqual({ animationDelay: '300ms' })
})

test('cascade: returns integer --cascade-i clamped to [0, max] (default 8 so total reveal stays under 500ms)', () => {
  expect(cascade(0)).toEqual({ '--cascade-i': 0 })
  expect(cascade(3)).toEqual({ '--cascade-i': 3 })
  expect(cascade(8)).toEqual({ '--cascade-i': 8 })
  expect(cascade(25)).toEqual({ '--cascade-i': 8 })
  expect(cascade(-4)).toEqual({ '--cascade-i': 0 })
  expect(cascade(2.9)).toEqual({ '--cascade-i': 2 })
  expect(cascade(10, 5)).toEqual({ '--cascade-i': 5 })
})

test('away: every animation stands still, and an element given to pauseWhenHidden too, until the app is back and it is on screen', () => {
  let seen: ((e: Array<{ isIntersecting: boolean }>) => void) | null = null
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
      seen = cb
    }
    observe() {}
    disconnect() {}
  })
  const el = document.createElement('div')
  const stop = pauseWhenHidden(el)
  expect(el.hasAttribute('data-motion-paused')).toBe(false)
  setAppAway(true)
  expect(document.documentElement.hasAttribute('data-app-away')).toBe(true)
  expect(el.hasAttribute('data-motion-paused')).toBe(true)
  setAppAway(false)
  expect(el.hasAttribute('data-motion-paused')).toBe(false)
  seen!([{ isIntersecting: false }])
  expect(el.hasAttribute('data-motion-paused')).toBe(true)
  seen!([{ isIntersecting: true }])
  expect(el.hasAttribute('data-motion-paused')).toBe(false)
  stop()
  setAppAway(true)
  expect(el.hasAttribute('data-motion-paused')).toBe(false) // no longer followed
})

test('bars: their heights become the list padding and listeners hear a change', () => {
  const stage = document.createElement('div')
  const top = document.createElement('div')
  const bottom = document.createElement('div')
  let h = { top: 57, bottom: 102 }
  top.getBoundingClientRect = () => ({ height: h.top }) as DOMRect
  bottom.getBoundingClientRect = () => ({ height: h.bottom }) as DOMRect
  let fire = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) {
      fire = cb
    }
    observe() {}
    disconnect() {}
  })
  const heard: number[] = []
  const off = onBarInsets(now => heard.push(now.bottom))
  const stop = watchBars(stage, top, bottom)
  expect(stage.style.getPropertyValue('--bar-top')).toBe('57px')
  expect(stage.style.getPropertyValue('--bar-bottom')).toBe('102px')
  h = { top: 57, bottom: 130 }
  fire()
  expect(barInsets()).toEqual({ top: 57, bottom: 130 })
  fire() // no change: nobody is told again
  expect(heard).toEqual([102, 130])
  // Synchronous refresh (e.g. tray mount/unmount in useLayoutEffect) updates insets before paint.
  h = { top: 57, bottom: 162 }
  refreshBarInsets()
  expect(barInsets()).toEqual({ top: 57, bottom: 162 })
  expect(heard).toEqual([102, 130, 162])
  off()
  stop()
})

test('jump button sits 2 px above its bottom limit in both base and glass layouts', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')
  const styles = read('./styles.css')
  const glass = read('./glass.css')
  const baseJump = styles.match(/\.jump\s*\{([^}]*)\}/)
  const glassJump = glass.match(/\.chat-wrap\s*>\s*\.chat\s*>\s*\.jump\s*\{([^}]*)\}/)
  expect(baseJump, 'missing .jump rule in styles.css').not.toBeNull()
  expect(glassJump, 'missing .chat-wrap > .chat > .jump rule in glass.css').not.toBeNull()
  expect(baseJump![1]).toMatch(/\bbottom:\s*2px;/)
  expect(glassJump![1]).toMatch(/\bbottom:\s*calc\(2px \+ var\(--bar-bottom, 0px\)\);/)
})

// Off names the older animations one by one (a `*` rule would slow every restyle): this keeps the list whole.
test('Off: every animation and transition in styles.css is named in motion.css, so Off makes it instant', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const styles = read('./styles.css')
  const motion = read('./motion.css').replace(/\s+/g, ' ')
  const moving: string[] = []
  const walk = (css: string) => {
    let i = 0
    for (;;) {
      const open = css.indexOf('{', i)
      if (open < 0) return
      const prelude = css.slice(i, open).replace(/^[\s\S]*[;}]/, '').trim()
      let depth = 1
      let j = open + 1
      for (; depth; j++) depth += css[j] === '{' ? 1 : css[j] === '}' ? -1 : 0
      const body = css.slice(open + 1, j - 1)
      if (prelude.startsWith('@')) {
        if (!prelude.startsWith('@keyframes')) walk(body)
      } else {
        const moves = [...body.matchAll(/(?:^|[;\s])(animation|transition)(?:-name|-duration)?\s*:\s*([^;]+)/g)].some(
          m => !/^(none|paused|running)\b/.test(m[2].trim()),
        )
        if (moves) for (const sel of prelude.split(',')) moving.push(sel.replace(/\s+/g, ' ').trim())
      }
      i = j
    }
  }
  walk(styles)
  expect(moving.length).toBeGreaterThan(20)
  const missing = moving.filter(sel => {
    const named = [`html[data-motion='off'] ${sel}`, `html:not([data-motion='full']) ${sel}`]
    if (sel.startsWith('html')) named.push(sel.replace(/^html/, "html[data-motion='off']"))
    return !named.some(n => motion.includes(`${n},`) || motion.includes(`${n} {`))
  })
  expect(missing).toEqual([])
})

test('railCascadeClass: assigns head stem vs row segment classes by rail position', () => {
  expect(railCascadeClass(undefined, 0)).toBe('')
  expect(railCascadeClass('solo', undefined, true)).toBe('')
  expect(railCascadeClass('start', undefined, true)).toBe(' cascade-rail-head')
  expect(railCascadeClass('mid', undefined, true)).toBe(' cascade-rail-head cascade-rail-extend')
  expect(railCascadeClass('mid', 0)).toBe(' cascade-rail')
  expect(railCascadeClass('end', 3)).toBe(' cascade-rail cascade-rail-end')
  expect(railCascadeClass('start', 2)).toBe(' cascade-rail cascade-rail-start')
  expect(railCascadeClass('solo', 1)).toBe(' cascade-rail')
  expect(railCascadeClass('mid', undefined, false)).toBe('')
})

test('Crisp Cascade progressive rail reveal tokens, choreography, and budget obey the motion contract', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const rel = './motion.css'
  const css = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
  expect(css).toContain('@property --cascade-i')
  expect(css).toContain('inherits: false;')

  const ms = (name: string): number => {
    const m = css.match(new RegExp(String.raw`${name}:\s*(\d+)ms;`))
    expect(m, `missing token ${name}`).not.toBeNull()
    return Number(m![1])
  }
  const head = ms('--cascade-head')
  const staggerMs = ms('--cascade-stagger')
  const rail = ms('--cascade-rail')
  const node = ms('--cascade-node')
  const step = ms('--cascade-step')
  const sub = ms('--cascade-sub')
  // Continuous top-to-bottom rail: segment duration covers the stagger stride with slight overlap (no pause/gap),
  // and worst-case index 8 finishes strictly under 500ms.
  expect(rail).toBeGreaterThanOrEqual(staggerMs)
  expect(rail).toBeLessThanOrEqual(staggerMs + 6)
  expect(head + 8 * staggerMs + Math.max(rail, node, step)).toBeLessThan(500)
  expect(8 * staggerMs + sub).toBeLessThan(500)

  // Reduced / Off degradation tokens exist.
  expect(css).toContain('--cascade-node: 120ms;')
  expect(css).toContain('--cascade-step: 120ms;')
  expect(css).toContain('--cascade-sub: 110ms;')

  // Rail wrappers and rail rows stay stationary (no vertical translate tearing consecutive ::before segments).
  expect(css).toMatch(/\.turn-reveal\.rail-reveal,\s*\.cascade-sub\.rail-reveal\s*\{\s*animation:\s*none;\s*\}/)
  expect(css).toMatch(/\.rail-row\.cascade-rail\s*\{[^}]*animation:\s*none;/)
  expect(css).toContain('.rail-row.cascade-rail-head::before')
  expect(css).toContain('.rail-row.cascade-rail::before')
  expect(css).toContain('.rail-row.cascade-rail::after')

  // All cascade keyframes exist and animate compositor-only properties (translate, scale, opacity).
  for (const name of ['cascade-step', 'cascade-sub', 'cascade-box', 'cascade-rail', 'cascade-rail-extend', 'cascade-rail-start', 'cascade-node', 'cascade-content']) {
    const re = new RegExp('@keyframes ' + name + '\\s*\\{([\\s\\S]*?)\\n\\}')
    const match = css.match(re)
    expect(match, `missing @keyframes ${name}`).not.toBeNull()
    const props = [...match![1].matchAll(/([a-z-]+)\s*:/g)].map(m => m[1])
    for (const p of props) {
      expect(['translate', 'scale', 'opacity', 'animation-timing-function']).toContain(p)
    }
  }
  // Line draw stays solid (no opacity fade inside cascade-rail) so consecutive segments read as one continuous stroke.
  const railKf = css.match(/@keyframes cascade-rail\s*\{([\s\S]*?)\n\}/)![1]
  expect(railKf).not.toContain('opacity')
  // No universal `*` key selectors or dead `html[data-paused]` selectors in motion.css.
  expect(css).not.toContain('html[data-app-away] *')
  expect(css).not.toContain('[data-motion-paused] *')
  expect(css).not.toContain('html[data-paused]')
})

test('onAppAway & Spinner: 8 Hz spinner timer stops while app is away and resumes when back', () => {
  vi.useFakeTimers()
  try {
    const seen: boolean[] = []
    const offAway = onAppAway(a => seen.push(a))
    const el = document.createElement('span')
    const stop = trackSpinner(el)
    expect(isAppAway()).toBe(false)
    expect(spinnersTicking()).toBe(true)

    setAppAway(true)
    expect(isAppAway()).toBe(true)
    expect(seen).toEqual([true])
    expect(spinnersTicking()).toBe(false)
    const frozen = el.style.transform
    vi.advanceTimersByTime(500)
    expect(el.style.transform).toBe(frozen)

    setAppAway(false)
    expect(isAppAway()).toBe(false)
    expect(seen).toEqual([true, false])
    expect(spinnersTicking()).toBe(true)
    vi.advanceTimersByTime(125)
    expect(el.style.transform).not.toBe(frozen)

    stop()
    offAway()
    expect(spinnersTicking()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

test('watchBars: prefers ResizeObserverEntry.borderBoxSize and skips unchanged CSS variable writes', () => {
  const stage = document.createElement('div')
  const top = document.createElement('div')
  const bottom = document.createElement('div')
  const topRect = vi.fn(() => ({ height: 60 }) as DOMRect)
  const bottomRect = vi.fn(() => ({ height: 100 }) as DOMRect)
  top.getBoundingClientRect = topRect
  bottom.getBoundingClientRect = bottomRect
  let roCb: ((entries: Array<{ target: Element; borderBoxSize: Array<{ blockSize: number }> }>) => void) | null = null
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: typeof roCb) { roCb = cb }
    observe() {}
    disconnect() {}
  })
  const setProp = vi.spyOn(stage.style, 'setProperty')
  const stop = watchBars(stage, top, bottom)
  expect(setProp).toHaveBeenCalledTimes(2)
  setProp.mockClear()
  topRect.mockClear()
  bottomRect.mockClear()

  // Sub-0.5px jitter does not write style properties or call getBoundingClientRect.
  roCb!([{ target: bottom, borderBoxSize: [{ blockSize: 100.2 }] }])
  expect(setProp).not.toHaveBeenCalled()
  expect(topRect).not.toHaveBeenCalled()
  expect(bottomRect).not.toHaveBeenCalled()

  // Only the changed bar's property is updated.
  roCb!([{ target: bottom, borderBoxSize: [{ blockSize: 124 }] }])
  expect(setProp).toHaveBeenCalledTimes(1)
  expect(setProp).toHaveBeenCalledWith('--bar-bottom', '124px')
  expect(bottomRect).not.toHaveBeenCalled()
  stop()
})
