// Survive APK reinstall without in-app uninstall: safe UI settings mirror to /app-settings
// and auto-restore on fresh connect, while security keys (hm.yolo.v1) are never mirrored or restored.
const { WEB, MOCK, check, mock, settingsPage } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t

  await mock({ configured: true, pluginEnabled: true, appSettings: { at: 0, settings: {} } })

  // 1. Established install: star a model, change theme, text size, glass, animations, and plant hm.yolo.v1.
  const ctx1 = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const p1 = await ctx1.newPage()
  await p1.addInitScript(() => {
    localStorage.setItem('hm.connectedOnce', '1')
    localStorage.setItem('hm.welcomeDone', '1')
    localStorage.setItem('hm.setupFlowDone', '1')
    localStorage.setItem('hm.yolo.v1', '{"s-1":true}')
  })
  await p1.goto(WEB, { waitUntil: 'domcontentloaded' })
  await p1.getByPlaceholder('Message Hermux').waitFor({ timeout: 10_000 })

  // Star a model in the model picker
  await p1.getByRole('button', { name: /Model:/ }).click()
  await p1.locator('.sheet .star-btn').first().waitFor({ timeout: 8000 })
  await p1.locator('.sheet .star-btn').first().click()
  await p1.mouse.click(187, 20) // close model sheet

  // Open Settings -> Appearance, pick OLED black, 120% text size, turn off Glass effects, pick Reduced animations
  await p1.getByRole('button', { name: /^Sessions/ }).click()
  await p1.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsPage(p1, 'Appearance')

  const putDone = p1.waitForResponse(
    r => r.url().includes('/api/plugins/hermes-mobile/app-settings') && r.request().method() === 'PUT' && r.status() === 200,
    { timeout: 6000 }
  )
  await p1.getByRole('button', { name: /^OLED black/ }).click()
  await p1.getByRole('button', { name: '120%', exact: true }).click()
  await p1.getByRole('switch', { name: 'Glass effects' }).click()
  await p1.getByRole('button', { name: 'Reduced', exact: true }).click()
  await putDone

  const r = await fetch(`${MOCK}/api/plugins/hermes-mobile/app-settings`)
  const mirrored = await r.json()

  check(mirrored.at > 0, 'changing appearance settings mirrors to /app-settings')
  check(mirrored?.settings?.['hm.theme'] === 'oled', 'mirrored payload includes hm.theme=oled')
  check(mirrored?.settings?.['hm.textScale'] === '1.2', 'mirrored payload includes hm.textScale=1.2')
  check(mirrored?.settings?.['hm.glass'] === '0', 'mirrored payload includes hm.glass=0')
  check(mirrored?.settings?.['hm.motion'] === 'reduced', 'mirrored payload includes hm.motion=reduced')
  check(mirrored?.settings?.['hm.modelBar'] === 'open', 'mirrored payload includes hm.modelBar=open')
  check(typeof mirrored?.settings?.['hm.favModels.v1'] === 'string' && JSON.parse(mirrored.settings['hm.favModels.v1']).length > 0, 'mirrored payload includes starred favourite model')
  check(!('hm.yolo.v1' in (mirrored?.settings || {})), 'hm.yolo.v1 is never mirrored to /app-settings')

  await ctx1.close()

  // 2. Simulate fresh APK reinstall (empty localStorage — clear after context init scripts) connecting to the same Hermes.
  const ctx2 = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const p2 = await ctx2.newPage()
  await p2.addInitScript(() => {
    localStorage.clear()
  })
  await p2.goto(WEB, { waitUntil: 'domcontentloaded' })

  const toastSeen = await p2
    .locator('.toast', { hasText: 'Your Hermux settings were restored.' })
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  check(toastSeen, 'fresh reinstall shows "Your Hermux settings were restored." toast')

  const restored = await p2.evaluate(() => ({
    themeAttr: document.documentElement.dataset.theme,
    glassAttr: document.documentElement.dataset.glass,
    motionAttr: document.documentElement.dataset.motion,
    scaleVar: document.documentElement.style.getPropertyValue('--scale'),
    lsTheme: localStorage.getItem('hm.theme'),
    lsScale: localStorage.getItem('hm.textScale'),
    lsGlass: localStorage.getItem('hm.glass'),
    lsMotion: localStorage.getItem('hm.motion'),
    lsModelBar: localStorage.getItem('hm.modelBar'),
    lsFavs: localStorage.getItem('hm.favModels.v1'),
    lsSynced: localStorage.getItem('hm.settingsSynced.v1'),
    lsYolo: localStorage.getItem('hm.yolo.v1')
  }))

  check(restored.themeAttr === 'oled' && restored.lsTheme === 'oled', 'OLED theme restored and applied immediately after reinstall')
  check(restored.scaleVar === '1.2' && restored.lsScale === '1.2', '120% text size restored and applied immediately after reinstall')
  check(restored.glassAttr === 'off' && restored.lsGlass === '0', 'Glass effects off restored and applied immediately after reinstall')
  check(restored.motionAttr === 'reduced' && restored.lsMotion === 'reduced', 'Reduced animations restored and applied immediately after reinstall')
  check(restored.lsModelBar === 'open', 'Model bar setting restored after reinstall')
  check(Boolean(restored.lsFavs && JSON.parse(restored.lsFavs).length > 0), 'starred favourite models restored after reinstall')
  check(Boolean(restored.lsSynced), 'hm.settingsSynced.v1 marked after restore')
  check(restored.lsYolo === null, 'hm.yolo.v1 is not restored after reinstall')

  await ctx2.close()
  await mock({ appSettings: { at: 0, settings: {} } })
}
