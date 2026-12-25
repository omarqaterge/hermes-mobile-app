// Task 1 & Task 2: Provider/settings subtitle cleanup + persistent per-profile chat folders, hold-to-create animation, pinned-first order, and profile indicator.
const { WEB, calls, check, mock, sleep } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  await mock({ bots: true, prefsOrder: null, trackArchived: true })

  const p = await browser.newPage({ viewport: { width: 375, height: 812 } })
  p.on('pageerror', e => check(false, `folders & settings: no page error (${e.message})`))

  try {
    await p.goto(WEB + '/')
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })

    // ── Task 1: provider rows omit subtitle under provider name; clicked provider sheet still shows it ──
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.locator('.set-row', { hasText: 'Models' }).click()
    await p.getByRole('button', { name: /^Add a provider/ }).click()
    await p.locator('.screen .title', { hasText: 'Add a provider' }).waitFor({ timeout: 5000 })
    await p.locator('.set-row', { hasText: 'OpenAI' }).first().waitFor({ timeout: 5000 })

    const providerSubs = await p.evaluate(() => {
      const rows = [...document.querySelectorAll('.screen .set-row')]
      return rows
        .filter(r => ['OpenAI', 'Anthropic', 'OpenRouter', 'Google Gemini'].some(n => (r.querySelector('.set-title')?.textContent || '').trim() === n))
        .map(r => ({
          title: (r.querySelector('.set-title')?.textContent || '').trim(),
          sub: (r.querySelector('.set-sub')?.textContent || '').trim()
        }))
    })
    check(
      providerSubs.length >= 2 && providerSubs.every(r => r.sub === ''),
      `providers: no subtitle text under provider name in list (${JSON.stringify(providerSubs)})`
    )

    await p.locator('.set-row', { hasText: 'OpenAI' }).first().click()
    await p.locator('.sheet').waitFor({ timeout: 4000 })
    const sheetSub = await p.locator('.sheet .dim.small').first().textContent()
    check(Boolean(sheetSub && sheetSub.trim().length > 8), `providers: description still appears inside clicked provider sheet (${JSON.stringify(sheetSub?.trim())})`)
    await p.locator('.sheet-backdrop').last().click({ position: { x: 5, y: 5 } })
    await sleep(150)

    // Redundant small text removed in Settings (Appearance → Glass effects, Models → All keys)
    const back = () => p.locator('.screen').last().getByRole('button', { name: 'Back', exact: true }).click()
    await back()
    await p.locator('.screen').last().locator('.title', { hasText: 'Models' }).waitFor({ timeout: 4000 })
    const allKeysSub = await p.locator('.screen').last().locator('.set-row', { hasText: 'All keys' }).locator('.set-sub').count()
    check(allKeysSub === 0, 'settings: All keys omits redundant subtitle')
    await back()
    await p.locator('.screen').last().locator('.set-row', { hasText: 'Appearance' }).click()
    await p.locator('.screen').last().locator('.title', { hasText: 'Appearance' }).waitFor({ timeout: 4000 })
    const glassSub = await p.locator('.screen').last().locator('.set-row', { hasText: 'Glass effects' }).locator('.set-sub').count()
    check(glassSub === 0, 'settings: Glass effects omits redundant subtitle')
    await back()
    await back()
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 5000 })

    // ── Task 2: single bottom profile switcher, chat view filter dropdown, hold-to-create folder, pinned above folders, drag into folder, persistence, profile isolation ──
    await p.getByRole('button', { name: /^Sessions/ }).click()
    const panel = p.getByRole('complementary', { name: 'Chats' })
    const botBtn = panel.locator('.bot-btn')
    await botBtn.waitFor({ timeout: 4000 })
    const dupProfilePill = await panel.locator('.drawer-profile-pill').count()
    const bottomArchivedToggle = await panel.locator('.archived-toggle:not(.more-chats)').count()
    const filterBtn = panel.locator('.drawer-filter-btn')
    await filterBtn.waitFor({ timeout: 4000 })
    check(
      dupProfilePill === 0 && bottomArchivedToggle === 0 && ((await filterBtn.textContent()) || '').includes('All chats') && ((await botBtn.textContent()) || '').includes('default'),
      `drawer: single bottom profile indicator + All chats filter pill and no bottom Archived toggle (${JSON.stringify({ dupProfilePill, bottomArchivedToggle, filter: (await filterBtn.textContent())?.trim(), bot: (await botBtn.textContent())?.trim() })})`
    )

    // Filter menu: Active & unread, Scheduled runs, Archived (lazy load + archive/unarchive), and back to All chats.
    await filterBtn.click()
    const filterMenu = panel.locator('.drawer-filter-menu')
    await filterMenu.waitFor({ timeout: 3000 })
    const menuLabels = (await filterMenu.locator('.drawer-filter-opt-label').allTextContents()).map(s => s.trim())
    check(
      menuLabels.join('|') === 'All chats|Active & unread|Scheduled runs|Archived',
      `drawer: filter popover lists all 4 views (${JSON.stringify(menuLabels)})`
    )
    await filterMenu.getByRole('menuitemradio', { name: /^Active & unread/ }).click()
    await sleep(150)
    const activeEmptyText = ((await panel.locator('.drawer-list').innerText()) || '').trim()
    check(
      ((await filterBtn.textContent()) || '').includes('Active & unread') && activeEmptyText.includes('No active or unread chats'),
      `drawer: Active & unread filter shows filtered empty state when idle`
    )
    await filterBtn.click()
    await filterMenu.getByRole('menuitemradio', { name: /^Scheduled runs/ }).click()
    await sleep(150)
    const schedEmptyText = ((await panel.locator('.drawer-list').innerText()) || '').trim()
    check(
      ((await filterBtn.textContent()) || '').includes('Scheduled runs') && schedEmptyText.includes('No scheduled runs yet'),
      `drawer: Scheduled runs filter shows empty state when no cron runs exist`
    )
    await filterBtn.click()
    await filterMenu.getByRole('menuitemradio', { name: /^All chats/ }).click()
    await sleep(150)

    // Pick two adjacent unpinned chat rows in the same section to merge by drag-and-hold.
    const rows = panel.locator('[data-section] .drag-item')
    await rows.nth(2).waitFor({ timeout: 5000 })
    const srcRow = rows.nth(0)
    const dstRow = rows.nth(1)
    const srcTitle = ((await srcRow.locator('.session-title').textContent()) || '').trim()
    const dstTitle = ((await dstRow.locator('.session-title').textContent()) || '').trim()
    const srcBox = await srcRow.boundingBox()

    // Long-press srcRow (past 450 ms) to lift, nudge 14 px so pinZone mounts, then move onto dstRow's live position and hold > 460 ms.
    await p.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2)
    await p.mouse.down()
    await sleep(520)
    await p.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2 + 16, { steps: 3 })
    await sleep(60)
    const dstBox = await dstRow.boundingBox()
    await p.mouse.move(dstBox.x + dstBox.width / 2, dstBox.y + dstBox.height / 2, { steps: 6 })
    await sleep(560)
    const mergeReadyCount = await panel.locator('.drag-item.folder-merge-ready').count()
    const dropPillText = ((await panel.locator('.drag-item.folder-merge-ready .folder-merge-pill').textContent().catch(() => '')) || '').trim()
    check(mergeReadyCount === 1 && /Drop to create folder/i.test(dropPillText), `folders: holding a dragged chat over another triggers merge-ready animation (${JSON.stringify({ mergeReadyCount, dropPillText })})`)
    await p.mouse.up()
    await sleep(250)

    const firstFolder = panel.locator('.folder-block').first()
    await firstFolder.waitFor({ timeout: 4000 })
    const folderChatsText = await firstFolder.locator('.folder-chats .session-title').allTextContents()
    check(
      folderChatsText.includes(srcTitle) && folderChatsText.includes(dstTitle) && folderChatsText.length === 2,
      `folders: releasing merge creates expanded folder with both chats (${JSON.stringify(folderChatsText)})`
    )

    // Pin a third chat and verify Pinned stays above Folders.
    const unfolderedRow = panel.locator('[data-section] .session-row').first()
    const pinnedTitle = ((await unfolderedRow.locator('.session-title').textContent()) || '').trim()
    await unfolderedRow.getByRole('button', { name: 'Chat options' }).click()
    await p.getByRole('button', { name: 'Pin to top' }).click()
    await sleep(250)

    const pinnedBox = await panel.locator('.pin-list').boundingBox()
    const foldersBox = await panel.locator('.folders-group').boundingBox()
    check(
      Boolean(pinnedBox && foldersBox && pinnedBox.y + pinnedBox.height <= foldersBox.y + 2),
      `folders: pinned chats stay at top above folders (${JSON.stringify({ pinnedBottom: pinnedBox && Math.round(pinnedBox.y + pinnedBox.height), foldersTop: foldersBox && Math.round(foldersBox.y) })})`
    )

    // Drag another unfoldered chat into the existing folder.
    const extraRow = panel.locator('[data-section] .session-row').first()
    const extraTitle = ((await extraRow.locator('.session-title').textContent()) || '').trim()
    const extraBox = await extraRow.boundingBox()
    const folderRowBox = await firstFolder.locator('.folder-row').boundingBox()
    await p.mouse.move(extraBox.x + extraBox.width / 2, extraBox.y + extraBox.height / 2)
    await p.mouse.down()
    await sleep(520)
    await p.mouse.move(folderRowBox.x + folderRowBox.width / 2, folderRowBox.y + folderRowBox.height / 2, { steps: 8 })
    await sleep(180)
    const dropTargetActive = await firstFolder.evaluate(el => el.classList.contains('folder-drop-hot'))
    check(dropTargetActive, 'folders: dragging a chat over an existing folder highlights it as drop target')
    await p.mouse.up()
    await sleep(250)
    const afterAddTitles = await firstFolder.locator('.folder-chats .session-title').allTextContents()
    check(
      afterAddTitles.includes(extraTitle) && afterAddTitles.length === 3,
      `folders: releasing on an existing folder adds the chat (${JSON.stringify(afterAddTitles)})`
    )

    // Opening a folder must never introduce horizontal scroll in the side panel, even with a long chat title.
    const noHoriz = await p.evaluate(() => {
      const title = document.querySelector('.folder-chats .session-title')
      const prev = title ? title.textContent : ''
      if (title) title.textContent = 'A very long conversation title inside an expanded chat folder that must truncate cleanly without horizontal scroll'
      const drawer = document.querySelector('.drawer')
      const list = document.querySelector('.drawer-list')
      const listRect = list.getBoundingClientRect()
      const rows = [...document.querySelectorAll('.folder-chats .session-row')].map(el => el.getBoundingClientRect())
      const maxRight = rows.length ? Math.max(...rows.map(r => r.right)) : 0
      const res = {
        drawerOver: drawer.scrollWidth - drawer.clientWidth,
        listOver: list.scrollWidth - list.clientWidth,
        rowOver: Math.round(maxRight - listRect.right),
        listOverflowX: getComputedStyle(list).overflowX
      }
      if (title) title.textContent = prev
      return res
    })
    check(
      noHoriz.drawerOver <= 0 && noHoriz.listOver <= 0 && noHoriz.rowOver <= 1 && noHoriz.listOverflowX === 'hidden',
      `folders: expanded folder keeps zero horizontal scroll in side panel (${JSON.stringify(noHoriz)})`
    )

    // Wait for debounced PUT /prefs and verify reload persistence.
    await sleep(1250)
    const prefPut = calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/prefs').pop()
    check(
      Boolean(prefPut && Array.isArray(prefPut.body?.folders) && prefPut.body.folders.length === 1 && prefPut.body.folders[0].chatIds.length === 3),
      `folders: PUT /prefs persists folders for active profile (${JSON.stringify(prefPut?.body?.folders)})`
    )

    await p.reload()
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await panel.locator('.folder-block').first().waitFor({ timeout: 5000 })
    const persistedTitles = (await panel.locator('.folder-block').first().locator('.folder-chats .session-title').allTextContents()).map(s => s.trim())
    const persistedPinned = (await panel.locator('.pin-list .session-title').allTextContents()).map(s => s.trim())
    check(
      persistedTitles.length === 3 && persistedPinned.includes(pinnedTitle),
      `folders: folders and pinned chats persist across reload (${JSON.stringify({ persistedPinned, persistedTitles })})`
    )

    // Archive a chat and verify it appears under the Archived filter view (and Unarchive restores it).
    const archTargetRow = panel.locator('[data-section] .session-row').first()
    const archTitle = ((await archTargetRow.locator('.session-title').textContent()) || '').trim()
    await archTargetRow.getByRole('button', { name: 'Chat options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Archive', exact: true }).click()
    await sleep(250)
    await filterBtn.click()
    await panel.locator('.drawer-filter-menu').getByRole('menuitemradio', { name: /^Archived/ }).click()
    await panel.locator('.archived-list .session-title', { hasText: archTitle }).waitFor({ timeout: 4000 })
    const archivedTitles = (await panel.locator('.archived-list .session-title').allTextContents()).map(s => s.trim())
    check(archivedTitles.includes(archTitle), `drawer: Archived filter loads and shows archived chats (${JSON.stringify(archivedTitles)})`)
    await panel.locator('.archived-list .session-row', { hasText: archTitle }).getByRole('button', { name: 'Chat options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Unarchive', exact: true }).click()
    await sleep(250)
    const afterUnarchive = ((await panel.locator('.archived-list').innerText()) || '').trim()
    check(afterUnarchive.includes('Nothing archived'), `drawer: Unarchive clears chat from Archived filter view`)

    // Switch profile via the bottom bot button: resets filter to All chats and verifies per-profile isolation.
    await panel.locator('.bot-btn').click()
    await p.locator('.sheet').getByRole('button', { name: /^Work/ }).click()
    await sleep(400)
    await p.getByRole('button', { name: /^Sessions/ }).click()
    await panel.locator('.bot-btn').waitFor({ timeout: 4000 })
    const workLabel = ((await panel.locator('.bot-btn-name').textContent()) || '').trim()
    const filterAfterSwitch = ((await panel.locator('.drawer-filter-btn').textContent()) || '').trim()
    const workFoldersBefore = await panel.locator('.folder-block').count()
    const workPinnedBefore = await panel.locator('.pin-list .session-row').count()
    check(
      workLabel === 'Work' && filterAfterSwitch.includes('All chats') && workFoldersBefore === 0 && workPinnedBefore === 0,
      `folders: switching to another profile resets filter and isolates folders and pins (${JSON.stringify({ workLabel, filterAfterSwitch, workFoldersBefore, workPinnedBefore })})`
    )

    // Create a persistent empty folder in Work via the Create folder button.
    await panel.getByRole('button', { name: 'Create folder' }).click()
    await p.locator('.dialog input').fill('Work Ops')
    await p.locator('.dialog').getByRole('button', { name: 'Save' }).click()
    await sleep(250)
    const workFolderName = ((await panel.locator('.folder-block .folder-name').first().textContent()) || '').trim()
    check(workFolderName === 'Work Ops', `folders: creating an empty folder in Work persists it (${JSON.stringify(workFolderName)})`)

    // Switch back to default: default still has its 1 folder with 3 chats and does not see Work Ops.
    await panel.locator('.bot-btn').click()
    await p.locator('.sheet').getByRole('button', { name: /^default/ }).first().click()
    await sleep(400)
    await p.getByRole('button', { name: /^Sessions/ }).click()
    const defaultFolderNames = (await panel.locator('.folder-block .folder-name').allTextContents()).map(s => s.trim())
    check(
      defaultFolderNames.length === 1 && !defaultFolderNames.includes('Work Ops'),
      `folders: switching back to default keeps its own folders isolated from Work (${JSON.stringify(defaultFolderNames)})`
    )

    // Desktop mouse click-and-drag (no 450 ms long-press wait): wide docked sidebar.
    await p.setViewportSize({ width: 1280, height: 800 })
    await sleep(250)
    const desktopRow = panel.locator('[data-section] .drag-item').first()
    const desktopTitle = ((await desktopRow.locator('.session-title').textContent()) || '').trim()
    const desktopBox = await desktopRow.boundingBox()
    const desktopFolderRowBox = await panel.locator('.folder-block .folder-row').first().boundingBox()
    await p.mouse.move(desktopBox.x + desktopBox.width / 2, desktopBox.y + desktopBox.height / 2)
    await p.mouse.down()
    await p.mouse.move(desktopFolderRowBox.x + desktopFolderRowBox.width / 2, desktopFolderRowBox.y + desktopFolderRowBox.height / 2, { steps: 10 })
    await sleep(140)
    const mouseDragHot = await panel.locator('.folder-block').first().evaluate(el => el.classList.contains('folder-drop-hot'))
    await p.mouse.up()
    await sleep(250)
    const afterMouseDropTitles = (await panel.locator('.folder-block').first().locator('.folder-chats .session-title').allTextContents()).map(s => s.trim())
    check(
      mouseDragHot && afterMouseDropTitles.includes(desktopTitle) && afterMouseDropTitles.length === 4,
      `folders: desktop mouse click-and-drag works immediately without holding (${JSON.stringify({ mouseDragHot, desktopTitle, count: afterMouseDropTitles.length })})`
    )
    // Verify a subsequent click on a dragged chat still opens it cleanly (no stuck pointer state).
    await panel.locator('.folder-block').first().locator('.folder-chats .session-row', { hasText: desktopTitle }).click()
    await sleep(250)
    const openedAfterDrag = await panel.locator('.folder-block').first().locator('.folder-chats .session-row.on', { hasText: desktopTitle }).count()
    check(openedAfterDrag === 1, 'folders: clicking a chat after mouse drag still opens it')

    const desktopNoHoriz = await p.evaluate(() => {
      const title = document.querySelector('.folder-chats .session-title')
      const prev = title ? title.textContent : ''
      if (title) title.textContent = 'A very long conversation title inside an expanded chat folder on the wider 360px docked desktop side panel'
      const drawer = document.querySelector('.drawer')
      const list = document.querySelector('.drawer-list')
      const listRect = list.getBoundingClientRect()
      const rows = [...document.querySelectorAll('.folder-chats .session-row')].map(el => el.getBoundingClientRect())
      const maxRight = rows.length ? Math.max(...rows.map(r => r.right)) : 0
      const res = {
        drawerWidth: Math.round(drawer.getBoundingClientRect().width),
        drawerOver: drawer.scrollWidth - drawer.clientWidth,
        listOver: list.scrollWidth - list.clientWidth,
        rowOver: Math.round(maxRight - listRect.right)
      }
      if (title) title.textContent = prev
      return res
    })
    check(
      desktopNoHoriz.drawerWidth === 360 && desktopNoHoriz.drawerOver <= 0 && desktopNoHoriz.listOver <= 0 && desktopNoHoriz.rowOver <= 1,
      `folders: docked 360 px side panel keeps zero horizontal scroll with expanded folder (${JSON.stringify(desktopNoHoriz)})`
    )

    // Folder deletion warning card: Cancel, Keep chats, Delete folder & all chats, and Empty folder.
    const folderBeforeDelete = panel.locator('.folder-block').first()
    const keptTitles = (await folderBeforeDelete.locator('.folder-chats .session-title').allTextContents()).map(s => s.trim())
    const deleteCallsBeforeKeep = calls().filter(c => c.rpc === 'session.delete').length
    await folderBeforeDelete.getByRole('button', { name: 'Folder options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Delete folder' }).click()
    const warnCard = p.locator('.dialog.dialog-warn')
    await warnCard.waitFor({ timeout: 4000 })
    const warnCardText = (await warnCard.innerText()).trim()
    check(
      warnCardText.includes('4 chats') &&
        warnCardText.includes('Keep chats, delete folder') &&
        warnCardText.includes('Delete folder and all chats'),
      `folders: deleting non-empty folder shows clear warning card with both options (${JSON.stringify(warnCardText)})`
    )
    // Cancel keeps the folder and chats untouched.
    await warnCard.getByRole('button', { name: 'Cancel' }).click()
    await warnCard.waitFor({ state: 'detached', timeout: 3000 })
    check((await panel.locator('.folder-block').count()) === 1, 'folders: cancelling folder delete warning leaves folder intact')

    // Keep chats, delete folder: removes folder and moves all chats back into date sections without deleting them.
    await folderBeforeDelete.getByRole('button', { name: 'Folder options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Delete folder' }).click()
    await warnCard.waitFor({ timeout: 4000 })
    await warnCard.getByRole('button', { name: /Keep chats, delete folder/ }).click()
    await warnCard.waitFor({ state: 'detached', timeout: 3000 })
    await sleep(250)
    const foldersAfterKeep = await panel.locator('.folder-block').count()
    const listTitlesAfterKeep = (await panel.locator('[data-section] .session-title').allTextContents()).map(s => s.trim())
    const deleteCallsAfterKeep = calls().filter(c => c.rpc === 'session.delete').length
    check(
      foldersAfterKeep === 0 &&
        keptTitles.every(title => listTitlesAfterKeep.includes(title)) &&
        deleteCallsAfterKeep === deleteCallsBeforeKeep,
      `folders: Keep chats removes empty folder and returns all chats to list (${JSON.stringify({ foldersAfterKeep, keptTitles, deleteCallsBeforeKeep, deleteCallsAfterKeep })})`
    )

    // Create a new folder, add 2 chats to it, then choose Delete folder and all chats.
    await panel.getByRole('button', { name: 'Create folder' }).click()
    await p.locator('.dialog input').fill('Temp Trash')
    await p.locator('.dialog').getByRole('button', { name: 'Save' }).click()
    await sleep(250)
    const doomedTitles = []
    for (let i = 0; i < 2; i++) {
      const r = panel.locator('[data-section] .session-row').first()
      doomedTitles.push(((await r.locator('.session-title').textContent()) || '').trim())
      await r.getByRole('button', { name: 'Chat options' }).click()
      await p.locator('.sheet').getByRole('button', { name: 'Move to folder' }).click()
      await p.locator('.sheet').getByRole('button', { name: 'Temp Trash' }).click()
      await sleep(200)
    }
    const deleteCallsBeforeAll = calls().filter(c => c.rpc === 'session.delete').length
    await panel.locator('.folder-block', { hasText: 'Temp Trash' }).getByRole('button', { name: 'Folder options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Delete folder' }).click()
    await warnCard.waitFor({ timeout: 4000 })
    await warnCard.getByRole('button', { name: /Delete folder and all chats/ }).click()
    await warnCard.waitFor({ state: 'detached', timeout: 3000 })
    await sleep(400)
    const deleteCallsAfterAll = calls().filter(c => c.rpc === 'session.delete').length
    const remainingTitles = (await panel.locator('.session-title').allTextContents()).map(s => s.trim())
    check(
      (await panel.locator('.folder-block').count()) === 0 &&
        deleteCallsAfterAll === deleteCallsBeforeAll + 2 &&
        doomedTitles.every(title => !remainingTitles.includes(title)),
      `folders: Delete folder and all chats permanently deletes all chats in folder (${JSON.stringify({ doomedTitles, deleteCallsBeforeAll, deleteCallsAfterAll })})`
    )

    // Removing all chats from a folder automatically deletes the folder when the last chat is removed.
    await panel.getByRole('button', { name: 'Create folder' }).click()
    await p.locator('.dialog input').fill('Auto Prune')
    await p.locator('.dialog').getByRole('button', { name: 'Save' }).click()
    await sleep(250)
    const autoTitles = []
    for (let i = 0; i < 2; i++) {
      const r = panel.locator('[data-section] .session-row').first()
      autoTitles.push(((await r.locator('.session-title').textContent()) || '').trim())
      await r.getByRole('button', { name: 'Chat options' }).click()
      await p.locator('.sheet').getByRole('button', { name: 'Move to folder' }).click()
      await p.locator('.sheet').getByRole('button', { name: 'Auto Prune' }).click()
      await sleep(200)
    }
    // Remove first chat: folder still exists with 1 chat.
    const autoFolder = panel.locator('.folder-block', { hasText: 'Auto Prune' })
    await autoFolder.locator('.folder-chats .session-row').first().getByRole('button', { name: 'Chat options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Remove from folder' }).click()
    await sleep(200)
    const countAfterFirstRemove = await autoFolder.locator('.folder-chats .session-row').count()
    // Remove last chat: folder is automatically deleted and both chats are back in date sections.
    await autoFolder.locator('.folder-chats .session-row').first().getByRole('button', { name: 'Chat options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Remove from folder' }).click()
    await sleep(250)
    const autoFolderCountAfterLast = await panel.locator('.folder-block', { hasText: 'Auto Prune' }).count()
    const listTitlesAfterAutoPrune = (await panel.locator('[data-section] .session-title').allTextContents()).map(s => s.trim())
    check(
      countAfterFirstRemove === 1 &&
        autoFolderCountAfterLast === 0 &&
        autoTitles.every(title => listTitlesAfterAutoPrune.includes(title)),
      `folders: removing the last chat from a folder automatically deletes the now-empty folder (${JSON.stringify({ countAfterFirstRemove, autoFolderCountAfterLast, autoTitles })})`
    )

    // Empty folder deletion shows concise warning card and removes it on confirm.
    await panel.getByRole('button', { name: 'Create folder' }).click()
    await p.locator('.dialog input').fill('Empty Box')
    await p.locator('.dialog').getByRole('button', { name: 'Save' }).click()
    await sleep(250)
    await panel.locator('.folder-block', { hasText: 'Empty Box' }).getByRole('button', { name: 'Folder options' }).click()
    await p.locator('.sheet').getByRole('button', { name: 'Delete folder' }).click()
    await warnCard.waitFor({ timeout: 4000 })
    const emptyWarnText = (await warnCard.innerText()).trim()
    await warnCard.getByRole('button', { name: 'Delete folder' }).click()
    await warnCard.waitFor({ state: 'detached', timeout: 3000 })
    await sleep(250)
    check(
      emptyWarnText.includes('empty') && (await panel.locator('.folder-block').count()) === 0,
      `folders: empty folder deletion warns clearly and removes folder (${JSON.stringify(emptyWarnText)})`
    )
  } finally {
    await p.close()
    await mock({ bots: false, prefsOrder: null, trackArchived: false })
  }
}
