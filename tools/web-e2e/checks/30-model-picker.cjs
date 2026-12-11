// The chat and Settings model pickers: the list kept between opens (shown at once), the live refresh only when due or
// asked for, one refresh at a time, an error with Try again instead of "Loading models…" forever; and Setup check
// offered when the dashboard doesn't answer at all.
const { WEB, calls, rpcs, sleep, check, mock, nativeShell } = require('../lib.cjs')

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
  check((await mock({ models: { delay: 1e9 } })).status === 400, 'model picker mock: rejects models.delay above the bound')
  check((await mock({ models: { delay: -1 } })).status === 400, 'model picker mock: rejects negative models.delay')
  check((await mock({ models: { delay: '1000' } })).status === 400, 'model picker mock: rejects non-numeric models.delay')
  await mock({ models: { mark: false, fail: false, delay: 0 } })
  await pg.close()

  // In the app, a dashboard that doesn't answer at all ("Hermux unreachable"): the error offers Setup check, whose Back
  // returns to Settings.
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
  await sp.evaluate(() => (window.__httpDown = '/api/config'))
  await sp.getByRole('button', { name: /^Sessions/ }).click()
  await sp.locator('.nav-tile', { hasText: 'Settings' }).click()
  await sp.locator('.set-row', { hasText: 'Model providers' }).click()
  const down = sp.locator('.load-error', { hasText: 'Hermux unreachable' }).first()
  await down.waitFor({ timeout: 8000 }).then(() => check(true, 'unreachable: Model providers shows Hermux unreachable'), () => check(false, 'unreachable: Model providers shows Hermux unreachable'))
  await down.getByRole('button', { name: 'Setup check' }).click({ timeout: 3000 }).then(() => check(true, 'unreachable: the error offers Setup check'), () => check(false, 'unreachable: the error offers Setup check'))
  await sp.locator('.screen-title, .title', { hasText: 'Setup check' }).first().waitFor({ timeout: 5000 }).then(() => check(true, 'unreachable: Setup check opens'), () => check(false, 'unreachable: Setup check opens'))
  await sp.evaluate(() => (window.__httpDown = ''))
  await sp.locator('.screen', { has: sp.locator('.topbar .title', { hasText: /^Setup check$/ }) }).locator('.back-btn').click()
  await sp.locator('.set-row', { hasText: 'Model providers' }).waitFor({ timeout: 5000 }).then(() => check(true, 'unreachable: Back from Setup check returns to Settings'), () => check(false, 'unreachable: Back from Setup check returns to Settings'))
  await sp.close()

  // Settings → Default models picker: shares hm.modelOptions.v1 with the chat picker, opens at once with the kept list,
  // refreshes only when due or on "Refresh", and shows LoadError + Try again on failure.
  const dp = await browser.newPage({ viewport: { width: 375, height: 812 } })
  const httpLive = () => calls().filter(c => c.path === '/api/model/options' && /refresh=true/.test(c.query || '')).length
  const httpPlain = () => calls().filter(c => c.path === '/api/model/options' && !/refresh=true/.test(c.query || '')).length
  const openSettingsPicker = async () => {
    await dp.locator('.set-row', { hasText: 'Set one model for all bots' }).click()
    await dp.locator('.sheet .sheet-title', { hasText: 'Model ·' }).waitFor({ timeout: 5000 })
  }
  const closeSettingsPicker = async () => {
    await dp.mouse.click(187, 20)
    await dp.locator('.sheet .sheet-title', { hasText: 'Model ·' }).waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
  }
  await mock({ models: { mark: true, fail: false, delay: 0 } })
  await dp.goto(WEB + '/')
  await dp.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  await dp.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))
  await dp.getByRole('button', { name: /^Sessions/ }).click()
  await dp.locator('.nav-tile', { hasText: 'Settings' }).click()
  await dp.locator('.set-row', { hasText: 'Default models' }).click()
  await dp.locator('.set-row', { hasText: 'Set one model for all bots' }).waitFor({ timeout: 5000 })

  const hLive0 = httpLive()
  await openSettingsPicker()
  await dp.locator('.picker-opt', { hasText: 'mock-live' }).waitFor({ timeout: 5000 }).then(() => check(true, 'settings model picker: live list arrives on first open'), () => check(false, 'settings model picker: live list arrives on first open'))
  check(httpLive() - hLive0 === 1, `settings model picker: one live refresh on first open (${httpLive() - hLive0})`)
  await closeSettingsPicker()

  // Re-open with a slow plain read: shows kept list at once, no second live refresh within 10 minutes, plain read replaces it.
  const hLive1 = httpLive(), hPlain1 = httpPlain()
  await mock({ models: { delay: 1500 } })
  await openSettingsPicker()
  check((await dp.locator('.picker-opt', { hasText: 'mock-live' }).count()) === 1, 'settings model picker: re-open shows the kept list at once')
  check((await dp.getByText('Loading models…').count()) === 0, 'settings model picker: no "Loading models…" when a list is kept')
  await dp.locator('.picker-opt', { hasText: 'mock-live' }).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  await mock({ models: { delay: 0 } })
  check(httpLive() === hLive1, `settings model picker: no live refresh on re-open soon after (${httpLive() - hLive1})`)
  check(httpPlain() - hPlain1 === 1, `settings model picker: plain read still runs on re-open (${httpPlain() - hPlain1})`)
  check((await dp.locator('.picker-opt', { hasText: 'mock-live' }).count()) === 0 && (await dp.locator('.picker-opt', { hasText: 'mock-sonnet' }).count()) >= 1, 'settings model picker: Hermes’s answer replaces the kept list')

  // Refresh asks for the live list now, with no duplicate footer "Refresh the list" button.
  check((await dp.getByRole('button', { name: 'Refresh the list' }).count()) === 0, 'settings model picker: no duplicate footer Refresh the list button')
  await dp.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && httpLive() === hLive1; i++) await sleep(100)
  check(httpLive() - hLive1 === 1, `settings model picker: Refresh asks for the live list (${httpLive() - hLive1})`)
  await dp.locator('.picker-opt', { hasText: 'mock-live' }).waitFor({ timeout: 5000 }).then(() => check(true, 'settings model picker: live list arrives on Refresh'), () => check(false, 'settings model picker: live list arrives on Refresh'))
  await closeSettingsPicker()

  // Failure with nothing kept: LoadError with Try again and Report a problem.
  await mock({ models: { fail: true } })
  await dp.evaluate(() => localStorage.removeItem('hm.modelOptions.v1'))
  await openSettingsPicker()
  const serr = dp.locator('.sheet .load-error')
  await serr.waitFor({ timeout: 5000 }).then(() => check(true, 'settings model picker: failed load shows LoadError'), () => check(false, 'settings model picker: failed load shows LoadError'))
  check(/model catalog unavailable/.test((await serr.textContent().catch(() => '')) || ''), 'settings model picker: error says Hermes’s reason')
  check((await serr.getByRole('button', { name: 'Report a problem' }).count()) === 1, 'settings model picker: error offers Report a problem')
  await mock({ models: { fail: false } })
  await serr.getByRole('button', { name: 'Try again' }).click()
  await dp.locator('.picker-opt', { hasText: 'mock-sonnet' }).first().waitFor({ timeout: 5000 }).then(() => check(true, 'settings model picker: Try again loads the list'), () => check(false, 'settings model picker: Try again loads the list'))
  check((await dp.locator('.sheet .load-error').count()) === 0, 'settings model picker: error clears once the list is there')
  await closeSettingsPicker()
  await mock({ models: { mark: false, fail: false, delay: 0, extraCount: 0 } })
  await dp.close()

  // Dynamic catalog UX & battery discipline:
  // (1) Top Refresh button beside Search models…, (2) defer automatic live refresh while a chat reply is working
  // while keeping manual Refresh immediate, (3) 24-model per-provider DOM cap with "Show all N models" + full search.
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

  // Settings ModelPicker: top Refresh button + 24-model cap + expansion.
  await dyn.getByRole('button', { name: /^Sessions/ }).click()
  await dyn.locator('.nav-tile', { hasText: 'Settings' }).click()
  await dyn.locator('.set-row', { hasText: 'Default models' }).click()
  await dyn.locator('.set-row', { hasText: 'Set one model for all bots' }).click()
  await dyn.locator('.sheet .sheet-title', { hasText: 'Model ·' }).waitFor({ timeout: 5000 })
  await dyn.getByRole('button', { name: /^Show all 33 models$/ }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'settings model picker: caps large provider list at 24'),
    () => check(false, 'settings model picker: caps large provider list at 24')
  )
  check((await dyn.locator('.sheet .picker-opt').count()) === 24, `settings model picker: renders 24 rows before expand (${await dyn.locator('.sheet .picker-opt').count()})`)
  const setLive0 = httpLive()
  await dyn.getByRole('button', { name: 'Refresh models' }).click()
  for (let i = 0; i < 30 && httpLive() === setLive0; i++) await sleep(100)
  check(httpLive() - setLive0 === 1, `settings model picker: top Refresh models button triggers live refresh (${httpLive() - setLive0})`)
  await dyn.getByRole('button', { name: /^Show all 33 models$/ }).click()
  check((await dyn.locator('.sheet .picker-opt').count()) === 33, `settings model picker: Show all expands to every model (${await dyn.locator('.sheet .picker-opt').count()})`)

  await mock({ models: { mark: false, fail: false, delay: 0, extraCount: 0 } })
  await dyn.close()
}
