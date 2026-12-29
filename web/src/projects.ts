// Projects store and RPC helpers shared by the side panel's collapsible Projects section (SessionList.tsx) and the
// Library → Projects screen (Screens.tsx). Reads `projects.list` when the panel opens (at most once a minute per bot,
// with no timer) and lazily loads each expanded project's chats via `projects.project_sessions`. Spec 3.13, 3.14.
import { useSyncExternalStore } from 'react'
import { api } from './api'
import { composerPrefill, errText, newSession, rpc } from './gateway'
import { PANEL_VALUES_TTL_MS } from './panelvalues'
import { getState, setState, toast } from './store'

import type { IconName } from './components/icons'

export interface ProjectFolderItem {
  path: string
  label?: string | null
  is_primary?: boolean
}

export interface Project {
  id: string
  slug?: string
  name: string
  description?: string | null
  icon?: string | null
  color?: string | null
  board_slug?: string | null
  primary_path?: string | null
  folders?: ProjectFolderItem[]
  created_at?: number
}

export const PROJECT_ICONS: IconName[] = [
  'briefcase',
  'folder',
  'code',
  'terminal',
  'rocket',
  'sparkles',
  'globe',
  'branch',
  'cpu',
  'layers',
  'package',
  'bookOpen',
  'graduationCap',
  'brain',
  'bot',
  'flame',
  'target',
  'palette',
  'music',
  'gamepad',
  'leaf',
  'heart',
  'star',
  'coffee',
  'tool',
  'shield',
  'chart',
  'phone'
]

const PROJECT_ICON_SET = new Set<string>(PROJECT_ICONS)

export function resolveProjectIcon(icon?: string | null): IconName {
  if (icon && PROJECT_ICON_SET.has(icon)) return icon as IconName
  return 'briefcase'
}

export interface ProjectColorOption {
  id: string
  label: string
  swatch: string
}

export const PROJECT_COLORS: ProjectColorOption[] = [
  { id: '', label: 'Default', swatch: '' },
  { id: '#d89b2d', label: 'Amber', swatch: '#d89b2d' },
  { id: '#2ea89c', label: 'Teal', swatch: '#2ea89c' },
  { id: '#4f8ff7', label: 'Blue', swatch: '#4f8ff7' },
  { id: '#9b72f2', label: 'Purple', swatch: '#9b72f2' },
  { id: '#e3695b', label: 'Coral', swatch: '#e3695b' },
  { id: '#5cb874', label: 'Green', swatch: '#5cb874' }
]

const REPO_TAG_RE = /(?:^|\s*·\s*)Repo:\s*(\S+)(?:\s*\(([^)]+)\))?\s*$/

/** Split a project's stored description into freeform notes + optional linked repository URL and branch. */
export function parseProjectDescription(desc?: string | null): { notes: string; repoUrl: string; branch: string } {
  const raw = (desc || '').trim()
  if (!raw) return { notes: '', repoUrl: '', branch: '' }
  const m = REPO_TAG_RE.exec(raw)
  if (!m) return { notes: raw, repoUrl: '', branch: '' }
  const notes = raw.slice(0, m.index).replace(/\s*·\s*$/, '').trim()
  return { notes, repoUrl: (m[1] || '').trim(), branch: (m[2] || '').trim() }
}

/** Combine project notes and optional linked repository metadata into Hermes's description field. */
export function formatProjectDescription(notes: string, repoUrl?: string, branch?: string): string {
  const base = notes.trim()
  const repo = (repoUrl || '').trim()
  const br = (branch || '').trim()
  const repoTag = repo ? `Repo: ${repo}${br ? ` (${br})` : ''}` : ''
  return [base, repoTag && !base.includes(repo) ? repoTag : ''].filter(Boolean).join(' · ')
}

export interface ProjectSession {
  id: string
  title?: string
  label?: string
  last_active?: number
}

export interface ProjectsSnapshot {
  projects: Project[]
  activeId: string | null
  loaded: boolean
  sessions: Record<string, ProjectSession[]>
  loadingSessions: Record<string, boolean>
}

const EMPTY: ProjectsSnapshot = {
  projects: [],
  activeId: null,
  loaded: false,
  sessions: {},
  loadingSessions: {}
}

const PROJECTS_CACHE_KEY = (profile: string) => `hm.projects.v1.${profile}`
const MAX_CACHED_PROJECTS = 20
const MAX_CACHED_SESSIONS = 50

