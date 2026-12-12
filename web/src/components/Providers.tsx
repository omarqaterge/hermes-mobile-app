// Connecting Hermes to a model provider: a searchable list of every provider the phone's Hermes supports (its own
// provider catalog, read at runtime: see providers.ts), each with "Paste API key" and/or "Sign in", plus your own
// OpenAI-compatible server. Used by the first-run model step (Connect.tsx WelcomeBody) and Settings → Model providers.
//
// Writes go through the dashboard REST routes Hermes Desktop uses, scoped with ?profile=: keys → PUT/DELETE /api/env
// (the profile's .env), sign-ins → /api/providers/oauth (device code in the app; Claude in Termux via the bridge's
// signInTermux, the existing entry point), own servers → /api/providers/custom-endpoints. Keys only ever travel in a
// JSON body, never in a URL, and are never logged.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, qs } from '../api'
import { copyText, haptic, openExternal, signInTermux } from '../bridge'
import { confirmDialog, promptDialog } from '../dialog'
import { errText, loadDefaultModel } from '../gateway'
import { buildCatalog, connectedText, matches, methods, showFields, type Account, type Endpoint, type EnvRow, type Field, type Preset, type ProviderEntry, type SignIn } from '../providers'
import { toast } from '../store'
import { DeviceLoginSheet, cliFor, type OAuthProvider } from './Connect'
import { KeyPoolSection } from './Rotation'
import { ClaudeSignInSheet, afterSignIn, loadPool, withPoolStatus } from './SignIn'
import { Sheet, Status, useLoader } from './Screens'
import { ModelPicker, setProfileModel } from './Settings'
import { Row, Section, SelectRow } from './ui'
import { modelsChanged } from '../modelcache'
import { clearProviderUsageCache, findProviderUsage, type ProviderUsageEntry } from '../provider-usage'
import { InlineProviderUsage, ProviderUsageCard, useProviderUsage } from './ProviderUsage'
import { t as tr, useLang } from '../i18n'

const loadCatalog = async (profile: string) => {
  const p = qs({ profile })
  const [env, oauth, ends, pool] = await Promise.all([
    api<Record<string, EnvRow>>('GET', `/api/env?${p}`, undefined, { profile: false }),
    api<{ providers: Account[] }>('GET', `/api/providers/oauth?${p}`, undefined, { profile: false }).catch(() => ({ providers: [] as Account[] })),
    api<{ endpoints?: Endpoint[] }>('GET', `/api/providers/custom-endpoints?${p}`, undefined, { profile: false }).catch(() => ({ endpoints: [] as Endpoint[] })),
    // A Claude login lives only in the credential pool: /api/providers/oauth keeps saying not signed in (SignIn.tsx).
    loadPool(profile).catch(() => ({}))
  ])
  return buildCatalog(env, withPoolStatus(oauth.providers, pool), ends.endpoints || [])
}

const OWN: Preset = { name: '', base_url: '', needs_key: false }

