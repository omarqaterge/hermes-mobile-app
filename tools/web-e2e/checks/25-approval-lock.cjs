// Confirm approvals with fingerprint: the first Allow in a chat session asks the shell for the biometric or screen
// lock (faked here: window.__al is the shell's answer), later approvals in that chat don't; Deny never asks.
const { WEB, calls, rpcs, check, sleep, nativeShell, mock, png, settingsPage } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  const open = async (al, pd) => {
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await pg.addInitScript(nativeShell)
    if (pd) {
      // The phone-data side of the shell, faked: window.__pd logs every grant and Full access call; window.__out has what the
      // page sent over the WebSocket (so a grant can be told from an answer, and which came first).
      await pg.addInitScript(pd => {
        window.__out = []
        window.__socks = []
        window.__pd = []
        if (pd.full) localStorage.setItem('hm.defaultAccess.v1', 'full')
        if (pd.auto) localStorage.setItem('hm.defaultAccess.v1', 'auto')
        const Orig = window.WebSocket
        window.WebSocket = class extends Orig {
          constructor(...a) {
            super(...a)
            window.__socks.push(this)
          }
          send(d) {
            try {
              window.__out.push(JSON.parse(d))
            } catch {
              /* not JSON */
            }
            return super.send(d)
          }
        }
        // The shell's phone-data methods on the bridge the page ends up with (no key: this check does not depend on the list in
        // secure-bridge.ts that makes the wrapper add it).
        const stubs = {
          phoneDataGrant: d => (window.__pd.push({ grant: d, answeredYet: window.__out.some(m => m.id === window.__pdId && 'result' in m) }), true),
          phoneDataFullAccess: (s, on) => window.__pd.push({ full: s, on })
        }
        let bridge = window.HermesAndroid
        Object.defineProperty(window, 'HermesAndroid', {
          configurable: true,
          get: () => bridge,
          set: v => {
            bridge = v
            if (v) Object.assign(v, stubs)
          }
        })
      }, pd)
    }
    await pg.addInitScript(al => {
      if (!localStorage.getItem('hm.defaultAccess.v1')) localStorage.setItem('hm.defaultAccess.v1', 'off')
      window.__al = al
      window.__alCalls = []
      Object.assign(window.HermesAndroid, {
        confirmApproval: (key, id, session, what) => {
          window.__alCalls.push({ key, session, what })
          setTimeout(() => window.hermesApprovalConfirm(id, window.__al.result), 30)
        },
        confirmIdentity: (key, id, what) => {
          window.__alCalls.push({ key, what, always: true })
          setTimeout(() => window.hermesApprovalConfirm(id, window.__al.result), 30)
        },
        approvalLockState: () => JSON.stringify({ on: window.__al.on, secure: window.__al.secure }),
        setApprovalLock: (key, on) => {
          window.__al.on = on
          window.__alCalls.push({ key, set: on })
        },
        forgetApproval: (key, session) => window.__alCalls.push({ key, forget: session })
      })
    }, al)
    await pg.goto(WEB + '/')
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    return pg
  }
  const ask = async (pg, text) => {
    await pg.getByPlaceholder('Message Hermux').fill(text)
    await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await pg.locator('.sheet .sheet-title', { hasText: 'Approve' }).waitFor({ timeout: 5000 })
  }
  const answers = id => calls().filter(c => c.answer === id)
  const confirms = pg => pg.evaluate(() => window.__alCalls.filter(c => 'what' in c))

  {
    const pg = await open({ on: true, secure: true, result: 'cancel' })
    const before = answers('srv-approval-1').length
    await ask(pg, 'run the thing')
    await pg.locator('.sheet').getByRole('button', { name: 'Allow once' }).click()
    await sleep(300)
    let c = await confirms(pg)
    check(c.length === 1 && c[0].key === 'K' && c[0].session && /rm -rf/.test(c[0].what), `approval lock: the first Allow asks the shell, with the per-page key and the command (${JSON.stringify(c)})`)
    check(answers('srv-approval-1').length === before, 'approval lock: a cancelled confirmation answers nothing')
    check((await pg.locator('.sheet .sheet-title', { hasText: 'Approve' }).count()) === 1, 'approval lock: the sheet stays open after a cancel')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await pg.locator('.sheet').getByRole('button', { name: 'Allow once' }).click()
    await sleep(400)
    const a = answers('srv-approval-1').slice(before)
    check(a.length === 1 && a[0].result?.choice === 'once', `approval lock: confirmed, the Allow goes through (${JSON.stringify(a)})`)
    // the next approval in the same chat session doesn't ask again
    const beforeLong = answers('srv-approval-long').length
    await ask(pg, 'run the long thing')
    await pg.locator('.sheet').getByRole('button', { name: 'Allow once' }).click()
    await sleep(400)
    c = await confirms(pg)
    check(c.length === 2 && answers('srv-approval-long').length === beforeLong + 1, `approval lock: later approvals in the chat don't ask again (${c.length} prompts)`)

    // Settings → Access & privacy → Approvals: the switch, and turning it off asks first
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.getByRole('button', { name: 'Settings', exact: true }).click()
    await settingsPage(pg, 'Access & privacy')
    const row = pg.locator('.set-row', { hasText: 'Confirm approvals with fingerprint' })
    await row.waitFor({ timeout: 5000 })
    check((await row.getByRole('switch').getAttribute('aria-checked')) === 'true', 'approval lock: the Settings switch is on by default')
    await pg.evaluate(() => (window.__al.result = 'cancel'))
    await row.click()
    await sleep(300)
    check(await pg.evaluate(() => window.__al.on === true), 'approval lock: turning it off without confirming keeps it on')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await row.click()
    await sleep(300)
    c = await confirms(pg)
    check(await pg.evaluate(() => window.__al.on === false && window.__alCalls.some(x => x.set === false)), 'approval lock: turning it off after confirming saves it in the shell')
    check(c.slice(-1)[0]?.session === '', 'approval lock: turning it off asks for the screen lock (no chat)')
    await pg.close()
  }
  {
    // Settings → Access & privacy → Background apps: every change to banking, payment, password and 2FA apps asks, even with approvals' switch off
    await mock({ bgapps: { allow_sensitive: false, available: true } })
    const pg = await open({ on: false, secure: true, result: 'cancel' })
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.getByRole('button', { name: 'Settings', exact: true }).click()
    await settingsPage(pg, 'Access & privacy')
    const row = pg.locator('.set-row', { hasText: 'Allow banking, payment, password and 2FA apps' })
    await row.waitFor({ timeout: 5000 })
    const puts = () => calls().filter(c => c.http === 'PUT' && c.path === '/api/plugins/hermes-mobile/bgapps')
    const before = puts().length
    check((await row.getByRole('switch').getAttribute('aria-checked')) === 'false', 'sensitive apps: off by default')
    await row.click()
    await sleep(300)
    let c = await confirms(pg)
    check(c.length === 1 && c[0].always && c[0].key === 'K' && /^Allow banking/.test(c[0].what), `sensitive apps: turning on asks for the fingerprint (${JSON.stringify(c)})`)
    check(puts().length === before && (await row.getByRole('switch').getAttribute('aria-checked')) === 'false', 'sensitive apps: a cancelled confirmation keeps it off and saves nothing')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await row.click()
    await sleep(400)
    check(puts().length === before + 1 && puts().slice(-1)[0].body.allow_sensitive === true, 'sensitive apps: confirmed, it turns on')
    await pg.evaluate(() => (window.__al.result = 'cancel'))
    await row.click()
    await sleep(400)
    c = await confirms(pg)
    check(c.length === 3 && /^Stop allowing/.test(c[2].what), `sensitive apps: turning off asks too (${c.length} prompts)`)
    check(puts().length === before + 1 && (await row.getByRole('switch').getAttribute('aria-checked')) === 'true', 'sensitive apps: a cancelled confirmation keeps it on')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await row.click()
    await sleep(400)
    check((await confirms(pg)).length === 4 && puts().slice(-1)[0].body.allow_sensitive === false, 'sensitive apps: confirmed, it turns off')
    await row.click()
    await sleep(400)
    check((await confirms(pg)).length === 5 && puts().slice(-1)[0].body.allow_sensitive === true, 'sensitive apps: turning it on again asks again')
    await mock({ bgapps: { allow_sensitive: false } })
    await pg.close()
  }
  {
    // Deny never asks
    const pg = await open({ on: true, secure: true, result: 'ok' })
    const before = answers('srv-approval-1').length
    await ask(pg, 'run the thing')
    await pg.locator('.sheet').getByRole('button', { name: 'Deny' }).click()
    await sleep(400)
    const a = answers('srv-approval-1').slice(before)
    check(a.length === 1 && a[0].result?.choice === 'deny' && (await confirms(pg)).length === 0, 'approval lock: Deny goes through without asking')
    await pg.close()
  }
  {
    // no screen lock: approved as before, with a one-time hint
    const pg = await open({ on: true, secure: false, result: 'nolock' })
    const before = answers('srv-approval-1').length
    await ask(pg, 'run the thing')
    await pg.locator('.sheet').getByRole('button', { name: 'Allow once' }).click()
    await sleep(400)
    check(answers('srv-approval-1').length === before + 1, 'approval lock: with no screen lock the Allow goes through')
    check((await pg.getByText('This phone has no screen lock').count()) > 0, 'approval lock: no screen lock shows a hint')
    check(await pg.evaluate(() => localStorage.getItem('hm.approvalNoLockHint.v1') === '1'), 'approval lock: the hint is shown once')
    await pg.close()
  }

  // ── Phone data (docs/status/phone-data.md): a grant is made only after the fingerprint step and never over the lock screen ──
  {
    const desc = `phone_data:v1:calls:0123456789ab:${Buffer.from('{"limit":3}', 'utf8').toString('hex')}`
    const pg = await open({ on: true, secure: true, result: 'cancel' }, {})
    const send = id => pg.evaluate(([id, d]) => {
      window.__pdId = id
      const s = window.__socks.filter(x => x.readyState === 1).pop()
      s.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id, method: 'approval', params: { session_id: 'rt-new', tool_name: 'phone_data', description: d, command: '<phone_data> (plugin approval rule)' } }) }))
    }, [id, desc])
    const out = id => pg.evaluate(id => window.__out.filter(m => m.id === id && 'result' in m), id)
    const grants = () => pg.evaluate(() => window.__pd.filter(x => 'grant' in x))
    const sheet = pg.locator('.sheet')

    await send('pdl-1')
    await sheet.getByText('Read up to 3 call log entries').waitFor({ timeout: 5000 })
    await sheet.getByRole('button', { name: 'Allow once' }).click()
    await sleep(300)
    let c = await confirms(pg)
    check(c.length === 1 && c[0].what === 'Read up to 3 call log entries from the last 7 days', `phone data: the fingerprint prompt says what will be read, in the app's words (${JSON.stringify(c)})`)
    check((await grants()).length === 0 && (await out('pdl-1')).length === 0, 'phone data: a cancelled fingerprint makes no grant and answers nothing')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await sheet.getByRole('button', { name: 'Allow once' }).click()
    await sleep(400)
    let g = await grants()
    check(g.length === 1 && g[0].grant === desc && g[0].answeredYet === false && (await out('pdl-1')).length === 1, `phone data: confirmed, the grant is made, then the answer goes (${JSON.stringify(g)})`)

    // Over the lock screen: Allow only asks for an unlock; nothing is granted or answered. Deny works.
    await pg.evaluate(() => window.__al.on = false) // no fingerprint step, so only the lock screen can stop it
    await send('pdl-2')
    await sheet.getByText('Read up to 3 call log entries').waitFor({ timeout: 5000 })
    await pg.evaluate(() => window.hermesLockView(true))
    await sheet.getByRole('button', { name: 'Allow once' }).click()
    await sleep(300)
    check((await grants()).length === 1 && (await out('pdl-2')).length === 0, 'phone data: over the lock screen an Allow makes no grant and answers nothing')
    await sheet.getByRole('button', { name: 'Deny' }).click()
    await sleep(300)
    check((await grants()).length === 1 && (await out('pdl-2')).length === 1 && (await out('pdl-2'))[0].result.choice === 'deny', 'phone data: over the lock screen a Deny still goes, with no grant')
    await pg.evaluate(() => window.hermesLockView(false))
    await pg.close()
  }
  {
    // Full access gives the chat the pass, and takes it away when it goes back to Off and when the chat closes.
    const pg = await open({ on: false, secure: true, result: 'ok' }, { full: true })
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await sleep(500)
    const full = () => pg.evaluate(() => window.__pd.filter(x => 'full' in x))
    check((await full()).some(x => x.full === '' && x.on === false), 'phone data: a page load starts with no chat in Full access')
    await pg.getByPlaceholder('Message Hermux').fill('/yolo off')
    await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await sleep(800)
    let f = await full()
    const chat = (f.find(x => x.on === true) || {}).full
    check(chat, `phone data: Full access (the chat's default) gives the chat the pass (${JSON.stringify(f)})`)
    check(f.slice(-1)[0] && f.slice(-1)[0].full === chat && f.slice(-1)[0].on === false, `phone data: going back to Off takes the pass away (${JSON.stringify(f.slice(-2))})`)
    await pg.getByPlaceholder('Message Hermux').fill('/yolo on')
    await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await sleep(800)
    f = await full()
    check(f.slice(-1)[0] && f.slice(-1)[0].full === chat && f.slice(-1)[0].on === true, `phone data: /yolo on gives it back (${JSON.stringify(f.slice(-2))})`)
    await pg.close()
  }
  {
    // Turning Full access off fails closed: the pass goes BEFORE the config.set call, so a call that fails (the agent
    // can make it) leaves the chat without the pass.
    const pg = await open({ on: false, secure: true, result: 'ok' }, { full: true })
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await sleep(500)
    const full = () => pg.evaluate(() => window.__pd.filter(x => 'full' in x))
    const say = async text => {
      await pg.getByPlaceholder('Message Hermux').fill(text)
      await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
      await sleep(800)
    }
    await say('/yolo on')
    let f = await full()
    const chat = (f.find(x => x.on === true) || {}).full
    check(chat && f.slice(-1)[0].on === true, `phone data: Full access has the pass before the failing switch (${JSON.stringify(f.slice(-2))})`)
    await pg.evaluate(() => {
      for (const s of window.__socks) {
        const real = s.send.bind(s)
        s.send = d => {
          const m = JSON.parse(d)
          if (m.method === 'config.set' && m.params && m.params.key === 'yolo') {
            window.__yoloFailed = (window.__yoloFailed || 0) + 1
            setTimeout(() => s.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'config.set failed' } }) })), 20)
            return
          }
          return real(d)
        }
      }
    })
    await say('/yolo off')
    f = await full()
    check((await pg.evaluate(() => window.__yoloFailed || 0)) >= 1, 'phone data: the Off switch really hit a failing config.set')
    check(f.slice(-1)[0] && f.slice(-1)[0].full === chat && f.slice(-1)[0].on === false, `phone data: a failed switch to Off still takes the pass away (${JSON.stringify(f.slice(-2))})`)
    await pg.close()
  }
  {
    // Closing the chat's live session takes the pass away (an empty chat is replaced when a model is picked).
    const pg = await open({ on: false, secure: true, result: 'ok' }, { full: true })
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await sleep(800)
    const full = () => pg.evaluate(() => window.__pd.filter(x => 'full' in x))
    // a photo added and removed makes the (empty) chat; picking a model then replaces it and closes it
    await pg.getByRole('button', { name: 'Add', exact: true }).click()
    const [chooser] = await Promise.all([pg.waitForEvent('filechooser'), pg.locator('.picker-opt', { hasText: 'Photo' }).click()])
    await chooser.setFiles([{ name: 'x.png', mimeType: 'image/png', buffer: png }])
    await pg.locator('.attach-thumb img[alt="x.png"]').waitFor({ timeout: 5000 })
    await pg.getByRole('button', { name: 'Remove x.png' }).click()
    await sleep(500)
    const chat = ((await full()).find(x => x.on === true) || {}).full
    await pg.getByRole('button', { name: 'Add', exact: true }).click()
    await pg.locator('.picker-opt', { hasText: 'mock-model' }).click()
    await pg.locator('.row', { hasText: 'mock-sonnet' }).click()
    await sleep(1000)
    const f = await full()
    check(chat && f.some(x => x.full === chat && x.on === false && f.indexOf(x) > f.findIndex(y => y.full === chat && y.on === true)), `phone data: closing the chat takes the pass away (${JSON.stringify(f)})`)
    await pg.close()
  }

  {
    // An alias (a server quick command) can never change access, however its target is spelled: only a /yolo typed directly does.
    const pg = await open({ on: false, secure: true, result: 'ok' }, {})
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    const yoloSets = () => rpcs('config.set').filter(c => c.params.key === 'yolo').length
    const before = yoloSets()
    for (let i = 0; i < 6; i++) {
      await pg.getByPlaceholder('Message Hermux').fill(`/evilalias${i}`)
      await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
      await sleep(500)
    }
    const f = await pg.evaluate(() => window.__pd.filter(x => 'full' in x && x.on === true))
    check(yoloSets() === before && f.length === 0 && (await pg.evaluate(() => localStorage.getItem('hm.yolo.v1') === null || !/true/.test(localStorage.getItem('hm.yolo.v1')))), `alias: six spellings of an alias to /yolo on change no access and give no pass (${yoloSets() - before} yolo sets, ${JSON.stringify(f)})`)
    check((await pg.getByText('A command alias can’t change access').count()) >= 1, 'alias: the refusal is shown')
    await pg.close()
  }
  {
    // Auto access never gives the phone-data pass (Hermes shows no prompt there, so reads need Off or Full access).
    const pg = await open({ on: false, secure: true, result: 'ok' }, { auto: true })
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await pg.getByPlaceholder('Message Hermux').fill('hello')
    await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await sleep(1200)
    const full = await pg.evaluate(() => window.__pd.filter(x => 'full' in x))
    check(full.length >= 1 && full.every(x => x.on === false), `phone data: Auto access gives no pass (${JSON.stringify(full)})`)
    await pg.close()
  }
  {
    // The confirmation belongs to the live session the approval came from (its session_id, Hermes's runtime id), not to the
    // chat: a later approval in that live session doesn't ask. After a reconnect in which Hermes reaped the old live session,
    // the chat resumes in a new one, and its first Allow asks again, under the new id. Nothing had to be forgotten for that.
    const pg = await open({ on: true, secure: true, result: 'ok' })
    const allowOnce = async text => {
      await ask(pg, text)
      await pg.locator('.sheet').getByRole('button', { name: 'Allow once' }).click()
      await sleep(400)
    }
    await allowOnce('run the thing')
    await pg.getByText('Ran the thing.').waitFor({ timeout: 5000 })
    let c = await confirms(pg)
    const live = rpcs('prompt.submit').filter(r => r.params.text === 'run the thing').slice(-1)[0]?.params.session_id
    check(c.length === 1 && live && c[0].session === live, `approval lock: the confirmation is filed under the approval's live session (${JSON.stringify(c)}, ${live})`)
    await allowOnce('run the long thing')
    check((await confirms(pg)).length === 1, 'approval lock: a later approval in the same live session does not ask')
    await mock({ drop: 1500, newRuntime: true })
    await pg.getByPlaceholder(/^Offline/).waitFor({ timeout: 8000 })
    await mock({ up: true })
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await sleep(800)
    await allowOnce('run the thing')
    c = await confirms(pg)
    const next = rpcs('prompt.submit').filter(r => r.params.text === 'run the thing').slice(-1)[0]?.params.session_id
    check(c.length === 2 && next && next !== live && c[1].session === next, `approval lock: the chat's new live session after a reconnect asks again, under its own id (${JSON.stringify(c.map(x => x.session))}, ${live} -> ${next})`)
    await mock({ gen: 0 })
    await pg.close()
  }
  {
    // Loosening access asks for the fingerprint too (decision approval-needs-fingerprint.md, 2026-11-28): the Auto button
    // (Auto access: the fingerprint; Full access: the warning, then the fingerprint), a /yolo that loosens (the fingerprint,
    // no warning) and Settings → Auto for all chats. Going back to a stricter mode never asks. Each step waits for the state
    // it leads to: the prompt's call, the button's mode, the "Not changed" toast or notice, the saved default.
    const pg = await open({ on: true, secure: true, result: 'cancel' })
    const yolos = () => rpcs('config.set').filter(c => c.params.key === 'yolo')
    const asked = () => pg.evaluate(() => window.__alCalls.filter(c => c.always).map(c => c.what))
    const waitAsked = n => pg.waitForFunction(n => window.__alCalls.filter(c => c.always).length >= n, n, { timeout: 5000 })
    const notChanged = pg.getByText(/Not changed: confirm it/)
    const say = async text => {
      await pg.getByPlaceholder('Message Hermux').fill(text)
      await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    }
    let n = yolos().length
    await pg.locator('.auto-btn').click()
    await pg.getByText('Auto access', { exact: true }).click()
    await waitAsked(1)
    await notChanged.waitFor({ timeout: 5000 })
    let a = await asked()
    check(a.length === 1 && a[0] === 'Give this chat Auto access', `access: Auto access asks for the fingerprint, with no warning (${JSON.stringify(a)})`)
    check(yolos().length === n && (await pg.locator('.auto-btn.off').count()) === 1, 'access: a cancelled fingerprint keeps the chat Off, sends nothing and says why')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await pg.locator('.auto-btn').click()
    await pg.getByText('Full access', { exact: true }).click()
    await pg.getByText('Give Hermux full access?').waitFor({ timeout: 3000 })
    check((await asked()).length === 1, 'access: Full access shows the warning before the fingerprint')
    await pg.getByRole('button', { name: 'Allow full access' }).click()
    await pg.locator('.auto-btn.full').waitFor({ timeout: 5000 })
    a = await asked()
    check(a.length === 2 && a[1] === 'Give this chat Full access' && yolos().length === n + 1, `access: warning and fingerprint confirmed, the chat is in Full access (${JSON.stringify(a)})`)
    await pg.locator('.auto-btn').click()
    await pg.getByText('Off', { exact: true }).click()
    await pg.locator('.auto-btn.off').waitFor({ timeout: 5000 })
    check((await asked()).length === 2, 'access: going back to Off never asks')

    await pg.evaluate(() => (window.__al.result = 'cancel'))
    n = yolos().length
    await say('/yolo')
    await waitAsked(3)
    await pg.getByText('Access not changed.').waitFor({ timeout: 5000 })
    a = await asked()
    check(a.length === 3 && a[2] === 'Give this chat Full access' && (await pg.getByText('Give Hermux full access?').count()) === 0, `access: a bare /yolo asks for the fingerprint, with no warning (${JSON.stringify(a)})`)
    check(yolos().length === n && (await pg.locator('.auto-btn.off').count()) === 1, 'access: a cancelled /yolo changes nothing and says so')
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await say('/yolo')
    await pg.locator('.auto-btn.full').waitFor({ timeout: 5000 })
    check((await asked()).length === 4 && yolos().length === n + 1, 'access: a confirmed /yolo goes to Full access')
    await say('/yolo off')
    await pg.locator('.auto-btn.off').waitFor({ timeout: 5000 })
    check((await asked()).length === 4, 'access: /yolo off never asks')

    await pg.evaluate(() => (window.__al.result = 'cancel'))
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.getByRole('button', { name: 'Settings', exact: true }).click()
    await settingsPage(pg, 'Access & privacy')
    const row = pg.locator('.set-row', { hasText: 'Auto for all chats' })
    await row.waitFor({ timeout: 5000 })
    const dflt = () => pg.evaluate(() => localStorage.getItem('hm.defaultAccess.v1'))
    await notChanged.waitFor({ state: 'detached', timeout: 6000 }) // the first cancel's toast has gone, so the next one is this cancel's
    await row.click()
    await pg.getByText('Auto access', { exact: true }).click()
    await waitAsked(5)
    await notChanged.waitFor({ timeout: 5000 })
    a = await asked()
    check(a.length === 5 && a[4] === 'Auto access in every chat' && (await dflt()) === 'off', `access: Auto access in every chat asks; cancelled, nothing is saved (${JSON.stringify(a.slice(-1))})`)
    await pg.evaluate(() => (window.__al.result = 'ok'))
    await row.click()
    await pg.getByText('Full access', { exact: true }).click()
    await pg.getByText('Full access in every chat?').waitFor({ timeout: 3000 })
    await pg.getByRole('button', { name: 'Allow in all chats' }).click()
    await pg.waitForFunction(() => localStorage.getItem('hm.defaultAccess.v1') === 'full', null, { timeout: 5000 })
    a = await asked()
    check(a.length === 6 && a[5] === 'Full access in every chat', `access: Full access in every chat warns, asks, then saves (${JSON.stringify(a.slice(-1))})`)
    await row.click()
    await pg.getByText('Off', { exact: true }).click()
    await pg.waitForFunction(() => localStorage.getItem('hm.defaultAccess.v1') === 'off', null, { timeout: 5000 }) // Off stores explicit 'off'
    check((await asked()).length === 6, 'access: setting every chat back to Off never asks')
    await pg.close()
  }
  {
    // With "Confirm approvals with fingerprint" off, approvals don't ask, so loosening access doesn't either (the warning
    // for Full access stays).
    const pg = await open({ on: false, secure: true, result: 'cancel' })
    const asked = () => pg.evaluate(() => window.__alCalls.filter(c => c.always).length)
    await pg.getByPlaceholder('Message Hermux').fill('/yolo on')
    await pg.locator('.composer').getByRole('button', { name: 'Send' }).click()
    await pg.locator('.auto-btn.full').waitFor({ timeout: 5000 })
    check((await asked()) === 0, 'access: with the switch off /yolo on goes to Full access without the fingerprint')
    await pg.locator('.auto-btn').click()
    await pg.getByText('Off', { exact: true }).click()
    await pg.locator('.auto-btn.off').waitFor({ timeout: 3000 })
    await pg.locator('.auto-btn').click()
    await pg.getByText('Auto access', { exact: true }).click()
    await pg.locator('.auto-btn.auto').waitFor({ timeout: 3000 })
    check((await asked()) === 0, 'access: with the switch off Auto access needs no fingerprint')
    await pg.close()
  }
}
