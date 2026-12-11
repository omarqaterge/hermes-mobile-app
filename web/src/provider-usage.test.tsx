// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import {
  CLIENT_CACHE_TTL_MS,
  accountStatusText,
  cachedProviderUsage,
  clampPercent,
  clearProviderUsageCache,
  fetchProviderUsage,
  findAccountUsage,
  findProviderUsage,
  formatPercent,
  formatResetTime,
  usageLevel,
  type AccountUsageEntry,
  type ProviderUsageEntry
} from './provider-usage'
import {
  AccountUsageList,
  InlineProviderUsage,
  ModelQuotaPreview,
  ProviderUsageCard,
  UsageBar,
  UsageSkeleton
} from './components/ProviderUsage'
import { searchSettings } from './settings-search'

function render(node: React.ReactNode): { el: HTMLDivElement; unmount: () => void } {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  act(() => {
    root.render(node)
  })
  return {
    el,
    unmount: () => {
      act(() => root.unmount())
      el.remove()
    }
  }
}

const SAMPLE_ENTRY: ProviderUsageEntry = {
  provider: 'openai-codex',
  label: 'ChatGPT',
  plan: 'Plus',
  available: true,
  fetched_at: '2026-12-06T19:00:00Z',
  windows: [
    { label: '5h session', used_percent: 42.4, reset_at: '2026-12-06T22:15:00Z', detail: null },
    { label: '7-day weekly', used_percent: 82.0, reset_at: '2026-12-13T00:00:00Z', detail: null },
    { label: 'Burst', used_percent: 94.0, reset_at: null, detail: 'Near cap' }
  ],
  details: ['Credits balance: $12.50'],
  unavailable_reason: null
}

afterEach(() => {
  clearProviderUsageCache()
  vi.restoreAllMocks()
})

describe('provider-usage helpers', () => {
  it('uses a 60 s client cache TTL', () => {
    expect(CLIENT_CACHE_TTL_MS).toBe(60_000)
  })

  it('clamps percentages and guards non-finite values', () => {
    expect(clampPercent(-5)).toBe(0)
    expect(clampPercent(150)).toBe(100)
    expect(clampPercent(42.5)).toBe(42.5)
    expect(clampPercent(Number.NaN)).toBeNull()
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBeNull()
    expect(clampPercent(null)).toBeNull()
  })

  it('computes severity levels at 75% and 90%', () => {
    expect(usageLevel(0)).toBe('normal')
    expect(usageLevel(74.9)).toBe('normal')
    expect(usageLevel(75)).toBe('warn')
    expect(usageLevel(89.9)).toBe('warn')
    expect(usageLevel(90)).toBe('critical')
    expect(usageLevel(100)).toBe('critical')
    expect(usageLevel(null)).toBe('normal')
  })

  it('formats percentages and reset countdowns cleanly', () => {
    expect(formatPercent(42.4)).toBe('42% used')
    expect(formatPercent(null)).toBe('Unavailable')

    const now = Date.parse('2026-12-06T19:00:00Z')
    expect(formatResetTime('2026-12-06T18:55:00Z', now)).toBe('Resets soon')
    expect(formatResetTime('2026-12-06T19:00:30Z', now)).toBe('Resets soon')
    expect(formatResetTime('2026-12-06T19:45:00Z', now)).toBe('Resets in 45m')
    expect(formatResetTime('2026-12-06T21:14:00Z', now)).toBe('Resets in 2h 14m')
    expect(formatResetTime('2026-12-06T22:00:00Z', now)).toBe('Resets in 3h')
    const far = formatResetTime('2026-12-13T00:00:00Z', now)
    expect(far).toMatch(/^Resets /)
    expect(far).not.toContain('in ')
    expect(formatResetTime('not-a-date', now)).toBeNull()
    expect(formatResetTime(null, now)).toBeNull()
  })

  it('matches providers and pooled accounts across slug aliases', () => {
    expect(findProviderUsage([SAMPLE_ENTRY], ['openai-api', 'openai-codex'])?.provider).toBe('openai-codex')
    expect(findProviderUsage([SAMPLE_ENTRY], 'custom:openai-codex')?.provider).toBe('openai-codex')
    expect(findProviderUsage([SAMPLE_ENTRY], 'deepseek')).toBeNull()

    const withAccts: ProviderUsageEntry = {
      ...SAMPLE_ENTRY,
      accounts: [
        {
          id: 'a1',
          label: 'Account 1',
          auth_type: 'oauth',
          status: 'ok',
          request_count: 5,
          plan: 'Plus',
          available: true,
          fetched_at: '2026-12-06T19:00:00Z',
          windows: [{ label: '5h session', used_percent: 20, reset_at: null, detail: null }],
          details: [],
          unavailable_reason: null
        }
      ]
    }
    expect(findAccountUsage(withAccts, { id: 'a1' })?.label).toBe('Account 1')
    expect(findAccountUsage(withAccts, { label: 'Account 1' })?.id).toBe('a1')
    expect(findAccountUsage(withAccts, { id: 'missing' })).toBeNull()
    expect(accountStatusText('ok')).toBe('Active')
    expect(accountStatusText('exhausted')).toBe('Cooling down')
    expect(accountStatusText('dead')).toBe('Stopped working')
  })

  it('caches fetches in memory, slices full fetches, and bypasses on refresh', async () => {
    const mockFetch = vi.fn(async (url: string) => ({
      status: 200,
      text: async () =>
        JSON.stringify({
          fetched_at: '2026-12-06T19:00:00Z',
          cached: !url.includes('refresh=1'),
          providers: [SAMPLE_ENTRY]
        })
    }))
    vi.stubGlobal('fetch', mockFetch)

    const r1 = await fetchProviderUsage('default')
    expect(r1.providers).toHaveLength(1)
    expect(mockFetch).toHaveBeenCalledTimes(1)

    // Second call hits cache without another fetch
    const r2 = await fetchProviderUsage('default')
    expect(r2.providers[0].provider).toBe('openai-codex')
    expect(mockFetch).toHaveBeenCalledTimes(1)

    // Single-provider lookup slices from full profile cache
    const sliced = cachedProviderUsage('default', 'openai-codex')
    expect(sliced?.providers[0].provider).toBe('openai-codex')

    // refresh: true sends refresh=1 and bypasses cache
    await fetchProviderUsage('default', { provider: 'openai-codex', refresh: true })
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch.mock.calls[1][0]).toContain('provider=openai-codex')
    expect(mockFetch.mock.calls[1][0]).toContain('refresh=1')
  })

  it('indexes quota, usage, and limits in Settings search pointing to Models', () => {
    for (const q of ['quota', 'usage', 'limits']) {
      const hits = searchSettings(q)
      expect(hits.some(h => h.page === 'models')).toBe(true)
    }
  })
})