/** Every provider for one profile. `onChange` after anything was connected or removed; `onPicked` after a model was picked. */
export function ProviderList({ profile, onChange, onPicked }: { profile: string; onChange?: () => void; onPicked?: () => void }) {
  const { t } = useLang()
  const { data, error, loading, reload } = useLoader(() => loadCatalog(profile), [profile])
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [custom, setCustom] = useState<Preset | null>(null)
  const waitingTermux = useRef(false)

  const changed = () => {
    modelsChanged()
    clearProviderUsageCache()
    reload()
    onChange?.()
    void loadDefaultModel()
  }

  // Back from Termux (Claude sign-in): see whether the login landed, and say so.
  useEffect(() => {
    const on = () => {
      if (document.visibilityState !== 'visible' || !waitingTermux.current) return
      waitingTermux.current = false
      void loadCatalog(profile)
        .then(list => {
          if (list.find(x => x.id === 'anthropic')?.connected) {
            toast(tr('providers.claudeSignedIn'))
            afterSignIn()
          } else toast(tr('providers.claudeNotSignedIn'), 'error', 6000)
        })
        .catch(() => {})
        .finally(changed)
    }
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, onChange, profile])

  const list = data || []
  const shown = useMemo(() => list.filter(e => matches(e, q)), [list, q])
  const connected = shown.filter(e => e.connected)
  const popular = shown.filter(e => !e.connected && e.rank < 100)
  const rest = shown.filter(e => !e.connected && e.rank >= 100)
  const open = openId ? list.find(e => e.id === openId) || null : null
  const anyConnected = list.some(e => e.connected)
  const usage = useProviderUsage(profile, { enabled: anyConnected })
  const hasAnyQuota = Boolean(usage.data?.providers.some(p => p.available && (p.windows.length > 0 || p.details.length > 0)))

  const tap = (e: ProviderEntry) => {
    if (e.preset && !e.endpoint) return setCustom(e.preset)
    setOpenId(e.id)
  }
  const row = (e: ProviderEntry) => {
    const pUsage = e.connected ? findProviderUsage(usage.data?.providers, e.slugs) : null
    return (
      <Row
        key={e.id}
        title={
          <span className="key-line">
            <span className={e.connected ? 'dot-set' : 'dot-unset'} />
            <span>{e.name}</span>
          </span>
        }
        sub={
          e.connected ? (
            <>
              <span>{connectedText(e)}</span>
              {pUsage && <InlineProviderUsage entry={pUsage} />}
            </>
          ) : (
            e.blurb
          )
        }
        value={e.connected ? undefined : methods(e)}
        chevron
        onClick={() => tap(e)}
      />
    )
  }

  return (
    <div className="providers">
      <label className="set-search">
        <span aria-hidden="true">🔍</span>
        <input placeholder={t('providers.searchPlaceholder')} value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <Status loading={loading} error={error} empty={!loading && !error && !shown.length} emptyText={t('providers.empty')} onRetry={reload} />
      {connected.length > 0 && (
        <>
          {hasAnyQuota && (
            <div className="usage-list-bar">
              <button className="usage-refresh-btn" aria-label={t('usage.refreshAria')} onClick={usage.refresh} disabled={usage.refreshing}>
                {usage.refreshing ? t('common.refreshing') : t('providers.refreshQuota')}
              </button>
            </div>
          )}
          <Section title={t('providers.connectedCount', { count: connected.length })}>{connected.map(row)}</Section>
        </>
      )}
      {popular.length > 0 && <Section title={t('providers.popular')}>{popular.map(row)}</Section>}
      {rest.length > 0 && <Section title={q.trim() ? t('providers.more') : t('providers.allCount', { count: rest.length })}>{rest.map(row)}</Section>}
      {data && (
        <Section title={t('providers.ownServer')} footer={t('providers.ownServerFooter')}>
          <Row icon="＋" tone="gold" title={t('providers.addEndpoint')} sub={t('providers.addEndpointSub')} chevron onClick={() => setCustom(OWN)} />
        </Section>
      )}
      {open && (
        <ProviderSheet
          entry={open}
          profile={profile}
          usage={findProviderUsage(usage.data?.providers, open.slugs)}
          usageLoading={usage.loading}
          usageRefreshing={usage.refreshing}
          onRefreshUsage={usage.refresh}
          onClose={() => setOpenId(null)}
          onChanged={changed}
          onTermux={() => (waitingTermux.current = true)}
          onPicked={() => {
            setOpenId(null)
            onPicked?.()
          }}
        />
      )}
      {custom && (
        <EndpointSheet
          preset={custom}
          profile={profile}
          onClose={() => setCustom(null)}
          onSaved={() => {
            setCustom(null)
            changed()
          }}
        />
      )}
    </div>
  )
}

