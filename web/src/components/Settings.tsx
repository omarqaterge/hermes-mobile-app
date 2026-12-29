// Settings: default model per bot (or all), API keys, and every Hermes config option — the phone
// twin of Desktop's Models / Keys / Config pages. All writes go through the dashboard REST API,
// scoped with ?profile=, so Hermes validates and stores them exactly as Desktop would.
import { savedTheme, setTheme, type Theme } from '../theme'
import { LANG_OPTIONS, langNativeName, resolveLang, setLang, useLang, type LangChoice } from '../i18n'
import { autoReadOn, loadVoices, saveTtsConfig, setAutoRead, testVoice, ttsAvailable, ttsConfig, useVoice, type TtsConfig } from '../voice'
import { confirmDialog } from '../dialog'
import { confirmLooseApprovals } from '../access-confirm'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api, qs, refreshLogins } from '../api'
import type { ModelOptionsResult } from '@hermes/shared/gateway-contract.generated'
import type { ReasoningEffortValue } from '@hermes/shared/reasoning-effort'
import { ReasoningSlider } from './ReasoningSlider'
import { EmptyBgPreview } from './EmptyBg'
import {
  EMPTY_BG_MOTIONS,
  EMPTY_BG_PRESENCES,
  EMPTY_BG_STYLES,
  getEmptyBgStyle,
  setEmptyBg,
  stepEmptyBgStyle,
  useEmptyBg,
  type EmptyBgMotion,
  type EmptyBgPresence
} from '../empty-bg'
import {
  SLIDER_PALETTES,
  SLIDER_SPEEDS,
  SLIDER_STYLES,
  getSliderStyle,
  setReasoningSlider,
  stepSliderStyle,
  useReasoningSlider,
  type SliderPalette,
  type SliderSpeed
} from '../reasoning-slider'
import { defaultAccess, errText, loadDefaultModel, loadProfiles, reconnectNow, type Access } from '../gateway'
import { closeScreen, getState, setState, toast, useStore } from '../store'
import { appVersion, haptic, openExternal, openRemoteDebugging, phoneDataAllowMore, phoneDataForget, phoneDataLost, phoneDataOpenSettings, phoneDataOverflowed, phoneDataSet, phoneDataState, savedScrubHaptic, scrubHaptic, SCRUB_HAPTIC_MAX, SCRUB_HAPTIC_MIN, setScrubHaptic, subscribeScrubHaptic, turnOffRemoteDebugging, type PhoneDataState } from '../bridge'
import { remoteDebugRow, useRemoteDebug } from '../remotedebug'
import { useBootSummary } from '../boot'
import { checkForUpdate, isNewer, startUpdate, useUpdate } from '../update'
import { WhatsNewSections } from './WhatsNew'
import { checkHermes, compat, mismatchLine, useHermesBuild } from '../hermes-update'
import { EmbeddedShell, LoadError, MemoryScreen, ScreenShell, Sheet, SkillsScreen, Status, useLoader } from './Screens'
import { useBackHandler } from '../backstack'
import { getLiveBargeIn, getLivePause, setLiveBargeIn, setLivePause } from '../live'
import { askUnlock, lockAssist, lockAssistAvailable, lockView, setLockAssist } from '../lockview'
import { Collapse, IconChip, Row, Section, SelectRow, Segmented, SliderRow, ToggleRow, type Option } from './ui'
import { DefaultAccessRow } from './AutoAccess'
import { accessSummary, approvalsModeNote, configApprovalsUpdate, isLooseApprovals, recheckApprovalsMode, useApprovalsMode } from '../approvals-mode'
import { pageName, searchSettings, type SettingsEntry, type SettingsPageId } from '../settings-search'
import { loadLiveSettings } from '../settings-live'
import { setGlass, setMotionLevel, useGlass, useMotionLevel, type MotionLevel } from '../motion'
import { setModelBarMode, useTray, type ModelBarMode } from '../tray'
import { findSettingsTarget, flashElement } from '../flash'
import { approvalLockAvailable, approvalLockState, confirmAlways, setApprovalLock } from '../approval-lock'
import { SttSettings } from './SttSettings'
import { ModelLogo, ProviderLogo } from './BrandLogo'
import { resolveModelBrand } from '../brand-logos'
import { chosenSttName, loadSttModels, sttAvailable, useSttModels } from '../stt'
import { BackupSection } from './Backup'
import { UninstallSection } from './Uninstall'
import { ProviderList, ProviderListView, useCatalog } from './Providers'
import { FallbackSection } from './Rotation'
import { HermesSettingsPage } from './HermesSettings'
import { ConnectorsPage } from './Connectors'
import { StatsRow } from './StatsCard'
import { ReportRow } from './Report'
import { DiagRows } from './DiagRows'
import { pluginRow, runPluginUpdate, usePluginState } from '../plugin-sync'
import { onlySlugs } from '../providers'
import { chooseTextScale, refreshPhoneTextScale, savedTextChoice, TEXT_SIZES, usePhoneTextScale } from '../textscale'
import { NotificationsPage, useNotifyState } from './NotificationsPage'
import { notifyChoicesAvailable, notifySummary } from '../notifychoice'
import { addCustom, customCandidate, useCustoms, withCustoms } from '../custommodels'
import { Icon, type IconName } from './icons'
import { recheckModel, useModelReady } from '../model-ready'
import { takeSettingsStart } from '../settings-open'
import { LOAD_LIMIT_MS, timeLimit } from '../timelimit'
import { LOGIN_LIMIT_MS, cachedModels, liveOnce, modelsChanged, refreshDue, refreshing, saveModels, slim, visibleModels, type ModelList } from '../modelcache'
import { clearProviderUsageCache } from '../provider-usage'
import { BotTag } from './BotTag'
import { AboutThis } from './AboutThis'
import { toastNewChats } from '../newchats'

// ── shared ───────────────────────────────────────────────────

