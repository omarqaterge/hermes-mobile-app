import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { api } from '../api'
import {
  canProbeNow, copySetupCommand, copyText, haptic, installHelperApp, openExternal, isNative, onSetupEvent, probeTermux, setupFix, setupProgress, setupState,
  type HelperApp, type InstallState, type NativeSetup
} from '../bridge'
import { reconnectNow, rpc } from '../gateway'
import { confirmDialog } from '../dialog'
import { useBackHandler } from '../backstack'
import { closeScreen, getState, setState, toast, useStore } from '../store'
import {
  FLOW_WATCH_EVERY_MS, SHIZUKU_WATCH_EVERY_MS, appsPlan, flowNav, flowWatchActive, flowPages, nextStep, probeState, progressView, recommendedGaps, replaceDue, setupSteps, shizukuAutoKind, shizukuWatchActive, shouldOpenFlow, termuxNoRunCommand, type FlowPage, type FlowStep, type PhoneAccess, type PreHermes,
  type ProbeRaw, type Progress, type Remote, type StepId, type StepState
} from '../setupflow'
import { WelcomeBody, markWelcomeDone, welcomeDone } from './Connect'
import { ScreenShell, Sheet } from './Screens'
import { Spinner } from './Spinner'
import { formatDuration } from '../text'
import { ReportLink } from './Report'
import { runPluginUpdate } from '../plugin-sync'
import { Icon } from './icons'
import { LANG_OPTIONS, langNativeName, resolveLang, setLang, t as tr, useLang, type LangChoice, type MessageKey } from '../i18n'

/** Interpolates React elements into `{name}` tokens of a translated string. */
function renderRich(template: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts = template.split(/(\{\w+\})/g)
  if (parts.length === 1) return template
  return parts.map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part)
    if (m && m[1] in nodes) return <Fragment key={i}>{nodes[m[1]]}</Fragment>
    return part
  })
}

const HELPER_WHAT_KEY: Record<HelperApp, MessageKey> = {
  termux: 'setup.helper.termux',
  'termux-api': 'setup.helper.termuxApi',
  'termux-boot': 'setup.helper.termuxBoot',
  shizuku: 'setup.helper.shizuku'
}

const INSTALL_STEP_KEY: Record<string, MessageKey> = {
  packages: 'setup.installStep.packages',
  access: 'setup.installStep.access',
  android: 'setup.installStep.android',
  debian: 'setup.installStep.debian',
  hermes: 'setup.installStep.hermes',
  plugin: 'setup.installStep.plugin',
  start: 'setup.installStep.start'
}

// Setup check (drawer → Settings, the status sheet, the offline banner) and the first-run SetupFlow. Both draw the same
// rows from setupSteps() (setupflow.ts): the check lists every row with a ✓ or ✗ and a button that fixes it or opens
// the right Android page; the flow shows the first missing required row, then the recommended ones once.

const INSTALL = 'curl -fsSL https://raw.githubusercontent.com/omarqaterge/hermes-mobile-app/main/phone/install.sh | bash'

interface Check {
  id: StepId
  title: string
  state: StepState
  /** What is wrong and what the button does, shown while not ok. */
  help?: ReactNode
  fix?: { label: string; run: () => void }
  alt?: { label: string; run: () => void }
  /** A "Done" button for what Android can't check (the user says it is done; remembered). */
  done?: () => void
}

async function remote(): Promise<Remote> {
  const [plugins, config, phone] = await Promise.all([
    api<{ name: string }[]>('GET', '/api/dashboard/plugins', undefined, { profile: false }).catch(() => null),
    api<{ plugins?: { enabled?: string[] } }>('GET', '/api/config').catch(() => null),
    api<PhoneAccess>('GET', '/api/plugins/hermes-mobile/phone-access', undefined, { profile: false }).catch(() => null)
  ])
  const list = config?.plugins?.enabled ?? []
  return {
    plugin: plugins ? plugins.some(p => p.name === 'hermes-mobile') : null,
    enabled: config ? list.includes('hermes-mobile') : null,
    enabledList: list,
    phone: phone && typeof phone.files === 'boolean' ? phone : null
  }
}

/** Can Hermes serve a model? setup.runtime_check runs the same resolver as a new chat. setup.status is not enough: scoped
 *  to a profile it answers with a loose probe that says yes on a fresh install with no provider (seen on the pinned
 *  Hermes). An older Hermes without runtime_check falls back to setup.status, where null counts as yes: never block. */
export async function modelConnected(): Promise<boolean | null> {
  const c = await rpc<{ ok?: boolean }>('setup.runtime_check').catch(() => null)
  if (typeof c?.ok === 'boolean') return c.ok
  const r = await rpc<{ provider_configured?: boolean | null }>('setup.status').catch(() => null)
  return r ? r.provider_configured !== false : null
}

const copyInstall = () => {
  void copyText(INSTALL)
  toast(tr('setup.toast.installerCopied'))
}

// ── App-first setup: the helper apps, installed one after another by the shell ──

export const HELPERS: { id: HelperApp; name: string; what: string; has: (n: NativeSetup) => boolean; url: string }[] = [
  { id: 'termux', name: 'Termux', what: 'Linux on the phone: Hermux runs inside it', has: n => n.termux, url: 'https://f-droid.org/packages/com.termux/' },
  { id: 'termux-api', name: 'Termux:API', what: 'Lets Hermux use the phone: battery, location, notifications…', has: n => Boolean(n.termuxApi), url: 'https://f-droid.org/packages/com.termux.api/' },
  { id: 'termux-boot', name: 'Termux:Boot', what: 'Starts Hermux again after the phone restarts', has: n => Boolean(n.termuxBoot), url: 'https://f-droid.org/packages/com.termux.boot/' },
  { id: 'shizuku', name: 'Shizuku', what: 'Lets Hermux see and use the screen, without root', has: n => Boolean(n.shizuku), url: 'https://github.com/RikkaApps/Shizuku/releases' }
]

interface AppStatus {
  state: InstallState | 'idle'
  pct: number
  msg: string
}
const IDLE: AppStatus = { state: 'idle', pct: 0, msg: '' }
interface Installs {
  apps: Record<HelperApp, AppStatus>
  /** Still to install, in HELPERS order (the app being installed is no longer in it). */
  queue: HelperApp[]
}
let installs: Installs = { apps: { termux: IDLE, 'termux-api': IDLE, 'termux-boot': IDLE, shizuku: IDLE }, queue: [] }
/** An install failed or was cancelled: the queue waits for Retry / Install all instead of going on by itself. */
let stopped = false
let waitingPermission = false
const appSubs = new Set<() => void>()
const emitInstalls = () => appSubs.forEach(f => f())
const setAppStatus = (id: HelperApp, st: AppStatus) => {
  installs = { ...installs, apps: { ...installs.apps, [id]: st } }
  emitInstalls()
}
const setQueue = (q: HelperApp[]) => {
  installs = { ...installs, queue: q }
  emitInstalls()
}
const order = (ids: HelperApp[]) => HELPERS.map(h => h.id).filter(id => ids.includes(id))
const working = (a: AppStatus) => a.state === 'downloading' || a.state === 'installing'
const busy = () => Object.values(installs.apps).some(working)
const helper = (id: HelperApp) => HELPERS.find(h => h.id === id)!
function installNext() {
  if (busy() || waitingPermission || stopped) return
  const n = setupState()
  let q = installs.queue
  while (q.length && n && helper(q[0]).has(n)) q = q.slice(1)
  // The shell is still busy with another app (e.g. the page was reloaded meanwhile): follow it, start nothing.
  const inFlight = (n?.installing || '') as HelperApp | ''
  if (inFlight && inFlight !== q[0] && n && !helper(inFlight).has(n)) {
    setQueue(q)
    // keep "prompt closed: tap Retry" (its prompt is still pending in the shell); otherwise show it as installing
    if (installs.apps[inFlight].state !== 'prompt') setAppStatus(inFlight, { state: 'installing', pct: 100, msg: '' })
    return
  }
  const next = q[0]
  setQueue(q.slice(1))
  if (!next) return
  // Retry while its prompt is still open: the shell shows that prompt again, no new download.
  setAppStatus(next, { state: inFlight === next ? 'installing' : 'downloading', pct: inFlight === next ? 100 : 0, msg: '' })
  if (!installHelperApp(next)) setAppStatus(next, { state: 'error', pct: 0, msg: tr('setup.install.cannotInstall') })
}
/** Install these apps (missing ones only, in the fixed order: Termux first). One system "Install" dialog each. Retry of one
 *  app puts it first and keeps the rest of the queue behind it. */
