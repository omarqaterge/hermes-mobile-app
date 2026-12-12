// Settings → Model providers: provider rotation. The fallback chain (config.yaml fallback_providers: add, reorder,
// remove, kept routing keys) and a provider's credential pool (keys, status, rotation strategy, add and remove).
const { WEB, calls, check, mock, sleep } = require('../lib.cjs')

module.exports = async t => {
  const { browser } = t
  // DeepSeek has its .env key (seeded into its pool) and that key is cooling down; one fallback with a hand-written base_url.
  await mock({
    envSet: { DEEPSEEK_API_KEY: 'sk-deepseek-mock-0001' },
    poolSeeded: ['deepseek'], // Hermes already loaded DeepSeek's pool (a chat used it)
    poolStatus: { 'env-deepseek_api_key': 'exhausted' },
    rotation: { fallback_providers: [{ provider: 'deepseek', model: 'deepseek-chat', base_url: 'https://gw.example/v1' }] }
  })
  const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
  await pg.goto(WEB + '/')
  await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
  await pg.getByRole('button', { name: /^Sessions/ }).click()
  await pg.locator('.nav-tile', { hasText: 'Settings' }).click()
  await pg.locator('.set-row', { hasText: 'Model providers' }).click()
  const chain = pg.locator('.set-section', { hasText: 'Fallback models' })
  await chain.locator('.set-row', { hasText: 'deepseek-chat' }).waitFor({ timeout: 5000 }).then(() => check(true, 'rotation: the fallback list shows the saved chain'), () => check(false, 'rotation: the fallback list shows the saved chain'))
  const rows = await chain.locator('.set-row').allInnerTexts()
  check(rows[0].includes('mock-model') && rows[0].includes('Main model'), `rotation: the main model comes first (${JSON.stringify(rows[0])})`)
  check(rows[1].includes('Keys cooling down'), `rotation: a fallback whose keys are all cooling down says so (${JSON.stringify(rows[1])})`)

  // Add: the model picker without reasoning pills; the new entry goes last and the old one keeps its base_url.
  await chain.locator('.set-row', { hasText: 'Add a fallback model' }).click()
  const picker = pg.locator('.sheet', { hasText: 'Model · fallback' })
  await picker.waitFor({ timeout: 5000 })
  check((await picker.locator('.effort-row').count()) === 0, 'rotation: the fallback picker has no reasoning pills')
  await picker.locator('.picker-opt', { hasText: 'mock-sonnet' }).click()
  await chain.locator('.set-row', { hasText: 'mock-sonnet' }).waitFor({ timeout: 5000 })
  const puts = () => calls().filter(c => c.path === '/api/config' && c.http === 'PUT' && c.body?.config?.fallback_providers)
  {
    const fb = puts().pop()?.body.config.fallback_providers || []
    check(fb.length === 2 && fb[0].base_url === 'https://gw.example/v1' && fb[1].provider === 'mock' && fb[1].model === 'mock-sonnet', `rotation: adding writes the whole chain, keeping routing keys (${JSON.stringify(fb)})`)
  }
  // Reorder and remove.
  await chain.getByRole('button', { name: 'Move mock-sonnet up' }).click()
  await sleep(300)
  {
    const fb = puts().pop()?.body.config.fallback_providers || []
    check(fb.map(x => x.model).join() === 'mock-sonnet,deepseek-chat', `rotation: ↑ moves a fallback up (${fb.map(x => x.model)})`)
    check(await chain.getByRole('button', { name: 'Move mock-sonnet up' }).isDisabled(), 'rotation: the first fallback cannot move up')
  }
  await chain.getByRole('button', { name: 'Remove deepseek-chat' }).click()
  await sleep(300)
  {
    const fb = puts().pop()?.body.config.fallback_providers || []
    check(fb.length === 1 && fb[0].model === 'mock-sonnet', `rotation: ✕ removes a fallback (${JSON.stringify(fb)})`)
    check((await chain.locator('.set-row', { hasText: 'deepseek-chat' }).count()) === 0, 'rotation: the removed fallback leaves the list')
  }

  // The provider's key pool: the .env key cooling down; add a second key, which is then in use.
  await pg.locator('.providers .set-row', { hasText: 'DeepSeek' }).first().click()
  const sheet = pg.locator('.sheet', { hasText: 'Keys and logins' })
  await sheet.waitFor({ timeout: 5000 }).then(() => check(true, 'rotation: the provider sheet lists its keys'), () => check(false, 'rotation: the provider sheet lists its keys'))
  const pool = sheet.locator('.set-section', { hasText: 'Keys and logins' })
  check((await pool.locator('.set-row', { hasText: 'DEEPSEEK_API_KEY' }).innerText()).includes('Cooling down'), 'rotation: an exhausted key shows Cooling down')
  check((await pool.locator('.set-row', { hasText: 'Which key to use' }).count()) === 0, 'rotation: no strategy choice with a single key')
  await pool.getByLabel('Another DeepSeek key').fill('sk-deepseek-mock-0002')
  await pool.getByRole('button', { name: 'Add', exact: true }).click()
  await pool.locator('.set-row', { hasText: 'key #2' }).waitFor({ timeout: 5000 })
  {
    const add = calls().filter(c => c.path === '/api/credentials/pool' && c.http === 'POST').pop()
    check(add && add.body.provider === 'deepseek' && add.body.api_key === 'sk-deepseek-mock-0002' && !/sk-deepseek/.test(add.query), 'rotation: a new key goes to the pool in the body, never the URL')
    check((await pool.locator('.set-row', { hasText: 'key #2' }).innerText()).includes('In use'), 'rotation: with the first key cooling down, the new one is in use')
  }
  // Strategy: "Take turns" → credential_pool_strategies.deepseek = round_robin.
  await pool.locator('.set-row', { hasText: 'Which key to use' }).click()
  await pg.locator('.picker .picker-opt', { hasText: 'Take turns' }).click()
  await sleep(300)
  {
    const put = calls().filter(c => c.path === '/api/config' && c.http === 'PUT' && c.body?.config?.credential_pool_strategies).pop()
    check(put && put.body.config.credential_pool_strategies.deepseek === 'round_robin', 'rotation: picking a strategy saves it for the provider')
    check((await pool.locator('.set-row', { hasText: 'key #2' }).innerText()).includes('Next'), 'rotation: under Take turns the key is marked Next')
  }
  // Remove the added key (confirmed).
  await pool.locator('.set-row', { hasText: 'key #2' }).getByRole('button', { name: 'Remove' }).click()
  await pg.locator('.dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await pool.locator('.set-row', { hasText: 'key #2' }).waitFor({ state: 'detached', timeout: 5000 }).then(() => check(true, 'rotation: a removed key leaves the pool'), () => check(false, 'rotation: a removed key leaves the pool'))
  check(calls().some(c => c.http === 'DELETE' && c.path === '/api/credentials/pool/deepseek/2'), 'rotation: removal uses the 1-based index Hermes listed')
  await pg.close()
  // Leave the mock as the earlier files expect it.
  await fetch(require('../lib.cjs').MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
  await mock({ rotation: {}, poolStatus: { 'env-deepseek_api_key': null }, poolSeeded: [] })

  // The card's three states: an empty list says so (never a "Loading…" that stays), a failed load shows the error with
  // Try again, and a list with entries numbers them after the main model.
  {
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    const card = pg.locator('.set-section', { hasText: 'Fallback models' })
    // A fresh page each time; `before` changes the mock once the app is up (a failing /api/config must not break start-up).
    const open = async before => {
      await pg.goto(WEB + '/')
      await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
      if (before) await before()
      await pg.getByRole('button', { name: /^Sessions/ }).click()
      await pg.locator('.nav-tile', { hasText: 'Settings' }).click()
      await pg.locator('.set-row', { hasText: 'Model providers' }).click()
    }
    const ok = (loc, name) => loc.waitFor({ timeout: 5000 }).then(() => check(true, name), () => check(false, name))

    await open()
    await ok(card.getByText('No fallback models yet'), 'rotation: an empty fallback list says “No fallback models yet”')
    check((await card.getByText('Loading…').count()) === 0, 'rotation: an empty fallback list shows no “Loading…”')
    check((await card.locator('.set-row', { hasText: 'Add a fallback model' }).count()) === 1, 'rotation: an empty fallback list keeps “Add a fallback model”')

    await open(() => mock({ routeFail: { 'GET /api/config': 500 } }))
    await ok(card.locator('.notice-error', { hasText: 'Mock failure' }), 'rotation: a failed load shows the error instead of “Loading…”')
    check((await card.getByText('Loading…').count()) === 0, 'rotation: a failed load leaves no “Loading…”')
    await mock({ routeFail: { 'GET /api/config': 0 } })
    await card.getByRole('button', { name: 'Try again' }).click()
    await ok(card.getByText('No fallback models yet'), 'rotation: Try again loads the card once Hermes answers')

    await mock({ rotation: { fallback_providers: [{ provider: 'mock', model: 'mock-sonnet' }, { provider: 'deepseek', model: 'deepseek-chat' }] } })
    await open()
    await ok(card.locator('.set-row', { hasText: 'deepseek-chat' }), 'rotation: a list with entries shows them')
    const rows = await card.locator('.set-row').allInnerTexts()
    check(rows.length === 4 && rows[1].includes('2') && rows[1].includes('mock-sonnet') && rows[2].includes('3') && rows[2].includes('deepseek-chat'), `rotation: entries are numbered after the main model (${JSON.stringify(rows)})`)
    check((await card.getByText('No fallback models yet').count()) === 0, 'rotation: a list with entries has no empty-state line')

    // A re-read that fails (adding a key re-reads the card) must not leave the old list editable: ✕ would save it.
    await mock({ envSet: { DEEPSEEK_API_KEY: 'sk-deepseek-mock-0001' }, routeFail: { 'GET /api/config': 500 } })
    await pg.locator('.providers .set-row', { hasText: 'DeepSeek' }).first().click()
    const pool = pg.locator('.sheet .set-section', { hasText: 'Keys and logins' })
    await pool.getByLabel('Another DeepSeek key').fill('sk-deepseek-mock-0003')
    await pool.getByRole('button', { name: 'Add', exact: true }).click()
    await ok(card.locator('.notice-error', { hasText: 'Mock failure' }), 'rotation: a failed re-read shows the error')
    check((await card.getByRole('button', { name: 'Remove deepseek-chat' }).count()) === 0, 'rotation: a failed re-read leaves no old list to edit')
    await pg.close()
    await mock({ rotation: {}, routeFail: { 'GET /api/config': 0 } })
    const MOCK = require('../lib.cjs').MOCK
    await fetch(MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
    await fetch(MOCK + '/api/credentials/pool/deepseek/1?profile=default', { method: 'DELETE' })
    await mock({ poolSeeded: [] })
  }

  // Shared providers across profiles: Model providers says providers are shared with all bots, and API keys shares provider keys automatically.
  {
    await mock({ envSet: { DEEPSEEK_API_KEY: 'sk-deepseek-shared-0001' } })
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await pg.goto(WEB + '/')
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.locator('.nav-tile', { hasText: 'Settings' }).click()
    await pg.locator('.set-row', { hasText: 'Model providers' }).click()
    await pg.getByText('shared with all bots').first().waitFor({ timeout: 5000 }).then(
      () => check(true, 'shared providers: Model providers notes providers are shared with all bots'),
      () => check(false, 'shared providers: Model providers notes providers are shared with all bots')
    )
    await pg.locator('.providers .set-row', { hasText: 'DeepSeek' }).first().click()
    const psheet = pg.locator('.sheet', { has: pg.locator('.sheet-title', { hasText: 'DeepSeek' }) })
    await psheet.getByText(/shared with all bots/).waitFor({ timeout: 5000 }).then(
      () => check(true, 'shared providers: provider sheet footer says key is shared with all bots'),
      () => check(false, 'shared providers: provider sheet footer says key is shared with all bots')
    )
    await pg.locator('.sheet-backdrop').last().click({ position: { x: 5, y: 5 } })
    await pg.getByRole('button', { name: 'Back', exact: true }).click()
    await pg.locator('.set-row', { has: pg.locator('.set-title', { hasText: 'API keys' }) }).click()
    await pg.locator('.set-row', { hasText: 'DEEPSEEK_API_KEY' }).click()
    const ksheet = pg.locator('.sheet', { has: pg.locator('.sheet-title', { hasText: 'DEEPSEEK_API_KEY' }) })
    await ksheet.getByText('Model provider keys are shared with every bot').waitFor({ timeout: 5000 }).then(
      () => check(true, 'shared providers: API keys sheet shares provider keys across every bot'),
      () => check(false, 'shared providers: API keys sheet shares provider keys across every bot')
    )
    check((await ksheet.getByText('Apply to all bots').count()) === 0, 'shared providers: provider key hides single-bot toggle')
    await pg.close()
    await fetch(require('../lib.cjs').MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
  }

  // Changing an existing fallback in place, editing/removing a legacy `fallback_model` dict, and switching profiles.
  {
    await mock({
      envSet: { DEEPSEEK_API_KEY: 'sk-deepseek-mock-0001' },
      profiles: [
        { name: 'default', model: 'mock-model', provider: 'mock' },
        { name: 'work', model: 'deepseek-reasoner', provider: 'deepseek' }
      ],
      rotation: { fallback_providers: [{ provider: 'mock', model: 'mock-sonnet' }] },
      profileRotation: {
        work: { fallback_providers: [], fallback_model: { provider: 'deepseek', model: 'deepseek-chat' } }
      }
    })
    const pg = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await pg.goto(WEB + '/')
    await pg.getByPlaceholder('Message Hermux').waitFor({ timeout: 15000 })
    await pg.getByRole('button', { name: /^Sessions/ }).click()
    await pg.locator('.nav-tile', { hasText: 'Settings' }).click()
    await pg.locator('.set-row', { hasText: 'Model providers' }).click()
    const card = pg.locator('.set-section', { hasText: 'Fallback models' })
    await card.locator('.set-row', { hasText: 'mock-sonnet' }).waitFor({ timeout: 5000 })

    // Switch to the second profile ("work"): it has a legacy `fallback_model` dict, which is now editable.
    await pg.locator('.scope-bar .pill', { hasText: 'work' }).click()
    await card.locator('.set-row', { hasText: 'deepseek-chat' }).waitFor({ timeout: 5000 })
    const workRows = await card.locator('.set-row').allInnerTexts()
    check(workRows[0].includes('deepseek-reasoner'), `rotation: switching profiles shows that profile’s main model (${JSON.stringify(workRows[0])})`)
    check(await card.getByRole('button', { name: 'Remove deepseek-chat' }).isVisible(), 'rotation: a legacy fallback_model entry has remove controls')

    // Tap the legacy fallback row to change it in place to mock-sonnet: writes fallback_providers and clears fallback_model with [].
    await card.getByRole('button', { name: 'Change deepseek-chat' }).click()
    const picker = pg.locator('.sheet', { hasText: 'Model · fallback' })
    await picker.waitFor({ timeout: 5000 })
    await picker.locator('.picker-opt', { hasText: 'mock-sonnet' }).click()
    await card.locator('.set-row', { hasText: 'mock-sonnet' }).waitFor({ timeout: 5000 })
    {
      const put = calls().filter(c => c.path === '/api/config' && c.http === 'PUT' && c.query.includes('profile=work')).pop()
      check(
        put &&
          put.body?.profile === 'work' &&
          Array.isArray(put.body?.config?.fallback_providers) &&
          put.body.config.fallback_providers.length === 1 &&
          put.body.config.fallback_providers[0].model === 'mock-sonnet' &&
          Array.isArray(put.body?.config?.fallback_model) &&
          put.body.config.fallback_model.length === 0,
        `rotation: changing a profile’s legacy fallback writes fallback_providers for that profile and clears fallback_model (${JSON.stringify(put)})`
      )
    }
    check((await card.locator('.set-row', { hasText: 'deepseek-chat' }).count()) === 0, 'rotation: the replaced fallback leaves the list')

    // Remove the fallback on work and switch back to default: default’s own fallback chain is untouched.
    await card.getByRole('button', { name: 'Remove mock-sonnet' }).click()
    await card.getByText('No fallback models yet').waitFor({ timeout: 5000 })
    await pg.locator('.scope-bar .pill', { hasText: 'default' }).click()
    await card.locator('.set-row', { hasText: 'mock-sonnet' }).waitFor({ timeout: 5000 }).then(
      () => check(true, 'rotation: editing one profile’s fallback leaves the other profile’s chain untouched'),
      () => check(false, 'rotation: editing one profile’s fallback leaves the other profile’s chain untouched')
    )
    await pg.close()
    await fetch(require('../lib.cjs').MOCK + '/api/env', { method: 'DELETE', body: JSON.stringify({ key: 'DEEPSEEK_API_KEY' }) })
    await mock({ rotation: {}, profileRotation: {}, profiles: [{ name: 'default', model: 'mock-model' }] })
  }
}
