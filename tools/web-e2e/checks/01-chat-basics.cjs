// Start-up marks, the model picked before the first message, the context ring, access modes, model picker.
const fs = require('fs')
const { WEB, LOG, calls, rpcs, sleep, check, mock, png, settingsPage, expectIdle } = require('../lib.cjs')

module.exports = async t => {
  const { page } = t
  {
    const stages = await page.evaluate(() => (JSON.parse(localStorage.getItem('hm.boot.v1') || '{}').marks || []).map(m => m[0]))
    check(['script', 'painted', 'socket', 'sessions'].every(s => stages.includes(s)), `start-up timing marks recorded (${stages.join(', ')})`)
    // index.html's old-WebView note relies on this flag: without it an old WebView would show "can't start"
    check(await page.evaluate(() => window.__hmRan === true), 'app start flag set (no old-WebView note)')
  }

  {
    // the empty new-chat screen shows the Hermux mark (an SVG, not the ☤ font glyph that looked different per phone)
    const m = await page.evaluate(() => { const e = document.querySelector('.empty svg.logo'); const r = e && e.getBoundingClientRect(); return e && { label: e.getAttribute('aria-label'), w: r.width, paths: e.querySelectorAll('path').length } })
    check(m && m.label === 'Hermux' && m.w > 60 && m.paths > 20, `empty chat shows the Hermux mark as an SVG (${JSON.stringify(m)})`)
    check(!(await page.locator('.empty .logo', { hasText: '☤' }).count()), 'empty chat no longer uses the ☤ text glyph')
    // the context ring is there before anything is known: an empty ring, not a missing one
    check((await page.locator('.ctx-ring').getAttribute('aria-label').catch(() => null)) === 'Context not known yet. Show details', 'a new chat shows an empty context ring')
  }

  // ── model picked before the first message: the chat is created with it (no switch, so no model-switch marker
  //    in Hermes's history that would swallow the first message) ──
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('.picker-opt', { hasText: 'mock-model' }).click()
  await page.locator('.row', { hasText: 'mock-sonnet' }).click()
  await page.getByPlaceholder('Message Hermux').fill('which model?')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.user .bubble', { hasText: 'which model?' }).waitFor({ timeout: 5000 })
  for (let i = 0; i < 30 && !rpcs('prompt.submit').length; i++) await sleep(100)
  {
    const cr = rpcs('session.create'), sets = rpcs('config.set').filter(c => c.params.key === 'model'), sub = rpcs('prompt.submit')
    check(cr.length === 1 && cr[0].params.model === 'mock-sonnet' && cr[0].params.provider === 'mock', `new chat is created with the picked model (${JSON.stringify(cr.map(c => c.params))})`)
    check(sets.length === 0, 'no config.set model on a chat with no messages')
    check(sub.length === 1 && sub[0].params.session_id === 'rt-new-m1', `the message goes to that chat (${JSON.stringify(sub.map(c => c.params.session_id))})`)
  }
  // ── /yolo goes through config.set (in-process, like Desktop), never the slash worker ──
  await page.locator('.msg.assistant', { hasText: 'OK' }).first().waitFor({ timeout: 5000 })
  // ── context ring: shows after the first turn, the sheet lists tokens, cost and cache hits ──
  {
    const ring = page.locator('.ctx-ring')
    await page.locator('.ctx-ring[aria-label="Context 10% used. Show details"]').waitFor({ timeout: 5000 }).catch(() => {})
    check(!/ctx \d/.test(await page.locator('.msg.assistant').last().innerText()), 'the reply stats no longer repeat the context fill')
    check((await ring.getAttribute('aria-label')) === 'Context 10% used. Show details', 'ring shows 10% after the first turn')
    const box = await ring.boundingBox(), rowBox = await page.locator('.model-row').boundingBox()
    check(box && rowBox && box.x + box.width <= rowBox.x + rowBox.width + 1 && box.x >= 0, 'ring sits inside the model row')
    await ring.click()
    const sheet = page.locator('.sheet', { hasText: 'Context window' })
    await sheet.waitFor({ timeout: 3000 }).catch(() => {})
    const txt = await sheet.innerText().catch(() => '')
    check(txt.includes('100 of 1,000 tokens'), `context sheet shows tokens (${JSON.stringify(txt.slice(0, 120))})`)
    check(txt.includes('Cost: $0.0123') && txt.includes('Cache hits: 63%') && txt.includes('input 1,200 · output 340'), 'context sheet shows cost, cache hits and token split')
    await page.evaluate(() => window.hermesBack())
    await sleep(300)
    check((await page.locator('.sheet', { hasText: 'Context window' }).count()) === 0, 'Android Back closes the context sheet')
  }
  await page.getByPlaceholder('Message Hermux').fill('/yolo')
  await page.getByRole('button', { name: 'Send' }).click()
  await sleep(500)
  check(rpcs('config.set').some(c => c.params.key === 'yolo' && c.params.value === '1' && c.params.session_id === 'rt-new-m1'), '/yolo → config.set yolo=1 on this chat')
  check(!rpcs('slash.exec').some(c => /^yolo\b/.test(c.params.command || '')), '/yolo never reaches slash.exec')
  check((await page.getByText('Full access on').count()) > 0, '/yolo shows a notice')
  check((await page.locator('.model-row').getByRole('button', { name: /Full access is on/ }).filter({ has: page.locator('svg') }).count()) === 1 && (await page.locator('.model-row .auto-btn.full').innerText()).trim() === '' && (await page.locator('.model-row .auto-btn.full').getAttribute('data-access-icon')) === 'zap', 'the Auto button beside the model chip shows the Full access icon only')
  check((await page.locator('.yolo-chip').count()) === 0, 'no separate Full access chip any more')
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')['s-new-m1'] === true), 'YOLO remembered for this chat (re-applied on resume)')
  await page.locator('.auto-btn').click()
  await page.getByText('Off', { exact: true }).click()
  await sleep(400)
  check(rpcs('config.set').some(c => c.params.key === 'yolo' && c.params.value === '0'), 'Auto button → Off turns YOLO off')
  check((await page.locator('.auto-btn.off svg').count()) === 1 && (await page.locator('.auto-btn.off').innerText()).trim() === '' && (await page.locator('.auto-btn.off').getAttribute('data-access-icon')) === 'hand', 'button back to Off hand icon after off')
  check(await page.evaluate(() => !JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')['s-new-m1']), 'YOLO forgotten for this chat after off')
  // ── the Auto button beside the model chip: Auto access (plugin list first, then /yolo) and Full access (warning first) ──
  {
    const autoPuts = () => calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/auto')
    const yolos = () => rpcs('config.set').filter(c => c.params.key === 'yolo')
    // the model row fits a 360 px phone and a tablet without overflowing, even with a long model name (it ellipsizes, Auto never shrinks)
    const rowFits = async state => {
      const vp = page.viewportSize()
      for (const width of [360, 1024]) {
        await page.setViewportSize({ width, height: vp.height })
        await sleep(200)
        const fit = await page.evaluate(() => {
          const row = document.querySelector('.model-row'), r = row.getBoundingClientRect(), btn = row.querySelector('.auto-btn')
          row.querySelector('.model-chip-name').textContent = 'provider/a-very-long-model-name-that-has-to-ellipsize-20261102' // forces the chip to shrink
          return {
            overflow: row.scrollWidth > row.clientWidth + 1,
            inside: [...row.children].every(c => { const b = c.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 }),
            clipped: btn.scrollWidth > btn.clientWidth + 1
          }
        })
        check(!fit.overflow && fit.inside && !fit.clipped, `model row fits at ${width} px in ${state} (${JSON.stringify(fit)})`)
      }
      await page.setViewportSize(vp)
    }
    check((await page.locator('.model-row .auto-btn.off svg').count()) === 1 && (await page.locator('.model-row .auto-btn.off').innerText()).trim() === '', 'Auto button in the composer\'s model row, off')
    check((await page.locator('.topbar .auto-btn').count()) === 0, 'no Auto button in the header')
    {
      // right after the model chip, same chip height
      const chip = await page.locator('.model-chip').boundingBox(), btn = await page.locator('.auto-btn').boundingBox()
      check(chip && btn && btn.x >= chip.x + chip.width && btn.x - (chip.x + chip.width) < 12 && Math.abs(btn.height - chip.height) <= 2, `Auto sits right after the model chip, same height (${JSON.stringify([chip, btn])})`)
      await rowFits('off')
    }
    await page.locator('.auto-btn').click()
    await page.getByText('Auto access', { exact: true }).click()
    await sleep(500)
    const put = autoPuts().pop(), y = yolos().pop()
    check(put && put.body.session === 's-new-m1' && put.body.mode === 'auto', `Auto access tells the plugin this chat's id (${JSON.stringify(put && put.body)})`)
    check(put && y && y.params.value === '1' && put.t <= y.t, 'the plugin list is written BEFORE /yolo goes on')
    check((await page.locator('.auto-btn.auto').count()) === 1, 'button shows Auto access')
    check((await page.locator('.auto-btn.auto').innerText()).trim() === '' && (await page.locator('.auto-btn.auto').getAttribute('data-access-icon')) === 'shield', 'Auto access shows the shield icon without text')
    check(await page.evaluate(() => JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')['s-new-m1'] === 'auto'), 'Auto access remembered for this chat')
    // Full access asks first; Cancel changes nothing
    const n = yolos().length
    await page.locator('.auto-btn').click()
    await page.getByText('Full access', { exact: true }).click()
    await page.getByText('Give Hermux full access?').waitFor({ timeout: 3000 })
    check((await page.getByText(/without asking you first/).count()) === 1, 'Full access shows a warning first')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await sleep(300)
    check(yolos().length === n && (await page.locator('.auto-btn.auto').count()) === 1, 'Cancel keeps Auto access')
    await page.locator('.auto-btn').click()
    await page.getByText('Full access', { exact: true }).click()
    await page.getByRole('button', { name: 'Allow full access' }).click()
    await sleep(500)
    const off = autoPuts().pop()
    check((await page.locator('.auto-btn.full').count()) === 1 && off.body.mode === '', 'Allow → Full access, the plugin entry removed')
    await rowFits('Full access')
    await page.locator('.auto-btn').click()
    await page.getByText('Off', { exact: true }).click()
    await sleep(500)
    check(yolos().pop().params.value === '0' && (await page.locator('.auto-btn.off').count()) === 1, 'Off turns /yolo off')
    check(await page.evaluate(() => !JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')['s-new-m1']), 'nothing remembered after Off')
  }
  // /fast too: Hermes's session-scoped config.set fast (toggle), like Desktop's speed switch
  await page.getByPlaceholder('Message Hermux').fill('/fast')
  await page.getByRole('button', { name: 'Send' }).click()
  await sleep(500)
  check(rpcs('config.set').some(c => c.params.key === 'fast' && c.params.value === 'toggle' && c.params.session_id === 'rt-new-m1'), '/fast → config.set fast=toggle on this chat')
  check(!rpcs('slash.exec').some(c => /^fast\b/.test(c.params.command || '')), '/fast never reaches slash.exec')
  check((await page.getByText('Fast mode on').count()) > 0, '/fast shows a notice')
  await page.getByPlaceholder('Message Hermux').fill('/fast off')
  await page.getByRole('button', { name: 'Send' }).click()
  await sleep(500)
  check(rpcs('config.set').some(c => c.params.key === 'fast' && c.params.value === 'off') && (await page.getByText('Fast mode off').count()) > 0, '/fast off turns it off')
  // ── Settings → Access & privacy → "Auto for all chats": the mode a chat starts in ──
  {
    const autoPuts = () => calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/auto')
    await page.getByRole('button', { name: /^Sessions/ }).click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await settingsPage(page, 'Access & privacy')
    const row = page.locator('.set-row', { hasText: 'Auto for all chats' })
    await row.waitFor({ timeout: 5000 })
    await row.click()
    await page.getByText('Full access', { exact: true }).click()
    await page.getByText('Full access in every chat?').waitFor({ timeout: 3000 })
    await page.getByRole('button', { name: 'Cancel' }).click()
    await sleep(300)
    check(await page.evaluate(() => !localStorage.getItem('hm.defaultAccess.v1')), 'default Full access: Cancel keeps the default unchanged')
    await row.click()
    await page.getByText('Off', { exact: true }).click()
    await sleep(300)
    check(await page.evaluate(() => localStorage.getItem('hm.defaultAccess.v1') === 'off'), 'default Off saved explicitly')
    await row.click()
    await page.getByText('Auto access', { exact: true }).click()
    await sleep(300)
    check(await page.evaluate(() => localStorage.getItem('hm.defaultAccess.v1') === 'auto'), 'default Auto access saved')
    await page.evaluate(() => window.hermesBack()) // Access & privacy → the main page
    await page.getByRole('textbox', { name: 'Search settings' }).waitFor({ timeout: 5000 })
    await page.evaluate(() => window.hermesBack())
    const before = autoPuts().length
    await page.evaluate(() => window.hermesShortcut('new'))
    await sleep(300)
    check((await page.locator('.auto-btn.auto').count()) === 1, 'the empty new-chat screen already shows the default (Auto access)')
    await page.getByPlaceholder('Message Hermux').fill('hello default auto')
    await page.getByRole('button', { name: 'Send' }).click()
    await sleep(1200)
    const put = autoPuts().slice(before).pop()
    check(put && put.body.mode === 'auto', `a new chat starts in Auto access (${JSON.stringify(put && put.body)})`)
    check((await page.locator('.auto-btn.auto').count()) === 1, 'the Auto button shows Auto access on the new chat')
    check(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')).every(k => k !== 's-new')), 'the default is not stored as the chat\'s own choice')
    // an explicit Off on this chat survives a reopen even though the default is Auto
    await page.locator('.auto-btn').click()
    await page.getByText('Off', { exact: true }).click()
    await sleep(500)
    check(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('hm.yolo.v1') || '{}')).includes(false)), 'Off is remembered as an explicit choice')
  }
  await page.evaluate(() => localStorage.clear())
  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  fs.writeFileSync(LOG, '')

  // ── model picker favourites: ☆ stars a model (without picking it), Favourites shows at the top and survives a reload ──
  {
    const openModels = async () => {
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      await page.locator('.picker-opt', { hasText: 'mock-model' }).click()
      await page.locator('.model-row', { hasText: 'mock-sonnet' }).first().waitFor({ timeout: 5000 })
    }
    await openModels()
    check((await page.locator('.fav-group').count()) === 0, 'no Favourites section before anything is starred')
    check((await page.locator('.effort-row').getAttribute('data-effort')) === 'high', 'the picker shows the configured default reasoning level, not medium')
    await page.getByRole('button', { name: 'Star mock-sonnet' }).click()
    await sleep(300)
    check((await page.locator('.sheet .sheet-title', { hasText: 'Model' }).count()) === 1, 'starring keeps the picker open')
    check(rpcs('session.create').length === 0 && rpcs('config.set').filter(c => c.params.key === 'model').length === 0, 'starring does not pick the model')
    const titles = await page.locator('.sheet-scroll .group-title').allInnerTexts()
    check(/favourites/i.test(titles[0] || ''), `Favourites is the first section (${JSON.stringify(titles)})`)
    check((await page.locator('.fav-group .model-row').allInnerTexts()).join('|').includes('mock-sonnet'), 'the starred model is listed in Favourites with its provider')
    check(await page.evaluate(() => JSON.parse(localStorage.getItem('hm.favModels.v1') || '[]').some(f => f.p === 'mock' && f.m === 'mock-sonnet')), 'favourite saved')
    await page.getByPlaceholder('Search models…').fill('model')
    await sleep(200)
    check((await page.locator('.fav-group').count()) === 0, 'search hides favourites that do not match')
    await page.reload()
    await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await openModels()
    check((await page.locator('.fav-group .model-row', { hasText: 'mock-sonnet' }).count()) === 1, 'favourite survives a reload')
    await page.locator('.fav-group').getByRole('button', { name: 'Unstar mock-sonnet' }).click()
    await sleep(300)
    check((await page.locator('.fav-group').count()) === 0, 'unstarring removes it from Favourites')
    await page.getByRole('button', { name: 'Star mock-sonnet' }).click()
    await page.locator('.fav-group .model-pick', { hasText: 'mock-sonnet' }).click()
    await sleep(500)
    check(rpcs('session.create').some(c => c.params.model === 'mock-sonnet'), 'tapping a favourite picks it')
  }
  await mock({ appSettings: { at: 0, settings: {} } })
  await page.evaluate(() => localStorage.clear())
  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  fs.writeFileSync(LOG, '')

  // ── a model the catalog lacks: typing its id offers it per connected provider; picked once, it stays as a row ──
  {
    const openModels = async () => {
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      await page.locator('.picker-opt', { hasText: 'mock-model' }).click()
      await page.locator('.model-row', { hasText: 'mock-sonnet' }).first().waitFor({ timeout: 5000 })
    }
    await openModels()
    check((await page.locator('.typed-group').count()) === 0, 'no typed-id rows without a search')
    await page.getByPlaceholder('Search models…').fill('mock-sonnet')
    await sleep(200)
    check((await page.locator('.typed-group').count()) === 0, 'an id the catalog lists exactly is not offered again')
    await page.getByPlaceholder('Search models…').fill('org/brand-new:1')
    await sleep(200)
    check((await page.locator('.typed-group .group-title').textContent().catch(() => '') || '').includes('org/brand-new:1'), 'a typed id is offered')
    await page.getByRole('button', { name: 'Use org/brand-new:1 with Mock' }).click()
    await sleep(600)
    check(rpcs('session.create').some(c => c.params.model === 'org/brand-new:1' && (c.params.provider || 'mock') === 'mock'), 'picking the typed id starts the chat with it')
    check(await page.evaluate(() => JSON.parse(localStorage.getItem('hm.customModels.v1') || '[]').some(c => c.p === 'mock' && c.m === 'org/brand-new:1')), 'the typed id is remembered')
    await page.goto(WEB + '/')
    await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await openModels()
    check((await page.locator('.model-row', { hasText: 'org/brand-new:1' }).count()) === 1, 'the remembered id is a normal row under its provider')
    await page.getByRole('button', { name: 'Forget org/brand-new:1' }).click()
    await sleep(300)
    check((await page.locator('.model-row', { hasText: 'org/brand-new:1' }).count()) === 0, 'Forget removes it')
    await page.keyboard.press('Escape').catch(() => {})
  }
  await mock({ appSettings: { at: 0, settings: {} } })
  await page.evaluate(() => localStorage.clear())
  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  fs.writeFileSync(LOG, '')

  // ── a model picked on an empty chat (a photo added and removed) replaces it; typed text stays ──
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.picker-opt', { hasText: 'Photo' }).click()])
    await chooser.setFiles([{ name: 'x.png', mimeType: 'image/png', buffer: png }])
  }
  await page.locator('.attach-thumb img[alt="x.png"]').waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Remove x.png' }).click()
  await page.getByPlaceholder('Message Hermux').fill('kept text')
  await sleep(300)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('.picker-opt', { hasText: 'mock-model' }).click()
  await page.locator('.row', { hasText: 'mock-sonnet' }).click()
  await sleep(800)
  {
    const cr = rpcs('session.create'), sets = rpcs('config.set').filter(c => c.params.key === 'model')
    const closed = rpcs('session.close').map(c => c.params.session_id)
    check(cr.length === 2 && cr[1].params.model === 'mock-sonnet' && sets.length === 0, `empty chat: model pick creates a new chat, no switch (${cr.length} creates, ${sets.length} switches)`)
    check(closed.includes('rt-new'), `the empty chat is closed (${JSON.stringify(closed)})`)
    check((await page.getByPlaceholder('Message Hermux').inputValue()) === 'kept text', 'typed text stays in the composer')
  }
  await page.getByPlaceholder('Message Hermux').fill('')
  await mock({ appSettings: { at: 0, settings: {} } })
  await page.evaluate(() => localStorage.clear())
  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  fs.writeFileSync(LOG, '')

  // ── /yolo goes to Full access from Off or Auto access, and back to the previous mode from Full access; a /yolo
  //    typed while the chat's start-up switch (default Auto access) still runs wins ──
  {
    const autoPuts = () => calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/auto')
    const send = async text => {
      await page.getByPlaceholder('Message Hermux').fill(text)
      await page.getByRole('button', { name: 'Send' }).click()
    }
    await page.evaluate(() => localStorage.setItem('hm.defaultAccess.v1', 'auto'))
    await page.goto(WEB + '/')
    await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await send('hello yolo')
    await page.locator('.msg.assistant', { hasText: 'OK' }).first().waitFor({ timeout: 5000 })
    await send('/yolo')
    await page.getByText('Full access on for this chat (/yolo)').waitFor({ timeout: 3000 }).catch(() => {})
    await sleep(300)
    check((await page.locator('.model-row .auto-btn.full').count()) === 1, '/yolo from Auto access goes to Full access (not Off)')
    const yolo = rpcs('config.set').filter(c => c.params.key === 'yolo').pop()
    check(yolo && yolo.params.value === '1', '/yolo from Auto access leaves /yolo on')
    await send('/yolo')
    await page.getByText('Back to Auto access').waitFor({ timeout: 3000 }).catch(() => {})
    await sleep(300)
    check((await page.locator('.model-row .auto-btn.auto').count()) === 1, 'a second /yolo goes back to Auto access, the mode before')
    check((autoPuts().pop() || {}).body?.mode === 'auto', 'back to Auto access writes the plugin list again')
    await send('/yolo off')
    await page.getByText('Auto off: Hermux asks before risky commands again').last().waitFor({ timeout: 3000 }).catch(() => {})
    await sleep(300)
    check((await page.locator('.model-row .auto-btn.off').count()) === 1, '/yolo off turns approvals back on')
    await send('/yolo')
    await sleep(500)
    await send('/yolo')
    await sleep(500)
    check((await page.locator('.model-row .auto-btn.off').count()) === 1, 'from Off, /yolo twice ends in Off again')
    // two switches typed back to back: the newer one wins, the older one never turns /yolo on afterwards
    await send('/yolo on')
    await send('/yolo off')
    await sleep(800)
    check((await page.locator('.model-row .auto-btn.off').count()) === 1, 'the newer of two quick /yolo commands wins')
    check(rpcs('config.set').filter(c => c.params.key === 'yolo').pop()?.params.value === '0', 'the last yolo config.set is the newer request (off)')
  }
  // ── the composer's Commands button and the reasoning level of an open chat, by role and name ──
  {
    const cp = await t.browser.newPage({ viewport: { width: 375, height: 812 } })
    await cp.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-45', profile: 'default' })))
    await cp.goto(WEB + '/')
    await cp.getByText('answer s-45', { exact: true }).waitFor({ timeout: 8000 })
    const box = cp.getByPlaceholder('Message Hermux')
    // Commands types / at the cursor, which opens the command list (the mock's catalog is empty, so it lists nothing).
    await box.fill('see')
    await cp.getByRole('button', { name: 'Commands' }).click()
    const typed = await box.inputValue()
    check(typed === 'see /', `composer: Commands types / after the text, ready for a command (${JSON.stringify(typed)})`)
    await box.fill('')
    // Reasoning level: the model chip opens the picker; a level is set for this chat only and the chip says so.
    const since = Date.now()
    await cp.getByRole('button', { name: /^Model: .*Change model$/ }).click()
    await cp.getByPlaceholder('Search models…').waitFor({ timeout: 3000 })
    const slider = cp.getByRole('slider', { name: 'Reasoning' })
    const sb = await slider.boundingBox()
    await cp.mouse.click(sb.x + sb.width * (4 / 7), sb.y + sb.height / 2)
    await cp.waitForTimeout(400)
    const set = rpcs('config.set').filter(c => c.t >= since && c.params.key === 'reasoning')
    check(set.length === 1 && set[0].params.session_id === 'rt-s-45' && set[0].params.value === 'high', `composer: a reasoning level in the model picker is set for the open chat (${JSON.stringify(set.map(c => c.params))})`)
    await cp.close()
  }
  // ── an empty box stays one line whatever the font: a placeholder wider than the box ends in "…" and does not
  // grow the box (the box fits its scrollHeight). Wide letter spacing stands in for a phone's wider font. ──
  {
    const cp = await t.browser.newPage({ viewport: { width: 360, height: 740 } })
    await cp.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-48', profile: 'default' })))
    await cp.goto(WEB + '/')
    await cp.getByText('answer s-48', { exact: true }).waitFor({ timeout: 8000 })
    const box = cp.getByPlaceholder('Message Hermux')
    const oneLine = await box.evaluate(e => e.clientHeight)
    await cp.addStyleTag({ content: 'textarea { letter-spacing: 6px }' })
    // The placeholder's width on one line, in the box's font and spacing, against the room inside the box.
    const fit = e => {
      const s = document.createElement('span')
      const cs = getComputedStyle(e)
      s.style.cssText = `position:absolute;white-space:nowrap;visibility:hidden;font:${cs.font};letter-spacing:${cs.letterSpacing}`
      s.textContent = e.placeholder
      document.body.append(s)
      const w = s.getBoundingClientRect().width
      s.remove()
      return [e.clientHeight, Math.round(w), e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)]
    }
    await box.fill('slow reply')
    await cp.getByRole('button', { name: 'Send', exact: true }).click()
    const steer = cp.getByPlaceholder('Queue or steer a follow-up…')
    await steer.waitFor({ timeout: 3000 })
    const [working, wide, room] = await steer.evaluate(fit)
    check(wide > room && working === oneLine, `composer: while a reply runs, the empty box stays one line though its placeholder is wider than the box (${working} px, one line ${oneLine} px; placeholder ${wide} px, room ${room} px)`)
    await steer.fill('a message long enough to need more than one line in the box, so the box grows to fit it')
    const typed = await steer.evaluate(e => e.clientHeight)
    check(typed > oneLine * 1.5, `composer: typed text still wraps and grows the box (${typed} px, one line ${oneLine} px)`)
    await cp.getByText('Slow done.').waitFor({ timeout: 5000 })
    await cp.close()
  }
  // ── slash autocomplete hides terminal, policy-held and UI-covered commands (docs/decisions/mobile-slash-commands.md) ──
  {
    const sample = [
      'btw', 'goal', 'yolo', 'compress', 'context', 'usage', 'agents', 'loop', 'diff', 'worktree',
      'mouse', 'density', 'logs', 'battery', 'focus', 'prompt', 'wake', 'egress', 'handoff', 'browser',
      'journey', 'whoami', 'codex-runtime', 'subscription', 'topup',
      'bg', 'heartbeat', 'debug',
      'queue', 'steer', 'branch', 'retry', 'undo', 'rollback', 'save', 'export', 'import', 'approvals', 'tools', 'status', 'version', 'help'
    ]
    await mock({ quickCommands: sample })
    const sp = await t.browser.newPage({ viewport: { width: 390, height: 844 } })
    try {
      await sp.goto(WEB + '/')
      await sp.getByPlaceholder('Message Hermux').waitFor({ timeout: 10000 })
      const box = sp.getByPlaceholder('Message Hermux')
      await box.fill('/')
      await sp.locator('.slash-menu .slash-name').first().waitFor({ timeout: 5000 })
      const shown = (await sp.locator('.slash-menu .slash-name').allTextContents()).map(s => s.trim()).sort()
      const want = ['/agents', '/btw', '/compress', '/context', '/diff', '/goal', '/loop', '/usage', '/worktree', '/yolo']
      check(JSON.stringify(shown) === JSON.stringify(want), `slash menu: shows only mobile-relevant commands (${shown.join(', ')})`)
    } finally {
      await mock({ quickCommands: [] })
      await sp.close()
    }
  }
  // A long recent prompt should not displace either icon or lose text when inserted.
  {
    const start = await t.browser.newPage({ viewport: { width: 320, height: 568 } })
    const recent = 'https://example.org/' + 'a'.repeat(80)
    try {
      await start.addInitScript(text => localStorage.setItem('hm.recent.v1.default', JSON.stringify([text])), recent)
      await start.goto(WEB + '/')
      const rows = start.locator('.empty .suggestion')
      await rows.first().waitFor()
      await expectIdle(start, 'new chat suggestions')
      check(await rows.evaluateAll(buttons => buttons.length === 4 && buttons.every(b =>
        b.offsetHeight >= 48 && b.scrollWidth <= b.clientWidth && b.querySelectorAll('svg[aria-hidden="true"]').length === 2)),
        'new chat: four thumb-sized prompts fit a narrow screen with decorative source and insert icons')
      // Composer consumes the injected prompt in a React effect, after the click handler returns.
      const inserted = text => start.waitForFunction(expected => {
        const box = document.querySelector('.composer textarea')
        return box && box.value === expected + ' ' && document.activeElement === box
      }, text, { timeout: 5000 }).then(() => true, () => false)
      await rows.first().click()
      check(await inserted(recent), 'new chat: a shortened recent prompt inserts the full editable text and focuses the composer')
      await start.setViewportSize({ width: 320, height: 360 })
      const last = rows.last()
      const label = await last.innerText()
      await last.click({ timeout: 5000 })
      check(await inserted(label), 'new chat: the last prompt scrolls clear of the tray handle with the keyboard up')
    } finally {
      await start.close()
    }
  }
  await page.evaluate(() => localStorage.clear())
  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  fs.writeFileSync(LOG, '')
}
