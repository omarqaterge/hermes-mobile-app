// Pins, folders + custom chat order, per profile: kept in localStorage, mirrored to the phone's Hermes
// (plugin /prefs, newest wins) and shared by everything that shows or changes them (drawer, chat menu).
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { removeManualId, SECTION_ORDER_TAG } from './chatorder'

export interface ChatFolder {
  id: string
  name: string
  chatIds: string[]
  collapsed?: boolean
  projectId?: string // optional: when set, this chat folder lives inside that project
  parentId?: string // optional: when set, this folder is nested inside another folder
}

export interface Order {
  pinned: string[]
  manual: string[] | null // null or ['#sections', ...ids] for within-section drag order; legacy flat arrays are dropped
  folders: ChatFolder[] // persistent per-profile chat folders (shown after Pinned)
  projectChats?: Record<string, string[]> // persistent per-profile chat -> project assignments (deduped across projects)
  at?: number // last change (ms); the newest copy wins when syncing with the phone's Hermes
}

const cleanManual = (m: unknown): string[] | null =>
  Array.isArray(m) && m[0] === SECTION_ORDER_TAG && m.length > 1 ? m : null

const cleanProjectChats = (raw: unknown): Record<string, string[]> | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const seenChats = new Set<string>()
  const out: Record<string, string[]> = {}
  for (const [rawPid, rawIds] of Object.entries(raw as Record<string, unknown>)) {
    const pid = rawPid.trim()
    if (!pid || !Array.isArray(rawIds)) continue
    const list = out[pid] ?? []
    for (const cid of rawIds) {
      if (typeof cid === 'string' && cid && !seenChats.has(cid)) {
        seenChats.add(cid)
        list.push(cid)
      }
    }
    if (list.length > 0) out[pid] = list
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function stripChatsFromProjectChats(
  raw: Record<string, string[]> | undefined,
  chatIds: ReadonlySet<string>,
  exceptProjectId?: string
): Record<string, string[]> | undefined {
  const prev = cleanProjectChats(raw)
  if (!prev || chatIds.size === 0) return prev
  const out: Record<string, string[]> = {}
  for (const [pid, ids] of Object.entries(prev)) {
    if (exceptProjectId && pid === exceptProjectId) {
      out[pid] = ids
      continue
    }
    const rest = ids.filter(x => !chatIds.has(x))
    if (rest.length > 0) out[pid] = rest
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function withProjectChats(o: Order, projectChats: Record<string, string[]> | undefined): Order {
  const next: Order = { ...o }
  if (projectChats) next.projectChats = projectChats
  else delete next.projectChats
  return next
}

const cleanFolders = (raw: unknown): ChatFolder[] => {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const seenChats = new Set<string>()
  const out: ChatFolder[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : 'Folder'
    const chatIds: string[] = []
    if (Array.isArray(rec.chatIds)) {
      for (const cid of rec.chatIds) {
        if (typeof cid === 'string' && cid && !seenChats.has(cid)) {
          seenChats.add(cid)
          chatIds.push(cid)
        }
      }
    }
    const projectId = typeof rec.projectId === 'string' && rec.projectId.trim() ? rec.projectId.trim() : undefined
    const parentId = typeof rec.parentId === 'string' && rec.parentId.trim() ? rec.parentId.trim() : undefined
    out.push({
      id,
      name,
      chatIds,
      collapsed: Boolean(rec.collapsed),
      ...(projectId ? { projectId } : {}),
      ...(parentId ? { parentId } : {})
    })
  }
  // Drop invalid or cyclic parentId links (and any cross-project parent link).
  const byId = new Map(out.map(f => [f.id, f]))
  for (const f of out) {
    if (!f.parentId) continue
    const parent = byId.get(f.parentId)
    if (!parent || parent.id === f.id || (parent.projectId || undefined) !== (f.projectId || undefined)) {
      delete f.parentId
      continue
    }
    const seen = new Set<string>([f.id])
    let cur: ChatFolder | undefined = parent
    let cyclic = false
    while (cur) {
      if (seen.has(cur.id)) {
        cyclic = true
        break
      }
      seen.add(cur.id)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    if (cyclic) delete f.parentId
  }
  return out
}

const KEY = (p: string) => `hm.order.v1.${p}`
const PREFS = '/api/plugins/hermes-mobile/prefs'

function load(profile: string): Order {
  try {
    const o = JSON.parse(localStorage.getItem(KEY(profile)) || 'null')
    if (o && Array.isArray(o.pinned)) {
      const projectChats = cleanProjectChats(o.projectChats)
      return {
        pinned: o.pinned,
        manual: cleanManual(o.manual),
        folders: cleanFolders(o.folders),
        ...(projectChats ? { projectChats } : {}),
        at: Number(o.at) || 0
      }
    }
  } catch {
    /* fresh */
  }
  return { pinned: [], manual: null, folders: [] }
}

function saveLocal(profile: string, o: Order) {
  try {
    localStorage.setItem(KEY(profile), JSON.stringify(o))
  } catch {
    /* ignore */
  }
}

const cache = new Map<string, Order>()
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())

export function getOrder(profile: string): Order {
  let o = cache.get(profile)
  if (!o) {
    o = load(profile)
    cache.set(profile, o)
  }
  return o
}

const pushTimers = new Map<string, ReturnType<typeof setTimeout>>()
function push(profile: string, o: Order) {
  const prev = pushTimers.get(profile)
  if (prev) clearTimeout(prev)
  pushTimers.set(
    profile,
    setTimeout(() => {
      pushTimers.delete(profile)
      api(
        'PUT',
        `${PREFS}?profile=${encodeURIComponent(profile)}`,
        {
          pinned: o.pinned,
          manual: o.manual,
          folders: o.folders,
          projectChats: cleanProjectChats(o.projectChats) ?? {},
          at: o.at || 0
        },
        { profile: false }
      ).catch(() => {})
    }, 1000)
  )
}

export function updateOrder(profile: string, fn: (o: Order) => Order): void {
  const cur = getOrder(profile)
  const updated = fn(cur)
  const projectChats = cleanProjectChats(updated.projectChats)
  const next: Order = withProjectChats(
    { ...updated, folders: cleanFolders(updated.folders), at: Date.now() },
    projectChats
  )
  cache.set(profile, next)
  saveLocal(profile, next)
  emit()
  push(profile, next)
}

/** Drop a chat from any within-section custom order when new activity arrives, so it rises to the top of Today. */
export function unplaceChat(profile: string, id: string): void {
  const cur = getOrder(profile)
  if (!cur.manual?.includes(id)) return
  updateOrder(profile, o => ({ ...o, manual: removeManualId(o.manual, id) }))
}

/** True when at least one subfolder has `folderId` as its direct parent. */
export function hasChildFolders(folders: ChatFolder[], folderId: string): boolean {
  return folders.some(f => f.parentId === folderId)
}

/** Return all descendant folder ids of `folderId` (not including `folderId` itself). */
export function descendantFolderIds(folders: ChatFolder[], folderId: string): Set<string> {
  const out = new Set<string>()
  const stack = [folderId]
  while (stack.length) {
    const cur = stack.pop()!
    for (const f of folders) {
      if (f.parentId === cur && !out.has(f.id) && f.id !== folderId) {
        out.add(f.id)
        stack.push(f.id)
      }
    }
  }
  return out
}

/** Return all ancestor folder ids of `folderId` (from direct parent upward). */
export function ancestorFolderIds(folders: ChatFolder[], folderId: string): Set<string> {
  const byId = new Map(folders.map(f => [f.id, f]))
  const out = new Set<string>()
  let cur = byId.get(folderId)?.parentId
  while (cur && !out.has(cur)) {
    out.add(cur)
    cur = byId.get(cur)?.parentId
  }
  return out
}

/** Return `folderId` together with all of its descendant folder ids (empty set if `folderId` does not exist). */
export function collectFolderSubtreeIds(folders: ChatFolder[], folderId: string): Set<string> {
  if (!folders.some(f => f.id === folderId)) return new Set()
  const out = descendantFolderIds(folders, folderId)
  out.add(folderId)
  return out
}

/** Return all unique chat ids contained in `folderId` and all of its descendant subfolders. */
export function collectFolderChatIds(folders: ChatFolder[], folderId: string): string[] {
  const byId = new Map(folders.map(f => [f.id, f]))
  if (!byId.has(folderId)) return []
  const childrenByParent = new Map<string, ChatFolder[]>()
  for (const f of folders) {
    if (!f.parentId) continue
    const list = childrenByParent.get(f.parentId)
    if (list) list.push(f)
    else childrenByParent.set(f.parentId, [f])
  }
  const visitedFolders = new Set<string>()
  const seenChats = new Set<string>()
  const out: string[] = []
  const walk = (id: string) => {
    if (visitedFolders.has(id)) return
    visitedFolders.add(id)
    const folder = byId.get(id)
    if (!folder) return
    for (const cid of folder.chatIds) {
      if (cid && !seenChats.has(cid)) {
        seenChats.add(cid)
        out.push(cid)
      }
    }
    for (const child of childrenByParent.get(id) ?? []) walk(child.id)
  }
  walk(folderId)
  return out
}

function stripChatsFromFoldersWhere(
  folders: ChatFolder[],
  chatIds: ReadonlySet<string>,
  shouldStrip: (f: ChatFolder) => boolean,
  keepFolderIds?: ReadonlySet<string>
): ChatFolder[] {
  const affected = new Set<string>()
  let cur: ChatFolder[] = []
  for (const f of folders) {
    if (!shouldStrip(f) || !f.chatIds.some(x => chatIds.has(x))) {
      cur.push(f)
      continue
    }
    const rest = f.chatIds.filter(x => !chatIds.has(x))
    if (rest.length > 0) {
      cur.push({ ...f, chatIds: rest })
    } else if (keepFolderIds?.has(f.id)) {
      cur.push({ ...f, chatIds: rest })
    } else if (hasChildFolders(folders, f.id)) {
      affected.add(f.id)
      cur.push({ ...f, chatIds: rest })
    } else if (f.parentId) {
      affected.add(f.parentId)
    }
  }
  // Iteratively prune emptied ancestor folders bottom-up once their last child folder is removed.
  let pruned = affected.size > 0
  while (pruned) {
    pruned = false
    const next: ChatFolder[] = []
    for (const f of cur) {
      if (
        affected.has(f.id) &&
        shouldStrip(f) &&
        f.chatIds.length === 0 &&
        !hasChildFolders(cur, f.id) &&
        !keepFolderIds?.has(f.id)
      ) {
        if (f.parentId) affected.add(f.parentId)
        pruned = true
        continue
      }
      next.push(f)
    }
    cur = next
  }
  return cur
}

/** Remove a set of chat ids from folders, automatically deleting any leaf folder that loses its last chat. */
export function stripChatsFromFolders(folders: ChatFolder[], chatIds: ReadonlySet<string>): ChatFolder[] {
  return stripChatsFromFoldersWhere(folders, chatIds, () => true)
}

/** Remove a chat id from every folder, automatically deleting any leaf folder that becomes empty. */
export function stripChatFromFolders(folders: ChatFolder[], chatId: string): ChatFolder[] {
  return stripChatsFromFolders(folders, new Set([chatId]))
}

/** Assign a chat to a project's `projectChats` list (defaulting to index 0), removing it from any other project's
 *  `projectChats` and stripping it from folders (all folders by default, or only folders outside `projectId` when
 *  `opts.keepInSameProjectFolder` is true). */
export function assignChatToProjectOrder(
  o: Order,
  projectId: string,
  chatId: string,
  atIndex?: number,
  opts?: { keepInSameProjectFolder?: boolean }
): Order {
  const pid = projectId.trim()
  if (!pid || !chatId) return o
  const prev = cleanProjectChats(o.projectChats) ?? {}
  const nextMap: Record<string, string[]> = {}
  for (const [k, ids] of Object.entries(prev)) {
    if (k === pid) continue
    const rest = ids.filter(x => x !== chatId)
    if (rest.length > 0) nextMap[k] = rest
  }
  const existing = (prev[pid] ?? []).filter(x => x !== chatId)
  const pos =
    typeof atIndex === 'number' && Number.isFinite(atIndex)
      ? Math.max(0, Math.min(Math.floor(atIndex), existing.length))
      : 0
  existing.splice(pos, 0, chatId)
  nextMap[pid] = existing
  const keepInSameProjectFolder = Boolean(opts?.keepInSameProjectFolder)
  const folders = keepInSameProjectFolder
    ? stripChatsFromFoldersWhere(o.folders, new Set([chatId]), f => (f.projectId || undefined) !== pid)
    : stripChatFromFolders(o.folders, chatId)
  return withProjectChats({ ...o, folders }, nextMap)
}

/** Remove a chat from `projectChats` (for `projectId` if specified, or across all projects). */
export function removeChatFromProjectOrder(o: Order, chatId: string, projectId?: string): Order {
  if (!chatId || !o.projectChats) return o
  const prev = cleanProjectChats(o.projectChats)
  if (!prev) return withProjectChats(o, undefined)
  const targetPid = projectId?.trim() || undefined
  let changed = false
  const nextMap: Record<string, string[]> = {}
  for (const [pid, ids] of Object.entries(prev)) {
    if (targetPid && pid !== targetPid) {
      nextMap[pid] = ids
      continue
    }
    const rest = ids.filter(x => x !== chatId)
    if (rest.length !== ids.length) changed = true
    if (rest.length > 0) nextMap[pid] = rest
  }
  if (!changed) return o
  return withProjectChats(o, Object.keys(nextMap).length > 0 ? nextMap : undefined)
}

/** Pick a default folder name that doesn't collide with existing folders in this profile. */
export function nextFolderName(folders: ChatFolder[], base = 'Folder'): string {
  const taken = new Set(folders.map(f => f.name.toLowerCase()))
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base} ${i}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${base} ${folders.length + 1}`
}

/** Find the folder containing a chat, if any. */
export function folderOfChat(folders: ChatFolder[], chatId: string): ChatFolder | undefined {
  return folders.find(f => f.chatIds.includes(chatId))
}

/** Create a new folder (expanded) containing `chatIds`, removing those chats from pins, other folders (deleting any leaf folder that becomes empty) and section manual order. */
export function createFolder(
  o: Order,
  name: string,
  chatIds: string[] = [],
  projectId?: string,
  parentId?: string
): { order: Order; id: string } {
  const id = `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const unique = [...new Set(chatIds.filter(Boolean))]
  const moved = new Set(unique)
  let manual = o.manual
  for (const cid of unique) manual = removeManualId(manual, cid)
  const parent = parentId ? o.folders.find(f => f.id === parentId) : undefined
  const resolvedProjectId = parent ? parent.projectId : projectId
  const resolvedParentId = parent ? parent.id : undefined
  const ancestors = resolvedParentId ? new Set([resolvedParentId, ...ancestorFolderIds(o.folders, resolvedParentId)]) : null
  const keepParents = resolvedParentId ? new Set([resolvedParentId]) : undefined
  const folders = stripChatsFromFoldersWhere(o.folders, moved, () => true, keepParents).map(f =>
    ancestors && ancestors.has(f.id) ? { ...f, collapsed: false } : f
  )
  const scopeFolders = o.folders.filter(f => (f.projectId || undefined) === (resolvedProjectId || undefined))
  folders.push({
    id,
    name: name.trim() || nextFolderName(scopeFolders),
    chatIds: unique,
    collapsed: false,
    ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
    ...(resolvedParentId ? { parentId: resolvedParentId } : {})
  })
  const projectChats = stripChatsFromProjectChats(o.projectChats, moved, resolvedProjectId)
  return {
    id,
    order: withProjectChats({ ...o, pinned: o.pinned.filter(x => !moved.has(x)), manual, folders }, projectChats)
  }
}

/** Move a chat into an existing folder (removing it from pins, other folders — deleting any leaf source folder that becomes empty — other projects' `projectChats`, and section manual order). Expands the folder and its ancestors unless `opts.keepCollapsed` is true. */
export function addChatToFolder(
  o: Order,
  folderId: string,
  chatId: string,
  atIndex?: number,
  opts?: { keepCollapsed?: boolean }
): Order {
  const targetFolder = o.folders.find(f => f.id === folderId)
  if (!targetFolder) return o
  const keepCollapsed = Boolean(opts?.keepCollapsed)
  const expand = keepCollapsed ? null : new Set([folderId, ...ancestorFolderIds(o.folders, folderId)])
  const folders: ChatFolder[] = []
  for (const f of o.folders) {
    const rest = f.chatIds.filter(x => x !== chatId)
    if (f.id !== folderId) {
      if (rest.length === f.chatIds.length) {
        folders.push(expand?.has(f.id) ? { ...f, collapsed: false } : f)
      } else if (rest.length > 0 || hasChildFolders(o.folders, f.id)) {
        folders.push({ ...f, chatIds: rest, ...(expand?.has(f.id) ? { collapsed: false } : {}) })
      }
      continue
    }
    const pos = atIndex == null ? rest.length : Math.max(0, Math.min(atIndex, rest.length))
    rest.splice(pos, 0, chatId)
    folders.push(keepCollapsed ? { ...f, chatIds: rest } : { ...f, chatIds: rest, collapsed: false })
  }
  const projectChats = stripChatsFromProjectChats(o.projectChats, new Set([chatId]), targetFolder.projectId || undefined)
  return withProjectChats(
    { ...o, pinned: o.pinned.filter(x => x !== chatId), manual: removeManualId(o.manual, chatId), folders },
    projectChats
  )
}

/** Remove a chat from whichever folder contains it, automatically deleting the leaf folder if it was the last chat. */
export function removeChatFromFolder(o: Order, chatId: string): Order {
  return { ...o, folders: stripChatFromFolders(o.folders, chatId) }
}

/** Rename an existing folder. */
export function renameFolder(o: Order, folderId: string, name: string): Order {
  const clean = name.trim()
  if (!clean) return o
  return { ...o, folders: o.folders.map(f => (f.id === folderId ? { ...f, name: clean } : f)) }
}

/** Delete a folder (ungrouping its chats and re-parenting any child subfolders one level up without deleting them). */
export function deleteFolder(o: Order, folderId: string): Order {
  const target = o.folders.find(f => f.id === folderId)
  if (!target) return o
  const parentId = target.parentId
  return {
    ...o,
    folders: o.folders
      .filter(f => f.id !== folderId)
      .map(f => {
        if (f.parentId !== folderId) return f
        const next = { ...f }
        if (parentId) next.parentId = parentId
        else delete next.parentId
        return next
      })
  }
}

/** Reorder a group of sibling folders in place while preserving the positions of all other folders. */
export function reorderFolders(o: Order, orderedIds: string[]): Order {
  if (orderedIds.length < 2) return o
  const set = new Set(orderedIds)
  const slots: number[] = []
  const byId = new Map<string, ChatFolder>()
  o.folders.forEach((f, i) => {
    if (set.has(f.id)) {
      slots.push(i)
      byId.set(f.id, f)
    }
  })
  if (slots.length !== orderedIds.length) return o
  const next = [...o.folders]
  orderedIds.forEach((id, k) => {
    const item = byId.get(id)
    if (item) next[slots[k]] = item
  })
  return { ...o, folders: next }
}

/** Move a folder up (-1) or down (+1) among its siblings in the same scope (project + parent). */
export function moveFolderByStep(o: Order, folderId: string, delta: -1 | 1): Order {
  const target = o.folders.find(f => f.id === folderId)
  if (!target) return o
  const siblings = o.folders
    .filter(f => (f.projectId || undefined) === (target.projectId || undefined) && (f.parentId || undefined) === (target.parentId || undefined))
    .map(f => f.id)
  const idx = siblings.indexOf(folderId)
  const nextIdx = idx + delta
  if (idx < 0 || nextIdx < 0 || nextIdx >= siblings.length) return o
  const reordered = [...siblings]
  reordered.splice(idx, 1)
  reordered.splice(nextIdx, 0, folderId)
  return reorderFolders(o, reordered)
}

/** Atomically move a folder to `newParentId` (or root of its project scope when omitted) and insert it at `atIndex`
 *  within the target `(projectId, parentId)` sibling group (appending when `atIndex` is omitted). Validates same
 *  `projectId`, non-self, and non-descendant; expands `newParentId` and its ancestors when nesting unless
 *  `opts.keepCollapsed` is true. */
export function moveFolder(
  o: Order,
  folderId: string,
  newParentId?: string,
  atIndex?: number,
  opts?: { keepCollapsed?: boolean }
): Order {
  const target = o.folders.find(f => f.id === folderId)
  if (!target) return o
  const scopeProject = target.projectId || undefined
  const oldParent = target.parentId || undefined
  const cleanParent = newParentId?.trim() || undefined
  if (cleanParent) {
    if (cleanParent === folderId) return o
    const parent = o.folders.find(f => f.id === cleanParent)
    if (!parent) return o
    if ((parent.projectId || undefined) !== scopeProject) return o
    if (descendantFolderIds(o.folders, folderId).has(cleanParent)) return o
  }
  const oldSiblings = o.folders.filter(
    f => (f.projectId || undefined) === scopeProject && (f.parentId || undefined) === oldParent
  )
  const oldIdx = oldSiblings.findIndex(f => f.id === folderId)
  const rest = o.folders.filter(f => f.id !== folderId)
  const targetSiblingIndices: number[] = []
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i]
    if ((f.projectId || undefined) === scopeProject && (f.parentId || undefined) === cleanParent) {
      targetSiblingIndices.push(i)
    }
  }
  const hasIndex = typeof atIndex === 'number' && Number.isFinite(atIndex)
  let pos: number
  if (!hasIndex) {
    if (oldParent === cleanParent) return o
    pos = targetSiblingIndices.length
  } else {
    pos = Math.max(0, Math.min(Math.floor(atIndex), targetSiblingIndices.length))
    if (oldParent === cleanParent && pos === oldIdx) return o
  }
  const insertAt =
    targetSiblingIndices.length === 0
      ? rest.length
      : pos < targetSiblingIndices.length
        ? targetSiblingIndices[pos]
        : targetSiblingIndices[targetSiblingIndices.length - 1] + 1
  const moved: ChatFolder = { ...target }
  if (cleanParent) moved.parentId = cleanParent
  else delete moved.parentId
  const keepCollapsed = Boolean(opts?.keepCollapsed)
  const expand =
    cleanParent && !keepCollapsed ? new Set([cleanParent, ...ancestorFolderIds(o.folders, cleanParent)]) : null
  const nextFolders = rest.map(f => (expand && expand.has(f.id) ? { ...f, collapsed: false } : f))
  nextFolders.splice(insertAt, 0, moved)
  return { ...o, folders: nextFolders }
}

