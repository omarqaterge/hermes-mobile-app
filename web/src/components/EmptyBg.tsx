import { useEffect, useRef } from 'react'
import { HermuxMark } from './BrandLogo'
import { isAppAway, onAppAway, useMotionLevel, type MotionLevel } from '../motion'
import { useEmptyBg, type EmptyBgPref, type EmptyBgStyleId } from '../empty-bg'

type RGB = [number, number, number]

const FRAME_MS = 1000 / 24
const ALPHA_BUCKETS = 32
const ALPHA_STR: string[] = Array.from({ length: ALPHA_BUCKETS + 1 }, (_, i) => (i / ALPHA_BUCKETS).toFixed(3))
const DARK_BASE_COLORS: string[] = ALPHA_STR.map(a => `rgba(209,143,44,${a})`)
const LIGHT_BASE_COLORS: string[] = ALPHA_STR.map(a => `rgba(181,122,16,${a})`)
const DARK_DIM_COLORS: string[] = ALPHA_STR.map(a => `rgba(142,152,170,${a})`)
const LIGHT_DIM_COLORS: string[] = ALPHA_STR.map(a => `rgba(110,106,98,${a})`)
const u = (code: number): string => String.fromCharCode(code)
const MID = u(0x00b7)
const BS = u(92)

const CONTOUR_GLYPHS = ['.', MID, ':', '+', '*']
const MOLTEN_RAMP = [MID, '.', ':', '-', '=', '+', '*', '#']
const BRAILLE_GLYPHS = [0x2801, 0x2802, 0x2804, 0x2810, 0x2820, 0x2806, 0x2812, 0x2832, 0x2836].map(u)
const HORIZON_GLYPHS = [MID, '-', '~', ':', '=']

const MOLTEN_STOPS_DARK: RGB[] = [
  [118, 92, 54],
  [186, 134, 46],
  [224, 162, 54],
  [244, 198, 96],
  [255, 132, 62],
]

const MOLTEN_STOPS_LIGHT: RGB[] = [
  [156, 126, 78],
  [176, 118, 24],
  [188, 102, 16],
  [172, 74, 18],
  [146, 52, 18],
]

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123
  return n - Math.floor(n)
}

function moltenColor(v: number, isLight: boolean): RGB {
  const s = isLight ? MOLTEN_STOPS_LIGHT : MOLTEN_STOPS_DARK
  const idx = clamp01(v) * (s.length - 1)
  const i = Math.min(s.length - 2, Math.floor(idx))
  const f = idx - i
  return [
    Math.round(lerp(s[i][0], s[i + 1][0], f)),
    Math.round(lerp(s[i][1], s[i + 1][1], f)),
    Math.round(lerp(s[i][2], s[i + 1][2], f)),
  ]
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.dataset.theme === 'light'
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function monoFont(): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim()
    if (v) return v
  } catch { /* ignore */ }
  return "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
}

