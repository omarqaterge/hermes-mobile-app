// Settings: default model per bot (or all), API keys, and every Hermes config option — the phone
// twin of Desktop's Models / Keys / Config pages. All writes go through the dashboard REST API,
// scoped with ?profile=, so Hermes validates and stores them exactly as Desktop would.
import { savedTheme, setTheme, type Theme } from '../theme'
import { LANG_OPTIONS, langNativeName, resolveLang, setLang, useLang, type LangChoice } from '../i18n'
import { scheduleSettingsMirror } from '../settings-sync'
import { autoReadOn, loadVoices, saveTtsConfig, setAutoRead, testVoice, ttsAvailable, ttsConfig, useVoice, type TtsConfig } from '../voice'
import { confirmDialog } from '../dialog'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ModelOptionsResult } from '@hermes/shared/gateway-contract.generated'
import { api, qs, refreshLogins } from '../api'
import { REASONING_EFFORT_VALUES } from '@hermes/shared/reasoning-effort'
import { errText, loadDefaultModel, loadProfiles, reconnectNow } from '../gateway'
import { getState, setState, toast, useStore } from '../store'
import { appVersion, haptic, openExternal, openRemoteDebugging, phoneDataAllowMore, phoneDataForget, phoneDataLost, phoneDataOpenSettings, phoneDataOverflowed, phoneDataSet, phoneDataState, turnOffRemoteDebugging, type PhoneDataState } from '../bridge'
import { remoteDebugRow, useRemoteDebug } from '../remotedebug'
import { useBootSummary } from '../boot'
import { checkForUpdate, isNewer, startUpdate, useUpdate } from '../update'
import { WhatsNewSections } from './WhatsNew'
import { checkHermes, compat, useHermesBuild } from '../hermes-update'
import { LoadError, ScreenShell, Sheet, Status, useLoader } from './Screens'
import { useBackHandler } from '../backstack'
import { getLiveBargeIn, getLivePause, setLiveBargeIn, setLivePause } from '../live'
import { lockAssist, lockAssistAvailable, setLockAssist } from '../lockview'
import { Collapse, Row, Section, SelectRow, Segmented, SliderRow, ToggleRow, type Option } from './ui'
import { DefaultAccessRow } from './AutoAccess'
import { searchSettings, type SettingsEntry } from '../settings-search'
import { findSettingsTarget, flashElement } from '../flash'
import { approvalLockAvailable, approvalLockState, confirmAlways, setApprovalLock } from '../approval-lock'
import { SttSettings } from './SttSettings'
import { chosenSttName, loadSttModels, sttAvailable, useSttModels } from '../stt'
import { BackupSection } from './Backup'
import { UninstallSection } from './Uninstall'
import { ProviderList } from './Providers'
import { FallbackSection } from './Rotation'
import { HermesSettingsPage } from './HermesSettings'
import { ConnectorsPage } from './Connectors'
import { StatsRow } from './StatsCard'
import { ReportRow } from './Report'
import { DiagRows } from './DiagRows'
import { pluginRow, runPluginUpdate, usePluginState } from '../plugin-sync'
import { onlySlugs } from '../providers'
import { addCustom, customCandidate, useCustoms, withCustoms } from '../custommodels'
import { LOAD_LIMIT_MS, timeLimit } from '../timelimit'
import { LOGIN_LIMIT_MS, cachedModels, liveOnce, modelsChanged, refreshDue, refreshing, saveModels, slim, visibleModels, type ModelList } from '../modelcache'

// ── shared ───────────────────────────────────────────────────

/** Permissions → "Confirm approvals with fingerprint" (approval-lock.ts); only inside the Android shell. */
function ApprovalLockRow() {
  const { t } = useLang()
  const [st, setSt] = useState(approvalLockState)
  if (!approvalLockAvailable()) return null
  const sub = !st.secure
    ? t('settings.permissions.approvalLockNoLock')
    : t('settings.permissions.approvalLockSub')
  return (
    <ToggleRow
      icon="🔐"
      tone="green"
      title={t('settings.permissions.approvalLock')}
      sub={sub}
      on={st.on}
      onChange={v => void setApprovalLock(v).then(done => done && setSt(approvalLockState()))}
    />
  )
}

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

/** «redacted:sk-o…f800» → sk-o…f800 */
const redacted = (v?: string | null) => (v || '').replace(/^«redacted:(.*)»$/, '$1')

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
}

