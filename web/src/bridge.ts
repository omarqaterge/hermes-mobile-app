// The native side of the app. Inside the Android shell `window.HermesAndroid` is a
// Java object (addJavascriptInterface); in a plain browser (development) the same
// capabilities come from URL parameters or are no-ops.
import { bootMark } from './boot'
import { markSettingsDirty } from './settings-dirty'

interface AndroidBridge {
  getToken(): string // dashboard session token, fetched natively (no CORS from file://); blocks the page
  getTokenAsync?(id: number): void // same, answered through window.__hmToken(id, token)
  getBaseUrl(): string // e.g. "http://127.0.0.1:9119"
  startHermes(): void // Termux RUN_COMMAND ~/bin/hermes-services
  watchHermes?(): void // answers window.__hmHermesReady() once the dashboard answers (on screen, 3 minutes at most)
  notify(title: string, body: string, tag: string): void
  cancelNotification(tag: string): void
  openExternal(url: string): void
  copyText(text: string): void
  copyRich(text: string, html: string): void
  haptic(): void
  vibrateScrub?(level: string): void
  setEdgeGrab?(on: boolean): void // keep Android's Back gesture off the canvas pull tab at the right edge (API 29+)
  isInForeground(): boolean
  appVersion(): string
  installUpdate?(url: string): void
  openFile?(path: string): void
  setBackground?(hex: string): void
  speak?(text: string, cfg: string): void
  listVoices?(cfg: string): void
  openTtsEngineApp?(pkg: string): void
  isAssistant?(): boolean // Hermux holds the phone's assistant role
  openAssistantSettings?(): void // system page to pick the digital assistant app
  setLockAssist?(on: boolean): void // the assist gesture may open Live mode over the lock screen (kept natively)
  requestUnlock?(): void // Android's unlock screen while the app shows over the lock screen
  leaveLockScreen?(): void // stop showing over the lock screen (Live mode ended)
  stopSpeaking?(): void
  ttsControl?(cmd: 'play' | 'pause' | 'toggle' | 'rew' | 'ff' | 'stop'): void // read-aloud, shared with its notification
  startListening?(): void
  startListeningOver?(): void // Live mode: listen while Hermes speaks, without stopping it (barge-in)
  stopListening?(): void
  cancelListening?(): void // immediate mic release (Live mode end, mute, leaving the chat for another screen)
  sharedItem?(index: number): string
  setLastChat?(id: string, title: string): void
  chatSeen?(id: string): void
  openRemoteDebugging?(): void // asks the shell to show ITS OWN confirmation + the phone's screen lock; turns nothing on by itself
  remoteDebuggingState?(): string // read-only JSON {available, on, minutesLeft}
  turnOffRemoteDebugging?(): void // turning off is always allowed
  bgState?(): string // the background app Hermes drives (JSON without port/token) or ""
  bgFrameAsync?(id: number, maxW: number): void // answers window.__hmBgFrame(id, dataUrl | "")
  bgAction?(what: 'stop' | 'take_over'): string // "ok" or "error: …"
  setUnseen?(profile: string, json: string): void
  shareText?(title: string, text: string): void
  setupState?(): string
  setupFix?(what: string): void
  installHelperApp?(which: string): void // answers window.hermesSetupInstall(which, state, pct, msg)
  probeTermux?(): void // answers window.hermesTermuxProbe(json); not sent to Termux before it accepted a command once
  probeTermuxNow?(): void // same, always sent (a user tap)
  setupCommand?(): boolean // copies the installer command with a fresh progress token
  diagLog?(): string // the diagnostic log: {enabled, phone, lines}, read only for Report a problem
  diagEnabled?(): boolean
  diagEvent?(area: string, event: string, fields: string): void // fields: JSON ["name", "value", …]; DiagLog.java checks every part
  diagClear?(): void
  setDiagEnabled?(on: boolean): void // off also deletes what was kept
  setupProgress?(): string // {active, lines, times?, done, fail, lost?, heardAt?}; new lines also come through window.hermesSetupLine(line)
  signInTermux?(provider: string, profile: string): boolean
  saveImage?(id: number, name: string, path: string, b64: string): void // into Pictures/Hermux; answers window.__hmImage(id, ok)
  shareImage?(id: number, name: string, path: string, b64: string): void // share sheet; answers window.__hmImage(id, ok)
  saveBackup?(id: number, includeKeys: boolean, appSettingsJson: string): void // streams .tar.gz to Downloads/Hermux (API 29+) or SAF picker (API 26–28); answers window.__hmBackup(id, json)
  saveDownload?(id: number, filename: string, mime: string, text: string): void // saves UTF-8 text/Markdown to Downloads/Hermux (API 29+) or SAF picker (API 26–28); answers window.__hmDownload(id, json)
  confirmApproval?(id: number, session: string, what: string): void // fingerprint / screen lock for an Allow; answers window.hermesApprovalConfirm(id, result)
  confirmIdentity?(id: number, what: string): void // the same prompt, every time, whatever the approvals setting
  approvalLockState?(): string // {on, secure}: Confirm approvals with fingerprint
  setApprovalLock?(on: boolean): void
  forgetApproval?(session: string): void // the chat's live session closed: its next Allow asks again
  phoneDataState?(): string // JSON {ready, master, kinds, switches, perms, secure}: booleans only (Settings → Phone data for the agent)
  phoneDataSet?(id: number, kind: string, on: boolean): void // kind is a kind or "master"; on asks for the screen lock, then Android's permission; answers window.hermesPhoneData(id, result)
  phoneDataOpenSettings?(): void // Android's settings page for this app
  phoneDataGrant?(description: string): boolean // the user tapped Allow on this phone-data approval text
  phoneDataFullAccess?(session: string, on: boolean): void // the chat (its live session id, runtimeId) moved in or out of Full access
  phoneDataTainted?(id: string): boolean // the app's own record: did a phone_data read request for this chat id (live session, stored chat or an ancestor) ever reach it? Answered at once
  phoneDataAnyRead?(): boolean // has the app's record of chats that read phone data anything in it (or an overflow)? For a saved document whose chat is unknown
  phoneDataLost?(): boolean // an id was dropped because even the largest record was full: every chat counts as having read until Forget
  phoneDataOverflowed?(): boolean // a flood of read requests filled the record: every chat counts as having read until cleared (Settings → Phone data)
  phoneDataForget?(id: number): void // clear the record and the overflow flag (chats that read lose their protection); asks for the screen lock in the shell; answers window.hermesPhoneData(id, 'ok' | 'cancel' | 'nolock')
  phoneDataAllowMore?(id: number): void // raise the record's cap by 2000 (max 20000) and clear the overflow flag, forgetting nothing; same lock and answer
  remoteBlock?(on: boolean): void // the chat on screen has (true) or hasn't read phone data: while true the shell refuses every request to the internet (RemoteGuard.java)
  remoteAllowOnce?(url: string): void // the user tapped "Tap to load" for exactly this address: the shell lets that one request through, once, for 60 s
}

