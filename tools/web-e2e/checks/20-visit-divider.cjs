// The "New Messages" divider.
const { WEB, sleep, check } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  // ── "New Messages" divider (visit.ts) ──
  {
    const vp = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await vp.addInitScript(() => {
      if (!sessionStorage.getItem('visit-seeded')) {
        sessionStorage.setItem('visit-seeded', '1')
        localStorage.setItem('hm.visit.v1', JSON.stringify({ 's-7': 1790000030 * 1000, 's-visit': 1790000100 * 1000 }))
      }
      localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-7', profile: 'default' }))
    })
    await vp.goto(WEB + '/')
    await vp.locator('.msg.assistant', { hasText: 'answer s-7' }).waitFor({ timeout: 5000 })
    check((await vp.locator('.visit-divider').count()) === 1 && (await vp.locator('.visit-divider').textContent()) === 'New Messages', 'visit: the divider shows in a chat with newer messages')
    check((await vp.locator('.visit-divider').getAttribute('role')) === 'separator', 'visit: the divider has the separator role')
    check(await vp.evaluate(() => { const d = document.querySelector('.visit-divider'); return !!d && d.parentElement.parentElement.classList.contains('chat') && d.parentElement.querySelector('.msg.assistant')?.textContent.includes('answer s-7') }), 'visit: the divider sits in the wrapper of the first unseen message, one child of the chat')
    check(await vp.evaluate(() => [...document.querySelector('.chat').children].filter(c => c.matches('.msg.user, .msg.assistant') || c.querySelector('.msg.user, .msg.assistant')).length === 2), 'visit: the chat still has one element per message')
    await vp.evaluate(() => window.hermesOpenSession('s-5'))
    await vp.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 5000 })
    check((await vp.locator('.visit-divider').count()) === 0, 'visit: a chat never opened before has no divider')
    await vp.evaluate(() => window.hermesOpenSession('s-7'))
    await vp.locator('.msg.assistant', { hasText: 'answer s-7' }).waitFor({ timeout: 5000 })
    check((await vp.locator('.visit-divider').count()) === 0, 'visit: reopening a chat after leaving it shows no divider')
    check(await vp.evaluate(() => Number(JSON.parse(localStorage.getItem('hm.visit.v1'))['s-7']) > 1790000030 * 1000), 'visit: leaving a chat stores the visit time')
    // scroll: the divider opens near the top of the chat, not at the end
    await vp.evaluate(() => window.hermesOpenSession('s-visit'))
    await vp.locator('.visit-divider').waitFor({ timeout: 5000 })
    await sleep(400)
    {
      const db = await vp.locator('.visit-divider').boundingBox()
      // The list reaches under the glass header (glass.css): the top of the chat on screen is the lower of the two.
      const hb = await vp.getByRole('banner').boundingBox()
      const lb = await vp.locator('.chat').boundingBox()
      const cb = lb && hb && { y: Math.max(lb.y, hb.y + hb.height) }
      check(db && cb && db.y >= cb.y && db.y - cb.y < 40, `visit: the chat opens with the divider near the top (${db && cb && Math.round(db.y - cb.y)} px below it)`)
      check(await vp.evaluate(() => document.querySelector('.visit-divider').parentElement.querySelector('.msg.user')?.textContent === 'visit question 2'), 'visit: the divider is right before the first unseen question')
    }
    // away and back with the same chat open (Home while Hermes answers): the shell's hermesPause / hermesResume
    await vp.evaluate(() => window.hermesOpenSession('s-5'))
    await vp.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 5000 })
    await vp.getByPlaceholder('Message Hermux').fill('slow reply')
    await vp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await vp.locator('.msg.assistant', { hasText: 'Slow done.' }).waitFor({ timeout: 5000 })
    await vp.getByPlaceholder('Message Hermux').waitFor({ timeout: 5000 })
    check((await vp.locator('.visit-divider').count()) === 0, 'visit: a reply watched on screen gets no divider')
    // Returning to the chat with no away messages, then immediately sending and watching a live reply (within BACK_GRACE_MS), must not show the divider.
    await vp.evaluate(() => window.hermesPause())
    await sleep(100)
    await vp.evaluate(() => window.hermesResume())
    await vp.getByPlaceholder('Message Hermux').fill('slow reply')
    await vp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await vp.waitForFunction(() => [...document.querySelectorAll('.msg.assistant')].filter(m => m.textContent.includes('Slow done.')).length === 2, { timeout: 5000 })
    await vp.getByPlaceholder('Message Hermux').waitFor({ timeout: 5000 })
    check((await vp.locator('.visit-divider').count()) === 0, 'visit: live message sent and watched right after returning from away gets no divider')
    await vp.getByPlaceholder('Message Hermux').fill('slow reply')
    await vp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await vp.evaluate(() => window.hermesPause()) // Home right after sending: the reply starts 300 ms later
    await sleep(2200)
    check((await vp.locator('.visit-divider').count()) === 0, 'visit: no divider while the app is away')
    await vp.evaluate(() => window.hermesResume())
    await vp.locator('.visit-divider').waitFor({ timeout: 3000 }).catch(() => {})
    check(await vp.evaluate(() => { const d = document.querySelector('.visit-divider'); return !!d && d.parentElement.parentElement.classList.contains('chat') && (() => { const r = [...document.querySelectorAll('.msg.assistant')].filter(m => m.textContent.includes('Slow done.')); return r.length === 3 && d.parentElement.contains(r[2]) && !d.parentElement.contains(r[1]) })() }), 'visit: back in the app with the chat still open, the divider is before the reply that came meanwhile')
    await vp.close()
  }
}