/** Provider → model picker for a profile. `target` is shown in the title. */
/** `noEffort` hides the reasoning pills (a fallback model has no reasoning level of its own here). */
export function ModelPicker({ profile, target, onPick, onClose, refresh, only, noEffort }: { profile: string; target: string; onPick: (provider: string, model: string, effort: string) => Promise<void>; onClose: () => void; refresh?: boolean; only?: string[]; noEffort?: boolean }) {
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
        <div className="effort-row">
          {REASONING_EFFORT_VALUES.map(e => (
            <button key={e} className={`pill${e === effort ? ' on' : ''}`} onClick={() => { haptic(); setEffort(e) }}>
              {e}
            </button>
          ))}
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
                {p.name}
                {p.free_tier ? <span className="tag">{t('modelPicker.free')}</span> : null}
              </div>
              {vis.models.map(m => {
                const on = m === data?.model && p.slug === cur
                return (
                  <button
                    key={m}
                    className={`picker-opt${on ? ' on' : ''}`}
                    disabled={busy}
                    onClick={() => pick(p.slug, m)}
                  >
                    <span className="set-text">
                      <span className="set-title">{m}</span>
                    </span>
                    <span className="picker-check">{on ? '✓' : ''}</span>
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

/** Horizontal profile chips; `all` adds an "All bots" chip (value "*"). */
export function ProfileChips({ value, onChange, all, label = 'Bot' }: { value: string; onChange: (v: string) => void; all?: boolean; label?: string }) {
  const profiles = useStore(s => s.profiles)
  return (
    <div className="scope-bar">
      <h3 className="set-heading">{label}</h3>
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

// ── Models ───────────────────────────────────────────────────

function ModelsTab() {
  const profiles = useStore(s => s.profiles)
  const [pick, setPick] = useState<string | null>(null) // profile name or "*"
  const target = pick === '*' ? 'all bots' : profileLabel(profiles.find(p => p.name === pick) || { name: pick || '' })
  return (
    <>
      <Section footer="The model each bot starts new chats with. Change the model of a single chat from the chip in its header.">
        <Row icon="✨" tone="gold" title="Set one model for all bots" chevron onClick={() => setPick('*')} />
      </Section>
      <Section title="Bots">
        {profiles.map(p => (
          <Row
            key={p.name}
            icon={profileLabel(p).slice(0, 1).toUpperCase()}
            tone="gold"
            title={profileLabel(p)}
            sub={`${p.model || 'no model set'}${p.provider ? ` · ${p.provider.replace(/^custom:/, '')}` : ''}`}
            chevron
            onClick={() => setPick(p.name)}
          />
        ))}
      </Section>
      {pick && (
        <ModelPicker
          profile={pick === '*' ? getState().profile : pick}
          target={target}
          onClose={() => setPick(null)}
          onPick={async (provider, model, effort) => {
            const ok = await forProfiles(pick, n => setProfileModel(n, provider, model, effort))
            await loadProfiles()
            if (ok) toast(`${model} → ${target}`)
          }}
        />
      )}
    </>
  )
}

// ── Keys ─────────────────────────────────────────────────────

interface EnvRow {
  is_set: boolean
  redacted_value?: string | null
  description?: string
  url?: string | null
  category?: string
  is_password?: boolean
  advanced?: boolean
  channel_managed?: boolean
  provider_label?: string
  custom?: boolean
}

/** This app is the only front end: hide everything that configures other chat platforms / the messaging gateway. */
const MESSAGING_CATS = new Set(['messaging', 'slack', 'discord', 'mattermost', 'matrix', 'gateway', 'bot_desktop'])
const isMessagingField = (key: string, category?: string) =>
  MESSAGING_CATS.has(category || '') || /^display\.platforms\./.test(key) || /^agent\.gateway_/.test(key) || /^(telegram|whatsapp|signal|email)\./.test(key)

const CAT_LABEL: Record<string, string> = { provider: 'Model providers', tool: 'Tools', messaging: 'Messaging', setting: 'Settings', custom: 'Custom keys' }

function KeysTab({ scope, setScope }: { scope: string; setScope: (s: string) => void }) {
  const { data, error, loading, reload } = useLoader(() => api<Record<string, EnvRow>>('GET', `/api/env?${qs({ profile: scope })}`, undefined, { profile: false }), [scope])
  const [q, setQ] = useState('')
  const [onlySet, setOnlySet] = useState(true)
  const [edit, setEdit] = useState<{ key: string; row?: EnvRow } | null>(null)

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const rows = Object.entries(data || {}).filter(
      ([k, r]) =>
        !r.channel_managed &&
        r.category !== 'messaging' &&
        !/^(TELEGRAM|DISCORD|SLACK|WHATSAPP|SIGNAL|MATRIX|MATTERMOST)_/.test(k) &&
        (!onlySet || r.is_set || needle) &&
        (!needle || k.toLowerCase().includes(needle) || (r.description || '').toLowerCase().includes(needle) || (r.provider_label || '').toLowerCase().includes(needle))
    )
    const by = new Map<string, [string, EnvRow][]>()
    for (const [k, r] of rows) {
      const cat = CAT_LABEL[r.category || ''] || r.category || 'Other'
      by.set(cat, [...(by.get(cat) || []), [k, r]])
    }
    return [...by.entries()].sort(([a], [b]) => (a === 'Model providers' ? -1 : b === 'Model providers' ? 1 : a.localeCompare(b)))
  }, [data, q, onlySet])

  return (
    <>
      <ProfileChips value={scope} onChange={setScope} label="Keys for" />
      <label className="set-search">
        <span aria-hidden="true">🔍</span>
        <input placeholder="Search keys (e.g. openai, tavily)" value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <Section>
        <ToggleRow icon="●" tone="green" title="Only keys that are set" sub="Turn off to see every key Hermux supports" on={onlySet} onChange={setOnlySet} />
        <Row icon="＋" tone="gold" title="Add a custom key" chevron onClick={() => setEdit({ key: '' })} />
      </Section>
      <Status loading={loading} error={error} empty={!groups.length} emptyText={onlySet ? 'No keys set. Turn off “Only keys that are set” to see every key Hermux supports.' : 'No matches'} onRetry={reload} />
      {groups.map(([cat, rows]) => (
        <Section key={cat} title={`${cat} · ${rows.length}`}>
          {rows.map(([k, r]) => (
            <Row
              key={k}
              title={
                <span className="key-line">
                  <span className={r.is_set ? 'dot-set' : 'dot-unset'} />
                  <span className="key-name">{k}</span>
                </span>
              }
              sub={`${r.provider_label ? `${r.provider_label} · ` : ''}${r.is_set ? redacted(r.redacted_value) || 'set' : r.description || 'not set'}`}
              chevron
              onClick={() => setEdit({ key: k, row: r })}
            />
          ))}
        </Section>
      ))}
      {edit && <KeySheet scope={scope} keyName={edit.key} row={edit.row} onClose={() => setEdit(null)} onSaved={reload} />}
    </>
  )
}

function KeySheet({ scope, keyName, row, onClose, onSaved }: { scope: string; keyName: string; row?: EnvRow; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(keyName)
  const [value, setValue] = useState('')
  const key = name.trim().toUpperCase()
  const sharedProvider = row?.category === 'provider' || key.startsWith('CUSTOM_ENDPOINT_')
  const [all, setAll] = useState(sharedProvider)
  const [shown, setShown] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const effectiveAll = sharedProvider || all
  const target = effectiveAll ? '*' : scope

  const run = async (what: 'save' | 'remove') => {
    setBusy(true)
    haptic()
    const ok = await forProfiles(target, p =>
      what === 'save'
        ? api('PUT', `/api/env?${qs({ profile: p })}`, { key, value: value.trim() }, { profile: false })
        : api('DELETE', `/api/env?${qs({ profile: p })}`, { key }, { profile: false }).catch(e => {
            if (!/not found/i.test(errText(e))) throw e // already absent there
          })
    )
    setBusy(false)
    if (ok) {
      modelsChanged() // a provider key: the chat's model picker fetches its live list again
      toast(what === 'save' ? `${key} saved${effectiveAll ? ' for all bots' : ''}` : `${key} removed${effectiveAll ? ' from all bots' : ''}`)
      onSaved()
      onClose()
    }
  }

  return (
    <Sheet title={keyName || 'Add a key'} onClose={onClose}>
      <div className="sheet-scroll">
        {row?.description && <div className="dim small">{row.description}</div>}
        {row?.url && (
          <a className="small" href={row.url} onClick={e => { e.preventDefault(); haptic(); openExternal(row.url!) }}>
            Get a key ↗
          </a>
        )}
        {!keyName && (
          <>
            <div className="notice">
              For a model provider, connect it under Settings → Model providers instead (or “Add an OpenAI-compatible endpoint” there if it isn’t listed): a
              key added here doesn’t put any models in the model menu.
            </div>
            <label className="field">
              <span>Name</span>
              <input className="mono" value={name} onChange={e => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))} placeholder="MY_API_KEY" autoCapitalize="characters" />
            </label>
          </>
        )}
        {row?.is_set && (
          <div className="kv">
            <div>Current</div>
            <div className="mono small">{shown ?? (redacted(row.redacted_value) || 'set')}</div>
          </div>
        )}
        <label className="field">
          <span>{row?.is_set ? 'Replace with' : 'Value'}</span>
          <input
            className="mono"
            type={row?.is_password === false ? 'text' : 'password'}
            autoComplete="off"
            value={value}
            onChange={e => setValue(e.target.value)}
            placeholder="Paste here"
          />
        </label>
        {sharedProvider ? (
          <div className="dim small pad">Model provider keys are shared with every bot on this phone. New chats pick it up.</div>
        ) : (
          <Section footer={`Saved to ${all ? 'every profile’s' : `${scope}’s`} .env on the phone. New chats pick it up.`}>
            <ToggleRow title="Apply to all bots" on={all} onChange={setAll} />
          </Section>
        )}
      </div>
      <div className="sheet-actions">
        {row?.is_set && (
          <button className="btn danger" disabled={busy} onClick={() => void confirmDialog({ title: `Remove ${key}?`, message: effectiveAll ? 'It is removed from all bots.' : 'The saved value is deleted.', confirmLabel: 'Remove', danger: true }).then(ok => { if (ok) void run('remove') })}>
            Remove
          </button>
        )}
        {row?.is_set && shown == null && (
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              api<{ value: string }>('POST', `/api/env/reveal?${qs({ profile: scope })}`, { key }, { profile: false })
                .then(r => setShown(r.value))
                .catch(e => toast(errText(e), 'error'))
            }
          >
            Show
          </button>
        )}
        <button className="btn primary" disabled={busy || !key || !value.trim()} onClick={() => void run('save')}>
          Save
        </button>
      </div>
    </Sheet>
  )
}

// ── Config (schema-driven, every option Hermes has) ──────────

interface Field {
  type: 'string' | 'number' | 'boolean' | 'list' | 'select'
  description?: string
  category?: string
  options?: string[]
}
interface Schema {
  fields: Record<string, Field>
  category_order: string[]
}

let schemaCache: Schema | null = null

function getPath(obj: unknown, path: string): unknown {
  if (obj && typeof obj === 'object' && path in (obj as Record<string, unknown>)) return (obj as Record<string, unknown>)[path]
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj)
}

function nest(path: string, value: unknown): Record<string, unknown> {
  return path
    .split('.')
    .reverse()
    .reduce<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>
}

const titleCase = (s: string) => s.replace(/[_-]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

function show(v: unknown): string {
  if (v == null || v === '') return '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function ConfigTab({ scope, setScope }: { scope: string; setScope: (s: string) => void }) {
  const { data, error, loading, reload, setData } = useLoader(async () => {
    schemaCache ??= await api<Schema>('GET', '/api/config/schema', undefined, { profile: false })
    const config = await api<Record<string, unknown>>('GET', `/api/config?${qs({ profile: scope })}`, undefined, { profile: false })
    return { schema: schemaCache, config }
  }, [scope])
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<string | null>(null)

  const cats = useMemo(() => {
    if (!data) return []
    const by = new Map<string, [string, Field][]>()
    for (const [k, f] of Object.entries(data.schema.fields)) {
      if (isMessagingField(k, f.category)) continue
      const c = f.category || 'other'
      by.set(c, [...(by.get(c) || []), [k, f]])
    }
    const order = data.schema.category_order
    return [...by.entries()].sort(([a], [b]) => {
      const ia = order.indexOf(a)
      const ib = order.indexOf(b)
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
    })
  }, [data])

  const needle = q.trim().toLowerCase()
  const hits = useMemo(
    () =>
      needle && data
        ? Object.entries(data.schema.fields)
            .filter(([k, f]) => !isMessagingField(k, f.category) && (k.toLowerCase().includes(needle) || (f.description || '').toLowerCase().includes(needle)))
            .slice(0, 80)
        : [],
    [needle, data]
  )

  const save = async (key: string, value: unknown, all: boolean) => {
    haptic()
    const ok = await forProfiles(all ? '*' : scope, p => api('PUT', `/api/config?${qs({ profile: p })}`, { config: nest(key, value) }, { profile: false }))
    if (ok) {
      toast(`Saved${all ? ' for all bots' : ''}`)
      reload()
      if (key === 'model' || key.startsWith('model.')) void loadProfiles()
      if (key.startsWith('agent.reasoning') || key === 'model' || key.startsWith('model.')) void loadDefaultModel()
    }
    return ok
  }

  const row = ([k, f]: [string, Field]) => {
    const v = getPath(data?.config, k)
    if (f.type === 'boolean')
      return (
        <ToggleRow
          key={k}
          title={<span className="key-name">{k}</span>}
          sub={f.description}
          on={Boolean(v)}
          onChange={next => {
            // Optimistic flip; reload corrects it if the save failed.
            setData(d => (d ? { ...d, config: { ...d.config, ...deepSet(d.config, k, next) } } : d))
            void save(k, next, false)
          }}
        />
      )
    return <Row key={k} title={<span className="key-name">{k}</span>} sub={f.description} value={show(v)} chevron onClick={() => setEdit(k)} />
  }

  return (
    <>
      <ProfileChips value={scope} onChange={setScope} label="Settings for" />
      <label className="set-search">
        <span aria-hidden="true">🔍</span>
        <input placeholder={`Search ${data ? Object.entries(data.schema.fields).filter(([k, f]) => !isMessagingField(k, f.category)).length : ''} settings`} value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <Status loading={loading} error={error} empty={!data} emptyText="" onRetry={reload} />
      {needle ? (
        <Section title="Results">{hits.length ? hits.map(row) : <div className="dim pad">No matches</div>}</Section>
      ) : (
        cats.map(([c, fields]) => (
          <Section key={c}>
            <Row title={titleCase(c)} value={<span className="set-count">{fields.length}</span>} trailing={<span className="set-chev">{open === c ? '⌄' : '›'}</span>} onClick={() => setOpen(open === c ? null : c)} />
            {open === c && fields.map(row)}
          </Section>
        ))
      )}
      {edit && data && (
        <ConfigSheet
          k={edit}
          field={data.schema.fields[edit]}
          value={getPath(data.config, edit)}
          scope={scope}
          onClose={() => setEdit(null)}
          onSave={(v, all) => save(edit, v, all)}
        />
      )}
    </>
  )
}

function deepSet(obj: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  if (path in obj) return { [path]: value }
  const [head, ...rest] = path.split('.')
  if (!rest.length) return { [head]: value }
  const child = (obj[head] && typeof obj[head] === 'object' ? obj[head] : {}) as Record<string, unknown>
  return { [head]: { ...child, ...deepSet(child, rest.join('.'), value) } }
}

function ConfigSheet({ k, field, value, scope, onClose, onSave }: { k: string; field: Field; value: unknown; scope: string; onClose: () => void; onSave: (v: unknown, all: boolean) => Promise<boolean> }) {
  const isJson = field.type === 'list' || (value != null && typeof value === 'object')
  const [text, setText] = useState(value == null ? '' : isJson ? JSON.stringify(value, null, 2) : String(value))
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const parse = (): unknown => {
    if (field.type === 'number') {
      const n = Number(text)
      if (text.trim() === '' || !Number.isFinite(n)) throw new Error('Enter a number')
      return n
    }
    if (isJson) {
      if (!text.trim()) return []
      try {
        return JSON.parse(text)
      } catch {
        // Convenience: one item per line for simple string lists.
        return text
          .split('\n')
          .map(s => s.trim())
          .filter(Boolean)
      }
    }
    return text
  }
  return (
    <Sheet title={k} onClose={onClose}>
      <div className="sheet-scroll">
        {field.description && <div className="dim small">{field.description}</div>}
        {field.type === 'select' ? (
          <div className="picker-list inline">
            {(field.options || []).map(o => (
              <button key={o} className={`picker-opt${o === text ? ' on' : ''}`} onClick={() => setText(o)}>
                <span className="set-text">
                  <span className="set-title">{o || '(default)'}</span>
                </span>
                <span className="picker-check">{o === text ? '✓' : ''}</span>
              </button>
            ))}
          </div>
        ) : isJson ? (
          <textarea className="sheet-input mono" rows={8} value={text} onChange={e => setText(e.target.value)} placeholder="JSON, or one item per line" />
        ) : (
          <input className="sheet-input mono" inputMode={field.type === 'number' ? 'decimal' : undefined} value={text} onChange={e => setText(e.target.value)} />
        )}
        <Section footer={`Saving to ${all ? 'every profile' : scope}. New chats use it.`}>
          <ToggleRow title="Apply to all bots" on={all} onChange={setAll} />
        </Section>
      </div>
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={() => {
            let v: unknown
            try {
              v = parse()
            } catch (e) {
              toast(errText(e), 'error')
              return
            }
            setBusy(true)
            void onSave(v, all).then(ok => (ok ? onClose() : setBusy(false)))
          }}
        >
          Save
        </button>
      </div>
    </Sheet>
  )
}

// ── App ──────────────────────────────────────────────────────

/** Read-aloud voice: engine, voice, speed and pitch (Android TextToSpeech). */
function VoiceSettings({ openStt }: { openStt: () => void }) {
  const catalog = useVoice(v => v.catalog)
  const [cfg, setCfg] = useState<TtsConfig>(ttsConfig)
  const [autoRead, setAutoReadState] = useState(autoReadOn)
  useEffect(() => {
    if (ttsAvailable()) loadVoices()
  }, [])
  // Every hook above this early return (React calls them in the same order on each render).
  const [livePause, setLivePauseState] = useState(getLivePause)
  const [bargeIn, setBargeInState] = useState(getLiveBargeIn)
  const stt = useSttModels()
  useEffect(() => {
    if (sttAvailable()) loadSttModels()
  }, [])
  if (!ttsAvailable()) return <Section footer="Voice options are available in the Android app."><Row title="Voice" value="Not available here" /></Section>

  const update = (patch: Partial<TtsConfig>, reload = false) => {
    const next = { ...cfg, ...patch }
    setCfg(next)
    saveTtsConfig(next)
    if (reload) loadVoices()
  }
  const engine = cfg.engine || catalog?.engine || ''
  const voices = catalog?.voices ?? []
  // Group by language (the phone's own language first). Google names look like "nl-nl-x-bmh-local":
  // show them as "Voice 1 · on-device" / "online" instead, and hide the "-language" placeholders.
  const real = voices.filter(v => !/-language$/i.test(v.name))
  const mine = (navigator.language || 'en').slice(0, 2).toLowerCase()
  const byLang = new Map<string, typeof voices>()
  for (const v of real) byLang.set(v.label, [...(byLang.get(v.label) ?? []), v])
  const langs = [...byLang.keys()].sort((a, b) => {
    const am = byLang.get(a)![0].locale.toLowerCase().startsWith(mine) ? 0 : 1
    const bm = byLang.get(b)![0].locale.toLowerCase().startsWith(mine) ? 0 : 1
    return am - bm || a.localeCompare(b)
  })
  const label = (list: typeof voices, v: (typeof voices)[number]) => {
    const m = v.name.match(/-x-([a-z0-9]+)-(local|network)$/i)
    if (!m) {
      // Other engines (e.g. ElevenReader) name voices with opaque ids like "elevenlabs:iUqvz…": show the tail only.
      const id = v.name.includes(':') ? v.name.split(':').pop() || v.name : v.name
      const brand = v.name.includes(':') ? v.name.split(':')[0].replace(/[-_]/g, ' ') : ''
      const nice = brand.toLowerCase() === 'elevenlabs' ? 'ElevenLabs' : `${brand.charAt(0).toUpperCase()}${brand.slice(1)}`
      const pretty = brand ? `${nice} voice · …${id.slice(-5)}` : v.name.replace(/[-_]/g, ' ')
      return pretty + (v.online ? ' · online' : '')
    }
    const ids = [...new Set(list.map(x => x.name.match(/-x-([a-z0-9]+)-/i)?.[1]))].sort()
    return `Voice ${ids.indexOf(m[1]) + 1} · ${m[2].toLowerCase() === 'local' ? 'on-device' : 'online'}`
  }

  const engineOptions: Option[] = (catalog?.engines ?? []).map(e => ({ value: e.name, label: e.label }))
  const voiceOptions: Option[] = [
    { value: '', label: 'Default for my language' },
    ...langs.flatMap(lang => byLang.get(lang)!.map(v => ({ value: v.name, label: label(byLang.get(lang)!, v), group: lang })))
  ]
  const engineLabel = catalog?.engines.find(e => e.name === engine)?.label || 'this engine'
  const opener = (window.HermesAndroid as unknown as { openTtsEngineApp?: (p: string) => void } | undefined)?.openTtsEngineApp
  return (
    <>
      <Section title="Read aloud">
        <ToggleRow icon="🔊" tone="gold" title="Read every reply aloud" sub="In all chats. Turn it on for a single chat from its ⋮ menu." on={autoRead} onChange={v => { setAutoReadState(v); setAutoRead(v) }} />
      </Section>
      <Section
        title="Voice"
        footer={
          engine && engine !== 'com.google.android.tts'
            ? real.length <= 1
              ? `${engineLabel} only offers Android the one voice selected inside its own app, so other voices can’t be listed here. Pick the voice there and it is used here.`
              : `Voices come from ${engineLabel}.`
            : undefined
        }
      >
        <SelectRow icon="🗣" tone="teal" title="Speech engine" options={engineOptions} value={engine} placeholder="Phone default" onChange={v => update({ engine: v, voice: '' }, true)} />
        <SelectRow icon="🎙" tone="purple" title="Voice" options={voiceOptions} value={cfg.voice} placeholder="Default for my language" onChange={v => update({ voice: v })} />
        {engine && engine !== 'com.google.android.tts' && opener && <Row icon="↗" tone="blue" title={`Open ${engineLabel} to change its voice`} chevron onClick={() => opener(engine)} />}
      </Section>
      <Section title="Sound">
        <SliderRow icon="⏩" tone="blue" title="Speed" value={cfg.rate} min={0.5} max={2} step={0.05} format={v => `${v.toFixed(2)}×`} onChange={v => update({ rate: v })} />
        <SliderRow icon="🎚" tone="green" title="Pitch" value={cfg.pitch} min={0.5} max={2} step={0.05} format={v => v.toFixed(2)} onChange={v => update({ pitch: v })} />
      </Section>
      {sttAvailable() && (
        <Section title="Dictation" footer="Speech-to-text for the microphone button and Live mode: the phone’s own, or a model that runs on this phone, offline.">
          <Row icon="🎤" tone="teal" title="Speech recognition" value={chosenSttName(stt)} chevron onClick={openStt} />
        </Section>
      )}
      <Section title="Live mode" footer="How long you stay silent before Live mode sends what you said. Interrupt by talking keeps the microphone on while Hermux speaks and stops it when you say something; turn it off if your surroundings cut Hermux off by mistake.">
        <SliderRow icon="⏱" tone="purple" title="Pause before sending" value={livePause} min={0.5} max={6} step={0.5} format={v => `${v.toFixed(1)} s`} onChange={v => { setLivePauseState(v); setLivePause(v) }} />
        <ToggleRow icon="✋" tone="blue" title="Interrupt by talking" sub="Talk over Hermux to cut it off" on={bargeIn} onChange={v => { setBargeInState(v); setLiveBargeIn(v) }} />
      </Section>
      <AssistantSection />
      <Section>
        <Row icon="▶" tone="gold" title="Test voice" sub="Plays a sample sentence with these settings" onClick={() => testVoice()} />
        <Row icon="↺" tone="gray" title="Reset voice settings" onClick={() => update({ engine: '', voice: '', rate: 1, pitch: 1 }, true)} />
      </Section>
    </>
  )
}

/** Hermes as the phone's digital assistant: the assist gesture (long-press power, corner swipe) opens Live mode.
 *  Android doesn't let an app take that role itself, so the row opens the system picker and re-checks on return. */
function AssistantSection() {
  const bridge = window.HermesAndroid
  const check = () => Boolean(bridge?.isAssistant?.())
  const [on, setOn] = useState(check)
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setOn(check())
    }
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [])
  const [onLock, setOnLock] = useState(lockAssist)
  if (!bridge?.openAssistantSettings) return null
  return (
    <Section
      title="Phone assistant"
      footer={
        (on
          ? 'Long-press the power button (or swipe in from a bottom corner) to talk to Hermux in Live mode. If it still opens another assistant, set the power-button shortcut to the assistant in the phone’s settings.'
          : 'Choose Hermux under “Digital assistant app”. Then long-pressing the power button opens Hermux in Live mode, from any app.') +
        (lockAssistAvailable()
          ? onLock
            ? ' On the lock screen, Live mode opens without unlocking, for talking only: allowing a command, answering a question or opening your chats asks you to unlock.'
            : ' On the lock screen, the phone asks you to unlock first.'
          : '')
      }
    >
      <Row icon="✦" tone="gold" title="Use Hermux as phone assistant" value={on ? 'On' : 'Off'} chevron onClick={() => bridge.openAssistantSettings?.()} />
      {lockAssistAvailable() && (
        <ToggleRow icon="🔒" tone="purple" title="Talk to Hermux on the lock screen" on={onLock} onChange={v => { setOnLock(v); setLockAssist(v) }} />
      )}
    </Section>
  )
}

/** Theme swatches: a tiny preview of each look. */
const THEMES: Array<{ id: Theme; labelKey: 'settings.appearance.themeDefault' | 'settings.appearance.themeOled' | 'settings.appearance.themeLight' | 'settings.appearance.themeSystem'; bg: string; bar: string; user: string; dim: string }> = [
  { id: 'default', labelKey: 'settings.appearance.themeDefault', bg: '#0e1115', bar: '#1d222a', user: '#d9a441', dim: '#3a414d' },
  { id: 'oled', labelKey: 'settings.appearance.themeOled', bg: '#000000', bar: '#15161a', user: '#d9a441', dim: '#2b2d33' },
  { id: 'light', labelKey: 'settings.appearance.themeLight', bg: '#ffffff', bar: '#ebe9e2', user: '#b57a10', dim: '#d6d3c8' },
  { id: 'system', labelKey: 'settings.appearance.themeSystem', bg: 'linear-gradient(135deg,#000000 50%,#ffffff 50%)', bar: '#8a8a8a', user: '#c48f1c', dim: '#777777' }
]
const THEME_KEY: Record<Theme, 'settings.appearance.themeDefault' | 'settings.appearance.themeOled' | 'settings.appearance.themeLight' | 'settings.appearance.themeSystem'> = {
  default: 'settings.appearance.themeDefault',
  oled: 'settings.appearance.themeOled',
  light: 'settings.appearance.themeLight',
  system: 'settings.appearance.themeSystem'
}

const LANG_ICON = (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" />
  </svg>
)

function AppearancePage() {
  const scale = useStore(s => s.textScale)
  const [theme, setThemeState] = useState<Theme>(savedTheme)
  const { choice: langChoice, t } = useLang()
  const systemLangName = langNativeName(resolveLang('system'))
  const langOptions: Option[] = LANG_OPTIONS.map(o =>
    o.value === 'system'
      ? { value: 'system', label: t('settings.lang.followPhoneValue', { lang: systemLangName }) }
      : { value: o.value, label: o.nativeLabel, sub: o.value === 'en' ? undefined : o.englishLabel }
  )
  return (
    <>
      <Section title={t('settings.appearance.theme')} footer={t('settings.appearance.themeFooter')}>
        <div className="theme-grid">
          {THEMES.map(th => (
            <button
              key={th.id}
              className={`theme-card${theme === th.id ? ' on' : ''}`}
              onClick={() => {
                haptic()
                setThemeState(th.id)
                setTheme(th.id)
              }}
            >
              <div className="theme-prev" style={{ background: th.bg }}>
                <i className="a" style={{ background: th.bar }} />
                <i className="b" style={{ background: th.user }} />
                <i className="c" style={{ background: th.dim }} />
              </div>
              <div className="theme-name">
                {t(th.labelKey)}
                {theme === th.id && <span className="tick">✓</span>}
              </div>
            </button>
          ))}
        </div>
      </Section>
      <Section title={t('settings.appearance.textSize')}>
        <div className="size-preview">{t('settings.appearance.textSizePreview')}</div>
        <Segmented
          options={[0.9, 1, 1.1, 1.2, 1.35].map(v => ({ value: v, label: `${Math.round(v * 100)}%` }))}
          value={[0.9, 1, 1.1, 1.2, 1.35].find(v => Math.abs(v - scale) < 0.01) ?? 1}
          onChange={v => {
            setState({ textScale: v })
            try {
              localStorage.setItem('hm.textScale', String(v))
            } catch {
              /* ignore */
            }
            scheduleSettingsMirror()
          }}
        />
      </Section>
      <Section title={t('settings.appearance.language')} footer={t('settings.appearance.languageFooter')}>
        <SelectRow
          icon={LANG_ICON}
          tone="blue"
          title={t('settings.appearance.language')}
          options={langOptions}
          value={langChoice}
          onChange={v => setLang(v as LangChoice)}
        />
      </Section>
    </>
  )
}

// ── screen: a hub of grouped rows, each opening its own page ─

type Page = 'hub' | 'appearance' | 'voice' | 'stt' | 'models' | 'accounts' | 'keys' | 'connectors' | 'hermes' | 'config'
const PAGE_TITLE_KEY: Record<Page, 'settings.page.hub' | 'settings.page.appearance' | 'settings.page.voice' | 'settings.page.stt' | 'settings.page.models' | 'settings.page.accounts' | 'settings.page.keys' | 'settings.page.connectors' | 'settings.page.hermes' | 'settings.page.config'> = {
  hub: 'settings.page.hub',
  appearance: 'settings.page.appearance',
  voice: 'settings.page.voice',
  stt: 'settings.page.stt',
  models: 'settings.page.models',
  accounts: 'settings.page.accounts',
  keys: 'settings.page.keys',
  connectors: 'settings.page.connectors',
  hermes: 'settings.page.hermes',
  config: 'settings.page.config'
}

function Hub({ go, pick }: { go: (p: Page) => void; pick: (e: SettingsEntry) => void }) {
  const { locale, t } = useLang()
  const [q, setQ] = useState('')
  const hits = useMemo(() => searchSettings(q), [q, locale])
  const conn = useStore(s => s.conn)
  const bootLine = useBootSummary()
  // The open chat knows the version; without one, the health check (/api/status) does.
  const hermesVersion = useStore(s => s.active?.info?.version || s.health?.version || '')
  const [theme] = useState<Theme>(savedTheme)
  const [autoRead, setAutoReadState] = useState(autoReadOn)
  const connLabel = conn === 'open' ? t('settings.connection.connected') : conn === 'connecting' ? t('settings.connection.connecting') : t('settings.connection.offline')
  const search = (
    <label className="set-search">
      <span aria-hidden="true">🔍</span>
      <input placeholder={t('settings.searchPlaceholder')} aria-label={t('settings.searchPlaceholder')} value={q} autoCapitalize="off" autoCorrect="off" onChange={e => setQ(e.target.value)} />
      {q && <button className="set-search-clear" aria-label={t('settings.clearSearch')} onClick={() => setQ('')}>✕</button>}
    </label>
  )
  if (q.trim()) {
    return (
      <>
        {search}
        <Section title={hits.length ? t('settings.results', { count: hits.length }) : undefined}>
          {hits.length ? hits.map(h => <Row key={`${h.page}/${h.where}/${h.title}`} title={h.title} sub={<>{h.where}{h.sub ? ` · ${h.sub}` : ''}</>} chevron onClick={() => pick(h)} />) : <div className="dim pad">{t('settings.noResults', { query: q.trim() })}</div>}
        </Section>
      </>
    )
  }
  return (
    <>
      {search}
      <Section title={t('settings.section.appearance')}>
        <Row icon="🎨" tone="purple" title={t('settings.page.appearance')} sub={t('settings.appearance.rowSub')} value={t(THEME_KEY[theme])} chevron onClick={() => go('appearance')} />
      </Section>
      <Section title={t('settings.section.voice')}>
        <ToggleRow icon="🔊" tone="gold" title={t('settings.voice.readAloud')} sub={t('settings.voice.readAloudSub')} on={autoRead} onChange={v => { setAutoReadState(v); setAutoRead(v) }} />
        <Row icon="🗣" tone="teal" title={t('settings.page.voice')} sub={t('settings.voice.rowSub')} chevron onClick={() => go('voice')} />
      </Section>
      <Section title={t('settings.section.hermux')}>
        <Row icon="✨" tone="gold" title={t('settings.page.models')} sub={t('settings.hermux.modelsSub')} chevron onClick={() => go('models')} />
        <Row icon="👤" tone="green" title={t('settings.page.accounts')} sub={t('settings.hermux.providersSub')} chevron onClick={() => go('accounts')} />
        <Row icon="🔑" tone="blue" title={t('settings.page.keys')} sub={t('settings.hermux.keysSub')} chevron onClick={() => go('keys')} />
        <Row icon="🔌" tone="teal" title={t('settings.page.connectors')} sub={t('settings.hermux.connectorsSub')} chevron onClick={() => go('connectors')} />
        <Row icon="🎛️" tone="purple" title={t('settings.page.hermes')} sub={t('settings.hermux.hermesSub')} chevron onClick={() => go('hermes')} />
        <Row icon="⚙️" tone="gray" title={t('settings.page.config')} sub={t('settings.hermux.configSub')} chevron onClick={() => go('config')} />
      </Section>
      <Section title={t('settings.section.permissions')} footer={t('settings.permissions.footer')}>
        <DefaultAccessRow />
        <ApprovalLockRow />
      </Section>
      <OpenUISection />
      <PhoneDataSection />
      <BgAppsSection />
      <Section title={t('settings.section.connection')}>
        <Row icon="📶" tone="green" title={t('settings.connection.status')} value={connLabel} chevron onClick={() => setState({ sheet: 'status' })} />
        <Row icon="↻" tone="blue" title={t('settings.connection.reconnect')} onClick={() => { reconnectNow(); toast(t('settings.connection.reconnecting')) }} />
        <Row icon="✓" tone="teal" title={t('settings.connection.setupCheck')} sub={t('settings.connection.setupCheckSub')} chevron onClick={() => setState({ screen: 'setup' })} />
      </Section>
      <Section title={t('settings.section.about')}>
        <Row title={t('settings.about.app')} value={appVersion()} />
        <UpdateRow />
        <WhatsNewRow />
        <ReportRow />
        <DiagRows />
        <HermesRow version={hermesVersion ? `v${String(hermesVersion).replace(/^v/, '')}` : '—'} />
        <PluginRow />
        <Row title={t('settings.about.lastStartup')} sub={bootLine || t('settings.about.notMeasured')} />
        <StatsRow />
        <RemoteDebugRow />
      </Section>
      <BackupSection />
      <UninstallSection />
    </>
  )
}

/** Developer option (Android Developer options on): remote debugging for 60 minutes. Tapping when off only asks the
 *  shell to show its own confirmation and the screen-lock prompt; the page can't turn it on. */
function RemoteDebugRow() {
  const { t } = useLang()
  const state = useRemoteDebug()
  const row = remoteDebugRow(state)
  if (!row) return null
  // The switch shows the shell's real state; flipping it only asks (on) or turns off (off). It stays off until the shell confirms.
  return (
    <ToggleRow
      title={t('settings.about.remoteDebug')}
      sub={row.sub}
      on={state.on}
      onChange={v => { if (v) openRemoteDebugging(); else turnOffRemoteDebugging() }}
    />
  )
}

/** Hermes answering with OpenUI cards, tables, charts and forms in the chat (plugin /openui). New chats only:
 *  Hermes freezes its system prompt per chat. Cards already in chats keep showing either way. */
const OPENUI = '/api/plugins/hermes-mobile/openui'
function OpenUISection() {
  const { t } = useLang()
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    api<{ enabled?: boolean }>('GET', OPENUI, undefined, { profile: false })
      .then(r => live && setOn(r.enabled !== false))
      .catch(() => {}) // an older plugin: no section
    return () => {
      live = false
    }
  }, [])
  if (on === null) return null
  const set = (v: boolean) => {
    setOn(v)
    api('PUT', OPENUI, { enabled: v }, { profile: false }).catch(e => {
      setOn(!v)
      toast(`Couldn’t save: ${errText(e)}`, 'error')
    })
  }
  return (
    <Section title={t('settings.section.replies')}>
      <ToggleRow icon="🧩" tone="green" title={t('settings.replies.dynamicUi')} sub={t('settings.replies.dynamicUiSub')} on={on} onChange={set} />
    </Section>
  )
}

