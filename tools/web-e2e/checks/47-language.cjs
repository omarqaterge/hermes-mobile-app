// Settings -> Appearance -> Language + Onboarding header language picker:
// Settings search, Simplified Chinese native label ("简体中文"), live Arabic RTL switch + zero horizontal overflow
// across Default and Light themes, reload persistence, /app-settings mirroring, Spanish LTR switch,
// onboarding Step 1 language switching & RTL, and clean restore to English.
const { WEB, MOCK, check, mock, nativeShell } = require('../lib.cjs')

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

  // 1. Open Settings (via the side panel's gear), confirm Language is NOT on the main page,
  //    and search for "language" -> finds Appearance
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  const mainHasLanguage = await page.locator('.set-main .set-title', { hasText: /^Language$/ }).count()
  check(mainHasLanguage === 0, 'Language is not a top-level row on the Settings main page')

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
  check((await page.locator('.picker-opt .set-title', { hasText: /^简体中文$/ }).count()) === 1, 'Settings -> Appearance lists Simplified Chinese as "简体中文"')

  // Verify no nested backdrop-filter inside picker card (glass-on-glass rule)
  const nestedBlur = await page.evaluate(() => {
    const card = document.querySelector('.picker .picker-card')
    if (!card) return false
    const cs = getComputedStyle(card)
    return (cs.backdropFilter && cs.backdropFilter !== 'none') || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none')
  })
  check(!nestedBlur, 'Language picker card inside glass sheet has zero nested backdrop-filter')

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
  check(!arState.overflow, 'Settings screen has zero horizontal overflow in RTL (Default theme)')

  // Verify Appearance page translates animations, model bar, and text size footers to Arabic
  const appearanceArText = await page.locator('.screen-body').innerText()
  check(
    !appearanceArText.includes('Phone default follows') &&
      !appearanceArText.includes('Things move with springs') &&
      !appearanceArText.includes('Tap or drag the handle'),
    'Appearance page translates text size footer, animations, and model bar copy to Arabic'
  )

  // Switch to Light theme while in Arabic RTL and verify zero horizontal overflow too
  await page.locator('.theme-card', { hasText: 'فاتح' }).click()
  const arLightOverflow = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    overflow: document.documentElement.scrollWidth > window.innerWidth
  }))
  check(arLightOverflow.theme === 'light' && !arLightOverflow.overflow, 'Settings screen has zero horizontal overflow in RTL (Light theme)')

  // Verify PUT /app-settings mirrored hm.lang=ar
  const mirroredRes = await fetch(`${MOCK}/api/plugins/hermes-mobile/app-settings`)
  const mirrored = await mirroredRes.json()
  check(mirrored?.settings?.['hm.lang'] === 'ar', `PUT /app-settings mirrors hm.lang=ar (${mirrored?.settings?.['hm.lang']})`)

  // Navigate back to Settings hub and verify Settings -> Models (النماذج) translates its body in Arabic with zero overflow
  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .topbar .title', { hasText: 'الإعدادات' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.set-row', { hasText: 'النماذج' }).first().click()
  await page.locator('.screen .topbar .title', { hasText: 'النماذج' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.models-keys .set-row', { hasText: 'كل المفاتيح' }).waitFor({ state: 'visible', timeout: 5000 })
  const modelsArText = await page.locator('.screen-body').innerText()
  check(
    modelsArText.includes('المحادثات الجديدة تستخدم') &&
      modelsArText.includes('إضافة مزوّد') &&
      modelsArText.includes('عند تعثّر النموذج') &&
      modelsArText.includes('النماذج البديلة') &&
      modelsArText.includes('كل المفاتيح') &&
      !modelsArText.includes('New chats use') &&
      !modelsArText.includes('Add a provider') &&
      !modelsArText.includes('If the model fails') &&
      !modelsArText.includes('Fallback models') &&
      !modelsArText.includes('All keys'),
    'Settings -> Models translates its body (New chats use, Add a provider, If the model fails, Fallback models, All keys) to Arabic'
  )
  // Expand Fallback models in Arabic and check zero horizontal overflow
  await page.locator('.fold-row', { hasText: 'النماذج البديلة' }).click()
  await page.locator('.screen-body', { hasText: 'إضافة نموذج بديل' }).waitFor({ state: 'visible', timeout: 5000 })
  const modelsArOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  check(!modelsArOverflow, 'Settings -> Models screen has zero horizontal overflow in Arabic RTL')

  // Open Add a provider from Models and verify its sections are translated with zero overflow
  await page.locator('.models-add button', { hasText: 'إضافة مزوّد' }).click()
  await page.locator('.screen .topbar .title', { hasText: 'إضافة مزوّد' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.screen-body', { hasText: 'خادمك الخاص' }).waitFor({ state: 'visible', timeout: 5000 })
  const addProvArText = await page.locator('.screen-body').innerText()
  check(
    addProvArText.includes('خادمك الخاص') &&
      addProvArText.includes('إضافة نقطة نهاية متوافقة مع OpenAI') &&
      !addProvArText.includes('Your own server') &&
      !addProvArText.includes('Add an OpenAI-compatible endpoint'),
    'Settings -> Models -> Add a provider translates its sections to Arabic'
  )
  const addProvOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  check(!addProvOverflow, 'Settings -> Models -> Add a provider has zero horizontal overflow in Arabic RTL')
  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .topbar .title', { hasText: 'النماذج' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .topbar .title', { hasText: 'الإعدادات' }).waitFor({ state: 'visible', timeout: 5000 })

  // Verify About & help translates Report a problem to Arabic
  await page.locator('.set-row', { hasText: 'حول ومساعدة' }).first().click()
  await page.locator('.screen .topbar .title', { hasText: 'حول ومساعدة' }).waitFor({ state: 'visible', timeout: 5000 })
  const aboutArText = await page.locator('.screen-body').innerText()
  check(aboutArText.includes('الإبلاغ عن مشكلة'), 'Settings About & help translates "Report a problem" to Arabic')
  await page.locator('.screen .back-btn').click()
  await page.locator('.screen .topbar .title', { hasText: 'الإعدادات' }).waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.screen .back-btn').click()
  const arPlaceholder = await page.locator('.composer textarea').getAttribute('placeholder')
  check(arPlaceholder === 'راسل Hermux', `chat composer placeholder translates to Arabic (${arPlaceholder})`)
  const chatLightRtlOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  check(!chatLightRtlOverflow, 'chat screen has zero horizontal overflow in RTL (Light theme)')

  // Verify RTL & bidi polish: starter prompt chips dir="auto", translated to Arabic (not hardcoded English), side panel bot name dir="auto", model picker alignment
  const suggestionDir = await page.locator('.suggestion').first().getAttribute('dir')
  check(suggestionDir === 'auto', `starter prompt chips use dir="auto" in RTL (${suggestionDir})`)
  const suggestionTexts = await page.locator('.suggestion').allInnerTexts()
  check(
    suggestionTexts.length > 0 &&
      suggestionTexts.some(s => s.includes('ما الموجود في تقويمي اليوم؟') || s.includes('لخّص رسائل بريدي غير المقروءة')) &&
      !suggestionTexts.some(s => s.includes("What's on my calendar today?")),
    `new chat default starter prompt chips translate to Arabic (${JSON.stringify(suggestionTexts)})`
  )

  await page.locator('.topbar .menu-btn').click()
  await page.locator('.drawer.open .bot-btn-name').waitFor({ state: 'visible', timeout: 5000 })
  const botNameDir = await page.locator('.drawer .bot-btn-name').getAttribute('dir')
  check(botNameDir === 'auto', `side panel bot name uses dir="auto" (${botNameDir})`)
  await page.locator('.drawer-backdrop').click({ position: { x: 10, y: 400 } })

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

  // 4. Switch to Spanish (Español) -> LTR + Spanish UI (and restore Default theme)
  await page.locator('.topbar .menu-btn').click()
  await page.getByRole('button', { name: 'الإعدادات' }).click()
  await page.locator('.set-row', { hasText: 'المظهر' }).first().click()
  await page.locator('.theme-card', { hasText: 'افتراضي' }).click()
  await page.locator('.set-row', { hasText: 'اللغة' }).first().click()
  await page.locator('.picker-opt', { hasText: 'Español' }).click()
  await page.locator('.screen .topbar .title', { hasText: 'Apariencia' }).waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})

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

  // 6. Onboarding (SetupFlow) header language picker: visible on Step 1, 简体中文 live switch + reload persistence,
  // Arabic RTL + zero overflow at 320px & 375px in Default dark & Light themes, zero nested backdrop-filter,
  // Android Back closes sheet only, restore English.
  await mock({ unconfigured: true, pluginEnabled: true, drop: 600000 })
  {
    const obCtx = await browser.newContext({ viewport: { width: 320, height: 640 }, locale: 'en-US' })
    const ob = await obCtx.newPage()
    const obErrors = []
    ob.on('pageerror', err => obErrors.push(String(err)))
    await ob.addInitScript(s => { window.__setup = s }, {
      termux: false, runCommand: false, notifications: false, batteryApp: false, batteryTermux: false,
      termuxApi: false, termuxBoot: false, termuxBootStopped: false, shizuku: false,
      canInstall: true, devOptions: false, wirelessDebugging: false, termuxSigner: '', probe: true, startError: '', maker: 'google'
    })
    await ob.addInitScript(nativeShell)
    await ob.goto(WEB, { waitUntil: 'domcontentloaded' })
    await ob.locator('.flow-card-title', { hasText: 'Get the helper apps' }).waitFor({ state: 'visible', timeout: 10_000 })

    const langBtn = ob.locator('.screen.takeover .topbar .setup-lang-btn')
    check(await langBtn.isVisible(), 'onboarding: header language picker button is visible on Step 1')
    const btnCheck320 = await ob.evaluate(() => {
      const btn = document.querySelector('.setup-lang-btn')
      const svg = btn?.querySelector('svg')
      const rect = btn?.getBoundingClientRect()
      return {
        text: btn?.textContent?.trim() || '',
        hasSvg: Boolean(svg),
        fits: Boolean(rect && rect.right <= window.innerWidth + 1 && btn.scrollWidth <= btn.clientWidth + 1),
        overflow: document.documentElement.scrollWidth > window.innerWidth
      }
    })
    check(btnCheck320.text === 'English' && btnCheck320.hasSvg, `onboarding: header button shows SVG globe + "English" (${btnCheck320.text})`)
    check(btnCheck320.fits && !btnCheck320.overflow, 'onboarding: header language button fits without truncation or overflow at 320px')

    // Open sheet, verify 简体中文, zero nested backdrop-filter, no native <select>, Android Back closes only the sheet
    await langBtn.click()
    const sheet = ob.locator('.sheet', { hasText: '简体中文' })
    await sheet.waitFor({ state: 'visible', timeout: 5000 })
    check((await ob.locator('.sheet select').count()) === 0, 'onboarding: language sheet uses custom app Sheet, no native <select>')
    check((await sheet.locator('.picker-opt .set-title', { hasText: /^简体中文$/ }).count()) === 1, 'onboarding: language sheet shows Simplified Chinese as "简体中文"')
    const obNestedBlur = await ob.evaluate(() => {
      const card = document.querySelector('.sheet .picker-card')
      if (!card) return true
      const cs = getComputedStyle(card)
      return (cs.backdropFilter && cs.backdropFilter !== 'none') || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none')
    })
    check(!obNestedBlur, 'onboarding: language sheet uses solid .picker-card with zero nested backdrop-filter')
    await ob.evaluate(() => window.hermesBack())
    await sheet.waitFor({ state: 'detached', timeout: 4000 })
    check(await ob.locator('.screen.takeover').isVisible(), 'onboarding: Android Back closes language sheet without closing onboarding')

    // Switch to 简体中文 -> instant translation + persistence across reload
    await langBtn.click()
    await ob.locator('.sheet .picker-opt', { hasText: '简体中文' }).click()
    await ob.locator('.screen.takeover .topbar .title', { hasText: '设置 Hermux' }).waitFor({ state: 'visible', timeout: 5000 })
    const zhState = await ob.evaluate(() => ({
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      stored: localStorage.getItem('hm.lang'),
      title: document.querySelector('.screen.takeover .topbar .title')?.textContent?.trim() || '',
      btn: document.querySelector('.setup-lang-btn')?.textContent?.trim() || '',
      card: document.querySelector('.flow-card-title')?.textContent?.trim() || ''
    }))
    check(zhState.lang === 'zh' && zhState.dir === 'ltr' && zhState.stored === 'zh', `onboarding: switching to 简体中文 sets lang=zh, dir=ltr, hm.lang=zh (${JSON.stringify(zhState)})`)
    check(zhState.title === '设置 Hermux' && zhState.btn === '简体中文' && zhState.card === '安装辅助应用', `onboarding: header and Step 1 translate to Simplified Chinese (${zhState.title} / ${zhState.btn} / ${zhState.card})`)

    await ob.reload({ waitUntil: 'domcontentloaded' })
    await ob.locator('.flow-card-title', { hasText: '安装辅助应用' }).waitFor({ state: 'visible', timeout: 10_000 })
    const zhReload = await ob.evaluate(() => ({
      lang: document.documentElement.lang,
      title: document.querySelector('.screen.takeover .topbar .title')?.textContent?.trim() || '',
      btn: document.querySelector('.setup-lang-btn')?.textContent?.trim() || ''
    }))
    check(zhReload.lang === 'zh' && zhReload.title === '设置 Hermux' && zhReload.btn === '简体中文', `onboarding: Simplified Chinese persists across reload (${JSON.stringify(zhReload)})`)

    // Switch to العربية -> RTL + zero horizontal overflow at 320px & 375px in Default dark and Light themes
    await langBtn.click()
    await ob.locator('.sheet .picker-opt', { hasText: 'العربية' }).click()
    await ob.locator('.screen.takeover .topbar .title', { hasText: 'إعداد Hermux' }).waitFor({ state: 'visible', timeout: 5000 })
    const arOb = await ob.evaluate(() => ({
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      title: document.querySelector('.screen.takeover .topbar .title')?.textContent?.trim() || '',
      btn: document.querySelector('.setup-lang-btn')?.textContent?.trim() || '',
      card: document.querySelector('.flow-card-title')?.textContent?.trim() || ''
    }))
    check(arOb.dir === 'rtl' && arOb.lang === 'ar', `onboarding: switching to Arabic sets <html dir="rtl" lang="ar"> (${arOb.dir}/${arOb.lang})`)
    check(arOb.title === 'إعداد Hermux' && arOb.btn === 'العربية' && arOb.card === 'تثبيت التطبيقات المساعدة', `onboarding: header and Step 1 translate to Arabic (${arOb.title} / ${arOb.btn} / ${arOb.card})`)

    for (const width of [320, 375]) {
      await ob.setViewportSize({ width, height: 700 })
      for (const theme of ['default', 'light']) {
        await ob.evaluate(th => document.documentElement.setAttribute('data-theme', th), theme)
        const layout = await ob.evaluate(() => {
          const btn = document.querySelector('.setup-lang-btn')
          const rect = btn?.getBoundingClientRect()
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            btnFits: Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1 && btn.scrollWidth <= btn.clientWidth + 1)
          }
        })
        check(!layout.overflow && layout.btnFits, `onboarding Arabic RTL has zero horizontal overflow and clean button fit at ${width}px (${theme} theme)`)
      }
    }

    // Switch back to English -> restores English & LTR cleanly
    await langBtn.click()
    await ob.locator('.sheet .picker-opt', { hasText: /^English$/ }).click()
    await ob.locator('.screen.takeover .topbar .title', { hasText: 'Set up Hermux' }).waitFor({ state: 'visible', timeout: 5000 })
    const backEn = await ob.evaluate(() => ({
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      title: document.querySelector('.screen.takeover .topbar .title')?.textContent?.trim() || '',
      btn: document.querySelector('.setup-lang-btn')?.textContent?.trim() || '',
      card: document.querySelector('.flow-card-title')?.textContent?.trim() || ''
    }))
    check(backEn.dir === 'ltr' && backEn.lang === 'en' && backEn.title === 'Set up Hermux' && backEn.btn === 'English' && backEn.card === 'Get the helper apps', `onboarding: switching back to English restores LTR & English copy (${JSON.stringify(backEn)})`)
    check(obErrors.length === 0, `onboarding: no page errors during language switching (${obErrors.join('; ')})`)
    await obCtx.close()
  }

  await mock({ configured: true, pluginEnabled: true, up: true, appSettings: { at: 0, settings: {} } })
}
