// Provider quota & account usage loading bars (accessible, CSS-variable themed, zero polling timers).
import { useCallback, useEffect, useRef, useState } from 'react'
import { haptic } from '../bridge'
import { t as tr, useLang } from '../i18n'
import {
  accountStatusText,
  cachedProviderUsage,
  clampPercent,
  fetchProviderUsage,
  formatPercent,
  formatResetTime,
  localizeQuotaPlan,
  localizeUsageDetail,
  localizeWindowLabel,
  usageLevel,
  type AccountUsageEntry,
  type ProviderUsageEntry,
  type ProviderUsageResponse,
  type UsageWindow
} from '../provider-usage'

/** Load provider usage on mount (using short client cache) with manual Refresh. Never polls on a timer. */
export function useProviderUsage(
  profile: string,
  opts: { provider?: string; enabled?: boolean } = {}
): {
  data: ProviderUsageResponse | null
  loading: boolean
  refreshing: boolean
  error: string
  refresh: () => void
} {
  const enabled = opts.enabled !== false
  const provider = opts.provider
  const [data, setData] = useState<ProviderUsageResponse | null>(() =>
    enabled ? cachedProviderUsage(profile, provider) : null
  )
  const [loading, setLoading] = useState(() => enabled && !cachedProviderUsage(profile, provider))
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)

  const run = useCallback(
    (force: boolean) => {
      if (!enabled) return
      const id = ++seq.current
      if (force) setRefreshing(true)
      else setLoading(prev => prev || !cachedProviderUsage(profile, provider))
      setError('')
      fetchProviderUsage(profile, { provider, refresh: force })
        .then(res => {
          if (seq.current !== id) return
          setData(res)
          setError('')
        })
        .catch(() => {
          if (seq.current !== id) return
          setError(tr('usage.loadError'))
        })
        .finally(() => {
          if (seq.current !== id) return
          setLoading(false)
          setRefreshing(false)
        })
    },
    [profile, provider, enabled]
  )

  useEffect(() => {
    if (!enabled) {
      setData(null)
      setLoading(false)
      setRefreshing(false)
      setError('')
      return
    }
    const cached = cachedProviderUsage(profile, provider)
    if (cached) {
      setData(cached)
      setLoading(false)
      setError('')
      return
    }
    setData(null)
    setLoading(true)
    run(false)
    return () => {
      seq.current++
    }
  }, [profile, provider, enabled, run])

  const refresh = useCallback(() => {
    haptic()
    run(true)
  }, [run])

  return { data, loading, refreshing, error, refresh }
}

/** One accessible quota loading bar with label, percent used, reset countdown, and optional detail. */
export function UsageBar({
  window: w,
  compact = false,
  nowMs
}: {
  window: UsageWindow
  compact?: boolean
  nowMs?: number
}) {
  useLang()
  const pct = clampPercent(w.used_percent)
  const level = usageLevel(pct)
  const label = localizeWindowLabel(w.label)
  const pctText = formatPercent(pct)
  const resetText = formatResetTime(w.reset_at, nowMs)
  const detailText = localizeUsageDetail(w.detail)
  const ariaLabel = `${label}: ${pctText}${resetText ? `, ${resetText}` : ''}`
  return (
    <div className={`usage-window${compact ? ' compact' : ''}`}>
      <div className="usage-window-head">
        <span className="usage-window-label">{label}</span>
        <span className={`usage-window-pct ${level}`}>{pctText}</span>
      </div>
      <div
        className="usage-bar-track"
        role="progressbar"
        aria-valuenow={pct != null ? Math.round(pct) : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ariaLabel}
      >
        <div className={`usage-bar-fill ${level}`} style={{ width: `${pct ?? 0}%` }} />
      </div>
      {(resetText || (!compact && detailText)) && (
        <div className="usage-window-meta">
          {resetText && <span>{resetText}</span>}
          {!compact && detailText && <span>{detailText}</span>}
        </div>
      )}
    </div>
  )
}

/** Subtle shimmer placeholder while provider usage is loading. */
export function UsageSkeleton({ compact = false }: { compact?: boolean }) {
  const { t } = useLang()
  return (
    <div className={`usage-skeleton${compact ? ' compact' : ''}`} role="status" aria-label={t('usage.loadingAria')}>
      <div className="usage-skel-row">
        <span className="usage-skel-label" />
        <span className="usage-skel-pct" />
      </div>
      <div className="usage-skel-bar" />
      {!compact && (
        <>
          <div className="usage-skel-row">
            <span className="usage-skel-label short" />
            <span className="usage-skel-pct" />
          </div>
          <div className="usage-skel-bar" />
        </>
      )}
    </div>
  )
}

