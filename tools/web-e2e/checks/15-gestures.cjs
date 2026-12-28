// Swipe to open the drawer, the chat scrubber.
const { WEB, sleep, check } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  // ── swipe right on a chat opens the sessions drawer ──
  const swp = await browser.newPage({ viewport: { width: 375, height: 812 } })
  await swp.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-5', profile: 'default' })))
  await swp.goto(WEB + '/')
  await swp.locator('.msg.assistant').first().waitFor({ timeout: 8000 })
  const swipe = (sel, dx, dy) => swp.evaluate(([sel, dx, dy]) => {
    const el = document.querySelector(sel)
    const r = el.getBoundingClientRect()
    const x = r.left + 40, y = r.top + Math.min(r.height / 2, 30)
    const mk = (type, px, py) => new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: el, clientX: px, clientY: py })] })
    el.dispatchEvent(mk('touchstart', x, y))
    el.dispatchEvent(mk('touchmove', x + dx / 2, y + dy / 2))
    el.dispatchEvent(mk('touchmove', x + dx, y + dy))
    el.dispatchEvent(mk('touchend', x + dx, y + dy))
  }, [sel, dx, dy])
  await swipe('.msg.assistant', 40, 0)
  await sleep(300)
  check((await swp.locator('.drawer.open').count()) === 0, 'a short swipe does not open the drawer')
  await swipe('.msg.assistant', 20, 120)
  await sleep(300)
  check((await swp.locator('.drawer.open').count()) === 0, 'a mostly vertical swipe (scrolling) does not open the drawer')
  await swipe('textarea', 160, 0)
  await sleep(300)
  check((await swp.locator('.drawer.open').count()) === 0, 'a swipe starting in the composer does not open the drawer')
  // The drawer follows the finger, then on release finishes opening or closing (never stays half open).
  const drawerX = () => swp.evaluate(() => Math.round(document.querySelector('.drawer').getBoundingClientRect().right))
  const hold = (sel, xs, wait) => swp.evaluate(async ([sel, xs, wait]) => {
    const el = document.querySelector(sel)
    const r = el.getBoundingClientRect()
    const x = sel === '.drawer-backdrop' ? r.right - 20 : r.left + 40, y = r.top + Math.min(r.height / 2, 30)
    const mk = (type, px) => new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [new Touch({ identifier: 2, target: el, clientX: px, clientY: y })] })
    el.dispatchEvent(mk('touchstart', x))
    for (const dx of xs) {
      el.dispatchEvent(mk('touchmove', x + dx))
      if (wait) await new Promise(r => setTimeout(r, wait))
    }
    window.__end = () => el.dispatchEvent(mk('touchend', x + xs[xs.length - 1]))
  }, [sel, xs, wait])
  const release = () => swp.evaluate(() => window.__end())
  await hold('.msg.assistant', [30, 60, 100], 0)
  check(Math.abs((await drawerX()) - 100) <= 2, `drawer: mid-swipe its edge is under the finger (${await drawerX()})`)
  await release()
  await sleep(400)
  check((await swp.locator('.drawer.open').count()) === 0 && (await drawerX()) <= 0, 'drawer: let go before half way (no flick) and it closes again')
  await swipe('.msg.assistant', 200, 10)
  await swp.locator('.drawer.open').waitFor({ timeout: 2000 }).then(() => check(true, 'swipe right past half way opens the drawer'), () => check(false, 'swipe right past half way opens the drawer'))
  await sleep(400)
  check((await swp.evaluate(() => document.querySelector('.drawer').style.transform)) === '', 'drawer: no inline position left after it settles')
  // swipe left on the backdrop pushes it back, following the finger
  await hold('.drawer-backdrop', [-30, -80], 0)
  const w = await swp.evaluate(() => document.querySelector('.drawer').offsetWidth + 8) // the side panel is a sheet 8 px in from the edge: open, its right edge is its width plus 8
  check(Math.abs((await drawerX()) - (w - 80)) <= 2, `drawer: a swipe left on the backdrop moves it with the finger (${await drawerX()} of ${w})`)
  await release()
  await sleep(400)
  check((await swp.locator('.drawer.open').count()) === 1, 'drawer: a short slow swipe left lets it spring back open')
  await hold('.drawer-backdrop', [-40, -80, -120, -200], 0)
  await release()
  await sleep(400)
  check((await swp.locator('.drawer.open').count()) === 0 && (await drawerX()) <= 0, 'drawer: a swipe left past half way closes it')
  // a quick flick opens it even when short
  await hold('.msg.assistant', [20, 40, 60, 80], 16)
  await release()
  await swp.locator('.drawer.open').waitFor({ timeout: 2000 }).then(() => check(true, 'drawer: a quick short flick right opens it'), () => check(false, 'drawer: a quick short flick right opens it'))
  await swp.close()

  // ── chat scrubber: a rail of ticks, one per message you sent; drag to pick, let go to jump ──
  {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
  await page.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-scrub', profile: 'default' })))
  await page.goto(WEB + '/')
  await page.locator('.msg.assistant', { hasText: 'answer 30' }).waitFor({ timeout: 5000 })
  await page.locator('.scrubber').waitFor({ timeout: 3000 })
  await sleep(150)
  {
    const idle = await page.evaluate(() => ({
      vis: document.querySelector('.scrubber')?.classList.contains('visible'),
      op: parseFloat(getComputedStyle(document.querySelector('.scrub-rail')).opacity),
    }))
    check(!idle.vis && idle.op === 0, `scrubber: hidden at rest before scrolling (${JSON.stringify(idle)})`)
  }
  // s-scrub has 30 turns (60 messages); the full-chat scrubber spans all 30 marks on open before scrolling.
  await page.waitForFunction(() => document.querySelector('.scrubber')?.getAttribute('aria-valuemax') === '30' && document.querySelectorAll('.scrubber .scrub-tick').length >= 20, null, { timeout: 5000 })
  // Scroll up slightly then back to the end so a real scroll event wakes the scrubber.
  await page.locator('.chat').evaluate(el => { el.scrollTop = Math.max(0, el.scrollTop - 300) })
  await page.locator('.chat').evaluate(el => (el.scrollTop = el.scrollHeight))
  await page.waitForFunction(() => Number(document.querySelector('.scrubber')?.getAttribute('aria-valuenow')) >= 29, null, { timeout: 5000 })
  {
    const shown = await page.waitForFunction(() => {
      const s = document.querySelector('.scrubber'), r = document.querySelector('.scrub-rail')
      return Boolean(s?.classList.contains('visible') && r && parseFloat(getComputedStyle(r).opacity) > 0.9)
    }, null, { timeout: 1500 }).then(() => true, () => false)
    check(shown, 'scrubber: appears while scrolling')
    const faded = await page.waitForFunction(() => {
      const s = document.querySelector('.scrubber'), r = document.querySelector('.scrub-rail')
      return Boolean(s && !s.classList.contains('visible') && r && parseFloat(getComputedStyle(r).opacity) < 0.05)
    }, null, { timeout: 3000 }).then(() => true, () => false)
    check(faded, 'scrubber: fades away after scrolling stops')
  }
  {
    const railGeom = await page.evaluate(() => {
      const w = document.querySelector('.chat-wrap').getBoundingClientRect()
      const s = document.querySelector('.scrubber').getBoundingClientRect()
      const n = document.querySelectorAll('.scrubber .scrub-tick').length
      return { wrapH: w.height, railH: s.height, n, pitch: n > 1 ? s.height / (n - 1) : 0 }
    })
    check(Math.abs((railGeom.wrapH - railGeom.railH) - 28) <= 2 && railGeom.pitch >= 13 && railGeom.pitch <= 18, `scrubber: rail covers the full chat height with ~15 px dash spacing (${JSON.stringify(railGeom)})`)
  }
  check((await page.locator('.scrubber').getAttribute('aria-label')) === 'Jump to a message' && (await page.locator('.scrubber').getAttribute('role')) === 'slider', 'scrubber: slider role and label')
  { const v = Number(await page.locator('.scrubber').getAttribute('aria-valuenow')); check(v >= 29, `scrubber: at the bottom the current tick is one of the last messages (${v})`) }
  // the travelling amber wave crest follows the scroll and replaces the list's own scroll bar
  const crest = async () => page.evaluate(() => {
    const r = document.querySelector('.scrubber').getBoundingClientRect()
    const peaks = [...document.querySelectorAll('.scrub-tick[data-crest="0"]')]
    const shoulders = document.querySelectorAll('.scrub-tick[data-crest="1"]').length
    const boxes = peaks.map(p => p.getBoundingClientRect())
    const cy = boxes.length ? boxes.reduce((s, b) => s + b.top + b.height / 2, 0) / boxes.length : 0
    return {
      at: boxes.length ? (cy - r.top) / r.height : -1,
      w: boxes.length ? Math.max(...boxes.map(b => b.width)) : 0,
      h: boxes.length ? Math.max(...boxes.map(b => b.height)) : 0,
      peaks: peaks.length,
      shoulders,
      hasThumb: Boolean(document.querySelector('.scrub-thumb')),
    }
  })
  { const c = await crest(); check(!c.hasThumb && c.peaks >= 1 && c.shoulders >= 1 && c.at > 0.95, `scrubber crest: at the end of the chat it sits at the bottom of the rail (${JSON.stringify(c)})`) }
  check((await page.locator('.chat').evaluate(el => getComputedStyle(el).scrollbarWidth)) === 'none', 'scrubber crest: the list hides its own scroll bar while the rail shows')
  {
    const rb = await page.locator('.scrubber').boundingBox()
    const x = rb.x + rb.width / 2
    const scrollBeforeDrag = await page.locator('.chat').evaluate(el => el.scrollTop)
    await page.mouse.move(x, rb.y + rb.height - 1)
    await page.mouse.down()
    await page.mouse.move(x, rb.y + rb.height / 2, { steps: 4 })
    await page.mouse.move(x, rb.y + 1, { steps: 4 })
    const scrollDuringDrag = await page.locator('.chat').evaluate(el => el.scrollTop)
    check(Math.abs(scrollDuringDrag - scrollBeforeDrag) < 2, `scrubber: dragging browses previews without scrolling the page (${Math.round(scrollBeforeDrag)} -> ${Math.round(scrollDuringDrag)})`)
    const bub = (await page.locator('.scrub-bubble').textContent()) || ''
    check(bub.includes('question 1') && bub.includes('1 / 30'), `scrubber: the bubble shows the picked message (${bub})`)
    await sleep(200)
    const card = await page.evaluate(() => {
      const wrapEl = document.querySelector('.chat-wrap')
      const b = document.querySelector('.scrub-bubble')
      if (!wrapEl || !b) return null
      const wrap = wrapEl.getBoundingClientRect()
      const r = b.getBoundingClientRect()
      const cs = getComputedStyle(b)
      return {
        parentIsWrap: b.parentElement === wrapEl,
        dx: Math.abs((r.left + r.width / 2) - (wrap.left + wrap.width / 2)),
        dy: Math.abs((r.top + r.height / 2) - (wrap.top + wrap.height / 2)),
        borderTopWidth: cs.borderTopWidth,
      }
    })
    check(
      Boolean(card && card.parentIsWrap && card.dx <= 2 && card.dy <= 2 && card.borderTopWidth === '0px'),
      `scrubber: preview card is centered in .chat-wrap and borderless (${JSON.stringify(card)})`,
    )
    await page.mouse.up()
    await sleep(500)
    check((await page.locator('.scrub-bubble').count()) === 0, 'scrubber: the bubble goes when you let go')
    const q1 = page.locator('.msg.user', { hasText: /^question 1$/ })
    await q1.waitFor({ timeout: 3000 })
    const qb = await q1.boundingBox()
    const cb = await page.locator('.chat').boundingBox()
    check(qb && qb.y >= cb.y && qb.y <= cb.y + 100, `scrubber: letting go scrolls to the picked message (${qb && Math.round(qb.y - cb.y)} px below the top)`)
    check((await page.locator('.scrubber').getAttribute('aria-valuenow')) === '1', 'scrubber: the first tick is current after the jump')
    { const c = await crest(); check(c.at < 0.02 && c.w >= 11 && c.h <= 3, `scrubber crest: with your message at the top the amber crest peaks on the first dash (${c.at.toFixed(3)}, ${c.w}x${c.h})`) }
    {
      // half way from your first message to your second: the horizontal wave crest travels smoothly between ticks
      const mid = await page.evaluate(() => {
        const el = document.querySelector('.chat')
        const us = [...el.querySelectorAll('.msg.user')]
        const a = us.find(n => n.textContent.trim() === 'question 1'), b = us.find(n => n.textContent.trim() === 'question 2')
        const top = n => n.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
        el.scrollTop = (top(a) + top(b)) / 2 - 10
        return true
      })
      await sleep(200)
      const c = await crest()
      const gap = 1 / 29
      check(mid && c.w >= 11 && c.h <= 3 && c.at > gap * 0.2 && c.at < gap * 0.9, `scrubber crest: between two messages the wave crest stays horizontal and tracks the gap (${(c.at / gap).toFixed(2)} of the gap, ${c.w}x${c.h})`)
    }
    // tapping along the rail does not jump, and the rail stays put while the list scrolls
    const rb2 = await page.locator('.scrubber').boundingBox()
    check(Math.abs(rb2.y - rb.y) < 1, 'scrubber: the rail does not scroll with the content')
    const scrollBeforeTap = await page.locator('.chat').evaluate(el => el.scrollTop)
    await page.mouse.click(x, rb2.y + rb2.height / 2)
    await sleep(300)
    const afterMidTap = await page.locator('.scrubber').getAttribute('aria-valuenow')
    const scrollAfterMidTap = await page.locator('.chat').evaluate(el => el.scrollTop)
    check(
      afterMidTap === '1' && Math.abs(scrollAfterMidTap - scrollBeforeTap) < 2,
      `scrubber: tapping the middle of the rail does not jump (${afterMidTap})`,
    )
    // relative scrubbing down a short distance from mid-rail steps to a later message without jumping to mid-chat
    const startY = rb2.y + rb2.height / 2
    await page.mouse.move(x, startY)
    await page.mouse.down()
    await page.mouse.move(x, startY + 60, { steps: 4 })
    await page.mouse.up()
    await sleep(500)
    const now = Number(await page.locator('.scrubber').getAttribute('aria-valuenow'))
    check(now > 1 && now < 14, `scrubber: relative drag down from mid-rail steps to a later message (${now})`)
    await page.locator('.scrubber').focus()
    await page.keyboard.press('ArrowDown')
    await sleep(500)
    check((await page.locator('.scrubber').getAttribute('aria-valuenow')) === String(now + 1), 'scrubber: ArrowDown moves to the next message')
  }
  {
    // a horizontal move that starts on the rail does not open the drawer
    const dx = await page.evaluate(() => {
      const el = document.querySelector('.scrubber')
      const r = el.getBoundingClientRect()
      const x = r.left + 14, y = r.top + r.height / 2
      const mk = (type, px) => new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [new Touch({ identifier: 7, target: el, clientX: px, clientY: y })] })
      el.dispatchEvent(mk('touchstart', x)); el.dispatchEvent(mk('touchmove', x + 60)); el.dispatchEvent(mk('touchmove', x + 160)); el.dispatchEvent(mk('touchend', x + 160))
      return 1
    })
    await sleep(300)
    check(dx === 1 && (await page.locator('.drawer.open').count()) === 0, 'scrubber: a horizontal move starting on the rail does not open the drawer')
  }
  await page.evaluate(() => window.hermesOpenSession('s-5'))
  await page.locator('.msg.assistant', { hasText: 'answer s-5' }).waitFor({ timeout: 5000 })
  check((await page.locator('.scrubber').count()) === 0, 'scrubber: a short chat shows no rail')
  await page.close()

  }
}
