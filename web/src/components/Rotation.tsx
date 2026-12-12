// Provider rotation: what Hermes does when a model or a key stops working.
//
// Two of Hermes's own mechanisms, read and written through the dashboard routes it has (no route of the app's own):
// - The fallback chain (`fallback_providers` in config.yaml): models Hermes switches to, in order, when the main one is
//   rate-limited, out of credit, refuses the key or is gone. Read with GET /api/config, written whole with PUT /api/config
//   (a list replaces the old one). Entries keep any routing keys the user wrote by hand (base_url, key_env, …).
// - The credential pool (auth.json): several keys or logins per provider, rotated by the strategy in
//   `credential_pool_strategies.<provider>`. Listed with GET /api/credentials/pool, keys added with POST and removed with
//   DELETE /api/credentials/pool/<provider>/<index>. Hermes only reports each entry's last status (ok, exhausted, dead)
//   and how often it was used: no cooldown end, and no route says which entry a running chat holds, so "In use" / "Next"
//   is worked out from the strategy the way Hermes picks.
import { useMemo, useState } from 'react'
import { api, qs } from '../api'
import { haptic } from '../bridge'
import { confirmDialog } from '../dialog'
import { errText } from '../gateway'
import { toast, useStore } from '../store'
import type { ProviderEntry } from '../providers'
import { ModelPicker } from './Settings'
import { loadPool, type PoolEntry } from './SignIn'
import { LoadError, Status, useLoader } from './Screens'
import { Row, Section, SelectRow } from './ui'
import { findAccountUsage, type ProviderUsageEntry } from '../provider-usage'
import { AccountUsageBars, AccountUsageList } from './ProviderUsage'
import { t as tr, useLang, type MessageKey } from '../i18n'

/** Hermes's SUPPORTED_POOL_STRATEGIES (agent/credential_pool.py); a missing or unknown value means fill_first. */
export const STRATEGIES: { value: string; label: string; sub: string; labelKey: MessageKey; subKey: MessageKey }[] = [
  { value: 'fill_first', label: 'In order', sub: 'Uses the first key until it is rate-limited or out of credit, then the next', labelKey: 'keyPool.strategy.fillFirst', subKey: 'keyPool.strategy.fillFirstSub' },
  { value: 'round_robin', label: 'Take turns', sub: 'Moves on to the next key after each use', labelKey: 'keyPool.strategy.roundRobin', subKey: 'keyPool.strategy.roundRobinSub' },
  { value: 'least_used', label: 'Least used', sub: 'Picks the key used least so far', labelKey: 'keyPool.strategy.leastUsed', subKey: 'keyPool.strategy.leastUsedSub' },
  { value: 'random', label: 'Random', sub: 'Picks a key at random each time', labelKey: 'keyPool.strategy.random', subKey: 'keyPool.strategy.randomSub' }
]

export interface FallbackEntry {
  provider: string
  model: string
  [k: string]: unknown
}

interface RotationConfig {
  model?: unknown
  fallback_providers?: unknown
  fallback_model?: unknown
  credential_pool_strategies?: Record<string, string> | null
}

/** Config list → entries, like Hermes's reader: only dicts with a provider and a model (it skips anything else). */
export function chainOf(raw: unknown): FallbackEntry[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : []
  const out: FallbackEntry[] = []
  for (const x of list) {
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      const r = x as Record<string, unknown>
      const provider = String(r.provider ?? '').trim()
      const model = String(r.model ?? '').trim()
      if (provider && model) out.push({ ...r, provider, model })
    }
  }
  return out
}

/** Effective fallback chain as Hermes reads it: `fallback_providers` first, then any deduplicated legacy `fallback_model` entries. */
export function effectiveChain(cfg: RotationConfig | null | undefined): FallbackEntry[] {
  const out = chainOf(cfg?.fallback_providers)
  for (const entry of chainOf(cfg?.fallback_model)) {
    if (!out.some(c => same(c, entry))) out.push(entry)
  }
  return out
}