declare global {
  interface Window {
    HermesAndroid?: AndroidBridge
  }
}

const params = new URLSearchParams(window.location.search)
const native = window.HermesAndroid

export const isNative = Boolean(native)

function devValue(key: string): string {
  // Development only (plain browser): values set in sessionStorage, never in the URL.
  try {
    return sessionStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

export function baseUrl(): string {
  return (native?.getBaseUrl() || devValue('hm.devBase') || params.get('base') || 'http://127.0.0.1:9119').replace(/\/+$/, '')
}

export function fetchToken(): string {
  if (native) return native.getToken() || ''
  return devValue('hm.devToken')
}

// The token is scraped from the dashboard page on a native thread; while Hermes boots that can take seconds,
// so it is answered asynchronously (window.__hmToken) instead of freezing the page on a blocking bridge call.
let tokenSeq = 0
let tokenTimeout = false
const tokenWaits = new Map<number, (t: string) => void>()
/** True when the last nativeToken() call gave up waiting for window.__hmToken after 15 s. */
export const lastTokenTimedOut = (): boolean => tokenTimeout
;(window as unknown as { __hmToken?: (id: number, t: string) => void }).__hmToken = (id, t) => {
  bootMark('token')
  tokenWaits.get(id)?.(t || '')
  tokenWaits.delete(id)
}

function nativeToken(): Promise<string> {
  tokenTimeout = false
  if (!native?.getTokenAsync) return Promise.resolve(fetchToken())
  const id = ++tokenSeq
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      tokenWaits.delete(id)
      tokenTimeout = true
      resolve('')
    }, 15_000)
    tokenWaits.set(id, t => {
      clearTimeout(timer)
      resolve(t)
    })
    bootMark('token-asked')
    native.getTokenAsync!(id)
  })
}

/** Fresh WebSocket URL for every connect: the dashboard mints a new session token
 * whenever Hermes restarts, so a cached token would lock us out after a restart. */