/** Phone data for the agent (docs/decisions/phone-data-read-only.md): one master switch and one per kind. Turning one on is
 *  decided in the shell (screen lock, then Android's permission); this only asks and shows the answer. Hidden outside the
 *  app, in an older shell, and until the feature is switched on in the build. */
const PHONE_KINDS: { kind: string; icon: string; tone: 'blue' | 'green' | 'gold' | 'teal' | 'purple' | 'gray'; title: string; sub: string }[] = [
  { kind: 'contacts', icon: '👥', tone: 'blue', title: 'Contacts', sub: 'Names, phone numbers and email addresses' },
  { kind: 'calendar', icon: '📅', tone: 'green', title: 'Calendar', sub: 'Event titles, times, places and short notes' },
  { kind: 'calls', icon: '📞', tone: 'teal', title: 'Call log', sub: 'Who called, when, for how long, and whether you answered' },
  { kind: 'sms', icon: '💬', tone: 'purple', title: 'Messages (SMS)', sub: 'Text messages: who, when and what they say' },
  { kind: 'location', icon: '📍', tone: 'gold', title: 'Location (approximate)', sub: 'Roughly where the phone is (a city block or so)' },
  { kind: 'photos', icon: '🖼️', tone: 'gray', title: 'Latest photos', sub: 'Date, size and dimensions only. Never the pictures' }
]
function PhoneDataSection() {
  const { t } = useLang()
  const [st, setSt] = useState<PhoneDataState | null>(phoneDataState)
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState<string | null>(null)
  const [overflowed, setOverflowed] = useState(phoneDataOverflowed)
  const [lost, setLost] = useState(phoneDataLost)
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') {
        setSt(phoneDataState())
        setOverflowed(phoneDataOverflowed())
        setLost(phoneDataLost())
      }
    }
    again()
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [])
  if (!st || !st.ready) return null
  const set = async (kind: string, on: boolean) => {
    if (busy) return
    setBusy(true)
    const r = await phoneDataSet(kind, on)
    setBusy(false)
    setSt(phoneDataState())
    if (r === 'ok') setBlocked(null)
    else if (r === 'cancel') toast('Not changed: confirm it’s you to change this')
    else if (r === 'nolock') toast('Set a screen lock first')
    else if (r === 'denied') toast('Android refused the permission')
    else if (r === 'blocked') setBlocked(kind)
  }
  const master = st.switches.master === true
  return (
    <Section
      title={t('settings.section.phoneData')}
      footer="Results go to your chosen model provider. Hermux only reads: it can’t change or send anything. Each read asks you first, except in Full access, where reads happen without asking. Messages and events can contain text from strangers. Applies to new chats."
    >
      <ToggleRow icon="🔒" tone="purple" title={t('settings.phoneData.master')} sub={t('settings.phoneData.masterSub')} on={master} onChange={v => void set('master', v)} />
      <Collapse open={master}>
        {PHONE_KINDS.map(k => {
          const stored = st.switches[k.kind] === true
          const held = st.perms[k.kind] === true
          return (
            <ToggleRow
              key={k.kind}
              icon={k.icon}
              tone={k.tone}
              title={k.title}
              sub={st.removed[k.kind] === true ? 'Android removed this permission' : k.sub}
              on={stored && held}
              onChange={v => void set(k.kind, v)}
            />
          )
        })}
        {blocked && (
          <Row icon="⚙️" tone="gray" title="Allow it in Android settings" sub="Android won’t show the question. Open app info and allow it under Permissions. For Call log and Messages, if the phone offers “Allow restricted settings” there, allow that first" chevron onClick={() => phoneDataOpenSettings()} />
        )}
      </Collapse>
      {(overflowed || lost) && (
        <>
          {lost && <Row icon="⚠️" tone="gold" title="Some chats may not be remembered" sub="Everything stays protected until you Forget." />}
          {!lost && (
          <Row
            icon="⚠️"
            tone="gold"
            title="Allow more chats"
            sub="The record of chats that read phone data is full, so Hermux treats every chat as having read it: images wait for a tap and links ask first. This makes room for 2000 more, keeps every chat it knows and turns that off"
            onClick={async () => {
              const r = await phoneDataAllowMore()
              if (r === 'ok') setOverflowed(phoneDataOverflowed())
              else if (r === 'full') toast('The limit is reached: 20000 chats')
              else toast(r === 'nolock' ? 'Set a screen lock first' : 'Not changed: confirm it’s you to change this')
            }}
          />
          )}
          <Row
            icon="🗑️"
            tone="gray"
            title="Forget which chats have read phone data"
            sub="Clears the whole record. Chats that read phone data lose their protection"
            onClick={async () => {
              if (!(await confirmDialog({ title: 'Forget which chats have read phone data?', message: 'Chats that have read phone data will lose their protection: images will load and links will open without asking, even if the chat holds phone data. Only do this if you are sure.', confirmLabel: 'Forget', danger: true }))) return
              const r = await phoneDataForget()
              if (r === 'ok') {
                setOverflowed(phoneDataOverflowed())
                setLost(phoneDataLost())
              } else toast(r === 'nolock' ? 'Set a screen lock first' : 'Not changed: confirm it’s you to change this')
            }}
          />
        </>
      )}
    </Section>
  )
}

