// Shared settings UI helpers (ModelPicker, ProfileChips, forProfiles, setProfileModel, profileLabel)
// decoupled from Settings.tsx so settings sub-pages have zero circular imports back to Settings.tsx.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ModelOptionsResult } from '@hermes/shared/gateway-contract.generated'
import { api, qs, refreshLogins } from '../api'
import { haptic } from '../bridge'
import { addCustom, customCandidate, useCustoms, withCustoms } from '../custommodels'
import { confirmDialog } from '../dialog'
import { errText, loadDefaultModel } from '../gateway'
import { useLang } from '../i18n'
import { recheckModel } from '../model-ready'
import { LOGIN_LIMIT_MS, cachedModels, liveOnce, refreshDue, refreshing, saveModels, slim, visibleModels, type ModelList } from '../modelcache'
import { onlySlugs } from '../providers'
import { openReport } from '../report-open'
import { getState, toast, useStore } from '../store'
import { LOAD_LIMIT_MS, timeLimit } from '../timelimit'
import { ModelLogo, ProviderLogo } from './BrandLogo'
import { Icon } from './icons'
import { ReasoningSlider } from './ReasoningSlider'
import { LoadError, Sheet } from './Shell'
import { Row, ToggleRow } from './ui'

export { Collapse, IconChip, Row, Section, SelectRow, Segmented, SliderRow, ToggleRow, type Option } from './ui'

/** Kept list usable on open: when narrowed to specific providers (`only`) or right after a connect (`refresh`), wait for Hermes if none of them is in the kept list yet. */
function keptFor(profile: string, only?: string[], refresh?: boolean): ModelList | null {
  const list = cachedModels(profile)
  if (!list) return null
  const auth = list.providers.filter(p => p.authenticated !== false)
  if (refresh && !auth.length) return null
  if (!only?.length) return list
  const want = new Set(only.map(s => s.toLowerCase()))
  return auth.some(p => want.has(p.slug.toLowerCase())) ? list : null
}

export const profileLabel = (p: { name: string; bot_title?: string; display_name?: string }) =>
  p.display_name || p.bot_title || p.name

/** Main model for one profile, via the same validated path as Desktop's Models page. */
export async function setProfileModel(profile: string, provider: string, model: string, effort = 'medium'): Promise<void> {
  const body = { scope: 'main', provider, model, profile }
  let r = await api<{ ok?: boolean; confirm_required?: boolean; confirm_message?: string }>('POST', '/api/model/set', body, { profile: false })
  if (r?.confirm_required) {
    if (!(await confirmDialog({ title: `Use ${model}?`, message: r.confirm_message || 'This model may cost more than your usual one.', confirmLabel: 'Use it' }))) throw new Error('Cancelled')
    r = await api('POST', '/api/model/set', { ...body, confirm_expensive_model: true }, { profile: false })
  }
  // The reasoning level new chats start with; a per-model override would beat it, so set that too.
  await api('PUT', `/api/config?${qs({ profile })}`, { config: { agent: { reasoning_effort: effort, reasoning_overrides: { [model]: effort } } } }, { profile: false })
  void loadDefaultModel() // the header on the empty home screen follows the default
  recheckModel() // the empty new-chat screen's "No model connected yet" and the Connect a model card follow it
}

