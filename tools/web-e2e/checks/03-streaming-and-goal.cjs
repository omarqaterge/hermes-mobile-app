// Streaming a long reply, opening a chat mid-reply, the goal line, editing a message Hermes no longer holds.
const fs = require('fs')
const path = require('path')
const { LOG, SHOTS, calls, rpcs, sleep, check, mock } = require('../lib.cjs')

module.exports = async t => {
  const { page } = t
  // ── #3 streaming a long code reply ───────────────────
  await page.getByPlaceholder('Message Hermux').fill('long code please')
  await page.getByRole('button', { name: 'Send' }).click()
  const more = page.locator('.codeblock-more')
  await more.waitFor({ timeout: 10000 })
  await page.locator('.codeblock-bar button', { hasText: 'Wrap' }).click()
  await more.click() // "Show all N lines" while still streaming
  await sleep(600)
  const midWrap = await page.locator('.codeblock.wrap').count()
  const midOpen = await page.locator('.codeblock:not(.collapsed)').count()
  check(midWrap === 1 && midOpen === 1, `Wrap + Show all survive further streamed updates (wrap=${midWrap}, open=${midOpen})`)
  await page.locator('.msg.assistant', { hasText: 'Done.' }).waitFor({ timeout: 15000 })
  await sleep(300)
  const txt = await page.locator('.msg.assistant').last().innerText()
  check(/line_39 = compute\(39\)/.test(txt) && (txt.match(/Here is the code/g) || []).length === 1, 'full reply rendered once, nothing lost')
  check((await page.locator('.codeblock.wrap').count()) === 1, 'Wrap still on after the reply finished')
  check((await page.locator('.codeblock .hljs-keyword, .codeblock .hljs-title, .codeblock .hljs-number').count()) > 0, 'code is highlighted')

  // ── #2 opening a chat mid-reply ──────────────────────
  await page.getByRole('button', { name: 'Sessions' }).click()
  await page.locator('.session-row', { hasText: 'Running chat' }).click()
  // The mock sends the first new delta 700 ms after the resume: the reply so far must be there before it.
  await page.locator('.msg.assistant', { hasText: 'First answer' }).waitFor({ timeout: 5000 })
  await sleep(250)
  check((await page.locator('.msg.assistant', { hasText: 'Streams are a sequence of' }).count()) === 1, 'reply so far is shown right away (before new deltas)')
  check((await page.locator('.msg.user .bubble', { hasText: 'Explain streams' }).count()) === 1, 'the running question shows once')
  check((await page.locator('.todos-head').innerText()).includes('1/2'), 'task list restored from todo_state')
  check(/1:1[5-9]/.test(await page.locator('.status-line').innerText()), `status line shows the turn's elapsed time (${JSON.stringify(await page.locator('.status-line').innerText())})`)
  check((await page.locator('.goal-line').count()) === 0, 'a chat without a goal shows no goal line')
  await sleep(1500)
  const replies = await page.locator('.msg.assistant').allInnerTexts()
  const last = replies[replies.length - 1]
  check(/^Streams are a sequence of values over time\./.test(last.trim()), `reply continues from the snapshot (${JSON.stringify(last.slice(0, 60))})`)
  check(replies.filter(r => r.includes('Streams are')).length === 1, 'no duplicate reply bubble')
  await page.screenshot({ path: path.join(SHOTS, 'hm-shot-inflight.png') })

  // ── opening a multi-step tool turn mid-reply never duplicates earlier commentary or clones the user message ──
  {
    await page.evaluate(() => window.hermesOpenSession('s-run-multi'))
    await page.locator('.msg.assistant', { hasText: 'Phone side stopped.' }).waitFor({ timeout: 5000 })
    const midUsers = await page.locator('.msg.user .bubble').allInnerTexts()
    const midReplies = await page.locator('.msg.assistant').allInnerTexts()
    check(midUsers.length === 1 && midUsers[0].includes('Migrate the bot'), `multi-step inflight: user message appears once (${JSON.stringify(midUsers)})`)
    check(midReplies.filter(r => r.includes('Loading skills and checking both ends.')).length === 1, 'multi-step inflight: step 1 commentary is not copied at the bottom')
    check(midReplies.filter(r => r.includes('Pipeline confirmed.')).length === 1, 'multi-step inflight: step 2 commentary is not copied at the bottom')
    check(midReplies.filter(r => r.includes('Phone side stopped.')).length === 1, 'multi-step inflight: step 3 commentary is not copied at the bottom')
    await page.locator('.msg.assistant', { hasText: 'Migration complete on the VPS.' }).waitFor({ timeout: 5000 })
    const endReplies = await page.locator('.msg.assistant').allInnerTexts()
    check(endReplies.filter(r => r.includes('Loading skills and checking both ends.')).length === 1, 'multi-step inflight: still no duplicate after turn completes')
    check(endReplies.filter(r => r.includes('Migration complete on the VPS.')).length === 1, 'multi-step inflight: final reply appears once')
  }

  // ── goal line: a chat with a goal shows it under the chat; the sheet pauses it ──
  {
    await page.evaluate(() => window.hermesOpenSession('s-goal'))
    await page.locator('.goal-line').waitFor({ timeout: 5000 })
    const line = await page.locator('.goal-line').innerText()
    check(line.includes('Ship it') && line.includes('turn 3 of 20'), `goal line shows the goal and its turns (${JSON.stringify(line)})`)
    await page.locator('.goal-line').click()
    await page.locator('.sheet-title', { hasText: 'Goal' }).waitFor({ timeout: 3000 })
    check(((await page.locator('.sheet').innerText()) || '').includes('Login works'), 'the goal sheet shows the contract outcome')
    check((await page.locator('.sheet .kv').innerText()).includes('tests') || (await page.locator('.sheet').innerText()).includes('tests'), 'the goal sheet lists the subgoals')
    await page.locator('.sheet').getByRole('button', { name: 'Pause', exact: true }).click()
    await page.locator('.goal-line', { hasText: 'paused: by user' }).waitFor({ timeout: 3000 }).then(() => check(true, 'after Pause the goal line says paused: by user'), () => check(false, 'after Pause the goal line says paused: by user'))
    check(rpcs('session.control').some(c => c.params.action === 'goal.pause'), 'Pause calls session.control with goal.pause')
    check((await page.locator('.sheet').getByRole('button', { name: 'Resume', exact: true }).count()) === 1, 'a paused goal offers Resume')
    await page.keyboard.press('Escape').catch(() => {})
    await page.locator('.sheet-backdrop').click({ position: { x: 5, y: 5 } })
    await page.locator('.sheet').waitFor({ state: 'detached', timeout: 3000 }).then(() => check(true, 'tapping outside closes the goal sheet'), () => check(false, 'tapping outside closes the goal sheet'))
  }

  // ── editing a message Hermes no longer holds, with later turns: never appended at the end ──
  fs.writeFileSync(LOG, '')
  await page.getByRole('button', { name: 'Sessions' }).click()
  await page.locator('.session-row', { hasText: 'Stale edit chat' }).click()
  await page.locator('.msg.user .bubble', { hasText: 'stale first question' }).waitFor({ timeout: 5000 })
  await page.locator('.msg.user', { hasText: 'stale first question' }).getByRole('button', { name: 'Edit' }).click()
  await page.locator('.edit-box').fill('stale edited question')
  await page.locator('.edit-send').click()
  await sleep(1200)
  {
    const subs = rpcs('prompt.submit')
    check(subs.length === 1 && subs[0].params.truncate_before_row_id === 999, `only the truncating submit was sent, no plain append (${JSON.stringify(subs.map(c => c.params))})`)
    check((await page.locator('.toast', { hasText: "isn't in this chat's history" }).count()) === 1, 'the user is told why')
    const users = await page.locator('.msg.user .bubble').allInnerTexts()
    check(users.join('|') === 'stale first question|stale second question', `chat reloaded as Hermes holds it (${JSON.stringify(users)})`)
  }

  // ── a rate-limited chat title (Hermes's "Auxiliary title generation failed: HTTP 429") stays out of the status line ──
  {
    await page.getByPlaceholder('Message Hermux').fill('title busy')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.locator('.status-line').waitFor({ timeout: 3000 })
    await sleep(600) // the warning arrives 200 ms into the turn
    const shown = await page.locator('.status-text').innerText().catch(() => '')
    check(shown === 'Working…', `the status line keeps "Working…" while the title warning arrives (${JSON.stringify(shown)})`)
    await page.locator('.msg.assistant', { hasText: 'Busy done.' }).waitFor({ timeout: 5000 })
    check((await page.getByText('Auxiliary title generation failed').count()) === 0, 'the title failure is shown nowhere in the chat')
  }

  // ── a sub-agent the agent starts: its card shows the goal and ends finished, and its result comes back ──
  {
    const { WEB } = require('../lib.cjs')
    const sa = await t.browser.newPage({ viewport: { width: 375, height: 812 } })
    await sa.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-44', profile: 'default' })))
    await sa.goto(WEB + '/')
    await sa.getByText('answer s-44', { exact: true }).waitFor({ timeout: 8000 })
    await sa.getByPlaceholder('Message Hermux').fill('delegate it')
    await sa.getByRole('button', { name: 'Send', exact: true }).click()
    // One line while closed (spec 3.3): opened, the sub-agent's row shows its goal and its state in plain words.
    const line = sa.getByRole('button', { name: /^(Used )?1 sub-agent/ })
    await line.waitFor({ timeout: 5000 }).catch(() => {})
    const done = await sa.getByText('The helper counted.').waitFor({ timeout: 8000 }).then(() => true, () => false)
    const result = await sa.getByText('One, two, three.').first().waitFor({ timeout: 8000 }).then(() => true, () => false)
    await line.click()
    const row = sa.getByRole('button', { name: /Count to three.*(Working|Done)/ }) // the delegate_task card names the goal too
    const goal = await row.waitFor({ timeout: 3000 }).then(() => true, () => false)
    const card = goal ? await row.innerText() : ''
    check(goal && /Count to three/.test(card) && /Done/.test(card), `sub-agents: a sub-agent's card shows its goal and that it finished (${card})`)
    check(done && result, 'sub-agents: the reply goes on, and the sub-agent\'s result comes back into the chat')
    await sa.close()
  }

  // ── a long streamed reply is drawn in parts (mdsplit.ts): nothing lost, doubled or out of order ──
  {
    await page.getByPlaceholder('Message Hermux').fill('bench stream 3000 6')
    await page.getByRole('button', { name: 'Send' }).click()
    const reply = page.locator('.msg.assistant').last()
    await reply.locator('h2').nth(3).waitFor({ timeout: 15000 })
    // A code block opened while later text still arrives keeps its state (its part is finished and left alone).
    await reply.locator('.codeblock-bar button', { hasText: 'Wrap' }).first().click()
    await reply.locator('.msg-actions').waitFor({ timeout: 30000 })
    const r = await reply.evaluate(el => ({
      heads: [...el.querySelectorAll('h2')].map(h => h.textContent),
      boxes: el.querySelectorAll('.md').length,
      pres: el.querySelectorAll('pre').length,
      tables: el.querySelectorAll('table').length,
      lists: el.querySelectorAll('.md > ul').length,
      wrapped: el.querySelectorAll('.codeblock.wrap').length,
      closing: (el.textContent.match(/A closing sentence for this part/g) || []).length
    }))
    const n = r.heads.length
    check(n >= 6 && r.heads.every((h, i) => h === `Step ${i + 1}: checking the result`), `every heading once, in order (${n})`)
    check(r.boxes === 1 && r.lists === n && r.closing === n, `one Markdown box holding every part's list and last sentence (${JSON.stringify(r)})`)
    check(r.pres === Math.ceil(n / 2) && r.tables === Math.ceil(n / 3), `every code block and table drawn once (${r.pres} code, ${r.tables} tables)`)
    check(r.wrapped === 1, 'Wrap set on a code block mid-stream is still set when the reply is complete')
  }

  // ── a calmer chat (task 11): the running turn never folds, the status bar keeps its numbers, and a turn that finishes
  //    while the reader is on earlier text moves nothing (it folds the next time the chat is opened) ──
  {
    const { WEB } = require('../lib.cjs')
    // A stored chat of its own: new chats in the mock all share one id with the run's main page.
    const p = await t.browser.newPage({ viewport: { width: 360, height: 740 } })
    await p.addInitScript(() => localStorage.setItem('hm.lastSession', JSON.stringify({ id: 's-97', profile: 'default' })))
    await p.goto(WEB + '/')
    await p.getByText('answer s-97', { exact: true }).waitFor({ timeout: 15000 })
    const box = p.getByPlaceholder('Message Hermux')
    const send = async text => {
      await box.fill(text)
      await p.locator('.composer').getByRole('button', { name: 'Send' }).click()
    }
    await send('fail a step')
    await p.getByText('End of the long answer.').waitFor({ timeout: 8000 })
    const worked = p.getByRole('button', { name: /^Worked / })
    await worked.first().waitFor({ timeout: 3000 }).catch(() => {})
    check((await worked.count()) === 1, `turn fold: the first finished turn folded (${await worked.count()} lines)`)
    await send('work slowly')
    await p.getByRole('button', { name: /^Ran echo/ }).first().waitFor({ timeout: 4000 })
    check((await worked.count()) === 1 && (await p.getByRole('button', { name: /^Ran echo/ }).count()) >= 1, 'turn fold: the running turn is not folded: its steps show')
    const status = p.locator('.status-line')
    check(await status.isVisible().catch(() => false), 'turn fold: the live status line shows while the turn runs')
    // Read earlier text while it works: the paragraph in the middle of the screen must not move when the turn ends.
    const mid = await p.evaluate(() => {
      const chat = [...document.querySelectorAll('p')].find(e => e.textContent === 'End of the long answer.')
      let sc = chat
      while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement
      sc.scrollTop = Math.max(0, sc.scrollTop - 900)
      return true
    })
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))) // the scroll is drawn
    const target = p.getByText('more of the answer').nth(20)
    const before = await target.evaluate(el => el.getBoundingClientRect().top)
    await p.getByText('Slow work done.').waitFor({ timeout: 8000 })
    await status.waitFor({ state: 'detached', timeout: 5000 }) // the turn has ended: the fold decision is made before that paint
    const after = await target.evaluate(el => el.getBoundingClientRect().top)
    check(mid && Math.abs(after - before) < 2, `turn fold: a turn that finishes while you read earlier text moves nothing (${Math.round(before)} → ${Math.round(after)})`)
    check((await worked.count()) === 1, 'turn fold: that turn waits to fold until the chat is opened again (06 checks the reopening)')
    await p.close()
  }
}
