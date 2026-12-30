// Settings → About → What's new: the changelog of every release since the installed version, under the update row.
const { WEB, check, nativeShell, settingsPage } = require('../lib.cjs')

const LOG = `# What's new

## Unreleased

- **Not out yet.**

## v0.8.70 (2026-11-03)

- **Newest thing.** With details
  over two lines.

### Smaller changes and fixes

- **A small fix.** Its details.

## v0.8.69 (2026-11-02)

- **Middle thing.**

## v0.8.68 (2026-11-01)

- **Installed thing.**
`

module.exports = async t => {
  const { browser } = t
  // A page in the app shell with version `installed`; GitHub answers with release `tag` and the changelog above.
  const open = async (installed, tag, { changelog = true } = {}) => {
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    const asked = []
    await pg.route('https://api.github.com/**', route => {
      const u = route.request().url()
      asked.push(u)
      if (u.includes('/releases/latest'))
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ tag_name: tag, assets: [{ name: 'hermes-mobile.apk', browser_download_url: `https://github.com/omarqaterge/hermes-mobile-app/releases/download/${tag}/hermes-mobile.apk` }] }) })
      if (u.includes('/contents/CHANGELOG.md') && changelog)
        return route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: LOG })
      return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' })
    })
    await pg.addInitScript(v => { window.__appVersion = v }, installed)
    await pg.addInitScript(nativeShell)
    await pg.addInitScript(() => { window.HermesAndroid.installUpdate = (key, url) => (window.__installed ||= []).push(url) })
    await pg.goto(WEB + '/')
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.getByRole('button', { name: 'Settings', exact: true }).click()
    await pg.locator('.screen .title', { hasText: 'Settings' }).waitFor({ timeout: 5000 })
    await settingsPage(pg, 'About & help')
    return { pg, asked }
  }

  {
    const { pg, asked } = await open('0.8.68', 'v0.8.70')
    const row = pg.locator('button.set-row', { hasText: "What's new" })
    await row.waitFor({ timeout: 5000 })
    check((await row.innerText()).includes('2 versions since yours (0.8.68)'), `what's new: the row counts the versions since the installed one (${await row.innerText()})`)
    check(asked.some(u => u.includes('/contents/CHANGELOG.md?ref=v0.8.70')), "what's new: the changelog is read at the release's tag")
    await row.click()
    await pg.locator('.screen .title', { hasText: "What's new" }).waitFor({ timeout: 3000 })
    const page = pg.locator('.whats-new-page')
    await page.waitFor({ timeout: 3000 })
    check((await pg.locator('.sheet', { hasText: "What's new" }).count()) === 0, "what's new: opens as a dedicated page, not a sheet")
    const heads = await page.locator('.whats-new-version').allInnerTexts()
    check(heads.length === 2 && heads[0].startsWith('0.8.70') && heads[1].startsWith('0.8.69') && heads[0].includes('2026-11-03'), `what's new: newest first, with dates, only newer versions (${JSON.stringify(heads)})`)
    const text = await page.innerText()
    check(text.includes('Newest thing') && text.includes('Middle thing') && !text.includes('Installed thing') && !text.includes('Not out yet'), "what's new: the sections' text, without the installed version or Unreleased")
    const first = await page.locator('section').first().locator('.whats-new-list li').allInnerTexts()
    check(JSON.stringify(first) === '["Newest thing","A small fix"]', `what's new: one short line per change, the headline only (${JSON.stringify(first)})`)
    check((await page.locator('section').first().locator('.whats-new-group').innerText()) === 'Smaller changes and fixes', "what's new: smaller changes and fixes under their own heading")
    check(!text.includes('over two lines'), "what's new: the details stay hidden at first")
    const more = page.locator('section').first().locator('button.whats-new-more')
    await more.click()
    check((await page.locator('strong', { hasText: 'Newest thing.' }).count()) === 1 && (await page.innerText()).includes('over two lines'), "what's new: Details shows the full notes as Markdown")
    check((await more.innerText()) === 'Hide details', "what's new: the button then reads Hide details")
    await pg.locator('.back-btn').click()
    await pg.locator('.screen .title', { hasText: 'About & help' }).waitFor({ timeout: 3000 })
    await row.click()
    await page.waitFor({ timeout: 3000 })
    await page.locator('button', { hasText: 'Update to 0.8.70' }).click()
    await pg.locator('.screen .title', { hasText: 'About & help' }).waitFor({ timeout: 3000 })
    check(JSON.stringify(await pg.evaluate(() => window.__installed)) === '["https://github.com/omarqaterge/hermes-mobile-app/releases/download/v0.8.70/hermes-mobile.apk"]', "what's new: Update on the page starts the download")
    await pg.close()
  }
  {
    const { pg } = await open('0.8.69', 'v0.8.70')
    const row = pg.locator('button.set-row', { hasText: "What's new" })
    await row.waitFor({ timeout: 5000 })
    check((await row.innerText()).includes('In 0.8.70'), "what's new: one version says which")
    await pg.close()
  }
  {
    const { pg } = await open('0.8.70', 'v0.8.70')
    await pg.locator('.set-sub', { hasText: "You're on the latest version" }).waitFor({ timeout: 5000 })
    check((await pg.locator('button.set-row', { hasText: "What's new" }).count()) === 0, "what's new: no row when the app is up to date")
    await pg.close()
  }
  {
    const { pg } = await open('0.8.68', 'v0.8.70', { changelog: false })
    await pg.locator('.set-title', { hasText: 'Update to 0.8.70' }).waitFor({ timeout: 5000 })
    await pg.waitForTimeout(500)
    check((await pg.locator('button.set-row', { hasText: "What's new" }).count()) === 0, "what's new: no changelog, no row, and the update row still offers the update")
    await pg.close()
  }

  // After an update: the one-time sheet over the chat (WhatsNew.tsx WhatsNewAfterUpdate, whatsnew.ts).
  const KEY = 'hm.whatsNewSeen.v1'
  const after = async (installed, seen, { changelog = () => true } = {}) => {
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    const asked = []
    await pg.route('https://api.github.com/**', route => {
      const u = route.request().url()
      asked.push(u)
      const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
      if (u.includes('/contents/CHANGELOG.md') && changelog()) return route.fulfill({ status: 200, contentType: 'text/plain', headers: h, body: LOG })
      return route.fulfill({ status: 404, headers: h, body: '' })
    })
    await pg.addInitScript(v => { window.__appVersion = v }, installed)
    await pg.addInitScript(([k, v]) => { if (v && !localStorage.getItem(k)) localStorage.setItem(k, v) }, [KEY, seen])
    await pg.addInitScript(nativeShell)
    const load = async () => {
      await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    }
    await pg.goto(WEB + '/')
    await load()
    return { pg, asked, load, sheet: pg.locator('.whats-new-after'), seenNow: () => pg.evaluate(k => localStorage.getItem(k), KEY) }
  }
  {
    const { pg, asked, load, sheet, seenNow } = await after('0.8.69', '0.8.68')
    await sheet.waitFor({ timeout: 8000 })
    check(asked.some(u => u.includes('/contents/CHANGELOG.md?ref=v0.8.69')), "what's new after update: the installed version's changelog is read at its tag")
    check((await sheet.innerText()).includes("You're on Hermux 0.8.69"), "what's new after update: the sub line names the installed version")
    const heads = await sheet.locator('.whats-new-version').allInnerTexts()
    check(heads.length === 1 && heads[0].startsWith('0.8.69') && heads[0].includes('2026-11-02'), `what's new after update: only the new version, with its date (${JSON.stringify(heads)})`)
    check(JSON.stringify(await sheet.locator('.whats-new-list li').allInnerTexts()) === '["Middle thing"]', "what's new after update: one line per change")
    await sheet.getByRole('button', { name: 'Got it' }).click()
    await sheet.waitFor({ state: 'detached', timeout: 3000 })
    check((await seenNow()) === '0.8.69', "what's new after update: Got it records the version as seen")
    await pg.reload()
    await load()
    await pg.waitForTimeout(800)
    check((await sheet.count()) === 0, "what's new after update: it does not come back after a reload")
    await pg.close()
  }
  {
    const { pg, sheet, seenNow } = await after('0.8.70', '0.8.68')
    await sheet.waitFor({ timeout: 8000 })
    const heads = await sheet.locator('.whats-new-version').allInnerTexts()
    check(heads.length === 2 && heads[0].startsWith('0.8.70') && heads[1].startsWith('0.8.69'), `what's new after update: a jump over versions lists them all, newest first (${JSON.stringify(heads)})`)
    check((await sheet.locator('section').first().locator('.whats-new-group').innerText()) === 'Smaller changes and fixes', "what's new after update: smaller changes and fixes under their own heading")
    check(!(await sheet.innerText()).includes('over two lines'), "what's new after update: details hidden at first")
    const det = sheet.locator('.sheet-actions button', { hasText: 'Details' })
    await det.click()
    check((await sheet.innerText()).includes('over two lines') && (await sheet.locator('strong', { hasText: 'Newest thing.' }).count()) === 1, "what's new after update: Details shows the full notes as Markdown")
    check((await det.innerText()) === 'Hide details', "what's new after update: then reads Hide details")
    await det.click()
    check(!(await sheet.innerText()).includes('over two lines'), "what's new after update: Hide details hides them again")
    await pg.setViewportSize({ width: 375, height: 420 }) // short screen with the details open: the list must scroll
    await det.click()
    // Headless Chromium hides scroll bars (--hide-scrollbars), so check the list overflows and the styled bar applies.
    const bar = await sheet.locator('.sheet-scroll').evaluate(el => {
      const rules = [...document.styleSheets].flatMap(ss => { try { return [...ss.cssRules] } catch { return [] } })
      const r = rules.find(x => x.selectorText === '.sheet-scroll.whats-new::-webkit-scrollbar')
      return { over: el.scrollHeight > el.clientHeight, styled: el.matches('.sheet-scroll.whats-new') && !!r && parseFloat(r.style.width) >= 4 }
    })
    check(bar.over && bar.styled, `what's new after update: a long list scrolls with a visible, styled scroll bar (${JSON.stringify(bar)})`)
    await det.click()
    await pg.setViewportSize({ width: 375, height: 812 })
    await sheet.getByRole('button', { name: 'Close' }).click()
    await sheet.waitFor({ state: 'detached', timeout: 3000 })
    check((await seenNow()) === '0.8.70', "what's new after update: the close button records the version too")
    await pg.close()
  }
  {
    const { pg, asked, sheet, seenNow } = await after('0.8.70', null)
    await pg.waitForTimeout(1200)
    check((await sheet.count()) === 0 && !asked.some(u => u.includes('CHANGELOG')), "what's new after update: a fresh install shows nothing and reads nothing")
    check((await seenNow()) === '0.8.70', "what's new after update: a fresh install stores the version silently")
    await pg.close()
  }
  {
    let ok = false
    const { pg, asked, load, sheet, seenNow } = await after('0.8.70', '0.8.69', { changelog: () => ok })
    await pg.waitForTimeout(1200)
    check((await sheet.count()) === 0 && asked.some(u => u.includes('CHANGELOG')), "what's new after update: an unreadable changelog shows nothing")
    check((await seenNow()) === '0.8.69', "what's new after update: and leaves the version unseen")
    ok = true
    await pg.reload()
    await load()
    await sheet.waitFor({ timeout: 8000 })
    check((await sheet.locator('.whats-new-version').count()) === 1, "what's new after update: the next start tries again and shows it")
    await pg.close()
  }
  {
    const { pg, asked, sheet, seenNow } = await after('0.8.68', '0.8.70')
    await pg.waitForTimeout(1200)
    check((await sheet.count()) === 0 && !asked.some(u => u.includes('CHANGELOG')) && (await seenNow()) === '0.8.70', "what's new after update: a downgrade shows nothing")
    await pg.close()
  }
}