export async function wsUrl(): Promise<string | null> {
  let token = native ? await nativeToken() : fetchToken()
  if (!native) {
    try {
      const r = await fetch('/__token', { cache: 'no-store' })
      if (r.ok) token = ((await r.json()) as { token?: string }).token || token
    } catch {
      /* static hosting: keep sessionStorage value */
    }
  }
  if (!token) return null
  return `${baseUrl().replace(/^http/, 'ws')}/api/ws?token=${encodeURIComponent(token)}`
}

export function startHermes(): void {
  native?.startHermes()
}

export function watchHermes(): void {
  native?.watchHermes?.()
}

export function notify(title: string, body: string, tag = 'hermes'): void {
  if (native) {
    native.notify(title, body, tag)
    return
  }
  if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag })
}

export function cancelNotification(tag: string): void {
  native?.cancelNotification(tag)
}

export function appInBackground(): boolean {
  return native ? !native.isInForeground() : document.hidden
}

export function openExternal(url: string): void {
  if (native) native.openExternal(url)
  else window.open(url, '_blank', 'noopener')
}

let imageSeq = 0
const imageWaits = new Map<number, (ok: boolean) => void>()

/** True when this app build can save / share images natively. */
export function canNativeImage(): boolean {
  return Boolean(native?.saveImage && native?.shareImage)
}

/** Save or share an image natively: a phone file (`path`) or the bytes (`b64`). Resolves with whether it worked. */
export function nativeImage(kind: 'save' | 'share', name: string, path: string, b64: string): Promise<boolean> {
  const fn = kind === 'save' ? native?.saveImage : native?.shareImage
  if (!native || !fn) return Promise.resolve(false)
  const w = window as unknown as { __hmImage?: (id: number, ok: boolean) => void }
  w.__hmImage ??= (id, ok) => {
    imageWaits.get(id)?.(ok)
    imageWaits.delete(id)
  }
  const id = ++imageSeq
  return new Promise(resolve => {
    imageWaits.set(id, resolve)
    fn.call(native, id, name, path, b64)
  })
}

export interface NativeBackupResult {
  ok: boolean
  filename?: string
  location?: string
  sizeBytes?: number
  cancelled?: boolean
  error?: string
}

let backupSeq = 0
const backupWaits = new Map<number, (res: NativeBackupResult) => void>()

/** True when this Android shell supports native streaming backup saving (`saveBackup`). */
export function hasNativeSaveBackup(): boolean {
  return Boolean(typeof window !== 'undefined' && typeof window.HermesAndroid?.saveBackup === 'function')
}