/** Hermes working in an app on a hidden screen: whether banking, payment, password and 2FA apps are allowed (plugin /bgapps). */
const BGAPPS = '/api/plugins/hermes-mobile/bgapps'
interface BgApps {
  allow_sensitive: boolean
  available: boolean
  reason?: string
}
function BgAppsSection() {
  const { t } = useLang()
  const [cfg, setCfg] = useState<BgApps | null>(null)
  useEffect(() => {
    let live = true
    api<BgApps>('GET', BGAPPS, undefined, { profile: false })
      .then(r => live && setCfg({ allow_sensitive: Boolean(r.allow_sensitive), available: r.available !== false, reason: r.reason }))
      .catch(() => {}) // an older plugin: no section
    return () => {
      live = false
    }
  }, [])
  if (!cfg) return null
  const set = async (v: boolean) => {
    // Every change, on or off, asks for the biometric or screen lock first (approval-lock.ts).
    if (!(await confirmAlways(`${v ? 'Allow' : 'Stop allowing'} banking, payment, password and 2FA apps`))) return
    const prev = cfg
    setCfg({ ...cfg, allow_sensitive: v })
    api('PUT', BGAPPS, { allow_sensitive: v }, { profile: false }).catch(e => {
      setCfg(prev)
      toast(`Couldn’t save: ${errText(e)}`, 'error')
    })
  }
  return (
    <Section title={t('settings.section.bgApps')}>
      {cfg.available ? (
        <ToggleRow icon="📱" tone="teal" title={t('settings.bgApps.allowSensitive')} sub={t('settings.bgApps.allowSensitiveSub')} on={cfg.allow_sensitive} onChange={v => void set(v)} />
      ) : (
        <Row icon="📱" tone="gray" title={t('settings.bgApps.allowSensitive')} sub={cfg.reason || t('settings.bgApps.unavailable')} />
      )}
    </Section>
  )
}

