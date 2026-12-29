// Server-side paginated chat history (dynamic scroll loading, no manual button):
// initial latest-50 page via omit_messages + GET /api/sessions/:id/messages, dynamic older page load on scroll with
// scroll anchoring, exhaustion hiding the sentinel, inline error/retry without retry storms, Arabic RTL, legacy fallback.
const { WEB, calls, check, mock, sleep } = require('../lib.cjs')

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
  check((await page.getByRole('button', { name: 'Load earlier messages' }).count()) === 0, 'history paging: no manual "Load earlier messages" button is rendered')

  // Anchor check + dynamic load on scroll: remember the first drawn message, scroll to top, and let older messages load automatically.
  const firstSeen = ((await page.locator('.chat .msg').first().textContent()) || '').trim()
  const beforeLoadMark = calls().length
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  const topBefore = await page.locator('.chat .msg', { hasText: firstSeen }).first().evaluate(el => el.getBoundingClientRect().top)
  await page.locator('.msg.user', { hasText: /^paged question 0$/ }).waitFor({ timeout: 5000 })
  await page.waitForFunction(() => document.querySelectorAll('.chat-earlier').length === 0, null, { timeout: 5000 })

  const loadCalls = calls().slice(beforeLoadMark).filter(c => c.http === 'GET' && c.path === '/api/sessions/s-paged/messages')
  check(loadCalls.length === 1 && /limit=51/.test(loadCalls[0].query) && /offset=50/.test(loadCalls[0].query) && /order=latest/.test(loadCalls[0].query), `history paging: scrolling up dynamically fetches next page at offset=50 (${loadCalls[0] && loadCalls[0].query})`)

  const totalAfter = await page.locator('.chat .msg').count()
  check(totalAfter === 70, `history paging: all 70 messages are now loaded dynamically (${totalAfter})`)
  check((await page.locator('.chat-earlier').count()) === 0, 'history paging: earlier sentinel hides once all messages are loaded')

  const topAfter = await page.locator('.chat .msg', { hasText: firstSeen }).first().evaluate(el => el.getBoundingClientRect().top)
  check(Math.abs(topAfter - topBefore) < 4, `history paging: scroll position stays anchored after dynamic prepending (${Math.round(topBefore)} -> ${Math.round(topAfter)})`)

  // ── 2. Fetch failure pauses auto-loading, shows tappable inline retry error, and recovers cleanly ──
  await page.evaluate(() => window.hermesOpenSession('s-long'))
  await page.locator('.msg.assistant', { hasText: 'answer 149' }).waitFor({ timeout: 5000 })
  await mock({ routeFail: { 'GET /api/sessions/s-long/messages': 500 } })
  const failMark = calls().length
  for (let k = 0; k < 4 && (await page.locator('.chat-earlier-err').count()) === 0; k++) {
    await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
    await sleep(250)
  }
  const errRetry = page.locator('.chat-earlier-err')
  await errRetry.waitFor({ timeout: 5000 })
  check(await errRetry.isVisible(), 'history paging: failed dynamic load shows inline retry error')
  const errBackdrop = await errRetry.evaluate(el => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || 'none')
  check(errBackdrop === 'none', `history paging: inline retry error uses no backdrop-filter (${errBackdrop})`)
  await sleep(300)
  const failCalls = calls().slice(failMark).filter(c => c.http === 'GET' && c.path === '/api/sessions/s-long/messages')
  check(failCalls.length === 1, `history paging: failure pauses auto-loading instead of retrying in a loop (${failCalls.length} request)`)

  await mock({ routeFail: { 'GET /api/sessions/s-long/messages': 0 } })
  await errRetry.click()
  await page.waitForFunction(() => document.querySelectorAll('.chat .msg').length >= 100, null, { timeout: 5000 })
  check((await page.locator('.chat-earlier-err').count()) === 0, 'history paging: tapping inline retry error clears it and loads older page')

  // ── 3. Arabic RTL localization of dynamic earlier-message status / retry notice ──
  await page.evaluate(() => {
    localStorage.setItem('hm.lang', 'ar')
  })
  await page.reload()
  await page.evaluate(() => window.hermesOpenSession('s-paged'))
  await page.locator('.msg.assistant', { hasText: 'paged answer 34' }).waitFor({ timeout: 8000 })
  await mock({ routeFail: { 'GET /api/sessions/s-paged/messages': 500 } })
  for (let k = 0; k < 4 && (await page.locator('.chat-earlier-err').count()) === 0; k++) {
    await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
    await sleep(250)
  }
  const arErr = page.locator('.chat-earlier-err')
  await arErr.waitFor({ timeout: 5000 })
  const arDir = await page.evaluate(() => document.documentElement.dir)
  const arText = ((await arErr.textContent()) || '').trim()
  check(arDir === 'rtl' && arText === 'تعذّر تحميل الرسائل السابقة. اضغط للمحاولة مرة أخرى.', `history paging: Arabic RTL renders translated inline retry error (${arText}, dir=${arDir})`)
  await mock({ routeFail: { 'GET /api/sessions/s-paged/messages': 0 } })
  await arErr.click()
  await page.locator('.msg.user', { hasText: /^paged question 0$/ }).waitFor({ timeout: 5000 })

  // Restore English.
  await page.evaluate(() => {
    localStorage.setItem('hm.lang', 'en')
  })
  await page.reload()
  await page.getByPlaceholder('Message Hermux').waitFor({ timeout: 10000 })

  // ── 4. Full-chat scrubber on a 150-turn paged chat: preview-only while dragging, load-on-lift for unloaded turns ──
  {
    const scrubOpenMark = calls().length
    await page.evaluate(() => window.hermesOpenSession('s-long'))
    await page.locator('.msg.assistant', { hasText: 'answer 149' }).waitFor({ timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('.scrubber')?.getAttribute('aria-valuemax') === '150', null, { timeout: 5000 })
    check((await page.locator('.msg.user', { hasText: /^question 0$/ }).count()) === 0, 'full-chat scrub: s-long starts paged without oldest message loaded')
    const marksReq = calls().slice(scrubOpenMark).find(c => c.http === 'GET' && c.path === '/api/plugins/hermes-mobile/user-marks')
    check(Boolean(marksReq), 'full-chat scrub: fetches GET /api/plugins/hermes-mobile/user-marks on paged open')

    const rb = await page.locator('.scrubber').boundingBox()
    const cb = await page.locator('.chat').boundingBox()
    const x = rb.x + rb.width / 2
    const midY = rb.y + rb.height * (50 / 149)
    const dragMark = calls().length
    const scrollBeforeDrag = await page.locator('.chat').evaluate(el => el.scrollTop)

    // Hold pointer down and scrub to ~turn 50 (unloaded): bubble previews it, zero fetches, zero scroll.
    await page.mouse.move(x, rb.y + rb.height - 2)
    await page.mouse.down()
    await page.mouse.move(x, midY, { steps: 6 })
    await page.locator('.scrub-bubble').waitFor({ timeout: 3000 })
    const midBubble = ((await page.locator('.scrub-bubble').textContent()) || '').trim()
    const midMatch = midBubble.match(/question (\d+)/)
    const targetTurn = midMatch ? Number(midMatch[1]) : -1
    check(targetTurn >= 0 && targetTurn < 100 && midBubble.includes('/ 150'), `full-chat scrub: dragging previews an unloaded turn (${midBubble})`)
    await sleep(200)
    const dragFetches = calls().slice(dragMark).filter(c => c.http === 'GET' && c.path === '/api/sessions/s-long/messages')
    const scrollDuringDrag = await page.locator('.chat').evaluate(el => el.scrollTop)
    check(dragFetches.length === 0, `full-chat scrub: zero /messages fetches while finger is down (${dragFetches.length})`)
    check(Math.abs(scrollDuringDrag - scrollBeforeDrag) < 4, `full-chat scrub: page does not scroll while dragging (${Math.round(scrollBeforeDrag)} -> ${Math.round(scrollDuringDrag)})`)

    // Lift finger: loads that part of the chat in one sized fetch and jumps to targetTurn while keeping earlier turns unloaded.
    await page.mouse.up()
    await page.waitForFunction(
      ({ turn, top }) => [...document.querySelectorAll('.msg.user .bubble')].some(b => b.textContent.trim() === `question ${turn}` && Math.abs(b.getBoundingClientRect().top - top) < 160),
      { turn: targetTurn, top: cb.y },
      { timeout: 5000 }
    )
    const liftFetches = calls().slice(dragMark).filter(c => c.http === 'GET' && c.path === '/api/sessions/s-long/messages')
    check(liftFetches.length === 1, `full-chat scrub: lifting on unloaded mid-chat turn loads it in one sized fetch (${liftFetches.length})`)
    check((await page.locator('.chat-earlier').count()) === 1, 'full-chat scrub: turns earlier than the mid-chat target remain unloaded')

    // Scrub upward from mid-rail to the very top (1 / 150, question 0) and lift: loads the remaining prefix and lands on question 0.
    await page.mouse.move(x, rb.y + rb.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, rb.y + 1, { steps: 6 })
    await page.locator('.scrub-bubble').waitFor({ timeout: 3000 })
    const topBubble = ((await page.locator('.scrub-bubble').textContent()) || '').trim()
    check(topBubble.includes('1 / 150') && topBubble.includes('question 0'), `full-chat scrub: dragging to top of rail previews 1 / 150 question 0 (${topBubble})`)
    await page.mouse.up()
    await page.waitForFunction(
      top => [...document.querySelectorAll('.msg.user .bubble')].some(b => b.textContent.trim() === 'question 0' && Math.abs(b.getBoundingClientRect().top - top) < 160),
      cb.y,
      { timeout: 5000 }
    )
    await page.waitForFunction(() => document.querySelectorAll('.chat-earlier').length === 0, null, { timeout: 5000 })
    check((await page.locator('.chat-earlier').count()) === 0, 'full-chat scrub: jumping to question 0 exhausts earlier history')
  }

  // ── 5. Graceful fallback when older Hermes ignores omit_messages ──
  await mock({ omitMessagesUnsupported: true })
  await page.evaluate(() => window.hermesOpenSession('s-paged'))
  await page.locator('.msg.assistant', { hasText: 'paged answer 34' }).waitFor({ timeout: 5000 })
  await page.locator('.chat').evaluate(el => (el.scrollTop = 0))
  await page.locator('.msg.user', { hasText: /^paged question 0$/ }).waitFor({ timeout: 5000 })
  await page.waitForFunction(() => document.querySelectorAll('.chat-earlier').length === 0, null, { timeout: 5000 })
  check((await page.locator('.msg.user', { hasText: /^paged question 0$/ }).count()) === 1, 'history paging: legacy Hermes fallback loads full transcript from session.resume')
  check((await page.locator('.chat-earlier').count()) === 0, 'history paging: legacy fallback hides earlier sentinel')
  await mock({ omitMessagesUnsupported: false })

  check(pageErrors.length === 0, `history paging: zero page errors (${pageErrors.join('; ')})`)
  await page.close()
}
