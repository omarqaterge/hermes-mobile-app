// The text box's expand button (3.4 Composer): shown once the text no longer fits, the box then takes the screen
// between the bars, follows the keyboard, and shrinks back on a tap or a send.
const { WEB, check } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const p = await browser.newPage({ viewport: { width: 360, height: 740 } })
  await p.goto(WEB + '/')
  const box = p.locator('.composer textarea')
  await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  const expand = p.getByRole('button', { name: 'Expand the text box' })
  const shrink = p.getByRole('button', { name: 'Shrink the text box' })
  const height = () => box.evaluate(el => Math.round(el.getBoundingClientRect().height))

  await box.fill('a short message')
  check((await expand.count()) === 0, 'expand: no button while the text fits')

  const long = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a long message`).join('\n')
  await box.fill(long)
  await expand.waitFor({ timeout: 3000 }).catch(() => {})
  check((await expand.count()) === 1, 'expand: the button shows once the text no longer fits')
  check((await height()) <= 182, `expand: until then the box stops at its usual height (${await height()} px)`)
  // The button sits in the column right of the text, never over a word.
  const clear = await p.evaluate(() => {
    const b = document.querySelector('.composer-expand').getBoundingClientRect()
    const a = document.querySelector('.composer textarea').getBoundingClientRect()
    return b.left >= a.right - 1
  })
  check(clear, 'expand: the button is beside the text, not over it')

  await expand.click()
  await p.waitForFunction(() => document.querySelector('.composer textarea').getBoundingClientRect().height > 400, null, { timeout: 3000 }).catch(() => {})
  const big = await height()
  const fits = await p.evaluate(() => {
    const a = document.querySelector('.composer textarea').getBoundingClientRect()
    const top = document.querySelector('.bar-top').getBoundingClientRect()
    const c = document.querySelector('.composer').getBoundingClientRect()
    return a.top >= top.bottom && c.bottom <= innerHeight && document.activeElement === document.querySelector('.composer textarea')
  })
  check(big > 400 && fits, `expand: a tap gives the box the screen between the bars, keeping the cursor in it (${big} px)`)
  check((await shrink.getAttribute('aria-expanded')) === 'true', 'expand: the button then shrinks it, and says it is expanded')

  // The keyboard opening (a shorter viewport): the box follows, still below the top bar.
  await p.setViewportSize({ width: 360, height: 420 })
  await p.waitForFunction(h => document.querySelector('.composer textarea').getBoundingClientRect().height < h, big, { timeout: 3000 }).catch(() => {})
  const withKeys = await p.evaluate(() => {
    const a = document.querySelector('.composer textarea').getBoundingClientRect()
    const top = document.querySelector('.bar-top').getBoundingClientRect()
    return { h: Math.round(a.height), below: a.top >= top.bottom, inside: document.querySelector('.composer').getBoundingClientRect().bottom <= innerHeight }
  })
  check(withKeys.h < big && withKeys.below && withKeys.inside, `expand: with the keyboard open the box fits the smaller room (${withKeys.h} px)`)
  await p.setViewportSize({ width: 360, height: 740 })

  await shrink.click()
  await p.waitForFunction(() => document.querySelector('.composer textarea').getBoundingClientRect().height <= 182, null, { timeout: 3000 }).catch(() => {})
  check((await height()) <= 182 && (await expand.count()) === 1, `expand: shrinking puts the box back at its usual height (${await height()} px)`)

  // A send empties the box: it shrinks to one line and the button goes.
  await expand.click()
  await shrink.waitFor({ timeout: 3000 })
  await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await p.waitForFunction(() => document.querySelector('.composer textarea').value === '', null, { timeout: 5000 }).catch(() => {})
  await p.waitForFunction(() => document.querySelector('.composer textarea').getBoundingClientRect().height < 60, null, { timeout: 3000 }).catch(() => {})
  check((await height()) < 60 && (await expand.count()) === 0 && (await shrink.count()) === 0, `expand: after a send the box is one line again, with no button (${await height()} px)`)
  // In a chat with messages (the tray closed): the same, with the messages under the bars.
  await p.evaluate(() => window.hermesOpenSession('s-8'))
  await p.getByText('answer s-8').waitFor({ timeout: 5000 })
  await box.fill(long)
  await expand.click()
  await p.waitForFunction(() => document.querySelector('.composer textarea').getBoundingClientRect().height > 400, null, { timeout: 3000 }).catch(() => {})
  const inChat = await p.evaluate(() => {
    const a = document.querySelector('.composer textarea').getBoundingClientRect()
    const top = document.querySelector('.bar-top').getBoundingClientRect()
    return { h: Math.round(a.height), ok: a.top >= top.bottom && document.querySelector('.composer').getBoundingClientRect().bottom <= innerHeight }
  })
  check(inChat.h > 400 && inChat.ok, `expand: in a chat with messages too (${inChat.h} px)`)
  // Another chat opens with the box at its usual size.
  await p.evaluate(() => window.hermesOpenSession('s-7'))
  await p.getByText('answer s-7').waitFor({ timeout: 5000 })
  check((await shrink.count()) === 0, 'expand: opening another chat shrinks the box back')
  await p.close()
}
