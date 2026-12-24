// Side panel Hermux header + circular Search button, and unified Search screen (chats, canvases, sent/received files, viewers + Go to chat).
const { MOCK, WEB, check, sleep } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t

  // Create a real canvas doc attached to s-6 (Chat 6) so Search finds it and can jump back to its chat.
  const created = await fetch(`${MOCK}/api/plugins/hermes-mobile/canvas/doc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session: 's-6',
      title: 'Roadmap Plan',
      type: 'markdown',
      content: '# Q4 Roadmap Plan\n\nShip unified search across chats, canvases, and files.'
    })
  }).then(r => r.json())

  try {
    // ── phone viewport: Hermux lockup + Search button -> unified Search screen ──
    const p = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await p.goto(WEB + '/')
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await p.getByRole('button', { name: /^Sessions/ }).click()
    const panel = p.getByRole('complementary', { name: 'Chats' })
    await panel.getByRole('button', { name: 'Search', exact: true }).waitFor({ timeout: 4000 })

    const headerLayout = await p.evaluate(() => {
      const brand = document.querySelector('.drawer-brand')
      const logo = document.querySelector('.drawer-logo')
      const btn = document.querySelector('.drawer-search-btn')
      const br = brand?.getBoundingClientRect()
      const sr = btn?.getBoundingClientRect()
      return {
        name: brand?.textContent?.trim(),
        hasSvg: Boolean(logo && logo.querySelectorAll('path').length > 0),
        btnRadius: btn ? getComputedStyle(btn).borderRadius : '',
        btnW: Math.round(sr?.width || 0),
        btnH: Math.round(sr?.height || 0),
        rightSide: Boolean(br && sr && sr.left > br.right)
      }
    })
    check(
      headerLayout.name === 'Hermux' &&
        headerLayout.hasSvg &&
        headerLayout.btnW >= 44 &&
        headerLayout.btnH >= 44 &&
        headerLayout.rightSide,
      `search: drawer header has Hermux mark + label on the left and circular search button on the right (${JSON.stringify(headerLayout)})`
    )

    // Open Search page from the circular search button.
    await panel.getByRole('button', { name: 'Search', exact: true }).click()
    const screen = p.locator('.search-screen')
    await screen.locator('.title', { hasText: 'Search' }).waitFor({ timeout: 4000 })
    const input = screen.getByPlaceholder('Search chats, canvases, and files…')
    await input.waitFor({ timeout: 4000 })
    check(!(await p.evaluate(() => document.querySelector('.drawer')?.classList.contains('open'))), 'search: clicking Search closes the phone drawer and opens the Search page')

    // Scope tabs exist: All, Chats, Canvases, Files.
    const tabs = await screen.getByRole('tab').allTextContents()
    check(
      tabs.length === 4 && /^All/.test(tabs[0]) && /^Chats/.test(tabs[1]) && /^Canvases/.test(tabs[2]) && /^Files/.test(tabs[3]),
      `search: scope tabs show All, Chats, Canvases, and Files (${JSON.stringify(tabs)})`
    )

    // 1. Search for a canvas artifact, view it in-app, and click Go to chat.
    await input.fill('Roadmap')
    const canvasCard = screen.locator('.gallery-card', { hasText: 'Roadmap Plan' })
    await canvasCard.waitFor({ timeout: 5000 })
    await canvasCard.click()
    const canvasSheet = p.locator('.sheet').filter({ hasText: 'Roadmap Plan' })
    await canvasSheet.waitFor({ timeout: 4000 })
    await canvasSheet.getByText(/Ship unified search across chats/).waitFor({ timeout: 4000 })
    check(true, 'search: clicking a canvas artifact opens it in the viewer')
    await canvasSheet.getByRole('button', { name: 'Go to chat' }).click()
    await p.locator('.msg.assistant', { hasText: 'answer s-6' }).waitFor({ timeout: 6000 })
    check((await p.locator('.screen').count()) === 0, 'search: Go to chat from a canvas artifact opens that chat session')

    // 2. Open canvas button from the canvas viewer jumps to the chat AND opens the canvas panel.
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await panel.getByRole('button', { name: 'Search', exact: true }).click()
    await input.fill('Roadmap')
    await canvasCard.waitFor({ timeout: 5000 })
    await canvasCard.click()
    await canvasSheet.waitFor({ timeout: 4000 })
    await canvasSheet.getByRole('button', { name: 'Open canvas' }).click()
    await p.locator('.canvas-panel').waitFor({ timeout: 5000 })
    check(true, 'search: Open canvas from a canvas artifact opens the source chat with the canvas panel')
    await p.evaluate(() => window.hermesBack())
    await sleep(200)

    // 3. Search for a sent document (meeting-notes.md), view it, and click Go to chat -> Chat 4 (s-4).
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await panel.getByRole('button', { name: 'Search', exact: true }).click()
    await input.fill('meeting-notes')
    const sentRow = screen.locator('.search-file-row', { hasText: 'meeting-notes.md' })
    await sentRow.waitFor({ timeout: 5000 })
    check(/Sent/.test(await sentRow.innerText()) && /Chat 4/.test(await sentRow.innerText()), 'search: sent chat file shows Sent badge and source chat title')
    await sentRow.click()
    const fileSheet = p.locator('.sheet').filter({ hasText: 'meeting-notes.md' })
    await fileSheet.waitFor({ timeout: 4000 })
    await fileSheet.getByText(/Action items from the review/).waitFor({ timeout: 4000 })
    check(true, 'search: clicking a chat document previews its contents in-app')
    await fileSheet.getByRole('button', { name: 'Go to chat' }).click()
    await p.locator('.msg.assistant', { hasText: 'answer s-4' }).waitFor({ timeout: 6000 })
    check((await p.locator('.screen').count()) === 0, 'search: Go to chat from a sent document opens its source chat (s-4)')

    // 4. Filter by Files scope, view a received file (table.csv), and jump to its source chat (s-5).
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await panel.getByRole('button', { name: 'Search', exact: true }).click()
    await screen.getByRole('tab', { name: /^Files/ }).click()
    const recvRow = screen.locator('.search-file-row', { hasText: 'table.csv' })
    await recvRow.waitFor({ timeout: 5000 })
    check(/Received/.test(await recvRow.innerText()) && /Chat 5/.test(await recvRow.innerText()), 'search: Files tab lists received chat files with Received badge and chat title')
    await recvRow.click()
    const csvSheet = p.locator('.sheet').filter({ hasText: 'table.csv' })
    await csvSheet.waitFor({ timeout: 4000 })
    await csvSheet.getByRole('button', { name: 'Go to chat' }).click()
    await p.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 6000 })
    check((await p.locator('.screen').count()) === 0, 'search: Go to chat from a received file opens its source chat (s-5)')
    await p.close()

    // ── wide docked viewport: Hermux brand, Search button, and Hide button all sit cleanly in .drawer-top ──
    const w = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    await w.goto(WEB + '/')
    await w.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    const wideHead = await w.evaluate(() => {
      const top = document.querySelector('.drawer-top')
      const brand = document.querySelector('.drawer-brand')?.getBoundingClientRect()
      const search = document.querySelector('.drawer-search-btn')?.getBoundingClientRect()
      const hide = document.querySelector('.side-hide')?.getBoundingClientRect()
      return {
        overflow: top ? top.scrollWidth - top.clientWidth : 99,
        order: Boolean(brand && search && hide && brand.right < search.left && search.right <= hide.left + 1),
        hideVisible: Boolean(hide && hide.width >= 36)
      }
    })
    check(wideHead.overflow <= 0 && wideHead.order && wideHead.hideVisible, `search: wide docked header shows Hermux, Search, and Hide chat list without overflow (${JSON.stringify(wideHead)})`)
    await w.close()
  } finally {
    if (created && created.id) {
      await fetch(`${MOCK}/api/plugins/hermes-mobile/canvas/doc?session=s-6&id=${encodeURIComponent(created.id)}`, { method: 'DELETE' }).catch(() => {})
    }
  }
}
