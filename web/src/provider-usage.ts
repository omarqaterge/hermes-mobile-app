// On-demand provider quota and account usage client (GET /api/plugins/hermes-mobile/provider-usage).
// In-memory TTL cache with request deduplication; zero polling timers (fetched only when a view opens or on Refresh).
import { api, qs } from './api'
import { resolveLang, t } from './i18n'

export interface UsageWindow {
  label: string
  used_percent: number | null
  reset_at: string | null
  detail: string | null
}

export interface AccountUsageEntry {
  id: string
  label: string
  auth_type: 'oauth' | 'api_key' | string
  status: 'ok' | 'exhausted' | 'dead' | string
  request_count: number
  plan: string | null
  available: boolean
  fetched_at: string
  windows: UsageWindow[]
  details: string[]
  unavailable_reason: string | null
}

export interface ProviderUsageEntry {
  provider: string
  label: string
  plan: string | null
  available: boolean
  fetched_at: string
  windows: UsageWindow[]
  details: string[]
  unavailable_reason: string | null
  accounts?: AccountUsageEntry[]
}

export interface ProviderUsageResponse {
  fetched_at: string
  cached: boolean
  providers: ProviderUsageEntry[]
}

export type UsageLevel = 'normal' | 'warn' | 'critical'

export const CLIENT_CACHE_TTL_MS = 45_000
const MAX_CLIENT_CACHE = 32

interface CacheRecord {
  at: number
  data: ProviderUsageResponse
}

const cache = new Map<string, CacheRecord>()
const inflight = new Map<string, Promise<ProviderUsageResponse>>()

const normSlug = (slug?: string | null) =>
  String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/^custom:/, '')

const cacheKey = (profile: string, provider?: string) => `${profile || 'default'}::${normSlug(provider)}`

function storeCache(key: string, data: ProviderUsageResponse, now: number): void {
  cache.delete(key)
  cache.set(key, { at: now, data })
  while (cache.size > MAX_CLIENT_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

/** Clear client-side usage cache (used on credential changes and in unit tests). */
export function clearProviderUsageCache(): void {
  cache.clear()
  inflight.clear()
}

/** Return fresh cached usage response if within CLIENT_CACHE_TTL_MS, else null. */
export function cachedProviderUsage(profile: string, provider?: string, now = Date.now()): ProviderUsageResponse | null {
  const key = cacheKey(profile, provider)
  const hit = cache.get(key)
  if (hit && now - hit.at < CLIENT_CACHE_TTL_MS) return hit.data
  if (hit) cache.delete(key)

  // If a full profile fetch is fresh, slice out the requested provider without a new request.
  const want = normSlug(provider)
  if (want) {
    const allHit = cache.get(cacheKey(profile))
    if (allHit && now - allHit.at < CLIENT_CACHE_TTL_MS) {
      const matched = allHit.data.providers.find(p => normSlug(p.provider) === want)
      if (matched) {
        return { fetched_at: allHit.data.fetched_at, cached: true, providers: [matched] }
      }
    }
  }
  return null
}

/** Fetch normalized provider usage on demand. Deduplicates concurrent identical requests. */
export function fetchProviderUsage(
  profile: string,
  opts: { provider?: string; refresh?: boolean } = {}
): Promise<ProviderUsageResponse> {
  const prov = normSlug(opts.provider)
  const key = cacheKey(profile, prov || undefined)
  if (!opts.refresh) {
    const cached = cachedProviderUsage(profile, prov || undefined)
    if (cached) return Promise.resolve(cached)
  }

  const reqKey = `${key}:${opts.refresh ? '1' : '0'}`
  const existing = inflight.get(reqKey)
  if (existing) return existing

  const query = qs({
    profile: profile || 'default',
    ...(prov ? { provider: prov } : {}),
    ...(opts.refresh ? { refresh: 1 } : {})
  })
  const req = api<ProviderUsageResponse>('GET', `/api/plugins/hermes-mobile/provider-usage?${query}`, undefined, { profile: false })
    .then(res => {
      const normalized: ProviderUsageResponse = {
        fetched_at: typeof res?.fetched_at === 'string' ? res.fetched_at : new Date().toISOString(),
        cached: Boolean(res?.cached),
        providers: Array.isArray(res?.providers) ? res.providers : []
      }
      const now = Date.now()
      storeCache(key, normalized, now)
      if (!prov) {
        for (const p of normalized.providers) {
          const pSlug = normSlug(p.provider)
          if (pSlug) {
            storeCache(cacheKey(profile, pSlug), { fetched_at: normalized.fetched_at, cached: normalized.cached, providers: [p] }, now)
          }
        }
      }
      return normalized
    })
    .finally(() => {
      inflight.delete(reqKey)
    })

  inflight.set(reqKey, req)
  return req
}

/** Clamp a percentage into [0, 100], or null for missing / non-finite values. */
export function clampPercent(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, value))
}