/** Move a folder (and cascade `projectId` to all of its descendant subfolders) into `projectId` (or root when
 *  omitted) and optional `newParentId`, inserting at `atIndex` (or end) within the target `(projectId, parentId)`
 *  sibling group. Validates `newParentId` (must exist, not self, not descendant, and belong to target `projectId`),
 *  expands `newParentId` and its ancestors unless `opts.keepCollapsed` is true, and removes subtree chats from `projectChats`. */
export function moveFolderToProject(
  o: Order,
  folderId: string,
  projectId?: string,
  newParentId?: string,
  atIndex?: number,
  opts?: { keepCollapsed?: boolean }
): Order {
  const target = o.folders.find(f => f.id === folderId)
  if (!target) return o
  const oldProject = target.projectId || undefined
  const oldParent = target.parentId || undefined
  const targetProject = projectId?.trim() || undefined
  const cleanParent = newParentId?.trim() || undefined
  const subtree = collectFolderSubtreeIds(o.folders, folderId)
  if (cleanParent) {
    if (cleanParent === folderId || subtree.has(cleanParent)) return o
    const parent = o.folders.find(f => f.id === cleanParent)
    if (!parent) return o
    if ((parent.projectId || undefined) !== targetProject) return o
  }
  const sameProject = oldProject === targetProject
  const sameParent = oldParent === cleanParent
  const oldSiblings = o.folders.filter(
    f => (f.projectId || undefined) === oldProject && (f.parentId || undefined) === oldParent
  )
  const oldIdx = oldSiblings.findIndex(f => f.id === folderId)
  const rest = o.folders.filter(f => f.id !== folderId)
  const targetSiblingIndices: number[] = []
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i]
    if ((f.projectId || undefined) === targetProject && (f.parentId || undefined) === cleanParent) {
      targetSiblingIndices.push(i)
    }
  }
  const hasIndex = typeof atIndex === 'number' && Number.isFinite(atIndex)
  let pos: number
  if (!hasIndex) {
    if (sameProject && sameParent) return o
    pos = targetSiblingIndices.length
  } else {
    pos = Math.max(0, Math.min(Math.floor(atIndex), targetSiblingIndices.length))
    if (sameProject && sameParent && pos === oldIdx) return o
  }
  const insertAt =
    targetSiblingIndices.length === 0
      ? rest.length
      : pos < targetSiblingIndices.length
        ? targetSiblingIndices[pos]
        : targetSiblingIndices[targetSiblingIndices.length - 1] + 1
  const moved: ChatFolder = { ...target }
  if (targetProject) moved.projectId = targetProject
  else delete moved.projectId
  if (cleanParent) moved.parentId = cleanParent
  else delete moved.parentId
  const keepCollapsed = Boolean(opts?.keepCollapsed)
  const expand =
    cleanParent && !keepCollapsed ? new Set([cleanParent, ...ancestorFolderIds(o.folders, cleanParent)]) : null
  const nextFolders = rest.map(f => {
    const inSubtree = subtree.has(f.id)
    const shouldExpand = Boolean(expand && expand.has(f.id))
    if (!inSubtree && !shouldExpand) return f
    const copy: ChatFolder = { ...f }
    if (inSubtree) {
      if (targetProject) copy.projectId = targetProject
      else delete copy.projectId
    }
    if (shouldExpand) copy.collapsed = false
    return copy
  })
  nextFolders.splice(insertAt, 0, moved)
  const subtreeChats = new Set(collectFolderChatIds(o.folders, folderId))
  const projectChats = stripChatsFromProjectChats(o.projectChats, subtreeChats)
  return withProjectChats({ ...o, folders: nextFolders }, projectChats)
}

