// Unified Search page: search across chat sessions, messages, sub-agent goals, canvas artifacts,
// and all files/documents sent or received across chats, with in-app viewers and a direct "Go to chat" action.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { api, qs } from '../api'
import { haptic, openFile } from '../bridge'
import { previewKind, type PreviewKind } from '../filekind'
import { itemContent, type GalleryItem } from '../gallery'
import { errText, resumeSession, searchMessages, type MessageHit } from '../gateway'
import { useLang } from '../i18n'
import { parseSnippet } from '../jump'
import {
  buildFileJump,
  decodeBase64DataUrl,
  fetchChatFiles,
  fetchGallerySearch,
  fileKindIcon,
  filterSessions,
  isRemotePath,
  openChatFromSearch,
  type ChatFileItem,
  type SearchScope
} from '../search'
import { getState, setState, toast, useStore } from '../store'
import { noteStored, openSubSheet, searchNested, type NestedHit } from '../subagents'
import { ago, lastActive } from '../unread'
import { TYPE_ICON } from './Canvas'
import { DocView, HeldScope } from './DocView'
import { Icon } from './icons'
import { Linked } from './Linked'
import { Media } from './Media'
import { ScreenShell, Sheet } from './Screens'
import { Spinner } from './Spinner'
import { Title } from './Title'
import { EmptyState } from './ui'

const BROWSE_CHATS = 5
const BROWSE_ITEMS = 6
const FILE_PREVIEW_MAX = 2 * 1024 * 1024

function chatTitleLabel(title: string | undefined, archived: boolean | undefined, fallback: string): string {
  return `“${title || fallback}”${archived ? ' (archived)' : ''}`
}

function CanvasSearchViewer({ item, onClose }: { item: GalleryItem; onClose: () => void }) {
  const { t } = useLang()
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    setText(null)
    setError('')
    itemContent(item).then(
      body => live && setText(body),
      e => live && setError(errText(e))
    )
    return () => {
      live = false
    }
  }, [item])

  const hasChat = Boolean(item.chat && item.session)
  const canOpenCanvas = !item.lib && hasChat && Boolean(item.doc)
  const noChat = Boolean(item.lib && !item.session)
  const sourceLabel = item.chat
    ? t('search.fromChat', { chat: chatTitleLabel(item.chat.title, item.chat.archived, t('drawer.untitled')) })
    : noChat
      ? t('search.savedCopy')
      : t('search.chatDeleted')

  const go = (withCanvas: boolean) => () => {
    haptic()
    onClose()
    void openChatFromSearch({
      session: item.session,
      profile: item.chat?.profile,
      withCanvasDoc: withCanvas ? item.doc : undefined,
      missingChatText: t('search.chatGone')
    })
  }

  return (
    <Sheet title={item.title} onClose={onClose}>
      <div className="lib-viewer">
        <div className={`lib-viewer-bar${hasChat ? '' : ' solo'}`}>
          <span className="dim small">
            <Icon n={TYPE_ICON[item.type] ?? 'file'} /> {item.category} · {sourceLabel} · {ago(item.updated * 1000)}
          </span>
          {canOpenCanvas && (
            <button className="btn primary" onClick={go(true)}>
              {t('search.openCanvas')}
            </button>
          )}
          {hasChat && (
            <button className={canOpenCanvas ? 'btn' : 'btn primary'} onClick={go(false)}>
              {t('search.goToChat')}
            </button>
          )}
        </div>
        <div className="lib-viewer-body">
          {error ? (
            <div className="notice notice-error"><Linked text={error} /></div>
          ) : text == null ? (
            <div className="pad" aria-busy="true"><Spinner /></div>
          ) : (
            <DocView type={item.type} lang={item.lang} title={item.title} text={text} network={false} from={item.session || null} />
          )}
        </div>
      </div>
    </Sheet>
  )
}