/** Stream a backup archive from the local dashboard directly to disk via the Android shell. */
export function saveBackupNative(opts: { includeKeys: boolean; appSettings: Record<string, string> }): Promise<NativeBackupResult> {
  const b = typeof window !== 'undefined' ? window.HermesAndroid : undefined
  if (!b?.saveBackup) return Promise.resolve({ ok: false, error: 'Native backup saving is not available' })
  const w = window as unknown as { __hmBackup?: (id: number, json: string) => void }
  w.__hmBackup ??= (id, json) => {
    const done = backupWaits.get(id)
    backupWaits.delete(id)
    if (!done) return
    try {
      const parsed = JSON.parse(json) as Partial<NativeBackupResult>
      done({
        ok: parsed.ok === true,
        filename: typeof parsed.filename === 'string' ? parsed.filename : undefined,
        location: typeof parsed.location === 'string' ? parsed.location : undefined,
        sizeBytes: typeof parsed.sizeBytes === 'number' ? parsed.sizeBytes : undefined,
        cancelled: parsed.cancelled === true,
        error: typeof parsed.error === 'string' ? parsed.error : undefined
      })
    } catch {
      done({ ok: false, error: 'Invalid response from Android shell' })
    }
  }
  const id = ++backupSeq
  const appSettingsJson = JSON.stringify(opts.appSettings ?? {})
  return new Promise(resolve => {
    backupWaits.set(id, resolve)
    try {
      b.saveBackup!(id, Boolean(opts.includeKeys), appSettingsJson)
    } catch (e) {
      backupWaits.delete(id)
      resolve({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  })
}

export type NativeDownloadResult = NativeBackupResult

let downloadSeq = 0
const downloadWaits = new Map<number, (res: NativeDownloadResult) => void>()

/** True when this Android shell supports saving UTF-8 files straight to Downloads (`saveDownload`). */
export function hasNativeSaveDownload(): boolean {
  return Boolean(typeof window !== 'undefined' && typeof window.HermesAndroid?.saveDownload === 'function')
}

/** Save a UTF-8 text or Markdown file to Downloads/Hermux (API 29+) or SAF picker (API 26–28) via the Android shell. */
export function saveDownloadNative(opts: { filename: string; mime?: string; text: string }): Promise<NativeDownloadResult> {
  const b = typeof window !== 'undefined' ? window.HermesAndroid : undefined
  if (!b?.saveDownload) return Promise.resolve({ ok: false, error: 'Native download saving is not available' })
  const w = window as unknown as { __hmDownload?: (id: number, json: string) => void }
  w.__hmDownload ??= (id, json) => {
    const done = downloadWaits.get(id)
    downloadWaits.delete(id)
    if (!done) return
    try {
      const parsed = JSON.parse(json) as Partial<NativeDownloadResult>
      done({
        ok: parsed.ok === true,
        filename: typeof parsed.filename === 'string' ? parsed.filename : undefined,
        location: typeof parsed.location === 'string' ? parsed.location : undefined,
        sizeBytes: typeof parsed.sizeBytes === 'number' ? parsed.sizeBytes : undefined,
        cancelled: parsed.cancelled === true,
        error: typeof parsed.error === 'string' ? parsed.error : undefined
      })
    } catch {
      done({ ok: false, error: 'Invalid response from Android shell' })
    }
  }
  const id = ++downloadSeq
  return new Promise(resolve => {
    downloadWaits.set(id, resolve)
    try {
      b.saveDownload!(id, opts.filename, opts.mime || 'text/markdown', opts.text)
    } catch (e) {
      downloadWaits.delete(id)
      resolve({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  })
}

export async function copyText(text: string): Promise<void> {
  if (native) {
    native.copyText(text)
    return
  }
  await navigator.clipboard?.writeText(text)
}

/** Copy with formatting: `html` for apps that paste rich text, `text` (markdown) as the plain fallback. */
export async function copyRich(text: string, html: string): Promise<void> {
  if (native) {
    native.copyRich(text, html)
    return
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })])
  } catch {
    await navigator.clipboard?.writeText(text)
  }
}

export function haptic(kind?: 'tap' | 'tick' | 'commit'): void {
  try {
    if (native) {
      native.haptic()
      return
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(kind === 'tick' ? 8 : kind === 'commit' ? 14 : 10)
    }
  } catch {
    /* optional */
  }
}

export type ScrubHapticLevel = number
export const SCRUB_HAPTIC_KEY = 'hm.scrubHaptic'
export const SCRUB_HAPTIC_MIN = 0
export const SCRUB_HAPTIC_MAX = 100
export const SCRUB_HAPTIC_DEFAULT = 20
const LEGACY_SCRUB_HAPTIC: Record<string, number> = {
  off: 0,
  light: 15,
  medium: 35,
  strong: 70
}
const scrubHapticSubs = new Set<() => void>()

function parseScrubHaptic(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return Math.max(SCRUB_HAPTIC_MIN, Math.min(SCRUB_HAPTIC_MAX, Math.round(raw)))
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase()
    if (!trimmed) return null
    if (Object.prototype.hasOwnProperty.call(LEGACY_SCRUB_HAPTIC, trimmed)) {
      return LEGACY_SCRUB_HAPTIC[trimmed]
    }
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed)
      if (Number.isFinite(n)) {
        return Math.max(SCRUB_HAPTIC_MIN, Math.min(SCRUB_HAPTIC_MAX, Math.round(n)))
      }
    }
  }
  return null
}

export function normalizeScrubHaptic(raw: unknown): number {
  const parsed = parseScrubHaptic(raw)
  return parsed === null ? SCRUB_HAPTIC_DEFAULT : parsed
}

export function isValidScrubHaptic(value: string): boolean {
  const trimmed = value.trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(LEGACY_SCRUB_HAPTIC, trimmed)) return true
  if (!/^\d+$/.test(trimmed)) return false
  const n = Number(trimmed)
  return Number.isInteger(n) && n >= SCRUB_HAPTIC_MIN && n <= SCRUB_HAPTIC_MAX
}

export function savedScrubHaptic(): number {
  try {
    const raw = localStorage.getItem(SCRUB_HAPTIC_KEY)
    if (raw !== null) return normalizeScrubHaptic(raw)
  } catch {
    /* ignore */
  }
  return SCRUB_HAPTIC_DEFAULT
}

