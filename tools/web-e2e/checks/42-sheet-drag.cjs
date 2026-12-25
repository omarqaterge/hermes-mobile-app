// Bottom sheets you drag (useSheetDrag.ts, 3.5): the sheet follows the finger down, springs back to its height when let
// go early, closes when dragged far or flicked, and stretches a little when pulled up. The page's clock is moved on by
// hand between the finger's steps, so a slow drag is slow without waiting.
const { WEB, check } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const p = await browser.newPage({ viewport: { width: 360, height: 740 } })
  await p.clock.install()
  await p.goto(WEB + '/')
  await p.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  // Give the Add sheet a Stash draft row so its height exceeds 3x the 60 px short-drag check.
  await p.getByPlaceholder('Message Hermux').fill('draft')
  const sheet = p.locator('.sheet.menu-sheet')
  const open = async () => {
    await p.getByRole('button', { name: 'Add', exact: true }).click()
    await sheet.waitFor({ timeout: 3000 })
    await p.waitForFunction(() => {
      const s = document.querySelector('.sheet.menu-sheet')
      return s && s.getAnimations().every(a => a.playState !== 'running')
    }, null, { timeout: 3000 })
  }
  const grip = async () => {
    const b = await p.locator('.sheet.menu-sheet .sheet-grip').boundingBox()
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const transform = () => sheet.evaluate(el => el.style.transform)
  const backInPlace = () => p.waitForFunction(() => {
    const s = document.querySelector('.sheet.menu-sheet')
    return s && s.style.transform === '' && s.style.transition === ''
  }, null, { timeout: 3000 }).then(() => true, () => false)

  // A slow, short drag: it follows the finger, then springs back to its height.
  await open()
  let g = await grip()
  await p.mouse.move(g.x, g.y)
  await p.mouse.down()
  await p.clock.fastForward(800)
  await p.mouse.move(g.x, g.y + 60, { steps: 6 })
  check(/translateY\(60px\)/.test(await transform()), `sheet drag: the sheet follows the finger down (${await transform()})`)
  await p.mouse.up()
  check((await backInPlace()) && (await sheet.count()) === 1, 'sheet drag: let go early, it springs back to its height and stays open')

  // Pulled up: it stretches a little from its bottom edge, never more than 4 %, and springs back.
  g = await grip()
  await p.mouse.move(g.x, g.y)
  await p.mouse.down()
  await p.clock.fastForward(800)
  await p.mouse.move(g.x, g.y - 300, { steps: 10 })
  const up = await sheet.evaluate(el => ({ t: el.style.transform, o: el.style.transformOrigin }))
  const k = Number((/scaleY\(([\d.]+)\)/.exec(up.t) || [])[1])
  check(k > 1 && k <= 1.04 && up.o === '50% 100%', `sheet drag: pulled up, it stretches from its bottom edge a little (${up.t})`)
  await p.mouse.up()
  check((await backInPlace()) && (await sheet.count()) === 1, 'sheet drag: let go, it springs back from the stretch')

  // A slow, long drag closes it.
  g = await grip()
  await p.mouse.move(g.x, g.y)
  await p.mouse.down()
  await p.clock.fastForward(1500)
  await p.mouse.move(g.x, g.y + 200, { steps: 10 })
  await p.mouse.up()
  await p.clock.fastForward(500)
  check(await sheet.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false), 'sheet drag: dragged far, it closes')

  // A flick closes it after a short distance (freeze the fake clock across IPC so a slow host frame doesn't dilute flick speed).
  await open()
  g = await grip()
  await p.mouse.move(g.x, g.y)
  await p.clock.pauseAt(await p.evaluate(() => Date.now()))
  await p.mouse.down()
  await p.clock.fastForward(40)
  await p.mouse.move(g.x, g.y + 50, { steps: 2 })
  await p.mouse.up()
  await p.clock.resume()
  await p.clock.fastForward(500)
  check(await sheet.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false), 'sheet drag: a quick flick down closes it')

  // Dragging from the left side of the full-width grip strip works too (no dead zone beside the pill).
  await open()
  const box = await p.locator('.sheet.menu-sheet .sheet-grip').boundingBox()
  check(box.width > 200, `sheet drag: grip spans the top strip (${Math.round(box.width)}px)`)
  const sideX = box.x + 20
  const sideY = box.y + box.height / 2
  await p.mouse.move(sideX, sideY)
  await p.mouse.down()
  await p.clock.fastForward(1500)
  await p.mouse.move(sideX, sideY + 180, { steps: 8 })
  await p.mouse.up()
  await p.clock.fastForward(500)
  check(await sheet.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false), 'sheet drag: dragging beside the pill closes the sheet')

  // Dragging down past the close threshold then flicking back up keeps it open.
  await open()
  g = await grip()
  await p.mouse.move(g.x, g.y)
  await p.mouse.down()
  await p.clock.fastForward(600)
  await p.mouse.move(g.x, g.y + 130, { steps: 6 })
  await p.clock.pauseAt(await p.evaluate(() => Date.now()))
  await p.clock.fastForward(30)
  await p.mouse.move(g.x, g.y + 80, { steps: 2 })
  await p.mouse.up()
  await p.clock.resume()
  check((await backInPlace()) && (await sheet.count()) === 1, 'sheet drag: reversing upward cancels closing and springs back')
  await p.close()
}
