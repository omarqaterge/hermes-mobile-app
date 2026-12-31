// The short value on the side panel's Scheduled row ("next 07:00"). It rides on `GET /api/cron/jobs`, read when the
// panel opens (and, while it is docked on a wide screen, when the app returns to the foreground), at most once a minute
// per bot, with no timer. A value that has not loaded or failed is left out and the row still works. The same jobs list
// gives the chat list the job names of scheduled runs (`useJobName`).
import { useMemo, useSyncExternalStore } from 'react'
import { api } from './api'
import { resolveLang, t, useLang } from './i18n'
import { getState, useStore } from './store'

export interface PanelValues {
  /** "next 07:00", "next Mon 09:00", "None yet" or "Paused". */
  scheduled?: string
}

export const PANEL_VALUES_TTL_MS = 60_000

interface Job {
  id?: unknown
  name?: unknown
  paused?: unknown
  enabled?: unknown
  state?: unknown
  next_run_at?: unknown
  next_run?: unknown
}

const PANEL_CACHE_KEY = (profile: string) => `hm.panelvalues.v1.${profile}`

interface ProfilePanelEntry {
  rawJobs: Job[] | { jobs?: Job[] } | undefined
  jobNames: Record<string, string>
  loadedAt: number
  token: number
}

const byProfile = new Map<string, ProfilePanelEntry>()
let ver = 0
const subs = new Set<() => void>()
const emit = () => {
  ver++
  subs.forEach(f => f())
}

function compactJobs(raw: Job[] | { jobs?: Job[] }): Job[] {
  const list = Array.isArray(raw) ? raw : raw.jobs ?? []
  return list.map(j => {
    const out: Job = {}
    if (j.id !== undefined) out.id = j.id
    if (j.name !== undefined) out.name = j.name
    if (j.paused !== undefined) out.paused = j.paused
    if (j.enabled !== undefined) out.enabled = j.enabled
    if (j.state !== undefined) out.state = j.state
    if (j.next_run_at !== undefined) out.next_run_at = j.next_run_at
    if (j.next_run !== undefined) out.next_run = j.next_run
    return out
  })
}

function readCachedJobs(profile: string): Job[] | undefined {
  try {
    const raw = localStorage.getItem(PANEL_CACHE_KEY(profile))
    if (!raw) return undefined
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as Job[]) : undefined
  } catch {
    return undefined
  }
}

function writeCachedJobs(profile: string, jobs: Job[]): void {
  try {
    localStorage.setItem(PANEL_CACHE_KEY(profile), JSON.stringify(jobs))
  } catch {
    /* ignore */
  }
}

function sameNames(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i]
    if (a[k] !== b[k]) return false
  }
  return true
}

function entryFor(profile: string): ProfilePanelEntry {
  let entry = byProfile.get(profile)
  if (entry) return entry
  const cached = readCachedJobs(profile)
  entry = {
    rawJobs: cached,
    jobNames: cached ? namesOf(cached) : {},
    loadedAt: 0,
    token: 0
  }
  byProfile.set(profile, entry)
  return entry
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "next 07:00" today, "next Mon 09:00" within the coming week, else "next 3 Dec 09:00". Localized for non-English locales. */
export function nextLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((startOf(d) - startOf(new Date(now))) / 86_400_000)
  const lang = resolveLang()
  if (days <= 0) return t('drawer.nextRun', { when: time })
  if (days < 7) {
    const day = lang === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] : d.toLocaleDateString(lang, { weekday: 'short' })
    return t('drawer.nextRun', { when: `${day} ${time}` })
  }
  const datePart =
    lang === 'en'
      ? `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`
      : d.toLocaleDateString(lang, { day: 'numeric', month: 'short' })
  return t('drawer.nextRun', { when: `${datePart} ${time}` })
}

const jobPaused = (j: Job) => Boolean(j.paused) || j.enabled === false || String(j.state || '').toLowerCase() === 'paused'
const toMs = (v: unknown) => (typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : Date.parse(String(v ?? '')))

