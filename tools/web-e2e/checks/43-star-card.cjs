// "Enjoying Hermux?" (starask.ts, StarCard.tsx): after three days of use the card asks once at a start; Not now waits,
// Star on GitHub opens the repository and ends it; without three days, or after a star, nothing shows.
const { WEB, check } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const card = p => p.getByRole('dialog', { name: 'Enjoying Hermux?' })
  const start = async record => {
    const p = await browser.newPage({ viewport: { width: 360, height: 740 } })
    await p.addInitScript(r => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1')
        if (r) localStorage.setItem('hm.starAsk.v1', JSON.stringify(r))
      }
      window.__opened = []
      window.open = url => (window.__opened.push(url), null)
    }, record)
    await p.goto(WEB + '/')
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    return p
  }
  const used = { days: ['2026-11-01', '2026-11-02', '2026-11-03'], asked: 0, next: 0, done: false }

  // Two days of use: no card. Settle on the chat being live first (the card is decided after it opens).
  {
    const p = await start({ ...used, days: used.days.slice(0, 2) })
    await p.getByText('Hermux agent').first().waitFor({ timeout: 8000 }).catch(() => {})
    check(await card(p).waitFor({ timeout: 2500 }).then(() => false, () => true), 'star card: not before three days of use')
    await p.close()
  }

  // Three days: it asks. Not now stores the answer and the next start asks nothing.
  {
    const p = await start(used)
    const shown = await card(p).waitFor({ timeout: 8000 }).then(() => true, () => false)
    check(shown, 'star card: after three days of use it asks at the start')
    check((await card(p).getByRole('button', { name: 'Star on GitHub' }).count()) === 1 && (await card(p).getByRole('button', { name: 'Not now' }).count()) === 1, 'star card: Star on GitHub and Not now')
    await card(p).getByRole('button', { name: 'Not now' }).click()
    await card(p).waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    const r = await p.evaluate(() => JSON.parse(localStorage.getItem('hm.starAsk.v1')))
    check(r.asked === 1 && !r.done && r.days.length === 0 && r.next > Date.now() + 13 * 24 * 3600 * 1000, `star card: Not now asks again only after two weeks and new days (${JSON.stringify(r)})`)
    await p.reload()
    await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    check(await card(p).waitFor({ timeout: 2500 }).then(() => false, () => true), 'star card: the next start asks nothing')
    await p.close()
  }

  // Star on GitHub opens the repository and ends it for good.
  {
    const p = await start(used)
    await card(p).waitFor({ timeout: 8000 })
    await card(p).getByRole('button', { name: 'Star on GitHub' }).click()
    await card(p).waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    const opened = await p.evaluate(() => window.__opened)
    const r = await p.evaluate(() => JSON.parse(localStorage.getItem('hm.starAsk.v1')))
    check(JSON.stringify(opened) === '["https://github.com/omarqaterge/hermes-mobile-app"]' && r.done === true, `star card: Star on GitHub opens the repository and ends it (${JSON.stringify(opened)}, ${JSON.stringify(r)})`)
    await p.close()
  }

  // Sending a message notes the day.
  {
    const p = await start(null)
    await p.getByPlaceholder('Message Hermux').fill('hello')
    await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await p.waitForFunction(() => (JSON.parse(localStorage.getItem('hm.starAsk.v1') || '{}').days || []).length === 1, null, { timeout: 3000 }).catch(() => {})
    const r = await p.evaluate(() => JSON.parse(localStorage.getItem('hm.starAsk.v1') || '{}'))
    check(Array.isArray(r.days) && r.days.length === 1, `star card: a sent message counts the day (${JSON.stringify(r)})`)
    await p.close()
  }
}
