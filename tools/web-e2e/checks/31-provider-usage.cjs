// Provider usage, quota & loading bars: ContextSheet, ModelSheet, Settings -> Model providers (list + detail + key pool),
// Settings search, themes (Default dark, Light, OLED black), and empty/unavailable handling.
const { WEB, MOCK, calls, check, mock } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const resetSoon = new Date(Date.now() + 2 * 3600_000 + 15 * 60_000).toISOString()
  const resetWeek = new Date(Date.now() + 5 * 86400_000).toISOString()

  const sampleProviders = (sessionPct = 42) => [
    {
      provider: 'mock',
      label: 'Mock AI',
      plan: 'Plus',
      available: true,
      fetched_at: new Date().toISOString(),
      windows: [
        { label: '5h session', used_percent: sessionPct, reset_at: resetSoon, detail: null },
        { label: '7-day weekly', used_percent: 82, reset_at: resetWeek, detail: null }
      ],
      details: ['Credits balance: $12.50'],
      unavailable_reason: null
    },
    {
      provider: 'anthropic',
      label: 'Claude',
      plan: 'Max',
      available: true,
      fetched_at: new Date().toISOString(),
      windows: [
        { label: 'Current session', used_percent: 36, reset_at: resetSoon, detail: null },
        { label: 'Current week', used_percent: 91, reset_at: resetWeek, detail: null }
      ],
      details: ['Extra usage: 4.50 / 20.00 USD'],
      unavailable_reason: null,
      accounts: [
        {
          id: 'cl-a1',
          label: 'Account 1',
          auth_type: 'oauth',
          status: 'ok',
          request_count: 14,
          plan: 'Max',
          available: true,
          fetched_at: new Date().toISOString(),
          windows: [{ label: 'Current session', used_percent: 36, reset_at: resetSoon, detail: null }],
          details: ['Extra usage: 4.50 / 20.00 USD'],
          unavailable_reason: null
        },
        {
          id: 'cl-a2',
          label: 'Account 2',
          auth_type: 'oauth',
          status: 'exhausted',
          request_count: 48,
          plan: 'Pro',
          available: true,
          fetched_at: new Date().toISOString(),
          windows: [{ label: 'Current session', used_percent: 96, reset_at: resetSoon, detail: null }],
          details: [],
          unavailable_reason: null
        }
      ]
    },
    {
      provider: 'openrouter',
      label: 'OpenRouter',
      plan: null,
      available: true,
      fetched_at: new Date().toISOString(),
      windows: [{ label: 'API key quota', used_percent: 78, reset_at: null, detail: '$4.40 of $20.00 remaining' }],
      details: ['Credits balance: $15.60'],
      unavailable_reason: null
    },
    {
      provider: 'deepseek',
      label: 'DeepSeek',
      plan: null,
      available: true,
      fetched_at: new Date().toISOString(),
      windows: [],
      details: ['Balance: $12.50 USD ($10.00 topped up, $2.50 granted)'],
      unavailable_reason: null
    }
  ]

  await mock({
    envSet: { OPENROUTER_API_KEY: 'sk-or-v1-mock-quota-0001', DEEPSEEK_API_KEY: 'sk-ds-mock-balance-0001' },
    claudePool: [
      { index: 1, id: 'cl-a1', label: 'Account 1', auth_type: 'oauth', source: 'manual:hermes_pkce', priority: 0, last_status: 'ok', request_count: 14, token_preview: 'sk-a...1111', has_refresh: true },
      { index: 2, id: 'cl-a2', label: 'Account 2', auth_type: 'oauth', source: 'manual:hermes_pkce', priority: 1, last_status: 'exhausted', request_count: 48, token_preview: 'sk-a...2222', has_refresh: true }
    ],
    poolStatus: { 'cl-a2': 'exhausted' },
    providerUsage: { providers: sampleProviders(42) }
  })

  const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
  const errors = []
  pg.on('pageerror', e => errors.push(String(e)))

  await pg.goto(WEB + '/')
  await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })

  // 1. ContextSheet: 1 tap from the context ring shows Account quota loading bars, reset time, and Refresh with refresh=1.
  await pg.locator('.ctx-ring').click()
  const ctxSheet = pg.locator('.sheet', { hasText: 'Context window' })
  await ctxSheet.waitFor({ timeout: 5000 })
  await ctxSheet.locator('[role="progressbar"]').first().waitFor({ timeout: 5000 })
  {
    const bars = ctxSheet.locator('[role="progressbar"]')
    const n = await bars.count()
    const v0 = await bars.nth(0).getAttribute('aria-valuenow')
    const vmin = await bars.nth(0).getAttribute('aria-valuemin')
    const vmax = await bars.nth(0).getAttribute('aria-valuemax')
    const text = await ctxSheet.innerText()
    check(n === 2 && v0 === '42' && vmin === '0' && vmax === '100', `usage: ContextSheet shows accessible quota bars (n=${n}, v0=${v0})`)
    check(text.toLowerCase().includes('account quota') && text.includes('Plus') && text.includes('Resets in') && text.includes('Credits balance: $12.50'), `usage: ContextSheet shows plan, reset countdown, and credits (${JSON.stringify(text)})`)
  }

  // Tap Refresh -> sends refresh=1 and updates the percentage.
  await mock({ providerUsage: { providers: sampleProviders(68) } })
  await ctxSheet.getByRole('button', { name: 'Refresh quota' }).click()
  await ctxSheet.locator('[role="progressbar"][aria-valuenow="68"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ContextSheet Refresh updates bar value'),
    () => check(false, 'usage: ContextSheet Refresh updates bar value')
  )
  check(
    calls().some(c => c.path === '/api/plugins/hermes-mobile/provider-usage' && /refresh=1/.test(c.query || '')),
    'usage: ContextSheet Refresh sends refresh=1'
  )

  // Check overflow & distinct colors across Default dark, Light, and OLED black themes inside ContextSheet.
  for (const theme of ['default', 'light', 'oled']) {
    await pg.evaluate(th => {
      const root = document.documentElement
      if (th === 'light') {
        root.setAttribute('data-theme', 'light')
        root.removeAttribute('data-oled')
      } else if (th === 'oled') {
        root.removeAttribute('data-theme')
        root.setAttribute('data-oled', '')
      } else {
        root.removeAttribute('data-theme')
        root.removeAttribute('data-oled')
      }
    }, theme)
    const metrics = await ctxSheet.evaluate(el => {
      const card = el.querySelector('.usage-card')
      const track = el.querySelector('.usage-bar-track')
      const fill = el.querySelector('.usage-bar-fill')
      const csTrack = track ? getComputedStyle(track).backgroundColor : ''
      const csFill = fill ? getComputedStyle(fill).backgroundColor : ''
      const overflow = card ? card.scrollWidth > card.clientWidth + 1 : true
      return { overflow, csTrack, csFill, distinct: Boolean(csTrack && csFill && csTrack !== csFill) }
    })
    check(!metrics.overflow && metrics.distinct, `usage: ${theme} theme has no overflow and distinct fill/track (${JSON.stringify(metrics)})`)
  }
  await pg.evaluate(() => {
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-oled')
  })

  // Quick button "All providers" jumps from ContextSheet straight to Settings -> Model providers.
  await ctxSheet.getByRole('button', { name: 'All providers' }).click()
  await pg.locator('.screen .title', { hasText: 'Model providers' }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: All providers button opens Settings -> Model providers'),
    () => check(false, 'usage: All providers button opens Settings -> Model providers')
  )

  // 2. Settings -> Model providers: connected provider rows show inline quota bars + plan badge.
  await pg.locator('[data-provider-inline="anthropic"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ProviderList shows inline quota bars for connected Claude'),
    () => check(false, 'usage: ProviderList shows inline quota bars for connected Claude')
  )
  await pg.locator('[data-provider-inline="openrouter"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ProviderList shows inline quota bars for connected OpenRouter'),
    () => check(false, 'usage: ProviderList shows inline quota bars for connected OpenRouter')
  )
  await pg.locator('[data-provider-inline="deepseek"]', { hasText: 'Balance: $12.50 USD' }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ProviderList shows inline balance for connected DeepSeek'),
    () => check(false, 'usage: ProviderList shows inline balance for connected DeepSeek')
  )

  // Open Claude detail sheet -> full Account quota section + per-account bars in Keys and logins.
  await pg.locator('.providers .set-row', { hasText: 'Anthropic (Claude)' }).first().click()
  const provSheet = pg.locator('.sheet', { hasText: 'Anthropic (Claude)' })
  await provSheet.waitFor({ timeout: 5000 })
  await provSheet.locator('[data-account-usage="cl-a1"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ProviderSheet KeyPoolSection shows per-account quota bars for Account 1'),
    () => check(false, 'usage: ProviderSheet KeyPoolSection shows per-account quota bars for Account 1')
  )
  await provSheet.locator('[data-account-usage="cl-a2"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ProviderSheet KeyPoolSection shows per-account quota bars for Account 2'),
    () => check(false, 'usage: ProviderSheet KeyPoolSection shows per-account quota bars for Account 2')
  )
  {
    const sheetText = await provSheet.innerText()
    check(sheetText.toLowerCase().includes('account quota') && sheetText.includes('96% used') && sheetText.includes('Cooling down'), `usage: ProviderSheet shows full quota section and exhausted account status (${JSON.stringify(sheetText)})`)
  }

  // Close ProviderSheet, navigate back to Settings hub, test Settings search for "quota".
  await pg.mouse.click(187, 20)
  await provSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  await pg.locator('.screen .back-btn').click() // back to Settings hub
  const searchInput = pg.getByLabel('Search settings')
  await searchInput.waitFor({ timeout: 5000 })
  await searchInput.fill('quota')
  await pg.locator('.set-row', { hasText: 'Model providers' }).first().waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings search for "quota" finds Model providers'),
    () => check(false, 'usage: Settings search for "quota" finds Model providers')
  )
  // Close Settings back to chat.
  await pg.locator('.screen .back-btn').click()

  // 3. ModelSheet: shows compact quota preview for the active provider.
  await pg.getByRole('button', { name: 'Add', exact: true }).click()
  await pg.locator('.picker-opt', { hasText: 'mock-model' }).click()
  const modelSheet = pg.locator('.sheet', { hasText: 'Model' })
  await modelSheet.waitFor({ timeout: 5000 })
  await modelSheet.locator('.usage-card.compact [role="progressbar"]').first().waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ModelSheet shows compact quota bar preview'),
    () => check(false, 'usage: ModelSheet shows compact quota bar preview')
  )
  await pg.mouse.click(187, 20)
  await modelSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})

  // 4. Empty / unavailable quota: clean handling with zero errors and no ModelSheet clutter.
  await mock({ providerUsage: { providers: [] } })
  const pg2 = await browser.newPage({ viewport: { width: 375, height: 812 } })
  pg2.on('pageerror', e => errors.push(String(e)))
  await pg2.goto(WEB + '/')
  await pg2.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  await pg2.locator('.ctx-ring').click()
  const ctxEmpty = pg2.locator('.sheet', { hasText: 'Context window' })
  await ctxEmpty.getByText('No quota data reported for this provider.').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ContextSheet shows quiet empty state when no quota is reported'),
    () => check(false, 'usage: ContextSheet shows quiet empty state when no quota is reported')
  )
  await pg2.mouse.click(187, 20)
  await ctxEmpty.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})

  await pg2.getByRole('button', { name: 'Add', exact: true }).click()
  await pg2.locator('.picker-opt', { hasText: 'mock-model' }).click()
  const modelEmpty = pg2.locator('.sheet', { hasText: 'Model' })
  await modelEmpty.waitFor({ timeout: 5000 })
  await modelEmpty.locator('.model-row').first().waitFor({ timeout: 5000 })
  check((await modelEmpty.locator('.usage-card').count()) === 0, 'usage: ModelSheet hides quota card when unavailable')
  check(errors.length === 0, `usage: zero page errors (${JSON.stringify(errors)})`)

  await pg2.close()
  await pg.close()

  // Clean up mock state for subsequent checks.
  await fetch(MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'OPENROUTER_API_KEY' }) })
  await fetch(MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
  await mock({ providerUsage: { providers: [] }, claudePool: [], poolStatus: { 'cl-a2': null } })
}