export function installApps(ids: HelperApp[]) {
  stopped = false
  setQueue(order([...installs.queue, ...ids]))
  installNext()
}
/** Back in the app (or a setup re-check): go by what is really installed and what the shell still has in flight, never by
 *  events alone. Android can drop the next prompt while the app is in the background, and an answer can miss the page. */
function syncInstalls() {
  const n = setupState()
  if (!n) return
  const known = typeof n.installing === 'string' // older shells don't say
  for (const h of HELPERS) {
    const a = installs.apps[h.id]
    if (a.state === 'idle' || a.state === 'done' || a.state === 'permission') continue
    if (h.has(n)) setAppStatus(h.id, IDLE) // installed: ticked
    else if (known && n.installing !== h.id && a.state !== 'error') {
      setAppStatus(h.id, { state: 'error', pct: 0, msg: tr('setup.install.notInstalled') })
      stopped = true
    }
  }
  installNext()
}
onSetupEvent(e => {
  if (e.kind === 'changed') return syncInstalls()
  if (e.kind !== 'install') return
  setAppStatus(e.which, { state: e.state, pct: e.pct, msg: e.msg })
  if (e.state === 'permission') {
    // Android's "Install unknown apps" switch is open: carry on when the user comes back with it on.
    waitingPermission = true
    setQueue(order([...installs.queue, e.which]))
    setAppStatus(e.which, IDLE)
  } else if (e.state === 'done') installNext()
  else if (e.state === 'error') stopped = true
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  if (waitingPermission) {
    waitingPermission = false
    if (!setupState()?.canInstall) {
      setQueue([])
      return
    }
  }
  syncInstalls()
})
const useInstalls = () => useSyncExternalStore(f => (appSubs.add(f), () => appSubs.delete(f)), () => installs)
const useAppStatus = () => useInstalls().apps

// "Replace Termux": the user confirmed removing a Termux that isn't F-Droid's. Android may kill this app while Termux is
// uninstalled (it held Termux's RUN_COMMAND), so the wish lives in localStorage with its time; refresh() finishes it.
const REPLACE_TERMUX = 'hm.replaceTermux'
const replaceMark = (): number | null => {
  try {
    const v = Number(localStorage.getItem(REPLACE_TERMUX))
    return v > 0 ? v : null
  } catch {
    return null
  }
}
const setReplaceMark = (at: number | null) => {
  try {
    if (at) localStorage.setItem(REPLACE_TERMUX, String(at))
    else localStorage.removeItem(REPLACE_TERMUX)
  } catch {
    /* private mode */
  }
}
/** Termux is gone after "replace": install the F-Droid set (and Shizuku if missing), Termux first. */
function resumeReplace(n: NativeSetup | null) {
  const due = replaceDue(replaceMark(), n, Date.now())
  if (due === 'drop' || due === 'install') setReplaceMark(null)
  if (due === 'install' && n) installApps(appsPlan(n).missing)
}
async function replaceTermux(noRunCmd = false) {
  const ok = await confirmDialog({
    title: tr('setup.replaceTermux.title'),
    message: tr(noRunCmd ? 'setup.replaceTermux.msgNoRunCmd' : 'setup.replaceTermux.msg'),
    confirmLabel: tr('setup.replaceTermux.confirm'),
    icon: 'warning',
    danger: true
  })
  if (!ok) return
  setReplaceMark(Date.now())
  setupFix('replace-termux')
}
/** The one primary action of the helper-apps step and of the Setup check row. */
function installAll(n: NativeSetup) {
  const plan = appsPlan(n)
  if (plan.action === 'replace-termux') void replaceTermux(termuxNoRunCommand(n))
  else if (plan.action === 'install') installApps(plan.missing)
}

// Set when Shizuku was seen running (or the user said it runs). Same key as the old Skip, so installs that finished the step stay finished.
const SHIZUKU_DONE = 'hm.shizukuStepDone'
const shizukuStepDone = () => {
  try {
    return localStorage.getItem(SHIZUKU_DONE) === '1'
  } catch {
    return false
  }
}

const SHIZUKU_GUIDE = 'https://shizuku.rikka.app/guide/setup/'

const AUTOSTART_DONE = 'hm.autostartDone'
const autostartConfirmed = () => {
  try {
    return localStorage.getItem(AUTOSTART_DONE) === '1'
  } catch {
    return false
  }
}

const copyBootstrap = () => {
  if (copySetupCommand()) toast(tr('setup.toast.bootstrapCopied'))
  else toast(tr('setup.toast.bootstrapUnavailable'), 'error')
}

interface Ctx {
  n: NativeSetup | null
  conn: string
  r: Remote | null
  enable: () => void
  autostartDone: () => void
  t: typeof tr
}