interface ProfileProjectsEntry {
  snap: ProjectsSnapshot
  loadedAt: number
  profileToken: number
  listToken: number
  listInFlight: boolean
  sessionTokens: Map<string, number>
}

let profileSeq = 0
const byProfile = new Map<string, ProfileProjectsEntry>()
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())

function sameFolders(a?: ProjectFolderItem[], b?: ProjectFolderItem[]): boolean {
  const al = a?.length ?? 0
  const bl = b?.length ?? 0
  if (al !== bl) return false
  for (let i = 0; i < al; i++) {
    const x = a![i]
    const y = b![i]
    if (x.path !== y.path || x.label !== y.label || Boolean(x.is_primary) !== Boolean(y.is_primary)) return false
  }
  return true
}

function sameProjects(a: Project[], b: Project[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.slug !== y.slug ||
      x.name !== y.name ||
      x.description !== y.description ||
      x.icon !== y.icon ||
      x.color !== y.color ||
      x.board_slug !== y.board_slug ||
      x.primary_path !== y.primary_path ||
      x.created_at !== y.created_at ||
      !sameFolders(x.folders, y.folders)
    ) {
      return false
    }
  }
  return true
}

function readCachedProjects(profile: string): ProjectsSnapshot | null {
  try {
    const raw = localStorage.getItem(PROJECTS_CACHE_KEY(profile))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { projects?: unknown; activeId?: unknown; sessions?: unknown } | null
    if (!parsed || !Array.isArray(parsed.projects)) return null
    const projects = (parsed.projects as Project[]).slice(0, MAX_CACHED_PROJECTS)
    const activeId = typeof parsed.activeId === 'string' ? parsed.activeId : null
    const sessions: Record<string, ProjectSession[]> = {}
    if (parsed.sessions && typeof parsed.sessions === 'object') {
      const allowedIds = new Set(projects.map(p => p.id))
      for (const [pid, rows] of Object.entries(parsed.sessions as Record<string, unknown>)) {
        if (allowedIds.has(pid) && Array.isArray(rows)) {
          sessions[pid] = (rows as ProjectSession[]).slice(0, MAX_CACHED_SESSIONS)
        }
      }
    }
    return { projects, activeId, loaded: true, sessions, loadingSessions: {} }
  } catch {
    return null
  }
}

function writeCachedProjects(profile: string, snap: ProjectsSnapshot): void {
  try {
    const projects = snap.projects.slice(0, MAX_CACHED_PROJECTS)
    const sessions: Record<string, ProjectSession[]> = {}
    for (const p of projects) {
      const list = snap.sessions[p.id]
      if (Array.isArray(list)) sessions[p.id] = list.slice(0, MAX_CACHED_SESSIONS)
    }
    localStorage.setItem(
      PROJECTS_CACHE_KEY(profile),
      JSON.stringify({ projects, activeId: snap.activeId, sessions })
    )
  } catch {
    /* ignore */
  }
}

function entryFor(profile: string): ProfileProjectsEntry {
  let entry = byProfile.get(profile)
  if (entry) return entry
  const cached = readCachedProjects(profile)
  entry = {
    snap: cached ?? EMPTY,
    loadedAt: 0,
    profileToken: ++profileSeq,
    listToken: 0,
    listInFlight: false,
    sessionTokens: new Map()
  }
  byProfile.set(profile, entry)
  return entry
}

/** For tests. */
export function resetProjects(): void {
  byProfile.clear()
  profileSeq++
  emit()
}

/** Short display path for a project row in the side panel (e.g. `~/dev/app` or last two path segments). */
export function shortProjectPath(p: Project): string {
  const raw = (p.primary_path || p.folders?.[0]?.path || '').trim()
  if (!raw) return ''
  const home = raw.replace(/^\/(Users|home)\/[^/]+/, '~').replace(/^\/root(?=\/|$)/, '~')
  const parts = home.split('/').filter(Boolean)
  if (parts.length <= 3) return home
  return `${parts[0] === '~' ? '~/' : '…/'}${parts.slice(-2).join('/')}`
}