function drawAsciiHalo(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  styleId: Exclude<EmptyBgStyleId, 'dots' | 'off'>,
  presence: EmptyBgPref['presence'],
  tSec: number,
  w: number,
  h: number,
  dpr: number,
  fontFamily: string
): void {
  const pw = Math.round(w * dpr)
  const ph = Math.round(h * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const isLight = isLightTheme()
  const baseColors = isLight ? LIGHT_BASE_COLORS : DARK_BASE_COLORS
  const dimColors = isLight ? LIGHT_DIM_COLORS : DARK_DIM_COLORS
  const presMul = presence === 'subtle' ? 0.62 : presence === 'vivid' ? 1.38 : 1.0

  const cx = w * 0.5
  const cy = h * 0.5
  const rx = w * 0.44
  const ry = h * 0.44

  const cellW = styleId === 'blueprint' ? 14 : styleId === 'braille' ? 12 : 11
  const cellH = styleId === 'blueprint' ? 14 : styleId === 'horizon' ? 13 : 13
  const cols = Math.floor(w / cellW)
  const rows = Math.floor(h / cellH)
  const ox = (w - cols * cellW) * 0.5 + cellW * 0.5
  const oy = (h - rows * cellH) * 0.5 + cellH * 0.5

  ctx.font = `${styleId === 'braille' ? 12 : 11}px ${fontFamily}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = ox + c * cellW
      const y = oy + r * cellH
      const nx = (x - cx) / rx
      const ny = (y - cy) / ry
      const d = Math.hypot(nx, ny)
      const innerClear = clamp01((d - 0.28) / 0.24)
      const outerFade = clamp01(1 - (d - 0.56) / 0.44)
      const mask = innerClear * outerFade
      if (mask <= 0.02) continue

      let ch = ''
      let alpha = 0
      let tone: 0 | 1 | 2 = 0 // 0 = base, 1 = dim, 2 = molten custom rgb
      let moltenRgb: RGB | null = null

      if (styleId === 'contour') {
        const wave = 0.5 + 0.5 * Math.sin(d * 10.5 - tSec * 1.1 + Math.atan2(ny, nx) * 2)
        const field = clamp01(wave * 0.72 + hash2(c, r) * 0.28)
        ch = CONTOUR_GLYPHS[Math.min(CONTOUR_GLYPHS.length - 1, Math.floor(field * CONTOUR_GLYPHS.length))]
        alpha = (0.18 + field * 0.44) * mask * presMul
      } else if (styleId === 'molten') {
        const w1 = Math.sin(c * 0.34 - tSec * 1.35 + Math.sin(r * 0.45) * 1.1)
        const w2 = Math.cos(r * 0.52 + tSec * 0.9 - d * 4.5)
        const energy = clamp01(0.5 + 0.34 * w1 + 0.24 * w2)
        const idx = Math.min(MOLTEN_RAMP.length - 1, Math.floor(energy * (MOLTEN_RAMP.length - 1)))
        ch = MOLTEN_RAMP[idx]
        moltenRgb = moltenColor(energy, isLight)
        tone = 2
        alpha = (0.2 + energy * 0.52) * mask * presMul
      } else if (styleId === 'blueprint') {
        const isMajor = (c % 3 === 0) && (r % 3 === 0)
        const isH = r % 3 === 0
        const isV = c % 3 === 0
        const pulse = 0.5 + 0.5 * Math.sin(tSec * 1.2 - d * 5.0 + hash2(c, r) * 3.0)
        if (isMajor) {
          ch = '+'
          alpha = (0.34 + pulse * 0.3) * mask * presMul
        } else if (isH && (c % 3 === 1 || c % 3 === 2)) {
          ch = MID
          tone = 1
          alpha = (0.22 + pulse * 0.14) * mask * presMul
        } else if (isV) {
          ch = ':'
          tone = 1
          alpha = (0.2 + pulse * 0.14) * mask * presMul
        } else {
          continue
        }
      } else if (styleId === 'helix') {
        const diag1 = Math.sin((c + r) * 0.65 - tSec * 1.15)
        const diag2 = Math.sin((c - r) * 0.65 + tSec * 0.95)
        const v = (diag1 + diag2) * 0.5
        if (Math.abs(diag1) > 0.72 && Math.abs(diag2) > 0.72) {
          ch = '+'
          alpha = 0.54 * mask * presMul
        } else if (diag1 > 0.45) {
          ch = '/'
          alpha = 0.34 * mask * presMul
        } else if (diag2 > 0.45) {
          ch = BS
          alpha = 0.34 * mask * presMul
        } else if (v > -0.15) {
          ch = MID
          tone = 1
          alpha = 0.26 * mask * presMul
        } else {
          continue
        }
      } else if (styleId === 'braille') {
        const seed = hash2(c * 1.3, r * 1.7)
        if (seed < 0.32) continue
        const tw = 0.5 + 0.5 * Math.sin(tSec * (0.8 + seed * 1.4) + seed * 18.0)
        const gi = Math.min(BRAILLE_GLYPHS.length - 1, Math.floor((seed * 0.55 + tw * 0.45) * BRAILLE_GLYPHS.length))
        ch = BRAILLE_GLYPHS[gi]
        tone = seed > 0.68 ? 0 : 1
        alpha = (0.16 + tw * 0.48) * mask * presMul
      } else if (styleId === 'horizon') {
        const band = Math.exp(-Math.pow(ny * 1.35, 2))
        const spread = clamp01((Math.abs(nx) - 0.25) / 0.2) * clamp01(1 - (Math.abs(nx) - 0.55) / 0.45)
        const hMask = band * spread
        if (hMask <= 0.03) continue
        const sig = 0.5 + 0.5 * Math.sin(Math.abs(nx) * 14 - tSec * 1.8 + r * 0.85)
        ch = HORIZON_GLYPHS[Math.min(HORIZON_GLYPHS.length - 1, Math.floor(sig * HORIZON_GLYPHS.length))]
        alpha = (0.2 + sig * 0.56) * hMask * presMul
      }

      alpha = Math.min(0.92, alpha)
      if (alpha <= 0.015) continue
      const bucket = Math.min(ALPHA_BUCKETS, Math.max(1, Math.round(alpha * ALPHA_BUCKETS)))
      if (tone === 0) ctx.fillStyle = baseColors[bucket]
      else if (tone === 1) ctx.fillStyle = dimColors[bucket]
      else ctx.fillStyle = `rgba(${moltenRgb![0]},${moltenRgb![1]},${moltenRgb![2]},${ALPHA_STR[bucket]})`
      ctx.fillText(ch, x, y)
    }
  }
}

export function EmptyBg({ pref: prefOverride, className, paused = false }: { pref?: EmptyBgPref; className?: string; paused?: boolean }) {
  const storedPref = useEmptyBg()
  const pref = prefOverride ?? storedPref
  const appMotion: MotionLevel = useMotionLevel()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const syncRef = useRef<() => void>(() => {})
  const stateRef = useRef({
    pref,
    appMotion,
    visible: true,
    paused,
    needsRedraw: true,
  })

  stateRef.current.pref = pref
  stateRef.current.appMotion = appMotion
  stateRef.current.paused = paused
  stateRef.current.needsRedraw = true

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (pref.style === 'dots' || pref.style === 'off') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let alive = true
    let rafId = 0
    let simTime = 0
    let lastDraw = 0
    let cachedW = 10
    let cachedH = 10
    let cachedDpr = Math.min(window.devicePixelRatio || 1, 2)
    let cachedFont = monoFont()

    const measureSize = (rect?: { width: number; height: number }) => {
      const r = rect && rect.width > 0 && rect.height > 0 ? rect : canvas.getBoundingClientRect()
      cachedW = Math.max(10, Math.round(r.width))
      cachedH = Math.max(10, Math.round(r.height))
      cachedDpr = Math.min(window.devicePixelRatio || 1, 2)
    }

    const isDrawable = (): boolean =>
      alive && stateRef.current.visible && !stateRef.current.paused && !document.hidden && !isAppAway()

    const shouldAnimate = (): boolean => {
      const st = stateRef.current
      return (
        st.pref.style !== 'dots' &&
        st.pref.style !== 'off' &&
        st.pref.motion === 'gentle' &&
        st.appMotion === 'full' &&
        !prefersReducedMotion() &&
        st.visible &&
        !st.paused &&
        !document.hidden &&
        !isAppAway()
      )
    }

    const paint = (t: number) => {
      const st = stateRef.current
      if (st.pref.style === 'dots' || st.pref.style === 'off') return
      st.needsRedraw = false
      drawAsciiHalo(canvas, ctx, st.pref.style, st.pref.presence, t, cachedW, cachedH, cachedDpr, cachedFont)
    }

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const tick = (now: number) => {
      if (!alive) return
      if (!shouldAnimate()) {
        rafId = 0
        return
      }
      if (now - lastDraw >= FRAME_MS) {
        const dt = lastDraw ? Math.min(0.08, Math.max(0.004, (now - lastDraw) / 1000)) : FRAME_MS / 1000
        simTime += dt
        lastDraw = now
        paint(simTime)
      }
      rafId = requestAnimationFrame(tick)
    }

    const sync = () => {
      if (!alive) return
      if (shouldAnimate()) {
        if (!rafId) {
          lastDraw = 0
          rafId = requestAnimationFrame(tick)
        }
      } else {
        stopLoop()
        if (isDrawable()) paint(0)
        else stateRef.current.needsRedraw = true
      }
    }

    const onVis = () => sync()
    document.addEventListener('visibilitychange', onVis)
    const offAway = onAppAway(() => sync())

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(entries => {
          if (!alive) return
          measureSize(entries[0]?.contentRect)
          if (!isDrawable()) {
            stateRef.current.needsRedraw = true
            return
          }
          paint(shouldAnimate() ? simTime : 0)
        })
      : null
    ro?.observe(canvas)

    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(entries => {
          stateRef.current.visible = entries.some(e => e.isIntersecting)
          sync()
        })
      : null
    io?.observe(canvas)

    const mo = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (!alive) return
          cachedFont = monoFont()
          if (!isDrawable()) {
            stopLoop()
            stateRef.current.needsRedraw = true
            return
          }
          sync()
          if (!shouldAnimate()) paint(0)
        })
      : null
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-oled', 'data-motion', 'data-app-away'] })

    syncRef.current = sync
    measureSize()
    if (isDrawable()) paint(0)
    sync()

    return () => {
      alive = false
      syncRef.current = () => {}
      stopLoop()
      offAway()
      ro?.disconnect()
      io?.disconnect()
      mo?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [pref.style, pref.motion, pref.presence, appMotion])

  useEffect(() => {
    stateRef.current.paused = paused
    syncRef.current()
  }, [paused])

  if (pref.style === 'off') return null
  if (pref.style === 'dots') {
    return (
      <div
        className={`empty-bg-dots presence-${pref.presence}${className ? ` ${className}` : ''}`}
        aria-hidden="true"
        data-style="dots"
      />
    )
  }
  return (
    <canvas
      ref={canvasRef}
      className={`empty-bg-canvas${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      data-style={pref.style}
    />
  )
}

export function EmptyBgPreview({ pref, paused = false }: { pref: EmptyBgPref; paused?: boolean }) {
  return (
    <div className="ebg-preview" data-style={pref.style}>
      <EmptyBg pref={pref} className="ebg-preview-canvas" paused={paused} />
      <HermuxMark className="ebg-preview-logo" />
    </div>
  )
}
