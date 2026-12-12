import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { CommandsCatalogResult, GoalSnapshot, ModelOptionsResult } from '@hermes/shared/gateway-contract.generated'
import { canRestoreFile, checkpointDiff, folderLabel, hunksOnly, listCheckpoints, reasonLabel, restoreCheckpoint, restoreLines, restoreSummary, type CheckpointFolder, type DiffFile, type Snapshot } from '../checkpoints'
import { REASONING_EFFORT_VALUES } from '@hermes/shared/reasoning-effort'
import { deleteSession, compressChat, errText, goalAction, reconnectNow, renameSession, renameStored, resumeSession, rpc, setModel, setReasoning, undoLast } from '../gateway'
import { chatListChanged } from '../chatsnapshot'
import { openCanvas, useCanvas } from '../canvas'
import { confirmDialog } from '../dialog'
import { Title, keepBranch, plainTitle } from './Title'
import { autoReadFor, hasChatOverride, setAutoReadFor, setDraftRead, useAutoRead, useDraftAutoRead } from '../voice'
import { checkHealth, dotState, type Health } from '../health'
import { setState, toast, useStore } from '../store'
import { copyText, haptic, setupFix, setupState, shareText } from '../bridge'
import { api } from '../api'
import { shizukuRow } from '../statusrows'
import type { PhoneAccess } from '../setupflow'
import { refreshLogins } from '../api'
import { chatMarkdown } from '../export'
import { isFav, toggleFav, useFavs } from '../favs'
import { addCustom, customCandidate, isCustom, removeCustom, useCustoms, withCustoms } from '../custommodels'
import { useSheetDrag } from './useSheetDrag'
import { DiffView } from './Diff'
import { useBackHandler } from '../backstack'
import { Spinner } from './Spinner'
import { fmtCost } from '../ctxring'
import { openReport } from './Report'
import { LoadError } from './Screens'
import { LOAD_LIMIT_MS, timeLimit } from '../timelimit'
import { LOGIN_LIMIT_MS, cachedModels, liveOnce, refreshDue, refreshing, saveModels, slim, visibleModels, type ModelList } from '../modelcache'
import { findProviderUsage } from '../provider-usage'
import { ProviderUsageCard, useProviderUsage } from './ProviderUsage'
import { useLang } from '../i18n'

function Shell({ title, children, onClose }: { title: string; children: React.ReactNode; onClose?: () => void }) {
  const close = onClose ?? (() => setState({ sheet: null }))
  const drag = useSheetDrag(close)
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet tall" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        {children}
      </div>
    </div>
  )
}