describe('ProviderUsage components', () => {
  it('renders UsageBar with progressbar ARIA attributes, scaleX fill, and severity classes', () => {
    const now = Date.parse('2026-12-06T19:00:00Z')
    const { el, unmount } = render(
      <>
        <UsageBar window={SAMPLE_ENTRY.windows[0]} nowMs={now} />
        <UsageBar window={SAMPLE_ENTRY.windows[1]} nowMs={now} />
        <UsageBar window={SAMPLE_ENTRY.windows[2]} nowMs={now} />
      </>
    )
    const bars = el.querySelectorAll('[role="progressbar"]')
    expect(bars).toHaveLength(3)
    expect(bars[0].getAttribute('aria-valuenow')).toBe('42')
    expect(bars[0].getAttribute('aria-valuemin')).toBe('0')
    expect(bars[0].getAttribute('aria-valuemax')).toBe('100')
    expect(bars[0].getAttribute('aria-label')).toContain('5h session: 42% used')
    const fill0 = bars[0].querySelector('.usage-bar-fill') as HTMLElement | null
    expect(fill0?.className).toContain('normal')
    expect(fill0?.style.transform).toBe('scaleX(0.424)')
    expect(fill0?.style.width).toBe('')
    expect(bars[1].querySelector('.usage-bar-fill')?.className).toContain('warn')
    expect(bars[2].querySelector('.usage-bar-fill')?.className).toContain('critical')
    expect(el.textContent).toContain('Resets in 3h 15m')
    unmount()
  })

  it('renders ModelQuotaPreview compact single-line bar and hides when unavailable', () => {
    const shown = render(<ModelQuotaPreview entry={SAMPLE_ENTRY} />)
    expect(shown.el.querySelector('.usage-preview')).not.toBeNull()
    expect(shown.el.querySelectorAll('[role="progressbar"]')).toHaveLength(1)
    expect(shown.el.textContent).toContain('ChatGPT')
    expect(shown.el.textContent).toContain('Plus')
    expect(shown.el.textContent).toContain('42% used')
    shown.unmount()

    const hidden = render(
      <ModelQuotaPreview
        entry={{ ...SAMPLE_ENTRY, available: false, windows: [], details: [] }}
      />
    )
    expect(hidden.el.innerHTML).toBe('')
    hidden.unmount()
  })

  it('renders loading skeleton, unavailable state, compact inline bars, and multi-account list', () => {
    const skel = render(<UsageSkeleton />)
    expect(skel.el.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading account quota')
    skel.unmount()

    const unavail = render(
      <ProviderUsageCard
        entry={{
          ...SAMPLE_ENTRY,
          available: false,
          windows: [],
          details: [],
          unavailable_reason: 'Only available for OAuth accounts.'
        }}
      />
    )
    expect(unavail.el.textContent).toContain('Only available for OAuth accounts.')
    expect(unavail.el.querySelectorAll('[role="progressbar"]')).toHaveLength(0)
    unavail.unmount()

    const inline = render(<InlineProviderUsage entry={SAMPLE_ENTRY} />)
    // Compact inline limits to 2 windows
    expect(inline.el.querySelectorAll('[role="progressbar"]')).toHaveLength(2)
    expect(inline.el.textContent).toContain('Plus')
    inline.unmount()

    const accounts: AccountUsageEntry[] = [
      {
        id: 'acct-1',
        label: 'Account 1',
        auth_type: 'oauth',
        status: 'ok',
        request_count: 10,
        plan: 'Max',
        available: true,
        fetched_at: '2026-12-06T19:00:00Z',
        windows: [{ label: 'Current session', used_percent: 30, reset_at: null, detail: null }],
        details: ['Extra usage: 1.00 / 20.00 USD'],
        unavailable_reason: null
      },
      {
        id: 'acct-2',
        label: 'Account 2',
        auth_type: 'oauth',
        status: 'exhausted',
        request_count: 50,
        plan: 'Pro',
        available: true,
        fetched_at: '2026-12-06T19:00:00Z',
        windows: [{ label: 'Current session', used_percent: 98, reset_at: null, detail: null }],
        details: [],
        unavailable_reason: null
      }
    ]
    const list = render(<AccountUsageList accounts={accounts} />)
    expect(list.el.querySelectorAll('[data-account-usage]')).toHaveLength(2)
    expect(list.el.textContent).toContain('Cooling down')
    expect(list.el.textContent).toContain('98% used')
    list.unmount()
  })
})
