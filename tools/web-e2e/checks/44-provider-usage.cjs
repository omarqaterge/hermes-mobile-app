// Provider usage, quota & loading bars on redesign (Option A: Sheet & Models-first):
// ContextSheet, ModelSheet compact preview, Settings → Models (Connected rows + ProviderSheet + KeyPoolSection),
// Settings search, empty/unavailable handling, and design-system checks across Default, OLED, Light, Glass off, and Motion.
const { WEB, MOCK, calls, check, mock, pageTitle, setMotion, settingsSection } = require('../lib.cjs')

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
          windows: [{ label: 'Current session', used_percent: 25, reset_at: resetSoon, detail: null }],
          details: ['Extra usage: 1.50 / 20.00 USD'],
          unavailable_reason: null
        },
        {
          id: 'cl-a2',
          label: 'Account 2',
          auth_type: 'oauth',
          status: 'exhausted',
          request_count: 42,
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
      plan: 'Pro',
      available: true,
      fetched_at: new Date().toISOString(),
      windows: [{ label: 'API limit', used_percent: 58, reset_at: null, detail: '$29.00 / $50.00' }],
      details: ['Credits remaining: $21.00'],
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

  // Seed mock providers: Claude (2 pooled OAuth accounts) + OpenRouter & DeepSeek keys + sample quota/balance.
  await mock({
    providerUsage: { providers: sampleProviders(42) },
    claudePool: [
      { index: 1, id: 'cl-a1', label: 'Account 1', auth_type: 'oauth', source: 'manual:hermes_pkce', priority: 0, last_status: 'ok', request_count: 14, token_preview: 'sk-a...1111', has_refresh: true },
      { index: 2, id: 'cl-a2', label: 'Account 2', auth_type: 'oauth', source: 'manual:hermes_pkce', priority: 1, last_status: 'exhausted', request_count: 42, token_preview: 'sk-a...2222', has_refresh: true }
    ],
    poolStatus: { 'cl-a2': 'exhausted' },
    envSet: { OPENROUTER_API_KEY: 'sk-or-v1-mock-1234567890', DEEPSEEK_API_KEY: 'sk-ds-mock-balance-0001' }
  })

  const errors = []
  const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
  pg.on('pageerror', e => errors.push(String(e)))
  await pg.goto(WEB + '/')
  await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })

  // 1. ContextSheet: Account quota card with bars, plan badge, reset countdown, credits, and manual Refresh.
  await pg.locator('.ctx-ring').click()
  const ctxSheet = pg.locator('.sheet', { hasText: 'Context window' })
  await ctxSheet.waitFor({ timeout: 5000 })
  await ctxSheet.locator('[data-provider-usage="mock"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ContextSheet renders active provider Account quota card'),
    () => check(false, 'usage: ContextSheet renders active provider Account quota card')
  )
  {
    const bars = ctxSheet.locator('[role="progressbar"]')
    const n = await bars.count()
    check(n === 2, `usage: ContextSheet shows 2 quota progress bars (got ${n})`)
    const firstVal = n > 0 ? await bars.first().getAttribute('aria-valuenow') : null
    const secondVal = n > 1 ? await bars.nth(1).getAttribute('aria-valuenow') : null
    check(firstVal === '42' && secondVal === '82', `usage: progress bars expose exact aria-valuenow (${firstVal}, ${secondVal})`)
    const text = await ctxSheet.innerText()
    check(text.includes('Plus') && text.includes('42% used') && text.includes('Resets in') && text.includes('Credits balance: $12.50'), `usage: ContextSheet shows plan, percentage, reset countdown, and credits (${JSON.stringify(text)})`)
    // Verify scaleX transform (compositor-only, never width) and no nested backdrop-filter inside .sheet.
    const geom = await ctxSheet.evaluate(el => {
      const card = el.querySelector('.usage-card')
      const fill = el.querySelector('.usage-bar-fill')
      const cardStyle = card ? getComputedStyle(card) : null
      const fillStyle = fill ? getComputedStyle(fill) : null
      return {
        cardBackdrop: cardStyle ? (cardStyle.backdropFilter || cardStyle.webkitBackdropFilter || 'none') : 'missing',
        fillInlineTransform: fill ? fill.style.transform : '',
        fillInlineWidth: fill ? fill.style.width : '',
        fillTransform: fillStyle ? fillStyle.transform : ''
      }
    })
    check(geom.cardBackdrop === 'none', `usage: ContextSheet quota card uses no nested backdrop-filter (${geom.cardBackdrop})`)
    check(geom.fillInlineTransform.startsWith('scaleX(') && !geom.fillInlineWidth, `usage: progress bar fill animates via scaleX, never width (${JSON.stringify(geom)})`)
  }

  // Manual Refresh sends refresh=1 and updates the rendered bar.
  await mock({ providerUsage: { providers: sampleProviders(67) } })
  await ctxSheet.getByRole('button', { name: 'Refresh quota' }).click()
  await ctxSheet.locator('[role="progressbar"][aria-valuenow="67"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Refresh button fetches fresh quota and updates bar'),
    () => check(false, 'usage: Refresh button fetches fresh quota and updates bar')
  )
  {
    const reqs = calls().filter(c => c.path === '/api/plugins/hermes-mobile/provider-usage')
    check(reqs.some(r => String(r.query || '').includes('refresh=1')), 'usage: Refresh sends refresh=1 to plugin endpoint')
  }

  // Visual & design-system checks across Default, OLED, Light, Glass off, and Motion reduced/off.
  const lookVariants = [
    { name: 'Default (glass on)', theme: null, oled: false, glass: 'on', motion: 'full' },
    { name: 'OLED (glass on)', theme: null, oled: true, glass: 'on', motion: 'full' },
    { name: 'Light (glass on)', theme: 'light', oled: false, glass: 'on', motion: 'full' },
    { name: 'Default (glass off)', theme: null, oled: false, glass: 'off', motion: 'reduced' },
    { name: 'Light (glass off)', theme: 'light', oled: false, glass: 'off', motion: 'off' }
  ]
  for (const v of lookVariants) {
    await pg.evaluate(cfg => {
      const root = document.documentElement
      if (cfg.theme) root.setAttribute('data-theme', cfg.theme)
      else root.removeAttribute('data-theme')
      if (cfg.oled) root.setAttribute('data-oled', '')
      else root.removeAttribute('data-oled')
      root.setAttribute('data-glass', cfg.glass)
      root.setAttribute('data-motion', cfg.motion)
    }, v)
    const info = await ctxSheet.evaluate(el => {
      const card = el.querySelector('.usage-card')
      const track = el.querySelector('.usage-bar-track')
      const fill = el.querySelector('.usage-bar-fill')
      const cardStyle = card ? getComputedStyle(card) : null
      const trackBg = track ? getComputedStyle(track).backgroundColor : ''
      const fillBg = fill ? getComputedStyle(fill).backgroundColor : ''
      return {
        overflow: el.scrollWidth > el.clientWidth + 1,
        cardBackdrop: cardStyle ? (cardStyle.backdropFilter || cardStyle.webkitBackdropFilter || 'none') : 'missing',
        trackBg,
        fillBg,
        fillTransitionDur: fill ? getComputedStyle(fill).transitionDuration : ''
      }
    })
    check(!info.overflow, `usage (${v.name}): no horizontal overflow in ContextSheet`)
    check(info.cardBackdrop === 'none', `usage (${v.name}): zero nested backdrop-filter inside .sheet quota card`)
    check(Boolean(info.trackBg) && Boolean(info.fillBg) && info.trackBg !== info.fillBg, `usage (${v.name}): bar track and fill colors are distinct (${info.trackBg} vs ${info.fillBg})`)
    if (v.motion === 'off') {
      check(info.fillTransitionDur === '0s', `usage (${v.name}): Motion off sets bar fill transition duration to 0s (${info.fillTransitionDur})`)
    }
  }
  // Reset back to Default dark, glass on, motion off (test runner default).
  await pg.evaluate(() => {
    const root = document.documentElement
    root.removeAttribute('data-theme')
    root.removeAttribute('data-oled')
    root.setAttribute('data-glass', 'on')
  })
  await setMotion(pg, 'off')

  // 2. "All providers" button navigates from ContextSheet to Settings → Models.
  await ctxSheet.getByRole('button', { name: 'All providers' }).click()
  await pageTitle(pg, /^Models$/).waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ContextSheet "All providers" opens Settings → Models'),
    () => check(false, 'usage: ContextSheet "All providers" opens Settings → Models')
  )

  // Settings → Models Connected rows show inline quota bars + manual Refresh quota button (solid surface, no glass).
  const connectedSec = settingsSection(pg, /^Connected$/)
  await connectedSec.locator('[data-provider-inline="anthropic"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings → Models shows inline quota bars for connected Claude'),
    () => check(false, 'usage: Settings → Models shows inline quota bars for connected Claude')
  )
  await connectedSec.locator('[data-provider-inline="openrouter"]').waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings → Models shows inline quota bars for connected OpenRouter'),
    () => check(false, 'usage: Settings → Models shows inline quota bars for connected OpenRouter')
  )
  await connectedSec.locator('[data-provider-inline="deepseek"]', { hasText: 'Balance: $12.50 USD' }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings → Models shows inline balance for connected DeepSeek'),
    () => check(false, 'usage: Settings → Models shows inline balance for connected DeepSeek')
  )
  await pg.getByRole('button', { name: 'Refresh quota' }).first().waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings → Models shows manual Refresh quota button'),
    () => check(false, 'usage: Settings → Models shows manual Refresh quota button')
  )
  {
    const solidCheck = await connectedSec.evaluate(el => {
      const card = el.querySelector('.set-card')
      const style = card ? getComputedStyle(card) : null
      return {
        backdrop: style ? (style.backdropFilter || style.webkitBackdropFilter || 'none') : 'missing',
        overflow: el.scrollWidth > el.clientWidth + 1
      }
    })
    check(solidCheck.backdrop === 'none' && !solidCheck.overflow, `usage: Settings → Models stays solid with no horizontal overflow (${JSON.stringify(solidCheck)})`)
  }

  // Open Claude ProviderSheet -> full Account quota card (no nested blur) + per-account bars in Keys and logins.
  await connectedSec.getByRole('button', { name: /^Anthropic \(Claude\)/ }).click()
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
    check(sheetText.toLowerCase().includes('account quota') && sheetText.includes('96% used') && sheetText.includes('Cooling down'), `usage: ProviderSheet shows full Account quota section and exhausted account status (${JSON.stringify(sheetText)})`)
    const cardBackdrop = await provSheet.locator('.usage-card').first().evaluate(el => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || 'none')
    check(cardBackdrop === 'none', `usage: ProviderSheet Account quota card uses no nested backdrop-filter (${cardBackdrop})`)
  }

  // Close ProviderSheet, return to chat (Back from Models opened from chat closes Settings), then open Settings hub and test search for "quota".
  await pg.mouse.click(187, 20)
  await provSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  await pg.locator('.screen .back-btn').click() // closes Settings back to chat (openSettingsOn('models'))
  await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 5000 })

  // Open Settings main page from side panel -> search for "quota" -> finds Models.
  await pg.getByRole('button', { name: 'Sessions' }).click()
  await pg.getByRole('button', { name: 'Settings' }).click()
  const searchInput = pg.getByLabel('Search settings')
  await searchInput.waitFor({ timeout: 5000 })
  await searchInput.fill('quota')
  await pg.locator('.set-row', { hasText: 'Models' }).first().waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: Settings search for "quota" finds Models'),
    () => check(false, 'usage: Settings search for "quota" finds Models')
  )
  await pg.locator('.screen .back-btn').click() // close Settings back to chat

  // 3. ModelSheet: shows compact single-line quota bar preview for active provider (no nested blur, no overflow).
  await pg.getByRole('button', { name: /^Model: .*Change model$/ }).click()
  const modelSheet = pg.locator('.sheet', { hasText: 'Model' })
  await modelSheet.waitFor({ timeout: 5000 })
  await modelSheet.locator('.usage-preview [role="progressbar"]').first().waitFor({ timeout: 5000 }).then(
    () => check(true, 'usage: ModelSheet shows compact single-line quota bar preview'),
    () => check(false, 'usage: ModelSheet shows compact single-line quota bar preview')
  )
  {
    const previewInfo = await modelSheet.locator('.usage-preview').evaluate(el => ({
      backdrop: getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || 'none',
      overflow: el.scrollWidth > el.clientWidth + 1,
      height: el.getBoundingClientRect().height
    }))
    check(previewInfo.backdrop === 'none' && !previewInfo.overflow && previewInfo.height < 64, `usage: ModelSheet compact preview stays single-line without nested blur or overflow (${JSON.stringify(previewInfo)})`)
  }
  await pg.mouse.click(187, 20)
  await modelSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})

  // 4. Empty / unavailable quota: quiet empty state in ContextSheet and zero-height hidden preview in ModelSheet.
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

  await pg2.getByRole('button', { name: /^Model: .*Change model$/ }).click()
  const modelEmpty = pg2.locator('.sheet', { hasText: 'Model' })
  await modelEmpty.waitFor({ timeout: 5000 })
  await modelEmpty.locator('.model-row').first().waitFor({ timeout: 5000 })
  check((await modelEmpty.locator('.usage-preview, .usage-card').count()) === 0, 'usage: ModelSheet hides quota preview when unavailable')
  check(errors.length === 0, `usage: zero page errors (${JSON.stringify(errors)})`)

  await pg2.close()
  await pg.close()

  // Clean up mock state for subsequent checks.
  await fetch(MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'OPENROUTER_API_KEY' }) })
  await fetch(MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
  await mock({ providerUsage: { providers: [] }, claudePool: [], poolStatus: { 'cl-a2': null } })
}