export function ModelSheet() {
  const { t } = useLang()
  const active = useStore(s => s.active)
  const profile = useStore(s => s.profile)
  // The list shown last time, at once (Hermes takes seconds to build it on a phone); Hermes's answer replaces it.
  const [data, setData] = useState<ModelList | null>(() => cachedModels(profile))
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const [updating, setUpdating] = useState(() => refreshing(profile))
  const [tries, setTries] = useState(0) // Try again / Refresh: load once more
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const forced = useRef(false)
  const workingRef = useRef(Boolean(active?.running))
  workingRef.current = Boolean(active?.running)
  useEffect(() => {
    let gone = false
    let live = false // a live list arrived: a later plain read (maybe staler) must not replace it
    setErr('')
    // A plain open reads Hermes's disk cache of each provider's catalog (stale after a new login or new models).
    // No answer within LOAD_LIMIT_MS ends in an error with Try again; a late answer still fills the list.
    const plain = rpc<ModelOptionsResult>('model.options', { session_id: active?.runtimeId })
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
    // The live list (every catalog fetched again) only when the last one is old, or when asked: it is slow on a phone.
    // While a reply is streaming (`working`), defer automatic background live refresh so it never competes for proot
    // CPU/radio; manual Refresh (`forced`) always runs immediately, and an already-running refresh is rejoined.
    const working = workingRef.current
    if (forced.current || refreshing(profile) || (!working && refreshDue(profile))) {
      forced.current = false
      setUpdating(true)
      liveOnce(profile, () =>
        // An expired subscription token is renewed first, so the live list has that provider's models; a dashboard that
        // doesn't answer holds it for LOGIN_LIMIT_MS at most.
        timeLimit(refreshLogins(profile), LOGIN_LIMIT_MS)
          .catch(() => null)
          .then(() => rpc<ModelOptionsResult>('model.options', { session_id: active?.runtimeId, refresh: true }))
      )
        .then(list => {
          if (gone) return
          live = true
          setData(list)
          setErr('')
        })
        .catch(() => {})
        .finally(() => !gone && setUpdating(false))
    }
    return () => {
      gone = true
    }
  }, [active?.runtimeId, profile, tries])
  const again = (live: boolean) => {
    haptic()
    forced.current = live
    setTries(n => n + 1)
  }
  const currentModel = active?.info.model || data?.model
  const currentProvider = active?.info.provider || data?.provider
  const quota = useProviderUsage(profile, { provider: currentProvider || undefined, enabled: Boolean(currentProvider) })
  const quotaEntry = findProviderUsage(quota.data?.providers, currentProvider)
  const defaultEffort = useStore(s => s.defaultEffort)
  const effort = active?.info.reasoning_effort || defaultEffort || 'medium'
  const touched = useRef(false) // a level picked in this sheet wins over the medium reset on a model switch
  const customs = useCustoms()
  // Connected providers (current first) with the model ids typed in earlier added to their lists. A provider whose
  // catalog lists nothing stays here: it can still take a typed id.
  const connected = useMemo(() => {
    const isCur = (p: { slug: string; is_current?: boolean | null }) => Number(Boolean(p.is_current) || p.slug === currentProvider?.replace(/^custom:/, ''))
    return withCustoms((data?.providers || []).filter(p => p.authenticated !== false || p.is_current), customs).sort((a, b) => isCur(b) - isCur(a))
  }, [data, customs, currentProvider])
  const providers = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return connected
      .map(p => ({ ...p, models: (p.models || []).filter(m => !needle || m.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle)) }))
      .filter(p => p.models.length)
  }, [connected, q])
  // A typed id no provider lists: offer it under every connected provider (Hermes Desktop's "Custom model").
  const typed = data ? customCandidate(q, connected) : null
  const favs = useFavs()
  // Starred models first, in the order starred; only those this profile can use now (and that match the search).
  const favRows = useMemo(
    () => favs.flatMap(f => {
      const p = providers.find(x => x.slug === f.p)
      return p && p.models.includes(f.m) ? [{ p, m: f.m }] : []
    }),
    [favs, providers]
  )
  const pick = (slug: string, m: string, remember = false) => {
    haptic()
    // A new chat's switch waits for its agent (~2 s); a send meanwhile waits for the switch.
    setState({ sheet: null })
    setModel(slug, m, touched.current ? undefined : defaultEffort || 'medium')
      .then(() => remember && addCustom(slug, m))
      .catch(x => toast(errText(x), 'error'))
  }
  const row = (p: (typeof providers)[number], m: string, sub?: string) => {
    const on = m === currentModel && (p.slug === currentProvider || `custom:${p.slug}` === currentProvider)
    const starred = isFav(favs, p.slug, m)
    return (
      <div key={`${p.slug}/${m}`} className={`row model-row${on ? ' on' : ''}`}>
        <button className="model-pick" onClick={() => pick(p.slug, m)}>
          <span className="model-name">
            {on ? '● ' : ''}
            {m}
          </span>
          {sub && <span className="dim model-sub">{sub}</span>}
        </button>
        {!sub && isCustom(customs, p.slug, m) && (
          <button
            className="star-btn"
            aria-label={`Forget ${m}`}
            onClick={() => {
              haptic()
              removeCustom(p.slug, m)
            }}
          >
            ✕
          </button>
        )}
        <button
          className={`star-btn${starred ? ' starred' : ''}`}
          aria-label={starred ? `Unstar ${m}` : `Star ${m}`}
          aria-pressed={starred}
          onClick={() => {
            haptic()
            toggleFav(p.slug, m)
          }}
        >
          {starred ? '★' : '☆'}
        </button>
      </div>
    )
  }
  return (
    <Shell title={t('modelPicker.title')}>
      <div className="effort-row">
        {REASONING_EFFORT_VALUES.map(e => (
          <button
            key={e}
            className={`pill${e === effort ? ' on' : ''}`}
            onClick={() => {
              haptic()
              touched.current = true
              setReasoning(e).catch(x => toast(errText(x), 'error'))
            }}
          >
            {e}
          </button>
        ))}
      </div>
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
        {err && !data && <LoadError error={err} onRetry={() => again(false)} />}
        {!data && !err && <div className="dim pad">{t('modelPicker.loading')}</div>}
        {quotaEntry?.available && (quotaEntry.windows.length > 0 || quotaEntry.details.length > 0) && (
          <ProviderUsageCard entry={quotaEntry} compact />
        )}
        {favRows.length > 0 && (
          <div className="group fav-group">
            <div className="group-title">{t('modelPicker.favourites')}</div>
            {favRows.map(({ p, m }) => row(p, m, p.name))}
          </div>
        )}
        {providers.map(p => {
          const isCurProvider = p.slug === currentProvider || `custom:${p.slug}` === currentProvider
          const vis = visibleModels(p.models, {
            searching: Boolean(q.trim()),
            expanded: Boolean(expanded[p.slug]),
            currentModel: isCurProvider ? currentModel : null
          })
          return (
            <div key={p.slug} className="group">
              <div className="group-title">
                {p.name}
                {p.free_tier ? <span className="tag">{t('modelPicker.free')}</span> : null}
              </div>
              {vis.models.map(m => row(p, m))}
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
          <div className="group typed-group">
            <div className="group-title">{t('modelPicker.useTyped', { typed })}</div>
            {connected.map(p => (
              <div key={p.slug} className="row model-row">
                <button className="model-pick" aria-label={`Use ${typed} with ${p.name}`} onClick={() => pick(p.slug, typed, true)}>
                  <span className="model-name">{typed}</span>
                  <span className="dim model-sub">{p.name}</span>
                </button>
              </div>
            ))}
          </div>
        )}
        {data && !q && providers.length > 0 && (
          <div className="dim small pad model-foot">
            {t('modelPicker.missingHint')}
          </div>
        )}
      </div>
    </Shell>
  )
}

export function CommandsSheet({ onPick }: { onPick: (cmd: string) => void }) {
  const [data, setData] = useState<CommandsCatalogResult | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    rpc<CommandsCatalogResult>('commands.catalog').then(setData).catch(e => toast(errText(e), 'error'))
  }, [])
  const needle = q.trim().toLowerCase()
  const cats = (data?.categories || []).map(c => ({
    name: c.name,
    pairs: (c.pairs || []).filter(([cmd, desc]) => !needle || cmd.toLowerCase().includes(needle) || (desc || '').toLowerCase().includes(needle))
  }))
  const skills = Object.entries(data?.skills || {}).filter(([n]) => !needle || n.toLowerCase().includes(needle))
  return (
    <Shell title="Commands">
      <input className="search" placeholder="Search commands and skills…" value={q} onChange={e => setQ(e.target.value)} autoFocus />
      <div className="sheet-scroll">
        {!data && <div className="dim pad">Loading…</div>}
        {cats
          .filter(c => c.pairs.length)
          .map(c => (
            <div key={c.name} className="group">
              <div className="group-title">{c.name}</div>
              {c.pairs.map(([cmd, desc]) => (
                <button key={cmd} className="row cmd" onClick={() => onPick(cmd.startsWith('/') ? cmd : `/${cmd}`)}>
                  <span className="mono">{cmd.startsWith('/') ? cmd : `/${cmd}`}</span>
                  <span className="dim">{desc}</span>
                </button>
              ))}
            </div>
          ))}
        {skills.length > 0 && (
          <div className="group">
            <div className="group-title">Skills ({skills.length})</div>
            {skills.slice(0, 200).map(([name, meta]) => (
              <button key={name} className="row cmd" onClick={() => onPick(`/${name.replace(/^\/+/, '')}`)}>
                <span className="mono">/{name.replace(/^\/+/, '')}</span>
                <span className="dim">{String((meta as { description?: string })?.description || '')}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Shell>
  )
}

/** The header ⋮: things you can do to this chat (rename, pin, archive, undo, details, delete). */
export function ChatMenuSheet() {
  const { t } = useLang()
  const active = useStore(s => s.active)
  const running = useStore(s => s.active?.running ?? false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(plainTitle(active?.title))
  const drag = useSheetDrag(() => setState({ sheet: null }))
  const reading = useAutoRead(active?.storedId)
  const canvasCount = useCanvas(c => c.docs.length)
  if (!active) return null
  const id = active.storedId
  const close = () => setState({ sheet: null })
  const act = (fn: () => void) => () => {
    haptic()
    close()
    fn()
  }
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet session-menu" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title session-menu-title">
          <Title text={active.title} fallback={t('drawer.newChat')} />
        </div>
        {editing ? (
          <form
            className="rename-row"
            onSubmit={e => {
              e.preventDefault()
              close()
              renameStored(id, keepBranch(active.title, draft.trim()))
                .then(() => toast('Renamed'))
                .catch(err => toast(errText(err), 'error'))
            }}
          >
            <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} placeholder={t('chatMenu.chatTitle')} />
            <button className="btn" type="submit">
              {t('common.save')}
            </button>
          </form>
        ) : (
          <div className="menu-list">
            <button className="menu-item" onClick={act(() => setState({ find: { q: '', i: 0 } }))}>
              <span className="mi-icon">🔍</span>
              {t('chatMenu.searchInChat')}
            </button>
            <button className="menu-item" onClick={() => setEditing(true)}>
              <span className="mi-icon">✏️</span>
              {t('chatMenu.rename')}
            </button>
            <button
              className="menu-item"
              onClick={act(() => {
                setAutoReadFor(id, !reading)
                toast(!reading ? 'Reading every reply aloud in this chat' : 'Read-aloud off for this chat')
              })}
            >
              <span className="mi-icon gold">🔊</span>
              <span className="mi-text">
                {t('chatMenu.readAloud')}
                <span className="mi-sub">
                  {reading ? t('common.on') : t('common.off')}
                  {hasChatOverride(id) ? ' · this chat only' : autoReadFor(id) ? ' · all chats' : ''}
                </span>
              </span>
            </button>
            <button className="menu-item" onClick={act(() => openCanvas())}>
              <span className="mi-icon gold">🗒</span>
              <span className="mi-text">
                {t('chatMenu.canvas')}
                <span className="mi-sub">{canvasCount ? `${canvasCount} document${canvasCount === 1 ? '' : 's'}` : t('chatMenu.canvasSub')}</span>
              </span>
            </button>
            <button
              className="menu-item"
              onClick={act(() => {
                if (!shareText(plainTitle(active.title) || 'Chat', chatMarkdown(active))) toast('Copied as Markdown (sharing works in the phone app)')
              })}
            >
              <span className="mi-icon">📤</span>
              <span className="mi-text">
                {t('chatMenu.shareChat')}
                <span className="mi-sub">{t('chatMenu.shareChatSub')}</span>
              </span>
            </button>
            <button className="menu-item" onClick={() => setState({ sheet: 'rollback' })}>
              <span className="mi-icon">⏪</span>
              <span className="mi-text">
                {t('chatMenu.fileCheckpoints')}
                <span className="mi-sub">{t('chatMenu.fileCheckpointsSub')}</span>
              </span>
            </button>
            <button className="menu-item" disabled={running} onClick={act(() => void undoLast())}>
              <span className="mi-icon">↶</span>
              {t('chatMenu.undoLastTurn')}
            </button>
            <button className="menu-item" onClick={() => setState({ sheet: 'session-actions' })}>
              <span className="mi-icon">ℹ️</span>
              {t('chatMenu.chatDetails')}
            </button>
            <button
              className="menu-item danger"
              onClick={act(() => {
                void confirmDialog({ title: `Delete “${plainTitle(active.title) || 'this chat'}”?`, message: 'The whole conversation is removed. This cannot be undone.', danger: true }).then(ok => {
                  if (ok)
                    deleteSession(id)
                      .then(() => {
                        chatListChanged()
                        toast('Deleted')
                      })
                      .catch(err => toast(errText(err), 'error'))
                })
              })}
            >
              <span className="mi-icon red">🗑</span>
              {t('common.delete')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** The header ⋮ on the empty new-chat screen: only what makes sense before the first message. */
export function DraftMenuSheet() {
  const { t } = useLang()
  const reading = useDraftAutoRead()
  const drag = useSheetDrag(() => setState({ sheet: null }))
  const close = () => setState({ sheet: null })
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet session-menu" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title session-menu-title">{t('drawer.newChat')}</div>
        <div className="menu-list">
          <button
            className="menu-item"
            onClick={() => {
              haptic()
              close()
              setDraftRead(!reading)
              toast(!reading ? 'This chat will read every reply aloud' : 'Read-aloud off for this chat')
            }}
          >
            <span className="mi-icon gold">🔊</span>
            <span className="mi-text">
              {t('chatMenu.readAloud')}
              <span className="mi-sub">{reading ? t('common.on') : t('common.off')} · applies once the chat starts</span>
            </span>
          </button>
          <button className="menu-item" onClick={() => setState({ sheet: 'model' })}>
            <span className="mi-icon">🤖</span>
            {t('chatMenu.changeModel')}
          </button>
        </div>
        <div className="dim pad small">{t('chatMenu.draftHint')}</div>
      </div>
    </div>
  )
}

/** Chat details (from the ⋮ menu): read-only facts. Rename / undo / delete live in the ⋮ menu itself. */
export function SessionActionsSheet() {
  const { t } = useLang()
  const active = useStore(s => s.active)
  if (!active) return null
  const u = active.usage
  return (
    <Shell title={t('chatMenu.chatDetails')}>
      <div className="sheet-scroll">
        <div className="kv">
          <div>Title</div>
          <div>{plainTitle(active.title) || '—'}</div>
          <div>Model</div>
          <div>{active.info.model || '—'}</div>
          <div>Provider</div>
          <div>{active.info.provider || '—'}</div>
          <div>Profile</div>
          <div>{active.profile}</div>
          <div>Working dir</div>
          <div className="mono small">{active.info.cwd || '—'}</div>
          {u && (
            <>
              <div>Tokens</div>
              <div>
                {(u.input ?? 0).toLocaleString()} in · {(u.output ?? 0).toLocaleString()} out
              </div>
              {u.context_percent != null && (
                <>
                  <div>Context</div>
                  <div>{t('context.usedPct', { pct: Math.round(u.context_percent) })}</div>
                </>
              )}
              {u.cost_usd != null && (
                <>
                  <div>Cost</div>
                  <div>${u.cost_usd.toFixed(4)}</div>
                </>
              )}
            </>
          )}
          <div>Session id</div>
          <button className="mono small link-like" onClick={() => void copyText(active.storedId).then(() => toast('Copied'))}>
            {active.storedId}
          </button>
        </div>
      </div>
    </Shell>
  )
}

// ── backend status ────────────────────────────────────────

const STATE_WORD: Record<string, string> = { error: 'Offline', closed: 'Offline', idle: 'Offline', connecting: 'Connecting', ok: 'OK', connected: 'Connected', running: 'Running', degraded: 'Degraded', fatal: 'Failed' }
const word = (s?: string) => (s ? STATE_WORD[s] || s.replace(/_/g, ' ') : '—')
const tone = (s?: string) => (!s ? '' : /^(ok|connected|running)$/.test(s) ? 'ok' : /fatal|error|down|stopped/.test(s) ? 'err' : 'warn')
const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000)
  return s < 5 ? 'just now' : s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`
}

function Row({ label, value, state, note, onClick }: { label: string; value: string; state?: string; note?: string | null; onClick?: () => void }) {
  return (
    <div className="status-row" {...(onClick ? { role: 'button', tabIndex: 0, onClick, style: { cursor: 'pointer' } } : {})}>
      <span className={`conn-dot ${state || ''}`} />
      <div className="status-main">
        <div className="status-label">{label}</div>
        {note ? <div className="status-note">{note}</div> : null}
      </div>
      <div className="status-value">{value}</div>
    </div>
  )
}

export function StatusSheet() {
  const conn = useStore(s => s.conn)
  const detail = useStore(s => s.connDetail)
  const h = useStore(s => s.health) as Health | null
  const [busy, setBusy] = useState(false)
  // What Hermes can do with Shizuku: undefined = asking, null = no answer. One call per open / "Check again"; a late answer after close is dropped.
  const [shz, setShz] = useState<PhoneAccess['shizuku'] | null | undefined>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])
  const refresh = () => {
    setBusy(true)
    setShz(undefined)
    void checkHealth().finally(() => setBusy(false))
    void api<PhoneAccess>('GET', '/api/plugins/hermes-mobile/phone-access', undefined, { profile: false })
      .then(p => (p && typeof p.shizuku === 'string' ? p.shizuku : null), () => null)
      .then(v => alive.current && setShz(v))
  }
  useEffect(refresh, [])
  const shRow = shizukuRow(setupState(), shz)
  const dot = dotState(conn, h)
  const headline =
    dot === 'ok' ? 'Everything is working' : dot === 'wait' ? 'Connecting to Hermux…' : dot === 'err' ? 'Hermux is offline' : 'Hermux is up, with problems'
  const mem = h?.memory
  return (
    <Shell title="Backend status">
      <div className="sheet-scroll">
        <div className={`status-hero ${dot}`}>
          <span className={`conn-dot big ${dot}`} />
          <div>
            <div className="status-headline">{headline}</div>
            <div className="dim small">
              {h ? `Checked ${ago(h.checkedAt)}` : 'Checking…'}
              {h?.version ? ` · Hermux agent v${h.version}` : ''}
            </div>
          </div>
        </div>
        <Row
          label="Connection"
          value={conn === 'open' ? (h?.pingMs != null ? `${h.pingMs} ms` : 'Connected') : word(conn)}
          state={conn === 'open' ? 'ok' : conn === 'connecting' ? 'wait' : 'err'}
          note={conn === 'open' ? 'Live link to Hermux on this phone' : detail || null}
        />
        <Row label="Dashboard" value={h?.error ? 'Unreachable' : word(h?.components?.dashboard?.status || (h ? 'ok' : undefined))} state={h?.error ? 'err' : tone(h?.components?.dashboard?.status || 'ok')} note={h?.error ? "Can't reach Hermux's dashboard on the phone" : null} />
        {h?.active_agents != null && <Row label="Agents running" value={String(h.active_agents)} state={h.active_agents ? 'wait' : 'ok'} />}
        {mem && (
          <Row
            label="Memory"
            value={mem.system_available_mb != null ? `${(mem.system_available_mb / 1024).toFixed(1)} GB free` : word(mem.pressure)}
            state={tone(mem.pressure)}
            note={mem.swap_used_mb ? `${(mem.swap_used_mb / 1024).toFixed(1)} GB swap in use` : null}
          />
        )}
        {h?.disk && <Row label="Storage" value={h.disk.free_mb != null ? `${Math.round(h.disk.free_mb / 1024)} GB free` : word(h.disk.pressure)} state={tone(h.disk.pressure)} />}
        {shRow && (
          <Row
            label="Shizuku"
            value={shRow.value}
            state={shRow.state}
            note={shRow.note}
            onClick={
              shRow.fix === 'open-shizuku'
                ? () => setupFix('open-shizuku')
                : shRow.fix === 'setup'
                  ? () => setState({ sheet: null, screen: 'setup' })
                  : undefined
            }
          />
        )}
        <div className="sheet-actions col">
          <button className="btn primary" disabled={busy} onClick={refresh}>
            {busy ? 'Checking…' : 'Check again'}
          </button>
          <button
            className="btn"
            onClick={() => {
              haptic()
              reconnectNow()
              toast('Reconnecting…')
            }}
          >
            Reconnect / start Hermux
          </button>
          {dot !== 'ok' && dot !== 'wait' && (
            <button className="btn" onClick={() => { setState({ sheet: null }); openReport() }}>
              Report a problem
            </button>
          )}
          <button className="btn" onClick={() => setState({ sheet: null, screen: 'setup' })}>
            Setup check
          </button>
        </div>
      </div>
    </Shell>
  )
}

const when = (ts?: string) => {
  if (!ts) return ''
  const d = new Date(/^\d+(\.\d+)?$/.test(ts) ? Number(ts) * 1000 : ts)
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Hermes snapshots a folder before it edits a file there (once per turn). This lists the snapshots this chat
 * caused, grouped by folder, with what changed since each one, and restores a folder or one file. */
export function RollbackSheet() {
  const a = useStore(s => s.active)
  const [folders, setFolders] = useState<CheckpointFolder[] | null>(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState<{ workdir: string; snap: Snapshot } | null>(null)
  const [diff, setDiff] = useState<DiffFile[] | null>(null)
  const [diffErr, setDiffErr] = useState('')
  const [busy, setBusy] = useState(false)
  useBackHandler(() => setOpen(null), open != null)
  const load = () => {
    if (!a) return
    listCheckpoints(a.storedId)
      .then(setFolders)
      .catch(e => setErr(errText(e)))
  }
  useEffect(load, [a?.storedId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setDiff(null)
    setDiffErr('')
    if (!a || !open) return
    checkpointDiff(a.storedId, open.workdir, open.snap.id)
      .then(setDiff)
      .catch(e => setDiffErr(errText(e)))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return null
  const restore = async (only = '') => {
    if (!open || !diff || busy) return
    const lines = restoreLines(diff, only)
    const ok = await confirmDialog({
      title: only ? `Restore ${only}?` : 'Restore this folder?',
      message: only
        ? `It goes back to how it was at ${when(open.snap.date)}.`
        : `${folderLabel(open.workdir)} goes back to ${when(open.snap.date)}. Files you changed yourself are kept; the chat itself stays as it is.`,
      list: lines,
      icon: '↺',
      confirmLabel: lines.length === 1 ? 'Restore 1 file' : `Restore ${lines.length} files`,
      danger: true
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await restoreCheckpoint(a.storedId, open.workdir, open.snap.id, only)
      const sum = restoreSummary(r, only)
      toast(sum.text, sum.warn ? 'warn' : 'info', 5000)
      setOpen(null)
      load() // Hermes snapshotted the state before the restore: the list changed
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  const snap = open?.snap
  return (
    <Shell title={snap ? `Snapshot · ${when(snap.date)}` : 'File checkpoints'}>
      <div className="sheet-scroll">
        {err ? (
          <div className="dim pad">{err}</div>
        ) : !folders ? (
          <div className="dim pad">
            <Spinner small /> Loading…
          </div>
        ) : open && snap ? (
          <>
            <button className="menu-item" onClick={() => setOpen(null)}>
              <span className="mi-icon">‹</span>
              All checkpoints
            </button>
            <div className="dim small pad">
              {folderLabel(open.workdir)} · before this chat edited {snap.files.join(', ')}. Changed since then:
            </div>
            {diffErr ? (
              <div className="dim pad">{diffErr}</div>
            ) : !diff ? (
              <div className="dim pad">
                <Spinner small /> Loading…
              </div>
            ) : diff.length === 0 ? (
              <div className="dim pad">Nothing changed since this snapshot.</div>
            ) : (
              diff.map(f => (
                <div key={f.file} className="cp-file">
                  <div className="cp-file-head">
                    <span className={`cp-status ${f.status}`}>{f.status === 'added' ? 'new' : f.status === 'deleted' ? 'deleted' : 'changed'}</span>
                    <span className="cp-name">{f.file}</span>
                    <span className="dim small">
                      +{f.added} −{f.removed}
                    </span>
                    {snap.files.includes(f.file) && canRestoreFile(diff, f.file) && diff.length > 1 && (
                      <button className="btn" disabled={busy} onClick={() => void restore(f.file)}>
                        Restore file
                      </button>
                    )}
                  </div>
                  <DiffView text={hunksOnly(f.diff)} />
                </div>
              ))
            )}
            {diff && diff.length > 0 && (
              <button
                className="btn danger block rollback-go"
                disabled={busy}
                // One changed file: put exactly that file back. Several: Hermes's safe folder restore (keeps your own edits).
                onClick={() => void restore(diff.length === 1 && canRestoreFile(diff, diff[0].file) ? diff[0].file : '')}
              >
                {busy ? 'Restoring…' : diff.length === 1 ? `Restore ${diff[0].file}` : `Restore these ${diff.length} files`}
              </button>
            )}
          </>
        ) : folders.length === 0 ? (
          <div className="dim pad">No checkpoints yet. Hermux snapshots a folder before this chat first edits a file in it, once per turn.</div>
        ) : (
          folders.map(f => (
            <div key={f.workdir}>
              <div className="cp-folder" title={f.workdir}>
                {folderLabel(f.workdir)}
              </div>
              {f.snapshots.map((c, i) => (
                <button key={c.id} className="menu-item" onClick={() => setOpen({ workdir: f.workdir, snap: c })}>
                  <span className="mi-icon">⏺</span>
                  <span className="mi-text">
                    <span>
                      {when(c.date)}
                      {i === 0 && <span className="cp-latest"> · latest</span>}
                    </span>
                    <span className="mi-sub">
                      {reasonLabel(c.reason)} · {c.files.join(', ')}
                    </span>
                  </span>
                </button>
              ))}
              {f.pruned > 0 && (
                <div className="dim small pad">
                  {f.pruned} older snapshot{f.pruned === 1 ? '' : 's'} pruned (Hermux keeps 20 per folder)
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </Shell>
  )
}

const CONTRACT_LABELS: [keyof GoalSnapshot['contract'], string][] = [
  ['outcome', 'Outcome'],
  ['verification', 'Verification'],
  ['constraints', 'Constraints'],
  ['boundaries', 'Boundaries'],
  ['stop_when', 'Stop when']
]

/** The chat's goal (Hermes's /goal): its contract and subgoals, with Pause / Resume and Clear. Opened from the goal line in the status bar. */
export function GoalSheet({ goal, onClose }: { goal: GoalSnapshot; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  useBackHandler(onClose, true)
  const paused = goal.status === 'paused'
  const run = async (action: 'goal.pause' | 'goal.resume' | 'goal.clear') => {
    if (busy) return
    setBusy(true)
    haptic()
    try {
      await goalAction(action)
    } finally {
      setBusy(false)
    }
  }
  const clear = async () => {
    const ok = await confirmDialog({ title: 'Clear this goal?', confirmLabel: 'Clear', danger: true })
    if (ok) {
      await run('goal.clear')
      onClose()
    }
  }
  const rows = CONTRACT_LABELS.filter(([k]) => goal.contract?.[k])
  return (
    <Shell title="Goal" onClose={onClose}>
      <div className="sheet-scroll">
        <div className="kv">
          <div>Goal</div>
          <div>{goal.title}</div>
          <div>Status</div>
          <div>{goal.status}{goal.paused_reason ? ` (${goal.paused_reason})` : ''}</div>
          <div>Turns</div>
          <div>{goal.turns_used} of {goal.max_turns}</div>
          {rows.map(([k, label]) => (
            <Fragment key={k}>
              <div>{label}</div>
              <div>{goal.contract[k]}</div>
            </Fragment>
          ))}
          {goal.last_verdict ? (
            <>
              <div>Last verdict</div>
              <div>{goal.last_verdict}</div>
            </>
          ) : null}
          {goal.last_reason ? (
            <>
              <div>Reason</div>
              <div>{goal.last_reason}</div>
            </>
          ) : null}
        </div>
        {goal.subgoals?.length > 0 && (
          <>
            <div className="dim small goal-sub-head">Subgoals</div>
            <ul className="goal-subs">
              {goal.subgoals.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </>
        )}
        <div className="sheet-actions col">
          {(goal.status === 'active' || paused) && (
            <button className="btn primary" disabled={busy} onClick={() => void run(paused ? 'goal.resume' : 'goal.pause')}>
              {paused ? 'Resume' : 'Pause'}
            </button>
          )}
          <button className="btn danger" disabled={busy} onClick={() => void clear()}>
            Clear goal
          </button>
        </div>
      </div>
    </Shell>
  )
}

/** Compress older turns (session.compress), shared by the compress hint and the context sheet. `run` toasts the result; `onDone` runs afterwards. */
export function useCompress(onDone?: () => void): { busy: boolean; run: () => void } {
  const [busy, setBusy] = useState(false)
  const run = () => {
    if (busy) return
    setBusy(true)
    haptic()
    compressChat()
      .then(t => toast(t))
      .catch(e => toast(errText(e), 'error'))
      .finally(() => {
        onDone?.()
        setBusy(false)
      })
  }
  return { busy, run }
}

/** The chat's context window: how full it is, what Hermes reports about tokens, cost and cache, active provider quota, and a Compress button. */
export function ContextSheet() {
  const { t } = useLang()
  const ctx = useStore(s => s.active?.ctx)
  const usage = useStore(s => s.active?.usage)
  const running = useStore(s => s.active?.running ?? false)
  const profile = useStore(s => s.profile)
  const prof = useStore(s => s.profiles.find(p => p.name === s.profile))
  const activeProvider = useStore(s => s.active?.info.provider) || prof?.provider || ''
  const quota = useProviderUsage(profile, { provider: activeProvider || undefined })
  const quotaEntry = activeProvider ? findProviderUsage(quota.data?.providers, activeProvider) : quota.data?.providers?.[0] ?? null
  const { busy, run } = useCompress()
  const pct = ctx ? Math.min(100, Math.max(0, ctx.percent)) : 0
  const openProviders = () => {
    haptic()
    setState({ sheet: null, screen: 'settings', settingsPage: 'accounts', screenProfile: null, screenBack: null })
  }
  return (
    <Shell title={t('context.title')}>
      <div className="sheet-scroll">
        {ctx ? (
          <>
            <div className="ctx-bar" role="img" aria-label={t('context.usedPct', { pct: Math.round(pct) })}>
              <div className={`ctx-bar-fill ${pct >= 90 ? 'full' : pct >= 80 ? 'warn' : ''}`} style={{ width: `${pct}%` }} />
            </div>
            <div className="ctx-figures">{t('context.usedPct', { pct: Math.round(pct) })}</div>
            <div>
              {t('context.tokensOf', { used: ctx.used.toLocaleString(), max: ctx.max.toLocaleString() })}
            </div>
            {usage?.context_estimated ? <div className="dim small">{t('context.estimated')}</div> : null}
          </>
        ) : (
          <div className="dim">{t('context.empty')}</div>
        )}
        {usage && (usage.input != null || usage.output != null) ? (
          <div className="ctx-row">
            {t('context.soFar', { input: (usage.input ?? 0).toLocaleString(), output: (usage.output ?? 0).toLocaleString() })}
          </div>
        ) : null}
        {usage?.cost_usd != null ? <div className="ctx-row">{t('context.cost', { cost: fmtCost(usage.cost_usd) })}</div> : null}
        {usage?.cache_hit_pct != null ? <div className="ctx-row">{t('context.cacheHits', { pct: Math.round(usage.cache_hit_pct) })}</div> : null}
        <button className="btn block ctx-compress" disabled={running || busy || !ctx} onClick={run}>
          {busy ? <Spinner small /> : t('context.compressOlder')}
        </button>
        {running ? <div className="dim small">{t('context.waitFinish')}</div> : null}
        <div className="usage-section">
          <div className="usage-section-head">
            <span className="usage-section-title">{t('context.accountQuota')}</span>
            <button className="report-link small" onClick={openProviders}>
              {t('context.allProviders')}
            </button>
          </div>
          <ProviderUsageCard
            entry={quotaEntry}
            loading={quota.loading}
            refreshing={quota.refreshing}
            error={quota.error}
            onRefresh={quota.refresh}
            emptyText={t('context.noQuotaData')}
          />
        </div>
      </div>
    </Shell>
  )
}