export function setScrubHaptic(level: number | string): void {
  const next = normalizeScrubHaptic(level)
  try {
    localStorage.setItem(SCRUB_HAPTIC_KEY, String(next))
  } catch {
    /* private mode: keep going */
  }
  scrubHapticSubs.forEach(fn => fn())
  markSettingsDirty()
}

export function reloadScrubHaptic(): void {
  scrubHapticSubs.forEach(fn => fn())
}

export function subscribeScrubHaptic(fn: () => void): () => void {
  scrubHapticSubs.add(fn)
  return () => scrubHapticSubs.delete(fn)
}

export function scrubHaptic(override?: number | string): void {
  const val = override === undefined ? savedScrubHaptic() : parseScrubHaptic(override)
  if (val === null || val <= 0) return
  try {
    const b = typeof window !== 'undefined' ? window.HermesAndroid : undefined
    if (b) {
      if (typeof b.vibrateScrub === 'function') {
        b.vibrateScrub(String(val))
      } else if (typeof b.haptic === 'function') {
        b.haptic()
      }
      return
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const t = Math.max(0, Math.min(1, (val - 1) / 99))
      navigator.vibrate(Math.max(3, Math.round(3 + 15 * Math.pow(t, 1.35))))
    }
  } catch {
    /* optional */
  }
}

/** Wide screens: the canvas pull tab is on screen (true) or gone (false); see splitview.ts. */
export function setEdgeGrab(on: boolean): void {
  try {
    native?.setEdgeGrab?.(on)
  } catch {
    /* older shell */
  }
}

/** Android-only facts for the setup check (null in a browser). */
export interface NativeSetup {
  termux: boolean
  runCommand: boolean
  notifications: boolean
  batteryApp: boolean
  batteryTermux: boolean
  /** Shizuku is exempt from battery limits (older builds: undefined). */
  batteryShizuku?: boolean
  /** Android version (Build.VERSION.SDK_INT); Wireless debugging exists from 30 (older builds: undefined). */
  sdk?: number
  /** Older app builds don't report these two: undefined. */
  termuxApi?: boolean
  shizuku?: boolean
  /** Shizuku's server is running (it handed this app its binder, which still answers). Older builds: undefined. */
  shizukuRunning?: boolean
  /** "Shizuku starts by itself" (Android 11+): sdk = Android 11 or newer, wss = this app may switch Wireless debugging on and off
   *  (WRITE_SECURE_SETTINGS), paired = Termux's adb is paired, last = the keeper's last result ('', 'ok', 'no-wifi',
   *  'untrusted-network', 'no-port', 'failed', 'not-paired'). Older app builds: undefined (nothing new is shown). */
  shizukuAuto?: ShizukuAuto
  /** Build.MANUFACTURER, lower case (older builds: undefined). */
  maker?: string
  /** The Autostart step (Autostart.java): '' = this phone has no Autostart switch; otherwise the page the button opens:
   *  'list' (one list of apps), 'app' (each app's own page), 'settings' (a Settings page to look in), 'info' (none of
   *  the maker's pages opens: the App info fallback). autostartName = the switch's name there, autostartWhere = where
   *  to look by hand. Older builds: undefined (no step). */
  autostart?: AutostartPage
  autostartName?: string
  autostartWhere?: string
  startError: string
  /** App-first setup (older builds: undefined). canInstall = Android lets this app install apps. */
  termuxBoot?: boolean
  /** Termux:Boot was never opened: Android doesn't start it after a reboot until it is. */
  termuxBootStopped?: boolean
  /** Who signed Termux: 'fdroid', 'other' (GitHub/Play builds can't mix with F-Droid's add-ons) or '' (not installed). */
  termuxSigner?: string
  termuxVersion?: string
  /** True when the installed Termux defines RUN_COMMAND and exports RunCommandService (Google Play Termux omits both; older shells: undefined). */
  termuxRunCommand?: boolean
  canInstall?: boolean
  /** The helper app whose download or Android "Install" prompt is in flight ('' = none; missing on older shells). */
  installing?: string
  devOptions?: boolean
  wirelessDebugging?: boolean
  /** The shell can probe Termux (probeTermux) and run the installer's progress channel. */
  probe?: boolean
  /** Hermux's scripts in Termux (~/bin/hm-local, ~/bin/hm-shizuku) are older than this app's: the plugin update didn't
   *  copy them and local authentication's switch had to end its window by the cap. undefined (and false) = no row. */
  phoneScriptsOld?: boolean
  /** What the row's button can do for the plugin: update, force (replace a hand-changed one) or none (held or newer). */
  phoneScriptsFix?: 'update' | 'force' | 'none'
}