/** Refresh `projects.list` for the active profile (throttled to PANEL_VALUES_TTL_MS unless `force` is true). */
export function refreshProjects(force = false): void {
  const { profile, conn } = getState()
  const entry = entryFor(profile)
  if (conn !== 'open') return
  if (!force && entry.listInFlight) return
  if (!force && entry.loadedAt > 0 && Date.now() - entry.loadedAt < PANEL_VALUES_TTL_MS) return
  const myProfileToken = entry.profileToken
  const myListToken = ++entry.listToken
  entry.listInFlight = true
  entry.loadedAt = Date.now()
  rpc<{ projects?: Project[]; active_id?: string | null }>('projects.list')
    .then(r => {
      if (byProfile.get(profile) !== entry || entry.profileToken !== myProfileToken || entry.listToken !== myListToken) return
      entry.listInFlight = false
      const nextProjects = Array.isArray(r?.projects) ? r.projects : []
      const nextActiveId = r?.active_id ?? null
      const unchanged = entry.snap.loaded && entry.snap.activeId === nextActiveId && sameProjects(entry.snap.projects, nextProjects)
      if (unchanged) return
      entry.snap = {
        ...entry.snap,
        projects: nextProjects,
        activeId: nextActiveId,
        loaded: true
      }
      writeCachedProjects(profile, entry.snap)
      emit()
    })
    .catch(() => {
      if (byProfile.get(profile) !== entry || entry.profileToken !== myProfileToken || entry.listToken !== myListToken) return
      entry.listInFlight = false
      entry.loadedAt = 0
    })
}

/** Lazily fetch sessions for a project via `projects.project_sessions`. */
export function loadProjectSessions(projectId: string, force = false): void {
  const profile = getState().profile
  const entry = entryFor(profile)
  if (!force && (entry.snap.sessions[projectId] || entry.snap.loadingSessions[projectId])) return
  const myProfileToken = entry.profileToken
  const mySessionToken = (entry.sessionTokens.get(projectId) ?? 0) + 1
  entry.sessionTokens.set(projectId, mySessionToken)
  entry.snap = { ...entry.snap, loadingSessions: { ...entry.snap.loadingSessions, [projectId]: true } }
  emit()
  type Row = { id?: string; title?: string; label?: string; last_active?: number }
  rpc<{ project?: { previewSessions?: Row[]; repos?: { groups?: { sessions?: Row[] }[] }[] } }>('projects.project_sessions', {
    project_id: projectId,
    session_limit: 50
  })
    .then(r => {
      if (
        byProfile.get(profile) !== entry ||
        entry.profileToken !== myProfileToken ||
        entry.sessionTokens.get(projectId) !== mySessionToken
      ) return
      const all = [
        ...(r?.project?.previewSessions || []),
        ...(r?.project?.repos || []).flatMap(x => (x.groups || []).flatMap(g => g.sessions || []))
      ]
      const seen = new Set<string>()
      const list: ProjectSession[] = all
        .filter((x): x is ProjectSession => Boolean(x.id) && !seen.has(x.id!) && (seen.add(x.id!), true))
        .sort((a, b) => (b.last_active || 0) - (a.last_active || 0))
      const nextLoading = { ...entry.snap.loadingSessions }
      delete nextLoading[projectId]
      entry.snap = {
        ...entry.snap,
        sessions: { ...entry.snap.sessions, [projectId]: list },
        loadingSessions: nextLoading
      }
      writeCachedProjects(profile, entry.snap)
      emit()
    })
    .catch(() => {
      if (
        byProfile.get(profile) !== entry ||
        entry.profileToken !== myProfileToken ||
        entry.sessionTokens.get(projectId) !== mySessionToken
      ) return
      const nextLoading = { ...entry.snap.loadingSessions }
      delete nextLoading[projectId]
      entry.snap = {
        ...entry.snap,
        sessions: { ...entry.snap.sessions, [projectId]: entry.snap.sessions[projectId] || [] },
        loadingSessions: nextLoading
      }
      emit()
    })
}

export function useProjects(profile: string): ProjectsSnapshot {
  return useSyncExternalStore(
    cb => (subs.add(cb), () => subs.delete(cb)),
    () => entryFor(profile).snap
  )
}

export interface CreateProjectInput {
  name: string
  path?: string
  description?: string
  icon?: string
  color?: string
  repoUrl?: string
  branch?: string
  startChat?: boolean
}

export interface UpdateProjectInput {
  name: string
  path?: string
  description?: string
  icon?: string
  color?: string
  repoUrl?: string
  branch?: string
}

