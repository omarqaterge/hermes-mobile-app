// Server-side paginated chat history ("Load earlier messages from Hermes"):
// initial latest-50 page via omit_messages + GET /api/sessions/:id/messages, on-demand older page load with scroll
// anchoring, exhaustion hiding the button, error/retry, legacy fallback, and localized Arabic RTL button.
const { WEB, calls, check, mock } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
  const pageErrors = []
  page.on('pageerror', e => pageErrors.push(e.message))

  await page.goto(WEB + '/')
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })

  // ── 1. Opening a 70-message chat fetches only the latest 50 initially via omit_messages + REST /messages ──
  const mark = calls().length
  await page.evaluate(() => window.hermesOpenSession('s-paged'))
  await page.locator('.msg.assistant', { hasText: 'paged answer 34' }).waitFor({ timeout: 5000 })

  const openCalls = calls().slice(mark)
  const resumeCall = openCalls.find(c => c.rpc === 'session.resume' && c.params?.session_id === 's-paged')
  const pageCall = openCalls.find(c => c.http === 'GET' && c.path === '/api/sessions/s-paged/messages')
  check(Boolean(resumeCall && resumeCall.params.omit_messages === true), 'history paging: session.resume requests omit_messages: true')
  check(Boolean(pageCall && /limit=51/.test(pageCall.query) && /offset=0/.test(pageCall.query) && /order=latest/.test(pageCall.query) && /include_compacted=true/.test(pageCall.query)), `history paging: fetches latest 50 messages (+1 sentinel) over REST (${pageCall && pageCall.query})`)
  check((await page.locator('.msg.user', { hasText: /^paged question 0$/ }).count()) === 0, 'history paging: oldest turn is not loaded on initial open')

  // Scroll to top so DOM windowing reveals the full first 50-message page and shows "Load earlier messages".
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  await page.waitForFunction(() => document.querySelectorAll('.chat .msg').length === 50, null, { timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  const loadBtn = page.getByRole('button', { name: 'Load earlier messages' })
  await loadBtn.waitFor({ timeout: 5000 })
  check(await loadBtn.isVisible(), 'history paging: "Load earlier messages" button shows at the top when more pages exist')
  const loadedBefore = await page.locator('.chat .msg').count()
  check(loadedBefore === 50, `history paging: exactly 50 messages are loaded before tapping Load earlier (${loadedBefore})`)

  // Zero nested backdrop-filter on the button.
  const btnBackdrop = await loadBtn.evaluate(el => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || 'none')
  check(btnBackdrop === 'none', `history paging: Load earlier button uses no backdrop-filter (${btnBackdrop})`)

  // Anchor check: remember the viewport top of the first message before clicking Load earlier.
  const firstMsg = page.locator('.chat .msg').first()
  const anchorText = ((await firstMsg.textContent()) || '').trim()
  const topBefore = await firstMsg.evaluate(el => el.getBoundingClientRect().top)

  const beforeLoadMark = calls().length
  await loadBtn.click()
  await page.locator('.msg.user', { hasText: /^paged question 0$/ }).waitFor({ timeout: 5000 })
  await page.waitForFunction(() => document.querySelectorAll('.chat-earlier').length === 0, null, { timeout: 5000 })

  const loadCalls = calls().slice(beforeLoadMark).filter(c => c.http === 'GET' && c.path === '/api/sessions/s-paged/messages')
  check(loadCalls.length === 1 && /limit=51/.test(loadCalls[0].query) && /offset=50/.test(loadCalls[0].query) && /order=latest/.test(loadCalls[0].query), `history paging: clicking Load earlier fetches next page at offset=50 (${loadCalls[0] && loadCalls[0].query})`)

  const totalAfter = await page.locator('.chat .msg').count()
  check(totalAfter === 70, `history paging: all 70 messages are now loaded (${totalAfter})`)
  check((await page.locator('.chat-earlier').count()) === 0, 'history paging: Load earlier row hides once all messages are loaded')

  const topAfter = await page.locator('.chat .msg', { hasText: anchorText }).first().evaluate(el => el.getBoundingClientRect().top)
  check(Math.abs(topAfter - topBefore) < 4, `history paging: scroll position stays anchored after prepending (${Math.round(topBefore)} -> ${Math.round(topAfter)})`)

  // ── 2. Fetch failure shows inline error and lets the user retry cleanly ──
  await page.evaluate(() => window.hermesOpenSession('s-long'))
  await page.locator('.msg.assistant', { hasText: 'answer 149' }).waitFor({ timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  await page.waitForFunction(() => document.querySelectorAll('.chat .msg').length === 50, null, { timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  const longLoadBtn = page.getByRole('button', { name: 'Load earlier messages' })
  await longLoadBtn.waitFor({ timeout: 5000 })

  await mock({ routeFail: { 'GET /api/sessions/s-long/messages': 500 } })
  await longLoadBtn.click()
  await page.locator('.chat-earlier-err').waitFor({ timeout: 5000 })
  check(await page.locator('.chat-earlier-err').isVisible(), 'history paging: failed load shows inline retry error')
  check(await longLoadBtn.isEnabled(), 'history paging: button stays enabled to retry after error')

  await mock({ routeFail: { 'GET /api/sessions/s-long/messages': 0 } })
  await longLoadBtn.click()
  await page.waitForFunction(() => document.querySelectorAll('.chat .msg').length >= 100, null, { timeout: 5000 })
  check((await page.locator('.chat-earlier-err').count()) === 0, 'history paging: retrying clears inline error and loads older page')

  // ── 3. Arabic RTL localization of the Load earlier control ──
  await page.evaluate(() => {
    localStorage.setItem('hm.lang', 'ar')
  })
  await page.reload()
  await page.evaluate(() => window.hermesOpenSession('s-paged'))
  await page.locator('.msg.assistant', { hasText: 'paged answer 34' }).waitFor({ timeout: 8000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  await page.waitForFunction(() => document.querySelectorAll('.chat .msg').length === 50, null, { timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  const arBtn = page.getByRole('button', { name: 'تحميل الرسائل السابقة' })
  await arBtn.waitFor({ timeout: 5000 })
  const arDir = await page.evaluate(() => document.documentElement.dir)
  check(arDir === 'rtl' && (await arBtn.isVisible()), `history paging: Arabic RTL renders translated Load earlier button (dir=${arDir})`)

  // Restore English.
  await page.evaluate(() => {
    localStorage.setItem('hm.lang', 'en')
  })
  await page.reload()
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 10000 })

  // ── 4. Graceful fallback when older Hermes ignores omit_messages ──
  await mock({ omitMessagesUnsupported: true })
  await page.evaluate(() => window.hermesOpenSession('s-paged'))
  await page.locator('.msg.assistant', { hasText: 'paged answer 34' }).waitFor({ timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  await page.locator('.msg.user', { hasText: /^paged question 0$/ }).waitFor({ timeout: 5000 })
  await page.waitForFunction(() => document.querySelectorAll('.chat-earlier').length === 0, null, { timeout: 5000 })
  check((await page.locator('.msg.user', { hasText: /^paged question 0$/ }).count()) === 1, 'history paging: legacy Hermes fallback loads full transcript from session.resume')
  check((await page.locator('.chat-earlier').count()) === 0, 'history paging: legacy fallback hides Load earlier button')
  await mock({ omitMessagesUnsupported: false })

  check(pageErrors.length === 0, `history paging: zero page errors (${pageErrors.join('; ')})`)
  await page.close()
}