export interface ShizukuAuto {
  sdk: boolean
  wss: boolean
  paired: boolean
  last: string
}

export function setupState(): NativeSetup | null {
  try {
    const raw = native?.setupState?.()
    return raw ? (JSON.parse(raw) as NativeSetup) : null
  } catch {
    return null
  }
}

export type AutostartPage = '' | 'list' | 'app' | 'settings' | 'info'

export type SetupFix =
  | 'permissions' | 'start' | 'notifications' | 'battery-app' | 'battery-termux' | 'battery-shizuku' | 'app-settings' | 'open-termux' | 'get-termux'
  | 'get-termux-api' | 'get-shizuku' | 'open-shizuku' | 'storage' | 'restart-hermes'
  | 'install-permission' | 'about-phone' | 'dev-options' | 'open-termux-boot'
  /** Start pairing: posts the Pairing notification (the user types the code there) and opens Settings at Wireless debugging. Explicit tap only. */
  | 'shizuku-pair'
  /** This phone's Autostart page (for Hermux / for Termux where the page is per app), else that app's App info. */
  | 'autostart' | 'autostart-termux'
  /** Android's uninstall prompt for a Termux that isn't F-Droid's (the shell refuses it for F-Droid's). Explicit tap only. */
  | 'replace-termux'

/** Open the Android screen that fixes one setup item (fixed list on the Java side). */
export function setupFix(what: SetupFix): void {
  native?.setupFix?.(what)
}

/** The helper apps the shell can install (fixed sources and signers on the Java side). */
export type HelperApp = 'termux' | 'termux-api' | 'termux-boot' | 'shizuku'
/** prompt = Android's Install prompt was shown but the user came back without answering it (Retry opens it again). */
export type InstallState = 'permission' | 'downloading' | 'installing' | 'prompt' | 'done' | 'error'

type SetupListener =
  | { kind: 'install'; which: HelperApp; state: InstallState; pct: number; msg: string }
  | { kind: 'probe'; json: string }
  | { kind: 'line'; line: string }
  | { kind: 'changed' }
const setupListeners = new Set<(e: SetupListener) => void>()
/** Native setup events (install status, probe answers, installer lines) for whoever shows the setup. */
export function onSetupEvent(fn: (e: SetupListener) => void): () => void {
  setupListeners.add(fn)
  return () => setupListeners.delete(fn)
}
const emitSetup = (e: SetupListener) => setupListeners.forEach(fn => fn(e))
const sw = window as unknown as Record<string, unknown>
sw.hermesSetupInstall = (which: HelperApp, state: InstallState, pct: number, msg: string) => emitSetup({ kind: 'install', which, state, pct, msg })
sw.hermesTermuxProbe = (json: string) => emitSetup({ kind: 'probe', json })
sw.hermesSetupLine = (line: string) => emitSetup({ kind: 'line', line })
// The app came back to the front or a permission was answered (a dialog doesn't always change the page's visibility).
sw.hermesSetupChanged = () => emitSetup({ kind: 'changed' })

/** Download + install one helper app (Termux first). False = this shell can't. */
export function installHelperApp(which: HelperApp): boolean {
  try {
    if (!native?.installHelperApp) return false
    native.installHelperApp(which)
    return true
  } catch {
    return false
  }
}

/** The shell can ask Termux on a tap even before Termux accepted a command ("Already installed? Check"). */
export const canProbeNow = (): boolean => Boolean(native?.probeTermuxNow)

/** Ask Termux (through the shell) whether Hermes is installed and running; the answer arrives as a 'probe' event.
 *  `force`: a user tap; otherwise the shell answers "not-allowed" itself until Termux has accepted a command once. */
export function probeTermux(force = false): boolean {
  try {
    if (force && native?.probeTermuxNow) {
      native.probeTermuxNow()
      return true
    }
    if (!native?.probeTermux) return false
    native.probeTermux()
    return true
  } catch {
    return false
  }
}

/** Copy the installer command (built by the shell with a new one-time progress token). */
export function copySetupCommand(): boolean {
  try {
    return Boolean(native?.setupCommand?.())
  } catch {
    return false
  }
}