export async function createProject(input: CreateProjectInput): Promise<boolean> {
  const cleanName = input.name.trim()
  if (!cleanName) return false
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const dir = (input.path?.trim() || (slug ? `/root/projects/${slug}` : '')).trim()
  const repoUrl = input.repoUrl?.trim() || ''
  const branch = input.branch?.trim() || ''
  const fullDesc = formatProjectDescription(input.description || '', repoUrl, branch)
  const icon = input.icon?.trim() || null
  const color = input.color?.trim() || null
  try {
    if (dir) await api('POST', '/api/files/mkdir', { path: dir }, { profile: false }).catch(() => undefined)
    await rpc('projects.create', {
      name: cleanName,
      description: fullDesc || null,
      icon,
      color,
      folders: dir ? [dir] : [],
      primary_path: dir || null,
      use: true
    })
    toast('Project created')
    refreshProjects(true)
    if (input.startChat) {
      await newSession({ cwd: dir || undefined })
      setState({ screen: null, drawer: false })
      if (repoUrl) {
        const prompt = branch
          ? `Clone ${repoUrl} (branch ${branch}) into ${dir || 'this folder'} and inspect the repository.`
          : `Clone ${repoUrl} into ${dir || 'this folder'} and inspect the repository.`
        window.setTimeout(() => composerPrefill.set(prompt), 60)
      }
    }
    return true
  } catch (e) {
    toast(errText(e), 'error', 6000)
    return false
  }
}

export async function updateProject(project: Project, input: UpdateProjectInput): Promise<boolean> {
  const cleanName = input.name.trim()
  if (!cleanName) return false
  const fullDesc = formatProjectDescription(input.description || '', input.repoUrl, input.branch)
  const icon = input.icon?.trim() || ''
  const color = input.color?.trim() || ''
  const prevPath = (project.primary_path || project.folders?.[0]?.path || '').trim()
  const nextPath = (input.path || '').trim()
  try {
    await rpc('projects.update', {
      id: project.id,
      name: cleanName,
      description: fullDesc,
      icon,
      color
    })
    if (nextPath && nextPath !== prevPath) {
      await api('POST', '/api/files/mkdir', { path: nextPath }, { profile: false }).catch(() => undefined)
      const alreadyLinked = (project.folders || []).some(f => f.path === nextPath)
      if (!alreadyLinked) {
        await rpc('projects.add_folder', { id: project.id, path: nextPath, is_primary: true })
      }
      await rpc('projects.set_primary', { id: project.id, path: nextPath }).catch(() => undefined)
      if (prevPath) {
        await rpc('projects.remove_folder', { id: project.id, path: prevPath }).catch(() => undefined)
      }
    } else if (!nextPath && prevPath) {
      await rpc('projects.remove_folder', { id: project.id, path: prevPath }).catch(() => undefined)
    }
    toast('Project saved')
    refreshProjects(true)
    return true
  } catch (e) {
    toast(errText(e), 'error', 6000)
    return false
  }
}

export async function deleteProject(id: string): Promise<boolean> {
  try {
    await rpc('projects.delete', { id })
    refreshProjects(true)
    return true
  } catch (e) {
    toast(errText(e), 'error')
    return false
  }
}

export async function startProjectChat(p: Project): Promise<boolean> {
  try {
    await rpc('projects.set_active', { id: p.id })
    await newSession({ cwd: p.primary_path || p.folders?.[0]?.path || undefined })
    setState({ screen: null, drawer: false })
    refreshProjects(true)
    return true
  } catch (e) {
    toast(errText(e), 'error')
    return false
  }
}

/** Optimistically add or reposition a session in a project's local session list (deduping by id). */
export function addProjectSessionLocal(
  projectId: string,
  session: ProjectSession,
  atIndex?: number,
  profile?: string
): void {
  const pid = projectId.trim()
  if (!pid || !session?.id) return
  const prof = profile ?? getState().profile
  const entry = entryFor(prof)
  const curList = entry.snap.sessions[pid] ?? []
  const existing = curList.find(s => s.id === session.id)
  const merged: ProjectSession = existing
    ? {
        id: session.id,
        title: session.title ?? existing.title,
        label: session.label ?? existing.label,
        last_active: session.last_active ?? existing.last_active
      }
    : { ...session }
  const rest = curList.filter(s => s.id !== session.id)
  const pos =
    typeof atIndex === 'number' && Number.isFinite(atIndex)
      ? Math.max(0, Math.min(Math.floor(atIndex), rest.length))
      : 0
  const nextList = [...rest]
  nextList.splice(pos, 0, merged)
  entry.snap = {
    ...entry.snap,
    sessions: { ...entry.snap.sessions, [pid]: nextList }
  }
  writeCachedProjects(prof, entry.snap)
  emit()
}