/** Nest a folder inside `newParentId` (or unnest to top level of its scope when `newParentId` is omitted). Prevents cycles and cross-project nesting. */
export function nestFolder(o: Order, folderId: string, newParentId?: string): Order {
  return moveFolder(o, folderId, newParentId)
}

/** Expand or collapse a folder (persisted). */
export function toggleFolderCollapsed(o: Order, folderId: string, collapsed?: boolean): Order {
  return {
    ...o,
    folders: o.folders.map(f => (f.id === folderId ? { ...f, collapsed: collapsed ?? !f.collapsed } : f))
  }
}

/** Reorder chats inside a folder while keeping any hidden/unlisted ids in order. */
export function reorderFolderChats(o: Order, folderId: string, nextIds: string[]): Order {
  return {
    ...o,
    folders: o.folders.map(f => {
      if (f.id !== folderId) return f
      const seen = new Set(nextIds)
      return { ...f, chatIds: [...nextIds, ...f.chatIds.filter(x => !seen.has(x))] }
    })
  }
}

const synced = new Set<string>()
/** Pull the phone's copy once per profile per run; adopt it if newer, else upload ours (debounced like any change). The
 *  local copy is compared as it is when the answer arrives, not when it was asked for: a pin or a reorder made while the
 *  answer was on its way is newer than the phone's copy and must not be overwritten by it. */
