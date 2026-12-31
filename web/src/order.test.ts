// @vitest-environment happy-dom
// order.ts syncOrder: the phone's copy (plugin GET /prefs) is compared with the local copy as it is when the answer
// arrives. A pin made while the answer was on its way is newer and must survive and reach the plugin.
import { beforeEach, describe, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({
  puts: [] as { pinned: string[]; projectChats?: Record<string, string[]>; at: number }[],
  answer: null as null | ((v: unknown) => void)
}))
vi.mock('./api', () => ({
  api: vi.fn((method: string, _path: string, body?: { pinned: string[]; projectChats?: Record<string, string[]>; at: number }) => {
    if (method === 'PUT') {
      net.puts.push(body!)
      return Promise.resolve({})
    }
    return new Promise(res => (net.answer = res)) // GET: held until the test answers
  })
}))

import {
  addChatToFolder,
  ancestorFolderIds,
  assignChatToProjectOrder,
  collectFolderChatIds,
  collectFolderSubtreeIds,
  createFolder,
  deleteFolder,
  descendantFolderIds,
  folderOfChat,
  getOrder,
  hasChildFolders,
  moveFolder,
  moveFolderByStep,
  moveFolderToProject,
  nestFolder,
  nextFolderName,
  removeChatFromFolder,
  removeChatFromProjectOrder,
  renameFolder,
  reorderFolderChats,
  reorderFolders,
  syncOrder,
  toggleFolderCollapsed,
  updateOrder,
  type Order
} from './order'

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0))
}

describe('syncOrder', () => {
  beforeEach(() => {
    net.puts.length = 0
    net.answer = null
    localStorage.clear()
  })

  test('a pin made while the GET is on its way is kept and uploaded, not replaced by the older remote copy', async () => {
    syncOrder('race')
    expect(net.answer).toBeTypeOf('function')
    updateOrder('race', o => ({ ...o, pinned: ['s-43'] }))
    const pinAt = getOrder('race').at!
    net.answer!({ order: { pinned: [], manual: null, at: pinAt - 20000 } })
    await flush()
    expect(getOrder('race').pinned).toEqual(['s-43'])
    expect(JSON.parse(localStorage.getItem('hm.order.v1.race') || 'null').pinned).toEqual(['s-43'])
    // One upload, the newest copy: the pin's own and the sync's are the same debounced write.
    await new Promise(r => setTimeout(r, 1100))
    expect(net.puts.map(p => p.pinned)).toEqual([['s-43']])
    expect(net.puts[0].at).toBe(pinAt)
  })

  test('a newer remote copy still wins over an older local one', async () => {
    updateOrder('newer', o => ({ ...o, pinned: ['old'] }))
    const localAt = getOrder('newer').at!
    syncOrder('newer')
    net.answer!({ order: { pinned: ['phone'], manual: null, at: localAt + 1000 } })
    await flush()
    expect(getOrder('newer').pinned).toEqual(['phone'])
  })

  test('syncOrder syncs folders per profile without leaking across profiles', async () => {
    updateOrder('prof-a', o => createFolder(o, 'Work', ['c-1', 'c-2']).order)
    updateOrder('prof-b', o => createFolder(o, 'Personal', ['p-1']).order)
    const atA = getOrder('prof-a').at!
    syncOrder('prof-a')
    net.answer!({ order: { pinned: ['p-9'], manual: null, folders: [{ id: 'f-remote', name: 'Synced', chatIds: ['c-3'], collapsed: true }], at: atA + 500 } })
    await flush()
    expect(getOrder('prof-a').folders).toEqual([{ id: 'f-remote', name: 'Synced', chatIds: ['c-3'], collapsed: true }])
    expect(getOrder('prof-b').folders.map(f => f.name)).toEqual(['Personal'])
  })
})

