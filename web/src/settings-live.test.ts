// @vitest-environment happy-dom
// Settings search over what the running Hermes has (settings-live.ts): connectors, providers, config options, skills
// and bots become entries that searchSettings finds, each pointing where it lives.
import { afterEach, expect, test } from 'vitest'
import { botEntries, configEntries, providerEntries, resetLiveSettings, serverEntries, skillEntries, toolsetEntries } from './settings-live'
import { searchSettings, setLiveSettings } from './settings-search'
import type { ProviderEntry } from './providers'

afterEach(() => resetLiveSettings())

test('each source becomes entries that point where it lives', () => {
  expect(serverEntries([{ name: 'github', transport: 'http', enabled: false }])).toEqual([
    { page: 'connectors', find: 'github', title: 'github', sub: 'Off', where: 'Connectors → Apps and services (MCP)', words: 'mcp server connector' }
  ])
  const [web] = toolsetEntries([{ name: 'web', label: 'Web', enabled: true, configured: true }])
  expect(web.page).toBe('connectors')
  expect(web.where).toBe('Connectors → Tools with a key or an account')
  expect(configEntries({ 'approvals.mode': { description: 'How', category: 'security' } })).toEqual([
    { page: 'config', query: 'approvals.mode', title: 'approvals.mode', sub: 'How', where: 'Advanced settings → security', words: 'approvals mode' }
  ])
  expect(skillEntries([{ name: 'pdf', enabled: false, description: 'Read PDFs' }])[0]).toMatchObject({ page: 'skills', title: 'pdf', sub: 'Off · Read PDFs' })
  expect(botEntries(['work'])[0]).toMatchObject({ screen: 'bots', title: 'work', where: 'Bots' })
  const prov = { id: 'openrouter', name: 'OpenRouter', blurb: 'Many models', slugs: ['openrouter'], fields: [], signIns: [], url: '', connected: true, rank: 0 } as ProviderEntry
  expect(providerEntries([prov])[0]).toMatchObject({ page: 'add', find: 'OpenRouter', sub: 'Connected', where: 'Models → Add a provider' })
})

test('searchSettings finds live entries by name and by config words, after the fixed rows', () => {
  setLiveSettings([...configEntries({ 'agent.max_turns': { category: 'agent' } }), ...serverEntries([{ name: 'notion', transport: 'http', enabled: true }])])
  expect(searchSettings('notion').map(e => e.title)).toEqual(['notion', 'Apps and services (MCP)']) // the server's name first: its title starts with the word
  expect(searchSettings('max turns').map(e => e.title)).toContain('agent.max_turns')
  expect(searchSettings('agent.max_turns')[0].query).toBe('agent.max_turns')
})

test('a bot is not found by the word "settings" while a skill opens the Skills page in Settings', () => {
  setLiveSettings([...skillEntries([{ name: 'research' }]), ...botEntries(['work'])])
  expect(searchSettings('settings').some(e => e.screen)).toBe(false)
  expect(searchSettings('research')[0].page).toBe('skills')
})