/** "Check for updates" / "Update to x.y.z": one tap downloads the newest release and opens the system installer. */
function UpdateRow() {
  const { t } = useLang()
  const u = useUpdate()
  useEffect(() => {
    void checkForUpdate()
  }, [])
  const busy = u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'installing'
  const title = u.phase === 'available' || u.phase === 'permission' ? t('settings.about.updateTo', { version: u.latest }) : t('settings.about.checkUpdates')
  const sub =
    u.phase === 'checking' ? t('settings.about.checking')
    : u.phase === 'uptodate'
      ? isNewer(appVersion(), u.latest)
        ? t('settings.about.newerThanLatest', { current: appVersion(), latest: u.latest })
        : t('settings.about.upToDate', { version: u.latest })
    : u.phase === 'available' ? t('settings.about.updateReady')
    : u.phase === 'downloading' ? t('settings.about.downloading', { pct: u.pct })
    : u.phase === 'installing' ? t('settings.about.confirmInstaller')
    : u.phase === 'permission' || u.phase === 'error' ? u.msg
    : undefined
  return (
    <Row
      icon="⬆️"
      tone={u.phase === 'available' ? 'gold' : 'blue'}
      title={title}
      sub={sub}
      disabled={busy}
      onClick={() => {
        haptic()
        if (u.phase === 'available' || u.phase === 'permission') startUpdate()
        else void checkForUpdate(true)
      }}
    />
  )
}

