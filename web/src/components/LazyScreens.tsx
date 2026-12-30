// Zero-flicker lazy loaders for full-screen routes and secondary sheets:
// - `hm-settings`: SettingsScreen, BotsScreen, QuickConnectorsSheet, WelcomeBody, UninstallResume
// - `hm-screens`: SkillsScreen, MemoryScreen, CronScreen, LibraryScreen, SearchScreen, ProjectSheet
// - `hm-setup`: SetupScreen, SetupFlow
// Every full-screen route renders a matching <ScreenShell title={...} /> frame immediately on frame 0
// while the ~4 ms local script injects so transitions start with zero blank flash.
import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import { isNative } from '../bridge'
import { useLang } from '../i18n'
import { runLazy } from '../lazy'
import { ensureLazyHost } from '../lazy-host'
import type { Project } from '../projects'
import type { setupSteps, shouldOpenFlow } from '../setupflow'
import { ScreenShell } from './Shell'

export interface SettingsBundle {
  SettingsScreen: ComponentType<{ onUse?: (text: string) => void }>
  BotsScreen: ComponentType
  QuickConnectorsSheet: ComponentType<{ profile: string; onClose: () => void }>
  WelcomeBody: ComponentType<{ onChange?: () => void; onFinish: () => void }>
  UninstallResume: ComponentType
}

export interface ScreensBundle {
  SkillsScreen: ComponentType<{ onUse: (text: string) => void; scope?: string; setScope?: (s: string) => void }>
  MemoryScreen: ComponentType
  CronScreen: ComponentType
  LibraryScreen: ComponentType<{ onUse: (text: string) => void }>
  SearchScreen: ComponentType
  ProjectSheet: ComponentType<{ project?: Project | null; onClose: () => void; onSaved?: () => void }>
}

export interface SetupBundle {
  SetupScreen: ComponentType
  SetupFlow: ComponentType
  setupSteps: typeof setupSteps
  shouldOpenFlow: typeof shouldOpenFlow
}

function makeLoader<T>(fetcher: () => Promise<T>) {
  let mod: T | null = null
  let pending: Promise<T> | null = null
  const subs = new Set<() => void>()
  const loadBundle = (): Promise<T> => {
    if (mod) return Promise.resolve(mod)
    if (!pending) {
      pending = fetcher().then(b => {
        mod = b
        subs.forEach(f => f())
        return b
      })
      pending.catch(() => {
        pending = null
      })
    }
    return pending
  }
  const load = (): Promise<void> => loadBundle().then(() => undefined)
  const useLoaded = (wanted = true): T | null => {
    const loaded = useSyncExternalStore(
      f => {
        subs.add(f)
        return () => subs.delete(f)
      },
      () => mod
    )
    useEffect(() => {
      if (wanted && !loaded) void load().catch(() => {})
    }, [wanted, loaded])
    return loaded
  }
  return { load, loadBundle, useLoaded }
}

const settingsLoader = makeLoader<SettingsBundle>(() => {
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') return import('../settings-entry').then(m => m.default)
  ensureLazyHost()
  return runLazy<SettingsBundle>('hm-settings', '__hmSettings')
})
const screensLoader = makeLoader<ScreensBundle>(() => {
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') return import('../screens-entry').then(m => m.default)
  ensureLazyHost()
  return runLazy<ScreensBundle>('hm-screens', '__hmScreens')
})
const setupLoader = makeLoader<SetupBundle>(() => {
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') return import('../setup-entry').then(m => m.default)
  ensureLazyHost()
  return runLazy<SetupBundle>('hm-setup', '__hmSetup')
})

export const loadSettingsUi = settingsLoader.load
export const loadScreensUi = screensLoader.load
export const loadSetupUi = setupLoader.load
export const loadSetupBundle = setupLoader.loadBundle

function ShellFallback({ title, className }: { title: string; className?: string }) {
  return (
    <ScreenShell title={title} className={className}>
      <div className="dim pad" />
    </ScreenShell>
  )
}

// ── hm-settings wrappers ─────────────────────────────────────

export function LazySettingsScreen(props: { onUse?: (text: string) => void }) {
  const { t } = useLang()
  const ui = settingsLoader.useLoaded()
  if (!ui) return <ShellFallback title={t('settings.title')} className="set-screen" />
  return <ui.SettingsScreen {...props} />
}

export function LazyBotsScreen() {
  const ui = settingsLoader.useLoaded()
  if (!ui) return <ShellFallback title="Bots" />
  return <ui.BotsScreen />
}

export function LazyQuickConnectorsSheet(props: { profile: string; onClose: () => void }) {
  const ui = settingsLoader.useLoaded()
  return ui ? <ui.QuickConnectorsSheet {...props} /> : null
}

export function LazyWelcomeBody(props: { onChange?: () => void; onFinish: () => void }) {
  const ui = settingsLoader.useLoaded()
  return ui ? <ui.WelcomeBody {...props} /> : null
}

function shouldResumeUninstall(): boolean {
  if (!isNative) return false
  try {
    const raw = (window as unknown as { HermesAndroid?: { uninstallState?: () => string } }).HermesAndroid?.uninstallState?.()
    if (!raw) return false
    return Boolean((JSON.parse(raw) as { removed?: boolean })?.removed)
  } catch {
    return false
  }
}

/** 0-cost boot check: only loads hm-settings when an interrupted uninstall actually needs to resume. */
export function LazyUninstallResume() {
  const [needed] = useState(shouldResumeUninstall)
  if (!needed) return null
  return <UninstallResumeInner />
}
function UninstallResumeInner() {
  const ui = settingsLoader.useLoaded()
  return ui ? <ui.UninstallResume /> : null
}

// ── hm-screens wrappers ──────────────────────────────────────

export function LazySkillsScreen(props: { onUse: (text: string) => void; scope?: string; setScope?: (s: string) => void }) {
  const { t } = useLang()
  const ui = screensLoader.useLoaded()
  if (!ui) return <ShellFallback title={t('hub.skills')} />
  return <ui.SkillsScreen {...props} />
}

export function LazyMemoryScreen() {
  const ui = screensLoader.useLoaded()
  if (!ui) return <ShellFallback title="Memory" />
  return <ui.MemoryScreen />
}

export function LazyCronScreen() {
  const ui = screensLoader.useLoaded()
  if (!ui) return <ShellFallback title="Scheduled" />
  return <ui.CronScreen />
}

export function LazyLibraryScreen(props: { onUse: (text: string) => void }) {
  const ui = screensLoader.useLoaded()
  if (!ui) return <ShellFallback title="Library" />
  return <ui.LibraryScreen {...props} />
}

export function LazySearchScreen() {
  const { t } = useLang()
  const ui = screensLoader.useLoaded()
  if (!ui) return <ShellFallback title={t('search.title')} className="search-screen" />
  return <ui.SearchScreen />
}

export function LazyProjectSheet(props: { project?: Project | null; onClose: () => void; onSaved?: () => void }) {
  const ui = screensLoader.useLoaded()
  return ui ? <ui.ProjectSheet {...props} /> : null
}

// ── hm-setup wrappers ────────────────────────────────────────

export function LazySetupScreen() {
  const { t } = useLang()
  const ui = setupLoader.useLoaded()
  if (!ui) return <ShellFallback title={t('settings.connection.setupCheck')} />
  return <ui.SetupScreen />
}

export function LazySetupFlow() {
  const { t } = useLang()
  const ui = setupLoader.useLoaded()
  if (!ui) return <ShellFallback title={t('setup.flow.title')} className="takeover" />
  return <ui.SetupFlow />
}
