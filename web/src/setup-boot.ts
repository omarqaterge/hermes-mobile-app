// Boot-time setup state and probes extracted from Setup.tsx / Connect.tsx so main.tsx, App.tsx,
// model-ready.ts, and StatsCard.tsx never pull the 65 KB Setup UI into the initial bundle.
import { api } from './api'
import { setupProgress, setupState } from './bridge'
import { rpc } from './gateway'
import { loadSetupBundle } from './components/LazyScreens'
import type { PhoneAccess, Remote } from './setupflow'
import { getState, setState } from './store'

const WELCOME_DONE = 'hm.welcomeDone'
export const welcomeDone = (): boolean => {
  try {
    return localStorage.getItem(WELCOME_DONE) === '1'
  } catch {
    return false
  }
}
export const markWelcomeDone = (): void => {
  try {
    localStorage.setItem(WELCOME_DONE, '1')
  } catch {
    /* private mode */
  }
}

const FLOW_DONE = 'hm.setupFlowDone'
export const flowDone = (): boolean => {
  try {
    return localStorage.getItem(FLOW_DONE) === '1'
  } catch {
    return false
  }
}
export const markFlowDone = (): void => {
  try {
    localStorage.setItem(FLOW_DONE, '1')
  } catch {
    /* private mode */
  }
}

/** "Not now" on a required step: don't open it again until the app is restarted. */
let flowDismissed = false
export const isFlowDismissed = (): boolean => flowDismissed
export const setFlowDismissed = (v: boolean): void => {
  flowDismissed = v
}

/** The flow showed a step before Hermes answered (Start Hermes, the installer…): the start-up takeover then stays when
 *  Hermes connects, and ends at "All set" instead of vanishing. */
let flowShowedStep = false
export const didFlowShowStep = (): boolean => flowShowedStep
export const markFlowShowedStep = (): void => {
  flowShowedStep = true
}

export async function remoteSetup(): Promise<Remote> {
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

const SEEN = 'hm.connectedOnce'
let takenOver = false
let flowChecked = false
let firstRunTimer = 0
let firstRunShown = false

/** Once connected on a first run (neither flag set): work out what is missing and open the flow when something is.
 *  Nothing missing: remember it, so an established install is never checked (or interrupted) again. */
export async function checkSetupFlow(): Promise<void> {
  const takeover = () => takenOver && getState().screen === 'welcome'
  if (flowChecked || flowDismissed || welcomeDone() || flowDone() || (getState().screen && !takeover())) return
  const [hasModel, r, setup] = await Promise.all([modelConnected(), remoteSetup(), loadSetupBundle().catch(() => null)])
  if (hasModel == null || !setup || getState().conn !== 'open') return // no answer: try again on the next connect
  flowChecked = true
  const steps = setup.setupSteps(setupState(), 'open', r, hasModel)
  if (!setup.shouldOpenFlow(steps, { welcomeDone: false, flowDone: false })) {
    markWelcomeDone()
    markFlowDone()
    // The app was reinstalled on a phone where Hermes already works (the flow only said "Checking…"): the start-up
    // takeover steps aside for the chat. Once it showed a missing step, it stays and ends at "All set".
    if (takeover() && !flowShowedStep) setState({ screen: null })
  } else if (!getState().screen) setState({ screen: 'welcome' })
}

/** A fresh install (Hermes never answered, setup never finished): the setup flow is the first thing on screen, before
 *  any connection attempt, instead of the chat trying to reach a Hermes that isn't there. Called once before the first
 *  render. Returns whether it took over. */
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