export function setupProgress(): { active: boolean; lines: string[]; done: boolean; fail: string; times?: number[]; lost?: boolean; heardAt?: number } | null {
  try {
    const raw = native?.setupProgress?.()
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** Opens Termux on `hermes auth add <provider>` (logins Hermes only does in a terminal). False = not possible here. */
export function signInTermux(provider: string, profile: string): boolean {
  try {
    return Boolean(native?.signInTermux?.(provider, profile))
  } catch {
    return false
  }
}

/** Download + install a release APK (the shell only accepts this project's GitHub release URLs). */
export function installUpdate(url: string): boolean {
  try {
    if (!native?.installUpdate) return false
    native.installUpdate(url)
    return true
  } catch {
    return false
  }
}

export const diagBridge = {
  read: (): string => native?.diagLog?.() || '',
  enabled: (): boolean | undefined => native?.diagEnabled?.(),
  event: (area: string, event: string, fields: string[]): void => native?.diagEvent?.(area, event, JSON.stringify(fields)),
  clear: (): void => native?.diagClear?.(),
  setEnabled: (on: boolean): void => native?.setDiagEnabled?.(on)
}

export function appVersion(): string {
  return native?.appVersion() || 'web-dev'
}

/** True for a test build made with `HM_DEVTOOLS=1 android/build.sh`: its version name ends with `+devtools`
 *  (WebView remote debugging is on; the page shows a warning strip). */
export function isDevtoolsBuild(version: string): boolean {
  return version.endsWith('+devtools')
}

/** Settings → About → Remote debugging: the shell's state as JSON ("" outside the app). Read-only. */
export function remoteDebuggingState(): string {
  try {
    return window.HermesAndroid?.remoteDebuggingState?.() || ''
  } catch {
    return ''
  }
}

/** Ask the shell to open its own confirmation (native dialog, then the phone's screen lock). It cannot turn anything on itself. */
export function openRemoteDebugging(): void {
  try {
    window.HermesAndroid?.openRemoteDebugging?.()
  } catch {
    /* outside the app */
  }
}

export function turnOffRemoteDebugging(): void {
  try {
    window.HermesAndroid?.turnOffRemoteDebugging?.()
  } catch {
    /* outside the app */
  }
}

// ── Settings → Phone data for the agent ──
export interface PhoneDataState {
  ready: boolean
  master: boolean
  kinds: Record<string, boolean>
  /** The stored switches, even for a kind whose Android permission is gone. */
  switches: Record<string, boolean>
  /** Kind → Android took its permission away while the switch was on (the switch was cleared; turning it on asks for the screen lock again). */
  removed: Record<string, boolean>
  /** Kind → the Android permission is held. */
  perms: Record<string, boolean>
  /** The phone has a screen lock (needed to turn anything on). */
  secure: boolean
}
export type PhoneDataResult = 'ok' | 'cancel' | 'nolock' | 'denied' | 'blocked' | 'full' | 'full'

declare global {
  interface Window {
    hermesPhoneData?: (id: number, result: string) => void
  }
}
const phoneWaiting = new Map<number, (r: PhoneDataResult) => void>()
let phoneSeq = 0
window.hermesPhoneData = (id, result) => {
  const done = phoneWaiting.get(id)
  phoneWaiting.delete(id)
  done?.((['ok', 'cancel', 'nolock', 'denied', 'blocked', 'full'].includes(result) ? result : 'cancel') as PhoneDataResult)
}

/** The phone-data switches as the shell sees them; null outside the app or in a shell that doesn't have them. */
export function phoneDataState(): PhoneDataState | null {
  try {
    const raw = window.HermesAndroid?.phoneDataState?.()
    if (!raw) return null
    const s = JSON.parse(raw)
    if (!s || typeof s !== 'object' || typeof s.ready !== 'boolean') return null
    return { ready: s.ready, master: s.master === true, kinds: s.kinds || {}, switches: s.switches || {}, removed: s.removed || {}, perms: s.perms || {}, secure: s.secure !== false }
  } catch {
    return null
  }
}

/** Turn a switch ("master" or a kind) on or off. On is decided in the shell (screen lock, then Android's permission); this only asks. */
export function phoneDataSet(kind: string, on: boolean): Promise<PhoneDataResult> {
  const b = window.HermesAndroid
  if (!b?.phoneDataSet) return Promise.resolve('cancel')
  return new Promise(resolve => {
    const id = ++phoneSeq
    phoneWaiting.set(id, resolve)
    try {
      b.phoneDataSet!(id, kind, on)
    } catch {
      phoneWaiting.delete(id)
      resolve('cancel')
    }
  })
}

/** Did a flood of read requests fill the app's record of chats that read phone data? */
export function phoneDataOverflowed(): boolean {
  try {
    return window.HermesAndroid?.phoneDataOverflowed?.() === true
  } catch {
    return false
  }
}

/** Was an id ever dropped for lack of room (so some chats may not be remembered)? Only Forget clears it. */
export function phoneDataLost(): boolean {
  try {
    return window.HermesAndroid?.phoneDataLost?.() === true
  } catch {
    return false
  }
}

/** Clear the app's record of chats that read phone data, and its overflow flag. The shell asks for the screen lock first. */
export function phoneDataForget(): Promise<PhoneDataResult> {
  const b = window.HermesAndroid
  if (!b?.phoneDataForget) return Promise.resolve('cancel')
  return new Promise(resolve => {
    const id = ++phoneSeq
    phoneWaiting.set(id, resolve)
    try {
      b.phoneDataForget!(id)
    } catch {
      phoneWaiting.delete(id)
      resolve('cancel')
    }
  })
}

/** Raise the cap of the app's record by 2000 (at most 20000) and clear its overflow flag; nothing is forgotten. The shell asks for the screen lock first. */
export function phoneDataAllowMore(): Promise<PhoneDataResult> {
  const b = window.HermesAndroid
  if (!b?.phoneDataAllowMore) return Promise.resolve('cancel')
  return new Promise(resolve => {
    const id = ++phoneSeq
    phoneWaiting.set(id, resolve)
    try {
      b.phoneDataAllowMore!(id)
    } catch {
      phoneWaiting.delete(id)
      resolve('cancel')
    }
  })
}

export function phoneDataOpenSettings(): void {
  try {
    window.HermesAndroid?.phoneDataOpenSettings?.()
  } catch {
    /* outside the app */
  }
}

/** Open a file with another Android app (via termux-open). Returns false outside the app. */
export function openFile(path: string): boolean {
  if (native?.openFile) {
    native.openFile(path)
    return true
  }
  return false
}

/** A file another app shared to Hermes (Android share sheet): {name, mime, b64} or {error}. */
export function sharedItem(index: number): { name?: string; mime?: string; b64?: string; error?: string } {
  try {
    return JSON.parse(window.HermesAndroid?.sharedItem?.(index) || '{"error":"not available"}')
  } catch {
    return { error: 'unreadable' }
  }
}

/** The launcher's "last chat" shortcut (long-press the app icon). */
export function setLastChat(id: string, title: string): void {
  try {
    native?.setLastChat?.(id, title)
  } catch {
    /* cosmetic */
  }
}

/** This chat is on screen: the service drops its sticky Done chip, badge count and reply notification. */
export function chatSeen(id: string): void {
  try {
    window.HermesAndroid?.chatSeen?.(id)
  } catch {
    /* cosmetic */
  }
}

/** The chats the page shows as unread for a profile; the service mirrors them in the chip and the icon badge. */
export function setUnseen(profile: string, rows: { id: string; title: string }[]): void {
  try {
    window.HermesAndroid?.setUnseen?.(profile, JSON.stringify(rows.slice(0, 500)))
  } catch {
    /* cosmetic */
  }
}

/** Whether this environment can open a system share sheet (Android wrapper or browser Web Share API). */
export function canShare(): boolean {
  return Boolean(native?.shareText) || (typeof navigator !== 'undefined' && typeof navigator.share === 'function')
}

/** Android share sheet (≤ 400,000 chars) or browser Web Share API; otherwise copies. Returns whether it shared. */
export function shareText(title: string, text: string): boolean {
  if (native?.shareText) {
    native.shareText(title, text.length > 400_000 ? text.slice(0, 399_000) + '\n\n…(cut)' : text)
    return true
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    void navigator.share({ title, text }).catch((err: unknown) => {
      if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') return
      void copyText(text)
    })
    return true
  }
  void copyText(text)
  return false
}

/** The background app's state as the shell holds it ("" = none). */
export function bgState(): string {
  try {
    return window.HermesAndroid?.bgState?.() || ''
  } catch {
    return ''
  }
}

/** Ask the shell for the hidden display's latest frame; it answers through window.__hmBgFrame(id, dataUrl | ""). */
export function bgFrameAsync(id: number, maxW: number): boolean {
  try {
    if (!window.HermesAndroid?.bgFrameAsync) return false
    window.HermesAndroid.bgFrameAsync(id, maxW)
    return true
  } catch {
    return false
  }
}

/** Stop the background app (closes its display) or take it over (moves it to the real screen). */
export function bgAction(what: 'stop' | 'take_over'): string {
  try {
    return String(window.HermesAndroid?.bgAction?.(what) ?? 'error: not available')
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : e}`
  }
}