/** Access & privacy → Approvals → "Confirm approvals with fingerprint" (approval-lock.ts); only inside the Android shell. */
function ApprovalLockRow() {
  const { t } = useLang()
  const [st, setSt] = useState(approvalLockState)
  if (!approvalLockAvailable()) return null
  const sub = !st.secure
    ? t('settings.permissions.approvalLockNoLock')
    : t('settings.permissions.approvalLockSub')
  return (
    <ToggleRow
      icon="lock"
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
  recheckModel() // the empty new-chat screen's "No model connected yet" and the Connect a model card follow it
}

/** Provider → model picker for a profile. `target` is shown in the title. */
/** `noEffort` hides the reasoning pills (a fallback model has no reasoning level of its own here). */
/** `allBots` (Settings → Models with several bots) adds the switch "Set one model for all bots" above the list. */
export function ModelPicker({ profile, target, onPick, onClose, refresh, only, noEffort, allBots }: { profile: string; target: string; onPick: (provider: string, model: string, effort: string) => Promise<void>; onClose: () => void; refresh?: boolean; only?: string[]; noEffort?: boolean; allBots?: { on: boolean; onChange: (v: boolean) => void } }) {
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
        <span aria-hidden="true"><Icon n="search" /></span>
        <input placeholder="Search keys (e.g. openai, tavily)" value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <Section>
        <ToggleRow icon="active" tone="green" title="Only keys that are set" on={onlySet} onChange={setOnlySet} />
        <Row icon="plus" tone="gold" title="Add a custom key" chevron onClick={() => setEdit({ key: '' })} />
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
      clearProviderUsageCache()
      toastNewChats(what === 'save' ? `${key} saved${effectiveAll ? ' for all bots' : ''}` : `${key} removed${effectiveAll ? ' from all bots' : ''}`)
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
            Get a key <Icon n="external" />
          </a>
        )}
        {!keyName && (
          <>
            <div className="notice">
              For a model provider, connect it under Settings → Models → Add a provider instead (or “Add an OpenAI-compatible endpoint” there if it isn’t listed): a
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

function ConfigTab({ scope, setScope, initialQuery = '' }: { scope: string; setScope: (s: string) => void; initialQuery?: string }) {
  const { data, error, loading, reload, setData } = useLoader(async () => {
    schemaCache ??= await api<Schema>('GET', '/api/config/schema', undefined, { profile: false })
    const config = await api<Record<string, unknown>>('GET', `/api/config?${qs({ profile: scope })}`, undefined, { profile: false })
    return { schema: schemaCache, config }
  }, [scope])
  const [q, setQ] = useState(initialQuery)
  useEffect(() => {
    setQ(initialQuery)
  }, [initialQuery])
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
    const payload = nest(key, value)
    const appr = configApprovalsUpdate(payload)
    if (appr.loose) {
      if (!(await confirmLooseApprovals(appr.loose, all))) return false
      if (lockView()) {
        askUnlock('Unlock the phone to change settings')
        return false
      }
    }
    haptic()
    const ok = await forProfiles(all ? '*' : scope, p => api('PUT', `/api/config?${qs({ profile: p })}`, { config: payload }, { profile: false }))
    if (ok) {
      toastNewChats(`Saved${all ? ' for all bots' : ''}`)
      reload()
      if (key === 'model' || key.startsWith('model.')) void loadProfiles()
      if (key.startsWith('agent.reasoning') || key === 'model' || key.startsWith('model.')) void loadDefaultModel(true)
      if (appr.touches || key === 'approvals') recheckApprovalsMode(all ? undefined : scope)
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
            void save(k, next, false).then(ok => !ok && reload())
          }}
        />
      )
    return <Row key={k} title={<span className="key-name">{k}</span>} sub={f.description} value={show(v)} chevron onClick={() => setEdit(k)} />
  }

  return (
    <>
      <ProfileChips value={scope} onChange={setScope} label="Settings for" />
      <label className="set-search">
        <span aria-hidden="true"><Icon n="search" /></span>
        <input placeholder={`Search ${data ? Object.entries(data.schema.fields).filter(([k, f]) => !isMessagingField(k, f.category)).length : ''} settings`} value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <Status loading={loading} error={error} empty={!data} emptyText="" onRetry={reload} />
      {needle ? (
        <Section title="Results">{hits.length ? hits.map(row) : <div className="dim pad">No matches</div>}</Section>
      ) : (
        cats.map(([c, fields]) => (
          <Section key={c}>
            <Row title={titleCase(c)} value={<span className="set-count">{fields.length}</span>} trailing={<span className="set-chev"><Icon n={open === c ? 'down' : 'right'} /></span>} onClick={() => setOpen(open === c ? null : c)} />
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
              <button key={o} className={`picker-opt${o === text ? ' on' : ''}`} aria-pressed={o === text} onClick={() => setText(o)}>
                <span className="set-text">
                  <span className="set-title">{o || '(default)'}</span>
                </span>
                <span className="picker-check">{o === text ? <Icon n="check" /> : null}</span>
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
        <ToggleRow icon="speaker" tone="gold" title="Read every reply aloud" sub="In all chats. Turn it on for a single chat from its options menu." on={autoRead} onChange={v => { setAutoReadState(v); setAutoRead(v) }} />
      </Section>
      <Section
        title="Voice"
        footer={
          engine && engine !== 'com.google.android.tts'
            ? real.length <= 1
              ? `${engineLabel} offers Android only the voice chosen in its own app, so pick the voice there.`
              : `Voices come from ${engineLabel}.`
            : undefined
        }
      >
        <SelectRow icon="chat" tone="teal" title="Speech engine" options={engineOptions} value={engine} placeholder="Phone default" onChange={v => update({ engine: v, voice: '' }, true)} />
        <SelectRow icon="mic" tone="purple" title="Voice" options={voiceOptions} value={cfg.voice} placeholder="Default for my language" onChange={v => update({ voice: v })} />
        {engine && engine !== 'com.google.android.tts' && opener && <Row icon="external" tone="blue" title={`Open ${engineLabel} to change its voice`} chevron onClick={() => opener(engine)} />}
      </Section>
      <Section title="Sound">
        <SliderRow icon="fast" tone="blue" title="Speed" value={cfg.rate} min={0.5} max={2} step={0.05} format={v => `${v.toFixed(2)}×`} onChange={v => update({ rate: v })} />
        <SliderRow icon="sliders" tone="green" title="Pitch" value={cfg.pitch} min={0.5} max={2} step={0.05} format={v => v.toFixed(2)} onChange={v => update({ pitch: v })} />
      </Section>
      {sttAvailable() && (
        <Section title="Dictation">
          <Row icon="mic" tone="teal" title="Speech recognition" value={chosenSttName(stt)} chevron onClick={openStt} />
        </Section>
      )}
      <Section title="Live mode">
        <SliderRow icon="clock" tone="purple" title="Pause before sending" value={livePause} min={0.5} max={6} step={0.5} format={v => `${v.toFixed(1)} s`} onChange={v => { setLivePauseState(v); setLivePause(v) }} />
        <ToggleRow icon="hand" tone="blue" title="Interrupt by talking" on={bargeIn} onChange={v => { setBargeInState(v); setLiveBargeIn(v) }} />
        <AboutThis title="Live mode">
          <p>Pause before sending is how long you stay silent before Live mode sends what you said.</p>
          <p>Interrupt by talking keeps the microphone on while Hermux speaks and stops it when you say something. Turn it off if your surroundings cut Hermux off by mistake.</p>
        </AboutThis>
      </Section>
      <AssistantSection />
      <Section>
        <Row icon="play" tone="gold" title="Test voice" onClick={() => testVoice()} />
        <Row icon="reset" tone="gray" title="Reset voice settings" onClick={() => update({ engine: '', voice: '', rate: 1, pitch: 1 }, true)} />
      </Section>
    </>
  )
}

/** Hermes as the phone's digital assistant: the assist gesture (long-press power, corner swipe) opens Live mode.
 *  Android doesn't let an app take that role itself, so the row opens the system picker and re-checks on return. */
function AssistantSection() {
  const { t } = useLang()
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
        lockAssistAvailable()
          ? onLock
            ? 'On the lock screen Live mode is for talking only: allowing a command, answering a question or opening your chats asks you to unlock.'
            : 'On the lock screen, the phone asks you to unlock first.'
          : undefined
      }
    >
      <Row
        icon="sparkles"
        tone="gold"
        title="Use Hermux as phone assistant"
        sub={on ? 'Long-press the power button for Live mode' : 'Choose Hermux under “Digital assistant app”'}
        value={on ? t('common.on') : t('common.off')}
        chevron
        onClick={() => bridge.openAssistantSettings?.()}
      />
      {lockAssistAvailable() && (
        <ToggleRow icon="lock" tone="purple" title="Talk to Hermux on the lock screen" on={onLock} onChange={v => { setOnLock(v); setLockAssist(v) }} />
      )}
      <AboutThis title="Phone assistant">
        <p>Choose Hermux under “Digital assistant app”. Then long-pressing the power button (or swiping in from a bottom corner) opens Hermux in Live mode, from any app.</p>
        <p>If it still opens another assistant, set the power-button shortcut to the assistant in the phone’s settings.</p>
        {lockAssistAvailable() && <p>With “Talk to Hermux on the lock screen” on, Live mode opens without unlocking, for talking only: allowing a command, answering a question or opening your chats asks you to unlock. Off, the phone asks you to unlock first.</p>}
      </AboutThis>
    </Section>
  )
}

/** Theme swatches: a tiny preview of each look. */
const THEMES: Array<{ id: Theme; label: string; bg: string; user: string; reply: string; accent: string }> = [
  { id: 'default', label: 'Default', bg: '#0e1115', user: '#20262f', reply: '#3a414d', accent: '#d18f2c' },
  { id: 'oled', label: 'OLED black', bg: '#000000', user: '#1a1b1f', reply: '#2b2d33', accent: '#d18f2c' },
  { id: 'light', label: 'Light', bg: '#ffffff', user: '#efede7', reply: '#d6d3c8', accent: '#b57a10' },
  { id: 'system', label: 'System', bg: 'linear-gradient(135deg,#000000 50%,#ffffff 50%)', user: '#777777', reply: '#8a8a8a', accent: '#d18f2c' }
]
const MOTION_OPTIONS: Array<{ value: MotionLevel; label: string }> = [
  { value: 'full', label: 'Full' },
  { value: 'reduced', label: 'Reduced' },
  { value: 'off', label: 'Off' }
]
const SCRUB_PREVIEW_THROTTLE_MS = 55

export function ScrubVibrationSlider() {
  const { t } = useLang()
  const scrubVibration = useSyncExternalStore(subscribeScrubHaptic, savedScrubHaptic)
  const lastPulseAtRef = useRef(-SCRUB_PREVIEW_THROTTLE_MS)
  const pendingValRef = useRef<number | null>(null)

  const handleChange = (v: number) => {
    setScrubHaptic(v)
    if (v <= 0) {
      pendingValRef.current = null
      return
    }
    const now = Date.now()
    if (now - lastPulseAtRef.current >= SCRUB_PREVIEW_THROTTLE_MS) {
      lastPulseAtRef.current = now
      pendingValRef.current = null
      scrubHaptic(v)
    } else {
      pendingValRef.current = v
    }
  }

  const handleCommit = () => {
    const pending = pendingValRef.current
    if (pending === null) return
    pendingValRef.current = null
    if (pending > 0) {
      lastPulseAtRef.current = Date.now()
      scrubHaptic(pending)
    }
  }

  return (
    <SliderRow
      title={t('settings.appearance.scrubVibration')}
      sub={t('settings.appearance.scrubVibrationSub')}
      value={scrubVibration}
      min={SCRUB_HAPTIC_MIN}
      max={SCRUB_HAPTIC_MAX}
      step={1}
      format={v => (v <= 0 ? t('settings.appearance.scrubOff') : `${v}%`)}
      onChange={handleChange}
      onCommit={handleCommit}
    />
  )
}
const MODEL_BAR_OPTIONS: Array<{ value: ModelBarMode; label: string }> = [
  { value: 'tucked', label: 'Tucked away' },
  { value: 'open', label: 'Always open' }
]

type TextSize = number | 'phone'

function AppearancePage() {
  const { choice: langChoice, t } = useLang()
  const scale = useStore(s => s.textScale)
  const [choice, setChoice] = useState<number | null>(savedTextChoice) // null: Phone default
  const phone = usePhoneTextScale()
  useEffect(() => {
    refreshPhoneTextScale()
  }, [])
  const glass = useGlass()
  const motion = useMotionLevel()
  const modelBar = useTray().mode
  const [theme, setThemeState] = useState<Theme>(savedTheme)
  const sliderPref = useReasoningSlider()
  const [sliderOpen, setSliderOpen] = useState(false)
  const [previewEffort, setPreviewEffort] = useState<ReasoningEffortValue>('ultra')
  const currentStyle = getSliderStyle(sliderPref.style)
  const currentCharset = currentStyle.charsets[sliderPref.charset] ?? currentStyle.charsets[0]
  const emptyBgPref = useEmptyBg()
  const [emptyBgOpen, setEmptyBgOpen] = useState(false)
  const currentEmptyBg = getEmptyBgStyle(emptyBgPref.style)
  const emptyBgMotionLabel = (m: EmptyBgMotion): string =>
    m === 'gentle' ? t('settings.appearance.emptyBgMotionGentle') : t('settings.appearance.emptyBgMotionStill')
  const emptyBgPresenceLabel = (p: EmptyBgPresence): string =>
    p === 'subtle'
      ? t('settings.appearance.emptyBgPresenceSubtle')
      : p === 'vivid'
        ? t('settings.appearance.emptyBgPresenceVivid')
        : t('settings.appearance.emptyBgPresenceBalanced')
  const emptyBgSub =
    emptyBgPref.style === 'off'
      ? t('settings.appearance.emptyBgNoneSub')
      : emptyBgPref.style === 'dots'
        ? `${emptyBgMotionLabel('still')} · ${emptyBgPresenceLabel(emptyBgPref.presence)}`
        : `${emptyBgMotionLabel(emptyBgPref.motion)} · ${emptyBgPresenceLabel(emptyBgPref.presence)}`
  const paletteLabel = (p: SliderPalette): string =>
    p === 'gold'
      ? t('settings.appearance.sliderPaletteGold')
      : p === 'spectrum'
        ? t('settings.appearance.sliderPaletteSpectrum')
        : p === 'thermal'
          ? t('settings.appearance.sliderPaletteThermal')
          : t('settings.appearance.sliderPaletteMono')
  const speedLabel = (s: SliderSpeed): string =>
    s === 'calm'
      ? t('settings.appearance.sliderSpeedCalm')
      : s === 'normal'
        ? t('settings.appearance.sliderSpeedNormal')
        : t('settings.appearance.sliderSpeedFast')
  const themeLabel = (id: Theme) =>
    id === 'default'
      ? t('settings.appearance.themeDefault')
      : id === 'oled'
        ? t('settings.appearance.themeOled')
        : id === 'light'
          ? t('settings.appearance.themeLight')
          : t('settings.appearance.themeSystem')
  const langOptions: Option[] = LANG_OPTIONS.map(o =>
    o.value === 'system'
      ? {
          value: 'system',
          label: t('settings.lang.followPhone'),
          sub: langNativeName(resolveLang('system'))
        }
      : {
          value: o.value,
          label: o.nativeLabel,
          sub: o.englishLabel !== o.nativeLabel ? o.englishLabel : undefined
        }
  )
  const motionOptions: Array<{ value: MotionLevel; label: string }> = MOTION_OPTIONS.map(o => ({
    value: o.value,
    label: o.value === 'full' ? t('settings.appearance.motionFull') : o.value === 'reduced' ? t('settings.appearance.motionReduced') : t('settings.appearance.motionOff')
  }))
  const modelBarOptions: Array<{ value: ModelBarMode; label: string }> = MODEL_BAR_OPTIONS.map(o => ({
    value: o.value,
    label: o.value === 'tucked' ? t('settings.appearance.modelBarTucked') : t('settings.appearance.modelBarOpen')
  }))
  const motionSub =
    motion === 'full'
      ? t('settings.appearance.motionFullSub')
      : motion === 'reduced'
        ? t('settings.appearance.motionReducedSub')
        : t('settings.appearance.motionOffSub')
  const modelBarSub =
    modelBar === 'tucked'
      ? t('settings.appearance.modelBarTuckedSub')
      : t('settings.appearance.modelBarOpenSub')
  return (
    <>
      <Section title={t('settings.appearance.theme')}>
        <div className="theme-grid">
          {THEMES.map(th => (
            <button
              key={th.id}
              className={`theme-card${theme === th.id ? ' on' : ''}`}
              aria-pressed={theme === th.id}
              onClick={() => {
                haptic()
                setThemeState(th.id)
                setTheme(th.id)
              }}
            >
              <div className="theme-prev" style={{ background: th.bg }}>
                <i className="b" style={{ background: th.user }} />
                <i className="a" style={{ background: th.reply }} />
                <i className="c" style={{ background: th.accent }} />
              </div>
              <div className="theme-name">
                {themeLabel(th.id)}
                {theme === th.id && <span className="tick"><Icon n="check" /></span>}
              </div>
            </button>
          ))}
        </div>
      </Section>
      <Section title={t('settings.appearance.reasoningSlider')}>
        <div className="rs-preview-slot">
          <ReasoningSlider value={previewEffort} onChange={setPreviewEffort} pref={sliderPref} />
        </div>
        <Row
          icon="sliders"
          tone="gold"
          title={t('settings.appearance.sliderStyle')}
          sub={`${currentCharset.name} · ${paletteLabel(sliderPref.palette)} · ${speedLabel(sliderPref.speed)}`}
          trailing={(
            <div className="rs-row-right">
              <span className="rs-style-tag">{currentStyle.badge}</span>
              <div className="rs-stepper" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  className="rs-step-btn"
                  aria-label={t('settings.appearance.sliderPrev')}
                  onClick={() => { haptic(); stepSliderStyle(-1) }}
                >
                  <Icon n="left" size={14} />
                </button>
                <button
                  type="button"
                  className="rs-step-btn"
                  aria-label={t('settings.appearance.sliderNext')}
                  onClick={() => { haptic(); stepSliderStyle(1) }}
                >
                  <Icon n="right" size={14} />
                </button>
              </div>
            </div>
          )}
          onClick={() => setSliderOpen(true)}
        />
      </Section>
      {sliderOpen && (
        <Sheet title={t('settings.appearance.reasoningSlider')} onClose={() => setSliderOpen(false)}>
          <div className="rs-sheet-preview">
            <ReasoningSlider value={previewEffort} onChange={setPreviewEffort} pref={sliderPref} />
          </div>
          <div className="sheet-scroll rs-sheet">
            <div className="rs-sheet-group">
              <div className="rs-mini-label">{t('settings.appearance.sliderStylesHeading')} ({SLIDER_STYLES.length})</div>
              <div className="rs-style-grid">
                {SLIDER_STYLES.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    className={`rs-style-tile${sliderPref.style === s.id ? ' on' : ''}`}
                    onClick={() => { haptic(); setReasoningSlider({ style: s.id, charset: 0 }) }}
                  >
                    <span className="rs-tile-name">{s.badge}</span>
                    <span className="rs-tile-glyphs">{s.charsets[0].preview}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="rs-sheet-group">
              <div className="rs-mini-label">{t('settings.appearance.sliderCharsHeading')}</div>
              <div className="rs-pill-strip">
                {currentStyle.charsets.map((cs, i) => (
                  <button
                    key={cs.name}
                    type="button"
                    className={`rs-opt-pill${sliderPref.charset === i ? ' on' : ''}`}
                    onClick={() => { haptic(); setReasoningSlider({ charset: i as 0 | 1 | 2 }) }}
                  >
                    <span>{cs.name}</span>
                    <span className="rs-opt-glyphs">{cs.preview}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="rs-sheet-group">
              <div className="rs-mini-label">{t('settings.appearance.sliderColorHeading')}</div>
              <div className="rs-pill-strip rs-pill-strip-4">
                {SLIDER_PALETTES.map(p => (
                  <button
                    key={p}
                    type="button"
                    className={`rs-opt-pill rs-pal-pill${sliderPref.palette === p ? ' on' : ''}`}
                    onClick={() => { haptic(); setReasoningSlider({ palette: p }) }}
                  >
                    <span className={`rs-swatch rs-swatch-${p}`} aria-hidden="true" />
                    <span>{paletteLabel(p)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="rs-sheet-group">
              <div className="rs-mini-label">{t('settings.appearance.sliderSpeedHeading')}</div>
              <div className="rs-pill-strip">
                {SLIDER_SPEEDS.map(sp => (
                  <button
                    key={sp}
                    type="button"
                    className={`rs-opt-pill${sliderPref.speed === sp ? ' on' : ''}`}
                    onClick={() => { haptic(); setReasoningSlider({ speed: sp }) }}
                  >
                    {speedLabel(sp)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Sheet>
      )}
      <Section title={t('settings.appearance.emptyBg')}>
        <div className="ebg-preview-slot">
          <EmptyBgPreview pref={emptyBgPref} />
        </div>
        <Row
          icon="sparkles"
          tone="gold"
          title={t('settings.appearance.emptyBgStyle')}
          sub={emptyBgSub}
          trailing={(
            <div className="rs-row-right">
              <span className="rs-style-tag">{currentEmptyBg.badge}</span>
              <div className="rs-stepper" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  className="rs-step-btn"
                  aria-label={t('settings.appearance.emptyBgPrev')}
                  onClick={() => { haptic(); stepEmptyBgStyle(-1) }}
                >
                  <Icon n="left" size={14} />
                </button>
                <button
                  type="button"
                  className="rs-step-btn"
                  aria-label={t('settings.appearance.emptyBgNext')}
                  onClick={() => { haptic(); stepEmptyBgStyle(1) }}
                >
                  <Icon n="right" size={14} />
                </button>
              </div>
            </div>
          )}
          onClick={() => setEmptyBgOpen(true)}
        />
      </Section>
      {emptyBgOpen && (
        <Sheet title={t('settings.appearance.emptyBg')} onClose={() => setEmptyBgOpen(false)}>
          <div className="ebg-sheet-preview">
            <EmptyBgPreview pref={emptyBgPref} />
          </div>
          <div className="sheet-scroll rs-sheet">
            <div className="rs-sheet-group">
              <div className="rs-mini-label">{t('settings.appearance.emptyBgStylesHeading')} ({EMPTY_BG_STYLES.length})</div>
              <div className="rs-style-grid">
                {EMPTY_BG_STYLES.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    className={`rs-style-tile${emptyBgPref.style === s.id ? ' on' : ''}`}
                    onClick={() => { haptic(); setEmptyBg({ style: s.id }) }}
                  >
                    <span className="rs-tile-name">{s.badge}</span>
                    <span className="rs-tile-glyphs">{s.preview}</span>
                  </button>
                ))}
              </div>
            </div>
            {currentEmptyBg.animated && (
              <div className="rs-sheet-group">
                <div className="rs-mini-label">{t('settings.appearance.emptyBgMotionHeading')}</div>
                <div className="rs-pill-strip rs-pill-strip-2">
                  {EMPTY_BG_MOTIONS.map(m => (
                    <button
                      key={m}
                      type="button"
                      className={`rs-opt-pill${emptyBgPref.motion === m ? ' on' : ''}`}
                      onClick={() => { haptic(); setEmptyBg({ motion: m }) }}
                    >
                      {emptyBgMotionLabel(m)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {emptyBgPref.style !== 'off' && (
              <div className="rs-sheet-group">
                <div className="rs-mini-label">{t('settings.appearance.emptyBgPresenceHeading')}</div>
                <div className="rs-pill-strip">
                  {EMPTY_BG_PRESENCES.map(p => (
                    <button
                      key={p}
                      type="button"
                      className={`rs-opt-pill${emptyBgPref.presence === p ? ' on' : ''}`}
                      onClick={() => { haptic(); setEmptyBg({ presence: p }) }}
                    >
                      {emptyBgPresenceLabel(p)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Sheet>
      )}
      <Section title={t('settings.appearance.textSize')} footer={t('settings.appearance.textSizeFooter', { pct: Math.round(phone * 100) })}>
        <div className="size-preview">{t('settings.appearance.textSizePreview')}</div>
        <Segmented<TextSize>
          className="seg-text"
          options={[{ value: 'phone' as TextSize, label: t('settings.appearance.phoneDefault') }, ...TEXT_SIZES.map(v => ({ value: v as TextSize, label: `${Math.round(v * 100)}%` }))]}
          value={choice == null ? 'phone' : (TEXT_SIZES.find(v => Math.abs(v - scale) < 0.01) ?? 1)}
          onChange={v => {
            const picked = v === 'phone' ? null : v
            setChoice(picked)
            setState({ textScale: chooseTextScale(picked) })
          }}
        />
      </Section>
      <Section title={t('settings.appearance.language')}>
        <SelectRow
          icon="globe"
          tone="blue"
          title={t('settings.appearance.language')}
          sub={langChoice === 'system' ? t('settings.lang.followPhoneValue', { lang: langNativeName(resolveLang('system')) }) : undefined}
          options={langOptions}
          value={langChoice}
          onChange={v => setLang(v as LangChoice)}
        />
      </Section>
      <Section title={t('settings.section.effects')}>
        <ToggleRow icon="sparkles" tone="purple" title={t('settings.appearance.glassEffects')} on={glass} onChange={setGlass} />
        <div className="set-row static">
          <span className="set-text">
            <span className="set-title">{t('settings.appearance.animations')}</span>
            <span className="set-sub">{motionSub}</span>
          </span>
        </div>
        <Segmented options={motionOptions} value={motion} onChange={setMotionLevel} />
        <ScrubVibrationSlider />
      </Section>
      <Section title={t('settings.section.chatScreen')}>
        <div className="set-row static">
          <span className="set-text">
            <span className="set-title">{t('settings.appearance.modelBar')}</span>
            <span className="set-sub">{modelBarSub}</span>
          </span>
        </div>
        <Segmented options={modelBarOptions} value={modelBar} onChange={setModelBarMode} />
      </Section>
    </>
  )
}

// ── screen: the main page (attention cards, two sections of rows), each row opening its own page ─

type Page = SettingsPageId
/** Where Back goes from a page (every other page goes back to the main page). */
const PARENT: Partial<Record<Page, Page>> = { stt: 'voice', add: 'models', keys: 'models', memory: 'hermes', config: 'hermes' }
/** The pages that apply to one bot (`scope`): with several bots their top bar names it (BotTag). */
const BOT_PAGES = new Set<Page>(['models', 'add', 'keys', 'connectors', 'hermes', 'config'])

/** One attention card on the main page: an icon, a title, one line and one button. Shown only while its condition is true. */
function AttentionCard({ tone, icon, title, line, action, primary, onAction }: { tone: 'gold' | 'red'; icon: IconName; title: string; line: string; action: string; primary?: boolean; onAction: () => void }) {
  return (
    <div className={`attn-card attn-${tone}`} role="group" aria-label={title}>
      <IconChip tone={tone}>{icon}</IconChip>
      <div className="attn-text">
        <div className="attn-title">{title}</div>
        <div className="attn-line">{line}</div>
        <button className={`btn attn-btn${primary ? ' primary' : ''}`} onClick={() => { haptic(); onAction() }}>
          {action}
        </button>
      </div>
    </div>
  )
}

/** The main page's attention cards, most urgent first: no model connected, Hermux offline, an update ready. No new polling:
 *  the model check is the setup check's own question (`useModelReady`, model-ready.ts), asked once when the page opens and
 *  again when the connection opens; the update check is the one the update row always made when Settings opened (at most
 *  once a minute). Connect a model opens Add a provider directly (Back from there goes to Models). */
function AttentionCards({ go }: { go: (p: Page) => void }) {
  const { t } = useLang()
  const conn = useStore(s => s.conn)
  const u = useUpdate()
  const hasModel = useModelReady({ fresh: true })
  useEffect(() => {
    void checkForUpdate()
  }, [])
  const online = conn === 'open'
  const update = u.phase === 'available' || u.phase === 'permission' || u.phase === 'downloading' || u.phase === 'installing'
  if (online && hasModel !== false && !update) return null
  return (
    <div className="attn-list">
      {online && hasModel === false && (
        <AttentionCard tone="gold" icon="sparkles" title={t('setup.connectModel')} line={t('settings.attention.connectModelLine')} action={t('settings.page.add')} primary onAction={() => go('add')} />
      )}
      {!online && (
        <AttentionCard
          tone="red"
          icon="warning"
          title="Hermux is offline"
          line={conn === 'connecting' ? 'Connecting…' : 'Chats and settings can’t reach it right now.'}
          action="Reconnect"
          onAction={() => {
            reconnectNow()
            toast('Reconnecting…')
          }}
        />
      )}
      {update && u.latest && (
        <div className="attn-card attn-update set-card" role="group" aria-label={`Update to ${u.latest}`}>
          <UpdateRow />
        </div>
      )}
    </div>
  )
}

function Hub({ go, pick }: { go: (p: Page) => void; pick: (e: SettingsEntry) => void }) {
  const { locale, t } = useLang()
  const [q, setQ] = useState('')
  // The names from the running Hermes (connectors, providers, config options, skills, bots) load when a search starts.
  const [liveN, setLiveN] = useState(0)
  const searching = q.trim() !== ''
  useEffect(() => (searching ? loadLiveSettings(() => setLiveN(n => n + 1)) : undefined), [searching])
  const hits = useMemo(() => searchSettings(q), [q, liveN, locale])
  const activeProf = useStore(s => s.profiles.find(p => p.name === s.profile))
  const model = useStore(s => s.defaultModel) || activeProf?.model || ''
  const modelProvider = (activeProf?.provider || '').replace(/^custom:/, '')
  const [theme] = useState<Theme>(savedTheme)
  const [access] = useState<Access>(defaultAccess)
  const hermesMode = useApprovalsMode({ fresh: true })
  const notify = useNotifyState()
  const themeName =
    theme === 'default'
      ? t('settings.appearance.themeDefault')
      : theme === 'oled'
        ? t('settings.appearance.themeOled')
        : theme === 'light'
          ? t('settings.appearance.themeLight')
          : t('settings.appearance.themeSystem')
  const search = (
    <label className="set-search">
      <span aria-hidden="true"><Icon n="search" /></span>
      <input placeholder={t('settings.searchPlaceholder')} aria-label={t('settings.searchPlaceholder')} value={q} autoCapitalize="off" autoCorrect="off" onChange={e => setQ(e.target.value)} />
      {q && <button className="set-search-clear" aria-label={t('settings.clearSearch')} onClick={() => setQ('')}><Icon n="close" /></button>}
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
    <div className="set-main">
      {search}
      <AttentionCards go={go} />
      <Section title={t('settings.section.hermux')}>
        <Row
          icon="sparkles"
          tone="blue"
          title={t('settings.page.models')}
          value={
            model ? (
              <span className="inline-brand">
                <ModelLogo model={model} provider={modelProvider} size={14} fallback="none" />
                <span className="inline-brand-text">{model}</span>
              </span>
            ) : (
              t('settings.hub.noneYet')
            )
          }
          chevron
          onClick={() => go('models')}
        />
        <Row icon="plug" tone="teal" title={t('settings.page.connectors')} sub={t('settings.hub.connectorsSub')} chevron onClick={() => go('connectors')} />
        <Row icon="wand" tone="gold" title={t('settings.page.skills')} sub={t('settings.hub.skillsSub')} chevron onClick={() => go('skills')} />
        <Row icon="sliders" tone="purple" title={t('settings.page.hermes')} sub={t('settings.hub.behaviourSub')} chevron onClick={() => go('hermes')} />
        <Row icon="shield" tone="green" title={t('settings.page.access')} value={accessSummary(access, hermesMode) || undefined} chevron onClick={() => go('access')} />
      </Section>
      <Section title={t('settings.section.thisApp')}>
        <Row icon="palette" tone="purple" title={t('settings.page.appearance')} value={themeName} chevron onClick={() => go('appearance')} />
        <Row icon="speaker" tone="teal" title={t('settings.page.voice')} sub={t('settings.hub.voiceSub')} chevron onClick={() => go('voice')} />
        <Row icon="bell" tone="blue" title={t('settings.page.notifications')} value={notifyChoicesAvailable() ? notifySummary(notify) : undefined} chevron onClick={() => go('notifications')} />
        <Row icon="info" tone="gray" title={t('settings.page.about')} value={appVersion()} chevron onClick={() => go('about')} />
      </Section>
    </div>
  )
}

/** Models: one page for the model a bot thinks with. Bot chips (only with several bots), "New chats use" (the bot's model;
 *  the picker, with "Set one model for all bots" when there are several), "Connected" (one row per connected provider,
 *  opening its sheet), the gold "Add a provider", "If the model fails" (the fallback list, folded) and a dim "All keys".
 *  With nothing connected and no working model, one sentence stands where the model and the providers would be. */
function ModelsPage({ go, scope, setScope, rotation, bump }: { go: (p: Page) => void; scope: string; setScope: (v: string) => void; rotation: number; bump: () => void }) {
  const { t } = useLang()
  const profiles = useStore(s => s.profiles)
  const prof = profiles.find(p => p.name === scope)
  const ready = useModelReady({ fresh: true })
  const cat = useCatalog(scope)
  const [pick, setPick] = useState(false)
  const [all, setAll] = useState(false)
  const several = profiles.length > 1
  const none = cat.data != null && !cat.data.some(e => e.connected) && ready === false
  const target = all ? '*' : scope
  const label = all ? t('settings.models.allBots') : prof ? profileLabel(prof) : scope
  const provider = (prof?.provider || '').replace(/^custom:/, '')
  return (
    <div className="models-page">
      {several && <ProfileChips value={scope} onChange={setScope} />}
      {none ? (
        <div className="models-empty">{t('settings.models.empty')}</div>
      ) : (
        <>
          <Section title={t('settings.models.newChatsUse')}>
            <Row
              icon={prof?.model && resolveModelBrand(prof.model, provider) ? <ModelLogo model={prof.model} provider={provider} size={18} /> : 'sparkles'}
              tone={prof?.model && resolveModelBrand(prof.model, provider) ? 'gray' : 'blue'}
              title={prof?.model || t('settings.models.noModelSet')}
              sub={provider || undefined}
              chevron
              onClick={() => setPick(true)}
            />
          </Section>
          <ProviderListView cat={cat} profile={scope} part="connected" onChange={() => { bump(); recheckModel() }} onPicked={() => void loadProfiles()} />
        </>
      )}
      <div className="models-add">
        <button className="btn primary block" onClick={() => { haptic(); go('add') }}>
          <Icon n="plus" /> {t('settings.page.add')}
        </button>
      </div>
      <FallbackSection key={scope} profile={scope} version={rotation} />
      <div className="models-keys">
        <Section>
          <Row icon="key" tone="gray" title={t('settings.models.allKeys')} chevron onClick={() => go('keys')} />
        </Section>
      </div>
      {pick && (
        <ModelPicker
          profile={scope}
          target={label}
          allBots={several ? { on: all, onChange: setAll } : undefined}
          onClose={() => setPick(false)}
          onPick={async (p, model, effort) => {
            const ok = await forProfiles(target, n => setProfileModel(n, p, model, effort))
            await loadProfiles()
            if (ok) toastNewChats(all ? t('settings.models.newChatsAllBotsUse', { model }) : t('welcome.newChatsUse', { model }))
          }}
        />
      )}
    </div>
  )
}

/** Add a provider: the catalog minus what is connected (Sign in with an account you have, Use an API key, Your own
 *  server). A provider opens its sheet; with no model yet, a successful connect opens the model picker for that provider at
 *  once, and choosing a model ends on Models. */
function AddProviderPage({ scope, setScope, go, bump }: { scope: string; setScope: (v: string) => void; go: (p: Page) => void; bump: () => void }) {
  const { t } = useLang()
  const several = useStore(s => s.profiles.length > 1)
  const ready = useModelReady()
  const prof = useStore(s => s.profiles.find(p => p.name === scope))
  return (
    <>
      {several && <ProfileChips value={scope} onChange={setScope} />}
      <ProviderList
        key={scope}
        profile={scope}
        part="add"
        needsModel={() => ready === false || !prof?.model}
        onChange={() => { bump(); recheckModel() }}
        onPicked={() => {
          void loadProfiles()
          go('models')
        }}
      />
      <div className="set-foot pad">{t('settings.addProvider.footer')}</div>
    </>
  )
}

/** Access & privacy: what Hermux may do and read, and what the app keeps on this phone. Each row is the component it was
 *  on the main page, moved as it is, with its own lock, request and confirmation. */
function AccessPage({ openApprovalsMode }: { openApprovalsMode: () => void }) {
  const { t } = useLang()
  const hermesMode = useApprovalsMode({ fresh: true })
  const note = isLooseApprovals(hermesMode) ? approvalsModeNote(hermesMode) : null
  return (
    <>
      <Section title={t('settings.section.approvals')}>
        <DefaultAccessRow hermesMode={hermesMode} openApprovalsMode={openApprovalsMode} />
        {note && (
          <Row
            icon="sliders"
            tone={hermesMode === 'off' ? 'red' : 'gold'}
            iconState
            title={note.title}
            sub={note.sub}
            value={note.value}
            chevron
            onClick={openApprovalsMode}
          />
        )}
        <ApprovalLockRow />
      </Section>
      <PhoneDataSection />
      <BgAppsSection />
      <Section title={t('settings.section.keptOnPhone')}>
        <DiagRows />
        <StatsRow />
      </Section>
    </>
  )
}

/** About & help: updates, help, versions, the developer rows, backup and Uninstall last. */
function AboutPage() {
  const { t } = useLang()
  const conn = useStore(s => s.conn)
  const bootLine = useBootSummary()
  // The open chat knows the version; without one, the health check (/api/status) does.
  const hermesVersion = useStore(s => s.active?.info?.version || s.health?.version || '')
  const connLabel = conn === 'open' ? t('settings.connection.connected') : conn === 'connecting' ? t('settings.connection.connecting') : t('settings.connection.offline')
  return (
    <>
      <Section title={t('settings.section.updates')}>
        <Row title={t('settings.about.app')} value={appVersion()} />
        <UpdateRow />
        <WhatsNewRow />
      </Section>
      <Section title={t('settings.section.help')}>
        <ReportRow />
        <Row icon="check" tone="teal" title={t('settings.connection.setupCheck')} chevron onClick={() => setState({ screen: 'setup' })} />
        <Row icon="signal" tone="green" title={t('settings.connection.status')} value={connLabel} chevron onClick={() => setState({ sheet: 'status' })} />
        <Row icon="refresh" tone="blue" title={t('settings.connection.reconnect')} onClick={() => { reconnectNow(); toast(t('settings.connection.reconnecting')) }} />
      </Section>
      <Section title={t('settings.section.versions')}>
        <HermesRow version={hermesVersion ? `v${String(hermesVersion).replace(/^v/, '')}` : '—'} />
        <PluginRow />
      </Section>
      <Section title={t('settings.section.developer')}>
        <Row title={t('settings.about.lastStartup')} sub={bootLine || t('settings.about.notMeasured')} />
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

/** Phone data for the agent (docs/decisions/phone-data-read-only.md): one master switch and one per kind. Turning one on is
 *  decided in the shell (screen lock, then Android's permission); this only asks and shows the answer. Hidden outside the
 *  app, in an older shell, and until the feature is switched on in the build. */
const PHONE_KINDS: { kind: string; icon: string; tone: 'blue' | 'green' | 'gold' | 'teal' | 'purple' | 'gray'; title: string; sub: string }[] = [
  { kind: 'contacts', icon: 'users', tone: 'blue', title: 'Contacts', sub: 'Names, phone numbers and email addresses' },
  { kind: 'calendar', icon: 'calendar', tone: 'green', title: 'Calendar', sub: 'Event titles, times, places and short notes' },
  { kind: 'calls', icon: 'phoneCall', tone: 'teal', title: 'Call log', sub: 'Who called, when, for how long, and whether you answered' },
  { kind: 'sms', icon: 'chat', tone: 'purple', title: 'Messages (SMS)', sub: 'Text messages: who, when and what they say' },
  { kind: 'location', icon: 'mapPin', tone: 'gold', title: 'Location (approximate)', sub: 'Roughly where the phone is (a city block or so)' },
  { kind: 'photos', icon: 'image', tone: 'gray', title: 'Latest photos', sub: 'Date, size and dimensions only. Never the pictures' }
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
      <ToggleRow icon="lock" tone="purple" title={t('settings.phoneData.master')} on={master} onChange={v => void set('master', v)} />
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
          <Row icon="settings" tone="gray" title="Allow it in Android settings" sub="Android won’t show the question. Open app info and allow it under Permissions. For Call log and Messages, if the phone offers “Allow restricted settings” there, allow that first" chevron onClick={() => phoneDataOpenSettings()} />
        )}
      </Collapse>
      {(overflowed || lost) && (
        <>
          {lost && <Row icon="warning" tone="gold" iconState title="Some chats may not be remembered" sub="Everything stays protected until you Forget." />}
          {!lost && (
          <Row
            icon="warning"
            tone="gold"
            iconState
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
            icon="trash"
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
        <ToggleRow icon="phone" tone="teal" title={t('settings.bgApps.allowSensitive')} sub={t('settings.bgApps.allowSensitiveSub')} on={cfg.allow_sensitive} onChange={v => void set(v)} />
      ) : (
        <Row icon="phone" tone="gray" title={t('settings.bgApps.allowSensitive')} sub={cfg.reason || t('settings.bgApps.unavailable')} />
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
      icon="upload"
      tone={u.phase === 'available' ? 'gold' : 'blue'}
      iconState={u.phase === 'available'}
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
      icon="puzzle"
      tone={row.tone}
      iconState={row.tone !== 'blue'}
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
        icon="note"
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
  const sub = mismatch ? mismatchLine(app.phase === 'available' ? app.latest : null) : undefined
  return <Row icon="health" tone={mismatch ? 'gold' : 'teal'} iconState={mismatch} title={t('settings.about.hermuxAgent')} value={version} sub={sub} />
}

export function SettingsScreen({ onUse }: { onUse?: (text: string) => void } = {}) {
  useLang()
  const current = useStore(s => s.profile)
  const opened = useStore(s => s.screenProfile)
  const [start] = useState(takeSettingsStart) // opened on a page from elsewhere (the chat's model sheet, the empty chat, the Auto picker)
  const [page, setPage] = useState<Page>(() => start?.page || (opened ? 'keys' : 'hub'))
  const [closeFrom, setCloseFrom] = useState<Page | null>(start?.back === 'close' ? start.page : null) // Back here closes Settings
  const [configQuery, setConfigQuery] = useState(() => (start?.page === 'config' ? start.query || '' : ''))
  const [configBack, setConfigBack] = useState<Page | null>(null)
  const [scope, setScope] = useState(opened || current)
  const [rotation, setRotation] = useState(0) // bumped when a provider changed: the fallback list re-reads its key status
  const [slot, setSlot] = useState<HTMLElement | null>(null) // the Memory page's Add button goes in the top bar
  useEffect(() => {
    void loadProfiles()
  }, [])
  // A chosen search result: open its page, then flash its row once it is drawn (some pages fill in after a request).
  const [target, setTarget] = useState<{ find: string; n: number } | null>(null)
  const pick = (en: SettingsEntry) => {
    if (en.screen) return setState({ screen: en.screen, screenProfile: null })
    if (en.query) return openConfig(en.query, 'hub')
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
  useEffect(() => {
    if (closeFrom && page !== closeFrom) setCloseFrom(null) // moved on (to Models after a pick): Back goes up as usual
    if (configBack && page !== 'config') setConfigBack(null)
  }, [page, closeFrom, configBack])
  const openConfig = (query = '', from: Page | null = null) => {
    setConfigQuery(query)
    setConfigBack(from)
    setPage('config')
  }
  const back = () => {
    if (closeFrom === page) return closeScreen()
    if (page === 'config' && configBack) {
      const to = configBack
      setConfigBack(null)
      setPage(to)
      return
    }
    setPage(PARENT[page] || 'hub')
  }
  // Back on a page returns to the page it was opened from (PARENT, or Access & privacy when opened from there), else the main page; on the page Settings was opened on
  // from the chat, it closes Settings and the chat is there again.
  useBackHandler(back, page !== 'hub')
  const bump = () => setRotation(v => v + 1)
  return (
    <ScreenShell
      className="set-screen"
      rubberBand
      resetKey={page}
      title={pageName(page)}
      onBack={page === 'hub' ? undefined : back}
      actions={page === 'memory' || page === 'skills' ? <span className="lib-actions" ref={setSlot} /> : BOT_PAGES.has(page) ? <BotTag profile={scope} /> : undefined}
    >
      {page === 'hub' && <Hub go={setPage} pick={pick} />}
      {page === 'appearance' && <AppearancePage />}
      {page === 'voice' && <VoiceSettings openStt={() => setPage('stt')} />}
      {page === 'stt' && <SttSettings />}
      {page === 'models' && <ModelsPage go={setPage} scope={scope} setScope={setScope} rotation={rotation} bump={bump} />}
      {page === 'add' && <AddProviderPage go={setPage} scope={scope} setScope={setScope} bump={bump} />}
      {page === 'keys' && <KeysTab scope={scope} setScope={setScope} />}
      {page === 'connectors' && <ConnectorsPage scope={scope} setScope={setScope} />}
      {page === 'skills' && (
        <EmbeddedShell.Provider value={{ slot }}>
          <SkillsScreen onUse={t => onUse?.(t)} />
        </EmbeddedShell.Provider>
      )}
      {page === 'hermes' && <HermesSettingsPage scope={scope} setScope={setScope} openMemory={() => setPage('memory')} openAdvanced={() => openConfig()} />}
      {page === 'memory' && (
        <EmbeddedShell.Provider value={{ slot }}>
          <MemoryScreen />
        </EmbeddedShell.Provider>
      )}
      {page === 'config' && <ConfigTab scope={scope} setScope={setScope} initialQuery={configQuery} />}
      {page === 'access' && (
        <AccessPage
          openApprovalsMode={() => {
            setScope(current)
            openConfig('approvals.mode', 'access')
          }}
        />
      )}
      {page === 'about' && <AboutPage />}
      {page === 'notifications' && <NotificationsPage />}
    </ScreenShell>
  )
}
