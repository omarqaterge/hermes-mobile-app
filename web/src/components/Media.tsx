import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import { useBackHandler } from '../backstack'
import { canNativeImage, haptic, nativeImage, openFile } from '../bridge'
import { toast } from '../store'
import { addressOf, allowRemoteOnce, isRemoteUrl, openChecked, useGuard } from '../phone-data-taint'

export { mediaKind, type MediaKind } from '../text'
import { mediaKind } from '../text'
import { Icon } from './icons'

const isRemote = (s: string) => /^(https?:|data:|blob:)/i.test(s)

/** Turn a path Hermes wrote (/root/…, ~/…, /sdcard/…, file://…) into an absolute path on the phone. */
export function localPath(src: string): string {
  let p = decodeURI(src.replace(/^file:\/\//, ''))
  if (p.startsWith('~/')) p = `/root/${p.slice(2)}`
  return p
}

const MAX_INLINE = 25 * 1024 * 1024
const MAX_CACHE_ENTRIES = 10
const MAX_CACHE_BYTES = 20 * 1024 * 1024
const cache = new Map<string, { promise: Promise<string>; bytes: number }>()
let cacheBytes = 0

function evictCache(): void {
  while (cache.size > MAX_CACHE_ENTRIES || (cacheBytes > MAX_CACHE_BYTES && cache.size > 1)) {
    const first = cache.entries().next().value
    if (!first) break
    const [k, entry] = first
    cache.delete(k)
    cacheBytes = Math.max(0, cacheBytes - entry.bytes)
  }
}

/** data: URL for a file on the phone, read through the Hermes dashboard's files API. */
function loadLocal(path: string): Promise<string> {
  const hit = cache.get(path)
  if (hit) {
    cache.delete(path)
    cache.set(path, hit)
    return hit.promise
  }
  const entry: { promise: Promise<string>; bytes: number } = { promise: null as unknown as Promise<string>, bytes: 0 }
  const p = api<{ data_url: string; size?: number }>('GET', `/api/files/read?path=${encodeURIComponent(path)}`, undefined, { profile: false }).then(r => {
    if ((r.size ?? 0) > MAX_INLINE) throw new Error('too large to show inline')
    const bytes = r.data_url.length
    if (cache.get(path) === entry) {
      entry.bytes = bytes
      cacheBytes += bytes
      evictCache()
    }
    return r.data_url
  })
  entry.promise = p
  p.catch(() => {
    if (cache.get(path) === entry) {
      cache.delete(path)
      cacheBytes = Math.max(0, cacheBytes - entry.bytes)
    }
  })
  cache.set(path, entry)
  evictCache()
  return p
}

// In the phone app, media streams from the plugin's /media through the shell (byte ranges: video seeks, nothing
// is base64'd through the bridge). The prefix carries a per-page key; see MainActivity.media.
let streamBase: string | null | undefined
function streamUrl(src: string): string | null {
  if (streamBase === undefined) {
    const n = window.HermesAndroid as unknown as { mediaBase?: () => string } | undefined
    streamBase = (n?.mediaBase && n.mediaBase()) || null
  }
  return streamBase ? streamBase + encodeURIComponent(localPath(src)) : null
}

function useSrc(src: string): { url: string | null; error: string } {
  const [url, setUrl] = useState<string | null>(isRemote(src) ? src : streamUrl(src))
  const [error, setError] = useState('')
  useEffect(() => {
    if (isRemote(src)) {
      setUrl(src)
      return
    }
    const streamed = streamUrl(src)
    if (streamed) {
      setError('')
      setUrl(streamed)
      return
    }
    let alive = true
    setUrl(null)
    loadLocal(localPath(src))
      .then(u => alive && setUrl(u))
      .catch(e => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [src])
  return { url, error }
}

function openWith(src: string, guarded = false) {
  if (isRemote(src) && !src.startsWith('data:')) void openChecked(src, guarded)
  else if (!openFile(localPath(src))) toast('Open works in the phone app', 'warn')
}

function toBase64(url: string): Promise<string> {
  return fetch(url)
    .then(r => r.blob())
    .then(
      b =>
        new Promise<string>((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
          r.onerror = () => reject(r.error)
          r.readAsDataURL(b)
        })
    )
}

/** Save (Pictures/Hermux) or share an image. `src` is what Hermes gave (a path or a URL), `shown` the URL on screen. */
async function imageAction(kind: 'save' | 'share', src: string, shown: string, name: string): Promise<void> {
  haptic()
  if (!canNativeImage()) {
    if (kind === 'share') return toast('Sharing works in the phone app', 'warn')
    const a = document.createElement('a')
    a.href = shown
    a.download = name
    a.click()
    return
  }
  let ok = false
  try {
    // Phone files go by path (the shell reads them like media()); blob:/data:/web images go as their bytes.
    ok = isRemote(src) ? await nativeImage(kind, name, '', await toBase64(src)) : await nativeImage(kind, name, localPath(src), '')
  } catch {
    ok = false
  }
  if (kind === 'save') toast(ok ? 'Saved to Pictures/Hermux' : "Couldn't save the image", ok ? 'info' : 'error')
  else if (!ok) toast("Couldn't share the image", 'error')
}

type View = { z: number; x: number; y: number }
const ONE: View = { z: 1, x: 0, y: 0 }

/** Full-screen image: pinch to zoom, drag to pan, double-tap for 1× / 2.5×, Save / Share / Open with…; Back closes. */
export function Lightbox({ src, url, alt, onClose }: { src: string; url: string; alt?: string; onClose: () => void }) {
  const guarded = useGuard()
  const [view, setView] = useState<View>(ONE)
  const viewRef = useRef<View>(ONE)
  viewRef.current = view
  const imgRef = useRef<HTMLImageElement>(null)
  const pts = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ d: number; z: number } | null>(null)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const lastTap = useRef(0)
  useBackHandler(onClose)
  const name = alt || localPath(src).split('/').pop() || 'image'
  const local = !isRemote(src)
  const dist = () => {
    const [a, b] = [...pts.current.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const clampView = (v: View): View => {
    if (v.z <= 1) return ONE
    const img = imgRef.current
    if (!img) return v
    const maxX = Math.max(0, (img.clientWidth * (v.z - 1)) / 2)
    const maxY = Math.max(0, (img.clientHeight * (v.z - 1)) / 2)
    return { z: v.z, x: Math.max(-maxX, Math.min(maxX, v.x)), y: Math.max(-maxY, Math.min(maxY, v.y)) }
  }
  const applyLive = (next: View) => {
    const clamped = clampView(next)
    viewRef.current = clamped
    if (imgRef.current) imgRef.current.style.transform = `translate(${clamped.x}px, ${clamped.y}px) scale(${clamped.z})`
  }
  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-label={name}
      onClick={e => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="lightbox-stage"
        onClick={e => {
          if (suppressClick.current) {
            suppressClick.current = false
            return
          }
          if (e.target === e.currentTarget && viewRef.current.z === 1) onClose()
        }}
        onPointerDown={e => {
          if (e.button !== 0) return
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (pts.current.size === 2) {
            for (const id of pts.current.keys()) {
              try {
                e.currentTarget.setPointerCapture(id)
              } catch {
                /* synthetic pointers can't be captured */
              }
            }
            pinch.current = { d: Math.max(1, dist()), z: viewRef.current.z }
            drag.current = null
            suppressClick.current = true
          } else {
            drag.current = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false }
          }
        }}
        onPointerMove={e => {
          if (!pts.current.has(e.pointerId)) return
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (pts.current.size === 2 && pinch.current) {
            const p = pinch.current
            const z = Math.min(6, Math.max(1, (p.z * dist()) / p.d))
            applyLive(z === 1 ? ONE : { ...viewRef.current, z })
          } else if (drag.current) {
            const d = drag.current
            const dx = e.clientX - d.x, dy = e.clientY - d.y
            if (!d.moved && Math.abs(dx) + Math.abs(dy) > 8) {
              d.moved = true
              suppressClick.current = true
              try {
                e.currentTarget.setPointerCapture(e.pointerId)
              } catch {
                /* synthetic pointers can't be captured */
              }
            }
            if (d.moved && viewRef.current.z > 1) applyLive({ z: viewRef.current.z, x: d.vx + dx, y: d.vy + dy })
          }
        }}
        onPointerUp={e => {
          pts.current.delete(e.pointerId)
          const wasPinch = pinch.current != null
          if (pts.current.size < 2) pinch.current = null
          const tap = drag.current && !drag.current.moved && !wasPinch
          drag.current = null
          setView(viewRef.current)
          if (!tap || (e.target as Element).tagName !== 'IMG') return
          const now = Date.now()
          if (now - lastTap.current < 300) {
            lastTap.current = 0
            haptic()
            setView(v => (v.z > 1 ? ONE : { z: 2.5, x: 0, y: 0 }))
          } else lastTap.current = now
        }}
        onPointerCancel={e => {
          pts.current.delete(e.pointerId)
          pinch.current = null
          drag.current = null
          setView(viewRef.current)
        }}
      >
        <img
          ref={imgRef}
          src={url}
          alt={alt || ''}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}
        />
      </div>
      <button className="lightbox-close" aria-label="Close" onClick={onClose}>
        <Icon n="close" />
      </button>
      <div className="lightbox-bar">
        {/* A remote image in a chat that has read phone data was loaded by a tap; saving or sharing would fetch it again, which the shell refuses. */}
        {guarded && isRemoteUrl(src) ? null : <button onClick={() => void imageAction('save', src, url, name)}>Save</button>}
        {guarded && isRemoteUrl(src) ? null : <button onClick={() => void imageAction('share', src, url, name)}>Share</button>}
        {local || /^https?:/i.test(src) ? <button onClick={() => openWith(src, guarded)}>Open with…</button> : null}
      </div>
    </div>,
    document.body
  )
}

export function FileChip({ src, label }: { src: string; label?: string }) {
  const guarded = useGuard()
  const name = label || localPath(src).split('/').pop() || src
  return (
    <button className="file-chip" onClick={() => openWith(src, guarded)}>
      <Icon n="clip" /> <span>{name}</span>
    </button>
  )
}

const clock = (t: number) => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '0:00')

/** Audio in the app's own look (play/pause, seek, speed) instead of the Android default controls. */
function AudioPlayer({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const el = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [rate, setRate] = useState(1)
  return (
    <div className="audio-player">
      <button
        className="audio-play"
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={() => {
          haptic()
          const a = el.current
          if (!a) return
          if (a.paused) void a.play()
          else a.pause()
        }}
      >
        <Icon n={playing ? 'pause' : 'play'} size={20} className="filled" />
      </button>
      <div className="audio-mid">
        <div className="audio-name">{name}</div>
        <input
          className="slider"
          type="range"
          min={0}
          max={dur || 1}
          step={0.1}
          value={Math.min(t, dur || 1)}
          style={{ ['--pct' as string]: `${dur ? (t / dur) * 100 : 0}%` }}
          aria-label="Seek"
          onChange={e => {
            const v = Number(e.target.value)
            setT(v)
            if (el.current) el.current.currentTime = v
          }}
        />
        <div className="audio-times">
          <span>{clock(t)}</span>
          <span>{clock(dur)}</span>
        </div>
      </div>
      <button
        className="audio-rate"
        aria-label="Playback speed"
        onClick={() => {
          haptic()
          const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1
          setRate(next)
          if (el.current) el.current.playbackRate = next
        }}
      >
        {rate}×
      </button>
      <audio
        ref={el}
        src={url}
        preload="metadata"
        onLoadedMetadata={e => setDur(e.currentTarget.duration)}
        onTimeUpdate={e => setT(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={onError}
      />
    </div>
  )
}

/** A remote image, video or audio in a reply is not fetched until a tap, in every chat: its address can carry out what the agent
 *  has read (a prompt injection can write it), and the shell refuses it too in a chat that has read phone data (RemoteGuard.java).
 *  Local files and attachments load as always. */
export function Media({ src, alt }: { src: string; alt?: string }) {
  const [allowedSrc, setAllowedSrc] = useState<string | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const remote = isRemoteUrl(src) && mediaKind(src) !== 'file'
  const allowed = allowedSrc === src
  if (!allowed && remote) {
    return (
      <RemoteHold
        src={src}
        failed={failedSrc === src}
        onLoad={() => {
          setFailedSrc(null)
          setAllowedSrc(src)
        }}
      />
    )
  }
  return (
    <MediaView
      key={src}
      src={src}
      alt={alt}
      remote={remote}
      onRemoteError={
        remote
          ? () => {
              setAllowedSrc(null)
              setFailedSrc(src)
            }
          : undefined
      }
    />
  )
}

/** The placeholder for a remote image, video or audio held back: the host, and a line when the address carries a query.
 *  An image's tap lets the shell pass that one address once, then loads it. Video and audio make several requests, so their
 *  tap opens it in the browser instead (after the address is shown in full, in a chat that has read phone data).
 *  A pointer that moved (scrolling the chat) never counts as a tap, and a failed image load returns to this hold so the
 *  host and query warning are never lost. */
function RemoteHold({ src, failed = false, onLoad }: { src: string; failed?: boolean; onLoad: () => void }) {
  const guarded = useGuard() // a chat that has read phone data also shows the address in full before the browser opens it
  const press = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const a = addressOf(src)
  const kind = mediaKind(src)
  const inline = kind === 'image'
  return (
    <button
      className="remote-hold"
      onPointerDown={e => {
        dragged.current = false
        press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
      }}
      onPointerMove={e => {
        const p = press.current
        if (!p || p.id !== e.pointerId) return
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) {
          p.moved = true
          dragged.current = true
        }
      }}
      onPointerUp={e => {
        const p = press.current
        if (p && p.id === e.pointerId) {
          dragged.current = p.moved
          press.current = null
        }
      }}
      onPointerCancel={() => {
        dragged.current = true
        press.current = null
      }}
      onClick={e => {
        e.stopPropagation()
        if (dragged.current) {
          dragged.current = false
          return
        }
        haptic()
        if (inline) {
          allowRemoteOnce(src)
          onLoad()
        } else void openChecked(src, guarded)
      }}
      aria-label={`${inline ? 'Load' : 'Open'} ${kind} from ${a.host}`}
    >
      <span className="remote-hold-host">{a.host}</span>
      {a.query && <span className="remote-hold-data">has data in the address</span>}
      <span className="remote-hold-tap">{inline ? (failed ? "Couldn't load · Tap to load" : 'Tap to load') : 'Tap to open'}</span>
    </button>
  )
}

function MediaView({ src, alt, remote = false, onRemoteError }: { src: string; alt?: string; remote?: boolean; onRemoteError?: () => void }) {
  const kind = mediaKind(src)
  const { url, error } = useSrc(kind === 'file' ? '' : src)
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState('')
  const fail = () => {
    if (onRemoteError) onRemoteError()
    else setFailed("couldn't load")
  }
  if (kind === 'file') return <FileChip src={src} label={alt} />
  if (error || failed) return <FileChip src={src} label={`${alt || localPath(src).split('/').pop()} (${error || failed})`} />
  if (!url) return <div className="media-loading">Loading {kind}…</div>
  if (kind === 'video') return <video className="media" src={url} controls playsInline preload="metadata" onError={fail} />
  if (kind === 'audio') return <AudioPlayer url={url} name={alt || localPath(src).split('/').pop() || 'Audio'} onError={fail} />
  return (
    <>
      <img className="media" src={url} alt={alt || ''} loading={remote ? undefined : 'lazy'} onClick={() => setZoom(true)} onError={fail} />
      {zoom && <Lightbox src={src} url={url} alt={alt} onClose={() => setZoom(false)} />}
    </>
  )
}
