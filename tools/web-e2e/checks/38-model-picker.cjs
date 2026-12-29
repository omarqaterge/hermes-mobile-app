// The chat's model picker: the list kept between opens (shown at once), the live refresh only when due or asked for,
// one refresh at a time, an error with Try again instead of "Loading models…" forever; and Setup check offered when
// the dashboard doesn't answer at all.
const { WEB, calls, rpcs, sleep, check, mock, nativeShell, settingsPage, settingsSection } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
  const home = async () => {
    await pg.goto(WEB + '/')
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  }
  const open = async () => {
    await pg.getByRole('button', { name: 'Add', exact: true }).click()
    await pg.locator('.picker-opt', { hasText: 'mock-model' }).click()
    await pg.locator('.sheet .sheet-title', { hasText: 'Model' }).waitFor({ timeout: 5000 })
  }
  const close = async () => {
    await pg.mouse.click(187, 20) // the backdrop above the sheet
    await pg.locator('.sheet .sheet-title', { hasText: 'Model' }).waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
  }
  const live = () => rpcs('model.options').filter(c => c.params && c.params.refresh).length
  const plain = () => rpcs('model.options').filter(c => !(c.params && c.params.refresh)).length

  await mock({ models: { mark: true, fail: false } })
  await home()
  await pg.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))
  await home()

  // First open: nothing kept yet, so the live list is asked for and replaces Hermes's cached catalog.
  const live0 = live()
  await open()
  await pg.locator('.model-row', { hasText: 'mock-live' }).waitFor({ timeout: 5000 }).then(() => check(true, 'model picker: the live list arrives on the first open'), () => check(false, 'model picker: the live list arrives on the first open'))
  check(live() - live0 === 1, `model picker: one live refresh on the first open (${live() - live0})`)
  const kept = await pg.evaluate(() => JSON.parse(localStorage.getItem('hm.modelOptions.v1') || '{}'))
  check(kept.default && kept.default.list.providers[0].models.includes('mock-live') && kept.default.liveAt > 0, 'model picker: the live list is kept for the profile')
  check(!JSON.stringify(kept).includes('pricing'), 'model picker: the kept copy holds only what the picker draws')
  await close()

  // Second open: the kept list shows at once, Hermes's plain read runs, no second live refresh within 10 minutes.
  const live1 = live(), plain1 = plain()
  await mock({ models: { delay: 1500 } }) // Hermes takes a while to build the list, as on a phone
  await open()
  check((await pg.locator('.model-row', { hasText: 'mock-live' }).count()) === 1, 'model picker: a re-open shows the kept list at once')
  check((await pg.getByText('Loading models…').count()) === 0, 'model picker: no "Loading models…" when a list is kept')
  await sleep(1900)
  await mock({ models: { delay: 0 } })
  check(live() === live1, `model picker: no live refresh on a re-open soon after (${live() - live1})`)
  check(plain() - plain1 === 1, `model picker: the plain read still runs on a re-open (${plain() - plain1})`)
  // Hermes's answer is what counts: its plain read (here without the live-only model) replaces the kept list.
  check((await pg.locator('.model-row', { hasText: 'mock-live' }).count()) === 0 && (await pg.locator('.model-row', { hasText: 'mock-sonnet' }).count()) >= 1, 'model picker: Hermes’s answer replaces the kept list')
  // Refresh: asks for the live list now, with no duplicate footer "Refresh the list" button.
  check((await pg.getByRole('button', { name: 'Refresh the list' }).count()) === 0, 'model picker: no duplicate footer Refresh the list button')
  await pg.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && live() === live1; i++) await sleep(100)
  check(live() - live1 === 1, `model picker: Refresh asks for the live list (${live() - live1})`)
  await pg.locator('.sheet .model-refresh-btn:not([disabled])').waitFor({ timeout: 5000 }).then(() => check(true, 'model picker: Refresh comes back when the refresh is done'), () => check(false, 'model picker: Refresh comes back when the refresh is done'))
  await close()

  // A sign-in or key change makes the next open ask for the live list again.
  await pg.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('hm.modelOptions.v1') || '{}')
    all.default.liveAt = Date.now() - 11 * 60_000 // more than 10 minutes old
    localStorage.setItem('hm.modelOptions.v1', JSON.stringify(all))
  })
  const live2 = live()
  await open()
  for (let i = 0; i < 30 && live() === live2; i++) await sleep(100)
  check(live() - live2 === 1, `model picker: a list older than 10 minutes is refreshed on open (${live() - live2})`)
  await close()

  // Hermes can't build the list and nothing is kept: an error with Try again, not "Loading models…" for ever.
  await mock({ models: { fail: true } })
  await pg.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))
  await open()
  const err = pg.locator('.sheet .load-error')
  await err.waitFor({ timeout: 5000 }).then(() => check(true, 'model picker: a failed load shows an error'), () => check(false, 'model picker: a failed load shows an error'))
  check(/model catalog unavailable/.test((await err.textContent().catch(() => '')) || ''), 'model picker: the error says Hermes’s reason')
  check((await err.getByRole('button', { name: 'Report a problem' }).count()) === 1, 'model picker: the error offers Report a problem')
  check((await err.getByRole('button', { name: 'Setup check' }).count()) === 0, 'model picker: no Setup check for an error Hermes answered')
  await mock({ models: { fail: false } })
  await err.getByRole('button', { name: 'Try again' }).click()
  await pg.locator('.model-row', { hasText: 'mock-sonnet' }).first().waitFor({ timeout: 5000 }).then(() => check(true, 'model picker: Try again loads the list'), () => check(false, 'model picker: Try again loads the list'))
  check((await pg.locator('.sheet .load-error').count()) === 0, 'model picker: the error goes once the list is there')
  await close()
  await mock({ models: { mark: false, fail: false, delay: 0 } })
  await pg.close()

  // In the app, a dashboard that doesn't answer at all ("Hermux unreachable"): the error offers Setup check, which
  // opens like its other links (Back from it goes to the chat).
  const sp = await browser.newPage({ viewport: { width: 375, height: 812 } })
  await sp.addInitScript(nativeShell)
  await sp.addInitScript(() => {
    const real = window.HermesAndroid.httpAsync
    window.HermesAndroid.httpAsync = (key, id, m, p, b) => {
      if (window.__httpDown && p.startsWith(window.__httpDown)) return setTimeout(() => window.__hmHttp(id, 0, "Hermes isn't answering"), 20)
      return real(key, id, m, p, b)
    }
  })
  await sp.goto(WEB + '/')
  await sp.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  await sp.evaluate(() => (window.__httpDown = '/api/'))
  await sp.getByRole('button', { name: /^Sessions/ }).click()
  await sp.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsPage(sp, 'Models')
  const down = sp.locator('.load-error', { hasText: 'Hermux unreachable' }).first()
  await down.waitFor({ timeout: 8000 }).then(() => check(true, 'unreachable: Models shows Hermux unreachable'), () => check(false, 'unreachable: Models shows Hermux unreachable'))
  await down.getByRole('button', { name: 'Setup check' }).click({ timeout: 3000 }).then(() => check(true, 'unreachable: the error offers Setup check'), () => check(false, 'unreachable: the error offers Setup check'))
  await sp.evaluate(() => (window.__httpDown = ''))
  await sp.locator('.topbar .title', { hasText: /^Setup check$/ }).first().waitFor({ timeout: 5000 }).then(() => check(true, 'unreachable: Setup check opens'), () => check(false, 'unreachable: Setup check opens'))
  await sp.close()

  // Dynamic catalog UX, battery discipline, and redesign glass/no-nested-blur discipline:
  // (1) Top Refresh button beside Search models…, (2) defer automatic live refresh while a chat reply is working
  // while keeping manual Refresh immediate, (3) 24-model per-provider DOM cap with "Show all N models" + full search,
  // (4) no nested backdrop-filter on .model-refresh-btn / .model-more-btn inside .sheet.
  const httpLive = () => calls().filter(c => c.path === '/api/model/options' && String(c.query || '').includes('refresh=true')).length
  const dyn = await browser.newPage({ viewport: { width: 375, height: 812 } })
  const openChatModelSheet = async () => {
    await dyn.getByRole('button', { name: 'Add', exact: true }).click()
    await dyn.locator('.picker-opt', { hasText: 'mock-model' }).click()
    await dyn.locator('.sheet .sheet-title', { hasText: 'Model' }).waitFor({ timeout: 5000 })
  }
  const closeChatModelSheet = async () => {
    await dyn.mouse.click(187, 20)
    await dyn.locator('.sheet .sheet-title', { hasText: 'Model' }).waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
  }

  await mock({ models: { mark: true, fail: false, delay: 0, extraCount: 30 } })
  await dyn.goto(WEB + '/')
  await dyn.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  await dyn.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))

  // Open on idle chat -> 33 models total (mock-model, mock-sonnet, 30 extras, mock-live), capped at 24 initially.
  await openChatModelSheet()
  await dyn.getByRole('button', { name: /^Show all 33 models$/ }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'model picker: caps large provider list at 24 and offers Show all N models'),
    () => check(false, 'model picker: caps large provider list at 24 and offers Show all N models')
  )
  check((await dyn.locator('.sheet .model-row').count()) === 24, `model picker: renders 24 rows before expand (${await dyn.locator('.sheet .model-row').count()})`)
  {
    const glassInfo = await dyn.locator('.sheet').evaluate(el => {
      const btn = el.querySelector('.model-refresh-btn')
      const more = el.querySelector('.model-more-btn')
      const bs = btn ? getComputedStyle(btn) : null
      const ms = more ? getComputedStyle(more) : null
      return {
        btnBackdrop: bs ? (bs.backdropFilter || bs.webkitBackdropFilter || 'none') : 'missing',
        moreBackdrop: ms ? (ms.backdropFilter || ms.webkitBackdropFilter || 'none') : 'missing',
        overflow: el.scrollWidth > el.clientWidth + 1
      }
    })
    check(glassInfo.btnBackdrop === 'none' && glassInfo.moreBackdrop === 'none' && !glassInfo.overflow, `model picker: no nested backdrop-filter on refresh/more buttons and no overflow (${JSON.stringify(glassInfo)})`)
  }
  // Search matches models past the 24-row cap immediately.
  await dyn.locator('.sheet input.search').fill('mock-extra-30')
  await dyn.locator('.sheet .model-row', { hasText: 'mock-extra-30' }).waitFor({ timeout: 3000 }).then(
    () => check(true, 'model picker: search finds models beyond the 24-row cap'),
    () => check(false, 'model picker: search finds models beyond the 24-row cap')
  )
  await dyn.locator('.sheet input.search').fill('')
  // Expand with "Show all 33 models".
  await dyn.getByRole('button', { name: /^Show all 33 models$/ }).click()
  check((await dyn.locator('.sheet .model-row').count()) === 33, `model picker: Show all expands to every model (${await dyn.locator('.sheet .model-row').count()})`)

  // Top Refresh button triggers live refresh without scrolling to the footer.
  const topLive0 = live()
  await dyn.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && live() === topLive0; i++) await sleep(100)
  check(live() - topLive0 === 1, `model picker: top Refresh models button triggers live refresh (${live() - topLive0})`)
  await closeChatModelSheet()

  // Open a working/streaming chat (s-run) with a stale cache: automatic live refresh is deferred, manual Refresh still works.
  await dyn.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))
  await dyn.getByRole('button', { name: /^Sessions/ }).click()
  await dyn.locator('.session-row', { hasText: 'Running chat' }).first().click()
  await dyn.locator('.status-line').waitFor({ timeout: 5000 })
  const workLive0 = live()
  await openChatModelSheet()
  await dyn.locator('.sheet .model-row').first().waitFor({ timeout: 5000 })
  // Fixed wait required to verify that no automatic live refresh fires while the chat is working.
  await sleep(250)
  check(live() === workLive0, `model picker: defers automatic live refresh while a chat reply is working (${live() - workLive0})`)
  await dyn.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && live() === workLive0; i++) await sleep(100)
  check(live() - workLive0 === 1, `model picker: manual Refresh models still works while a reply is working (${live() - workLive0})`)
  await closeChatModelSheet()

  // Settings ModelPicker (Settings → Models → New chats use): opens cleanly with top Refresh button, no duplicate
  // footer "Refresh the list" button, 24-model cap + expansion + no nested blur.
  await dyn.getByRole('button', { name: /^Sessions/ }).click()
  await dyn.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsPage(dyn, 'Models')
  await settingsSection(dyn, /^New chats use$/).getByRole('button').first().click()
  await dyn.locator('.sheet .sheet-title', { hasText: 'Model ·' }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'settings model picker: New chats use row opens ModelPicker'),
    () => check(false, 'settings model picker: New chats use row opens ModelPicker')
  )
  // Before manual Refresh, the plain read returns 32 models (without mock-live) and replaces the 33-model cache.
  await dyn.getByRole('button', { name: /^Show all (32|33) models$/ }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'settings model picker: caps large provider list at 24'),
    () => check(false, 'settings model picker: caps large provider list at 24')
  )
  check((await dyn.locator('.sheet .picker-opt').count()) === 24, `settings model picker: renders 24 rows before expand (${await dyn.locator('.sheet .picker-opt').count()})`)
  check((await dyn.getByRole('button', { name: 'Refresh the list' }).count()) === 0, 'settings model picker: no duplicate footer Refresh the list button')
  {
    const btnBackdrop = await dyn.locator('.sheet .model-refresh-btn').evaluate(el => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || 'none')
    check(btnBackdrop === 'none', `settings model picker: no nested backdrop-filter on .model-refresh-btn (${btnBackdrop})`)
  }
  const setLive0 = httpLive()
  await dyn.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && httpLive() === setLive0; i++) await sleep(100)
  check(httpLive() - setLive0 === 1, `settings model picker: top Refresh models button triggers live refresh (${httpLive() - setLive0})`)
  await dyn.locator('.sheet .model-refresh-btn:not([disabled])').waitFor({ timeout: 5000 }).then(
    () => check(true, 'settings model picker: Refresh comes back when the refresh is done'),
    () => check(false, 'settings model picker: Refresh comes back when the refresh is done')
  )
  await dyn.getByRole('button', { name: /^Show all 33 models$/ }).click()
  check((await dyn.locator('.sheet .picker-opt').count()) === 33, `settings model picker: Show all expands to every model (${await dyn.locator('.sheet .picker-opt').count()})`)

  await mock({ models: { mark: false, fail: false, delay: 0, extraCount: 0 } })
  await dyn.close()
}