/** The words and buttons of one row. */
function describe(id: StepId, { n, conn, r, enable, autostartDone, t }: Ctx): Pick<Check, 'title' | 'help' | 'fix' | 'alt' | 'done'> {
  const online = conn === 'open'
  const p = online ? r?.phone ?? null : null
  const sh = p?.shizuku
  switch (id) {
    case 'apps': {
      const missing = n ? HELPERS.filter(h => !h.has(n)) : []
      const noRunCmd = termuxNoRunCommand(n)
      return {
        title: t('setup.row.apps.title'),
        help: noRunCmd
          ? t('setup.row.apps.helpNoRunCmd')
          : t('setup.row.apps.help', { apps: missing.length ? missing.map(h => h.name).join(', ') : t('setup.row.apps.theseApps') }),
        fix: n && appsPlan(n).action !== 'none'
          ? { label: t('setup.apps.installAll'), run: () => installAll(n) }
          : noRunCmd ? { label: t('setup.btn.getTermux'), run: () => setupFix('get-termux') } : undefined
      }
    }
    case 'shizuku-start':
      return {
        title: t('setup.row.shizukuStart.title'),
        help: t('setup.row.shizukuStart.help'),
        fix: { label: t('setup.btn.openShizuku'), run: () => setupFix('open-shizuku') }
      }
    case 'installer':
      return {
        title: t('setup.row.installer.title'),
        help: t('setup.row.installer.help'),
        fix: { label: t('setup.btn.copyCommand'), run: copyBootstrap },
        alt: { label: t('setup.btn.openTermux'), run: () => setupFix('open-termux') }
      }
    case 'termux-boot':
      return {
        title: t('setup.row.termuxBoot.title'),
        help: t('setup.row.termuxBoot.help'),
        fix: { label: t('setup.btn.openTermuxBoot'), run: () => setupFix('open-termux-boot') }
      }
    case 'termux':
      return {
        title: t('setup.row.termux.title'),
        help: t('setup.row.termux.help'),
        fix: { label: t('setup.btn.getTermux'), run: () => setupFix('get-termux') }
      }
    case 'run': {
      if (termuxNoRunCommand(n)) {
        const canReplace = Boolean(n?.canInstall !== undefined && n.termuxSigner === 'other')
        return {
          title: t('setup.row.run.title'),
          help: t('setup.row.run.helpUnsupported'),
          fix: canReplace
            ? { label: t('setup.btn.replaceTermux'), run: () => void replaceTermux(true) }
            : { label: t('setup.btn.getTermux'), run: () => setupFix('get-termux') },
          alt: canReplace ? { label: t('setup.btn.getTermux'), run: () => setupFix('get-termux') } : undefined
        }
      }
      return {
        title: t('setup.row.run.title'),
        help: t('setup.row.run.help'),
        fix: { label: t('setup.btn.allow'), run: () => setupFix('permissions') },
        alt: { label: t('setup.btn.appSettings'), run: () => setupFix('app-settings') }
      }
    }
    case 'hermes':
      return {
        title: t('setup.row.hermes.title'),
        help: (
          <>
            {renderRich(t('setup.row.hermes.help'), { code: <code>allow-external-apps</code> })}
            {n?.startError ? <span className="dim"> ({n.startError})</span> : null}
          </>
        ),
        fix: {
          label: t('setup.btn.startHermux'),
          run: () => {
            setupFix('start')
            reconnectNow()
            toast(t('setup.toast.startingHermux'))
          }
        },
        alt: { label: t('setup.btn.copyInstaller'), run: copyInstall }
      }
    case 'plugin':
      return {
        title: t('setup.row.plugin.title'),
        help: t('setup.row.plugin.help'),
        fix: { label: t('setup.btn.copyInstaller'), run: copyInstall },
        alt: { label: t('setup.btn.openTermux'), run: () => setupFix('open-termux') }
      }
    case 'enabled':
      return {
        title: t('setup.row.enabled.title', { profile: getState().profile }),
        help: t('setup.row.enabled.help'),
        fix: { label: t('setup.btn.enable'), run: enable }
      }
    case 'model':
      return { title: t('setup.row.model.title'), help: t('setup.row.model.help') }
    case 'notif':
      return {
        title: t('setup.row.notif.title'),
        help: t('setup.row.notif.help'),
        fix: { label: t('setup.btn.allow'), run: () => setupFix('permissions') },
        alt: { label: t('settings.title'), run: () => setupFix('notifications') }
      }
    case 'bat-app':
      return {
        title: t('setup.row.batApp.title'),
        help: t('setup.row.batApp.help'),
        fix: { label: t('setup.btn.allow'), run: () => setupFix('battery-app') }
      }
    case 'bat-termux':
      return {
        title: t('setup.row.batTermux.title'),
        help: t('setup.row.batTermux.help'),
        fix: { label: t('setup.btn.openTermuxSettings'), run: () => setupFix('battery-termux') }
      }
    case 'bat-shizuku':
      return {
        title: t('setup.row.batShizuku.title'),
        help: t('setup.row.batShizuku.help'),
        fix: { label: t('setup.btn.openShizukuSettings'), run: () => setupFix('battery-shizuku') }
      }
    case 'files':
      return {
        title: t('setup.row.files.title'),
        help: t('setup.row.files.help'),
        fix: { label: t('setup.btn.allow'), run: () => setupFix('storage') },
        alt: {
          label: t('header.restartHermux'),
          run: () => {
            setupFix('restart-hermes')
            toast(t('setup.toast.restartingHermux'))
          }
        }
      }
    case 'termux-api': {
      const apiMissing = n?.termuxApi === false
      return {
        title: t('setup.row.termuxApi.title'),
        help: apiMissing ? t('setup.row.termuxApi.helpMissing') : t('setup.row.termuxApi.helpUnreachable'),
        fix: apiMissing ? { label: t('setup.btn.getTermuxApi'), run: () => setupFix('get-termux-api') } : { label: t('setup.btn.copyInstaller'), run: copyInstall },
        alt: apiMissing ? undefined : { label: t('setup.btn.openTermux'), run: () => setupFix('open-termux') }
      }
    }
    case 'shizuku': {
      const missing = n?.shizuku === false
      return {
        title: t('setup.row.shizuku.title'),
        help: missing ? (
          t('setup.row.shizuku.helpMissing')
        ) : sh === 'denied' ? (
          t('setup.row.shizuku.helpDenied')
        ) : sh === 'blocked' ? (
          t('setup.row.shizuku.helpBlocked')
        ) : sh === 'missing' ? (
          t('setup.row.shizuku.helpMissingShell')
        ) : sh === 'error' ? (
          t('setup.row.shizuku.helpError')
        ) : n?.shizukuRunning ? (
          // the app holds Shizuku's binder, but Termux's rish got no answer yet (often: Shizuku's prompt is still open)
          t('setup.row.shizuku.helpRunningPending')
        ) : (
          <>
            {renderRich(t('setup.row.shizuku.helpNotRunning'), {
              wireless: <i>{t('setup.term.startViaWireless')}</i>,
              start: <i>{t('setup.term.start')}</i>
            })}
            {(n?.shizukuAuto?.sdk === false || (n?.sdk != null && n.sdk < 30)) && ` ${t('setup.row.shizuku.helpOldAndroid')}`}
          </>
        ),
        fix: missing
          ? { label: t('setup.btn.getShizuku'), run: () => setupFix('get-shizuku') }
          : sh === 'missing' || sh === 'error'
            ? { label: t('setup.btn.copyInstaller'), run: copyInstall }
            : sh === 'blocked'
              ? { label: t('setup.btn.openTermuxSettings'), run: () => setupFix('battery-termux') }
              : { label: t('setup.btn.openShizuku'), run: () => setupFix('open-shizuku') },
        alt: sh === 'blocked' || sh === 'error' ? { label: t('setup.btn.openShizuku'), run: () => setupFix('open-shizuku') } : undefined
      }
    }
    case 'shizuku-auto': {
      const a = n?.shizukuAuto
      const kind = a ? shizukuAutoKind(a) : 'ok'
      const trust = a?.last === 'untrusted-network'
      return {
        title: t('setup.row.shizukuAuto.title'),
        help:
          kind === 'ok'
            ? t('setup.row.shizukuAuto.helpOk')
            : kind === 'installer'
              ? t('setup.row.shizukuAuto.helpInstaller')
              : (
                <>
                  {t('setup.row.shizukuAuto.helpPairIntro')}
                  <ol className="setup-help flow-steps">
                    <li>
                      {renderRich(t('setup.row.shizukuAuto.step1'), {
                        startPairing: <b>{t('setup.btn.startPairing')}</b>,
                        wireless: <i>{t('setup.term.wirelessDebugging')}</i>,
                        pairing: <i>{t('setup.term.pairing')}</i>
                      })}
                    </li>
                    <li>
                      {renderRich(t('setup.row.shizukuAuto.step2'), {
                        pairCode: <i>{t('setup.term.pairCode')}</i>
                      })}
                    </li>
                    <li>
                      {renderRich(t('setup.row.shizukuAuto.step3'), {
                        enterCode: <b>{t('setup.term.enterCode')}</b>
                      })}
                    </li>
                    <li>
                      {renderRich(t('setup.row.shizukuAuto.step4'), {
                        paired: <i>{t('setup.term.termuxPaired')}</i>
                      })}
                    </li>
                  </ol>
                  {trust && t('setup.row.shizukuAuto.trustHint')}
                </>
              ),
        fix: kind === 'installer' ? { label: t('setup.btn.copyInstaller'), run: copyInstall } : kind === 'pair' ? { label: t('setup.btn.startPairing'), run: () => setupFix('shizuku-pair') } : undefined,
        alt: kind === 'installer' ? { label: t('setup.btn.openTermux'), run: () => setupFix('open-termux') } : undefined
      }
    }
    case 'scripts': {
      // What the button can do (the shell's phoneScriptsFix): a hand-changed plugin is replaced only by a forced update;
      // a held or newer one is never replaced, so there is no button. Both buttons ask first, as Settings does.
      const fixOf = n?.phoneScriptsFix
      const run = (force: boolean) => () => void runPluginUpdate(force).then(why => { if (why) toast(why) })
      if (fixOf === 'none') {
        return {
          title: t('setup.row.scripts.title'),
          help: t('setup.row.scripts.helpNone')
        }
      }
      const force = fixOf === 'force'
      return {
        title: t('setup.row.scripts.title'),
        help: force ? t('setup.row.scripts.helpForce') : t('setup.row.scripts.helpNormal'),
        fix: { label: force ? t('setup.btn.replacePlugin') : t('setup.btn.updateNow'), run: run(force) }
      }
    }
    case 'autostart': {
      // Shown only on phones whose maker adds an Autostart switch; the shell picks the page (Autostart.java).
      const kind = n?.autostart || 'info'
      const name = n?.autostartName || t('setup.row.autostart.defaultName')
      const where = n?.autostartWhere || ''
      const why = t('setup.row.autostart.why')
      const note = ` ${t('setup.row.autostart.note')}`
      const perApp = kind === 'app' || kind === 'info'
      return {
        title: t('setup.row.autostart.title', { name }),
        help:
          `${why} ` +
          (kind === 'list'
            ? t('setup.row.autostart.list', { name })
            : kind === 'settings'
              ? t('setup.row.autostart.settings', { where })
              : kind === 'app'
                ? t('setup.row.autostart.app', { name })
                : where
                  ? t('setup.row.autostart.infoWhere', { name, where })
                  : t('setup.row.autostart.info', { name })) +
          note,
        fix: perApp ? { label: 'Hermux', run: () => setupFix('autostart') } : { label: t('setup.btn.openName', { name }), run: () => setupFix('autostart') },
        alt: perApp ? { label: 'Termux', run: () => setupFix('autostart-termux') } : undefined,
        done: autostartDone
      }
    }
  }
}