/** True when the legacy `fallback_model` key still holds a value that needs clearing (`fallback_model: []`) on save. */
export function hasLegacyFallback(cfg: RotationConfig | null | undefined): boolean {
  const raw = cfg?.fallback_model
  if (raw == null || raw === '') return false
  if (Array.isArray(raw)) return raw.length > 0
  if (typeof raw === 'object') return Object.keys(raw as Record<string, unknown>).length > 0
  return true
}

export const strategyOf = (cfg: RotationConfig | null | undefined, provider: string) => {
  const s = String(cfg?.credential_pool_strategies?.[provider] || '').trim().toLowerCase()
  return STRATEGIES.some(x => x.value === s) ? s : 'fill_first'
}

const usable = (e: PoolEntry) => e.last_status !== 'exhausted' && e.last_status !== 'dead'

/** The entry Hermes would pick next, as its pool does: none for random (nobody can tell). */
export function nextUp(entries: PoolEntry[], strategy: string): PoolEntry | undefined {
  const ok = entries.filter(usable)
  if (!ok.length || strategy === 'random') return undefined
  if (strategy === 'least_used') return ok.reduce((a, b) => ((b.request_count || 0) < (a.request_count || 0) ? b : a))
  return [...ok].sort((a, b) => (a.priority || 0) - (b.priority || 0) || (a.index || 0) - (b.index || 0))[0]
}

/** Where an entry came from, in words. */
export function sourceText(e: PoolEntry): string {
  const s = e.source || ''
  if (s.startsWith('env:')) return tr('keyPool.sourceEnv', { env: s.slice(4) })
  if (s === 'manual') return tr('keyPool.sourceManual')
  if (s === 'claude_code') return tr('keyPool.sourceClaudeCode')
  if (s.startsWith('manual:') || e.auth_type === 'oauth') return tr('keyPool.sourceSignIn')
  if (s.startsWith('config:') || s.startsWith('custom')) return tr('keyPool.sourceConfig')
  return s || tr('keyPool.sourceKey')
}

/** Badge for one entry: its last status, or In use / Next. */
function Badge({ e, next, strategy }: { e: PoolEntry; next?: PoolEntry; strategy: string }) {
  const { t } = useLang()
  if (e.last_status === 'dead') return <span className="pool-badge dead">{t('usage.statusDead')}</span>
  if (e.last_status === 'exhausted') return <span className="pool-badge cooling">{t('usage.statusCooling')}</span>
  if (next && e.id === next.id) return <span className="pool-badge on">{strategy === 'fill_first' ? t('keyPool.inUse') : t('keyPool.next')}</span>
  return null
}

/** Every pool entry of these provider ids, with the provider each belongs to (removal needs it). */
const entriesFor = (pool: Record<string, PoolEntry[]>, slugs: string[]) =>
  slugs.flatMap(s => (pool[s] || []).map(e => ({ ...e, provider: s })))

/** All keys of a provider cooling down or dead: Hermes moves on to the next model in the chain. */
const cooling = (pool: Record<string, PoolEntry[]> | undefined, provider: string) => {
  const list = pool?.[provider] || []
  return list.length > 0 && !list.some(usable)
}

/**
 * Hermes removes by position, and positions move (Take turns reorders the pool on every use): find the entry's current
 * index by its id right before deleting, so a key that moved meanwhile is never mistaken for another.
 */
async function removeById(profile: string, e: PoolEntry & { provider: string }) {
  const now = (await loadPool(profile))[e.provider] || []
  const cur = e.id ? now.find(x => x.id === e.id) : now.find(x => x.index === e.index)
  if (!cur?.index) throw new Error(tr('keyPool.alreadyGone'))
  return api<{ hints?: string[] }>('DELETE', `/api/credentials/pool/${encodeURIComponent(e.provider)}/${cur.index}?${qs({ profile })}`, undefined, { profile: false })
}

const saveConfig = (profile: string, config: Record<string, unknown>) => api('PUT', `/api/config?${qs({ profile })}`, { config, profile }, { profile: false })

