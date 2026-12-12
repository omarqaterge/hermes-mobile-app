// Settings -> Appearance -> Language: search, live Arabic RTL switch + zero horizontal overflow,
// reload persistence, /app-settings mirroring, Spanish LTR switch, and clean restore to English.
const { WEB, MOCK, check, mock } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t

  await mock({ configured: true, pluginEnabled: true, appSettings: { at: 0, settings: {} } })

  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'en-US' })
  const page = await ctx.newPage()
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(String(err)))

  await page.addInitScript(() => {
    localStorage.setItem('hm.connectedOnce', '1')
    localStorage.setItem('hm.welcomeDone', '1')
    localStorage.setItem('hm.setupFlowDone', '1')
  })

  await page.goto(WEB, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.composer textarea', { timeout: 10_000 })

  // 1. Open Settings and search for "language" -> finds Appearance / Language
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.locator('.nav-tile', { hasText: 'Settings' }).click()
  const searchInput = page.getByRole('textbox', { name: 'Search settings' })
  await searchInput.fill('language')
  const appearanceHit = page.locator('.set-row', { hasText: 'Appearance' }).first()
  check(await appearanceHit.isVisible(), 'Settings search for "language" finds Appearance')
  await appearanceHit.click()

  // 2. Open Language picker in Settings -> Appearance and switch to Arabic (العربية)
  const langRow = page.locator('.set-row', { hasText: 'Language' }).first()
  await langRow.waitFor({ state: 'visible', timeout: 5000 })
  check(await langRow.isVisible(), 'Settings -> Appearance shows Language row')
  await langRow.click()
  await page.locator('.picker', { hasText: 'العربية' }).waitFor({ state: 'visible', timeout: 5000 })

  const putAr = page.waitForResponse(
    r => r.url().includes('/api/plugins/hermes-mobile/app-settings') && r.request().method() === 'PUT' && r.status() === 200,
    { timeout: 6000 }
  )
  await page.locator('.picker-opt', { hasText: 'العربية' }).click()
  await putAr

  const arState = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    stored: localStorage.getItem('hm.lang'),
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    title: document.querySelector('.screen .topbar .title')?.textContent?.trim() || ''
  }))
  check(arState.dir === 'rtl' && arState.lang === 'ar', `switching to Arabic sets <html dir="rtl" lang="ar"> (${arState.dir}/${arState.lang})`)
  check(arState.stored === 'ar', 'hm.lang=ar saved to localStorage')
  check(arState.title === 'المظهر', `Settings Appearance header translates to Arabic (${arState.title})`)
  check(!arState.overflow, 'Settings screen has zero horizontal overflow in RTL')

  // Verify PUT /app-settings mirrored hm.lang=ar
  const mirroredRes = await fetch(`${MOCK}/api/plugins/hermes-mobile/app-settings`)
  const mirrored = await mirroredRes.json()
  check(mirrored?.settings?.['hm.lang'] === 'ar', `PUT /app-settings mirrors hm.lang=ar (${mirrored?.settings?.['hm.lang']})`)

  // Navigate back to Settings hub and verify newly translated rows (About, Permissions, Report a problem)
  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .topbar .title', { hasText: 'الإعدادات' }).waitFor({ state: 'visible', timeout: 5000 })
  const hubText = await page.locator('.screen-body').innerText()
  check(hubText.includes('الإبلاغ عن مشكلة'), 'Settings About translates "Report a problem" to Arabic')
  check(hubText.includes('الوضع التلقائي لكل المحادثات'), 'Settings Permissions translates "Auto for all chats" to Arabic')
  await page.locator('.screen .back-btn').click()
  const arPlaceholder = await page.locator('.composer textarea').getAttribute('placeholder')
  check(arPlaceholder === 'راسل Hermux', `chat composer placeholder translates to Arabic (${arPlaceholder})`)
  const chatRtlOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  check(!chatRtlOverflow, 'chat screen has zero horizontal overflow in RTL')

  // Verify RTL & bidi polish: starter prompt chips dir="auto", drawer profile name dir="auto", model picker alignment
  const suggestionDir = await page.locator('.suggestion').first().getAttribute('dir')
  check(suggestionDir === 'auto', `starter prompt chips use dir="auto" in RTL (${suggestionDir})`)

  await page.locator('.topbar .menu-btn').click()
  const profileNameDir = await page.locator('.profile-name-text').getAttribute('dir')
  check(profileNameDir === 'auto', `drawer profile name uses dir="auto" (${profileNameDir})`)
  await page.locator('.drawer-backdrop').click()

  await page.locator('.model-chip').first().click()
  await page.locator('.sheet .model-pick').first().waitFor({ state: 'visible', timeout: 5000 })
  const modelAlign = await page.locator('.sheet .model-pick').first().evaluate(el => getComputedStyle(el).textAlign)
  check(modelAlign === 'right', `model picker rows align right in RTL (${modelAlign})`)
  await page.locator('.sheet-backdrop').click({ position: { x: 10, y: 10 } })

  // 3. Reload page and verify Arabic + RTL persist
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.composer textarea', { timeout: 10_000 })
  const afterReload = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    placeholder: document.querySelector('.composer textarea')?.getAttribute('placeholder') || '',
    overflow: document.documentElement.scrollWidth > window.innerWidth
  }))
  check(afterReload.dir === 'rtl' && afterReload.lang === 'ar', 'Arabic RTL persists across reload')
  check(afterReload.placeholder === 'راسل Hermux', `Arabic composer placeholder persists across reload (${afterReload.placeholder})`)
  check(!afterReload.overflow, 'reloaded chat screen has zero horizontal overflow in RTL')

  // 4. Switch to Spanish (Español) -> LTR + Spanish UI
  await page.locator('.topbar .menu-btn').click()
  await page.locator('.nav-tile', { hasText: 'الإعدادات' }).click()
  await page.locator('.set-row', { hasText: 'المظهر' }).first().click()
  await page.locator('.set-row', { hasText: 'اللغة' }).first().click()
  await page.locator('.picker-opt', { hasText: 'Español' }).click()

  const esState = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    title: document.querySelector('.screen .topbar .title')?.textContent?.trim() || ''
  }))
  check(esState.dir === 'ltr' && esState.lang === 'es', `switching to Spanish sets <html dir="ltr" lang="es"> (${esState.dir}/${esState.lang})`)
  check(esState.title === 'Apariencia', `Settings Appearance header translates to Spanish (${esState.title})`)

  // 5. Switch back to English -> restores LTR, lang="en", and original English copy
  await page.locator('.set-row', { hasText: 'Idioma' }).first().click()
  await page.locator('.picker-opt', { hasText: /^English$/ }).click()

  const enState = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    title: document.querySelector('.screen .topbar .title')?.textContent?.trim() || ''
  }))
  check(enState.dir === 'ltr' && enState.lang === 'en', `switching back to English sets <html dir="ltr" lang="en"> (${enState.dir}/${enState.lang})`)
  check(enState.title === 'Appearance', `Settings Appearance header restores to English (${enState.title})`)

  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .back-btn').click()
  const enPlaceholder = await page.locator('.composer textarea').getAttribute('placeholder')
  check(enPlaceholder === 'Message Hermux', `composer placeholder restores to "Message Hermux" (${enPlaceholder})`)
  check(pageErrors.length === 0, `no page errors during language switching (${pageErrors.join('; ')})`)

  await ctx.close()
  await mock({ appSettings: { at: 0, settings: {} } })
}