describe('chat folders', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('create, add, remove, rename, collapse, reorder, and delete folders persistently', () => {
    const base = { pinned: ['c-1'], manual: ['#sections', 'c-2', 'c-3'], folders: [] }
    const created = createFolder(base, nextFolderName(base.folders), ['c-1', 'c-2'])
    expect(created.order.pinned).toEqual([])
    expect(created.order.manual).toEqual(['#sections', 'c-3'])
    expect(created.order.folders).toHaveLength(1)
    expect(created.order.folders[0].name).toBe('Folder 1')
    expect(created.order.folders[0].chatIds).toEqual(['c-1', 'c-2'])
    expect(created.order.folders[0].collapsed).toBe(false)

    const second = createFolder(created.order, nextFolderName(created.order.folders), [])
    expect(second.order.folders[1].name).toBe('Folder 2')

    const moved = addChatToFolder(second.order, second.id, 'c-2')
    expect(folderOfChat(moved.folders, 'c-2')?.id).toBe(second.id)
    expect(moved.folders[0].chatIds).toEqual(['c-1'])
    expect(moved.folders[1].chatIds).toEqual(['c-2'])

    const reordered = reorderFolderChats(addChatToFolder(moved, created.id, 'c-3'), created.id, ['c-3', 'c-1'])
    expect(reordered.folders[0].chatIds).toEqual(['c-3', 'c-1'])

    const collapsed = toggleFolderCollapsed(reordered, created.id)
    expect(collapsed.folders[0].collapsed).toBe(true)

    const renamed = renameFolder(collapsed, created.id, 'Projects')
    expect(renamed.folders[0].name).toBe('Projects')

    // Removing the last chat from a folder automatically deletes that folder.
    const emptied = removeChatFromFolder(renamed, 'c-2')
    expect(emptied.folders.find(f => f.id === second.id)).toBeUndefined()
    expect(emptied.folders.map(f => f.id)).toEqual([created.id])

    // Moving the last chat out of a folder into another folder also deletes the emptied source folder,
    // while an explicitly created empty folder that wasn't touched remains.
    const extra = createFolder(emptied, 'Staging', [])
    const solo = createFolder(extra.order, 'Solo', ['c-9'])
    const transferred = addChatToFolder(solo.order, created.id, 'c-9')
    expect(transferred.folders.find(f => f.id === solo.id)).toBeUndefined()
    expect(transferred.folders.find(f => f.id === extra.id)?.chatIds).toEqual([])

    const deleted = deleteFolder(emptied, created.id)
    expect(deleted.folders).toEqual([])
  })

  test('preserves local folders when an older plugin returns prefs without a folders field', async () => {
    localStorage.setItem(
      'hm.order.v1.legacy-plugin',
      JSON.stringify({ pinned: ['c-1'], manual: null, folders: [{ id: 'f1', name: 'Work', chatIds: ['c-2'], collapsed: false }], at: 100 })
    )
    syncOrder('legacy-plugin')
    net.answer!({ order: { pinned: ['c-1', 'c-3'], manual: null, at: 200 } })
    await flush()
    const merged = getOrder('legacy-plugin')
    expect(merged.pinned).toEqual(['c-1', 'c-3'])
    expect(merged.folders).toEqual([{ id: 'f1', name: 'Work', chatIds: ['c-2'], collapsed: false }])
  })

  test('supports nested folders, sibling reordering, cycle prevention, and non-leaf retention', () => {
    const a = createFolder({ pinned: [], manual: null, folders: [] }, 'Alpha', ['c-1'])
    const b = createFolder(a.order, 'Beta', ['c-2'])
    const c = createFolder(b.order, 'Gamma', ['c-3'])

    // Reorder top-level siblings by step and by explicit id list.
    const movedUp = moveFolderByStep(c.order, c.id, -1)
    expect(movedUp.folders.map(f => f.id)).toEqual([a.id, c.id, b.id])
    const reordered = reorderFolders(movedUp, [b.id, a.id, c.id])
    expect(reordered.folders.map(f => f.id)).toEqual([b.id, a.id, c.id])

    // Nest Gamma inside Alpha, then create a subfolder inside Gamma.
    const nested = nestFolder(toggleFolderCollapsed(reordered, a.id, true), c.id, a.id)
    expect(nested.folders.find(f => f.id === c.id)?.parentId).toBe(a.id)
    expect(nested.folders.find(f => f.id === a.id)?.collapsed).toBe(false)
    expect(hasChildFolders(nested.folders, a.id)).toBe(true)

    const deep = createFolder(nested, 'Deep', ['c-4'], undefined, c.id)
    expect(deep.order.folders.find(f => f.id === deep.id)?.parentId).toBe(c.id)
    expect([...descendantFolderIds(deep.order.folders, a.id)].sort()).toEqual([c.id, deep.id].sort())
    expect([...ancestorFolderIds(deep.order.folders, deep.id)]).toEqual([c.id, a.id])

    // Prevent cycles and self-nesting.
    expect(nestFolder(deep.order, a.id, deep.id)).toBe(deep.order)
    expect(nestFolder(deep.order, a.id, a.id)).toBe(deep.order)

    // Prevent cross-project nesting.
    const projFolder = createFolder(deep.order, 'Proj', [], 'proj-1')
    expect(nestFolder(projFolder.order, projFolder.id, a.id)).toBe(projFolder.order)
    expect(nestFolder(projFolder.order, a.id, projFolder.id)).toBe(projFolder.order)

    // Removing the last direct chat of a parent folder keeps it while it has child folders.
    const keptParent = removeChatFromFolder(projFolder.order, 'c-1')
    expect(keptParent.folders.find(f => f.id === a.id)?.chatIds).toEqual([])

    // Deleting an intermediate folder promotes its children one level up.
    const promoted = deleteFolder(keptParent, c.id)
    expect(promoted.folders.find(f => f.id === deep.id)?.parentId).toBe(a.id)

    // Unnesting moves a subfolder back to root.
    const unnested = nestFolder(promoted, deep.id, undefined)
    expect(unnested.folders.find(f => f.id === deep.id)?.parentId).toBeUndefined()
  })

  test('moveFolder atomically reorders siblings, reparents at exact index, expands ancestors, and rejects invalid moves', () => {
    const f1 = createFolder({ pinned: [], manual: null, folders: [] }, 'One', ['c-1'])
    const f2 = createFolder(f1.order, 'Two', ['c-2'])
    const f3 = createFolder(f2.order, 'Three', ['c-3'])
    const p1 = createFolder(f3.order, 'ProjA', ['p-1'], 'proj-1')
    const p2 = createFolder(p1.order, 'ProjB', ['p-2'], 'proj-1')
    const rootIds = (o: typeof p2.order, parentId?: string) =>
      o.folders.filter(f => !f.projectId && (f.parentId || undefined) === parentId).map(f => f.id)
    const projIds = (o: typeof p2.order, parentId?: string) =>
      o.folders.filter(f => f.projectId === 'proj-1' && (f.parentId || undefined) === parentId).map(f => f.id)

    // Same-parent no-op returns identical reference.
    expect(moveFolder(p2.order, f1.id, undefined, 0)).toBe(p2.order)
    expect(moveFolder(p2.order, f2.id, undefined, 1)).toBe(p2.order)
    expect(moveFolder(p2.order, f2.id, undefined)).toBe(p2.order)

    // Same-parent reorder to exact target index (forward and backward), preserving other scopes.
    const fwd = moveFolder(p2.order, f1.id, undefined, 1)
    expect(rootIds(fwd)).toEqual([f2.id, f1.id, f3.id])
    expect(projIds(fwd)).toEqual([p1.id, p2.id])

    const toEnd = moveFolder(fwd, f2.id, undefined, 99)
    expect(rootIds(toEnd)).toEqual([f1.id, f3.id, f2.id])

    const toStart = moveFolder(toEnd, f2.id, undefined, -5)
    expect(rootIds(toStart)).toEqual([f2.id, f1.id, f3.id])

    // Nest into a collapsed parent with a collapsed grandparent: expands both target and ancestors.
    const sub = createFolder(toStart, 'Sub', ['c-4'], undefined, f1.id)
    const collapsedBoth = toggleFolderCollapsed(toggleFolderCollapsed(sub.order, f1.id, true), sub.id, true)
    const nestedAtZero = moveFolder(collapsedBoth, f3.id, sub.id, 0)
    expect(nestedAtZero.folders.find(f => f.id === f3.id)?.parentId).toBe(sub.id)
    expect(nestedAtZero.folders.find(f => f.id === sub.id)?.collapsed).toBe(false)
    expect(nestedAtZero.folders.find(f => f.id === f1.id)?.collapsed).toBe(false)
    expect(rootIds(nestedAtZero, sub.id)).toEqual([f3.id])

    // Insert second child at index 0 before existing child.
    const nestedBefore = moveFolder(nestedAtZero, f2.id, sub.id, 0)
    expect(rootIds(nestedBefore, sub.id)).toEqual([f2.id, f3.id])

    // Reorder children inside the same parent.
    const reorderedKids = moveFolder(nestedBefore, f2.id, sub.id, 1)
    expect(rootIds(reorderedKids, sub.id)).toEqual([f3.id, f2.id])

    // Unnest a deeply nested folder straight to root at an exact slot.
    const unnestedTop = moveFolder(reorderedKids, f2.id, undefined, 0)
    expect(unnestedTop.folders.find(f => f.id === f2.id)?.parentId).toBeUndefined()
    expect(rootIds(unnestedTop)).toEqual([f2.id, f1.id])

    // Unnest another subfolder after f1 (index 2).
    const unnestedEnd = moveFolder(unnestedTop, f3.id, undefined, 2)
    expect(rootIds(unnestedEnd)).toEqual([f2.id, f1.id, f3.id])

    // Moving a parent folder keeps its subtree attached.
    const movedParent = moveFolder(unnestedEnd, f1.id, undefined, 0)
    expect(rootIds(movedParent)).toEqual([f1.id, f2.id, f3.id])
    expect(rootIds(movedParent, f1.id)).toEqual([sub.id])

    // Rejects missing folder, missing parent, self-nest, descendant-nest, and cross-project moves.
    expect(moveFolder(movedParent, 'missing', undefined, 0)).toBe(movedParent)
    expect(moveFolder(movedParent, f1.id, 'no-such-parent', 0)).toBe(movedParent)
    expect(moveFolder(movedParent, f1.id, f1.id, 0)).toBe(movedParent)
    expect(moveFolder(movedParent, f1.id, sub.id, 0)).toBe(movedParent)
    expect(moveFolder(movedParent, f1.id, p1.id, 0)).toBe(movedParent)
    expect(moveFolder(movedParent, p1.id, f1.id, 0)).toBe(movedParent)

    // Project-scoped sibling reordering and nesting works within the same project.
    const projNested = moveFolder(movedParent, p2.id, p1.id, 0)
    expect(projIds(projNested)).toEqual([p1.id])
    expect(projIds(projNested, p1.id)).toEqual([p2.id])
    const projUnnested = moveFolder(projNested, p2.id, undefined, 0)
    expect(projIds(projUnnested)).toEqual([p2.id, p1.id])
  })

  test('moveFolder handles cross-branch subtree moves and non-root no-op edge cases', () => {
    const a = createFolder({ pinned: [], manual: null, folders: [] }, 'BranchA', ['c-1'])
    const b = createFolder(a.order, 'BranchB', ['c-2'])
    const a1 = createFolder(b.order, 'A1', ['c-3'], undefined, a.id)
    const a2 = createFolder(a1.order, 'A2', ['c-4'], undefined, a.id)
    const a1Deep = createFolder(a2.order, 'A1Deep', ['c-5'], undefined, a1.id)
    const b1 = createFolder(a1Deep.order, 'B1', ['c-6'], undefined, b.id)
    const b2 = createFolder(b1.order, 'B2', ['c-7'], undefined, b.id)
    const kidsOf = (o: typeof b2.order, parentId?: string) =>
      o.folders.filter(f => !f.projectId && (f.parentId || undefined) === parentId).map(f => f.id)

    // Non-root no-op returns identical reference (exact index, omitted index, and clamped boundary index)
    expect(moveFolder(b2.order, a1.id, a.id, 0)).toBe(b2.order)
    expect(moveFolder(b2.order, a2.id, a.id, 1)).toBe(b2.order)
    expect(moveFolder(b2.order, a2.id, a.id, 99)).toBe(b2.order)
    expect(moveFolder(b2.order, a1.id, a.id, -3)).toBe(b2.order)
    expect(moveFolder(b2.order, a1.id, a.id)).toBe(b2.order)

    // Cross-branch move of a subtree (a1 with child a1Deep) into collapsed BranchB at middle index 1
    const collapsedB = toggleFolderCollapsed(b2.order, b.id, true)
    const movedAcross = moveFolder(collapsedB, a1.id, b.id, 1)
    expect(kidsOf(movedAcross, a.id)).toEqual([a2.id])
    expect(kidsOf(movedAcross, b.id)).toEqual([b1.id, a1.id, b2.id])
    expect(kidsOf(movedAcross, a1.id)).toEqual([a1Deep.id])
    expect(movedAcross.folders.find(f => f.id === b.id)?.collapsed).toBe(false)

    // Cross-branch append (omitted atIndex) moves a2 to end of BranchB
    const appendedAcross = moveFolder(movedAcross, a2.id, b.id)
    expect(kidsOf(appendedAcross, a.id)).toEqual([])
    expect(kidsOf(appendedAcross, b.id)).toEqual([b1.id, a1.id, b2.id, a2.id])

    // Moving a2 into a1 (depth 2) at index 0 places it before a1Deep
    const intoSubtree = moveFolder(appendedAcross, a2.id, a1.id, 0)
    expect(kidsOf(intoSubtree, a1.id)).toEqual([a2.id, a1Deep.id])
    expect(kidsOf(intoSubtree, b.id)).toEqual([b1.id, a1.id, b2.id])
  })

  test('addChatToFolder inserts at exact atIndex and expands target and ancestors', () => {
    const p = createFolder({ pinned: [], manual: null, folders: [] }, 'Parent', ['c-p'])
    const sub = createFolder(p.order, 'Sub', ['c-1', 'c-2', 'c-3'], undefined, p.id)
    const collapsed = toggleFolderCollapsed(toggleFolderCollapsed(sub.order, p.id, true), sub.id, true)

    const atStart = addChatToFolder(collapsed, sub.id, 'c-new0', 0)
    expect(atStart.folders.find(f => f.id === sub.id)?.chatIds).toEqual(['c-new0', 'c-1', 'c-2', 'c-3'])
    expect(atStart.folders.find(f => f.id === p.id)?.collapsed).toBe(false)
    expect(atStart.folders.find(f => f.id === sub.id)?.collapsed).toBe(false)

    const atMid = addChatToFolder(atStart, sub.id, 'c-mid', 2)
    expect(atMid.folders.find(f => f.id === sub.id)?.chatIds).toEqual(['c-new0', 'c-1', 'c-mid', 'c-2', 'c-3'])

    const atEnd = addChatToFolder(atMid, sub.id, 'c-end', 99)
    expect(atEnd.folders.find(f => f.id === sub.id)?.chatIds).toEqual(['c-new0', 'c-1', 'c-mid', 'c-2', 'c-3', 'c-end'])
  })
})