/**
 * Settings → Model providers: the fallback chain. The bot's main model first (not movable here: it is the default model),
 * then each fallback (tap to change in place, plus ↑ ↓ and ✕), and "Add a fallback model" (the model picker of every
 * connected provider). Legacy `fallback_model` entries are included in the chain and cleared (`fallback_model: []`) on save.
 * `version` changes when something on the page was connected or removed, so the cooling-down notes are re-read.
 */
export function FallbackSection({ profile, version = 0 }: { profile: string; version?: number }) {
  const { t } = useLang()
  // The chain needs only the config; the pool (for "Keys cooling down") loads on its own, so a slow pool never holds it.
  const { data, error, loading, reload, setData } = useLoader(() => api<RotationConfig>('GET', `/api/config?${qs({ profile })}`, undefined, { profile: false }), [profile, version])
  const pool = useLoader(() => loadPool(profile), [profile, version]).data
  const prof = useStore(s => s.profiles.find(p => p.name === profile))
  const [picking, setPicking] = useState<'add' | number | null>(null)
  const [busy, setBusy] = useState(false)
  const chain = useMemo(() => effectiveChain(data), [data])

  const write = (next: FallbackEntry[], ok?: string) => {
    if (!data) return Promise.resolve(false)
    const before = data
    // Hermes's PUT /api/config deep-merges dicts and ignores null over a dict, while a list replaces either a dict or a
    // list: writing `fallback_model: []` clears the legacy key cleanly so `fallback_providers` is the single source of truth.
    const patch: Record<string, unknown> = hasLegacyFallback(data) ? { fallback_providers: next, fallback_model: [] } : { fallback_providers: next }
    setData({ ...data, ...patch }) // at once; put back if Hermes refuses
    setBusy(true)
    return saveConfig(profile, patch)
      .then(() => {
        if (ok) toast(ok)
        return true
      })
      .catch(e => {
        setData(before)
        toast(t('common.couldNotSave', { msg: errText(e) }), 'error', 6000)
        return false
      })
      .finally(() => setBusy(false))
  }
  const move = (i: number, by: number) => {
    haptic()
    const next = [...chain]
    const [x] = next.splice(i, 1)
    next.splice(i + by, 0, x)
    void write(next)
  }
  const remove = (i: number) => {
    haptic()
    void write(
      chain.filter((_, j) => j !== i),
      t('fallback.removedToast', { model: chain[i].model })
    )
  }

  const status = (provider: string) => (cooling(pool ?? undefined, provider) ? <span className="pool-badge cooling">{t('fallback.keysCoolingDown')}</span> : null)
  const mainProvider = (prof?.provider || '').trim()
  const mainModel = (prof?.model || (typeof data?.model === 'string' ? data.model : '') || '').trim()
  return (
    <Section
      title={t('fallback.title')}
      footer={t('fallback.footer')}
    >
      {error ? (
        <LoadError error={error} onRetry={reload} /> // first, so a list from before a failed re-read can't be edited and saved
      ) : !data ? (
        <Status loading={loading} error="" empty emptyText="" />
      ) : (
        <>
          <Row
            title={
              <span className="chain-title">
                <span className="chain-n">1</span>
                {mainModel || t('fallback.noModelSet')}
              </span>
            }
            sub={
              <span className="key-line">
                {t('fallback.mainModel')}{mainProvider ? ` · ${mainProvider.replace(/^custom:/, '')}` : ''}
                {mainProvider ? status(mainProvider) : null}
              </span>
            }
          />
          {chain.map((c, i) => (
            <div key={`${c.provider}/${c.model}/${i}`} className="set-row static">
              <button
                className="set-text chain-pick"
                aria-label={t('fallback.changeAria', { model: c.model })}
                disabled={busy}
                onClick={() => {
                  haptic()
                  setPicking(i)
                }}
              >
                <span className="set-title">
                  <span className="chain-title">
                    <span className="chain-n">{i + 2}</span>
                    {c.model}
                  </span>
                </span>
                <span className="set-sub">
                  <span className="key-line">
                    {c.provider.replace(/^custom:/, '')}
                    {status(c.provider)}
                  </span>
                </span>
              </button>
              <span className="chain-ctl">
                <button className="icon-btn" aria-label={t('fallback.moveUpAria', { model: c.model })} disabled={busy || i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button className="icon-btn" aria-label={t('fallback.moveDownAria', { model: c.model })} disabled={busy || i === chain.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button className="icon-btn" aria-label={t('fallback.removeAria', { model: c.model })} disabled={busy} onClick={() => remove(i)}>
                  ✕
                </button>
              </span>
            </div>
          ))}
          {!chain.length && <div className="dim pad">{t('fallback.empty')}</div>}
          <Row icon="＋" tone="gold" title={t('fallback.addTitle')} sub={chain.length ? t('fallback.addSubAfter') : t('fallback.addSubAny')} chevron disabled={busy} onClick={() => setPicking('add')} />
        </>
      )}
      {picking !== null && (
        <ModelPicker
          profile={profile}
          target={t('fallback.pickerTarget')}
          noEffort
          onClose={() => setPicking(null)}
          onPick={async (provider, model) => {
            const e = { provider, model }
            const isMain = Boolean(mainModel && mainProvider) && normProvider(provider) === normProvider(mainProvider) && model.trim().toLowerCase() === mainModel.toLowerCase()
            if (typeof picking === 'number') {
              if (same(chain[picking], e)) return
              if (chain.some((c, j) => j !== picking && same(c, e)) || isMain) {
                toast(t('fallback.alreadyInList', { model }))
                return
              }
              const next = chain.map((c, j) => (j === picking ? e : c))
              if (!(await write(next, t('fallback.changedToast', { model })))) throw new Error('Cancelled')
              return
            }
            if (chain.some(c => same(c, e)) || isMain) {
              toast(t('fallback.alreadyInList', { model }))
              return
            }
            if (!(await write([...chain, e], t('fallback.addedToast', { model })))) throw new Error('Cancelled')
          }}
        />
      )}
    </Section>
  )
}

const normProvider = (p: string) => p.trim().toLowerCase().replace(/^custom:/, '')
const same = (a: FallbackEntry, b: FallbackEntry) => normProvider(a.provider) === normProvider(b.provider) && a.model.trim().toLowerCase() === b.model.trim().toLowerCase() && String(a.base_url || '').trim().replace(/\/+$/, '') === String(b.base_url || '').trim().replace(/\/+$/, '')

/**
 * Inside a provider's sheet: every key and login in its credential pool, with status and how often each was used, the
 * rotation strategy (with two or more), Remove per entry and "Add another key". Only for providers with an API key or
 * pool entries; own endpoints keep their one key.
 */
export function KeyPoolSection({
  entry: p,
  profile,
  onChanged,
  providerUsage
}: {
  entry: ProviderEntry
  profile: string
  onChanged: () => void
  providerUsage?: ProviderUsageEntry | null
}) {
  const { t } = useLang()
  const { data, error, reload, setData } = useLoader(
    async () => {
      const [pool, cfg] = await Promise.all([loadPool(profile), api<RotationConfig>('GET', `/api/config?${qs({ profile })}`, undefined, { profile: false }).catch(() => null)])
      return { pool, cfg }
    },
    [profile, p.key?.set, p.key?.preview] // saving or replacing the main key in this sheet changes the pool
  )
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const slugs = p.endpoint ? [] : p.slugs.length ? p.slugs : [p.id]
  const list = data ? entriesFor(data.pool, slugs) : []
  // The pool keys belong to the provider id itself (OPENROUTER_API_KEY → openrouter): new keys and the strategy go there.
  const strategy = strategyOf(data?.cfg, p.id)
  const own = list.filter(e => e.provider === p.id) // the strategy only rotates these (not a grouped sign-in's pool)
  const next = nextUp(own, strategy)
  // Hermes deliberately keeps a raw Copilot token out of the pool (it gets 400s): no extra keys there.
  const canAdd = Boolean(p.key) && p.id !== 'copilot'
  const fallbackAccounts = data && list.length <= 1 && providerUsage?.accounts && providerUsage.accounts.length > 1 ? providerUsage.accounts : null
  if (p.endpoint || (!p.key && !list.length && !fallbackAccounts)) return null

  const done = (what: Promise<unknown>, ok: string | ((r: unknown) => string)) => {
    setBusy(true)
    return what
      .then(r => {
        toast(typeof ok === 'string' ? ok : ok(r))
        reload()
        onChanged()
        return true
      })
      .catch(e => {
        toast(errText(e), 'error', 6000)
        return false
      })
      .finally(() => setBusy(false))
  }
  const add = () => {
    haptic()
    void done(api('POST', `/api/credentials/pool?${qs({ profile })}`, { provider: p.id, api_key: key.trim() }, { profile: false }), t('keyPool.keyAdded', { name: p.name })).then(ok => ok && setKey(''))
  }
  const remove = (e: PoolEntry & { provider: string }) =>
    void confirmDialog({
      title: t('keyPool.removeTitle', { label: e.label || t('keyPool.thisKey') }),
      message: e.source?.startsWith('env:') ? t('keyPool.removeEnvMsg', { env: e.source.slice(4) }) : t('keyPool.removeMsg'),
      confirmLabel: t('common.remove'),
      danger: true
    }).then(
      ok =>
        ok &&
        done(removeById(profile, e), r => {
          const hint = (r as { hints?: string[] } | null)?.hints?.[0]
          const base = t('keyPool.keyRemoved', { label: e.label || t('keyPool.sourceKey') })
          return hint ? `${base}. ${hint}` : base
        })
    )
  const pickStrategy = (s: string) => {
    if (!data) return
    haptic()
    const before = data
    setData({ ...data, cfg: { ...(data.cfg || {}), credential_pool_strategies: { ...(data.cfg?.credential_pool_strategies || {}), [p.id]: s } } })
    saveConfig(profile, { credential_pool_strategies: { [p.id]: s } }).catch(e => {
      setData(before)
      toast(t('common.couldNotSave', { msg: errText(e) }), 'error', 6000)
    })
  }

  return (
    <Section
      title={t('keyPool.title', { count: list.length })}
      footer={t('keyPool.footer')}
    >
      {error && <LoadError error={error} onRetry={reload} />}
      {list.map(e => {
        const acctUsage = list.length > 1 ? findAccountUsage(providerUsage, e) : null
        return (
          <Row
            key={`${e.provider}/${e.id || e.index}`}
            title={
              <span className="key-line">
                <span>{e.label || t('keyPool.keyN', { n: e.index ?? '' })}</span>
                <Badge e={e} next={e.provider === p.id ? next : undefined} strategy={strategy} />
              </span>
            }
            sub={
              <>
                {e.token_preview && <span className="mono small">{e.token_preview} · </span>}
                {sourceText(e)} · {e.request_count === 1 ? t('keyPool.useOne') : t('keyPool.useMany', { count: e.request_count || 0 })}
                {acctUsage && <AccountUsageBars account={acctUsage} />}
              </>
            }
            trailing={
              e.index ? (
                <button className="btn" disabled={busy} onClick={() => remove(e)}>
                  {t('common.remove')}
                </button>
              ) : undefined
            }
          />
        )
      })}
      {fallbackAccounts && <AccountUsageList accounts={fallbackAccounts} />}
      {own.length > 1 && (
        <SelectRow
          title={t('keyPool.whichKey')}
          options={STRATEGIES.map(s => ({ value: s.value, label: t(s.labelKey), sub: t(s.subKey) }))}
          value={strategy}
          onChange={pickStrategy}
        />
      )}
      {canAdd && (
        <div className="provider-key">
          <input className="mono" type="password" autoComplete="off" value={key} onChange={ev => setKey(ev.target.value)} placeholder={t('keyPool.addAnotherPlaceholder')} aria-label={t('keyPool.addAnotherAria', { name: p.name })} />
          <button className="btn" disabled={busy || !key.trim() || !data} onClick={add}>
            {t('composer.add')}
          </button>
        </div>
      )}
    </Section>
  )
}
