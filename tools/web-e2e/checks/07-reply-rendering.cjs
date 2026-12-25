// Mermaid, quoting, OpenUI cards, HTML preview, tool calls, motion, turn file changes, web addresses.
const path = require('path')
const { MOCK, WEB, calls, rpcs, sleep, check, fail, mock, setMotion } = require('../lib.cjs')

module.exports = async t => {
  const { browser, page } = t
  // ── #25 Mermaid ships as inert text in the built page and runs on the first diagram ──
  check(await page.evaluate(() => document.getElementById('hm-mermaid')?.type === 'text/hm-lazy' && !window.__hmMermaid), 'Mermaid not run at start')
  await page.getByPlaceholder('Message Hermux').fill('show diagram')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant svg', { hasText: 'Start' }).first().waitFor({ timeout: 15000 }).then(() => check(true, 'diagram renders from the lazy Mermaid'), () => check(false, 'diagram renders from the lazy Mermaid'))

  // ── Quote part of a reply into the composer ──
  {
    const selectIn = (sel, starts = '') => page.evaluate(([q, st]) => {
      const el = [...document.querySelectorAll(q)].filter(e => e.firstChild?.nodeType === 3 && e.textContent.startsWith(st)).pop()
      const t = el.firstChild
      const r = document.createRange()
      r.setStart(t, 0); r.setEnd(t, Math.min(4, t.length))
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    }, [sel, starts])
    await selectIn('.msg.user .bubble')
    await sleep(300)
    check((await page.locator('.quote-bar').count()) === 0, 'quote: no bar for a selection in your own bubble')
    await selectIn('.msg.assistant .md > p')
    await page.locator('.quote-bar').waitFor({ timeout: 3000 }).catch(() => {})
    check((await page.locator('.quote-bar').count()) === 1, 'quote: the bar shows for a selection in a reply')
    await page.getByRole('button', { name: 'Quote', exact: true }).click()
    check((await page.locator('.quote-chip').count()) === 1, 'quote: Quote adds a chip above the composer')
    check((await page.locator('.quote-bar').count()) === 0, 'quote: the bar hides after Quote')
    await page.getByRole('button', { name: 'Remove quote' }).click()
    check((await page.locator('.quote-chip').count()) === 0, 'quote: ✕ removes the chip')
    await selectIn('.msg.assistant .md > p')
    await page.getByRole('button', { name: 'Quote', exact: true }).click()
    await page.getByPlaceholder('Ask about the quote…').fill('why?')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await page.locator('.msg.user .msg-quote').last().waitFor({ timeout: 5000 }).catch(() => {})
    const qs = rpcs('prompt.submit').pop()?.params.text
    check(qs === '> Flow\n\nwhy?', `quote: the sent text is a blockquote then the message (${JSON.stringify(qs)})`)
    check((await page.locator('.msg.user .msg-quote').count()) >= 1, 'quote: the user bubble shows a .msg-quote')
    check((await page.locator('.quote-chip').count()) === 0, 'quote: the chip is gone after sending')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
    await selectIn('.msg.assistant .md > p', 'Flow')
    const n = rpcs('prompt.submit').length
    await page.getByRole('button', { name: 'Explain', exact: true }).click()
    for (let i = 0; i < 30 && rpcs('prompt.submit').length === n; i++) await sleep(100)
    const ex = rpcs('prompt.submit').pop()?.params.text
    check(/^> \S.*\n\nExplain this\.$/.test(ex || ''), `quote: Explain sends the quote then "Explain this." (${JSON.stringify(ex)})`)
    await page.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
  }

  // ── OpenUI: ```openui-lang blocks render as cards from the lazy bundle; buttons and forms answer ──
  check(await page.evaluate(() => document.getElementById('hm-openui')?.type === 'text/hm-lazy' && !window.__hmOpenUI), 'OpenUI not run at start')
  {
    const idle = () => page.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
    const lastSubmit = () => rpcs('prompt.submit').pop()?.params.text
    await page.getByPlaceholder('Message Hermux').fill('show ui')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const card = page.locator('.msg.assistant .hm-openui').last()
    await card.getByText('Pick a plan').waitFor({ timeout: 15000 }).then(() => check(true, 'openui card renders'), () => check(false, 'openui card renders'))
    check((await page.locator('.msg.assistant .codeblock', { hasText: 'Pick a plan' }).count()) === 0, 'the card replaces the code')
    await idle()
    let n = rpcs('prompt.submit').length
    await card.getByRole('button', { name: 'Option A' }).click({ timeout: 5000 }).catch(() => {})
    for (let i = 0; i < 30 && rpcs('prompt.submit').length === n; i++) await sleep(100)
    check(lastSubmit() === 'Pick A', `a card button sends its words (${lastSubmit()})`)
    await idle()
    n = rpcs('prompt.submit').length
    await card.locator('input[name="name"]').fill('Sam', { timeout: 5000 }).catch(() => {})
    await card.getByRole('button', { name: 'Send' }).click({ timeout: 5000 }).catch(() => {})
    for (let i = 0; i < 30 && rpcs('prompt.submit').length === n; i++) await sleep(100)
    check(lastSubmit() === 'Here are my details\n\n- name: Sam', `a form sends its values (${JSON.stringify(lastSubmit())})`)
    await idle()
    n = rpcs('prompt.submit').length
    await card.getByText('Compare both').click({ timeout: 5000 }).catch(() => {})
    for (let i = 0; i < 30 && rpcs('prompt.submit').length === n; i++) await sleep(100)
    check(lastSubmit() === 'Compare both', `a follow-up sends its words, without the form's values (${JSON.stringify(lastSubmit())})`)
    await idle()
    await page.getByPlaceholder('Message Hermux').fill('show ui streaming')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const card2 = page.locator('.msg.assistant .hm-openui').last()
    await card2.getByText('Pick a plan').waitFor({ timeout: 15000 }).then(() => check(true, 'a streamed card renders'), () => check(false, 'a streamed card renders'))
    await idle()
    check((await page.locator('.msg.assistant', { hasText: 'Streaming plans' }).locator('.codeblock').count()) === 0, 'no "not shown" fallback after a streamed card')
    await page.getByPlaceholder('Message Hermux').fill('show broken ui')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await page.locator('.msg.assistant .codeblock', { hasText: 'openui-lang (not shown)' }).waitFor({ timeout: 15000 }).then(() => check(true, 'broken openui-lang falls back to the code'), () => check(false, 'broken openui-lang falls back to the code'))
    await idle()
    // live data: a Query() card asks the plugin once (POST /openui/call) and draws the answer
    const qcalls = () => calls().filter(c => c.http === 'POST' && c.path === '/api/plugins/hermes-mobile/openui/call')
    await page.getByPlaceholder('Message Hermux').fill('show live ui')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const liveCard = page.locator('.msg.assistant .hm-openui').last()
    await liveCard.getByText('Mock result one').waitFor({ timeout: 15000 }).then(() => check(true, 'a Query card draws the tool answer'), () => check(false, 'a Query card draws the tool answer'))
    check(qcalls().length === 1 && qcalls()[0].body.name === 'web_search' && qcalls()[0].body.args.query === 'openui', `one call to /openui/call with the card's args (${JSON.stringify(qcalls().map(c => c.body))})`)
    await idle()
    // a card form with a required list picker and a required date: pick like a finger (mouse click, then touch tap), send
    const bookFlow = async (p, press, label) => {
      const idleP = () => p.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
      await p.getByPlaceholder('Message Hermux').fill('show form ui')
      await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
      const c = p.locator('.msg.assistant .hm-openui').last()
      await c.getByText('Book a table').waitFor({ timeout: 15000 }).then(() => check(true, `${label}: the form card renders`), () => check(false, `${label}: the form card renders`))
      await idleP()
      const inside = () => c.evaluate(el => el.shadowRoot.textContent)
      await c.locator('input[name="name"]').fill('Sam')
      await press(c.getByRole('combobox'))
      await press(p.getByRole('option', { name: 'Four people' }))
      await sleep(300)
      check(((await c.getByRole('combobox').textContent()) || '').includes('Four people'), `${label}: the picker shows the pick`)
      let n = rpcs('prompt.submit').length
      await press(c.getByRole('button', { name: 'Book' }))
      await sleep(600)
      const empty = (await inside()).match(/This field is required/g) || []
      check(rpcs('prompt.submit').length === n && empty.length === 1, `${label}: only the empty date is refused (${empty.length} required notes, ${rpcs('prompt.submit').length - n} sent)`)
      await press(c.locator('.openui-date-picker-renderer-floating-input-container'))
      await press(p.locator('.openui-date-picker-renderer-floating-content button', { hasText: /^15$/ }).first())
      await sleep(300)
      await press(c.getByRole('button', { name: 'Book' }))
      for (let i = 0; i < 30 && rpcs('prompt.submit').length === n; i++) await sleep(100)
      const sent = rpcs('prompt.submit').pop()?.params.text
      check(/^Book it\n\n- name: Sam\n- size: 4\n- day: \d{4}-\d{2}-15$/.test(sent || ''), `${label}: the form sends the picked list item and day (${JSON.stringify(sent)})`)
      check(!(await inside()).includes('This field is required'), `${label}: no required note left`)
      await idleP()
    }
    await bookFlow(page, loc => loc.click({ timeout: 5000 }), 'card form (mouse)')
    const tp = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true })
    await tp.goto(WEB + '/')
    await tp.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await bookFlow(tp, loc => loc.tap({ timeout: 5000 }), 'card form (touch)')
    await tp.close()
    await idle()
  }

  // ── HTML preview inside replies ──
  {
    const idle = () => page.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
    await page.getByPlaceholder('Message Hermux').fill('show html streaming')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const pb = page.locator('.msg.assistant .codeblock').last().getByRole('button', { name: 'Preview', exact: true })
    await pb.waitFor({ timeout: 10000 }).catch(() => {})
    check((await pb.count()) === 1 && (await pb.isDisabled()), 'html preview: Preview is disabled while the reply streams')
    await idle()
    await page.getByPlaceholder('Message Hermux').fill('show html')
    await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const blk = page.locator('.msg.assistant .codeblock').last()
    await blk.getByRole('button', { name: 'Preview', exact: true }).waitFor({ timeout: 10000 })
    await idle()
    check(await blk.getByRole('button', { name: 'Preview', exact: true }).isEnabled(), 'html preview: Preview is enabled once the reply is complete')
    await blk.getByRole('button', { name: 'Preview', exact: true }).click()
    const fr = blk.locator('iframe.inline-frame')
    await fr.waitFor({ timeout: 5000 })
    check(!((await fr.getAttribute('sandbox')) || '').includes('allow-same-origin') && !((await fr.getAttribute('sandbox')) || '').includes('allow-top-navigation'), 'html preview: the sandbox has no allow-same-origin or allow-top-navigation')
    const inner = page.frameLocator('iframe.inline-frame').last()
    await inner.locator('#t').getByText('Hello frame ok').waitFor({ timeout: 5000 }).then(() => check(true, 'html preview: the page ran its script'), () => check(false, 'html preview: the page ran its script'))
    let hh = 0
    for (let i = 0; i < 30; i++) {
      hh = (await fr.boundingBox())?.height || 0
      if (hh > 200) break
      await sleep(100)
    }
    const vh = await page.evaluate(() => innerHeight)
    check(hh > 160 && hh <= vh * 0.6 + 1, `html preview: the frame grew to its page, capped at 60% of the window (${hh} of ${vh})`)
    // The frame behind the <iframe> element, not found by url: a full Chrome (macOS, new headless) reports no url ('') for an
    // srcdoc frame where Playwright's headless shell says 'about:srcdoc'.
    const rootFrame = await (await fr.elementHandle()).contentFrame()
    check(!!rootFrame && (await rootFrame.evaluate(() => typeof window.HermesAndroid)) === 'undefined', 'html preview: window.HermesAndroid is undefined inside the frame')
    // no-cors, so the mock's missing CORS headers can't be what blocks it: only the page's CSP (connect-src, from default-src 'none') can; the violation event names it.
    const probe = url => new Promise(res => {
      let v = ''
      document.addEventListener('securitypolicyviolation', e => { v = e.effectiveDirective })
      fetch(url, { mode: 'no-cors' }).then(() => setTimeout(() => res('ok'), 50), () => setTimeout(() => res('blocked by ' + v), 50))
    })
    check(!!rootFrame && (await rootFrame.evaluate(probe, MOCK + '/api/status')) === 'blocked by connect-src', 'html preview: fetch() from the inline frame is blocked (offline CSP)')
    await blk.getByRole('button', { name: 'Open preview full screen' }).click()
    await page.locator('.html-viewer iframe').waitFor({ timeout: 3000 })
    check((await page.locator('.html-viewer[role=dialog]').count()) === 1, 'html preview: Full screen opens the viewer')
    await page.locator('.html-viewer').getByRole('button', { name: 'Close preview' }).click()
    check((await page.locator('.html-viewer').count()) === 0, 'html preview: ✕ closes the viewer')
    await blk.getByRole('button', { name: 'Open preview full screen' }).click()
    await page.locator('.html-viewer').waitFor({ timeout: 3000 })
    await page.evaluate(() => window.hermesBack())
    await sleep(200)
    check((await page.locator('.html-viewer').count()) === 0, 'html preview: Android Back closes the viewer')
    await blk.getByRole('button', { name: 'Code', exact: true }).click()
    check((await blk.locator('iframe').count()) === 0 && (await blk.locator('pre').count()) === 1, 'html preview: Code switches back to the source')
  }

  // ── tool calls fold into one "Ran N tools" line; tap opens them ──
  await page.getByPlaceholder('Message Hermux').fill('use tools')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'All four done.' }).waitFor({ timeout: 5000 })
  const run = page.locator('.tool-run').last()
  check(((await run.textContent()) || '').includes('Ran 2 commands, read 1 file and searched once · 6s'), `one folded line for the run, in plain words (${await run.textContent()})`)
  const visibleCards = () => page.locator('.tool:visible', { hasText: /step [0-3]/ }).count()
  check((await visibleCards()) === 0, 'its cards are hidden')
  await run.click()
  check((await visibleCards()) === 4, `tap shows all four (${await visibleCards()})`)
  await run.click()
  check((await visibleCards()) === 0, 'tap again folds them')

  // ── tool cards in plain words (toolsay.ts): "Ran echo", "Read"; the raw name stays in the open card ──
  {
    await run.click()
    const titles = await page.locator('.tool:visible', { hasText: /step [0-3]/ }).locator('.tool-name').allTextContents()
    check(JSON.stringify(titles) === JSON.stringify(['Ran echo', 'Read', 'Searched', 'Ran echo']), `card titles in plain words (${JSON.stringify(titles)})`)
    const reasoned = page.locator('.reasoning', { hasText: 'thinking between calls' }).last()
    check(((await reasoned.locator('.reasoning-line').textContent().catch(() => '')) || '') === 'thinking between calls', 'a closed thought shows its first line')
    await run.click()
  }
  // ── a task-list call shows its steps and "1/2 done" instead of JSON ──
  await page.getByPlaceholder('Message Hermux').fill('plan it')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'Planned.' }).waitFor({ timeout: 5000 })
  {
    const card = page.locator('.tool', { has: page.locator('.tool-name', { hasText: 'Updated tasks' }) }).last()
    check(((await card.locator('.tool-label').textContent().catch(() => '')) || '') === '1/2 done', 'task card says 1/2 done')
    await card.locator('.tool-head').click()
    const items = card.locator('.tool-steps li')
    const steps = await items.allInnerTexts()
    check(steps.length === 2 && (await items.nth(0).getByRole('img', { name: 'done' }).count()) === 1 && steps[0].includes('Read') && (await items.nth(1).getByRole('img', { name: 'in progress' }).count()) === 1, `task card lists the steps (${JSON.stringify(steps)})`)
    check((await card.locator('.tool-section', { hasText: 'Arguments' }).count()) === 0 && (await card.locator('.tool-section', { hasText: 'Output' }).count()) === 0, 'no JSON arguments or output for a task list')
    await card.locator('.tool-head').click()
  }

  // ── motion: tool card bodies slide open and closed; the phone's reduced-motion setting skips it ──
  await setMotion(page, 'full') // about motion: the run's pages start with animations off (lib.cjs)
  await run.click()
  const card0 = page.locator('.tool:visible', { hasText: /step 0/ }).first()
  await card0.locator('.tool-head').click()
  await card0.locator('.tool-body').waitFor({ timeout: 3000 }).then(() => check(true, 'motion: the tool body appears'), () => check(false, 'motion: the tool body appears'))
  await sleep(350)
  check((await card0.locator('.tool-head').getAttribute('aria-expanded')) === 'true' && (await card0.locator('.collapse').evaluate(e => e.style.overflow)) === '', 'motion: at rest the open body is not clipped')
  await card0.locator('.tool-head').click()
  check((await card0.locator('.tool-body').count()) === 1, 'motion: the body is still there right after closing')
  await sleep(400)
  check((await card0.locator('.tool-body').count()) === 0, 'motion: the body is gone after the close animation')
  {
    // Height of the card's body every frame for 400 ms after a tap (0 once it is unmounted).
    const frames = () => card0.evaluate(card => new Promise(res => {
      const hs = []
      const t0 = performance.now()
      const tick = () => {
        const c = card.querySelector('.collapse')
        hs.push(c ? c.getBoundingClientRect().height : 0)
        if (performance.now() - t0 < 400) requestAnimationFrame(tick)
        else res(hs)
      }
      card.querySelector('.tool-head').click()
      requestAnimationFrame(tick)
    }))
    const rises = hs => hs.some((h, i) => i > 0 && h > hs[i - 1] + 0.5)
    const opening = await frames()
    check(opening[0] < opening[opening.length - 1] - 1 && !opening.slice(1).some((h, i) => h < opening[i] - 0.5), `motion: opening grows from nothing (${opening.map(Math.round).join(',')})`)
    const closing = await frames()
    check(closing[closing.length - 1] === 0 && !rises(closing), `motion: closing never jumps back to full size (${closing.map(Math.round).join(',')})`)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await card0.locator('.tool-head').click()
  await card0.locator('.tool-body').waitFor({ timeout: 3000 })
  await card0.locator('.tool-head').click()
  await sleep(50)
  check((await card0.locator('.tool-body').count()) === 0, 'motion: reduced motion closes the body at once')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await setMotion(page, 'off')
  await run.click()

  check((await page.locator('.turn-changes').count()) === 0, 'a turn with only terminal tools has no changes card')

  // ── a turn as the pinned Hermes streams it (the contract check's "read the note" flow): reasoning, one read_file call whose result
  //    comes as parsed JSON in `result` (no result_text), the answer in chunks ──
  await page.getByPlaceholder('Message Hermux').fill('read the note')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'The note says: contract note. Nothing else to report.' }).waitFor({ timeout: 5000 })
  const noteTool = page.locator('.tool', { has: page.locator('.tool-name[title="read_file"]') }).last()
  check((await noteTool.count()) === 1, 'real-shaped turn: the read_file call shows as a tool card')
  await noteTool.locator('.tool-head').click()
  await noteTool.locator('.tool-body').waitFor({ timeout: 3000 }).then(() => check(true, 'real-shaped turn: its body opens'), () => check(false, 'real-shaped turn: its body opens'))
  check((((await noteTool.locator('.tool-body').textContent()) || '').includes('contract note')), 'real-shaped turn: the card shows the JSON result')
  await noteTool.locator('.tool-head').click()
  await sleep(400)

  // ── a turn that wrote files ends with a card listing them; tap a file for its diff ──
  await page.getByPlaceholder('Message Hermux').fill('edit files')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'Edited.' }).waitFor({ timeout: 5000 })
  const tc = page.locator('.turn-changes')
  await tc.waitFor({ timeout: 5000 })
  check(((await tc.textContent()) || '').includes('2 files changed') && ((await tc.textContent()) || '').includes('+3 −1'), `changes card totals (${await tc.textContent()})`)
  check(await page.evaluate(() => { const w = document.querySelector('.turn-changes').closest('.chat > *'); return !!w && !!w.querySelector('.msg.assistant') && w.textContent.includes('Edited.') }), 'the card sits in the same child element as the last item')
  await tc.locator('.turn-changes-head').click()
  const rows = tc.locator('.turn-changes-row')
  check((await rows.count()) === 2, 'two file rows')
  const rowText = async i => ((await rows.nth(i).textContent()) || '').replace(/\s+/g, ' ')
  check((await rowText(0)).includes('a.txt') && (await rowText(0)).includes('+2 −0'), `row a.txt (${await rowText(0)})`)
  check((await rowText(1)).includes('b.txt') && (await rowText(1)).includes('+1 −1'), `row b.txt (${await rowText(1)})`)
  await rows.nth(1).click()
  await page.locator('.sheet-title', { hasText: '/root/projects/site/b.txt' }).waitFor({ timeout: 3000 }).then(() => check(true, 'file sheet titled with the path'), () => check(false, 'file sheet titled with the path'))
  check((await page.locator('.sheet .diff-view .dl', { hasText: 'new' }).count()) >= 1, 'file sheet shows the diff')
  {
    // A web address in a diff line is a link like anywhere else.
    await page.evaluate(() => { window.__opened = []; window.__realOpen = window.open; window.open = u => { window.__opened.push(String(u)); return null } })
    const dl = page.locator('.sheet .diff-view a.auto-link', { hasText: 'https://example.com/diff' })
    check((await dl.count()) === 1, 'a web address in a diff is a link')
    if (await dl.count()) await dl.click()
    check((await page.evaluate(() => window.__opened)).includes('https://example.com/diff'), 'tapping it opens it outside')
    await page.evaluate(() => { window.open = window.__realOpen })
  }
  await page.evaluate(() => window.hermesBack())
  await page.waitForFunction(() => !document.querySelector('.sheet'), null, { timeout: 3000 }).then(() => check(true, 'Back closes the file sheet'), () => check(false, 'Back closes the file sheet'))
  await tc.getByRole('button', { name: 'Checkpoints' }).click()
  await page.locator('.sheet-title', { hasText: 'File checkpoints' }).waitFor({ timeout: 3000 }).then(() => check(true, 'Checkpoints opens the file checkpoints sheet'), () => check(false, 'Checkpoints opens the file checkpoints sheet'))
  await page.evaluate(() => window.hermesBack())
  // Search still lands on the message that carries the card (scroll away first).
  await page.evaluate(() => { document.querySelector('.chat').scrollTop = 0 })
  await page.locator('header.topbar').getByRole('button', { name: 'Chat options' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Search in chat' }).click()
  await page.locator('.findbar input').fill('Edited.')
  await page.waitForFunction(() => {
    const el = document.querySelector('.chat'), m = [...document.querySelectorAll('.chat .msg.assistant')].find(x => x.textContent.includes('Edited.'))
    if (!el || !m) return false
    const r = m.getBoundingClientRect(), v = el.getBoundingClientRect()
    return r.bottom > v.top && r.top < v.bottom
  }, null, { timeout: 4000 }).then(() => check(true, 'search finds a reply that has a changes card'), () => check(false, 'search finds a reply that has a changes card'))
  await page.getByRole('button', { name: 'Close search' }).click()

  // ── web addresses in plain text open with the phone's default handler (window.open in a browser) ──
  await page.getByPlaceholder('Message Hermux').fill('see https://example.com/b')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'example.com/c' }).last().waitFor({ timeout: 5000 })
  {
    // openExternal's browser path is window.open; record the calls instead of opening real tabs.
    await page.evaluate(() => { window.__opened = []; window.__realOpen = window.open; window.open = u => { window.__opened.push(String(u)); return null } })
    const own = page.locator('.msg.user .bubble a.auto-link', { hasText: 'https://example.com/b' })
    check((await own.count()) === 1, 'a web address in my own message is a link')
    if (await own.count()) await own.click()
    const head = page.locator('.tool-head', { has: page.locator('.tool-name[title="web_extract"]') }).last()
    if (await head.count()) await head.click()
    else await page.locator('.tool-run').last().click().then(() => page.locator('.tool-head', { has: page.locator('.tool-name[title="web_extract"]') }).last().click())
    const out = page.locator('.tool-pre a.auto-link', { hasText: 'https://example.com/a' })
    check((await out.count()) >= 1 && (await out.last().textContent()) === 'https://example.com/a', 'a web address in a tool output is a link (trailing dot left out)')
    if (await out.count()) await out.last().click()
    const code = page.locator('.msg.assistant a.code-link code', { hasText: 'https://example.com/c' })
    check((await code.count()) === 1, 'a web address in inline code is a link')
    if (await code.count()) await code.click()
    check((await page.locator('.msg.assistant pre a', { hasText: 'example.com/d' }).count()) === 0, 'a code block stays plain')
    await sleep(300)
    const opened = await page.evaluate(() => window.__opened)
    check(['https://example.com/b', 'https://example.com/a', 'https://example.com/c'].every(u => opened.includes(u)), `tapping each opens it (${JSON.stringify(opened)})`)
    check((await page.locator('.msg.user .msg-time').count()) === 0, 'a link tap does not toggle the message time')
    await page.evaluate(() => { window.open = window.__realOpen })
  }

  // ── KaTeX and highlight.js ship as inert text too (hm-rich) and run on the first message with math or code ──
  // On a page of its own, so the bundle is loaded by this reply (the main page has drawn code blocks before).
  {
    const fp = await browser.newPage({ viewport: { width: 375, height: 812 } })
    fp.on('pageerror', e => { console.log('PAGEERROR (math page)', e.message); fail() })
    await fp.goto(WEB + '/')
    await fp.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    check(await fp.evaluate(() => document.getElementById('hm-rich')?.type === 'text/hm-lazy' && !window.__hmRich && !document.getElementById('hm-rich-css')), 'math and code colours not run at start')
    await fp.getByPlaceholder('Message Hermux').fill('show math')
    await fp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const reply = fp.locator('.msg.assistant', { hasText: 'Math done.' }).last()
    await reply.locator('.katex-display').first().waitFor({ timeout: 15000 }).then(() => check(true, 'display math renders from the lazy KaTeX'), () => check(false, 'display math renders from the lazy KaTeX'))
    check((await reply.locator('.katex:not(.katex-display .katex)').count()) >= 1 && !(await reply.innerText()).includes('e^{i'), 'inline math renders, its TeX is not shown')
    check((await reply.locator('.katex-display').count()) === 2, 'both display formulas render')
    check((await reply.locator('pre code .hljs-keyword, pre code .hljs-title, pre code .hljs-number').count()) > 0, 'the code block gets colours')
    check((await fp.locator('#hm-rich-css').count()) === 1, 'the KaTeX and highlight.js CSS is added once')
    // A formula's font must load from the bundle (data: URL), or KaTeX falls back to plain text widths.
    check(await fp.evaluate(() => [...document.styleSheets].some(s => s.ownerNode?.id === 'hm-rich-css' && [...s.cssRules].some(r => r.cssText.includes('KaTeX_Main') && r.cssText.includes('data:font/woff2')))), 'KaTeX fonts are inlined')
    await sleep(300)
    check(await fp.locator('.chat').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 80), 'the chat stays at the end once the formulas are drawn')
    await fp.close()
  }

  // ── Video links play inside the chat, only after a tap, one at a time ──
  {
    const vp = await browser.newPage({ viewport: { width: 375, height: 812 } })
    vp.on('pageerror', e => { console.log('PAGEERROR (video page)', e.message); fail() })
    // No real network in the tests: every outside address answers with a small page, and is counted.
    const hits = []
    await vp.route(/youtube-nocookie\.com|vimeo\.com|player\.example\.com|insecure\.example\.com/, r => {
      hits.push(r.request().url())
      return r.fulfill({ contentType: 'text/html', body: '<title>player</title>' })
    })
    await vp.route(/i\.ytimg\.com/, r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' }))
    await vp.goto(WEB + '/')
    const box = vp.getByPlaceholder('Message Hermux')
    await box.waitFor({ timeout: 15000 })
    await box.fill('show video')
    await vp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const reply = vp.locator('.msg.assistant', { hasText: 'Over the limit' }).last()
    await reply.waitFor({ timeout: 15000 })
    const cards = reply.locator('.video-embed')
    await cards.first().waitFor({ timeout: 5000 }).catch(() => {})
    check((await cards.count()) === 3, `video: a reply draws at most three players (${await cards.count()})`)
    const labels = await reply.locator('.video-embed-label').allInnerTexts()
    check(JSON.stringify(labels) === JSON.stringify(['YouTube', 'Vimeo', 'player.example.com']), `video: each card names its source (${JSON.stringify(labels)})`)
    check((await reply.locator('iframe').count()) === 0 && hits.length === 0, 'video: no frame and no player request before a tap')
    check((await reply.locator('a', { hasText: 'this talk' }).count()) === 1, 'video: a link inside a sentence stays a link, with its card after it')
    check((await reply.locator('a[href="https://youtu.be/dQw4w9WgXcQ"]').count()) === 0, 'video: a link that is its whole paragraph becomes the card')
    check((await reply.locator('a[href="https://youtu.be/aaaaaaaaaaa"]').count()) === 1, 'video: a link over the limit stays a link')
    check((await reply.locator('code', { hasText: 'bbbbbbbbbbb' }).count()) === 1 && (await reply.locator('a[href="https://example.com/page"]').count()) === 1, 'video: code and ordinary links are left alone')
    await reply.getByRole('button', { name: 'Play video from YouTube' }).click()
    const frame = reply.locator('.video-embed iframe')
    await frame.waitFor({ timeout: 3000 })
    const src = await frame.getAttribute('src')
    check(src.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?') && src.includes('autoplay=1'), `video: tap loads the site's player (${src})`)
    const sb = (await frame.getAttribute('sandbox')) || ''
    check(sb.includes('allow-scripts') && !sb.includes('allow-popups') && !sb.includes('allow-top-navigation'), `video: the frame cannot replace the app's page or open another (${sb})`)
    await reply.getByRole('button', { name: 'Play video from player.example.com' }).click()
    await sleep(100)
    check((await frame.count()) === 1 && (await frame.getAttribute('src')) === 'https://player.example.com/v/1', 'video: starting a player stops the one before it')
    check(!(await frame.getAttribute('onload')) && (await frame.getAttribute('sandbox')) === sb && !(await vp.evaluate(() => window.__evil)), 'video: attributes the model wrote on a frame are dropped')
    check(!hits.some(h => h.includes('insecure.example.com')), 'video: a frame without https is dropped')
    await reply.getByRole('button', { name: 'Stop video' }).click()
    check((await frame.count()) === 0, 'video: Stop goes back to the card')
    await reply.getByRole('button', { name: 'Play video from Vimeo' }).click()
    await frame.waitFor({ timeout: 3000 })
    await vp.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.hidden
    })
    await sleep(100)
    check((await frame.count()) === 0, 'video: leaving the app stops the player')
    await box.fill('look at https://youtu.be/ccccccccccc please')
    await vp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const mine = vp.locator('.msg.user', { hasText: 'look at' }).last()
    await mine.locator('.video-embed').waitFor({ timeout: 5000 }).then(() => check(true, 'video: a link in your own message gets a player too'), () => check(false, 'video: a link in your own message gets a player too'))
    await vp.close()
  }

  // ── the page's own Content-Security-Policy: no object, no <base>, scripts from any source (the lazy bundles run with new Function) and nothing else it does is blocked ──
  {
    const cp = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await cp.addInitScript(() => {
      window.__csp = []
      document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`))
    })
    await cp.goto(WEB + '/')
    await cp.getByPlaceholder('Message Hermux').fill('show diagram')
    await cp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await cp.locator('.msg.assistant svg', { hasText: 'Start' }).first().waitFor({ timeout: 15000 }).then(() => check(true, 'page CSP: the lazy Mermaid bundle still runs under it'), () => check(false, 'page CSP: the lazy Mermaid bundle still runs under it'))
    const pol = await cp.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '')
    check(/script-src [^;]*'unsafe-inline'[^;]*'unsafe-eval'/.test(pol) && /object-src 'none'/.test(pol) && /base-uri 'none'/.test(pol) && !/default-src|connect-src|img-src|frame-src/.test(pol), `page CSP: the main page carries a conservative policy (${pol})`)
    check((await cp.evaluate(() => window.__csp)).length === 0, `page CSP: it blocked nothing while the app started and drew a diagram (${JSON.stringify(await cp.evaluate(() => window.__csp))})`)
    check(await cp.evaluate(() => { const b = document.createElement('base'); b.href = 'https://attacker.example/'; document.head.append(b); const r = document.baseURI; b.remove(); return new URL(r).hostname !== 'attacker.example' }), 'page CSP: an injected <base> does not change where addresses point')
    await cp.close()
  }

  // ── an OpenUI card's web pictures wait for a tap in every chat (openui-hold.ts): nothing is fetched until "Load images" ──
  {
    const op = await browser.newPage({ viewport: { width: 375, height: 812 } })
    const hits = []
    await op.route(/(pics|join)\.test/, r => {
      hits.push(r.request().url())
      return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' })
    })
    await op.addInitScript(() => {
      const orig = WebSocket.prototype.send
      WebSocket.prototype.send = function (d) {
        window.__ws = this
        return orig.call(this, d)
      }
    })
    await op.goto(WEB + '/')
    await op.getByPlaceholder('Message Hermux').fill('show ui')
    await op.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await op.locator('.msg.assistant .hm-openui').last().getByText('Pick a plan').waitFor({ timeout: 15000 })
    await op.locator('.composer').getByRole('button', { name: 'Send' }).waitFor({ timeout: 8000 }).catch(() => {})
    const sid = rpcs('prompt.submit').pop().params.session_id
    const code = ['root = Card([head, pic, joined])', 'head = CardHeader("Picture card", "x")', 'pic = Image("Logo", "https://pics.test/a.png?d=secret")', 'joined = Image("Joined", "htt" + "ps://join.test/b.png")'].join('\n')
    await op.evaluate(([sid, text]) => {
      const send = type => window.__ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id: sid, payload: type === 'message.complete' ? { text } : {} } }) }))
      send('message.start')
      send('message.complete')
    }, [sid, 'Pictures:\n\n```openui-lang\n' + code + '\n```\n'])
    const card = op.locator('.msg.assistant', { hasText: 'Picture card' }).last()
    await card.locator('.hm-openui').getByText('Picture card').waitFor({ timeout: 15000 })
    await sleep(600)
    const srcs = () => card.locator('.hm-openui').evaluate(h => [...h.shadowRoot.querySelectorAll('img')].map(i => i.getAttribute('src') || ''))
    check(hits.length === 0 && (await srcs()).every(s => !/\.test/.test(s)), `card pictures: nothing is fetched before the tap, a joined address neither (${JSON.stringify(hits)})`)
    const line = card.locator('.card-held')
    const said = await line.innerText().catch(() => '')
    check(/held back/.test(said) && /pics\.test/.test(said) && /join\.test/.test(said), `card pictures: the line under the card names the sites (${said})`)
    await line.getByRole('button', { name: 'Load images' }).click({ timeout: 5000 }).catch(() => {})
    for (let i = 0; i < 30 && hits.length < 2; i++) await sleep(100)
    check(hits.some(u => /pics\.test/.test(u)) && hits.some(u => /join\.test/.test(u)), `card pictures: Load images fetches them (${JSON.stringify(hits)})`)
    check((await card.locator('.card-held').count()) === 0, 'card pictures: the line goes once they are loaded')
    await op.close()
  }

  // ── a reply's actions, by role and name: Copy (choose plain text) and Branch ──
  {
    const { WEB } = require('../lib.cjs')
    const ra = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await ra.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-42', profile: 'default' })))
    await ra.goto(WEB + '/')
    const reply = ra.getByText('answer s-42', { exact: true })
    await reply.waitFor({ timeout: 8000 })
    await ra.evaluate(() => { window.__copied = null; navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve() } })
    // The reply's own Copy is the last Copy button (the question above it has one too).
    await ra.getByRole('button', { name: 'Copy', exact: true }).last().click()
    const choose = ra.getByRole('dialog').filter({ hasText: 'Copy reply' })
    const asked = await choose.waitFor({ timeout: 3000 }).then(() => true, () => false)
    if (asked) await choose.getByRole('button', { name: /Text only/ }).click()
    await ra.waitForFunction(() => window.__copied !== null, null, { timeout: 2000 }).catch(() => {})
    const copied = await ra.evaluate(() => window.__copied)
    check(asked && copied === 'answer s-42', `reply actions: Copy on a reply asks how, and Text only copies the reply (${JSON.stringify(copied)})`)
    // Branch: Hermes is asked to branch this chat (the last turn: the whole chat, no count).
    const since = Date.now()
    await ra.getByRole('button', { name: 'Branch' }).last().click()
    await ra.waitForTimeout(500)
    const br = rpcs('session.branch').filter(c => c.t >= since)
    check(br.length === 1 && br[0].params.session_id === 'rt-s-42' && br[0].params.count === undefined, `reply actions: Branch asks Hermes to branch the chat (${JSON.stringify(br.map(c => c.params))})`)
    await ra.close()
  }

  // ── a calmer chat (task 11): a finished turn's work folds into one line above its answer; a failed step shows on it ──
  {
    // A stored chat of its own: new chats in the mock all share one id with the run's main page.
    const p = await t.browser.newPage({ viewport: { width: 360, height: 740 } })
    await p.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-98', profile: 'default' })))
    await p.goto(WEB + '/')
    await p.getByText('answer s-98', { exact: true }).waitFor({ timeout: 15000 })
    const box = p.getByPlaceholder('Message Hermux')
    await box.fill('fail a step')
    await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await p.getByText('End of the long answer.').waitFor({ timeout: 8000 })
    const line = p.getByRole('button', { name: /^Worked / })
    await line.waitFor({ timeout: 3000 }).catch(() => {})
    const words = ((await line.textContent().catch(() => '')) || '').trim()
    check(/^Worked (\d+s|\d+m \d+s) · 3 steps · 1 failed$/.test(words), `turn fold: the finished turn's work is one line with its time, its steps and the failed one (${words})`)
    const errColour = await line.getByText('· 1 failed').evaluate(el => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--err)'
      document.body.append(probe)
      const want = getComputedStyle(probe).color
      probe.remove()
      return getComputedStyle(el).color === want
    }).catch(() => false)
    check(errColour, 'turn fold: "1 failed" is in the error colour')
    const shownCards = () => p.getByRole('button', { name: /Ran echo/ }).count()
    check((await shownCards()) === 0 && (await p.getByRole('button', { name: /sub-agent/ }).count()) === 0, 'turn fold: while closed, its tool cards and its sub-agent line are hidden')
    check((await p.getByRole('button', { name: /^Thought/ }).count()) === 0, "turn fold: while closed, the answer's thought is part of the line")
    const atEnd = await p.getByText('End of the long answer.').evaluate(el => {
      let sc = el
      while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement
      return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80
    })
    check(atEnd, 'turn fold: folding as the turn finished kept a reader at the end there')
    // The numbers and the reply's actions stay where they were.
    const reply = p.locator('.msg.assistant', { hasText: 'End of the long answer.' })
    for (const name of ['Copy', 'Read aloud', 'Retry', 'Branch']) check((await reply.getByRole('button', { name }).count()) === 1, `turn fold: the answer keeps its ${name} button`)
    check(/tok\/s/.test((await reply.locator('.msg-meta').textContent().catch(() => '')) || ''), 'turn fold: the line under the answer keeps its speed')
    // Open: exactly what showed before, the failed step first in view.
    await line.click()
    check((await line.getAttribute('aria-expanded')) === 'true' && (await shownCards()) === 2, `turn fold: a tap opens the turn to its steps (${await shownCards()} cards)`)
    const failed = p.getByRole('button', { name: /sub-agent.*1 failed/ })
    const top = await failed.evaluate(el => {
      let sc = el
      while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement
      return Math.round(el.getBoundingClientRect().top - sc.getBoundingClientRect().top)
    }).catch(() => -1)
    check(top >= 0 && top <= 140, `turn fold: opened, the failed step is the first thing in view (${top} px from the top)`)
    const thought = p.getByRole('button', { name: /^Thought for \d+s$/ })
    check((await thought.count()) >= 1, `turn fold: opened, the answer's thought says how long it took (${await p.getByRole('button', { name: /^Thought/ }).allTextContents()})`)
    if (await thought.count()) {
      const row = await thought.last().evaluate(el => ({ h: el.getBoundingClientRect().height, text: el.textContent }))
      check(row.h < 40 && row.text.includes('I have the result, now I can answer.'), `reasoning: "Thought for" and the first line share one row (${Math.round(row.h)} px, ${row.text})`)
    }
    // The choice is kept while the chat stays open: a later turn does not close it.
    await box.fill('use tools')
    await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await p.getByText('All four done.').waitFor({ timeout: 5000 })
    await p.locator('.status-line').waitFor({ state: 'detached', timeout: 5000 }) // that turn has ended
    check((await line.first().getAttribute('aria-expanded')) === 'true', 'turn fold: a turn opened by a tap stays open while the chat is open')
    await line.first().click()
    check((await line.first().getAttribute('aria-expanded')) === 'false' && (await shownCards()) === 0, 'turn fold: another tap closes it again')
    await p.close()
  }

  // ── a thought the page did not watch (a chat opened from history) reads "Thoughts" ──
  {
    const { WEB } = require('../lib.cjs')
    const hp = await t.browser.newPage({ viewport: { width: 360, height: 740 } })
    await hp.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-work', profile: 'default' })))
    await hp.goto(WEB + '/')
    await hp.getByText('worked answer 59', { exact: true }).waitFor({ timeout: 8000 })
    await hp.getByRole('button', { name: /^Worked / }).last().click()
    const title = hp.locator('.reasoning', { hasText: 'Now answer task 59.' }).locator('.reasoning-title')
    await title.waitFor({ timeout: 3000 }).catch(() => {})
    check(((await title.textContent().catch(() => '')) || '') === 'Thoughts', `a thought from history reads "Thoughts" (${await title.textContent().catch(() => 'none')})`)
    // Expanding a thought renders Markdown (headings, bold, lists, inline code, code blocks) just like replies.
    await hp.getByPlaceholder('Message Hermux').fill('rich thought')
    await hp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const richReply = hp.locator('.msg.assistant', { hasText: 'Rich thought answer.' }).last()
    await richReply.waitFor({ timeout: 8000 })
    await richReply.locator('.reasoning-head').click()
    const body = richReply.locator('.reasoning-body')
    await body.waitFor({ timeout: 3000 })
    const md = await body.evaluate(el => ({
      md: el.querySelectorAll('.md').length,
      h2: el.querySelector('.md h2')?.textContent || '',
      strong: el.querySelector('.md strong')?.textContent || '',
      code: el.querySelector('.md code')?.textContent || '',
      lis: el.querySelectorAll('.md ul li').length,
      pre: el.querySelector('.md .codeblock pre')?.textContent?.trim() || '',
      ws: getComputedStyle(el).whiteSpace
    }))
    check(md.md === 1 && md.h2 === 'Plan' && md.strong === 'bold' && md.code === 'cfg.json' && md.lis === 2 && md.pre === 'const n = 1' && md.ws === 'normal', `reasoning renders Markdown like replies (${JSON.stringify(md)})`)
    await hp.close()
  }
}
