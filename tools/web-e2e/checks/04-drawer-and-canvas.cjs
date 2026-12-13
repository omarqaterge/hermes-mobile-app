// Older chats, deleting a chat, the working shimmer, canvas saving, canvas HTML, the canvas gallery.
const path = require('path')
const { SHOTS, calls, rpcs, sleep, check, mock } = require('../lib.cjs')

module.exports = async t => {
  const { page } = t
  // ── #7 show older chats ──────────────────────────────
  await page.getByRole('button', { name: 'Sessions' }).click()
  const olderBtn = page.getByRole('button', { name: 'Show older chats' })
  await olderBtn.waitFor({ timeout: 5000 })
  const before = await page.locator('.drawer .session-row').count()
  await olderBtn.click()
  await page.waitForFunction(() => document.querySelectorAll('.drawer .session-row').length > 100, null, { timeout: 5000 })
  const after = await page.locator('.drawer .session-row').count()
  const lim = rpcs('session.list').map(c => c.params.limit)
  check(before === 80 && after === 154 && lim.includes(180), `older chats load (${before} → ${after}, limits ${[...new Set(lim)]})`)
  check((await olderBtn.count()) === 0, 'button hides when everything is loaded')

  // ── deleting a chat also clears its leftover photos/files/canvas on the phone ──
  const lastRow = page.locator('.drawer .session-row').last()
  const delId = await lastRow.evaluate(el => el.textContent)
  await lastRow.getByRole('button', { name: 'Chat options' }).click()
  await page.locator('.menu-item.danger').click()
  await page.locator('.dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await sleep(600)
  const delRpcs = rpcs("session.delete")
  const cleanups = calls().filter(c => c.http === 'POST' && c.path === '/api/plugins/hermes-mobile/cleanup')
  check(delRpcs.length === 1 && cleanups.length === 1 && Array.isArray(cleanups[0].body?.keep), `deleting a chat asks the plugin to clean up (${delRpcs.length} delete, ${cleanups.length} cleanup, row ${JSON.stringify(delId.slice(0, 30))})`)
  // ── a working chat's title shimmers in the list (no dot), and only while the list can be seen ──
  await mock({ activity: [{ session: 's-9', text: 'Thinking…', short: 'Thinking', profile: 'default', review: false, ts: Date.now() / 1000 }] })
  const workingRow = page.locator('.drawer .session-row').filter({ has: page.locator('.session-title', { hasText: /^Chat 9$/ }) })
  const shimmer = workingRow.locator('.session-title.working')
  await shimmer.waitFor({ timeout: 12000 }).then(() => check(true, 'working chat: its title shimmers'), () => check(false, 'working chat: its title shimmers'))
  await shimmer.scrollIntoViewIfNeeded()
  const shimmerState = () => shimmer.evaluate(el => { const c = getComputedStyle(el); return { name: c.animationName, play: c.animationPlayState, pos: c.maskPosition || c.webkitMaskPosition } })
  const s1 = await shimmerState()
  await sleep(300)
  const s2 = await shimmerState()
  check(s1.name === 'working-shimmer' && s1.play === 'running' && s1.pos !== s2.pos, `working chat: the band moves (${s1.pos} → ${s2.pos})`)
  check((await workingRow.locator('.working-dot').count()) === 0, 'working chat: no blinking dot')
  check((await workingRow.locator('.visually-hidden', { hasText: 'Working' }).count()) === 1, 'working chat: screen readers hear Working')
  await page.screenshot({ path: path.join(SHOTS, 'working-title-shimmer.png') })
  await page.mouse.click(360, 400)
  await sleep(400)
  check((await shimmerState()).play === 'paused', 'working chat: the shimmer stops while the list is closed')
  await page.getByRole('button', { name: 'Sessions' }).click()
  await sleep(400)
  check((await shimmerState()).play === 'running', 'working chat: the shimmer starts again with the list open')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  check((await shimmerState()).name === 'none', 'working chat: no shimmer with reduced motion')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await mock({ activity: [] })
  await shimmer.waitFor({ state: 'detached', timeout: 8000 }).then(() => check(true, 'working chat: the shimmer ends with the turn'), () => check(false, 'working chat: the shimmer ends with the turn'))
  await page.mouse.click(360, 400) // close drawer (backdrop)
  await sleep(400)

  // ── #8 canvas: an edit made right before switching chats is saved ──
  await page.getByRole('button', { name: 'Canvas' }).first().click()
  await page.locator('.canvas-panel').waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'New document' }).first().click()
  await page.locator('.picker-opt, .set-row', { hasText: 'Notes / document' }).click()
  await page.locator('.dialog input').fill('Plan')
  await page.locator('.dialog button', { hasText: 'Create' }).click()
  const editor = page.locator('textarea.editor-text')
  await editor.waitFor({ timeout: 5000 })
  const storedBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('hm.lastSession') || '{}').id)
  await editor.fill('typed just before switching')
  await page.evaluate(() => window.hermesOpenSession('s-5')) // e.g. a notification tapped right away
  await sleep(800)
  const puts = calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/canvas/doc')
  check(puts.length === 1 && puts[0].body.content === 'typed just before switching' && puts[0].body.session === storedBefore, `pending canvas edit saved to its own chat (${JSON.stringify(puts.map(p => [p.body.session, p.body.content]))}, chat ${storedBefore})`)

  // ── #9 canvas html: offline CSP blocks forms; alert() → app toast ──
  await page.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Canvas' }).first().click()
  await page.getByRole('button', { name: 'New document' }).first().click()
  await page.locator('.picker-opt, .set-row', { hasText: 'Web page' }).click()
  await page.locator('.dialog input').fill('Page')
  await page.locator('.dialog button', { hasText: 'Create' }).click()
  await editor.waitFor({ timeout: 5000 })
  await editor.fill('<p>hi</p><script>alert("hello from the page")</script>')
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Run' }).click()
  await page.locator('.toast', { hasText: 'hello from the page' }).waitFor({ timeout: 5000 }).then(
    () => check(true, 'alert() shows as an app toast'),
    () => check(false, 'alert() shows as an app toast')
  )
  const srcdoc = await page.locator('iframe.html-frame').getAttribute('srcdoc')
  check(srcdoc.includes("form-action 'none'"), 'offline CSP includes form-action none')
  // A tapped link in the page opens outside (the default browser) instead of loading inside the frame.
  await page.evaluate(() => { window.__opened = []; window.__realOpen = window.open; window.open = u => { window.__opened.push(String(u)); return null } })
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Edit' }).click()
  await editor.fill('<a id="l" href="https://example.com/x">go</a> <a id="m" href="mailto:a@example.com">mail</a> <a id="j" href="javascript:void(0)">js</a> <button id="w" onclick="window.open(\'https://example.com/w\')">open</button>')
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Run' }).click()
  // Tap once the page has loaded (a click racing the srcdoc load was sometimes lost in headless Chromium).
  const inFrame = page.frameLocator('iframe.html-frame')
  await inFrame.locator('#l').waitFor()
  await sleep(300)
  await inFrame.locator('#l').click()
  await sleep(250)
  check((await page.locator('.dialog').count()) === 0 && (await page.evaluate(() => window.__opened)).includes('https://example.com/x'), 'canvas: a tapped link opens outside, no question')
  // One tap opens one link directly: another within 5 s asks (the page could open many from one tap).
  await inFrame.locator('#m').click()
  const mailDlg = page.locator('.dialog', { hasText: 'mailto:a@example.com' })
  await mailDlg.waitFor({ timeout: 3000 }).then(() => check(true, 'canvas: a second link within 5 s asks first'), () => check(false, 'canvas: a second link within 5 s asks first'))
  await mailDlg.locator('button', { hasText: 'Open' }).click()
  await sleep(5200)
  await inFrame.locator('#w').click()
  await sleep(250)
  await inFrame.locator('#j').click()
  await sleep(250)
  const openedCanvas = await page.evaluate(() => window.__opened)
  // (A javascript: link is not the app's to open; Chromium doesn't run one in a sandboxed frame either.)
  check(JSON.stringify(openedCanvas) === JSON.stringify(['https://example.com/x', 'mailto:a@example.com', 'https://example.com/w']), `canvas: a mail link and window.open open outside too; a javascript: link is not handed over (${JSON.stringify(openedCanvas)})`)
  check((await page.locator('.dialog').count()) === 0, 'canvas: window.open after a tap asks nothing')
  const frameUrl = await inFrame.locator('body').evaluate(() => location.href)
  check(frameUrl === 'about:srcdoc', `frame stayed on the document (${frameUrl})`)
  // A page that sends a link without a tap (here on load) asks first; schemes other than web and mail are dropped.
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Edit' }).click()
  await editor.fill('<p>x</p><script>parent.postMessage({hmCanvasLink:"intent://evil"},"*");setTimeout(function(){window.open("https://example.com/auto")},200)</script>')
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Run' }).click()
  const linkDlg = page.locator('.dialog', { hasText: 'https://example.com/auto' })
  await linkDlg.waitFor({ timeout: 5000 }).then(() => check(true, 'canvas: a link the page sends on its own asks to open outside'), () => check(false, 'canvas: a link the page sends on its own asks to open outside'))
  check((await page.locator('.dialog').count()) === 1 && !(await page.evaluate(() => window.__opened)).some(u => u.startsWith('intent:')), 'canvas: a non-web link from the page is dropped')
  await linkDlg.locator('button', { hasText: 'Cancel' }).click()
  // Back to a page that sends nothing on its own (the gallery below previews it).
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Edit' }).click()
  await editor.fill('<a id="l" href="https://example.com/x">go</a>')
  await page.locator('.canvas-toolbar .seg button', { hasText: 'Run' }).click()
  await page.evaluate(() => { window.open = window.__realOpen })
  await page.screenshot({ path: path.join(SHOTS, 'hm-shot-canvas.png') })

  // ── Canvas gallery: every chat's canvas documents by type, searchable, opened on their own chat's canvas ──
  await page.getByRole('button', { name: 'New document' }).first().click()
  await page.locator('.picker-opt, .set-row', { hasText: 'Notes / document' }).click()
  await page.locator('.dialog input').fill('Soup')
  await page.locator('.dialog button', { hasText: 'Create' }).click()
  await editor.waitFor({ timeout: 5000 })
  await editor.fill('# Soup\n\nTomato and basil')
  await sleep(1200) // autosave
  await page.getByRole('button', { name: 'More' }).click()
  check((await page.locator('.set-row', { hasText: /Save to library|Gallery category/ }).count()) === 0, 'gallery: nothing to save or file from the canvas menu')
  await page.evaluate(() => window.hermesBack())
  await page.getByRole('button', { name: 'Close canvas' }).click()
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.locator('.nav-tile', { hasText: 'Hermux' }).click()
  await page.locator('.hub-card', { hasText: 'Canvas gallery' }).filter({ hasText: /\d+ documents/ }).waitFor({ timeout: 5000 }).then(() => check(true, 'hub: gallery summary'), () => check(false, 'hub: gallery summary'))
  await page.locator('.hub-card', { hasText: 'Canvas gallery' }).click()
  await page.locator('.lib-cats button', { hasText: 'HTML 1' }).waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: categories are the types, with counts'), () => check(false, 'gallery: categories are the types, with counts'))
  check((await page.locator('.lib-cats button', { hasText: /^Markdown \d/ }).count()) === 1, 'gallery: a Markdown category')
  check((await page.locator('.gallery-card', { hasText: 'Plan' }).count()) === 1 && (await page.locator('.gallery-card', { hasText: 'Page' }).count()) === 1, 'gallery: documents from every chat, nothing saved by hand')
  check((await page.locator('.gallery-card', { hasText: 'Soup' }).locator('.gallery-from', { hasText: 'Chat 5' }).count()) === 1, 'gallery: each card names its chat')
  await page.screenshot({ path: path.join(SHOTS, 'hm-shot-gallery.png') })
  await page.locator('.lib-cats button', { hasText: 'HTML 1' }).click()
  check((await page.locator('.gallery-card').count()) === 1 && (await page.locator('.gallery-card', { hasText: 'Page' }).count()) === 1, 'gallery: a type chip filters the list')
  await page.locator('.lib-cats button', { hasText: /^All/ }).click()
  // Search: by content (Soup's text), then by title, then no match.
  await page.getByPlaceholder('Search titles and text…').fill('basil')
  await page.waitForFunction(() => document.querySelectorAll('.gallery-card').length === 1, null, { timeout: 5000 }).then(() => check(true, 'gallery: search finds a document by its text'), () => check(false, 'gallery: search finds a document by its text'))
  check((await page.locator('.gallery-card', { hasText: 'Soup' }).count()) === 1, 'gallery: the right one')
  {
    const s = calls().filter(c => c.http === 'GET' && c.path === '/api/plugins/hermes-mobile/gallery' && /q=/.test(c.query))
    check(s.length >= 1 && new URLSearchParams(s[s.length - 1].query).get('q') === 'basil', `gallery: Hermes is asked to search (${s.map(c => c.query).join(' ')})`)
    check(s.length <= 2, `gallery: typing doesn't send a search per key (${s.length})`)
  }
  await page.getByPlaceholder('Search titles and text…').fill('plan')
  await page.waitForFunction(() => [...document.querySelectorAll('.gallery-card .gallery-title')].map(e => e.textContent).join() === 'Plan', null, { timeout: 5000 }).then(() => check(true, 'gallery: search by title'), () => check(false, 'gallery: search by title'))
  await page.getByPlaceholder('Search titles and text…').fill('zzz-nothing')
  await page.getByText('Nothing matches “zzz-nothing”').waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: no match says so'), () => check(false, 'gallery: no match says so'))
  // Leaving and coming back starts with an empty search box and the whole gallery.
  await page.evaluate(() => window.hermesBack())
  await page.locator('.hub-card', { hasText: 'Canvas gallery' }).click()
  check((await page.getByPlaceholder('Search titles and text…').inputValue()) === '', 'gallery: the last search is not kept')
  await page.waitForFunction(() => document.querySelectorAll('.gallery-card').length >= 3, null, { timeout: 5000 }).then(() => check(true, 'gallery: back to the whole list'), () => check(false, 'gallery: back to the whole list'))
  check((await page.getByText(/Nothing matches/).count()) === 0, 'gallery: no stale "Nothing matches"')
  // An old Library copy saved without a chat: "Saved copy", not "Chat deleted"; its ⋮ shares the label's row.
  check((await page.locator('.gallery-card', { hasText: 'Old notes' }).locator('.gallery-from', { hasText: 'Saved copy' }).count()) === 1, 'gallery: a copy saved without a chat says Saved copy')
  check((await page.locator('.gallery-card', { hasText: 'Old notes' }).locator('.gallery-from', { hasText: 'Chat deleted' }).count()) === 0, 'gallery: no "Chat deleted" for it')
  await page.locator('.gallery-card', { hasText: 'Old notes' }).click()
  await page.locator('.lib-viewer .canvas-md', { hasText: 'Kept from before' }).waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: saved copy preview'), () => check(false, 'gallery: saved copy preview'))
  {
    const bar = page.locator('.lib-viewer-bar')
    check((await bar.getByRole('button', { name: /Open canvas|Go to chat/ }).count()) === 0, 'gallery: a saved copy has no chat buttons')
    check((await bar.locator('span', { hasText: 'saved copy' }).count()) === 1, 'gallery: the preview says saved copy')
    const label = await bar.locator('> span').boundingBox()
    const dots = await bar.getByRole('button', { name: 'Item options' }).boundingBox()
    check(!!label && !!dots && dots.y < label.y + label.height && dots.x > label.x, `gallery: the ⋮ sits on the label's row, not alone (${JSON.stringify({ label, dots })})`)
  }
  await page.evaluate(() => window.hermesBack())
  await page.locator('.lib-viewer').waitFor({ state: 'detached', timeout: 3000 })
  await page.waitForFunction(() => document.querySelectorAll('.gallery-card').length >= 3, null, { timeout: 5000 })
  await page.locator('.gallery-card', { hasText: 'Page' }).click()
  await page.locator('.lib-viewer iframe.html-frame').waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: a web page runs in the preview (offline sandbox)'), () => check(false, 'gallery: a web page runs in the preview (offline sandbox)'))
  await page.evaluate(() => window.hermesBack())
  await page.locator('.gallery-card', { hasText: 'Soup' }).click()
  await page.locator('.lib-viewer .canvas-md', { hasText: 'Tomato and basil' }).waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: markdown preview'), () => check(false, 'gallery: markdown preview'))
  check((await page.locator('.lib-viewer-bar', { hasText: 'from “Chat 5”' }).count()) === 1, 'gallery: the preview says which chat it is from')
  await page.getByRole('button', { name: 'Item options' }).click()
  check((await page.locator('.set-row', { hasText: 'Move to category' }).count()) === 0, 'gallery: no hand-made categories')
  await page.evaluate(() => window.hermesBack())
  await sleep(300)
  await page.evaluate(() => window.hermesBack())
  await page.locator('.lib-viewer').waitFor({ state: 'detached', timeout: 3000 })
  // Open canvas: goes to the chat the document was made in (not the one on screen) with its canvas on it.
  await page.locator('.gallery-card', { hasText: 'Plan' }).click()
  await page.getByRole('button', { name: 'Open canvas' }).click()
  await page.locator('.canvas-panel').waitFor({ timeout: 5000 })
  await sleep(800)
  {
    const now = await page.evaluate(() => JSON.parse(localStorage.getItem('hm.lastSession') || '{}').id)
    check(now === storedBefore, `gallery: Open canvas went to the document's own chat (${now}, want ${storedBefore})`)
    check((await page.locator('.screen').count()) === 0, 'gallery: the screen closes for the canvas')
    check((await page.locator('.canvas-tab.on', { hasText: 'Plan' }).count()) === 1, 'gallery: the canvas shows that document')
  }
  await page.getByRole('button', { name: 'Close canvas' }).click()
  // Go to chat: back to Chat 5 without the canvas.
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.locator('.nav-tile', { hasText: 'Hermux' }).click()
  await page.locator('.hub-card', { hasText: 'Canvas gallery' }).click()
  await page.locator('.gallery-card', { hasText: 'Soup' }).click()
  await page.getByRole('button', { name: 'Go to chat' }).click()
  await page.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 5000 }).then(() => check(true, 'gallery: Go to chat opens the chat it was made in'), () => check(false, 'gallery: Go to chat opens the chat it was made in'))
  check((await page.locator('.canvas-panel').count()) === 0 && (await page.locator('.screen').count()) === 0, 'gallery: Go to chat leaves the canvas closed')
  // Delete removes it from its chat's canvas.
  await page.getByRole('button', { name: /^Sessions/ }).click()
  await page.locator('.nav-tile', { hasText: 'Hermux' }).click()
  await page.locator('.hub-card', { hasText: 'Canvas gallery' }).click()
  await page.locator('.gallery-card', { hasText: 'Plan' }).click()
  await page.getByRole('button', { name: 'Item options' }).click()
  await page.locator('.set-row', { hasText: 'Delete' }).click()
  await page.locator('.dialog button', { hasText: 'Delete' }).click()
  await page.locator('.gallery-card', { hasText: 'Plan' }).waitFor({ state: 'detached', timeout: 5000 }).then(() => check(true, 'gallery: delete'), () => check(false, 'gallery: delete'))
  {
    const del = calls().filter(c => c.http === 'DELETE' && c.path === '/api/plugins/hermes-mobile/canvas/doc')
    check(del.length === 1 && new URLSearchParams(del[0].query).get('session') === storedBefore, `gallery: delete removes it from its own chat's canvas (${JSON.stringify(del.map(d => d.query))})`)
  }
  await page.evaluate(() => window.hermesBack())
  await page.evaluate(() => window.hermesBack())
  await sleep(300)
  check((await page.locator('.screen').count()) === 0, 'gallery: Back returns to the hub, then the chat')
  await page.getByRole('button', { name: 'Canvas' }).first().click()
  await page.locator('.canvas-panel').waitFor({ timeout: 5000 })

  // ── chat list order by last activity: resuming an old chat and sending moves it to Today ──
  {
    const { WEB, MOCK } = require('../lib.cjs')
    const savedPrefs = await fetch(MOCK + '/api/plugins/hermes-mobile/prefs').then(r => r.json()).then(r => r.order ?? null, () => null)
    const openPage = async (viewport = { width: 375, height: 812 }, seed = {}) => {
      const p = await t.browser.newPage({ viewport })
      await p.addInitScript(vals => {
        if (!sessionStorage.getItem('__hm_order_seeded')) {
          localStorage.clear()
          for (const [k, v] of Object.entries(vals)) localStorage.setItem(k, v)
          sessionStorage.setItem('__hm_order_seeded', '1')
        }
      }, seed)
      await p.goto(WEB + '/')
      await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
      return p
    }
    const helpers = p => {
      const drawer = p.locator('.drawer')
      const shown = () => drawer.evaluate(el => el.getBoundingClientRect().left >= 0)
      const until = async (fn, ms = 5000) => {
        for (let end = Date.now() + ms; Date.now() < end; ) {
          if (await fn()) return true
          await p.waitForTimeout(80)
        }
        return fn()
      }
      const title = name => drawer.locator('.session-title', { hasText: new RegExp(`^${name}$`) })
      const y = async name => (await title(name).boundingBox())?.y ?? NaN
      const group = async name => {
        const ry = await y(name)
        let label = ''
        for (const h of await drawer.locator('.group-title').all()) {
          const b = await h.boundingBox()
          if (b && b.y < ry) label = (await h.textContent()).trim()
        }
        return label
      }
      return {
        drawer, shown, until, title, y, group,
        open: async () => { await p.getByRole('button', { name: /^Sessions/ }).click(); await until(shown) },
        close: async () => { await p.mouse.click(360, 400); await until(async () => !(await shown())) }
      }
    }

    const cl = await openPage()
    const c = helpers(cl)
    try {
      await c.open()
      // 1. Background reply does NOT jump rows while the drawer is open, then moves to Today when reopened.
      check((await c.group('Chat 70')) === 'This week' && (await c.y('Chat 69')) < (await c.y('Chat 70')), `chat order: before activity, Chat 70 sits under This week (${await c.group('Chat 70')})`)
      await mock({ bump: 's-70', complete: 's-70' })
      const arrived = await c.until(async () => (await c.drawer.locator('.session-row', { hasText: /^Chat 70/ }).locator('.unread-dot').count()) === 1, 6000)
      const [y69, y70, y71] = [await c.y('Chat 69'), await c.y('Chat 70'), await c.y('Chat 71')]
      check(arrived && y69 < y70 && y70 < y71 && (await c.group('Chat 70')) === 'This week', `chat order: background reply keeps rows still while drawer stays open (${arrived}, ${await c.group('Chat 70')})`)
      await c.close()
      await c.open()
      const topBefore = Math.min(...(await Promise.all(['Chat 0', 'Running chat', 'Card chat', 'Stale edit chat'].map(c.y))))
      check((await c.y('Chat 70')) < topBefore && (await c.group('Chat 70')) === 'Today', `chat order: reopening drawer puts Chat 70 first under Today (${await c.group('Chat 70')})`)

      // 2. Resuming an old chat (Chat 68, This week) and sending a message moves it to Today right away (even without a background bump) and persists across reload.
      check((await c.group('Chat 68')) === 'This week', `chat order: Chat 68 starts under This week (${await c.group('Chat 68')})`)
      await c.title('Chat 68').scrollIntoViewIfNeeded()
      await c.title('Chat 68').click()
      await cl.locator('.msg.assistant', { hasText: 'answer s-68' }).waitFor({ timeout: 5000 })
      await cl.getByPlaceholder('Message Hermux').fill('resuming an old chat')
      await cl.locator('.composer').getByRole('button', { name: 'Send' }).click()
      await cl.locator('.msg.user', { hasText: 'resuming an old chat' }).waitFor({ timeout: 5000 })
      await c.open()
      check((await c.y('Chat 68')) < (await c.y('Chat 70')) && (await c.group('Chat 68')) === 'Today', `chat order: resuming Chat 68 and sending moves it to the top under Today (${await c.group('Chat 68')})`)
      await cl.reload()
      await cl.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
      await c.open()
      check((await c.y('Chat 68')) < (await c.y('Chat 70')) && (await c.group('Chat 68')) === 'Today', `chat order: Chat 68 stays under Today after reload (${await c.group('Chat 68')})`)

      // 3. Legacy flat manual order from earlier versions no longer hides date sections; resuming an old chat still moves it to Today, and pinned stays manual.
      const legacy = { pinned: ['s-1'], manual: ['s-71', 's-69', 's-70', 's-68'], at: Date.now() }
      await mock({ prefsOrder: legacy })
      const cm = await openPage({ width: 375, height: 812 }, { 'hm.order.v1.default': JSON.stringify(legacy) })
      try {
        const mh = helpers(cm)
        await mh.open()
        check((await mh.drawer.getByRole('button', { name: 'Sort by recent' }).count()) === 0, 'chat order: no Sort by recent button; date sections always show')
        check((await mh.group('Chat 68')) === 'This week' && (await mh.drawer.locator('.group-title', { hasText: 'Pinned' }).count()) === 1, `chat order: legacy flat manual order keeps Pinned and restores date sections (${await mh.group('Chat 68')})`)
        await mh.title('Chat 68').scrollIntoViewIfNeeded()
        await mh.title('Chat 68').click()
        await cm.locator('.msg.assistant', { hasText: 'answer s-68' }).waitFor({ timeout: 5000 })
        await cm.getByPlaceholder('Message Hermux').fill('legacy order resume')
        await cm.locator('.composer').getByRole('button', { name: 'Send' }).click()
        await cm.locator('.msg.user', { hasText: 'legacy order resume' }).waitFor({ timeout: 5000 })
        await mh.open()
        check((await mh.group('Chat 68')) === 'Today' && (await mh.y('Chat 68')) < (await mh.y('Chat 0')), `chat order: with legacy prefs, resuming Chat 68 and sending moves it to the top under Today (${await mh.group('Chat 68')})`)
      } finally {
        await cm.close()
        await mock({ prefsOrder: savedPrefs })
      }

      // 4. Within-section custom order keeps rows reordered inside each section while keeping date sections visible; new activity in a reordered chat still moves it to the top of Today.
      const secOrder = { pinned: ['s-1'], manual: ['#sections', 's-71', 's-69', 's-68'], at: Date.now() }
      await mock({ prefsOrder: secOrder })
      const cs = await openPage({ width: 375, height: 812 }, { 'hm.order.v1.default': JSON.stringify(secOrder) })
      try {
        const sh = helpers(cs)
        await sh.open()
        const [y71, y69, y68] = [await sh.y('Chat 71'), await sh.y('Chat 69'), await sh.y('Chat 68')]
        check((await sh.group('Chat 71')) === 'This week' && y71 < y69 && y69 < y68, `chat order: within-section order arranges rows inside This week while keeping date headings (${y71} < ${y69} < ${y68})`)
        // Sending a message in Chat 68 unplaces it and moves it to the top of Today, while Chat 71 stays above Chat 69 inside This week.
        await sh.title('Chat 68').scrollIntoViewIfNeeded()
        await sh.title('Chat 68').click()
        await cs.locator('.msg.assistant', { hasText: 'answer s-68' }).waitFor({ timeout: 5000 })
        await cs.getByPlaceholder('Message Hermux').fill('move reordered chat to today')
        await cs.locator('.composer').getByRole('button', { name: 'Send' }).click()
        await cs.locator('.msg.user', { hasText: 'move reordered chat to today' }).waitFor({ timeout: 5000 })
        await sh.open()
        check((await sh.group('Chat 68')) === 'Today' && (await sh.y('Chat 68')) < (await sh.y('Chat 0')), `chat order: sending in a within-section reordered chat moves it to the top of Today (${await sh.group('Chat 68')})`)
        check((await sh.group('Chat 71')) === 'This week' && (await sh.y('Chat 71')) < (await sh.y('Chat 69')), 'chat order: other chats in This week keep their within-section order')

        // Real long-press + drag inside Today: dragging Chat 0 above Chat 68 reorders within Today without hiding date headings.
        await cs.evaluate(() => { document.querySelector('.drawer-list').scrollTop = 0 })
        const box0 = await sh.title('Chat 0').boundingBox()
        const box68 = await sh.title('Chat 68').boundingBox()
        await cs.mouse.move(box0.x + 20, box0.y + box0.height / 2)
        await cs.mouse.down()
        await cs.waitForTimeout(550) // fixed wait needed: long-press threshold in SwipeRow is 450 ms
        await cs.mouse.move(box0.x + 20, box68.y + 4, { steps: 10 })
        await cs.waitForTimeout(80) // fixed wait needed: let rAF settle drag slot before releasing
        await cs.mouse.up()
        const swapped = await sh.until(async () => (await sh.y('Chat 0')) < (await sh.y('Chat 68')), 3000)
        check(swapped && (await sh.group('Chat 0')) === 'Today' && (await sh.group('Chat 68')) === 'Today', `chat order: long-press drag reorders inside Today while keeping date headings (${swapped}, ${await sh.group('Chat 0')})`)
      } finally {
        await cs.close()
        await mock({ prefsOrder: savedPrefs })
      }

      // 5. Wide screen (docked left panel): resuming an old chat and sending moves it to Today in the docked list.
      const wide = await openPage({ width: 1024, height: 768 })
      try {
        const wh = helpers(wide)
        await wh.title('Chat 67').waitFor({ timeout: 5000 })
        check((await wh.group('Chat 67')) === 'This week', `chat order (docked): Chat 67 starts under This week (${await wh.group('Chat 67')})`)
        await wh.title('Chat 67').scrollIntoViewIfNeeded()
        await wh.title('Chat 67').click()
        await wide.locator('.msg.assistant', { hasText: 'answer s-67' }).waitFor({ timeout: 5000 })
        await wide.getByPlaceholder('Message Hermux').fill('docked resume ping')
        await wide.locator('.composer').getByRole('button', { name: 'Send' }).click()
        const moved = await wh.until(async () => (await wh.group('Chat 67')) === 'Today', 5000)
        const topDocked = Math.min(...(await Promise.all(['Chat 0', 'Running chat', 'Card chat', 'Stale edit chat'].map(wh.y))))
        check(moved && (await wh.y('Chat 67')) < topDocked, `chat order (docked): sending moves Chat 67 to the top under Today (${await wh.group('Chat 67')})`)
      } finally {
        await wide.close()
      }
    } finally {
      await mock({ unbump: true, prefsOrder: savedPrefs })
      await cl.close()
    }
  }
}
