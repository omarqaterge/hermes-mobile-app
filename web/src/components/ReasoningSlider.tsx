import { useEffect, useRef, useState } from 'react'
import { REASONING_EFFORT_VALUES, type ReasoningEffortValue } from '@hermes/shared/reasoning-effort'
import { scrubHaptic } from '../bridge'
import { useLang } from '../i18n'
import { isAppAway, onAppAway, useMotionLevel } from '../motion'
import { Icon } from './icons'
import {
  SLIDER_SPEED_MULT,
  getSliderStyle,
  useReasoningSlider,
  type ReasoningSliderPref,
  type SliderCharset,
  type SliderPalette,
  type SliderStyleSpec,
} from '../reasoning-slider'

type RGB = [number, number, number]
type WeightedStop = [number, RGB]

interface Palette {
  sample: (u: number) => RGB
  halo: (u: number) => RGB
  hot: RGB
}

const LEVELS = REASONING_EFFORT_VALUES
const LEVEL_COUNT = LEVELS.length
const MAX_IDX = LEVEL_COUNT - 1
const FRAME_MS = 1000 / 24
const MID = String.fromCharCode(0x00b7)
const FALLBACK_SHADES = [0x2591, 0x2592, 0x2593, 0x2588].map(c => String.fromCharCode(c))
const FALLBACK_QUADS = [0x2596, 0x2597, 0x2598, 0x259d, 0x259a, 0x259e, 0x259b, 0x259c, 0x2599, 0x259f, 0x2588].map(c => String.fromCharCode(c))
const FALLBACK_TILES = [0x00b7, 0x25ab, 0x25aa, 0x25a1, 0x25a3, 0x25a0].map(c => String.fromCharCode(c))
const FALLBACK_LEVELS = [0x2581, 0x2582, 0x2583, 0x2584, 0x2585, 0x2586, 0x2587, 0x2588].map(c => String.fromCharCode(c))
const FALLBACK_BRAILLE = [0x2801, 0x2802, 0x2803, 0x2807, 0x280f, 0x281f, 0x283f, 0x287f, 0x28ff].map(c => String.fromCharCode(c))
const ANSI_DROPLETS = [0x25aa, 0x2e, 0x25ab, 0x2b].map(c => String.fromCharCode(c))
const NOTCH_INDICES = Array.from({ length: Math.max(0, MAX_IDX - 1) }, (_, i) => i + 1)

interface AnsiDroplet {
  x: number
  y: number
  vx: number
  vy: number
  ch: string
  life: number
}

// Exact 7-stop molten spectrum from appearance-slider-picker-suggestions.html:
// deep burnt orange -> rust -> tangerine -> molten amber -> luminous Hermux gold -> sunlit yellow -> pale yellow
const MOLTEN_DARK: WeightedStop[] = [
  [0.00, [122, 38, 4]],
  [0.16, [164, 62, 8]],
  [0.33, [202, 98, 15]],
  [0.50, [228, 138, 28]],
  [0.68, [244, 180, 58]],
  [0.85, [252, 218, 110]],
  [1.00, [255, 245, 178]],
]
const MOLTEN_LIGHT: WeightedStop[] = [
  [0.00, [104, 30, 2]],
  [0.18, [138, 52, 4]],
  [0.38, [172, 82, 9]],
  [0.58, [198, 118, 16]],
  [0.78, [218, 154, 28]],
  [1.00, [234, 190, 56]],
]
const MOLTEN_HALO_LIGHT: RGB[] = [
  [178, 66, 10],
  [214, 104, 18],
  [234, 142, 28],
  [244, 174, 44],
  [248, 198, 68],
]

// Pure Hermux gold only (no deep-orange/yellow molten spectrum shift)
const GOLD_DARK: RGB[] = [
  [168, 120, 38],
  [196, 142, 48],
  [216, 158, 56],
  [230, 170, 64],
  [240, 184, 78],
  [248, 198, 96],
]
const GOLD_LIGHT: RGB[] = [
  [136, 92, 14],
  [156, 108, 18],
  [174, 120, 22],
  [190, 132, 26],
  [204, 144, 32],
  [214, 154, 38],
]
const GOLD_HALO_LIGHT: RGB[] = [
  [186, 132, 28],
  [212, 154, 40],
  [230, 174, 58],
  [242, 192, 82],
]

// Thermal: cool cyan/teal -> warm amber -> hot ember
const THERMAL_DARK: RGB[] = [
  [54, 192, 224],
  [86, 210, 214],
  [218, 184, 74],
  [244, 150, 52],
  [255, 112, 48],
]
const THERMAL_LIGHT: RGB[] = [
  [14, 112, 138],
  [22, 136, 144],
  [146, 128, 28],
  [192, 114, 16],
  [210, 76, 14],
]
const THERMAL_HALO_LIGHT: RGB[] = [
  [34, 158, 186],
  [56, 178, 180],
  [204, 166, 52],
  [234, 138, 36],
  [242, 100, 32],
]

// Monochrome: graphite/ink (light) and silver/white (dark)
const MONO_DARK: RGB[] = [
  [124, 132, 144],
  [162, 170, 182],
  [198, 206, 218],
  [230, 236, 244],
  [250, 252, 255],
]
const MONO_LIGHT: RGB[] = [
  [86, 92, 102],
  [64, 70, 78],
  [46, 50, 58],
  [30, 34, 40],
  [16, 18, 22],
]
const MONO_HALO_LIGHT: RGB[] = [
  [114, 120, 132],
  [86, 92, 104],
  [60, 66, 76],
]

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function lerp(a: number, b: number, tVal: number): number {
  return a + (b - a) * tVal
}

function lerpRGB(a: RGB, b: RGB, tVal: number): RGB {
  return [
    Math.round(lerp(a[0], b[0], tVal)),
    Math.round(lerp(a[1], b[1], tVal)),
    Math.round(lerp(a[2], b[2], tVal)),
  ]
}