const buildChecks = (steps: FlowStep[], ctx: Ctx, withModel: boolean): Check[] =>
  steps.filter(s => s.state !== 'skip' && (withModel || s.id !== 'model')).map(s => ({ id: s.id, state: s.state, ...describe(s.id, ctx) }))

/** Everything the app knows about its setup. Re-checks when the connection or profile changes, when the app comes back
 *  to the foreground (from an Android settings page or Termux) and after a fix; `poll` adds the Setup check screen's
 *  own 4 s refresh while it is open. `loading` until the answers it needs have arrived. */
let lastProbe = 0

/** The app's first connection attempt this launch has ended (open, closed or failed). */
let firstTryOver = false
export function useSetupState(opts: { poll?: boolean; model?: boolean } = {}) {
  const conn = useStore(s => s.conn)
  const profile = useStore(s => s.profile)
  const [n, setN] = useState<NativeSetup | null>(() => setupState())
  const [r, setR] = useState<Remote | null>(null)
  const [hasModel, setHasModel] = useState<boolean | null>(null)
  const [probeRaw, setProbeRaw] = useState<ProbeRaw | null>(null)
  const [progress, setProgress] = useState<Progress | null>(() => setupProgress())
  const [shDone, setShDone] = useState(shizukuStepDone)
  const [autoDone, setAutoDone] = useState(autostartConfirmed)
  const wantModel = Boolean(opts.model)
  /** probe: also ask Termux what is installed (one RUN_COMMAND, only while Hermes is offline; never on the poll). */
  const refresh = useCallback((probe: unknown = true) => {
    const nat = setupState()
    setN(nat)
    resumeReplace(nat)
    setProgress(setupProgress())
    setShDone(shizukuStepDone())
    const c = getState().conn
    if (c !== 'open') {
      // at most one probe per 2 s (the return to the app fires both visibilitychange and hermesSetupChanged); none while
      // the app's first connection attempt is still under way (the flow is on screen from the start on a fresh install,
      // and a Hermes that answers needs no probe)
      if (probe !== false && (firstTryOver || (c !== 'idle' && c !== 'connecting')) && nat?.probe && nat.termux && Date.now() - lastProbe > 2000) {
        lastProbe = Date.now()
        probeTermux()
      }
      return
    }
    void remote().then(setR)
    if (wantModel) void modelConnected().then(v => v != null && setHasModel(v))
  }, [wantModel])
  useEffect(
    () =>
      onSetupEvent(e => {
        if (e.kind === 'probe') {
          try {
            setProbeRaw(JSON.parse(e.json) as ProbeRaw)
          } catch {
            /* ignore */
          }
        } else if (e.kind === 'line') {
          setProgress(setupProgress())
          if (e.line === 'DONE') {
            // install.sh has started Hermes: connect now instead of waiting for the next retry
            reconnectNow()
            refresh(false)
          }
        } else if (e.kind === 'changed') refresh(true)
        else if (e.state === 'done') refresh(false)
      }),
    [refresh]
  )
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', on)
    const t = opts.poll ? setInterval(() => refresh(false), 4000) : 0
    return () => {
      document.removeEventListener('visibilitychange', on)
      if (t) clearInterval(t)
    }
  }, [refresh, opts.poll])
  // The connection retrying (connecting ↔ closed) must not probe: each probe is a Termux command, and before the
  // installer ran Termux answers every one with an error notification. Probe on open, on return and after a fix only.
  // The one exception: the first time this screen sees Hermes not answering (a fresh launch's takeover opened before the
  // first attempt, so its mount-time probe was skipped).
  const probedDown = useRef(false)
  useEffect(() => {
    const down = conn === 'closed' || conn === 'error'
    refresh(down && !probedDown.current)
    if (down) probedDown.current = true
  }, [conn, profile, refresh])
  useEffect(() => refresh(true), [refresh])
  const installing = Boolean(progress?.active && !progress.done && !progress.fail && !progress.lost)
  const pre: PreHermes = { probe: n?.probe ? probeState(probeRaw, installing) : null, progress, shizukuDone: shDone, autostartDone: autoDone }
  const steps = setupSteps(n, conn, r, wantModel ? hasModel : true, pre)
  // A step before Hermes exists is known without Hermes: never "Checking…" while the connection retries.
  const pending = nextStep(steps)
  const preHermes = pending != null && ['apps', 'shizuku-start', 'run', 'installer'].includes(pending.id) && (pending.state === 'bad' || installing)
  // The app's first connection attempt hasn't ended yet and Termux is there: Hermes may well be installed, so don't show a
  // pre-Hermes step (Start Shizuku, the installer) that would only flash before the chat (the setup flow is on screen from
  // the start on a fresh launch). Later retries never bring "Checking…" back.
  if (conn !== 'idle' && conn !== 'connecting') firstTryOver = true
  const firstTry = !firstTryOver && Boolean(n?.termux) && !installing
  const loading = firstTry || (!preHermes && (conn === 'connecting' || conn === 'idle' || (conn === 'open' && (r == null || (wantModel && hasModel == null)))))
  const shizukuDone = () => {
    try {
      localStorage.setItem(SHIZUKU_DONE, '1')
    } catch {
      /* private mode */
    }
    setShDone(true)
  }
  const autostartDone = () => {
    try {
      localStorage.setItem(AUTOSTART_DONE, '1')
    } catch {
      /* private mode */
    }
    setAutoDone(true)
  }
  return { steps, next: pending, loading, refresh, n, r, conn, progress, shizukuDone, autostartDone }
}

function useEnable(r: Remote | null, refresh: () => void) {
  return () => {
    haptic()
    const list = [...(r?.enabledList ?? []).filter(x => x !== 'hermes-mobile'), 'hermes-mobile']
    api('PUT', '/api/config', { config: { plugins: { enabled: list } } })
      .then(() => {
        toast(tr('setup.toast.pluginEnabled'))
        refresh()
      })
      .catch(() => toast(tr('setup.toast.pluginEnableFailed'), 'error'))
  }
}

function CheckActions({ c }: { c: Check }) {
  const { t } = useLang()
  return (
    <div className="setup-actions">
      {c.fix && (
        <button className="btn primary" onClick={() => { haptic(); c.fix!.run() }}>
          {c.fix.label}
        </button>
      )}
      {c.alt && (
        <button className="btn" onClick={() => { haptic(); c.alt!.run() }}>
          {c.alt.label}
        </button>
      )}
      {c.done && (
        <button className="btn" onClick={() => { haptic(); c.done!() }}>
          {t('common.done')}
        </button>
      )}
    </div>
  )
}

