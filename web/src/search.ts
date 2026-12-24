// Unified Search across chats, messages, canvas artifacts, and files/documents sent or received in chats.
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { api, qs } from './api'
import { openCanvas } from './canvas'
import { errText, openSessionFromNotification, resumeSession, switchProfile } from './gateway'
import { previewKind } from './filekind'
import type { GalleryItem } from './gallery'
import { getState, setState, toast } from './store'
import type { IconName } from './components/icons'

export type SearchScope = 'all' | 'chats' | 'canvases' | 'files'
export type ChatFileKind = 'image' | 'video' | 'audio' | 'file'
export type ChatFileDirection = 'sent' | 'received'

export interface ChatFileChat {
  profile: string
  title: string
  archived: boolean
  last_active?: number | null
}

export interface ChatFileItem {
  key: string
  name: string
  path: string
  kind: ChatFileKind
  direction: ChatFileDirection
  exists: boolean | null
  session: string
  timestamp: number
  snippet: string
  chat: ChatFileChat | null
}

export interface ChatFilesResponse {
  items: ChatFileItem[]
  total: number
  kinds: Record<string, number>
}

const GALLERY_URL = '/api/plugins/hermes-mobile/gallery'
const CHAT_FILES_URL = '/api/plugins/hermes-mobile/chat-files'

export function filterSessions(
  sessions: SessionListRow[],
  query: string,
  agentChatIds?: ReadonlySet<string>
): SessionListRow[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return sessions
  const words = needle.split(/\s+/).filter(Boolean)
  return sessions.filter(s => {
    if (agentChatIds?.has(s.id)) return true
    const hay = `${s.title || ''} ${s.preview || ''}`.toLowerCase()
    return hay.includes(needle) || words.every(w => hay.includes(w))
  })
}

export async function fetchGallerySearch(query: string): Promise<GalleryItem[]> {
  const trimmed = query.trim()
  const url = trimmed ? `${GALLERY_URL}?${qs({ q: trimmed })}` : GALLERY_URL
  const r = await api<{ items?: GalleryItem[] }>('GET', url, undefined, { profile: false })
  return Array.isArray(r?.items) ? r.items : []
}

export async function fetchChatFiles(query: string, kind = '', limit = 120): Promise<ChatFilesResponse> {
  const params: Record<string, string | number> = { limit }
  const trimmed = query.trim()
  if (trimmed) params.q = trimmed
  if (kind) params.kind = kind
  const r = await api<Partial<ChatFilesResponse>>('GET', `${CHAT_FILES_URL}?${qs(params)}`, undefined, { profile: false })
  return {
    items: Array.isArray(r?.items) ? r.items : [],
    total: typeof r?.total === 'number' ? r.total : 0,
    kinds: r?.kinds && typeof r.kinds === 'object' ? r.kinds : {}
  }
}

export function isRemotePath(path: string): boolean {
  return /^(https?:|data:)/i.test(path.trim())
}

export function decodeBase64DataUrl(url: string): string {
  const b64 = url.split(',')[1] || ''
  const bin = atob(b64)
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function fileKindIcon(item: Pick<ChatFileItem, 'kind' | 'name'>): IconName {
  if (item.kind === 'image') return 'image'
  if (item.kind === 'video') return 'film'
  if (item.kind === 'audio') return 'music'
  const pk = previewKind(item.name).kind
  return pk === 'image' ? 'image' : pk === 'media' ? 'film' : 'file'
}

/** Build a best-effort Jump target so opening a chat from a file scrolls to the message mentioning it. */
export function buildFileJump(item: Pick<ChatFileItem, 'name' | 'path' | 'snippet'>): { terms: string[]; snippet: string } | undefined {
  const terms: string[] = []
  const name = item.name.trim().toLowerCase()
  if (name && name.length >= 2) terms.push(name)
  const plain = item.snippet.replace(/…/g, '').trim()
  if (!terms.length && !plain) return undefined
  return { terms, snippet: plain || item.name }
}

export async function openChatFromSearch(opts: {
  session: string
  profile?: string
  jump?: { terms: string[]; snippet: string }
  withCanvasDoc?: string
  missingChatText?: string
}): Promise<boolean> {
  if (!opts.session) {
    toast(opts.missingChatText || 'The chat this came from no longer exists', 'error')
    return false
  }
  if (opts.profile && opts.profile !== getState().profile) {
    await switchProfile(opts.profile)
  }
  setState({ screen: null, sheet: null, drawer: false })
  if (opts.jump && getState().conn === 'open') {
    resumeSession(opts.session)
      .then(() => {
        if (opts.jump) setState({ jump: { storedId: opts.session, ...opts.jump } })
      })
      .catch(e => toast(errText(e), 'error'))
    return true
  }
  openSessionFromNotification(opts.session)
  if (opts.withCanvasDoc) openCanvas(opts.withCanvasDoc, 'side')
  return true
}