describe('project chats and cross-project folder moves', () => {
  beforeEach(() => {
    net.puts.length = 0
    net.answer = null
    localStorage.clear()
  })

  test('collectFolderSubtreeIds and collectFolderChatIds gather unique chats across nested folders', () => {
    const root = createFolder({ pinned: [], manual: null, folders: [] }, 'Root', ['c-1', 'c-2'])
    const childA = createFolder(root.order, 'ChildA', ['c-3'], undefined, root.id)
    const childB = createFolder(childA.order, 'ChildB', ['c-4'], undefined, root.id)
    const grand = createFolder(childB.order, 'Grand', ['c-5', 'c-6'], undefined, childA.id)
    const other = createFolder(grand.order, 'Other', ['c-9'])

    expect([...collectFolderSubtreeIds(other.order.folders, root.id)].sort()).toEqual(
      [root.id, childA.id, childB.id, grand.id].sort()
    )
    expect(collectFolderSubtreeIds(other.order.folders, 'missing').size).toBe(0)
    expect(collectFolderChatIds(other.order.folders, root.id)).toEqual(['c-1', 'c-2', 'c-3', 'c-5', 'c-6', 'c-4'])
    expect(collectFolderChatIds(other.order.folders, childA.id)).toEqual(['c-3', 'c-5', 'c-6'])
    expect(collectFolderChatIds(other.order.folders, 'missing')).toEqual([])
  })

  test('assignChatToProjectOrder inserts at index 0 or explicit index, dedupes across projects, and strips folders', () => {
    const rootF = createFolder({ pinned: [], manual: null, folders: [] }, 'RootF', ['c-1'])
    const projAF = createFolder(rootF.order, 'ProjAF', ['c-2', 'c-keep'], 'proj-a')
    const projBF = createFolder(projAF.order, 'ProjBF', ['c-3'], 'proj-b')

    // Assign c-1 to proj-a (default index 0): strips from rootF and deletes emptied leaf folder.
    const s1 = assignChatToProjectOrder(projBF.order, 'proj-a', 'c-1')
    expect(s1.projectChats).toEqual({ 'proj-a': ['c-1'] })
    expect(s1.folders.find(f => f.id === rootF.id)).toBeUndefined()

    // Assign c-2 directly to proj-a (default keepInSameProjectFolder: false) strips it from projAF too.
    const s2 = assignChatToProjectOrder(s1, 'proj-a', 'c-2')
    expect(s2.projectChats).toEqual({ 'proj-a': ['c-2', 'c-1'] })
    expect(s2.folders.find(f => f.id === projAF.id)?.chatIds).toEqual(['c-keep'])

    // Explicit atIndex places chat at requested slot (clamped).
    const s3 = assignChatToProjectOrder(s2, 'proj-a', 'c-mid', 1)
    expect(s3.projectChats?.['proj-a']).toEqual(['c-2', 'c-mid', 'c-1'])
    const s4 = assignChatToProjectOrder(s3, 'proj-a', 'c-end', 99)
    expect(s4.projectChats?.['proj-a']).toEqual(['c-2', 'c-mid', 'c-1', 'c-end'])

    // keepInSameProjectFolder: true keeps c-keep in projAF while still stripping from folders in other projects.
    const s5 = assignChatToProjectOrder(s4, 'proj-a', 'c-keep', 0, { keepInSameProjectFolder: true })
    expect(s5.projectChats?.['proj-a']).toEqual(['c-keep', 'c-2', 'c-mid', 'c-1', 'c-end'])
    expect(s5.folders.find(f => f.id === projAF.id)?.chatIds).toEqual(['c-keep'])

    // Moving c-3 to proj-a with keepInSameProjectFolder: true still strips it from projBF (different project).
    const s6 = assignChatToProjectOrder(s5, 'proj-a', 'c-3', 0, { keepInSameProjectFolder: true })
    expect(s6.folders.find(f => f.id === projBF.id)).toBeUndefined()

    // Moving c-1 from proj-a to proj-b removes it from proj-a and places it in proj-b.
    const s7 = assignChatToProjectOrder(s6, 'proj-b', 'c-1')
    expect(s7.projectChats?.['proj-b']).toEqual(['c-1'])
    expect(s7.projectChats?.['proj-a']).not.toContain('c-1')

    // Moving the last chat out of proj-b prunes proj-b from projectChats.
    const s8 = assignChatToProjectOrder(s7, 'proj-a', 'c-1')
    expect(s8.projectChats?.['proj-b']).toBeUndefined()
    expect(Object.keys(s8.projectChats || {})).toEqual(['proj-a'])
  })

  test('removeChatFromProjectOrder removes from a specific project or all projects and prunes empty maps', () => {
    const base = {
      pinned: [],
      manual: null,
      folders: [],
      projectChats: { 'proj-a': ['c-1', 'c-2'], 'proj-b': ['c-3'] }
    }
    // Scoped miss returns identical reference.
    expect(removeChatFromProjectOrder(base, 'c-1', 'proj-b')).toBe(base)
    expect(removeChatFromProjectOrder(base, 'missing')).toBe(base)

    const r1 = removeChatFromProjectOrder(base, 'c-1', 'proj-a')
    expect(r1.projectChats).toEqual({ 'proj-a': ['c-2'], 'proj-b': ['c-3'] })

    const r2 = removeChatFromProjectOrder(r1, 'c-3')
    expect(r2.projectChats).toEqual({ 'proj-a': ['c-2'] })

    const r3 = removeChatFromProjectOrder(r2, 'c-2')
    expect(r3.projectChats).toBeUndefined()
  })

  test('addChatToFolder in a project removes chat from other projects projectChats but keeps same project', () => {
    const pfA = createFolder({ pinned: [], manual: null, folders: [] }, 'A-Folder', ['c-a'], 'proj-a')
    const pfB = createFolder(pfA.order, 'B-Folder', ['c-b'], 'proj-b')
    const withChats = assignChatToProjectOrder(
      assignChatToProjectOrder(pfB.order, 'proj-a', 'c-1'),
      'proj-b',
      'c-2'
    )
    // Adding c-1 (currently in proj-a projectChats) into proj-b folder removes it from proj-a projectChats.
    const movedAcross = addChatToFolder(withChats, pfB.id, 'c-1')
    expect(movedAcross.folders.find(f => f.id === pfB.id)?.chatIds).toEqual(['c-b', 'c-1'])
    expect(movedAcross.projectChats?.['proj-a']).toBeUndefined()
    expect(movedAcross.projectChats?.['proj-b']).toEqual(['c-2'])

    // Adding c-2 (already in proj-b projectChats) into proj-b folder preserves proj-b projectChats.
    const movedWithin = addChatToFolder(movedAcross, pfB.id, 'c-2')
    expect(movedWithin.folders.find(f => f.id === pfB.id)?.chatIds).toEqual(['c-b', 'c-1', 'c-2'])
    expect(movedWithin.projectChats?.['proj-b']).toEqual(['c-2'])
  })

  test('moveFolderToProject cascades projectId across nested subfolders, orders siblings, and validates parents', () => {
    const r1 = createFolder({ pinned: [], manual: null, folders: [] }, 'RootOne', ['c-1'])
    const rSub = createFolder(r1.order, 'RootSub', ['c-2'], undefined, r1.id)
    const rDeep = createFolder(rSub.order, 'RootDeep', ['c-3'], undefined, rSub.id)
    const r2 = createFolder(rDeep.order, 'RootTwo', ['c-4'])
    const pA1 = createFolder(r2.order, 'ProjA1', ['pa-1'], 'proj-a')
    const pA2 = createFolder(pA1.order, 'ProjA2', ['pa-2'], 'proj-a')
    const pB1 = createFolder(pA2.order, 'ProjB1', ['pb-1'], 'proj-b')
    const pBSub = createFolder(pB1.order, 'ProjBSub', ['pb-2'], 'proj-b', pB1.id)
    const base = {
      ...pBSub.order,
      projectChats: { 'proj-a': ['c-2', 'c-other'], 'proj-b': ['c-3'] }
    }
    const scopeIds = (o: { folders: typeof base.folders }, projectId?: string, parentId?: string) =>
      o.folders
        .filter(f => (f.projectId || undefined) === projectId && (f.parentId || undefined) === parentId)
        .map(f => f.id)

    // 1. Root -> Project A at index 1: cascades projectId to r1, rSub, rDeep and cleans subtree chats from projectChats.
    const toProjA = moveFolderToProject(base, r1.id, 'proj-a', undefined, 1)
    expect(scopeIds(toProjA, 'proj-a')).toEqual([pA1.id, r1.id, pA2.id])
    expect(scopeIds(toProjA, undefined)).toEqual([r2.id])
    expect(toProjA.folders.find(f => f.id === r1.id)?.projectId).toBe('proj-a')
    expect(toProjA.folders.find(f => f.id === rSub.id)?.projectId).toBe('proj-a')
    expect(toProjA.folders.find(f => f.id === rSub.id)?.parentId).toBe(r1.id)
    expect(toProjA.folders.find(f => f.id === rDeep.id)?.projectId).toBe('proj-a')
    expect(toProjA.folders.find(f => f.id === rDeep.id)?.parentId).toBe(rSub.id)
    expect(toProjA.projectChats).toEqual({ 'proj-a': ['c-other'] })

    // Persisting through updateOrder (which runs cleanFolders) keeps the entire nested hierarchy intact.
    updateOrder('cascade-check', () => toProjA)
    const persisted = getOrder('cascade-check')
    expect(persisted.folders.find(f => f.id === rSub.id)?.parentId).toBe(r1.id)
    expect(persisted.folders.find(f => f.id === rDeep.id)?.parentId).toBe(rSub.id)

    // 2. Project A -> Project B nested inside collapsed pBSub at index 0: expands pBSub and pB1, cascades proj-b.
    const collapsedB = toggleFolderCollapsed(toggleFolderCollapsed(toProjA, pB1.id, true), pBSub.id, true)
    const toProjB = moveFolderToProject(collapsedB, r1.id, 'proj-b', pBSub.id, 0)
    expect(toProjB.folders.find(f => f.id === r1.id)?.projectId).toBe('proj-b')
    expect(toProjB.folders.find(f => f.id === r1.id)?.parentId).toBe(pBSub.id)
    expect(toProjB.folders.find(f => f.id === rSub.id)?.projectId).toBe('proj-b')
    expect(toProjB.folders.find(f => f.id === rDeep.id)?.projectId).toBe('proj-b')
    expect(toProjB.folders.find(f => f.id === pB1.id)?.collapsed).toBe(false)
    expect(toProjB.folders.find(f => f.id === pBSub.id)?.collapsed).toBe(false)
    expect(scopeIds(toProjB, 'proj-b', pBSub.id)).toEqual([r1.id])

    // 3. Project B -> Root at index 0: removes projectId from r1 and all descendants, clears parentId.
    const backToRoot = moveFolderToProject(toProjB, r1.id, undefined, undefined, 0)
    expect(scopeIds(backToRoot, undefined)).toEqual([r1.id, r2.id])
    expect(backToRoot.folders.find(f => f.id === r1.id)?.projectId).toBeUndefined()
    expect(backToRoot.folders.find(f => f.id === r1.id)?.parentId).toBeUndefined()
    expect(backToRoot.folders.find(f => f.id === rSub.id)?.projectId).toBeUndefined()
    expect(backToRoot.folders.find(f => f.id === rSub.id)?.parentId).toBe(r1.id)
    expect(backToRoot.folders.find(f => f.id === rDeep.id)?.projectId).toBeUndefined()
    expect(backToRoot.folders.find(f => f.id === rDeep.id)?.parentId).toBe(rSub.id)

    // 4. Rejects missing folder, missing parent, self, descendant, and parent outside target project scope.
    expect(moveFolderToProject(backToRoot, 'missing', 'proj-a')).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, 'proj-a', 'no-parent')).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, undefined, r1.id)).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, undefined, rDeep.id)).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, 'proj-a', pB1.id)).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, undefined, pA1.id)).toBe(backToRoot)
    // No-op move in same project + same parent + same slot returns identical reference.
    expect(moveFolderToProject(backToRoot, r1.id, undefined, undefined, 0)).toBe(backToRoot)
    expect(moveFolderToProject(backToRoot, r1.id, undefined, undefined)).toBe(backToRoot)
  })

  test('projectChats loads, cleans, and syncs cleanly with backwards compatibility', async () => {
    // Legacy stored payload without projectChats loads cleanly.
    localStorage.setItem(
      'hm.order.v1.legacy-no-pc',
      JSON.stringify({ pinned: ['c-1'], manual: null, folders: [], at: 100 })
    )
    expect(getOrder('legacy-no-pc').projectChats).toBeUndefined()

    // Dirty stored projectChats is deduped across projects and pruned.
    localStorage.setItem(
      'hm.order.v1.dirty-pc',
      JSON.stringify({
        pinned: [],
        manual: null,
        folders: [],
        projectChats: {
          ' proj-a ': ['c-1', 'c-1', '', 42, 'c-2'],
          'proj-b': ['c-2', 'c-3'],
          'empty-p': [],
          '   ': ['c-9']
        },
        at: 100
      })
    )
    expect(getOrder('dirty-pc').projectChats).toEqual({
      'proj-a': ['c-1', 'c-2'],
      'proj-b': ['c-3']
    })

    // syncOrder preserves local projectChats when an older plugin omits projectChats.
    localStorage.setItem(
      'hm.order.v1.old-plugin-pc',
      JSON.stringify({ pinned: [], manual: null, folders: [], projectChats: { 'proj-a': ['c-1'] }, at: 100 })
    )
    syncOrder('old-plugin-pc')
    net.answer!({ order: { pinned: ['p-1'], manual: null, folders: [], at: 200 } })
    await flush()
    expect(getOrder('old-plugin-pc').pinned).toEqual(['p-1'])
    expect(getOrder('old-plugin-pc').projectChats).toEqual({ 'proj-a': ['c-1'] })

    // syncOrder adopts remote projectChats (including explicit empty object clearing local).
    localStorage.setItem(
      'hm.order.v1.new-plugin-pc',
      JSON.stringify({ pinned: [], manual: null, folders: [], projectChats: { 'proj-a': ['c-1'] }, at: 100 })
    )
    syncOrder('new-plugin-pc')
    net.answer!({ order: { pinned: [], manual: null, folders: [], projectChats: {}, at: 200 } })
    await flush()
    expect(getOrder('new-plugin-pc').projectChats).toBeUndefined()

    // PUT /prefs includes projectChats.
    updateOrder('push-pc', o => assignChatToProjectOrder(o, 'proj-x', 'c-77'))
    await new Promise(r => setTimeout(r, 1100))
    expect(net.puts.some(p => p.projectChats?.['proj-x']?.[0] === 'c-77')).toBe(true)
  })

  test('createFolder preserves the target parent folder when both of its chats merge into a nested subfolder', () => {
    const base: Order = {
      pinned: [],
      manual: null,
      folders: [
        { id: 'f-parent', name: 'Parent', chatIds: ['c-1', 'c-2'], collapsed: false },
        { id: 'f-other', name: 'Other', chatIds: ['c-3'], collapsed: false }
      ]
    }
    const { order: nested, id: subId } = createFolder(base, 'Folder 1', ['c-1', 'c-2'], undefined, 'f-parent')
    const parent = nested.folders.find(f => f.id === 'f-parent')
    const sub = nested.folders.find(f => f.id === subId)
    expect(parent).toBeDefined()
    expect(parent!.chatIds).toEqual([])
    expect(parent!.collapsed).toBe(false)
    expect(sub).toMatchObject({ id: subId, name: 'Folder 1', parentId: 'f-parent', chatIds: ['c-1', 'c-2'], collapsed: false })

    // Merging a chat from a single-chat sibling folder into a parent folder still prunes the now-empty sibling.
    const base2: Order = {
      pinned: [],
      manual: null,
      folders: [
        { id: 'f-parent', name: 'Parent', chatIds: ['c-1'], collapsed: false },
        { id: 'f-other', name: 'Other', chatIds: ['c-3'], collapsed: false }
      ]
    }
    const { order: cross, id: sub2Id } = createFolder(base2, 'Folder 1', ['c-1', 'c-3'], undefined, 'f-parent')
    expect(cross.folders.find(f => f.id === 'f-parent')).toBeDefined()
    expect(cross.folders.find(f => f.id === 'f-other')).toBeUndefined()
    expect(cross.folders.find(f => f.id === sub2Id)).toMatchObject({ parentId: 'f-parent', chatIds: ['c-1', 'c-3'] })
  })

  test('prunes 3-level emptied folder chains bottom-up (child -> parent -> grandparent) while keeping populated ancestors', () => {
    const chain: Order = {
      pinned: [],
      manual: null,
      folders: [
        { id: 'gp', name: 'Grandparent', chatIds: [], collapsed: false },
        { id: 'p', name: 'Parent', parentId: 'gp', chatIds: [], collapsed: false },
        { id: 'c', name: 'Child', parentId: 'p', chatIds: ['chat-1'], collapsed: false },
        { id: 'keep', name: 'Keep', chatIds: ['chat-2'], collapsed: false }
      ]
    }
    const after = removeChatFromFolder(chain, 'chat-1')
    expect(after.folders.map(f => f.id)).toEqual(['keep'])

    // When grandparent still has a direct chat, only child and parent are pruned.
    const withGpChat: Order = {
      pinned: [],
      manual: null,
      folders: [
        { id: 'gp', name: 'Grandparent', chatIds: ['chat-gp'], collapsed: false },
        { id: 'p', name: 'Parent', parentId: 'gp', chatIds: [], collapsed: false },
        { id: 'c', name: 'Child', parentId: 'p', chatIds: ['chat-1'], collapsed: false }
      ]
    }
    const partial = removeChatFromFolder(withGpChat, 'chat-1')
    expect(partial.folders.map(f => f.id)).toEqual(['gp'])
    expect(partial.folders[0].chatIds).toEqual(['chat-gp'])
  })
})
