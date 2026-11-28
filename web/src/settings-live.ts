// Settings search, the part that comes from the running Hermes: the connectors (MCP servers and tools with a key) and
// providers this bot has, every option of Advanced settings by its config name, the skills and the bots. Fetched once
// when a search starts (and again after LIVE_TTL_MS), each source on its own: one that fails or is slow leaves the others
// and the fixed list (settings-search.ts) searchable. Names only; no values.
import { api } from './api'
import { connectorToolsets, TOOLSET_WORDS, type McpServer, type Toolset } from './connectors'
import { buildCatalog, type Account, type Endpoint, type EnvRow, type ProviderEntry } from './providers'
import { setLiveSettings, type SettingsEntry } from './settings-search'
import { getState } from './store'

/** How long fetched names stay before the next search fetches them again. */
export const LIVE_TTL_MS = 60_000

export function serverEntries(servers: McpServer[]): SettingsEntry[] {
  return servers.map(s => ({ page: 'connectors', find: s.name, title: s.name, sub: s.enabled ? 'On' : 'Off', where: 'Connectors → Apps and services (MCP)', words: 'mcp server connector' }))
}

export function toolsetEntries(tools: Toolset[]): SettingsEntry[] {
  return connectorToolsets(tools).map(t => {
    const title = TOOLSET_WORDS[t.name]?.title || t.label || t.name
    return { page: 'connectors', find: title, title, sub: t.description, where: 'Connectors → Tools with a key or an account', words: `${t.name} ${t.label} tool connector` }
  })
}

export function providerEntries(list: ProviderEntry[]): SettingsEntry[] {
  return list.map(e => ({ page: 'add', find: e.name, title: e.name, sub: e.connected ? 'Connected' : e.blurb, where: 'Models → Add a provider', words: `provider model ${e.slugs.join(' ')}` }))
}

export function configEntries(fields: Record<string, { description?: string; category?: string }>): SettingsEntry[] {
  return Object.entries(fields).map(([key, f]) => ({
    page: 'config',
    query: key,
    title: key,
    sub: f.description,
    where: `Advanced settings${f.category ? ` → ${f.category}` : ''}`,
    words: key.replace(/[._]/g, ' ')
  }))
}

export function skillEntries(skills: Array<{ name: string; description?: string; enabled?: boolean }>): SettingsEntry[] {
  return skills.map(s => ({ page: 'hub', screen: 'skills', title: s.name, sub: s.enabled === false ? `Off${s.description ? ` · ${s.description}` : ''}` : s.description || undefined, where: 'Skills', words: 'skill' }))
}

export function botEntries(names: string[]): SettingsEntry[] {
  return names.map(n => ({ page: 'hub', screen: 'bots', title: n, where: 'Bots', words: 'bot profile' }))
}

let fetchedAt = 0
let fetchedFor = '' // the bot (profile) the names were fetched for: another bot's connectors and keys are its own
let parts: Record<string, SettingsEntry[]> = {}
const listeners = new Set<() => void>()
let generation = 0
const putPart = (k: string, list: SettingsEntry[]) => {
  parts = { ...parts, [k]: list }
  setLiveSettings(Object.values(parts).flat())
  listeners.forEach(l => l())
}

/** Load the live names for search (once per LIVE_TTL_MS); `onChange` runs each time one source arrives. */
export function loadLiveSettings(onChange: () => void): () => void {
  listeners.add(onChange)
  const unlisten = () => {
    listeners.delete(onChange)
  }
  const s = getState()
  if (s.profile === fetchedFor && Date.now() - fetchedAt < LIVE_TTL_MS) return unlisten
  if (s.profile !== fetchedFor) {
    // Another bot: drop the last one's names at once, and ignore its answers still on their way.
    parts = {}
    setLiveSettings([])
  }
  fetchedAt = Date.now()
  fetchedFor = s.profile
  const gen = ++generation
  const put = (k: string, list: SettingsEntry[]) => gen === generation && putPart(k, list)
  const p = `profile=${encodeURIComponent(s.profile)}`
  const opt = { profile: false }
  put('bots', botEntries(s.profiles.map(r => r.name)))
  void api<{ servers: McpServer[] }>('GET', `/api/mcp/servers?${p}`, undefined, opt).then(r => put('servers', serverEntries(r.servers || [])), () => undefined)
  void api<Toolset[]>('GET', `/api/tools/toolsets?${p}`, undefined, opt).then(r => put('tools', toolsetEntries(r || [])), () => undefined)
  // The skills list scans the bot's folders on the phone (slower): it arrives last and holds nothing else up.
  void api<Array<{ name: string; description?: string; enabled?: boolean }>>('GET', `/api/skills?${p}`, undefined, opt).then(r => put('skills', skillEntries(r || [])), () => undefined)
  void api<{ fields: Record<string, { description?: string; category?: string }> }>('GET', '/api/config/schema', undefined, opt).then(r => put('config', configEntries(r.fields || {})), () => undefined)
  void Promise.all([
    api<Record<string, EnvRow>>('GET', `/api/env?${p}`, undefined, opt),
    api<{ providers: Account[] }>('GET', `/api/providers/oauth?${p}`, undefined, opt).catch(() => ({ providers: [] as Account[] })),
    api<{ endpoints?: Endpoint[] }>('GET', `/api/providers/custom-endpoints?${p}`, undefined, opt).catch(() => ({ endpoints: [] as Endpoint[] }))
  ]).then(([env, acc, ep]) => put('providers', providerEntries(buildCatalog(env, acc.providers, ep.endpoints || []))), () => undefined)
  return unlisten
}

/** For tests: forget what was fetched. */
export function resetLiveSettings(): void {
  fetchedAt = 0
  fetchedFor = ''
  generation++
  parts = {}
  setLiveSettings([])
}