/** Card displaying one provider's quota windows, plan badge, details, and optional Refresh button. */
export function ProviderUsageCard({
  entry,
  loading = false,
  refreshing = false,
  error = '',
  compact = false,
  showHeader = true,
  onRefresh,
  emptyText
}: {
  entry: ProviderUsageEntry | null
  loading?: boolean
  refreshing?: boolean
  error?: string
  compact?: boolean
  showHeader?: boolean
  onRefresh?: () => void
  emptyText?: string
}) {
  const { t } = useLang()
  if (loading && !entry) {
    return (
      <div className={`usage-card${compact ? ' compact' : ''}`}>
        <UsageSkeleton compact={compact} />
      </div>
    )
  }

  if (error && !entry) {
    return (
      <div className={`usage-card${compact ? ' compact' : ''}`}>
        <div className="usage-empty">
          <span className="dim small">{error}</span>
          {onRefresh && (
            <button className="usage-refresh-btn" onClick={onRefresh} disabled={refreshing}>
              {t('common.refresh')}
            </button>
          )}
        </div>
      </div>
    )
  }

  if (!entry) {
    if (!emptyText) return null
    return (
      <div className={`usage-card${compact ? ' compact' : ''}`}>
        <div className="usage-empty">
          <span className="dim small">{emptyText}</span>
          {onRefresh && (
            <button className="usage-refresh-btn" onClick={onRefresh} disabled={refreshing}>
              {refreshing ? t('common.refreshing') : t('common.refresh')}
            </button>
          )}
        </div>
      </div>
    )
  }

  const windows = compact ? entry.windows.slice(0, 2) : entry.windows
  const details = compact ? (windows.length ? [] : entry.details.slice(0, 1)) : entry.details
  const planText = localizeQuotaPlan(entry.plan)

  return (
    <div className={`usage-card${compact ? ' compact' : ''}`} data-provider-usage={entry.provider}>
      {showHeader && (
        <div className="usage-card-head">
          <div className="usage-card-title">
            <span className="usage-provider-name">{entry.label}</span>
            {planText && <span className="usage-plan">{planText}</span>}
          </div>
          {onRefresh && (
            <button
              className="usage-refresh-btn"
              aria-label={t('usage.refreshAria')}
              onClick={onRefresh}
              disabled={refreshing}
            >
              {refreshing ? t('common.refreshing') : t('common.refresh')}
            </button>
          )}
        </div>
      )}
      {refreshing && <div className="usage-refresh-strip" aria-hidden="true" />}
      {entry.available ? (
        <>
          {windows.length > 0 && (
            <div className="usage-windows">
              {windows.map(w => (
                <UsageBar key={w.label} window={w} compact={compact} />
              ))}
            </div>
          )}
          {details.length > 0 && (
            <div className="usage-details">
              {details.map((line, i) => (
                <div key={i} className="dim small">
                  {localizeUsageDetail(line)}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="dim small usage-unavailable">
          {entry.unavailable_reason || emptyText || t('usage.unavailable')}
        </div>
      )}
    </div>
  )
}

/** Compact inline bars rendered under a connected provider row in Settings -> Model providers. */
export function InlineProviderUsage({ entry }: { entry: ProviderUsageEntry }) {
  useLang()
  if (!entry.available || (!entry.windows.length && !entry.details.length)) return null
  const windows = entry.windows.slice(0, 2)
  const planText = localizeQuotaPlan(entry.plan)
  return (
    <div className="usage-inline" data-provider-inline={entry.provider}>
      {planText && <span className="usage-plan">{planText}</span>}
      {windows.length > 0 ? (
        <div className="usage-inline-bars">
          {windows.map(w => (
            <UsageBar key={w.label} window={w} compact />
          ))}
        </div>
      ) : (
        <div className="dim small">{localizeUsageDetail(entry.details[0])}</div>
      )}
    </div>
  )
}

/** Per-account quota breakdown for credential pools inside ProviderSheet / KeyPoolSection. */
export function AccountUsageBars({ account }: { account: AccountUsageEntry }) {
  useLang()
  const planText = localizeQuotaPlan(account.plan)
  return (
    <div className="usage-account" data-account-usage={account.id}>
      {planText && <span className="usage-plan">{planText}</span>}
      {account.available && account.windows.length > 0 ? (
        <div className="usage-windows">
          {account.windows.map(w => (
            <UsageBar key={w.label} window={w} compact />
          ))}
        </div>
      ) : account.available && account.details.length > 0 ? (
        <div className="usage-details">
          {account.details.map((line, i) => (
            <div key={i} className="dim small">
              {localizeUsageDetail(line)}
            </div>
          ))}
        </div>
      ) : account.unavailable_reason ? (
        <div className="dim small usage-unavailable">{account.unavailable_reason}</div>
      ) : null}
      {account.available && account.windows.length > 0 && account.details.length > 0 && (
        <div className="usage-details">
          {account.details.map((line, i) => (
            <div key={i} className="dim small">
              {localizeUsageDetail(line)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Standalone list of all pooled accounts when a provider has multi-account usage outside KeyPoolSection. */
export function AccountUsageList({ accounts }: { accounts: AccountUsageEntry[] }) {
  useLang()
  if (!accounts.length) return null
  return (
    <div className="usage-accounts-list">
      {accounts.map(a => (
        <div key={a.id} className="usage-account-card">
          <div className="usage-account-head">
            <span className="usage-account-label">{a.label}</span>
            <span className={`pool-badge ${a.status === 'dead' ? 'dead' : a.status === 'exhausted' ? 'cooling' : 'on'}`}>
              {accountStatusText(a.status)}
            </span>
          </div>
          <AccountUsageBars account={a} />
        </div>
      ))}
    </div>
  )
}
