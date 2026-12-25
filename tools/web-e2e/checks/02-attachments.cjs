// Photos and files in the composer, the photo viewer, camera, share to Hermes, edit/retry keeping attachments.
const path = require('path')
const { addFiles, SHOTS, WEB, rpcs, sleep, check, png, nativeShell } = require('../lib.cjs')

module.exports = async t => {
  const { browser, page } = t
  // ── #1 / #4 attachments ──────────────────────────────
  const attach = (option, files) => addFiles(page, option, files)
  await attach('Photo', [{ name: 'a.png', mimeType: 'image/png', buffer: png }, { name: 'b.png', mimeType: 'image/png', buffer: png }])
  await page.locator('.attach-thumb img[alt="b.png"]').waitFor({ timeout: 5000 })
  check(await page.locator('.attach-thumb img[alt="b.png"]').evaluate(i => i.complete && i.naturalWidth > 0), 'composer shows a real image preview')
  check(rpcs('image.attach_bytes').length === 2, 'two photos queued with image.attach_bytes')
  await page.getByRole('button', { name: 'Remove a.png' }).click()
  await sleep(400)
  const det = rpcs('image.detach')
  check(det.length === 1 && det[0].params.path === '/root/.hermes/images/a.png', `✕ detaches the photo in Hermes (${JSON.stringify(det.map(d => d.params.path))})`)
  check((await page.locator('.attach-thumb img[alt="a.png"]').count()) === 0, 'removed preview is gone')

  await attach('File', [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello notes') }])
  await page.locator('.attach-chip', { hasText: 'notes.txt' }).waitFor({ timeout: 5000 })
  const fa = rpcs('file.attach')
  check(fa.length === 1 && fa[0].params.name === 'notes.txt' && String(fa[0].params.data_url).startsWith('data:text/plain;base64,'), 'file goes through file.attach as a data URL')

  await page.getByPlaceholder('Message Hermux').fill('summarize')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.user .bubble', { hasText: 'summarize' }).waitFor({ timeout: 5000 })
  const sub = rpcs('prompt.submit').pop()
  check(sub && sub.params.text === '@file:ws/notes.txt\n\nsummarize', `prompt carries the file reference (${JSON.stringify(sub && sub.params.text)})`)
  const bubble = page.locator('.msg.user').last()
  check((await bubble.locator('img.msg-thumb[alt="b.png"]').count()) === 1 && (await bubble.locator('img.msg-thumb').evaluate(i => i.naturalWidth > 0)) && (await bubble.locator('.chip', { hasText: 'notes.txt' }).count()) === 1, 'sent bubble shows photo thumbnail + file chip')
  check((await page.locator('.composer-wrap .attach-chip').count()) === 0, 'composer attachments emptied after send')
  // ── a just-sent photo opens full screen: double-tap zoom, Save (a download in a browser), Share, Back closes ──
  await bubble.locator('img.msg-thumb[alt="b.png"]').click()
  const lb = page.locator('.lightbox')
  await lb.waitFor({ timeout: 3000 }).then(() => check(true, 'tapping a sent photo opens the lightbox'), () => check(false, 'tapping a sent photo opens the lightbox'))
  if (await lb.count()) {
    check((await lb.getByRole('button', { name: 'Save' }).count()) === 1 && (await lb.getByRole('button', { name: 'Share' }).count()) === 1, 'the lightbox has Save and Share')
    check((await page.locator('.msg.user .msg-time').count()) === 0, 'opening the photo does not toggle the message time')
    await lb.locator('img').dblclick()
    await sleep(200)
    check(/scale\(2\.5\)/.test(await lb.locator('img').evaluate(i => i.style.transform)), 'double-tap zooms in')
    await lb.locator('img').dblclick()
    await sleep(200)
    check(/scale\(1\)/.test(await lb.locator('img').evaluate(i => i.style.transform)), 'double-tap again zooms back out')
    const dl = page.waitForEvent('download', { timeout: 3000 }).catch(() => null)
    await lb.getByRole('button', { name: 'Save' }).click()
    const got = await dl
    check(got && got.suggestedFilename() === 'b.png', `Save downloads the photo in a browser (${got && got.suggestedFilename()})`)
    await lb.getByRole('button', { name: 'Share' }).click()
    await page.locator('.toast', { hasText: 'Sharing works in the phone app' }).waitFor({ timeout: 2000 }).then(() => check(true, 'Share explains it needs the phone app'), () => check(false, 'Share explains it needs the phone app'))
    await page.evaluate(() => window.hermesBack())
    await sleep(300)
    check((await page.locator('.lightbox').count()) === 0, 'Back closes the lightbox')
  }

  await attach('Photo', [{ name: 'c.png', mimeType: 'image/png', buffer: png }, { name: 'd.png', mimeType: 'image/png', buffer: png }])
  await page.locator('.attach-thumb img[alt="d.png"]').waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'clear', exact: true }).click()
  await sleep(500)
  const det2 = rpcs('image.detach').map(d => d.params.path)
  check(det2.includes('/root/.hermes/images/c.png') && det2.includes('/root/.hermes/images/d.png'), 'clear detaches every queued photo')
  check((await page.locator('.composer-wrap .attach-chip').count()) === 0, 'clear empties the row')
  // #4 camera: the chooser asks for capture (Android opens the camera app), the photo is queued like any other.
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const [cam] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('dialog').getByRole('button', { name: 'Camera', exact: true }).click()])
  check((await cam.element().getAttribute('capture')) === 'environment' && !cam.isMultiple(), 'Camera opens a capture chooser')
  await cam.setFiles([{ name: 'photo-1.jpg', mimeType: 'image/jpeg', buffer: png }])
  await page.locator('.attach-thumb img[alt="photo-1.jpg"]').waitFor({ timeout: 5000 })
  check(rpcs('image.attach_bytes').some(r => r.params.filename === 'photo-1.jpg'), 'camera photo queued with image.attach_bytes')
  await page.getByRole('button', { name: 'Remove photo-1.jpg' }).click()
  await sleep(300)
  await page.screenshot({ path: path.join(SHOTS, 'hm-shot-attach.png') })

  // ── #5 share to Hermes: a new chat with the text in the composer and the files attached ──
  const draftsBefore = rpcs('session.create').length
  await page.evaluate(b64 => {
    const items = [{ name: 'shared.pdf', mime: 'application/pdf', b64: btoa('%PDF-1.4 shared') }, { name: 'shot.png', mime: 'image/png', b64 }]
    window.HermesAndroid = { sharedItem: i => JSON.stringify(items[i] || { error: 'gone' }) }
    window.hermesShared(2, 'Look at this https://example.com/a')
  }, png.toString('base64'))
  await page.locator('.attach-thumb img[alt="shot.png"]').waitFor({ timeout: 5000 })
  await page.evaluate(() => delete window.HermesAndroid)
  check((await page.getByPlaceholder('Message Hermux').inputValue()) === 'Look at this https://example.com/a', 'shared text lands in the composer')
  check(rpcs('session.create').length === draftsBefore + 1, 'sharing starts a new chat')
  const sf = rpcs('file.attach').pop()
  check(sf && sf.params.name === 'shared.pdf' && String(sf.params.data_url).startsWith('data:application/pdf;base64,'), 'shared PDF attached through file.attach')
  check(rpcs('image.attach_bytes').some(r => r.params.filename === 'shot.png'), 'shared photo attached through image.attach_bytes')
  check(rpcs('prompt.submit').length === 1, 'nothing is sent by itself')
  await page.getByRole('button', { name: 'clear', exact: true }).click()
  await page.getByPlaceholder('Message Hermux').fill('')

  // ── edit / retry keep the photos of the message (re-queued with image.attach) ──
  await attach('Photo', [{ name: 'e.png', mimeType: 'image/png', buffer: png }])
  await page.locator('.attach-thumb img[alt="e.png"]').waitFor({ timeout: 5000 })
  await page.getByPlaceholder('Message Hermux').fill('what colour?')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  await page.locator('.msg.user', { hasText: 'what colour?' }).last().getByRole('button', { name: 'Edit' }).click()
  check((await page.locator('.msg.user.editing img[alt="e.png"]').count()) === 1, 'editing shows the message photo')
  await page.locator('.edit-box').fill('what colour now?')
  await page.locator('.edit-send').click()
  await sleep(700)
  {
    const att = rpcs('image.attach')
    const sub = rpcs('prompt.submit').pop()
    check(att.length === 1 && att[0].params.path === '/root/.hermes/images/e.png', `edit re-queues the photo with image.attach (${JSON.stringify(att.map(a => a.params.path))})`)
    check(sub && sub.params.text === 'what colour now?' && typeof sub.params.truncate_before_row_id === 'number', 'edited text sent in place of the old turn')
    const b = page.locator('.msg.user', { hasText: 'what colour now?' }).last()
    check((await b.locator('img.msg-thumb[alt="e.png"]').count()) === 1, 'edited bubble still shows the photo')
  }
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  await page.locator('.msg.assistant').last().getByRole('button', { name: 'Retry' }).click()
  await sleep(700)
  check(rpcs('image.attach').length === 2, `retry re-queues the photo too (${rpcs('image.attach').length})`)
  check((await page.locator('.msg.user', { hasText: 'what colour now?' }).last().locator('img.msg-thumb').count()) === 1, 'retried bubble still shows the photo')
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  // ── edit / retry keep the attached FILES too (their @file: refs go out again) ──
  await attach('File', [{ name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from('hello report') }])
  await page.locator('.attach-chip', { hasText: 'report.txt' }).waitFor({ timeout: 5000 })
  await page.getByPlaceholder('Message Hermux').fill('about the report')
  await page.locator('.composer').getByRole('button', { name: 'Send' }).click()
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  check(rpcs('prompt.submit').pop().params.text === '@file:ws/report.txt\n\nabout the report', 'file message sent with its ref')
  await page.locator('.msg.user', { hasText: 'about the report' }).last().getByRole('button', { name: 'Edit' }).click()
  check((await page.locator('.msg.user.editing .attach-chip', { hasText: 'report.txt' }).count()) === 1, 'editing shows the file chip')
  await page.locator('.edit-box').fill('about the report, shorter')
  await page.locator('.edit-send').click()
  await sleep(700)
  {
    const sub = rpcs('prompt.submit').pop()
    check(sub && sub.params.text === '@file:ws/report.txt\n\nabout the report, shorter' && typeof sub.params.truncate_before_row_id === 'number', `edit sends the file ref again (${JSON.stringify(sub && sub.params.text)})`)
    const b = page.locator('.msg.user', { hasText: 'about the report, shorter' }).last()
    check((await b.locator('.chip', { hasText: 'report.txt' }).count()) === 1, 'edited bubble still shows the file chip')
  }
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  await page.locator('.msg.assistant').last().getByRole('button', { name: 'Retry' }).click()
  await sleep(700)
  check(rpcs('prompt.submit').pop().params.text === '@file:ws/report.txt\n\nabout the report, shorter', 'retry sends the file ref again')
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)
  await page.locator('.msg.user', { hasText: 'about the report, shorter' }).last().getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Remove report.txt' }).click()
  await page.locator('.edit-box').fill('without the file')
  await page.locator('.edit-send').click()
  await sleep(700)
  check(rpcs('prompt.submit').pop().params.text === 'without the file', '✕ on the file chip drops it from the edit')
  await page.locator('.msg.assistant', { hasText: 'OK' }).last().waitFor({ timeout: 5000 })
  await sleep(300)

  // ── Save in the phone app: the picture goes to Pictures/Hermux (the shell's saveImage, faked here) ──
  {
    const sp = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await sp.addInitScript(nativeShell)
    await sp.addInitScript(() => {
      window.__saved = []
      Object.assign(window.HermesAndroid, {
        saveImage: (key, id, name, path, b64) => {
          window.__saved.push({ key, name, path, b64: Boolean(b64) })
          setTimeout(() => window.__hmImage(id, true), 30)
        },
        shareImage: (key, id) => setTimeout(() => window.__hmImage(id, true), 30),
        mediaBase: () => window.__hmMockBase + '/m?k=K&p=' // the picture streams from the mock, as in the app
      })
    })
    await sp.goto(WEB + '/')
    await sp.getByPlaceholder('Message Hermux').fill('show media')
    await sp.locator('.composer').getByRole('button', { name: 'Send' }).click()
    const img = sp.locator('img.media').last()
    await img.waitFor({ timeout: 8000 })
    await img.click()
    const slb = sp.locator('.lightbox')
    await slb.waitFor({ timeout: 3000 })
    await slb.getByRole('button', { name: 'Save' }).click()
    await sp.locator('.toast', { hasText: 'Saved to Pictures/Hermux' }).waitFor({ timeout: 3000 }).then(() => check(true, 'Save in the app says Saved to Pictures/Hermux'), () => check(false, 'Save in the app says Saved to Pictures/Hermux'))
    const saved = await sp.evaluate(() => window.__saved)
    check(saved.length === 1 && saved[0].key === 'K', `Save asks the shell to save the picture once, with the page key (${JSON.stringify(saved)})`)
    await sp.close()
  }
}
