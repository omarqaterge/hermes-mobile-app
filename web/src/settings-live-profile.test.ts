// @vitest-environment happy-dom
// Settings search's live names belong to one bot: another bot fetches its own at once (not after the minute), and
// the first bot's answers still on their way are ignored.
import { afterEach, expect, test, vi } from 'vitest'

const pending: Array<{ path: string; resolve: (v: unknown) => void }> = []
vi.mock('./api', () => ({ api: (_m: string, path: string) => new Promise(resolve => pending.push({ path, resolve })) }))

import { loadLiveSettings, resetLiveSettings } from './settings-live'
import { searchSettings } from './settings-search'
import { setState } from './store'

afterEach(() => {
  resetLiveSettings()
  pending.length = 0
})

const answerServers = (profile: string, name: string) => {
  const r = pending.find(x => x.path.startsWith('/api/mcp/servers') && x.path.includes(`profile=${profile}`))
  r?.resolve({ servers: [{ name, transport: 'http', enabled: true }] })
}

test('another bot fetches its own names at once and ignores the last bot\'s late answers', async () => {
  setState({ profile: 'default', profiles: [] })
  loadLiveSettings(() => {})
  answerServers('default', 'homeserver')
  await Promise.resolve()
  expect(searchSettings('homeserver').map(e => e.title)).toContain('homeserver')

  setState({ profile: 'work' })
  const before = pending.length
  loadLiveSettings(() => {})
  expect(pending.length).toBeGreaterThan(before) // fetched again, within the minute
  expect(searchSettings('homeserver').map(e => e.title)).not.toContain('homeserver') // the last bot's names are gone

  // A late answer from the default bot's second request would be ignored; answer the work bot's.
  answerServers('work', 'workserver')
  await Promise.resolve()
  expect(searchSettings('workserver').map(e => e.title)).toContain('workserver')
})

test('the same bot within the minute does not fetch again', () => {
  setState({ profile: 'default', profiles: [] })
  loadLiveSettings(() => {})
  const n = pending.length
  loadLiveSettings(() => {})
  expect(pending.length).toBe(n)
})

test('answers from before a bot switch are dropped', async () => {
  setState({ profile: 'default', profiles: [] })
  loadLiveSettings(() => {})
  setState({ profile: 'work' })
  loadLiveSettings(() => {})
  answerServers('default', 'stale')
  await Promise.resolve()
  expect(searchSettings('stale').map(e => e.title)).not.toContain('stale')
})