function rgba(rgb: RGB, a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`
}

function sampleStops(u: number, stops: RGB[]): RGB {
  const clamped = clamp(u, 0, 1)
  const n = stops.length - 1
  const scaled = clamped * n
  const idx = Math.min(n - 1, Math.floor(scaled))
  return lerpRGB(stops[idx], stops[idx + 1], scaled - idx)
}

function sampleWeightedStops(u: number, stops: WeightedStop[]): RGB {
  const tVal = clamp(u, 0, 1)
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i]
    const [t1, c1] = stops[i + 1]
    if (tVal <= t1) {
      const f = t1 === t0 ? 0 : (tVal - t0) / (t1 - t0)
      return lerpRGB(c0, c1, f)
    }
  }
  return stops[stops.length - 1][1]
}

function buildPalette(norm: number, light: boolean, mode: SliderPalette): Palette {
  if (mode === 'mono') {
    const stops = light ? MONO_LIGHT : MONO_DARK
    const haloStops = light ? MONO_HALO_LIGHT : MONO_DARK
    return {
      sample: u => sampleStops(u, stops),
      halo: u => sampleStops(light ? u : clamp(u * 0.8 + 0.2, 0, 1), haloStops),
      hot: light ? [0, 0, 0] : [255, 255, 255],
    }
  }
  if (mode === 'thermal') {
    const stops = light ? THERMAL_LIGHT : THERMAL_DARK
    const haloStops = light ? THERMAL_HALO_LIGHT : THERMAL_DARK
    return {
      sample: u => sampleStops(clamp(u * 0.72 + norm * 0.34, 0, 1), stops),
      halo: u => sampleStops(clamp(u * 0.72 + norm * 0.34, 0, 1), haloStops),
      hot: light ? [255, 246, 210] : [255, 249, 206],
    }
  }
  if (mode === 'gold') {
    const stops = light ? GOLD_LIGHT : GOLD_DARK
    const haloStops = light ? GOLD_HALO_LIGHT : GOLD_DARK
    return {
      sample: u => sampleStops(u, stops),
      halo: u => sampleStops(clamp(u * 0.85 + 0.15, 0, 1), haloStops),
      hot: light ? [255, 246, 210] : [255, 249, 206],
    }
  }
  // 'spectrum': exact 7-stop full molten spectrum from appearance-slider-picker-suggestions.html
  const stops = light ? MOLTEN_LIGHT : MOLTEN_DARK
  return {
    sample: u => sampleWeightedStops(u, stops),
    halo: u => light
      ? sampleStops(clamp(u * 0.85 + 0.1, 0, 1), MOLTEN_HALO_LIGHT)
      : sampleWeightedStops(clamp(u * 0.85 + 0.1, 0, 1), MOLTEN_DARK),
    hot: light ? [255, 246, 210] : [255, 249, 206],
  }
}

function isLightTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light'
}

function effortToIndex(value: string): number {
  const idx = LEVELS.indexOf(value as ReasoningEffortValue)
  return idx >= 0 ? idx : 3 // fallback to 'medium'
}

function drawAmbientWash(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  fillX: number,
  pal: Palette,
  light: boolean,
  extra = 38,
): void {
  if (fillX <= 2) return
  const endX = Math.min(W, fillX + extra)
  const wash = ctx.createLinearGradient(0, 0, endX, 0)
  if (light) {
    // Rich luminous halo wash in light mode so every character sits inside a cohesive colored aura
    wash.addColorStop(0, rgba(pal.halo(0.14), 0.24))
    wash.addColorStop(0.45, rgba(pal.halo(0.50), 0.28))
    wash.addColorStop(0.82, rgba(pal.halo(0.86), 0.18))
    wash.addColorStop(1, rgba(pal.halo(1.0), 0))
  } else {
    wash.addColorStop(0, rgba(pal.sample(0.12), 0.22))
    wash.addColorStop(0.50, rgba(pal.sample(0.52), 0.24))
    wash.addColorStop(0.85, rgba(pal.sample(0.88), 0.12))
    wash.addColorStop(1, rgba(pal.sample(1.0), 0))
  }
  ctx.fillStyle = wash
  ctx.fillRect(0, 0, endX, H)
}

function setGlyphHalo(
  ctx: CanvasRenderingContext2D,
  pal: Palette,
  colorPos: number,
  energy: number,
  quiet: number,
  light: boolean,
): void {
  if (light) {
    // Every filled glyph gets a consistent colored halo in light mode (softened only directly behind labels)
    if (quiet > 0.24) {
      ctx.shadowColor = rgba(pal.halo(colorPos), clamp((0.46 + energy * 0.30) * quiet, 0.16, 0.72))
      ctx.shadowBlur = 6.2
    } else {
      ctx.shadowBlur = 0
    }
  } else if (energy > 0.56 && quiet > 0.55) {
    ctx.shadowColor = rgba(pal.halo(colorPos), clamp(0.46 * quiet, 0.15, 0.54))
    ctx.shadowBlur = 6.5
  } else {
    ctx.shadowBlur = 0
  }
}

function clearShadow(ctx: CanvasRenderingContext2D): void {
  ctx.shadowBlur = 0
  ctx.shadowColor = 'transparent'
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w * 0.5, h * 0.5)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.lineTo(x + w - rad, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad)
  ctx.lineTo(x + w, y + h - rad)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
  ctx.lineTo(x + rad, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad)
  ctx.lineTo(x, y + rad)
  ctx.quadraticCurveTo(x, y, x + rad, y)
  ctx.closePath()
}

function idleColor(light: boolean): string {
  return light ? 'rgba(40,36,28,0.16)' : 'rgba(255,255,255,0.08)'
}

export function ReasoningSlider({
  value,
  onChange,
  pref: prefProp,
  label,
  className,
  paused = false,
}: {
  value: string
  onChange: (value: ReasoningEffortValue) => void
  pref?: ReasoningSliderPref
  label?: string
  className?: string
  paused?: boolean
}) {
  const { t } = useLang()
  const livePref = useReasoningSlider()
  const pref = prefProp ?? livePref
  const motion = useMotionLevel()

  const barRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const filledLayerRef = useRef<HTMLDivElement>(null)
  const iconBaseRef = useRef<HTMLSpanElement>(null)
  const iconFilledRef = useRef<HTMLSpanElement>(null)

  const propIdx = effortToIndex(value)
  const prevPropIdxRef = useRef(propIdx)
  const [localIdx, setLocalIdx] = useState<number | null>(null)
  if (prevPropIdxRef.current !== propIdx) {
    prevPropIdxRef.current = propIdx
    if (localIdx !== null) setLocalIdx(null)
  }
  const currentIdx = localIdx ?? propIdx
  const currentLevel = LEVELS[currentIdx]

  const [roll, setRoll] = useState<{ idx: number; dir: 1 | -1; seq: number }>(() => ({
    idx: currentIdx,
    dir: 1,
    seq: 0,
  }))
  if (roll.idx !== currentIdx) {
    setRoll({
      idx: currentIdx,
      dir: currentIdx < roll.idx ? -1 : 1,
      seq: roll.seq + 1,
    })
  }
  const rollClass = motion === 'off' || roll.seq === 0 ? '' : (roll.dir < 0 ? 'rs-roll-down' : 'rs-roll-up')

  const style = getSliderStyle(pref.style)
  const isLiquid = style.engine === 'liquid'
  const displayLabel = label ?? t('settings.appearance.reasoningLabel')
  const sparkRot = currentIdx * 18
  const sparkScale = currentIdx === 0 ? 0.85 : Number((0.95 + (currentIdx / MAX_IDX) * 0.18).toFixed(2))

  const revertTimerRef = useRef<number | null>(null)
  const wakeRef = useRef<() => void>(() => {})
  const lastClipPathRef = useRef<string | null>(null)
  const lastBoxShadowRef = useRef<string | null>(null)
  const lastSpinCharRef = useRef<string | null>(null)
  const stateRef = useRef({
    idx: currentIdx,
    targetFill: currentIdx / MAX_IDX,
    fill: currentIdx / MAX_IDX,
    vel: 0,
    targetOver: 0,
    over: 0,
    velOver: 0,
    sloshPos: 0,
    sloshVel: 0,
    bump: 0,
    dragging: false,
    droplets: [] as AnsiDroplet[],
    width: 0,
    height: 56,
    visible: true,
    paused,
    needsRedraw: true,
    pref,
    motion,
    onChange,
  })
  stateRef.current.pref = pref
  stateRef.current.motion = motion
  stateRef.current.paused = paused
  stateRef.current.onChange = onChange
  if (!stateRef.current.dragging && stateRef.current.idx !== currentIdx) {
    const dir = currentIdx >= stateRef.current.idx ? 1 : -1
    stateRef.current.idx = currentIdx
    stateRef.current.targetFill = currentIdx / MAX_IDX
    stateRef.current.bump = motion === 'off' ? 0 : 1
    if (motion !== 'off') stateRef.current.sloshVel += dir * 20
    if (motion === 'off') {
      stateRef.current.fill = stateRef.current.targetFill
      stateRef.current.vel = 0
    }
    stateRef.current.needsRedraw = true
  }

  useEffect(() => () => {
    if (revertTimerRef.current !== null) window.clearTimeout(revertTimerRef.current)
  }, [])

  useEffect(() => {
    stateRef.current.needsRedraw = true
    wakeRef.current()
  }, [currentIdx, pref.style, pref.charset, pref.palette, pref.speed, motion])

  useEffect(() => {
    const bar = barRef.current
    const canvas = canvasRef.current
    if (!bar || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let alive = true
    let W = 0
    let H = 0
    let lastTime = performance.now()
    let lastDraw = 0
    let simTime = 12.4
    let flowCols = 14.2
    let wavePhase = 2.4
    let spinPhase = 0
    let rafId = 0
    let scheduleFn: () => void = () => {}

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const resize = () => {
      const r = bar.getBoundingClientRect()
      if (!r.width || !r.height) return
      W = r.width
      H = r.height
      stateRef.current.width = W
      stateRef.current.height = H
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      stateRef.current.needsRedraw = true
      scheduleFn()
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    ro?.observe(bar)
    resize()

    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(entries => {
          stateRef.current.visible = entries[0]?.isIntersecting ?? true
          if (stateRef.current.visible) {
            stateRef.current.needsRedraw = true
            scheduleFn()
          } else {
            stopLoop()
          }
        }, { threshold: 0.01 })
      : null
    io?.observe(bar)

    const mo = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (document.hidden || isAppAway() || !stateRef.current.visible) {
            stopLoop()
            stateRef.current.needsRedraw = true
            return
          }
          stateRef.current.needsRedraw = true
          scheduleFn()
        })
      : null
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-app-away', 'data-motion'] })

    const onVis = () => {
      if (!document.hidden && !isAppAway()) {
        lastTime = performance.now()
        stateRef.current.needsRedraw = true
        scheduleFn()
      } else {
        stopLoop()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    const offAway = onAppAway(away => {
      if (away) {
        stopLoop()
      } else if (!document.hidden) {
        lastTime = performance.now()
        stateRef.current.needsRedraw = true
        scheduleFn()
      }
    })

    const labelQuietFactor = (px: number, py: number): number => {
      const dy = (py - H * 0.5) / 13.5
      const dlx = (px - 62) / 58
      const drx = (px - (W - 42)) / 42
      const dMin = Math.min(Math.sqrt(dlx * dlx + dy * dy), Math.sqrt(drx * drx + dy * dy))
      const tNorm = clamp((dMin - 0.50) / 0.65, 0, 1)
      const s = tNorm * tNorm * (3 - 2 * tNorm)
      return 0.05 + s * 0.95
    }

    const capsuleSafeAlpha = (px: number, py: number): number =>
      clamp(Math.min(px, W - px) / 8, 0, 1) * clamp(Math.min(py, H - py) / 4, 0, 1)

    const sampleFrontX = (tNorm: number, baseX: number, norm: number, velIdx: number, sloshPos: number): number => {
      if (baseX <= 0.5) return 0
      if (baseX >= W - 0.5) return W
      const amp = 1.5 + norm * 2.1 + Math.min(3.2, Math.abs(velIdx) * 0.5)
      const tilt = (tNorm - 0.5) * sloshPos * 1.1
      return clamp(baseX + tilt + Math.sin(tNorm * Math.PI * 2.1 - wavePhase * 1.35) * amp, 0, W)
    }

    const drawPure = (
      spec: SliderStyleSpec,
      light: boolean,
      fillX: number,
      norm: number,
      pal: Palette,
      cs: SliderCharset,
      frameDt: number,
      speedMult: number,
      velIdx: number,
      sloshPos: number,
    ) => {
      const rows = spec.rows ?? 4
      const cw = spec.cellW
      const ch = H / rows
      const cols = Math.ceil(W / cw)
      flowCols += frameDt * (3.6 + norm * 14.5 + Math.min(10, Math.abs(velIdx) * 2.2)) * speedMult

      // Rich multi-stop ambient tint matching appearance-slider-picker-suggestions.html (with luminous light-mode halo)
      if (fillX > 1) {
        const isFull = fillX >= W - 1.5
        const gEnd = isFull ? W : Math.min(W, fillX + 24)
        const g = ctx.createLinearGradient(0, 0, Math.max(40, gEnd), 0)
        if (light) {
          g.addColorStop(0.00, rgba(pal.halo(0.05), 0.22))
          g.addColorStop(0.28, rgba(pal.halo(0.30), 0.24))
          g.addColorStop(0.58, rgba(pal.halo(0.62), 0.23))
          g.addColorStop(0.84, rgba(pal.halo(0.88), isFull ? 0.20 : 0.14))
          g.addColorStop(1.00, rgba(pal.halo(1.00), isFull ? 0.16 : 0))
        } else {
          g.addColorStop(0.00, rgba(pal.sample(0.05), 0.24))
          g.addColorStop(0.28, rgba(pal.sample(0.30), 0.23))
          g.addColorStop(0.58, rgba(pal.sample(0.62), 0.22))
          g.addColorStop(0.84, rgba(pal.sample(0.88), isFull ? 0.20 : 0.12))
          g.addColorStop(1.00, rgba(pal.sample(1.00), isFull ? 0.16 : 0))
        }
        ctx.fillStyle = g
        ctx.fillRect(0, 0, gEnd, H)
      }

      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      const fullRamp = cs.chars ?? ['.', ':', '-', '~', '=', '+', '*', '#', '%', '@']
      const minLen = Math.min(4, fullRamp.length)
      const activeLen = Math.max(minLen, Math.round(lerp(minLen, fullRamp.length, Math.pow(norm, 0.82))))
      const laneSpeed = [0.92, 1.16, 1.02, 0.86]
      const lanePhase = [0.0, 7.3, 14.9, 22.1]

      for (let r = 0; r < rows; r++) {
        const py = (r + 0.5) * ch
        const fx = sampleFrontX(py / H, fillX, norm, velIdx, sloshPos)
        const ls = laneSpeed[r % laneSpeed.length]
        const lp = lanePhase[r % lanePhase.length]
        for (let c = 0; c < cols; c++) {
          const px = (c + 0.5) * cw
          const dist = fx - px
          const q = labelQuietFactor(px, py)
          const safe = capsuleSafeAlpha(px, py)
          if (dist > -18 && fillX > 1) {
            const edgeFade = fillX >= W - 1.5 ? 1 : clamp((dist + 18) / 36, 0, 1)
            const se = edgeFade * edgeFade * (3 - 2 * edgeFade)
            const u = c - flowCols * ls + lp
            const w1 = Math.sin(u * 0.35)
            const w2 = Math.sin(u * 0.76 + 1.4) * 0.55
            const w3 = Math.cos(u * 1.42 - 0.8) * 0.30
            const flowWave = ((w1 + w2 + w3) / 1.85) * 0.5 + 0.5
            const energy = clamp(flowWave * (0.58 + norm * 0.42) * (0.25 + se * 0.75), 0, 0.99)
            const sym = se < 0.25 ? (se < 0.12 ? '.' : ':') : fullRamp[Math.floor(energy * activeLen)]

            const xRatio = clamp(px / Math.max(24, fillX), 0, 1)
            const shadeT = clamp(xRatio * 0.84 + energy * 0.22 - 0.04, 0, 1)
            let rgb = pal.sample(shadeT)
            if (energy > 0.78 && xRatio > 0.55) {
              rgb = lerpRGB(rgb, pal.hot, ((energy - 0.78) / 0.22) * 0.45)
            }
            const baseAlpha = ((light ? 0.52 : 0.40) + energy * (light ? 0.46 : 0.58)) * (0.18 + se * 0.82)
            const alpha = clamp(baseAlpha * q * safe, 0, 1)
            if (alpha > 0.025) {
              if (light) setGlyphHalo(ctx, pal, shadeT, energy, q, true)
              else clearShadow(ctx)
              ctx.fillStyle = rgba(rgb, alpha)
              ctx.fillText(sym, px, py)
            }
          } else {
            const a = 0.13 * q * safe
            if (a > 0.02) {
              clearShadow(ctx)
              ctx.fillStyle = light ? `rgba(25,22,16,${a.toFixed(3)})` : `rgba(236,234,228,${a.toFixed(3)})`
              ctx.fillText(cs.idle || '.', px, py)
            }
          }
        }
      }
      clearShadow(ctx)
    }

    const drawLiquid = (
      light: boolean,
      fillX: number,
      norm: number,
      pal: Palette,
      paletteMode: SliderPalette,
      charsetIdx: 0 | 1 | 2,
      frameDt: number,
      speedMult: number,
      velIdx: number,
      bump: number,
      dragging: boolean,
    ) => {
      flowCols += frameDt * (1.8 + norm * 3.4) * speedMult
      const clampedFillX = norm <= 0.003 ? 0 : clamp(fillX, 0, W)
      const isFull = clampedFillX >= W - 1

      // 1. Smooth liquid fill gradient + top inner specular glass highlight + optional caustic shimmer + detent ripple
      if (clampedFillX > 0.5) {
        ctx.save()
        ctx.beginPath()
        if (isFull) {
          ctx.rect(0, 0, W, H)
        } else {
          const r = Math.min(14, clampedFillX * 0.5, H * 0.5)
          ctx.moveTo(0, 0)
          ctx.lineTo(Math.max(0, clampedFillX - r), 0)
          ctx.quadraticCurveTo(clampedFillX, 0, clampedFillX, r)
          ctx.lineTo(clampedFillX, H - r)
          ctx.quadraticCurveTo(clampedFillX, H, Math.max(0, clampedFillX - r), H)
          ctx.lineTo(0, H)
          ctx.closePath()
        }
        ctx.clip()

        const grad = ctx.createLinearGradient(0, 0, W, 0)
        if (paletteMode === 'gold') {
          if (light) {
            grad.addColorStop(0.00, '#9a6009')
            grad.addColorStop(0.52, '#b87c11')
            grad.addColorStop(1.00, '#d1931f')
          } else {
            grad.addColorStop(0.00, '#9f6315')
            grad.addColorStop(0.52, '#d18f2c')
            grad.addColorStop(1.00, '#f0b44e')
          }
        } else if (paletteMode === 'spectrum') {
          const stops = light ? MOLTEN_LIGHT : MOLTEN_DARK
          for (const [stop, rgb] of stops) {
            grad.addColorStop(stop, rgba(rgb, 1))
          }
        } else if (paletteMode === 'thermal') {
          const stops = light ? THERMAL_LIGHT : THERMAL_DARK
          for (let i = 0; i < stops.length; i++) {
            grad.addColorStop(i / (stops.length - 1), rgba(stops[i], 1))
          }
        } else {
          const stops = light ? MONO_LIGHT : MONO_DARK
          for (let i = 0; i < stops.length; i++) {
            grad.addColorStop(i / (stops.length - 1), rgba(stops[i], 1))
          }
        }
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, clampedFillX, H)

        // Charset 2 (Shimmer): subtle glossy caustic shimmer wave gliding across the liquid
        if (charsetIdx === 2) {
          const span = Math.max(90, W * 0.36)
          const phase = ((flowCols * 24) % (W + span * 2)) - span
          const sh = ctx.createLinearGradient(phase - span * 0.5, 0, phase + span * 0.5, H * 0.35)
          sh.addColorStop(0, 'rgba(255,255,255,0)')
          sh.addColorStop(0.5, light ? 'rgba(255,255,255,0.24)' : 'rgba(255,250,230,0.18)')
          sh.addColorStop(1, 'rgba(255,255,255,0)')
          ctx.fillStyle = sh
          ctx.fillRect(0, 0, clampedFillX, H)
        }

        // Detent ripple flash sweeping across the liquid right edge on notch crossing
        if (bump > 0.01) {
          const rip = ctx.createLinearGradient(0, 0, clampedFillX, 0)
          rip.addColorStop(0.55, 'rgba(255,248,224,0)')
          rip.addColorStop(0.94, `rgba(255,248,224,${(0.42 * bump).toFixed(3)})`)
          rip.addColorStop(1.00, `rgba(255,255,255,${(0.72 * bump).toFixed(3)})`)
          ctx.fillStyle = rip
          ctx.fillRect(0, 0, clampedFillX, H)
        }
        ctx.restore()
      }

      // 2. Bottom machined micro-ticks inside capsule (Classic & Shimmer; hidden in Clean)
      if (charsetIdx !== 1) {
        const curVal = norm * MAX_IDX
        for (let i = 1; i < MAX_IDX; i++) {
          const tx = (i / MAX_IDX) * W
          const dist = Math.abs(i - curVal)
          const wave = Math.max(0, 1 - dist / 1.4)
          const th = 4 + wave * (dragging ? 6.5 : 3)
          const alpha = 0.45 + wave * 0.55
          const passed = i <= curVal
          let color: string
          if (passed) {
            if (light) color = 'rgba(255,255,255,0.48)'
            else if (paletteMode === 'spectrum' && i < 4) color = 'rgba(255,248,220,0.42)'
            else color = 'rgba(26,18,5,0.34)'
          } else {
            color = light ? 'rgba(25,22,16,0.22)' : 'rgba(255,255,255,0.24)'
          }
          ctx.save()
          ctx.globalAlpha = alpha
          ctx.fillStyle = color
          const ty = H - 4 - th
          roundRectPath(ctx, tx - 1, ty, 2, th, 1)
          ctx.fill()
          ctx.restore()
        }
      }

      // 3. Luminous vertical meniscus grip sitting right at the liquid boundary
      if (norm > 0.02) {
        const mx = clamp(clampedFillX - 6, 5, W - 6)
        const mw = dragging ? 4.5 : 3.5
        const mh = dragging ? 30 : 22
        const skewRad = clamp(-velIdx * 0.9, -11, 11) * (Math.PI / 180)
        ctx.save()
        ctx.translate(mx, H * 0.5)
        ctx.transform(1, 0, Math.tan(skewRad), 1, 0, 0)
        ctx.shadowColor = rgba(pal.halo(0.84), 0.85)
        ctx.shadowBlur = 12
        ctx.fillStyle = dragging ? 'rgba(255,255,255,0.96)' : 'rgba(255,255,255,0.86)'
        roundRectPath(ctx, -mw * 0.5, -mh * 0.5, mw, mh, mw * 0.5)
        ctx.fill()
        ctx.restore()
        clearShadow(ctx)
      }
    }

    const drawAnsiBlock = (
      spec: SliderStyleSpec,
      light: boolean,
      fillX: number,
      norm: number,
      pal: Palette,
      cs: SliderCharset,
      frameDt: number,
      tVal: number,
      speedMult: number,
      velIdx: number,
      sloshPos: number,
    ) => {
      const rows = spec.rows ?? 4
      const cw = spec.cellW
      const ch = H / rows
      const cols = Math.ceil(W / cw) + 1
      const sh = cs.shades ?? FALLBACK_SHADES
      const droplets = stateRef.current.droplets

      // Subtle warm gradient backing beneath solid blocks so no seams bleed through
      if (fillX > 0.5) {
        const endX = Math.max(0, fillX - 8)
        if (endX > 1) {
          const under = ctx.createLinearGradient(0, 0, Math.max(40, fillX), 0)
          under.addColorStop(0.0, rgba(pal.sample(0.08), light ? 0.78 : 0.72))
          under.addColorStop(0.68, rgba(pal.sample(0.56), light ? 0.68 : 0.62))
          under.addColorStop(1.0, rgba(pal.sample(0.92), light ? 0.24 : 0.18))
          ctx.fillStyle = under
          ctx.fillRect(0, 0, endX, H)
        }
      }

      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'

      for (let r = 0; r < rows; r++) {
        const py = (r + 0.5) * ch
        const fx = sampleFrontX(py / H, fillX, norm, velIdx, sloshPos)
        for (let c = 0; c < cols; c++) {
          const px = (c + 0.5) * cw
          const dist = fx - px
          const xRatio = clamp(px / Math.max(40, fillX), 0, 1)
          const colRgb = pal.sample(clamp(xRatio * 0.92, 0, 1))

          if (dist > 22) {
            // Solid block core with travelling caustic shimmer
            const wave = Math.sin(c * 0.28 - tVal * (4.0 + norm * 5.0) * speedMult + r * 0.9)
            const sym = wave > 0.82 ? sh[2] : sh[3]
            ctx.fillStyle = rgba(colRgb, wave > 0.82 ? 0.94 : 0.96)
            ctx.fillText(sym, px, py)
          } else if (dist > 11) {
            ctx.fillStyle = rgba(pal.sample(0.72), 0.95)
            ctx.fillText(sh[2], px, py)
          } else if (dist > 2) {
            ctx.fillStyle = rgba(pal.sample(0.90), 0.96)
            ctx.fillText(sh[1], px, py)
          } else if (dist > -8 && fillX > 1) {
            ctx.fillStyle = rgba(pal.sample(0.96), 0.72)
            ctx.fillText(sh[0], px, py)
          } else {
            ctx.fillStyle = light ? 'rgba(25,22,16,0.11)' : 'rgba(236,234,228,0.11)'
            ctx.fillText(cs.idle || MID, px, py)
          }
        }
      }

      // Flying ANSI droplets spawned on detent crossings
      if (droplets.length > 0) {
        ctx.font = `700 11px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
        for (let i = droplets.length - 1; i >= 0; i--) {
          const d = droplets[i]
          d.x += d.vx * frameDt
          d.y += d.vy * frameDt
          d.vy += 260 * frameDt
          d.life -= frameDt * 2.1
          if (d.life <= 0) {
            droplets.splice(i, 1)
            continue
          }
          ctx.fillStyle = rgba(pal.sample(0.94), clamp(d.life, 0, 1))
          ctx.fillText(d.ch, d.x, d.y)
        }
      }
      clearShadow(ctx)
    }

    const drawFlow = (spec: SliderStyleSpec, light: boolean, fillX: number, norm: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const rows = spec.rows ?? 3
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const padY = 5.5
      const rowH = (H - padY * 2) / rows
      const ramp = cs.ramp ?? ['.', ':', '-', '~', '=', '+', '*', '#', '@']

      drawAmbientWash(ctx, W, H, fillX, pal, light, 42)
      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      const scrollRate = (2.6 + norm * 3.8) * speedMult
      for (let r = 0; r < rows; r++) {
        const py = padY + (r + 0.5) * rowH
        const lanePhase = r * 2.27
        const laneSpeed = scrollRate * (r === 1 ? 1.14 : r === 0 ? 0.94 : 0.84)
        for (let c = 0; c < cols; c++) {
          const px = c * cellW + cellW * 0.5
          const edgeWave = Math.sin(r * 1.9 + tVal * 2.5 * speedMult) * 14 + Math.sin(r * 3.1 - tVal * 1.6 * speedMult) * 7
          const localFillX = fillX + edgeWave
          if (px > localFillX) {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
            continue
          }
          const xFlow = c - tVal * laneSpeed
          const w1 = Math.sin(xFlow * 0.44 + lanePhase) * 0.5 + 0.5
          const w2 = Math.sin(xFlow * 0.18 - r * 1.4 + lanePhase * 0.65) * 0.5 + 0.5
          const w3 = Math.sin(xFlow * 0.85 + r * 2.3) * 0.5 + 0.5
          const energy = clamp(w1 * 0.52 + w2 * 0.34 + w3 * 0.14, 0, 1)

          const edgeTaper = clamp((localFillX - px) / 38, 0, 1)
          const density = clamp((0.18 + energy * 0.84) * Math.pow(edgeTaper, 0.55), 0, 1)
          const ch = ramp[Math.min(ramp.length - 1, Math.floor(density * ramp.length))]

          const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
          const colorPos = clamp(xProg * 0.58 + energy * 0.44 - (1 - edgeTaper) * 0.08, 0, 1)
          const rgb = pal.sample(colorPos)
          const quiet = labelQuietFactor(px, py)
          const alpha = clamp((0.40 + density * 0.58) * Math.pow(edgeTaper, 0.45) * quiet, 0.08, 0.98)
          setGlyphHalo(ctx, pal, colorPos, density, quiet, light)
          ctx.fillStyle = rgba(rgb, alpha)
          ctx.fillText(ch, px, py)
        }
      }
      clearShadow(ctx)
    }

    const drawBlockCrt = (spec: SliderStyleSpec, light: boolean, fillX: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const rows = 4
      const rowH = H / rows
      const sh = cs.shades ?? FALLBACK_SHADES

      if (fillX > 2) {
        const endX = Math.min(W, fillX + 18)
        const g = ctx.createLinearGradient(0, 0, endX, 0)
        g.addColorStop(0, rgba(pal.sample(0.06), light ? 0.92 : 0.93))
        g.addColorStop(0.46, rgba(pal.sample(0.46), light ? 0.93 : 0.95))
        g.addColorStop(0.80, rgba(pal.sample(0.84), light ? 0.86 : 0.92))
        g.addColorStop(0.92, rgba(pal.halo(0.92), light ? 0.42 : 0.30))
        g.addColorStop(1, rgba(pal.halo(1.0), 0))
        ctx.fillStyle = g
        ctx.fillRect(0, 0, endX, H)
      }

      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let r = 0; r < rows; r++) {
        const py = r * rowH + rowH * 0.5
        for (let c = 0; c < cols; c++) {
          const px = c * cellW + cellW * 0.5
          const edgeWave = Math.sin(r * 1.4 + tVal * 2.8 * speedMult) * 5
          const d = (fillX + edgeWave) - px
          if (d >= 16) {
            clearShadow(ctx)
            const shimmer = Math.sin(c * 0.34 - tVal * 2.2 * speedMult + r * 0.9) * 0.5 + 0.5
            const ch = shimmer > 0.78 ? sh[3] : shimmer > 0.42 ? sh[2] : sh[1]
            const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
            const col = pal.sample(clamp(xProg * 0.55 + shimmer * 0.45, 0, 1))
            ctx.fillStyle = rgba(col, light ? 0.26 : 0.30)
            ctx.fillText(ch, px, py)
          } else if (d >= -16) {
            const u = clamp((d + 16) / 32, 0, 1)
            const ch = u > 0.72 ? sh[3] : u > 0.45 ? sh[2] : u > 0.22 ? sh[1] : sh[0]
            const colorPos = clamp(0.70 + u * 0.30, 0, 1)
            ctx.shadowColor = rgba(pal.halo(colorPos), light ? 0.68 : 0.52)
            ctx.shadowBlur = light ? 6.5 : 6.5
            ctx.fillStyle = rgba(pal.sample(colorPos), 0.42 + u * 0.56)
            ctx.fillText(ch, px, py)
          } else {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
          }
        }
      }
      clearShadow(ctx)
    }

    const drawBlockQuad = (spec: SliderStyleSpec, light: boolean, fillX: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const rows = 4
      const rowH = H / rows
      const q = cs.quads ?? FALLBACK_QUADS

      if (fillX > 2) {
        const endX = Math.min(W, fillX + 18)
        const g = ctx.createLinearGradient(0, 0, endX, 0)
        g.addColorStop(0, rgba(pal.sample(0.06), light ? 0.92 : 0.93))
        g.addColorStop(0.48, rgba(pal.sample(0.48), light ? 0.92 : 0.94))
        g.addColorStop(0.80, rgba(pal.sample(0.84), light ? 0.85 : 0.90))
        g.addColorStop(0.92, rgba(pal.halo(0.92), light ? 0.42 : 0.28))
        g.addColorStop(1, rgba(pal.halo(1.0), 0))
        ctx.fillStyle = g
        ctx.fillRect(0, 0, endX, H)
      }

      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let r = 0; r < rows; r++) {
        const py = r * rowH + rowH * 0.5
        for (let c = 0; c < cols; c++) {
          const px = c * cellW + cellW * 0.5
          const wave = Math.sin(r * 1.7 + tVal * 2.8 * speedMult) * 7
          const d = (fillX + wave) - px
          if (d >= 16) {
            clearShadow(ctx)
            const n = Math.sin(c * 0.45 - tVal * 2.4 * speedMult + r * 1.1) * 0.5 + 0.5
            const qi = Math.floor(n * (q.length - 3)) + 2
            const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
            ctx.fillStyle = rgba(pal.sample(clamp(xProg * 0.55 + n * 0.45, 0, 1)), light ? 0.24 : 0.28)
            ctx.fillText(q[Math.min(q.length - 1, qi)], px, py)
          } else if (d >= -16) {
            const u = clamp((d + 16) / 32, 0, 1)
            const qi = Math.min(q.length - 1, Math.floor(u * q.length))
            const colorPos = clamp(0.66 + u * 0.34, 0, 1)
            ctx.shadowColor = rgba(pal.halo(colorPos), light ? 0.68 : 0.52)
            ctx.shadowBlur = light ? 6.5 : 6.5
            ctx.fillStyle = rgba(pal.sample(colorPos), 0.42 + u * 0.56)
            ctx.fillText(q[qi], px, py)
          } else {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
          }
        }
      }
      clearShadow(ctx)
    }

    const drawBlockTiles = (spec: SliderStyleSpec, light: boolean, fillX: number, norm: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const rows = spec.rows ?? 3
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const padY = 5
      const rowH = (H - padY * 2) / rows
      const ramp = cs.ramp ?? FALLBACK_TILES

      drawAmbientWash(ctx, W, H, fillX, pal, light, 36)
      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let r = 0; r < rows; r++) {
        const py = padY + (r + 0.5) * rowH
        for (let c = 0; c < cols; c++) {
          const px = c * cellW + cellW * 0.5
          const wave = Math.sin(r * 1.9 + tVal * 2.5 * speedMult) * 10
          const localFillX = fillX + wave
          if (px > localFillX) {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
            continue
          }
          const edgeTaper = clamp((localFillX - px) / 34, 0, 1)
          const pulse = Math.sin((c - tVal * (2.5 + norm * 3.0) * speedMult) * 0.45 + r * 1.8) * 0.5 + 0.5
          const v = clamp((0.2 + pulse * 0.8) * Math.pow(edgeTaper, 0.55), 0, 1)
          const ch = ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))]
          const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
          const colorPos = clamp(xProg * 0.58 + pulse * 0.42, 0, 1)
          const rgb = pal.sample(colorPos)
          const quiet = labelQuietFactor(px, py)
          setGlyphHalo(ctx, pal, colorPos, v, quiet, light)
          ctx.fillStyle = rgba(rgb, clamp((0.38 + v * 0.60) * quiet, 0.08, 0.98))
          ctx.fillText(ch, px, py)
        }
      }
      clearShadow(ctx)
    }

    const drawBlockEq = (spec: SliderStyleSpec, light: boolean, fillX: number, norm: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const rows = spec.rows ?? 3
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const padY = 5
      const rowH = (H - padY * 2) / rows
      const levels = cs.levels ?? FALLBACK_LEVELS

      drawAmbientWash(ctx, W, H, fillX, pal, light, 36)
      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let c = 0; c < cols; c++) {
        const px = c * cellW + cellW * 0.5
        const edgeTaper = clamp((fillX + 10 - px) / 30, 0, 1)
        const colWave = Math.sin((c - tVal * (3.2 + norm * 3.5) * speedMult) * 0.42) * 0.5 + 0.5
        const colWave2 = Math.sin((c - tVal * 1.9 * speedMult) * 0.21 + 1.4) * 0.5 + 0.5
        const level = clamp((colWave * 0.62 + colWave2 * 0.38) * edgeTaper, 0, 1)
        for (let r = 0; r < rows; r++) {
          const py = padY + (r + 0.5) * rowH
          if (px > fillX + 10) {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
            continue
          }
          const laneBias = r === 0 ? 1.0 : r === 1 ? 0.85 : 0.68
          const v = clamp(level * laneBias, 0, 1)
          const ch = levels[Math.min(levels.length - 1, Math.floor(v * levels.length))]
          const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
          const colorPos = clamp(xProg * 0.55 + v * 0.45, 0, 1)
          const rgb = pal.sample(colorPos)
          const quiet = labelQuietFactor(px, py)
          setGlyphHalo(ctx, pal, colorPos, v, quiet, light)
          ctx.fillStyle = rgba(rgb, clamp((0.38 + v * 0.60) * quiet, 0.08, 0.98))
          ctx.fillText(ch, px, py)
        }
      }
      clearShadow(ctx)
    }

    const drawBlockBraille = (spec: SliderStyleSpec, light: boolean, fillX: number, norm: number, pal: Palette, cs: SliderCharset, tVal: number, speedMult: number) => {
      const rows = spec.rows ?? 3
      const cellW = spec.cellW
      const cols = Math.ceil(W / cellW) + 1
      const padY = 4.5
      const rowH = (H - padY * 2) / rows
      const ramp = cs.ramp ?? FALLBACK_BRAILLE

      drawAmbientWash(ctx, W, H, fillX, pal, light, 38)
      ctx.font = `700 ${spec.fontSize}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let r = 0; r < rows; r++) {
        const py = padY + (r + 0.5) * rowH
        for (let c = 0; c < cols; c++) {
          const px = c * cellW + cellW * 0.5
          const wave = Math.sin(r * 2.0 + tVal * 2.4 * speedMult) * 11
          const localFillX = fillX + wave
          if (px > localFillX) {
            clearShadow(ctx)
            ctx.fillStyle = idleColor(light)
            ctx.fillText(cs.idle, px, py)
            continue
          }
          const edgeTaper = clamp((localFillX - px) / 36, 0, 1)
          const xFlow = c - tVal * (2.8 + norm * 3.6) * speedMult
          const w = Math.sin(xFlow * 0.45 + r * 2.1) * 0.5 + 0.5
          const w2 = Math.sin(xFlow * 0.22 - r * 1.1) * 0.5 + 0.5
          const energy = clamp((w * 0.6 + w2 * 0.4) * Math.pow(edgeTaper, 0.5), 0, 1)
          const ch = ramp[Math.min(ramp.length - 1, Math.floor(energy * ramp.length))]
          const xProg = fillX > 8 ? clamp(px / fillX, 0, 1) : 0
          const colorPos = clamp(xProg * 0.55 + energy * 0.45, 0, 1)
          const rgb = pal.sample(colorPos)
          const quiet = labelQuietFactor(px, py)
          setGlyphHalo(ctx, pal, colorPos, energy, quiet, light)
          ctx.fillStyle = rgba(rgb, clamp((0.40 + energy * 0.58) * quiet, 0.08, 0.98))
          ctx.fillText(ch, px, py)
        }
      }
      clearShadow(ctx)
    }

    const drawFrame = (tVal: number, frameDt: number) => {
      if (!W || !H) return
      ctx.clearRect(0, 0, W, H)
      const st = stateRef.current
      const spec = getSliderStyle(st.pref.style)
      const cs = spec.charsets[st.pref.charset] ?? spec.charsets[0]
      const light = isLightTheme()
      const norm = clamp(st.fill, 0, 1)
      const fillX = norm * W
      const pal = buildPalette(norm, light, st.pref.palette)
      const speedMult = SLIDER_SPEED_MULT[st.pref.speed] ?? 1
      const velIdx = st.vel * MAX_IDX
      const activeSpeed = st.motion === 'full' && st.idx > 0 ? speedMult : 0

      wavePhase += frameDt * (2.2 + norm * 4.5 + Math.min(6, Math.abs(velIdx) * 0.8)) * activeSpeed
      spinPhase += frameDt * (st.idx === 0 || st.motion !== 'full' ? 0 : (3.2 + norm * 12) * speedMult)

      if (spec.engine === 'pure') drawPure(spec, light, fillX, norm, pal, cs, frameDt, activeSpeed, velIdx, st.sloshPos)
      else if (spec.engine === 'liquid') drawLiquid(light, fillX, norm, pal, st.pref.palette, st.pref.charset, frameDt, activeSpeed, velIdx, st.bump, st.dragging)
      else if (spec.engine === 'ansi-block') drawAnsiBlock(spec, light, fillX, norm, pal, cs, frameDt, tVal, activeSpeed, velIdx, st.sloshPos)
      else if (spec.engine === 'flow') drawFlow(spec, light, fillX, norm, pal, cs, tVal, speedMult)
      else if (spec.engine === 'block-crt') drawBlockCrt(spec, light, fillX, pal, cs, tVal, speedMult)
      else if (spec.engine === 'block-quad') drawBlockQuad(spec, light, fillX, pal, cs, tVal, speedMult)
      else if (spec.engine === 'block-tiles') drawBlockTiles(spec, light, fillX, norm, pal, cs, tVal, speedMult)
      else if (spec.engine === 'block-eq') drawBlockEq(spec, light, fillX, norm, pal, cs, tVal, speedMult)
      else drawBlockBraille(spec, light, fillX, norm, pal, cs, tVal, speedMult)

      if (filledLayerRef.current) {
        let nextClipPath = 'inset(0 100% 0 0)'
        if (spec.dualInk) {
          const pct = norm <= 0.003 ? 100 : clamp((1 - norm) * 100, 0, 100)
          nextClipPath = spec.engine === 'liquid' && pct > 0.4
            ? `inset(0 ${pct.toFixed(2)}% 0 0 round 14px)`
            : `inset(0 ${pct.toFixed(2)}% 0 0)`
        }
        if (nextClipPath !== lastClipPathRef.current) {
          filledLayerRef.current.style.clipPath = nextClipPath
          lastClipPathRef.current = nextClipPath
        }
      }

      const curValIdx = norm * MAX_IDX
      const glowAmt = spec.engine === 'liquid'
        ? (curValIdx <= 1 ? 0 : Math.pow((curValIdx - 1) / (MAX_IDX - 1), 1.35) * (st.dragging ? 1.15 : 0.82))
        : (norm > 0.65 ? (norm - 0.65) / 0.35 : 0)
      const nextBoxShadow = glowAmt > 0.02
        ? `0 0 ${(20 * glowAmt).toFixed(1)}px ${rgba(pal.halo(0.72), Number((0.26 * glowAmt).toFixed(3)))}, var(--rs-track-inner)`
        : ''
      if (nextBoxShadow !== lastBoxShadowRef.current) {
        bar.style.boxShadow = nextBoxShadow
        lastBoxShadowRef.current = nextBoxShadow
      }

      if (bar.style.transform) bar.style.transform = ''

      if (spec.engine !== 'liquid') {
        const spinArr = cs.spin ?? cs.shades ?? cs.quads ?? cs.levels ?? cs.ramp ?? cs.chars ?? [MID]
        const spinChar = st.idx === 0 || norm < 0.02
          ? (cs.idle || MID)
          : spinArr[Math.floor(spinPhase) % spinArr.length]
        if (spinChar !== lastSpinCharRef.current) {
          if (iconBaseRef.current) iconBaseRef.current.textContent = spinChar
          if (iconFilledRef.current) iconFilledRef.current.textContent = spinChar
          lastSpinCharRef.current = spinChar
        }
      } else {
        lastSpinCharRef.current = null
      }
    }

    const isMoving = (st: typeof stateRef.current): boolean =>
      Math.abs(st.targetFill - st.fill) > 0.0008 ||
      Math.abs(st.vel) > 0.002 ||
      Math.abs(st.targetOver - st.over) > 0.001 ||
      Math.abs(st.velOver) > 0.004 ||
      Math.abs(st.sloshPos) > 0.02 ||
      Math.abs(st.sloshVel) > 0.05 ||
      st.bump > 0.005

    const wantsContinue = (st: typeof stateRef.current): boolean => {
      if (!alive || document.hidden || isAppAway() || !st.visible || st.paused || st.motion === 'off') return false
      const moving = isMoving(st)
      const specNow = getSliderStyle(st.pref.style)
      const wantsIdleAnim = st.motion === 'full' && st.fill > 0.002 && (specNow.engine !== 'liquid' || st.pref.charset === 2)
      const hasParticles = st.droplets.length > 0
      return moving || wantsIdleAnim || st.dragging || hasParticles
    }

    const tick = (now: number) => {
      rafId = 0
      if (!alive) return
      const st = stateRef.current
      if (document.hidden || isAppAway() || !st.visible || st.paused) return

      const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000))
      lastTime = now

      const moving = isMoving(st)
      if (moving) {
        if (st.motion === 'off') {
          st.fill = st.targetFill
          st.vel = 0
          st.over = 0
          st.velOver = 0
          st.sloshPos = 0
          st.sloshVel = 0
          st.bump = 0
        } else {
          const kVal = st.dragging ? 620 : 320
          const dVal = st.dragging ? 34 : 21
          const prevVel = st.vel
          st.vel = (st.vel + (st.targetFill - st.fill) * kVal * dt) * Math.exp(-dVal * dt)
          st.fill += st.vel * dt
          const accelIdx = ((st.vel - prevVel) / dt) * MAX_IDX

          st.velOver = (st.velOver + (st.targetOver - st.over) * 420 * dt) * Math.exp(-28 * dt)
          st.over += st.velOver * dt

          const sloshForce = (-st.sloshPos * 155) + clamp(-(st.vel * MAX_IDX) * 24 - accelIdx * 0.24, -200, 200)
          st.sloshVel = (st.sloshVel + sloshForce * dt) * Math.exp(-5.4 * dt)
          st.sloshPos = clamp(st.sloshPos + st.sloshVel * dt, -14, 14)

          st.bump *= Math.exp(-14 * dt)
          if (st.bump < 0.005) st.bump = 0

          if (!st.dragging && Math.abs(st.targetFill - st.fill) < 0.0008 && Math.abs(st.vel) < 0.002) {
            st.fill = st.targetFill
            st.vel = 0
          }
          if (!st.dragging && Math.abs(st.targetOver - st.over) < 0.001 && Math.abs(st.velOver) < 0.004) {
            st.over = st.targetOver
            st.velOver = 0
          }
          if (Math.abs(st.sloshPos) < 0.02 && Math.abs(st.sloshVel) < 0.05) {
            st.sloshPos = 0
            st.sloshVel = 0
          }
        }
      }

      const specNow = getSliderStyle(st.pref.style)
      const wantsIdleAnim = st.motion === 'full' && st.fill > 0.002 && (specNow.engine !== 'liquid' || st.pref.charset === 2)
      const hasParticles = st.droplets.length > 0
      const active = wantsIdleAnim || moving || st.dragging || hasParticles
      if (active && now - lastDraw >= FRAME_MS) {
        const frameDt = lastDraw ? Math.min(0.08, Math.max(0.004, (now - lastDraw) / 1000)) : FRAME_MS / 1000
        if (st.motion === 'full') simTime += frameDt
        lastDraw = now
        st.needsRedraw = false
        drawFrame(simTime, frameDt)
      } else if (st.needsRedraw) {
        lastDraw = now
        st.needsRedraw = false
        drawFrame(simTime, 0)
      }

      if (wantsContinue(st) || st.needsRedraw) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const schedule = () => {
      if (!alive) return
      const st = stateRef.current
      if (document.hidden || isAppAway() || !st.visible || st.paused) {
        stopLoop()
        return
      }
      if (!st.needsRedraw && !wantsContinue(st)) {
        stopLoop()
        return
      }
      if (!rafId) {
        lastTime = performance.now()
        rafId = requestAnimationFrame(tick)
      }
    }
    scheduleFn = schedule
    wakeRef.current = schedule
    schedule()

    const stopTouchScroll = (e: TouchEvent) => {
      e.stopPropagation()
      if (e.cancelable) e.preventDefault()
    }
    bar.addEventListener('touchmove', stopTouchScroll, { passive: false })

    return () => {
      alive = false
      stopLoop()
      wakeRef.current = () => {}
      offAway()
      bar.removeEventListener('touchmove', stopTouchScroll)
      ro?.disconnect()
      io?.disconnect()
      mo?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  useEffect(() => {
    stateRef.current.paused = paused
    if (!paused) stateRef.current.needsRedraw = true
    wakeRef.current()
  }, [paused])

  const pulseDetent = (crossedIdx: number, dir: 1 | -1) => {
    const st = stateRef.current
    if (st.motion === 'off') return
    st.bump = 1
    st.sloshVel += dir * 24
    if (getSliderStyle(st.pref.style).engine === 'ansi-block') {
      const w = st.width || barRef.current?.clientWidth || 320
      const h = st.height || barRef.current?.clientHeight || 56
      const nx = (crossedIdx / MAX_IDX) * w
      for (let k = 0; k < 6; k++) {
        st.droplets.push({
          x: nx + (Math.random() - 0.5) * 8,
          y: h - 8,
          vx: dir * (35 + Math.random() * 68) + (Math.random() - 0.5) * 28,
          vy: -(52 + Math.random() * 88),
          ch: ANSI_DROPLETS[k % ANSI_DROPLETS.length],
          life: 1,
        })
      }
      if (st.droplets.length > 36) st.droplets.splice(0, st.droplets.length - 36)
    }
  }

  const armRevertGuard = () => {
    if (revertTimerRef.current !== null) window.clearTimeout(revertTimerRef.current)
    revertTimerRef.current = window.setTimeout(() => {
      revertTimerRef.current = null
      if (!stateRef.current.dragging) setLocalIdx(null)
    }, 1500)
  }

  const commitIndex = (nextIdx: number) => {
    const clamped = clamp(Math.round(nextIdx), 0, MAX_IDX)
    const st = stateRef.current
    const changed = clamped !== st.idx
    const dir: 1 | -1 = clamped < st.idx ? -1 : 1
    st.idx = clamped
    st.targetFill = clamped / MAX_IDX
    st.targetOver = 0
    if (changed) {
      pulseDetent(clamped, dir)
      setLocalIdx(clamped === propIdx ? null : clamped)
      if (clamped !== propIdx) armRevertGuard()
    }
    if (st.motion === 'off') {
      st.fill = st.targetFill
      st.vel = 0
    }
    st.needsRedraw = true
    wakeRef.current()
    if (changed) {
      scrubHaptic()
      st.onChange(LEVELS[clamped])
    }
  }

  const scrubToClientX = (clientX: number) => {
    const bar = barRef.current
    if (!bar) return
    const r = bar.getBoundingClientRect()
    if (!r.width) return
    const raw = (clientX - r.left) / r.width
    const u = clamp(raw, 0, 1)
    const st = stateRef.current
    st.targetFill = u
    st.targetOver = raw < 0 ? -Math.tanh(-raw * 2.4) : raw > 1 ? Math.tanh((raw - 1) * 2.4) : 0
    if (st.motion === 'off') {
      st.fill = u
      st.vel = 0
    }
    st.needsRedraw = true
    wakeRef.current()

    const nearest = clamp(Math.round(u * MAX_IDX), 0, MAX_IDX)
    if (nearest !== st.idx) {
      const dir: 1 | -1 = nearest < st.idx ? -1 : 1
      st.idx = nearest
      pulseDetent(nearest, dir)
      setLocalIdx(nearest)
      scrubHaptic()
    }
  }

  const releaseDrag = (el?: HTMLDivElement, pointerId?: number) => {
    const st = stateRef.current
    if (!st.dragging) return
    st.dragging = false
    barRef.current?.classList.remove('dragging')
    if (el && pointerId !== undefined) {
      try { el.releasePointerCapture(pointerId) } catch { /* ignore */ }
    }
    const snapped = clamp(Math.round(st.targetFill * MAX_IDX), 0, MAX_IDX)
    const dir: 1 | -1 = snapped < st.idx ? -1 : 1
    if (snapped !== st.idx) {
      st.idx = snapped
      pulseDetent(snapped, dir)
      scrubHaptic()
    }
    st.targetFill = snapped / MAX_IDX
    st.targetOver = 0
    if (st.motion === 'off') {
      st.fill = st.targetFill
      st.vel = 0
    }
    st.needsRedraw = true
    wakeRef.current()

    if (snapped === propIdx) {
      setLocalIdx(null)
    } else {
      setLocalIdx(snapped)
      armRevertGuard()
    }

    st.onChange(LEVELS[snapped])
  }

  const sparkStyle = isLiquid
    ? { transform: `rotate(${sparkRot}deg) scale(${sparkScale})` }
    : undefined

  const valueSlot = (
    <span className="rs-value rs-slot-roll">
      <span key={`${roll.seq}-${currentLevel}`} className={`rs-slot-inner${rollClass ? ` ${rollClass}` : ''}`}>
        {currentLevel}
      </span>
    </span>
  )

  return (
    <div
      ref={barRef}
      className={`effort-row rs-bar ${style.dualInk ? 'dual-ink' : 'soft-halo'} ${style.pillLabels ? 'pill-labels' : ''} ${isLiquid ? 'is-liquid' : ''} ${currentIdx === 0 ? 'is-none' : ''} pal-${pref.palette} ${className ?? ''}`.replace(/\s+/g, ' ').trim()}
      role="slider"
      tabIndex={0}
      aria-label={displayLabel}
      aria-valuemin={0}
      aria-valuemax={MAX_IDX}
      aria-valuenow={currentIdx}
      aria-valuetext={currentLevel}
      data-effort={currentLevel}
      onTouchStart={e => e.stopPropagation()}
      onPointerDown={e => {
        if (e.button !== 0 && e.pointerType === 'mouse') return
        e.stopPropagation()
        const st = stateRef.current
        st.dragging = true
        barRef.current?.classList.add('dragging')
        try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        scrubToClientX(e.clientX)
      }}
      onPointerMove={e => {
        if (!stateRef.current.dragging) return
        e.stopPropagation()
        scrubToClientX(e.clientX)
      }}
      onPointerUp={e => releaseDrag(e.currentTarget, e.pointerId)}
      onPointerCancel={() => releaseDrag()}
      onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); commitIndex(currentIdx + 1) }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); commitIndex(currentIdx - 1) }
        else if (e.key === 'Home') { e.preventDefault(); commitIndex(0) }
        else if (e.key === 'End') { e.preventDefault(); commitIndex(MAX_IDX) }
      }}
    >
      <canvas ref={canvasRef} className="rs-canvas" />
      {!isLiquid && (
        <div className="rs-notches" aria-hidden="true">
          {NOTCH_INDICES.map(n => (
            <span
              key={n}
              className={`rs-notch${n <= currentIdx ? ' passed' : ''}`}
              style={{ left: `${(n / MAX_IDX) * 100}%` }}
            />
          ))}
        </div>
      )}
      <div className="rs-layer base">
        <span className="rs-label">
          {isLiquid ? (
            <span className="rs-glyph rs-spark-icon" style={sparkStyle} aria-hidden="true">
              <Icon n="sparkles" size={14} />
            </span>
          ) : (
            <span ref={iconBaseRef} className="rs-glyph" aria-hidden="true" />
          )}
          <span>{displayLabel}</span>
        </span>
        {valueSlot}
      </div>
      <div ref={filledLayerRef} className="rs-layer filled" aria-hidden="true">
        <span className="rs-label">
          {isLiquid ? (
            <span className="rs-glyph rs-spark-icon" style={sparkStyle}>
              <Icon n="sparkles" size={14} />
            </span>
          ) : (
            <span ref={iconFilledRef} className="rs-glyph" />
          )}
          <span>{displayLabel}</span>
        </span>
        {valueSlot}
      </div>
    </div>
  )
}