/** One provider: its sign-ins, its API key, its quota, its other settings, then the model picker for it. */
function ProviderSheet({
  entry: e,
  profile,
  usage,
  usageLoading,
  usageRefreshing,
  onRefreshUsage,
  onClose,
  onChanged,
  onTermux,
  onPicked
}: {
  entry: ProviderEntry
  profile: string
  usage: ProviderUsageEntry | null
  usageLoading: boolean
  usageRefreshing: boolean
  onRefreshUsage: () => void
  onClose: () => void
  onChanged: () => void
  onTermux: () => void
  onPicked: () => void
}) {
  const { t } = useLang()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [device, setDevice] = useState<OAuthProvider | null>(null)
  const [claude, setClaude] = useState(false)
  const [picking, setPicking] = useState(false)
  const [more, setMore] = useState(showFields(e))
  const p = qs({ profile })

  const putEnv = (name: string, value: string) => api('PUT', `/api/env?${p}`, { key: name, value }, { profile: false })
  const delEnv = (name: string) => api('DELETE', `/api/env?${p}`, { key: name }, { profile: false })
  const run = (what: Promise<unknown>, ok: string) => {
    setBusy(true)
    return what
      .then(() => {
        toast(ok)
        modelsChanged() // the chat's model picker fetches its live list again on its next open
        onChanged()
        return true
      })
      .catch(err => {
        toast(errText(err), 'error', 6000)
        return false
      })
      .finally(() => setBusy(false))
  }

  const saveKey = () => {
    if (!e.key) return
    haptic()
    void run(putEnv(e.key.env, key.trim()), t('providers.toast.connected', { name: e.name })).then(ok => ok && setKey(''))
  }
  const removeField = (f: Field) =>
    void confirmDialog({ title: t('providers.confirm.removeFieldTitle', { env: f.env }), message: t('providers.confirm.removeFieldMsg'), confirmLabel: t('common.remove'), danger: true }).then(ok => ok && run(delEnv(f.env), t('providers.toast.removed', { name: f.env })))
  const editField = (f: Field) =>
    void promptDialog({ title: f.env, message: f.description || undefined, value: f.secret ? '' : f.preview, placeholder: f.secret ? t('providers.placeholder.pasteHere') : t('providers.placeholder.value'), confirmLabel: t('common.save') }).then(v => {
      if (v == null) return
      void run(v ? putEnv(f.env, v) : delEnv(f.env), v ? t('providers.toast.saved', { name: f.env }) : t('providers.toast.removed', { name: f.env }))
    })

  const signIn = (s: SignIn) => {
    haptic()
    const a = s.account
    if (s.kind === 'device') return setDevice(a as OAuthProvider)
    if (s.kind === 'termux' && a.id === 'anthropic') return setClaude(true) // in the app; Termux is its fallback
    termux(s)
  }
  const termux = (s: SignIn) => {
    const a = s.account
    // Sign-ins are shared across all profiles via the default home's auth store.
    if (s.kind === 'termux' && signInTermux(a.id, 'default')) {
      onTermux()
      toast(t('providers.toast.termuxSteps'))
      return
    }
    void copyText(cliFor(a as OAuthProvider, 'default'))
    toast(
      s.kind === 'termux'
        ? t('providers.toast.termuxFailed')
        : t('providers.toast.commandCopied'),
      s.kind === 'termux' ? 'error' : 'info',
      8000
    )
  }
  const signOut = (s: SignIn) => {
    haptic()
    // Clear from default (the shared auth store); also clear a named profile if an older plugin kept a local copy.
    const id = encodeURIComponent(s.account.id)
    const call =
      profile && profile !== 'default'
        ? api('DELETE', `/api/providers/oauth/${id}?${qs({ profile: 'default' })}`, undefined, { profile: false }).catch(err =>
            api('DELETE', `/api/providers/oauth/${id}?${p}`, undefined, { profile: false }).catch(() => {
              throw err
            })
          )
        : api('DELETE', `/api/providers/oauth/${id}?${p}`, undefined, { profile: false })
    void run(call, t('providers.toast.signedOut', { label: s.label }))
  }
  const removeEndpoint = () =>
    void confirmDialog({ title: t('providers.confirm.removeEndpointTitle', { name: e.name }), message: t('providers.confirm.removeEndpointMsg'), confirmLabel: t('common.remove'), danger: true }).then(
      ok => ok && e.endpoint && run(api('DELETE', `/api/providers/custom-endpoints/${encodeURIComponent(e.endpoint.id)}?${p}`, undefined, { profile: false }), t('providers.toast.removed', { name: e.name })).then(done => done && onClose())
    )

  const extra = e.fields.length > 0
  return (
    <>
    <Sheet title={e.name} onClose={onClose}>
      <div className="sheet-scroll">
        <div className="dim small pad">{e.connected ? connectedText(e) : e.blurb}</div>
        {e.connected && (usage || (usageLoading && e.slugs.some(s => ['openai-codex', 'anthropic', 'openrouter', 'nous'].includes(s)))) && (
          <Section title={t('context.accountQuota')}>
            <div className="usage-sheet-pad">
              <ProviderUsageCard
                entry={usage}
                loading={usageLoading}
                refreshing={usageRefreshing}
                onRefresh={onRefreshUsage}
              />
            </div>
          </Section>
        )}
        {e.endpoint && (
          <Section title={t('providers.sheet.endpoint')}>
            <Row title={t('providers.sheet.address')} sub={<span className="mono small">{e.endpoint.base_url}</span>} />
            {e.endpoint.model && <Row title={t('modelPicker.title')} sub={e.endpoint.model} />}
            <Row title={t('providers.method.apiKey')} sub={e.endpoint.has_api_key ? t('providers.sheet.savedInEnv') : t('providers.sheet.none')} />
            <Row title={t('providers.sheet.removeEndpoint')} danger onClick={removeEndpoint} />
          </Section>
        )}
        {e.signIns.length > 0 && (
          <Section title={t('providers.method.signIn')} footer={e.signIns.some(s => s.kind === 'command' && !s.on) ? t('providers.sheet.signInFooter') : undefined}>
            {e.signIns.map(s => (
              <Row
                key={s.account.id}
                title={s.label}
                sub={s.on ? (s.account.status?.source_label ? t('providers.status.signedInSource', { source: s.account.status.source_label }) : t('providers.status.signedIn')) : s.kind === 'command' ? <span className="mono small">{s.account.cli_command}</span> : s.kind === 'termux' ? (s.account.id === 'anthropic' ? t('providers.sheet.signInHereOrTermux') : t('providers.sheet.signInOpensTermux')) : t('providers.sheet.signInCode')}
                trailing={
                  s.on ? (
                    s.account.disconnectable ? (
                      <button className="btn" disabled={busy} onClick={() => signOut(s)}>
                        {t('providers.sheet.signOut')}
                      </button>
                    ) : undefined
                  ) : (
                    <button className={s.kind === 'command' ? 'btn' : 'btn primary'} onClick={() => signIn(s)}>
                      {s.kind === 'command' ? t('providers.sheet.copyCommand') : t('providers.method.signIn')}
                    </button>
                  )
                }
              />
            ))}
          </Section>
        )}
        {e.key && (
          <Section title={t('providers.method.apiKey')} footer={t('providers.sheet.apiKeyFooter', { env: e.key.env, name: e.name })}>
            {e.key.set && (
              <Row
                title={t('providers.sheet.savedKey')}
                sub={<span className="mono small">{e.key.preview || t('providers.status.set')}</span>}
                trailing={
                  <button className="btn" disabled={busy} onClick={() => e.key && removeField(e.key)}>
                    {t('common.remove')}
                  </button>
                }
              />
            )}
            <div className="provider-key">
              <input className="mono" type="password" autoComplete="off" value={key} onChange={ev => setKey(ev.target.value)} placeholder={e.key.set ? t('providers.sheet.replaceKeyPlaceholder') : t('providers.sheet.pasteKeyPlaceholder')} aria-label={t('providers.sheet.apiKeyAria', { name: e.name })} />
              <button className="btn primary" disabled={busy || !key.trim()} onClick={saveKey}>
                {t('common.save')}
              </button>
            </div>
            {e.url && <Row title={t('providers.sheet.getKey')} sub={hostOf(e.url)} onClick={() => openExternal(e.url)} />}
          </Section>
        )}
        <KeyPoolSection entry={e} profile={profile} onChanged={onChanged} providerUsage={usage} />
        {extra && !more && <Row title={t('providers.sheet.moreSettings')} sub={t('providers.sheet.moreSettingsSub')} chevron onClick={() => setMore(true)} />}
        {extra && more && (
          <Section title={t('settings.title')}>
            {e.fields.map(f => (
              <Row
                key={f.env}
                title={<span className="mono small">{f.env}</span>}
                sub={f.set ? f.preview || t('providers.status.set') : f.description || t('providers.sheet.notSet')}
                chevron={!f.secret}
                trailing={
                  f.secret ? (
                    <button className="btn" disabled={busy} onClick={() => removeField(f)}>
                      {t('common.remove')}
                    </button>
                  ) : undefined
                }
                onClick={f.secret ? undefined : () => editField(f)}
              />
            ))}
          </Section>
        )}
        {!e.key && !e.signIns.length && !e.endpoint && e.url && <Row title={t('providers.sheet.docsLink')} sub={hostOf(e.url)} onClick={() => openExternal(e.url)} />}
      </div>
      <div className="sheet-actions">
        <button className="btn primary block" disabled={!e.connected} onClick={() => { haptic(); setPicking(true) }}>
          {e.connected ? t('composer.chooseModel') : t('providers.sheet.connectFirst')}
        </button>
      </div>
    </Sheet>
      {claude && (
        <ClaudeSignInSheet
          profile={profile}
          onClose={() => setClaude(false)}
          onDone={() => {
            setClaude(false)
            afterSignIn()
            onChanged()
          }}
          onTermux={() => {
            setClaude(false)
            const s = e.signIns.find(x => x.kind === 'termux' && x.account.id === 'anthropic')
            if (s) termux(s)
          }}
        />
      )}
      {device && (
        <DeviceLoginSheet
          provider={device}
          profile={profile}
          onClose={() => setDevice(null)}
          onDone={() => {
            setDevice(null)
            onChanged()
          }}
        />
      )}
      {picking && (
        <ModelPicker
          profile={profile}
          target={t('welcome.newChats')}
          refresh
          only={e.slugs}
          onClose={() => setPicking(false)}
          onPick={async (provider, model, effort) => {
            await setProfileModel(profile, provider, model, effort)
            toast(t('welcome.newChatsUse', { model }))
            onPicked()
          }}
        />
      )}
    </>
  )
}