export function syncOrder(profile: string): void {
  if (synced.has(profile)) return
  synced.add(profile)
  api<{ order: Order | null }>('GET', `${PREFS}?profile=${encodeURIComponent(profile)}`, undefined, { profile: false })
    .then(r => {
      const local = getOrder(profile)
      const remote = r.order
      if (remote && Array.isArray(remote.pinned) && (remote.at || 0) > (local.at || 0)) {
        const hasRemoteProjectChats =
          remote.projectChats !== undefined &&
          remote.projectChats !== null &&
          typeof remote.projectChats === 'object' &&
          !Array.isArray(remote.projectChats)
        const projectChats = hasRemoteProjectChats
          ? cleanProjectChats(remote.projectChats)
          : cleanProjectChats(local.projectChats)
        const next: Order = {
          pinned: remote.pinned,
          manual: cleanManual(remote.manual),
          folders: Array.isArray(remote.folders) ? cleanFolders(remote.folders) : local.folders,
          ...(projectChats ? { projectChats } : {}),
          at: remote.at
        }
        cache.set(profile, next)
        saveLocal(profile, next)
        emit()
      } else if (
        (local.at || 0) > (remote?.at || 0) ||
        (!remote && (local.pinned.length || local.manual || local.folders.length || Boolean(cleanProjectChats(local.projectChats))))
      ) {
        const o = { ...local, at: local.at || Date.now() }
        cache.set(profile, o)
        saveLocal(profile, o)
        push(profile, o) // the same debounced upload as a change: one PUT, the newest copy, when a change is already on its way
      }
    })
    .catch(() => synced.delete(profile)) // retry on the next mount
}

export function useOrder(profile: string) {
  const order = useSyncExternalStore(
    cb => (subs.add(cb), () => subs.delete(cb)),
    () => getOrder(profile)
  )
  useEffect(() => syncOrder(profile), [profile])
  const setOrder = useCallback((fn: (o: Order) => Order) => updateOrder(profile, fn), [profile])
  return [order, setOrder] as const
}