/** The Scheduled row's value from the jobs list: the next run, "None yet" with no jobs, "Paused" when every job is
 *  paused; undefined (left out) when a job is active but the list gives no next time. */
export function scheduledValue(raw: Job[] | { jobs?: Job[] }, now = Date.now()): string | undefined {
  const list = Array.isArray(raw) ? raw : raw.jobs ?? []
  if (!list.length) return t('hub.noneYet')
  const active = list.filter(j => !jobPaused(j))
  if (!active.length) return t('drawer.paused')
  const next = active
    .map(j => toMs(j.next_run_at ?? j.next_run))
    .filter(n => Number.isFinite(n) && n > now)
    .sort((a, b) => a - b)[0]
  return next ? nextLabel(next, now) : undefined
}

/** Reads the values unless they are under a minute old for this bot. `force` ignores the age. */
export function refreshPanelValues(force = false): void {
  const profile = getState().profile
  const entry = entryFor(profile)
  if (!force && entry.loadedAt > 0 && Date.now() - entry.loadedAt < PANEL_VALUES_TTL_MS) return
  entry.loadedAt = Date.now()
  const mine = ++entry.token
  api<Job[] | { jobs?: Job[] }>('GET', '/api/cron/jobs').then(r => {
    if (mine !== entry.token || byProfile.get(profile) !== entry) return
    const prevScheduled = entry.rawJobs !== undefined ? scheduledValue(entry.rawJobs) : undefined
    const prevNames = entry.jobNames
    const compact = compactJobs(r)
    const nextNames = namesOf(compact)
    const nextScheduled = scheduledValue(compact)
    entry.rawJobs = compact
    entry.jobNames = nextNames
    writeCachedJobs(profile, compact)
    if (nextScheduled !== prevScheduled || !sameNames(prevNames, nextNames)) emit()
  }, () => {
    if (mine === entry.token && byProfile.get(profile) === entry) entry.loadedAt = 0
  })
}

/** Job id → name, from the jobs list. */
export function namesOf(raw: Job[] | { jobs?: Job[] }): Record<string, string> {
  const list = Array.isArray(raw) ? raw : raw.jobs ?? []
  const out: Record<string, string> = {}
  for (const j of list) {
    const name = typeof j.name === 'string' ? j.name.trim() : ''
    if (j.id != null && name) out[String(j.id)] = name
  }
  return out
}

/** The job a scheduled run's chat id names: Hermes calls a run's chat `cron_<job id>_<YYYYmmdd>_<HHMMSS>`; null for
 *  any other id (a newer Hermes's `local-…` ids name no job). */
export function cronJobId(id: string): string | null {
  const m = /^cron_(.+)_\d{8}_\d{6}$/.exec(id)
  return m ? m[1] : null
}

/** The name a scheduled run's row shows: its job's name from the jobs list when the run's id names the job, else the
 *  start of the run's title (Hermes titles a run "<job name> · Nov 17 09:00"), else "Scheduled". */
export function runName(run: { title?: string }, jobName?: string): string {
  if (jobName) return jobName
  const title = (run.title || '').trim()
  const cut = title.lastIndexOf(' · ')
  return cut > 0 ? title.slice(0, cut).trim() : t('drawer.scheduled')
}

function subscribe(f: () => void) {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}

export function usePanelValues(): PanelValues {
  const { locale, t } = useLang()
  const profile = useStore(s => s.profile)
  const v = useSyncExternalStore(subscribe, () => ver)
  return useMemo(() => {
    const raw = entryFor(profile).rawJobs
    return {
      scheduled: raw !== undefined ? scheduledValue(raw) : undefined
    }
  }, [v, locale, t, profile])
}

/** The name of a scheduled job, once the jobs list has been read (the panel reads it when it opens). */
export function useJobName(jobId: string | null): string | undefined {
  const profile = useStore(s => s.profile)
  return useSyncExternalStore(subscribe, () => (jobId ? entryFor(profile).jobNames[jobId] : undefined))
}

/** For tests. */
export function resetPanelValues(): void {
  byProfile.clear()
  emit()
}