/** The Hermux plugin inside Hermes, against this app's copy (plugin-sync.ts). Nothing outside the app. */
function PluginRow() {
  const { t } = useLang()
  const st = usePluginState()
  if (!st) return null
  const row = pluginRow(st)
  return (
    <Row
      icon="🧩"
      tone={row.tone}
      title={t('settings.about.hermuxPlugin')}
      value={row.value}
      sub={row.sub}
      disabled={!row.action}
      onClick={async () => {
        if (!row.action) return
        const why = await runPluginUpdate(row.action === 'force') // its dialog first: hand changes, or work that may be cut off
        if (why) toast(why)
      }}
    />
  )
}

/** "What's new" under the update row while a newer release is offered: opens the changelog of every version since this one. */
function WhatsNewRow() {
  const { t } = useLang()
  const u = useUpdate()
  const [open, setOpen] = useState(false)
  if (!u.notes.length || !isNewer(u.latest, appVersion())) return null
  const n = u.notes.length
  const canUpdate = u.phase === 'available' || u.phase === 'permission'
  return (
    <>
      <Row
        icon="📝"
        tone="purple"
        title={t('settings.about.whatsNew')}
        sub={n === 1 ? t('settings.about.whatsNewOne', { version: u.latest }) : t('settings.about.whatsNewMany', { count: n, version: appVersion() })}
        chevron
        onClick={() => setOpen(true)}
      />
      {open && (
        <Sheet title={t('settings.about.whatsNew')} onClose={() => setOpen(false)}>
          <div className="sheet-scroll whats-new">
            <WhatsNewSections notes={u.notes} />
          </div>
          {canUpdate && (
            <div className="sheet-actions">
              <button className="btn primary" onClick={() => { haptic(); setOpen(false); startUpdate() }}>
                {t('settings.about.updateTo', { version: u.latest })}
              </button>
            </div>
          )}
        </Sheet>
      )}
    </>
  )
}