interface Validate {
  ok?: boolean
  message?: string
  models?: string[]
  resolved_base_url?: string
}

/** An OpenAI-compatible server (Mistral, Groq, Ollama presets, or your own): address + key, ask it for its models, save. */
function EndpointSheet({ preset, profile, onClose, onSaved }: { preset: Preset; profile: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang()
  const [name, setName] = useState(preset.name)
  const [url, setUrl] = useState(preset.base_url)
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[] | null>(null)
  const [model, setModel] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const body = () => ({ name: name.trim(), base_url: url.trim(), model: model.trim(), ...(key.trim() ? { api_key: key.trim() } : {}) })

  const find = () => {
    haptic()
    setBusy(true)
    setNote('')
    api<Validate>('POST', '/api/providers/custom-endpoints/validate', body(), { profile: false })
      .then(r => {
        const ids = r.models || []
        setModels(ids)
        if (r.resolved_base_url) setUrl(r.resolved_base_url)
        if (ids.length && !ids.includes(model)) setModel(ids[0])
        setNote(r.message || (ids.length === 1 ? t('providers.endpoint.foundOne') : ids.length > 1 ? t('providers.endpoint.foundMany', { count: ids.length }) : t('providers.endpoint.noModels')))
      })
      .catch(err => setNote(errText(err)))
      .finally(() => setBusy(false))
  }
  const save = () => {
    haptic()
    setBusy(true)
    api('POST', `/api/providers/custom-endpoints?${qs({ profile })}`, { ...body(), discover_models: true, ...(models?.length ? { models } : {}) }, { profile: false })
      .then(() => {
        toast(t('providers.toast.connected', { name: name.trim() }))
        onSaved()
      })
      .catch(err => toast(errText(err), 'error', 6000))
      .finally(() => setBusy(false))
  }
  const ready = name.trim() && /^https?:\/\/\S+$/.test(url.trim()) && model.trim() && (!preset.needs_key || key.trim())

  return (
    <Sheet title={preset.name ? t('providers.endpoint.connectTitle', { name: preset.name }) : t('providers.endpoint.ownTitle')} onClose={onClose}>
      <div className="sheet-scroll">
        {!preset.base_url && <div className="dim small pad">{t('providers.endpoint.intro')}</div>}
        <label className="field">
          <span>{t('providers.endpoint.name')}</span>
          <input value={name} onChange={ev => setName(ev.target.value)} placeholder={t('providers.endpoint.namePlaceholder')} />
        </label>
        <label className="field">
          <span>{t('providers.endpoint.address')}</span>
          <input className="mono" inputMode="url" autoCapitalize="off" autoCorrect="off" value={url} onChange={ev => setUrl(ev.target.value)} placeholder="http://192.168.1.20:8000/v1" />
        </label>
        <label className="field">
          <span>{preset.needs_key ? t('providers.method.apiKey') : t('providers.endpoint.apiKeyOptional')}</span>
          <input className="mono" type="password" autoComplete="off" value={key} onChange={ev => setKey(ev.target.value)} placeholder={t('providers.placeholder.pasteHere')} />
        </label>
        {preset.key_url && (
          <button className="btn" onClick={() => openExternal(preset.key_url!)}>
            {t('providers.sheet.getKey')}
          </button>
        )}
        <button className="btn block" disabled={busy || !/^https?:\/\/\S+$/.test(url.trim())} onClick={find}>
          {t('providers.endpoint.findModels')}
        </button>
        {note && <div className="dim small pad">{note}</div>}
        {models && models.length > 0 ? (
          <Section>
            <SelectRow title={t('providers.endpoint.defaultModel')} options={models.map(m => ({ value: m, label: m }))} value={model} onChange={setModel} />
          </Section>
        ) : (
          <label className="field">
            <span>{t('modelPicker.title')}</span>
            <input className="mono" autoCapitalize="off" autoCorrect="off" value={model} onChange={ev => setModel(ev.target.value)} placeholder="e.g. mistral-large-latest" />
          </label>
        )}
        <div className="dim small">{t('providers.endpoint.footer')}</div>
      </div>
      <div className="sheet-actions">
        <button className="btn primary" disabled={busy || !ready} onClick={save}>
          {t('common.save')}
        </button>
      </div>
    </Sheet>
  )
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}