/** Optimistically remove a session from a project's local session list. */
export function removeProjectSessionLocal(projectId: string, sessionId: string, profile?: string): void {
  const pid = projectId.trim()
  if (!pid || !sessionId) return
  const prof = profile ?? getState().profile
  const entry = entryFor(prof)
  const curList = entry.snap.sessions[pid]
  if (!curList || !curList.some(s => s.id === sessionId)) return
  const nextList = curList.filter(s => s.id !== sessionId)
  entry.snap = {
    ...entry.snap,
    sessions: { ...entry.snap.sessions, [pid]: nextList }
  }
  writeCachedProjects(prof, entry.snap)
  emit()
}

/** Assign a chat to a project optimistically, then persist via `PATCH /api/sessions/:id` (project_membership),
 *  falling back to `session.workspace.move` on older Hermes versions, or keeping local-only assignment. */
export async function assignChatToProject(
  project: Project,
  session: ProjectSession,
  opts?: { atIndex?: number; profile?: string }
): Promise<{ ok: boolean; persistedVia: 'membership' | 'workspace' | 'local' }> {
  const pid = project?.id?.trim()
  if (!pid || !session?.id) return { ok: false, persistedVia: 'local' }
  addProjectSessionLocal(pid, session, opts?.atIndex, opts?.profile)
  const activeProfile = getState().profile
  const canRefresh = !opts?.profile || opts.profile === activeProfile
  const patchPath = opts?.profile
    ? `/api/sessions/${encodeURIComponent(session.id)}?profile=${encodeURIComponent(opts.profile)}`
    : `/api/sessions/${encodeURIComponent(session.id)}`
  try {
    const res = await api<{ ok?: boolean; project_id?: string | null; project_membership?: unknown }>(
      'PATCH',
      patchPath,
      { project_membership: { state: 'assigned', project_id: pid } }
    )
    if (res && typeof res === 'object' && ('project_id' in res || 'project_membership' in res)) {
      if (canRefresh) loadProjectSessions(pid, true)
      return { ok: true, persistedVia: 'membership' }
    }
  } catch {
    /* fall through to workspace move / local fallback */
  }
  const dir = (project.primary_path || project.folders?.[0]?.path || '').trim()
  if (dir) {
    try {
      await rpc('session.workspace.move', { session_key: session.id, cwd: dir })
      if (canRefresh) loadProjectSessions(pid, true)
      return { ok: true, persistedVia: 'workspace' }
    } catch {
      /* fall through to local */
    }
  }
  return { ok: true, persistedVia: 'local' }
}

/** Assign multiple chats (e.g. from a moved folder) to a project with bounded concurrency. */
export async function assignChatsToProject(project: Project, sessions: ProjectSession[]): Promise<void> {
  if (!project?.id?.trim() || !sessions.length) return
  const seen = new Set<string>()
  const unique: ProjectSession[] = []
  for (const s of sessions) {
    if (s?.id && !seen.has(s.id)) {
      seen.add(s.id)
      unique.push(s)
    }
  }
  const CONCURRENCY = 4
  for (let i = 0; i < unique.length; i += CONCURRENCY) {
    const batch = unique.slice(i, i + CONCURRENCY)
    await Promise.allSettled(batch.map((s, j) => assignChatToProject(project, s, { atIndex: i + j })))
  }
}

/** Detach a chat from a project locally and best-effort persist detachment via `PATCH /api/sessions/:id`. */
export async function detachChatFromProject(projectId: string, sessionId: string): Promise<void> {
  const pid = projectId.trim()
  if (!pid || !sessionId) return
  removeProjectSessionLocal(pid, sessionId)
  try {
    await api('PATCH', `/api/sessions/${encodeURIComponent(sessionId)}`, {
      project_membership: { state: 'detached' }
    })
  } catch {
    /* older backends do not support project_membership */
  }
}