/** Semantic severity level for a quota percentage: normal < 75, warn 75..89, critical >= 90. */
export function usageLevel(value: number | null | undefined): UsageLevel {
  const pct = clampPercent(value)
  if (pct == null) return 'normal'
  if (pct >= 90) return 'critical'
  if (pct >= 75) return 'warn'
  return 'normal'
}

/** Human-readable percentage label (e.g. "42% used"). */
export function formatPercent(value: number | null | undefined): string {
  const pct = clampPercent(value)
  if (pct == null) return t('usage.unavailableShort')
  return t('context.usedPct', { pct: Math.round(pct) })
}

/** Human-readable reset countdown (e.g. "Resets in 2h 14m", "Resets soon", or "Resets Dec 13" when >= 24h). */
export function formatResetTime(iso: string | null | undefined, nowMs = Date.now()): string | null {
  if (!iso || typeof iso !== 'string') return null
  const target = Date.parse(iso)
  if (!Number.isFinite(target)) return null
  const diffMs = target - nowMs
  if (diffMs <= 60_000) return t('usage.resetsSoon')
  const totalMins = Math.floor(diffMs / 60_000)
  if (totalMins < 60) return t('usage.resetsInMin', { m: totalMins })
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours < 24) return mins > 0 ? t('usage.resetsInHourMin', { h: hours, m: mins }) : t('usage.resetsInHour', { h: hours })
  const dateStr = new Date(target).toLocaleDateString(resolveLang(), { month: 'short', day: 'numeric' })
  return t('usage.resetsDate', { date: dateStr })
}

/** Translate well-known backend plan badges (e.g. "Free") while keeping unknown/custom labels verbatim. */
export function localizeQuotaPlan(plan: string | null | undefined): string | null {
  if (!plan) return null
  if (plan.trim().toLowerCase() === 'free') return t('usage.planFree')
  return plan
}

/** Translate well-known backend quota window labels ("Session", "5h session", "Weekly", "Account balance"). */
export function localizeWindowLabel(label: string): string {
  const low = label.trim().toLowerCase()
  if (low === 'session') return t('usage.windowSession')
  if (low === '5h session' || low === '5-hour session') return t('usage.window5hSession')
  if (low === 'weekly') return t('usage.windowWeekly')
  if (low === 'account balance') return t('usage.windowAccountBalance')
  return label
}

/** Translate well-known backend quota detail messages (e.g. "Balance exhausted"). */
export function localizeUsageDetail(detail: string | null | undefined): string | null {
  if (!detail) return null
  if (detail.trim().toLowerCase() === 'balance exhausted') return t('usage.balanceExhausted')
  return detail
}

/** Find the matching provider usage entry for one or more Hermes provider slugs. */
export function findProviderUsage(
  providers: ProviderUsageEntry[] | null | undefined,
  slugs: string | string[] | null | undefined
): ProviderUsageEntry | null {
  if (!providers?.length || !slugs) return null
  const list = Array.isArray(slugs) ? slugs : [slugs]
  const want = new Set(list.map(normSlug).filter(Boolean))
  if (!want.size) return null
  return providers.find(p => want.has(normSlug(p.provider))) || null
}

/** Find per-account usage matching a credential pool entry (by id, then label fallback). */
export function findAccountUsage(
  providerUsage: ProviderUsageEntry | null | undefined,
  entry: { id?: string; label?: string }
): AccountUsageEntry | null {
  const accounts = providerUsage?.accounts
  if (!accounts?.length) return null
  if (entry.id) {
    const byId = accounts.find(a => a.id === entry.id)
    if (byId) return byId
  }
  if (entry.label) {
    const byLabel = accounts.find(a => a.label === entry.label)
    if (byLabel) return byLabel
  }
  return null
}

/** Readable status label for a pooled account entry. */
export function accountStatusText(status: string | null | undefined): string {
  if (status === 'exhausted') return t('usage.statusCooling')
  if (status === 'dead') return t('usage.statusDead')
  return t('usage.statusActive')
}