/** Provider → model picker for a profile. `target` is shown in the title. */
/** `noEffort` hides the reasoning pills (a fallback model has no reasoning level of its own here). */
/** `allBots` (Settings → Models with several bots) adds the switch "Set one model for all bots" above the list. */
export function ModelPicker({
  profile,
  target,
  onPick,
  onClose,
  refresh,
  only,
  noEffort,
  allBots
}: {
  profile: string
  target: string
  onPick: (provider: string, model: string, effort: string) => Promise<void>
  onClose: () => void
  refresh?: boolean
  only?: string[]
  noEffort?: boolean
  allBots?: { on: boolean; onChange: (v: boolean) => void }
}) {
  const { t } = useLang()
  // The list shown last time, at once (Hermes takes seconds to build it on a phone); Hermes's answer replaces it.
  const [data, setData] = useState<ModelList | null>(() => keptFor(profile, only, refresh))
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [effort, setEffort] = useState('medium')
  const [updating, setUpdating] = useState(() => Boolean(refresh) || refreshing(profile))
  const [tries, setTries] = useState(0) // Try again / Refresh: load once more
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const forced = useRef(false)
  useEffect(() => {
    // `refresh` right after a new sign-in or key: Hermes's 1 h model-list cache doesn't know that provider yet.
    // Otherwise: cached catalog first (fast), then a live refresh only when due, already running, or asked for.
    let gone = false
    let live = false // a live list arrived: a later plain read (maybe staler) must not replace it
    setErr('')
    const load = (fresh: boolean) => api<ModelOptionsResult>('GET', `/api/model/options?${qs({ profile, ...(fresh ? { refresh: 'true' } : {}) })}`, undefined, { profile: false })
    if (!refresh) {
      const plain = load(false)
      plain
        .then(r => {
          if (gone || live) return
          const list = slim(r)
          saveModels(profile, list, false)
          setData(list)
          setErr('')
        })
        .catch(() => {})
      timeLimit(plain, LOAD_LIMIT_MS).catch(e => !gone && !live && setErr(errText(e)))
    }
    if (refresh || forced.current || refreshDue(profile) || refreshing(profile)) {
      forced.current = false
      setUpdating(true)
      const req = liveOnce(profile, () =>
        timeLimit(refreshLogins(profile), LOGIN_LIMIT_MS)
          .catch(() => null)
          .then(() => load(true))
      )
      req
        .then(list => {
          if (gone) return
          live = true
          setData(list)
          setErr('')
        })
        .catch(() => {})
        .finally(() => !gone && setUpdating(false))
      if (refresh) timeLimit(req, LOAD_LIMIT_MS).catch(e => !gone && !live && setErr(errText(e)))
    }
    return () => {
      gone = true
    }
  }, [profile, refresh, tries])
  const again = (live: boolean) => {
    haptic()
    forced.current = live
    setTries(n => n + 1)
  }
  const cur = (data?.provider || '').replace(/^custom:/, '')
  const customs = useCustoms()
  const connected = useMemo(
    () => withCustoms(onlySlugs((data?.providers || []).filter(p => p.authenticated !== false), only), customs).sort((a, b) => Number(b.slug === cur) - Number(a.slug === cur)),
    [data, only, customs, cur]
  )
  const providers = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return connected
      .map(p => ({ ...p, models: (p.models || []).filter(m => !needle || m.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle)) }))
      .filter(p => p.models.length)
  }, [connected, q])
  // A typed id no provider lists: offer it under every connected provider; remembered once picked.
  const typed = data ? customCandidate(q, connected) : null
  const pick = (slug: string, m: string, remember = false) => {
    haptic()
    setBusy(true)
    onPick(slug, m, effort)
      .then(() => (remember && addCustom(slug, m), onClose()))
      .catch(e => errText(e) !== 'Cancelled' && toast(errText(e), 'error', 6000))
      .finally(() => setBusy(false))
  }
  return (
    <Sheet title={t('modelPicker.titleTarget', { target })} onClose={onClose}>
      {!noEffort && (
        <ReasoningSlider
          value={effort}
          onChange={e => {
            setEffort(e)
          }}
        />
      )}
      {allBots && (
        <div className="picker-all">
          <ToggleRow title={t('settings.models.setAllBots')} sub={allBots.on ? t('settings.models.setAllBotsSub') : undefined} on={allBots.on} onChange={allBots.onChange} />
        </div>
      )}
      <div className="model-search-row">
        <input className="search" placeholder={t('modelPicker.searchPlaceholder')} value={q} onChange={e => setQ(e.target.value)} />
        <button
          type="button"
          className="model-refresh-btn"
          aria-label={t('modelPicker.refreshAria')}
          disabled={updating}
          onClick={() => again(true)}
        >
          {updating ? t('common.updating') : t('common.refresh')}
        </button>
      </div>
      <div className="sheet-scroll">
        {err && !data && <LoadError error={err} onRetry={() => again(Boolean(refresh))} />}
        {!data && !err && <div className="dim pad">{t('modelPicker.loading')}</div>}
        {data && !providers.length && !q && <div className="dim pad">{t('modelPicker.noProviders')}</div>}
        {providers.map(p => {
          const vis = visibleModels(p.models, {
            searching: Boolean(q.trim()),
            expanded: Boolean(expanded[p.slug]),
            currentModel: p.slug === cur ? data?.model : null
          })
          return (
            <div key={p.slug} className="picker-block">
              <div className="picker-group">
                <ProviderLogo provider={p.slug} providerName={p.name} size={13} />
                <span>{p.name}</span>
                {p.free_tier ? <span className="tag">{t('modelPicker.free')}</span> : null}
              </div>
              {vis.models.map(m => {
                const on = m === data?.model && p.slug === cur
                return (
                  <button
                    key={m}
                    className={`picker-opt${on ? ' on' : ''}`}
                    aria-pressed={on}
                    disabled={busy}
                    onClick={() => pick(p.slug, m)}
                  >
                    <ModelLogo model={m} provider={p.slug} providerName={p.name} size={18} />
                    <span className="set-text">
                      <span className="set-title">{m}</span>
                    </span>
                    <span className="picker-check">{on ? <Icon n="check" /> : null}</span>
                  </button>
                )
              })}
              {vis.truncated && (
                <button
                  type="button"
                  className="model-more-btn"
                  onClick={() => {
                    haptic()
                    setExpanded(prev => ({ ...prev, [p.slug]: true }))
                  }}
                >
                  {t('modelPicker.showAll', { count: vis.total })}
                </button>
              )}
            </div>
          )
        })}
        {typed && connected.length > 0 && (
          <div className="picker-block typed-group">
            <div className="picker-group">{t('modelPicker.useTyped', { typed })}</div>
            {connected.map(p => (
              <button key={p.slug} className="picker-opt" disabled={busy} aria-label={`Use ${typed} with ${p.name}`} onClick={() => pick(p.slug, typed, true)}>
                <ModelLogo model={typed} provider={p.slug} providerName={p.name} size={18} />
                <span className="set-text">
                  <span className="set-title">{typed}</span>
                  <span className="set-sub">{p.name}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {data && !q && providers.length > 0 && (
          <div className="dim small pad model-foot">
            {t('modelPicker.missingHint')}
          </div>
        )}
      </div>
    </Sheet>
  )
}

/** Horizontal profile chips; `all` adds an "All bots" chip (value "*"). Hidden with one bot: there is nothing to choose. */
export function ProfileChips({ value, onChange, all, label = 'Bot' }: { value: string; onChange: (v: string) => void; all?: boolean; label?: string }) {
  const profiles = useStore(s => s.profiles)
  const id = useId()
  if (profiles.length < 2) return null
  return (
    <div className="scope-bar" role="group" aria-labelledby={id}>
      <h3 className="set-heading" id={id}>{label}</h3>
      <div className="chips-row">
        {all && (
          <button className={`pill${value === '*' ? ' on' : ''}`} onClick={() => onChange('*')}>
            All bots
          </button>
        )}
        {profiles.map(p => (
          <button key={p.name} className={`pill${value === p.name ? ' on' : ''}`} onClick={() => onChange(p.name)}>
            {profileLabel(p)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Run `fn` for one profile or every profile ("*"), collecting failures into one toast. */
export async function forProfiles(target: string, fn: (profile: string) => Promise<unknown>): Promise<boolean> {
  const names = target === '*' ? getState().profiles.map(p => p.name) : [target]
  const failed: string[] = []
  for (const n of names) {
    try {
      await fn(n)
    } catch (e) {
      failed.push(`${n}: ${errText(e)}`)
    }
  }
  if (failed.length) toast(failed.join(' · '), 'error', 8000)
  return failed.length < names.length
}

/** Settings → About. */
export function ReportRow() {
  const { t } = useLang()
  return <Row icon="bug" tone="red" title={t('settings.about.reportProblem')} sub={t('settings.about.reportProblemSub')} chevron onClick={openReport} />
}