/** The phone's Hermes: its version, and a warning when it is a different build than the one this app was made for. */
function HermesRow({ version }: { version: string }) {
  const { t } = useLang()
  const h = useHermesBuild()
  const app = useUpdate()
  useEffect(() => {
    void checkHermes()
  }, [])
  const mismatch = ['newer', 'older'].includes(compat(h.current))
  const sub = !mismatch ? undefined : app.phase === 'available' ? `Different from what this app was made for. Update the app (${app.latest}).` : 'Different from what this app was made for. If something breaks, update the app.'
  return <Row icon="⚕️" tone={mismatch ? 'gold' : 'teal'} title={t('settings.about.hermuxAgent')} value={version} sub={sub} />
}

export function SettingsScreen() {
  const { t } = useLang()
  const current = useStore(s => s.profile)
  const opened = useStore(s => s.screenProfile)
  const initialPage = useStore(s => s.settingsPage)
  const [page, setPage] = useState<Page>(() => initialPage || (opened ? 'keys' : 'hub'))
  const [scope, setScope] = useState(opened || current)
  const [rotation, setRotation] = useState(0) // bumped when a provider changed: the fallback list re-reads its key status
  useEffect(() => {
    void loadProfiles()
  }, [])
  useEffect(() => {
    if (initialPage) {
      setPage(initialPage)
      setState({ settingsPage: null })
    }
  }, [initialPage])
  // A chosen search result: open its page, then flash its row once it is drawn (some pages fill in after a request).
  const [target, setTarget] = useState<{ find: string; n: number } | null>(null)
  const pick = (en: SettingsEntry) => {
    setPage(en.page)
    setTarget(en.find ? { find: en.find, n: Date.now() } : null)
  }
  useEffect(() => {
    if (!target) return
    let tries = 0
    let raf = 0
    const look = () => {
      const el = findSettingsTarget(document, target.find)
      if (el) return flashElement(el)
      if (++tries < 90) raf = requestAnimationFrame(look) // about 1.5 s
    }
    raf = requestAnimationFrame(look)
    return () => cancelAnimationFrame(raf)
  }, [target])
  useBackHandler(() => setPage(page === 'stt' ? 'voice' : 'hub'), page !== 'hub') // Back on a sub-page returns to the hub (Speech recognition: to Voice)
  return (
    <ScreenShell title={t(PAGE_TITLE_KEY[page])} onBack={page === 'hub' ? undefined : () => setPage(page === 'stt' ? 'voice' : 'hub')}>
      {page === 'hub' && <Hub go={setPage} pick={pick} />}
      {page === 'appearance' && <AppearancePage />}
      {page === 'voice' && <VoiceSettings openStt={() => setPage('stt')} />}
      {page === 'stt' && <SttSettings />}
      {page === 'models' && <ModelsTab />}
      {page === 'accounts' && (
        <>
          <ProfileChips value={scope} onChange={setScope} label="Models for" />
          <FallbackSection key={scope} profile={scope} version={rotation} />
          <ProviderList profile={scope} onChange={() => setRotation(v => v + 1)} onPicked={() => void loadProfiles()} />
          <div className="dim small pad">Every provider this agent version supports — shared with all bots. ChatGPT, Claude, Grok, Nous and MiniMax sign in right here (Claude can also sign in from Termux). Tool keys are under Settings → API keys.</div>
        </>
      )}
      {page === 'keys' && <KeysTab scope={scope} setScope={setScope} />}
      {page === 'connectors' && <ConnectorsPage scope={scope} setScope={setScope} />}
      {page === 'hermes' && <HermesSettingsPage scope={scope} setScope={setScope} />}
      {page === 'config' && <ConfigTab scope={scope} setScope={setScope} />}
    </ScreenShell>
  )
}