const MARK: Record<StepState, ReactNode> = { ok: <Icon n="check" />, bad: <Icon n="close" />, info: 'i', wait: '', skip: '' }
const markLabel = (state: StepState, t: typeof tr): string =>
  state === 'ok' ? t('common.done') : state === 'bad' ? t('setup.mark.bad') : state === 'info' ? t('setup.mark.info') : state === 'wait' ? t('setup.mark.wait') : ''

export function SetupScreen() {
  const { t } = useLang()
  const { steps, refresh, n, r, conn, autostartDone } = useSetupState({ poll: true })
  useAppStatus() // re-render on install progress
  const checks = buildChecks(steps, { n, conn, r, enable: useEnable(r, refresh), autostartDone, t }, false)
  const bad = checks.filter(c => c.state === 'bad').length
  const waiting = checks.some(c => c.state === 'wait')
  return (
    <ScreenShell title={t('settings.connection.setupCheck')} rubberBand>
      <div className={`setup-hero ${bad ? 'bad' : waiting ? 'wait' : 'ok'}`}>
        <span className="setup-hero-mark" aria-hidden="true">{bad ? '!' : waiting ? '…' : <Icon n="check" size="1.1em" />}</span>
        <div>
          <div className="setup-hero-title">
            {bad ? (bad === 1 ? t('setup.check.oneToFix') : t('setup.check.manyToFix', { count: bad })) : waiting ? t('setup.checking') : t('setup.allSet')}
          </div>
          <div className="dim small">
            {bad ? t('setup.check.badSub') : waiting ? t('setup.check.waitSub') : t('setup.allInPlace')}
          </div>
        </div>
      </div>
      {!isNative && <div className="dim small setup-note">{t('setup.check.browserNote')}</div>}
      <ul className="setup-list">
        {checks.map(c => (
          <li key={c.id} className={`setup-item ${c.state}`}>
            <span className={`setup-mark ${c.state}`} aria-label={markLabel(c.state, t)}>
              {c.state === 'wait' ? <Spinner small /> : MARK[c.state]}
            </span>
            <div className="setup-body">
              <div className="setup-title">{c.title}</div>
              {(c.state === 'bad' || c.state === 'info') && (
                <>
                  {c.help && <div className="setup-help">{c.help}</div>}
                  <CheckActions c={c} />
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </ScreenShell>
  )
}

function SetupLanguageSheet({ choice, onClose }: { choice: LangChoice; onClose: () => void }) {
  const { t } = useLang()
  const systemLangName = langNativeName(resolveLang('system'))
  return (
    <Sheet title={t('settings.appearance.language')} tall={false} onClose={onClose}>
      <div className="picker-list">
        <div className="picker-card">
          {LANG_OPTIONS.map(o => {
            const label = o.value === 'system' ? t('settings.lang.followPhoneValue', { lang: systemLangName }) : o.nativeLabel
            const sub = o.value === 'system' || o.value === 'en' ? undefined : o.englishLabel
            const selected = choice === o.value
            return (
              <button
                key={o.value}
                type="button"
                className={`picker-opt${selected ? ' on' : ''}`}
                aria-pressed={selected}
                onClick={() => {
                  haptic()
                  setLang(o.value)
                  onClose()
                }}
              >
                <span className="set-text">
                  <span className="set-title">{label}</span>
                  {sub && <span className="set-sub">{sub}</span>}
                </span>
                <span className="picker-check" aria-hidden="true">{selected ? <Icon n="check" /> : null}</span>
              </button>
            )
          })}
        </div>
      </div>
    </Sheet>
  )
}

// ── The first-run flow ───────────────────────────────────────

const FLOW_DONE = 'hm.setupFlowDone'
const flowDone = () => {
  try {
    return localStorage.getItem(FLOW_DONE) === '1'
  } catch {
    return false
  }
}
const markFlowDone = () => {
  try {
    localStorage.setItem(FLOW_DONE, '1')
  } catch {
    /* private mode */
  }
}
/** "Not now" on a required step: don't open it again until the app is restarted. */
let flowDismissed = false
/** The flow showed a step before Hermes answered (Start Hermes, the installer…): the start-up takeover then stays when
 *  Hermes connects, and ends at "All set" instead of vanishing. */
let flowShowedStep = false

/** Resume at the first missing step: shows that step with its fix, moves on by itself when it turns ✓, then lists the
 *  recommended items that are still missing once, then "All set". Opens from checkSetupFlow() / watchFirstRun(). */
export function SetupFlow() {
  const { choice: langChoice, locale, t } = useLang()
  const [langOpen, setLangOpen] = useState(false)
  const activeLangName = langNativeName(locale)
  const { steps, loading, refresh, n, r, conn, progress, shizukuDone, autostartDone } = useSetupState({ model: true })
  const enable = useEnable(r, refresh)
  // The model step stays on screen until the user finishes it (connecting a provider turns it ✓ before they pick a model).
  const [modelStarted, setModelStarted] = useState(false)
  const [modelDone, setModelDone] = useState(false)
  // The required steps that were missing while the flow was open (the "Step 2 of 4" count); a step that turns bad later joins.
  const todo = useRef<StepId[]>([])
  if (!loading) for (const s of steps) if (s.required && s.state === 'bad' && !todo.current.includes(s.id)) todo.current.push(s.id)
  const cur = modelStarted && !modelDone ? (steps.find(s => s.id === 'model') ?? null) : nextStep(steps.filter(s => !(s.id === 'model' && modelDone)))
  if (cur?.id === 'model' && !modelStarted) setModelStarted(true)
  // Back/Next between the pages already reached (owner, 2026-10-29). null = follow the current step.
  const [view, setView] = useState<FlowPage | null>(null)
  const pages = flowPages(todo.current, steps, cur?.id ?? null)
  const nav = flowNav(pages, cur?.id ?? null, view)
  if (view !== null && nav.atCurrent) setView(null) // caught up with the current step: follow it again
  const goPrev = () => {
    if (nav.prev) {
      haptic()
      setView(nav.prev)
    }
  }
  const goNext = () => {
    if (nav.next) {
      haptic()
      setView(nav.next)
    }
  }
  useBackHandler(goPrev, !loading && nav.prev !== null && !langOpen)
  // The page promises to move on by itself, but nothing tells it when e.g. Shizuku was started or allowed Termux: re-check
  // every 4 s while such a step is current and visible (bounded: flowWatchActive).
  const watchId = !loading && nav.atCurrent && cur ? cur.id : null
  useEffect(() => {
    if (!watchId) return
    let startedAt = Date.now()
    let timer = 0
    const stop = () => {
      clearInterval(timer)
      timer = 0
    }
    const active = () => flowWatchActive({ id: watchId, visible: document.visibilityState === 'visible', startedAt, now: Date.now() })
    const sync = () => {
      stop()
      if (document.visibilityState === 'visible') startedAt = Date.now()
      if (active()) timer = window.setInterval(() => (active() ? refresh(false) : stop()), FLOW_WATCH_EVERY_MS)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [watchId, refresh])
  if (!loading && cur && conn !== 'open') flowShowedStep = true // e.g. Start Hermes, the installer
  const stateOf = (id: StepId) => steps.find(s => s.id === id)?.state
  // skip = the step went away (the installer made it unnecessary): counts as finished, no ✓.
  const finished = todo.current.filter(id => ((stateOf(id) === 'ok' || stateOf(id) === 'skip') && !(id === 'model' && !modelDone)) || (id === 'model' && modelDone)).length
  const ctx: Ctx = { n, conn, r, enable, autostartDone, t }
  const checkOf = (s: FlowStep): Check => ({ id: s.id, state: s.state, ...describe(s.id, ctx) })

  const finish = () => {
    markWelcomeDone()
    markFlowDone()
    closeScreen()
  }
  const back = () => {
    if (!loading && nav.prev) return goPrev()
    if (cur) {
      flowDismissed = true
      if (cur.id === 'model') markWelcomeDone() // as the old welcome's back arrow did: never ask again
      return closeScreen()
    }
    finish()
  }

  const gaps = [...recommendedGaps(steps), ...steps.filter(s => s.id === 'model' && modelDone && s.state === 'bad')]
  const tips = steps.filter(s => s.state === 'info')
  const doneRows = todo.current.filter(id => stateOf(id) === 'ok' && (id !== 'model' || modelDone))

  let body: ReactNode
  if (loading) {
    body = (
      <div className="flow-wait dim">
        <Spinner small /> {t('setup.checkingSetup')}
      </div>
    )
  } else if (nav.page !== 'end') {
    const id: StepId = nav.page
    const s = steps.find(x => x.id === id)
    const past = !nav.atCurrent && (s?.state === 'ok' || s?.state === 'skip')
    const doneMark = past && (
      <div className="flow-page-done">
        <span aria-hidden="true"><Icon n="check" /></span> {t('common.done')}
      </div>
    )
    if (id === 'model') {
      body = (
        <WelcomeBody
          onChange={refresh}
          onFinish={() => {
            refresh()
            setModelDone(true)
          }}
        />
      )
    } else if (id === 'apps' && n) {
      body = <AppsStep n={n} />
    } else if (id === 'shizuku-start' && n) {
      body = <ShizukuStep n={n} onDone={shizukuDone} onCheck={() => refresh(false)} />
    } else if (id === 'installer') {
      body = <InstallerStep progress={progress} onCopied={() => refresh(false)} />
    } else if (s) {
      const c = checkOf(s)
      body = (
        <div className="flow-card">
          {doneMark}
          <div className="flow-card-title">{c.title}</div>
          {s.state === 'wait' && !past ? (
            <div className="dim flow-card-wait">
              <Spinner small /> {t('setup.checking')}
            </div>
          ) : (
            <>
              {c.help && <div className="setup-help">{c.help}</div>}
              <CheckActions c={c} />
              {nav.atCurrent && <div className="dim small flow-card-note">{t('setup.movesOnFixed')}</div>}
            </>
          )}
        </div>
      )
    }
  } else {
    body = (
      <>
        <div className={`setup-hero ${gaps.length ? 'wait' : 'ok'}`}>
          <span className="setup-hero-mark" aria-hidden="true">{gaps.length ? '…' : <Icon n="check" size="1.1em" />}</span>
          <div>
            <div className="setup-hero-title">{gaps.length ? t('setup.almostDone') : t('setup.allSet')}</div>
            <div className="dim small">
              {gaps.length ? t('setup.recommendedIntro') : t('setup.allInPlace')}
            </div>
          </div>
        </div>
        {gaps.length + tips.length > 0 && (
          <ul className="setup-list">
            {[...gaps, ...tips].map(s => {
              const c = checkOf(s)
              return (
                <li key={s.id} className={`setup-item ${s.state}`}>
                  <span className={`setup-mark ${s.state}`} aria-label={markLabel(s.state, t)}>{MARK[s.state]}</span>
                  <div className="setup-body">
                    <div className="setup-title">{c.title}</div>
                    {c.help && <div className="setup-help">{c.help}</div>}
                    {s.id === 'model' ? (
                      <div className="setup-actions">
                        <button className="btn primary" onClick={() => { haptic(); setModelDone(false) }}>
                          {t('setup.connectModel')}
                        </button>
                      </div>
                    ) : (
                      <CheckActions c={c} />
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <div className="welcome-actions">
          <button className="btn primary block" onClick={() => { haptic(); finish() }}>
            {t('common.done')}
          </button>
        </div>
      </>
    )
  }

  return (
    <ScreenShell
      title={t('setup.flow.title')}
      onBack={back}
      className="takeover"
      actions={
        <button
          type="button"
          className="setup-lang-btn"
          aria-label={t('setup.languageAria', { lang: activeLangName })}
          aria-expanded={langOpen}
          onClick={() => {
            haptic()
            setLangOpen(true)
          }}
        >
          <Icon n="globe" size={15} />
          <span>{activeLangName}</span>
        </button>
      }
    >
      {!loading && nav.page !== 'end' && nav.steps > 0 && (
        <div className="flow-progress" aria-label={t('setup.stepOf', { n: nav.index + 1, total: nav.steps })}>
          <span className="flow-progress-label">
            {t('setup.stepOf', { n: nav.index + 1, total: nav.steps })}
          </span>
          <span className="flow-progress-bar">
            <span style={{ width: `${(finished / Math.max(1, nav.steps)) * 100}%` }} />
          </span>
        </div>
      )}
      {!loading && (nav.prev || nav.next) && (
        <div className="flow-nav">
          <button className="btn" aria-label={t('setup.nav.prevStep')} disabled={!nav.prev} onClick={goPrev}>
            <Icon n="left" className="flow-nav-chev" /> {t('common.back')}
          </button>
          <button className="btn" aria-label={t('setup.nav.nextStep')} disabled={!nav.next} onClick={goNext}>
            {t('setup.nav.next')} <Icon n="right" className="flow-nav-chev" />
          </button>
        </div>
      )}
      {!loading && doneRows.length > 0 && (
        <ul className="flow-done">
          {doneRows.map(id => (
            <li key={id}>
              <span className="flow-done-mark" aria-hidden="true"><Icon n="check" /></span> {describe(id, ctx).title}
            </li>
          ))}
        </ul>
      )}
      {body}
      {langOpen && <SetupLanguageSheet choice={langChoice} onClose={() => setLangOpen(false)} />}
    </ScreenShell>
  )
}

const STATUS_TEXT = (a: AppStatus, t: typeof tr) =>
  a.state === 'downloading' ? (a.pct ? t('setup.install.downloadingPct', { pct: a.pct }) : t('setup.install.downloading'))
    : a.state === 'installing' ? t('setup.install.tapInstall')
      : a.state === 'prompt' ? t('setup.install.promptClosed')
        : a.state === 'error' ? a.msg || t('setup.install.failed')
          : ''

/** Step 1: the four helper apps, each ✓ or Install, plus Install all. */
function AppsStep({ n }: { n: NativeSetup }) {
  const { t } = useLang()
  const { apps: status, queue } = useInstalls()
  const otherTermux = n.termuxSigner === 'other'
  const noRunCmd = termuxNoRunCommand(n)
  const oldTermux = Boolean(n.termux && n.termuxVersion && /^0\.(\d+)/.test(n.termuxVersion) && Number(n.termuxVersion.split('.')[1]) < 118)
  const canFix = (h: (typeof HELPERS)[number]) => !(noRunCmd && h.id === 'termux') && !(otherTermux && (h.id === 'termux-api' || h.id === 'termux-boot'))
  const plan = appsPlan(n)
  const working = HELPERS.some(h => status[h.id].state === 'downloading' || status[h.id].state === 'installing')
  // which app the queue installs next (shown while Install all runs or waits for a Retry)
  const queueNext = queue.find(id => !helper(id).has(n) && status[id].state !== 'downloading' && status[id].state !== 'installing')
  return (
    <div className="flow-card">
      <div className="flow-card-title">{t('setup.apps.title')}</div>
      <div className="setup-help">
        {renderRich(t('setup.apps.intro'), { install: <b>{t('setup.apps.install')}</b> })}
        {n.canInstall === false && <> {t('setup.apps.needInstallPerm')}</>}
      </div>
      <ul className="setup-list app-list">
        {HELPERS.map(h => {
          const unsupportedTermux = h.id === 'termux' && noRunCmd
          const has = h.has(n) && !unsupportedTermux
          const a = status[h.id]
          const what = t(HELPER_WHAT_KEY[h.id])
          return (
            <li key={h.id} className={`setup-item ${has ? 'ok' : 'bad'}`}>
              <span className={`setup-mark ${has ? 'ok' : 'bad'}`} aria-label={has ? t('common.done') : t('setup.apps.missing')}>
                {has ? <Icon n="check" /> : a.state === 'downloading' || a.state === 'installing' ? <Spinner small /> : <Icon n="close" />}
              </span>
              <div className="setup-body">
                <div className="setup-title">{h.name}</div>
                <div className="dim small">{has ? what : unsupportedTermux ? t('setup.apps.noRunCmd') : !canFix(h) ? t('setup.apps.cantJoin') : STATUS_TEXT(a, t) || what}</div>
                {!has && (
                  <button className="app-own-link" onClick={() => { haptic(); openExternal(h.url) }}>
                    {h.id === 'shizuku' ? t('setup.apps.ownGithub') : t('setup.apps.ownFdroid')}
                  </button>
                )}
              </div>
              {!has && canFix(h) && a.state !== 'downloading' && a.state !== 'installing' && (
                <button className="btn" onClick={() => { haptic(); installApps([h.id]) }}>
                  {a.state === 'error' || a.state === 'prompt' ? t('common.retry') : t('setup.apps.install')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {queueNext && (
        <div className="dim small app-next">
          {t('setup.apps.next', { name: helper(queueNext).name })}
        </div>
      )}
      <div className="setup-help">
        {t('setup.apps.selfInstallNote')}
      </div>
      {noRunCmd ? (
        <div className="setup-help">
          {t('setup.apps.noRunCmdNote')}
        </div>
      ) : otherTermux && (
        <div className="setup-help">
          {t('setup.apps.otherTermuxNote')}
        </div>
      )}
      {oldTermux && <div className="setup-help">{t('setup.apps.oldTermuxNote')}</div>}
      {plan.action !== 'none' && (
        <div className="setup-actions">
          <button className="btn primary" disabled={working} onClick={() => { haptic(); installAll(n) }}>
            {working ? t('setup.apps.installingOf', { n: Math.min(plan.installed + 1, 4), total: 4 }) : t('setup.apps.installAll')}
          </button>
          {n.canInstall === false && (
            <button className="btn" onClick={() => { haptic(); setupFix('install-permission') }}>
              {t('setup.apps.allowInstalling')}
            </button>
          )}
        </div>
      )}
      <div className="dim small flow-card-note">{t('setup.apps.movesOn')}</div>
    </div>
  )
}

/** Step 2 (required, no skip): start Shizuku before the installer, all on the phone. */
function ShizukuStep({ n, onDone, onCheck }: { n: NativeSetup; onDone: () => void; onCheck: () => void }) {
  const { t } = useLang()
  const running = n.shizukuRunning === true
  // Wireless debugging (how Shizuku starts itself on the phone) exists from Android 11; before that Shizuku needs a computer or root.
  const needsComputer = n.sdk !== undefined && n.sdk < 30
  // Ask the app every 3 s while this step is on screen and visible (stops on success, step change, app hidden, after 10 min;
  // coming back to the app re-checks through the visibilitychange handler of useSetupState). Once running: show ✓, then move on.
  useEffect(() => {
    if (running) {
      const timer = setTimeout(onDone, 1500)
      return () => clearTimeout(timer)
    }
    const startedAt = Date.now()
    let timer = 0
    const stop = () => {
      clearInterval(timer)
      timer = 0
    }
    const tick = () => {
      if (!shizukuWatchActive({ visible: document.visibilityState === 'visible', running: false, startedAt, now: Date.now() })) return stop()
      onCheck()
    }
    const sync = () => {
      stop()
      if (shizukuWatchActive({ visible: document.visibilityState === 'visible', running: false, startedAt, now: Date.now() })) timer = window.setInterval(tick, SHIZUKU_WATCH_EVERY_MS)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', sync)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running])
  const sub = (ok: boolean | undefined, text: ReactNode) => (
    <li className={`setup-item ${ok ? 'ok' : 'bad'}`}>
      <span className={`setup-mark ${ok ? 'ok' : 'bad'}`} aria-label={ok ? t('common.done') : t('setup.shizuku.notYet')}>{ok ? <Icon n="check" /> : '·'}</span>
      <div className="setup-body">{text}</div>
    </li>
  )
  return (
    <div className="flow-card">
      <div className="flow-card-title">{t('setup.row.shizukuStart.title')}</div>
      <div className="setup-help">
        {t('setup.row.shizukuStart.help')}
      </div>
      <ul className="setup-list">
        {needsComputer ? (
          sub(
            running,
            running ? (
              <div className="setup-title">{t('setup.shizuku.running')}</div>
            ) : (
              <>
                <div className="setup-title">{t('setup.shizuku.fromComputerTitle')}</div>
                <div className="dim small">{t('setup.shizuku.fromComputerSub')}</div>
              </>
            )
          )
        ) : (
          <>
            {sub(
              n.devOptions,
              <>
                <div className="setup-title">{t('setup.shizuku.devOptionsTitle')}</div>
                <div className="dim small">
                  {renderRich(t('setup.shizuku.devOptionsSub'), {
                    buildNumber: <i>{t('setup.term.buildNumber')}</i>,
                    softwareInfo: <i>{t('setup.term.softwareInfo')}</i>,
                    osVersion: <i>{t('setup.term.osVersion')}</i>
                  })}
                </div>
              </>
            )}
            {sub(
              n.wirelessDebugging,
              <>
                <div className="setup-title">{t('setup.shizuku.wirelessTitle')}</div>
                <div className="dim small">
                  {renderRich(t('setup.shizuku.wirelessSub'), {
                    wireless: <i>{t('setup.term.wirelessDebugging')}</i>
                  })}
                </div>
              </>
            )}
            {sub(
              running,
              running ? (
                <div className="setup-title">{t('setup.shizuku.running')}</div>
              ) : (
                <>
                  <div className="setup-title">{t('setup.shizuku.pairTitle')}</div>
                  <div className="dim small">
                    {renderRich(t('setup.shizuku.pairSub'), {
                      pairing: <i>{t('setup.term.pairing')}</i>,
                      pairCode: <i>{t('setup.term.pairCode')}</i>,
                      start: <i>{t('setup.term.start')}</i>
                    })}
                  </div>
                </>
              )
            )}
          </>
        )}
      </ul>
      <div className="dim small">{t('setup.shizuku.rootedNote')}</div>
      <div className="setup-actions">
        {needsComputer ? (
          <>
            <button className="btn primary" onClick={() => { haptic(); openExternal(SHIZUKU_GUIDE) }}>{t('setup.shizuku.guideBtn')}</button>
            <button className="btn" onClick={() => { haptic(); setupFix('open-shizuku') }}>{t('setup.btn.openShizuku')}</button>
          </>
        ) : (
          <>
            {!n.devOptions ? (
              <button className="btn primary" onClick={() => { haptic(); setupFix('about-phone') }}>{t('setup.shizuku.aboutPhoneBtn')}</button>
            ) : (
              <button className="btn" onClick={() => { haptic(); setupFix('dev-options') }}>{t('setup.shizuku.devOptionsBtn')}</button>
            )}
            <button className={`btn${n.devOptions ? ' primary' : ''}`} onClick={() => { haptic(); setupFix('open-shizuku') }}>{t('setup.btn.openShizuku')}</button>
          </>
        )}
      </div>
      {/* Not a skip: a Shizuku started before this app's first launch isn't seen until the app restarts. The required
          Shizuku row (the plugin runs rish) still has to turn ✓ after the installer. */}
      <div className="setup-actions">
        <button className="btn" onClick={() => { haptic(); onDone() }}>{t('setup.shizuku.continueBtn')}</button>
      </div>
    </div>
  )
}

/** Epoch seconds, re-read every second while `on` (the installer is running) and the page is visible; stops after 3 h. */
function useInstallClock(on: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    if (!on) return
    let ticks = 0
    const tick = () => {
      if (document.visibilityState !== 'visible') return
      setNow(Math.floor(Date.now() / 1000))
      if (++ticks >= 10800) clearInterval(id)
    }
    const id = setInterval(tick, 1000)
    const vis = () => document.visibilityState === 'visible' && setNow(Math.floor(Date.now() / 1000))
    document.addEventListener('visibilitychange', vis)
    tick()
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [on])
  return now
}

const MARK_STEP = { ok: <Icon n="check" />, bad: <Icon n="close" />, run: '', todo: '·' } as const

/** Step 3: copy the installer command, run it in Termux, then its progress line by line. */
function InstallerStep({ progress, onCopied }: { progress: Progress | null; onCopied: () => void }) {
  const { t } = useLang()
  const lines = progress?.lines ?? []
  const now = useInstallClock(Boolean(progress?.times) && !progress?.done && !progress?.fail && !progress?.lost && lines.some(l => l.startsWith('STEP ')))
  const v = progressView(lines, progress?.times, now, Boolean(progress?.lost), progress?.heardAt)
  const started = lines.some(l => l.startsWith('STEP '))
  // "Already installed? Check": the one probe sent to Termux before it has accepted a command (e.g. the app was
  // reinstalled on a phone that has Hermes). Found → the flow moves on by itself (the hook gets the same answer).
  const checking = useRef(false)
  useEffect(
    () =>
      onSetupEvent(e => {
        if (e.kind !== 'probe' || !checking.current) return
        checking.current = false
        let raw: { result?: string; installed?: boolean; services?: boolean } = {}
        try {
          raw = JSON.parse(e.json)
        } catch {
          /* ignore */
        }
        if (raw.result !== 'ran') toast(tr('setup.installer.probeNotAllowed'), 'info', 7000)
        else if (!raw.installed && !raw.services) toast(tr('setup.installer.probeNotInstalled'), 'info', 5000)
      }),
    []
  )
  const check = () => {
    haptic()
    checking.current = true
    probeTermux(true)
  }
  const actions = (
    <div className="setup-actions">
      <button className="btn primary" onClick={() => { haptic(); copyBootstrap(); onCopied() }}>{t('setup.btn.copyCommand')}</button>
      <button className="btn" onClick={() => { haptic(); setupFix('open-termux') }}>{t('setup.btn.openTermux')}</button>
    </div>
  )
  const stepLabel = (id: string, fallback: string) => (id in INSTALL_STEP_KEY ? t(INSTALL_STEP_KEY[id]) : fallback)
  if (!started)
    return (
      <div className="flow-card">
        <div className="flow-card-title">{t('setup.installer.runTitle')}</div>
        <ol className="setup-help flow-steps">
          <li>
            {renderRich(t('setup.installer.step1'), {
              copy: <b>{t('setup.btn.copyCommand')}</b>,
              openTermux: <b>{t('setup.btn.openTermux')}</b>
            })}
          </li>
          <li>
            {renderRich(t('setup.installer.step2'), {
              paste: <b>{t('setup.term.paste')}</b>
            })}
          </li>
          <li>
            {renderRich(t('setup.installer.step3'), {
              allow: <b>{t('setup.btn.allow')}</b>,
              allowAllTime: <i>{t('setup.term.allowAllTime')}</i>
            })}
          </li>
        </ol>
        {actions}
        <div className="dim small flow-card-note">
          {progress?.lost
            ? t('setup.installer.lostBeforeStart')
            : progress?.active ? t('setup.installer.waitingStart') : t('setup.installer.takes15Min')}
        </div>
        {!progress?.active && canProbeNow() && (
          <button className="btn flow-check" onClick={check}>{t('setup.installer.alreadyInstalledBtn')}</button>
        )}
      </div>
    )
  const failStep = v.steps.find(s => s.id === v.fail)
  const failLabel = failStep ? stepLabel(failStep.id, failStep.label) : v.fail
  return (
    <div className="flow-card">
      <div className="flow-card-title">{v.fail ? t('setup.installer.stoppedTitle') : t('setup.installer.installingTitle')}</div>
      {v.hint && !v.fail && <div className="setup-help install-hint"><b>{v.hint}</b></div>}
      <ul className="install-steps">
        {v.steps.map(s => (
          <li key={s.id} className={`install-step ${s.state}`}>
            <span className="install-mark" aria-hidden="true">{s.state === 'run' ? <Spinner small /> : MARK_STEP[s.state]}</span> {stepLabel(s.id, s.label)}
            {s.secs != null && s.state !== 'todo' && <span className="install-time">{formatDuration(s.secs)}</span>}
          </li>
        ))}
      </ul>
      {v.total != null && <div className="dim small install-total">{v.done ? t('setup.installer.total') : t('setup.installer.soFar')} {formatDuration(v.total)}</div>}
      {v.android && <div className="dim small">{v.android}</div>}
      {v.todo.length > 0 && (
        <div className="setup-help">
          {t('setup.installer.stillTodo')}
          <ul className="install-todo">{v.todo.map((item, i) => <li key={i}>{item}</li>)}</ul>
        </div>
      )}
      {v.fail ? (
        <>
          <div className="setup-help">
            {renderRich(v.lost ? t('setup.installer.failLost') : t('setup.installer.failDetail'), {
              step: <b>{failLabel}</b>,
              report: <ReportLink />
            })}
          </div>
          {actions}
        </>
      ) : (
        <>
          <div className="dim small flow-card-note">{t('setup.installer.keepOpen')}</div>
          <div className="setup-actions">
            <button className="btn" onClick={() => { haptic(); setupFix('open-termux') }}>{t('setup.btn.openTermux')}</button>
          </div>
        </>
      )}
    </div>
  )
}

/** Once connected on a first run (neither flag set): work out what is missing and open the flow when something is.
 *  Nothing missing: remember it, so an established install is never checked (or interrupted) again. */
let flowChecked = false
export async function checkSetupFlow(): Promise<void> {
  const takeover = () => takenOver && getState().screen === 'welcome'
  if (flowChecked || flowDismissed || welcomeDone() || flowDone() || (getState().screen && !takeover())) return
  const [hasModel, r] = await Promise.all([modelConnected(), remote()])
  if (hasModel == null || getState().conn !== 'open') return // no answer: try again on the next connect
  flowChecked = true
  const steps = setupSteps(setupState(), 'open', r, hasModel)
  if (!shouldOpenFlow(steps, { welcomeDone: false, flowDone: false })) {
    markWelcomeDone()
    markFlowDone()
    // The app was reinstalled on a phone where Hermes already works (the flow only said "Checking…"): the start-up
    // takeover steps aside for the chat. Once it showed a missing step, it stays and ends at "All set".
    if (takeover() && !flowShowedStep) setState({ screen: null })
  } else if (!getState().screen) setState({ screen: 'welcome' })
}

const SEEN = 'hm.connectedOnce'

/** A fresh install (Hermes never answered, setup never finished): the setup flow is the first thing on screen, before
 *  any connection attempt, instead of the chat trying to reach a Hermes that isn't there. Called once before the first
 *  render. Returns whether it took over. */
let takenOver = false
export function openFirstRun(): boolean {
  let seen = false
  try {
    seen = localStorage.getItem(SEEN) === '1'
  } catch {
    /* private mode */
  }
  if (seen || welcomeDone() || flowDone()) return false
  takenOver = true
  firstRunShown = true
  setState({ screen: 'welcome' })
  return true
}

/** First run that can't reach Hermes: open the setup flow (at "Start Hermes") by itself once per launch, after a grace
 *  period. The timer is not restarted by the connection flapping between connecting and closed while it retries. */
let firstRunTimer = 0
export function watchFirstRun(conn: string, open: () => void): () => void {
  let seen = false
  try {
    seen = localStorage.getItem(SEEN) === '1'
    if (conn === 'open') localStorage.setItem(SEEN, '1')
  } catch {
    /* private mode */
  }
  if (conn === 'open') {
    clearTimeout(firstRunTimer)
    firstRunTimer = 0
  }
  if (seen || conn === 'open' || firstRunShown || firstRunTimer) return () => {}
  // Nothing to wait for when Termux isn't even there, or the installer is running: open the flow at once.
  const nat = setupState()
  const now = Boolean(nat && nat.canInstall !== undefined && (!nat.termux || setupProgress()?.active))
  firstRunTimer = window.setTimeout(() => {
    firstRunTimer = 0
    if (getState().conn !== 'open' && !getState().screen && !flowDismissed) {
      firstRunShown = true
      open()
    }
  }, now ? 0 : 15000)
  return () => {}
}
let firstRunShown = false