function FileSearchViewer({ item, onClose }: { item: ChatFileItem; onClose: () => void }) {
  const { t } = useLang()
  const [preview, setPreview] = useState<{
    text?: string
    image?: string
    media?: string
    note?: string
    doc?: Extract<PreviewKind, { kind: 'doc' }>
    loading?: boolean
  }>({ loading: true })

  useEffect(() => {
    let live = true
    const remote = isRemotePath(item.path)
    if (item.exists === false) {
      setPreview({ note: t('search.fileMissing') })
      return
    }
    const pk = previewKind(item.name)
    if (remote) {
      if (pk.kind === 'image' || pk.kind === 'media' || item.kind === 'image' || item.kind === 'video' || item.kind === 'audio') {
        setPreview({ media: item.path })
      } else {
        setPreview({ note: t('search.noPreview') })
      }
      return
    }
    if (pk.kind === 'media' || item.kind === 'video' || item.kind === 'audio') {
      setPreview({ media: item.path })
      return
    }
    if (pk.kind === 'none' && item.kind !== 'image') {
      setPreview({ note: t('search.noPreview') })
      return
    }
    setPreview({ loading: true })
    api<{ data_url: string; size?: number }>('GET', `/api/files/read?${qs({ path: item.path })}`, undefined, { profile: false }).then(
      r => {
        if (!live) return
        if ((r.size ?? 0) > FILE_PREVIEW_MAX && pk.kind === 'doc') {
          setPreview({ note: t('search.noPreview') })
          return
        }
        if (pk.kind === 'image' || item.kind === 'image') {
          setPreview({ image: r.data_url })
        } else if (pk.kind === 'doc') {
          setPreview({ text: decodeBase64DataUrl(r.data_url), doc: pk })
        } else {
          setPreview({ note: t('search.noPreview') })
        }
      },
      err => live && setPreview({ note: errText(err) })
    )
    return () => {
      live = false
    }
  }, [item, t])

  const dirLabel = item.direction === 'sent' ? t('search.sent') : t('search.received')
  const hasChat = Boolean(item.session)
  const sourceLabel = item.chat
    ? t('search.fromChat', { chat: chatTitleLabel(item.chat.title, item.chat.archived, t('drawer.untitled')) })
    : t('search.chatDeleted')
  const canOpenExternal = !isRemotePath(item.path) && item.exists !== false

  const goToChat = () => {
    haptic()
    onClose()
    void openChatFromSearch({
      session: item.session,
      profile: item.chat?.profile,
      jump: buildFileJump(item),
      missingChatText: t('search.chatGone')
    })
  }

  return (
    <Sheet title={item.name} onClose={onClose}>
      <div className="lib-viewer">
        <div className={`lib-viewer-bar${hasChat || canOpenExternal ? '' : ' solo'}`}>
          <span className="dim small">
            <Icon n={fileKindIcon(item)} /> {dirLabel} · {sourceLabel}{item.timestamp ? ` · ${ago(item.timestamp * 1000)}` : ''}
          </span>
          {hasChat && (
            <button className="btn primary" onClick={goToChat}>
              {t('search.goToChat')}
            </button>
          )}
          {canOpenExternal && (
            <button
              className="btn"
              onClick={() => {
                haptic()
                if (!openFile(item.path)) toast(t('search.openPhoneOnly'), 'warn')
              }}
            >
              {t('search.openWith')}
            </button>
          )}
        </div>
        <div className="dim small mono search-viewer-path">{item.path}</div>
        <div className="lib-viewer-body">
          {preview.loading && (
            <div className="pad" aria-busy="true"><Spinner /></div>
          )}
          {preview.image && <img className="preview-img" src={preview.image} alt={item.name} />}
          {preview.media && <Media src={preview.media} alt={item.name} />}
          {preview.text != null && preview.doc && (
            preview.doc.type === 'text' ? (
              <HeldScope from={item.session || null}>
                <pre className="tool-pre"><Linked text={preview.text.slice(0, 200_000)} /></pre>
              </HeldScope>
            ) : (
              <DocView type={preview.doc.type} lang={preview.doc.lang} title={item.name} text={preview.text} network={false} from={item.session || null} />
            )
          )}
          {preview.note && (
            <div className="search-viewer-note">
              <div className="dim">{preview.note}</div>
              {item.snippet && <div className="dim small search-viewer-snip">{item.snippet}</div>}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  )
}

export function SearchScreen() {
  const { t } = useLang()
  const sessions = useStore(s => s.sessions)
  const profile = useStore(s => s.profile)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<SearchScope>('all')
  const [hits, setHits] = useState<MessageHit[]>([])
  const [agentHits, setAgentHits] = useState<NestedHit[]>([])
  const [canvases, setCanvases] = useState<GalleryItem[]>([])
  const [files, setFiles] = useState<ChatFileItem[]>([])
  const [loadingRemote, setLoadingRemote] = useState(true)
  const [openCanvasItem, setOpenCanvasItem] = useState<GalleryItem | null>(null)
  const [openFileItem, setOpenFileItem] = useState<ChatFileItem | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  const trimmed = query.trim()

  useEffect(() => {
    const id = ++seq.current
    const run = async () => {
      setLoadingRemote(true)
      const [msgRes, nestRes, galRes, fileRes] = await Promise.allSettled([
        trimmed.length >= 2 ? searchMessages(trimmed) : Promise.resolve<MessageHit[]>([]),
        trimmed.length >= 2 ? searchNested(trimmed, profile) : Promise.resolve<NestedHit[]>([]),
        fetchGallerySearch(trimmed),
        fetchChatFiles(trimmed)
      ])
      if (seq.current !== id) return
      setHits(msgRes.status === 'fulfilled' ? msgRes.value : [])
      if (nestRes.status === 'fulfilled') {
        for (const h of nestRes.value) {
          noteStored(h.chat, [{ id: h.child, parent: '', goal: h.goal, model: '', started: 0, ended: 1, reason: '', steps: 0 }])
        }
        setAgentHits(nestRes.value)
      } else {
        setAgentHits([])
      }
      setCanvases(galRes.status === 'fulfilled' ? galRes.value : [])
      setFiles(fileRes.status === 'fulfilled' ? fileRes.value.items : [])
      setLoadingRemote(false)
    }
    // Load immediately when opening with an empty query; debounce while typing.
    if (!trimmed) {
      void run()
      return
    }
    const timer = window.setTimeout(() => void run(), 250)
    return () => window.clearTimeout(timer)
  }, [trimmed, profile])

  const agentsByChat = useMemo(() => {
    const map = new Map<string, NestedHit[]>()
    for (const h of agentHits) {
      const list = map.get(h.chat) ?? []
      list.push(h)
      map.set(h.chat, list)
    }
    return map
  }, [agentHits])

  const agentChatIds = useMemo(() => new Set(agentsByChat.keys()), [agentsByChat])
  const matchedSessions = useMemo(() => filterSessions(sessions, trimmed, agentChatIds), [sessions, trimmed, agentChatIds])

  const chatCount = matchedSessions.length + hits.length
  const canvasCount = canvases.length
  const fileCount = files.length

  const showChats = scope === 'all' || scope === 'chats'
  const showCanvases = scope === 'all' || scope === 'canvases'
  const showFiles = scope === 'all' || scope === 'files'

  const browseCap = scope === 'all' && !trimmed
  const shownSessions = browseCap ? matchedSessions.slice(0, BROWSE_CHATS) : matchedSessions
  const shownCanvases = browseCap ? canvases.slice(0, BROWSE_ITEMS) : canvases
  const shownFiles = browseCap ? files.slice(0, BROWSE_ITEMS) : files

  const visibleTotal =
    (showChats ? matchedSessions.length + hits.length : 0) +
    (showCanvases ? canvases.length : 0) +
    (showFiles ? files.length : 0)

  const openSession = (s: SessionListRow) => {
    haptic()
    setState({ screen: null, drawer: false })
    resumeSession(s.id).catch(e => toast(errText(e), 'error'))
  }

  const openSubAgent = (chatId: string, childKey: string) => {
    haptic()
    setState({ screen: null, drawer: false })
    if (!getState().opening && getState().active?.storedId === chatId) {
      openSubSheet(chatId, childKey)
      return
    }
    resumeSession(chatId)
      .then(() => {
        if (getState().active?.storedId === chatId) openSubSheet(chatId, childKey)
      })
      .catch(e => toast(errText(e), 'error'))
  }

  const openHit = (h: MessageHit) => {
    haptic()
    const { terms, plain } = parseSnippet(h.snippet)
    setState({ screen: null, drawer: false })
    resumeSession(h.id)
      .then(() => setState({ jump: { storedId: h.id, terms, snippet: plain } }))
      .catch(e => toast(errText(e), 'error'))
  }

  const tabs: { value: SearchScope; label: string; count?: number }[] = [
    { value: 'all', label: t('search.all') },
    { value: 'chats', label: t('search.chats'), count: chatCount },
    { value: 'canvases', label: t('search.canvases'), count: canvasCount },
    { value: 'files', label: t('search.files'), count: fileCount }
  ]

  return (
    <ScreenShell title={t('search.title')} className="search-screen">
      <div className="search-field-wrap">
        <span className="search-field-icon" aria-hidden="true"><Icon n="search" /></span>
        <input
          ref={inputRef}
          className="search search-page-input"
          type="search"
          autoFocus
          aria-label={t('search.placeholder')}
          placeholder={t('search.placeholder')}
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        {query && (
          <button
            className="icon-btn search-field-clear"
            aria-label={t('search.clear')}
            onClick={() => {
              haptic()
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            <Icon n="close" />
          </button>
        )}
      </div>

      <div className="chips-row search-scopes" role="tablist" aria-label={t('search.title')}>
        {tabs.map(tab => (
          <button
            key={tab.value}
            role="tab"
            aria-selected={scope === tab.value}
            className={`pill${scope === tab.value ? ' on' : ''}`}
            onClick={() => {
              haptic()
              setScope(tab.value)
            }}
          >
            {tab.count ? `${tab.label} ${tab.count}` : tab.label}
          </button>
        ))}
      </div>

      {loadingRemote && visibleTotal === 0 && (
        <div className="pad" aria-busy="true"><Spinner /></div>
      )}

      {!loadingRemote && visibleTotal === 0 && (
        trimmed ? (
          <div className="dim pad">{t('search.noMatches', { query: trimmed })}</div>
        ) : (
          <EmptyState icon="search" title={t('search.emptyTitle')} text={t('search.emptyText')} />
        )
      )}

      {showChats && shownSessions.length > 0 && (
        <section className="search-section" aria-label={t('search.chats')}>
          <div className="search-section-head">
            <div className="group-title" role="heading" aria-level={2}>{t('search.chats')}</div>
            {browseCap && matchedSessions.length > shownSessions.length && (
              <button className="mini search-see-all" onClick={() => setScope('chats')}>
                {t('search.seeAll', { count: matchedSessions.length })}
              </button>
            )}
          </div>
          <div className="search-list">
            {shownSessions.map(s => {
              const subHits = agentsByChat.get(s.id) || []
              const ts = lastActive(s)
              return (
                <div key={s.id} className="search-chat-item">
                  <button className="search-chat-row" onClick={() => openSession(s)}>
                    <span className="search-item-icon" aria-hidden="true"><Icon n="chat" /></span>
                    <span className="list-main static">
                      <span className="list-title">{s.title ? <Title text={s.title} /> : t('drawer.untitled')}</span>
                      <span className="list-sub">
                        {ts ? ago(ts) : ''}
                        {s.preview ? `${ts ? ' · ' : ''}${s.preview}` : ''}
                      </span>
                    </span>
                  </button>
                  {subHits.length > 0 && (
                    <div className="nested-rows" role="group" aria-label="Sub-agents of this chat">
                      {subHits.map(h => (
                        <button
                          key={h.child}
                          className="nested-row"
                          aria-label={`Sub-agent: ${h.goal || 'no goal given'}`}
                          onClick={() => openSubAgent(s.id, h.child)}
                        >
                          <Icon n="subagent" />
                          <span className="nested-goal">{h.goal || 'Sub-agent'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {showChats && hits.length > 0 && (
        <section className="search-section" aria-label={t('search.inMessages')}>
          <div className="search-section-head">
            <div className="group-title" role="heading" aria-level={2}>{t('search.inMessages')}</div>
          </div>
          <div className="search-list">
            {hits.map(h => (
              <button key={h.id} className="hit-row" onClick={() => openHit(h)}>
                <span className="hit-title">{h.title ? <Title text={h.title} /> : t('drawer.untitled')}</span>
                <span className="hit-snippet">
                  {h.snippet
                    .replace(/\\+[nt]/g, ' ')
                    .replace(/\\+"/g, '"')
                    .replace(/\*\*|`/g, '')
                    .split(/(>>>.*?<<<)/g)
                    .map((part, i) =>
                      part.startsWith('>>>') ? <mark key={i}>{part.slice(3, -3)}</mark> : <span key={i}>{part}</span>
                    )}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {showCanvases && shownCanvases.length > 0 && (
        <section className="search-section" aria-label={t('search.canvases')}>
          <div className="search-section-head">
            <div className="group-title" role="heading" aria-level={2}>{t('search.canvases')}</div>
            {browseCap && canvases.length > shownCanvases.length && (
              <button className="mini search-see-all" onClick={() => setScope('canvases')}>
                {t('search.seeAll', { count: canvases.length })}
              </button>
            )}
          </div>
          <div className="gallery-grid">
            {shownCanvases.map(item => (
              <button
                key={item.key}
                className="gallery-card"
                onClick={() => {
                  haptic()
                  setOpenCanvasItem(item)
                }}
              >
                <span className="gallery-card-top">
                  <span className="gallery-icon" aria-hidden="true"><Icon n={TYPE_ICON[item.type] ?? 'file'} /></span>
                  <span className="gallery-cat">{item.category}</span>
                </span>
                <span className="gallery-title">{item.title}</span>
                {item.snippet && <span className="gallery-snippet">{item.snippet}</span>}
                <span className="gallery-from">
                  {item.chat ? <><Icon n="chat" /> {item.chat.title || t('drawer.untitled')}</> : item.lib && !item.session ? t('search.savedCopy') : t('search.chatDeleted')} · {ago(item.updated * 1000)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {showFiles && shownFiles.length > 0 && (
        <section className="search-section" aria-label={t('search.files')}>
          <div className="search-section-head">
            <div className="group-title" role="heading" aria-level={2}>{t('search.files')}</div>
            {browseCap && files.length > shownFiles.length && (
              <button className="mini search-see-all" onClick={() => setScope('files')}>
                {t('search.seeAll', { count: files.length })}
              </button>
            )}
          </div>
          <div className="search-list">
            {shownFiles.map(item => (
              <button
                key={item.key}
                className="file-row search-file-row"
                onClick={() => {
                  haptic()
                  setOpenFileItem(item)
                }}
              >
                <span className="search-item-icon" aria-hidden="true"><Icon n={fileKindIcon(item)} /></span>
                <span className="list-main static">
                  <span className="list-title">{item.name}</span>
                  <span className="list-sub">
                    <span className="search-dir-badge">{item.direction === 'sent' ? t('search.sent') : t('search.received')}</span>
                    {' · '}
                    {item.chat ? (item.chat.title || t('drawer.untitled')) : t('search.chatDeleted')}
                    {item.timestamp ? ` · ${ago(item.timestamp * 1000)}` : ''}
                  </span>
                  {item.snippet && <span className="search-file-snip">{item.snippet}</span>}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {openCanvasItem && <CanvasSearchViewer item={openCanvasItem} onClose={() => setOpenCanvasItem(null)} />}
      {openFileItem && <FileSearchViewer item={openFileItem} onClose={() => setOpenFileItem(null)} />}
    </ScreenShell>
  )
}
