// Settings → About & help → Backup & restore: export with keys off by default, inspect preview
// (zero nested backdrop-filter inside .sheet, glass-on and glass-off solid fallback),
// off-by-default key toggle, cancel & confirm restore dialog, apply restored app_settings without hm.yolo.v1.
const zlib = require('zlib')
const { WEB, MOCK, check, mock, calls, settingsPage, nativeShell } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t

  await mock({ configured: true, pluginEnabled: true, appSettings: { at: 0, settings: {} } })

  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, acceptDownloads: true })
  const page = await ctx.newPage()
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(String(err)))

  await page.addInitScript(() => {
    localStorage.setItem('hm.connectedOnce', '1')
    localStorage.setItem('hm.welcomeDone', '1')
    localStorage.setItem('hm.setupFlowDone', '1')
    localStorage.setItem('hm.theme', 'oled')
    localStorage.setItem('hm.textScale', '1.2')
    localStorage.setItem('hm.glass', '1')
  })

  await page.goto(WEB, { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 10_000 })

  // 1. Open Settings -> confirm Backup & restore is NOT a top-level row on the main page,
  //    and find it via Settings search for "backup" pointing to About & help.
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  check(
    (await page.locator('.set-main .set-row', { hasText: 'Backup & restore' }).count()) === 0,
    'Backup & restore is not a top-level row on the Settings main page'
  )

  const searchInput = page.getByRole('textbox', { name: 'Search settings' })
  await searchInput.fill('backup')
  const searchHit = page.locator('.set-row', { hasText: 'Backup & restore' }).first()
  check(await searchHit.isVisible(), 'Settings search for "backup" finds Backup & restore')
  const hitText = await searchHit.innerText()
  check(hitText.includes('About & help → Backup'), `search result points to About & help → Backup (${hitText})`)
  await searchHit.click()

  // Search lands on About & help page
  await page.locator('.screen .title', { hasText: 'About & help' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.set-row', { hasText: 'Backup & restore' }).waitFor({ state: 'visible', timeout: 5000 })

  // Also verify direct navigation: Back -> Settings -> About & help -> Backup & restore
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('button', { name: 'Clear search' }).click().catch(() => {})
  await settingsPage(page, 'About & help')

  // 2. Open Backup & restore sheet (naturally sized, not tall)
  await page.locator('.set-row', { hasText: 'Backup & restore' }).first().click()
  const backupSheet = page.locator('.sheet', { hasText: 'Backup & restore' })
  await backupSheet.waitFor({ state: 'visible', timeout: 5000 })
  const isTall = await backupSheet.evaluate(el => el.classList.contains('tall'))
  check(!isTall, 'Backup & restore sheet uses natural height (no .tall empty gap)')

  // 3. Click Save backup with default include_keys=false
  const exportRes = page.waitForResponse(
    r => r.url().includes('/api/plugins/hermes-mobile/backup/export') && r.request().method() === 'POST' && r.status() === 200,
    { timeout: 6000 }
  )
  await page.getByRole('button', { name: 'Save backup' }).click()
  await exportRes

  const savedToast = await page
    .locator('.toast', { hasText: 'Backup saved' })
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  check(savedToast, 'Save backup shows "Backup saved" toast')

  const exportCalls = calls().filter(c => c.http === 'POST' && c.path === '/api/plugins/hermes-mobile/backup/export')
  const lastExport = exportCalls[exportCalls.length - 1]
  check(lastExport?.body?.include_keys === false, 'POST /backup/export sends include_keys=false by default')
  check(
    lastExport?.body?.settings?.['hm.theme'] === 'oled' && lastExport?.body?.settings?.['hm.textScale'] === '1.2',
    'POST /backup/export includes mirrored app settings'
  )

  // 4. Choose a backup file -> triggers POST /backup/inspect and renders preview card
  const inspectRes = page.waitForResponse(
    r => r.url().includes('/api/plugins/hermes-mobile/backup/inspect') && r.request().method() === 'POST' && r.status() === 200,
    { timeout: 6000 }
  )
  const fakeGz = zlib.gzipSync(Buffer.from('mock-backup-bytes'))
  await page.locator('input[type="file"][aria-label="Backup file"]').setInputFiles({
    name: 'hermux-backup-test.tar.gz',
    mimeType: 'application/gzip',
    buffer: fakeGz
  })
  await inspectRes

  const previewCard = page.locator('.backup-preview')
  await previewCard.waitFor({ state: 'visible', timeout: 5000 })
  const previewText = await previewCard.innerText()
  check(previewText.includes('14 files ready to restore'), 'preview shows file count')
  check(previewText.includes('Unpacked size: 12.1 KB'), 'preview clarifies unpacked size')
  check(previewText.includes('Chats database included'), 'preview shows chats database')
  check(previewText.includes('3 memory files'), 'preview shows memories count')
  check(previewText.includes('2 skill files'), 'preview shows skills count')
  check(previewText.includes('Profiles: work'), 'preview shows profiles')
  check(previewText.includes('1 unsupported entry will be skipped'), 'preview shows skipped count')

  // Glass rules: zero nested backdrop-filter on preview card or any descendant inside .sheet
  const glassCheck = await page.evaluate(() => {
    const sheet = document.querySelector('.sheet')
    const preview = document.querySelector('.backup-preview')
    if (!sheet || !preview) return { ok: false, nestedBlurs: -1, glassOffBg: '' }
    const nested = [...sheet.querySelectorAll('*')].filter(el => {
      const cs = getComputedStyle(el)
      const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none'
      return bf !== 'none'
    })
    const glassOnBg = getComputedStyle(preview).backgroundColor
    const prevGlass = document.documentElement.dataset.glass
    document.documentElement.dataset.glass = 'off'
    const glassOffBg = getComputedStyle(preview).backgroundColor
    const glassOffBf = getComputedStyle(preview).backdropFilter || 'none'
    document.documentElement.dataset.glass = prevGlass || 'on'
    return {
      ok: true,
      nestedBlurs: nested.length,
      glassOnBg,
      glassOffBg,
      glassOffBf
    }
  })
  check(glassCheck.ok && glassCheck.nestedBlurs === 0, `zero nested backdrop-filter inside BackupSheet (found ${glassCheck.nestedBlurs})`)
  check(
    glassCheck.glassOnBg !== glassCheck.glassOffBg && glassCheck.glassOffBf === 'none',
    `preview card switches to solid fallback with data-glass="off" (${glassCheck.glassOnBg} -> ${glassCheck.glassOffBg})`
  )

  // Conditional restore-keys toggle is visible and OFF by default
  const keysToggle = page.locator('.sheet .set-row', { hasText: 'Also restore API keys and sign-ins' }).locator('button[role="switch"]')
  check(await keysToggle.isVisible(), 'Also restore API keys and sign-ins toggle appears when preview.has_keys')
  check((await keysToggle.getAttribute('aria-checked')) === 'false', 'Also restore API keys and sign-ins is off by default')

  // 5. Clicking Restore backup opens confirmDialog; cancelling does NOT call /backup/import
  await page.getByRole('button', { name: 'Restore backup' }).click()
  const dialog = page.locator('[role="alertdialog"]', { hasText: 'Restore this backup?' })
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 5000 })
  const importsAfterCancel = calls().filter(c => c.http === 'POST' && c.path === '/api/plugins/hermes-mobile/backup/import')
  check(importsAfterCancel.length === 0, 'cancelling confirmDialog does not call POST /backup/import')

  // 6. Confirming runs POST /backup/import, applies app_settings without hm.yolo.v1, shows toast
  const importRes = page.waitForResponse(
    r => r.url().includes('/api/plugins/hermes-mobile/backup/import') && r.request().method() === 'POST' && r.status() === 200,
    { timeout: 6000 }
  )
  await page.getByRole('button', { name: 'Restore backup' }).click()
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  await dialog.getByRole('button', { name: 'Restore backup' }).click()
  await importRes

  const restoredToast = await page
    .locator('.toast', { hasText: 'Backup restored' })
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  check(restoredToast, 'confirming restore shows "Backup restored" toast')

  const importCalls = calls().filter(c => c.http === 'POST' && c.path === '/api/plugins/hermes-mobile/backup/import')
  check(importCalls.length === 1 && importCalls[0].query === '?restore_keys=false', 'POST /backup/import called with restore_keys=false')

  const afterState = await page.evaluate(() => ({
    themeAttr: document.documentElement.dataset.theme,
    lsTheme: localStorage.getItem('hm.theme'),
    lsScale: localStorage.getItem('hm.textScale'),
    lsYolo: localStorage.getItem('hm.yolo.v1')
  }))
  check(afterState.themeAttr === 'light' && afterState.lsTheme === 'light', 'restored Light theme applied immediately')
  check(afterState.lsScale === '1.1', 'restored textScale applied immediately')
  check(afterState.lsYolo === null, 'hm.yolo.v1 is never restored from backup')
  check(pageErrors.length === 0, `zero page errors (${pageErrors.join('; ')})`)

  await ctx.close()

  // 7. Native Android shell saveBackup bridge (success with Downloads/Hermux location, cancel quietly, failure error)
  const nativeCtx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const nativePage = await nativeCtx.newPage()
  const nativeErrors = []
  nativePage.on('pageerror', err => nativeErrors.push(String(err)))
  await nativePage.addInitScript(base => {
    window.__hmMockBase = base
    localStorage.setItem('hm.connectedOnce', '1')
    localStorage.setItem('hm.welcomeDone', '1')
    localStorage.setItem('hm.setupFlowDone', '1')
    localStorage.setItem('hm.theme', 'oled')
  }, MOCK)
  await nativePage.addInitScript(nativeShell)
  await nativePage.goto(WEB, { waitUntil: 'domcontentloaded' })
  await nativePage.waitForSelector('.composer textarea', { timeout: 10_000 })

  await nativePage.getByRole('button', { name: /^Sessions/ }).click()
  await nativePage.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsPage(nativePage, 'About & help')
  await nativePage.locator('.set-row', { hasText: 'Backup & restore' }).first().click()
  await nativePage.locator('.sheet', { hasText: 'Backup & restore' }).waitFor({ state: 'visible', timeout: 5000 })

  // 7a. Native save success -> toasts Downloads/Hermux location
  await nativePage.getByRole('button', { name: 'Save backup' }).click()
  const nativeSavedToast = await nativePage
    .locator('.toast', { hasText: 'Backup saved to Downloads/Hermux/' })
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  check(nativeSavedToast, 'native Android saveBackup shows "Backup saved to Downloads/Hermux/..." toast')

  const nativeLog = await nativePage.evaluate(() => window.__backupLog || [])
  check(nativeLog.length === 1 && nativeLog[0].includeKeys === false, 'native saveBackup invoked with includeKeys=false')

  // 7b. Native save cancelled -> no success or error toast
  await nativePage.evaluate(() => {
    document.querySelectorAll('.toast').forEach(el => el.remove())
    window.__backupResult = { ok: false, cancelled: true }
  })
  await nativePage.getByRole('button', { name: 'Save backup' }).click()
  await nativePage.waitForFunction(() => (window.__backupLog || []).length === 2, null, { timeout: 5000 })
  await nativePage.locator('.backup-action-row .btn.primary:not([disabled])', { hasText: 'Save backup' }).waitFor({ state: 'visible', timeout: 5000 })
  const toastAfterCancel = await nativePage.locator('.toast').count()
  check(toastAfterCancel === 0, 'cancelled native saveBackup stays quiet with no false toast')

  // 7c. Native save error -> shows error toast
  await nativePage.evaluate(() => {
    window.__backupResult = { ok: false, error: 'Disk full' }
  })
  await nativePage.getByRole('button', { name: 'Save backup' }).click()
  const nativeErrToast = await nativePage
    .locator('.toast', { hasText: 'Disk full' })
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  check(nativeErrToast, 'failed native saveBackup surfaces error toast')
  check(nativeErrors.length === 0, `zero page errors in native backup check (${nativeErrors.join('; ')})`)

  await nativeCtx.close()
}
