// @vitest-environment happy-dom
// order.ts syncOrder: the phone's copy (plugin GET /prefs) is compared with the local copy as it is when the answer
// arrives. A pin made while the answer was on its way is newer and must survive and reach the plugin.
import { beforeEach, describe, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({
  puts: [] as { pinned: string[]; at: number }[],
  answer: null as null | ((v: unknown) => void)
}))
vi.mock('./api', () => ({
  api: vi.fn((method: string, _path: string, body?: { pinned: string[]; at: number }) => {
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
  createFolder,
  deleteFolder,
  descendantFolderIds,
  folderOfChat,
  getOrder,
  hasChildFolders,
  moveFolder,
  moveFolderByStep,
  nestFolder,
  nextFolderName,
  removeChatFromFolder,
  renameFolder,
  reorderFolderChats,
  reorderFolders,
  syncOrder,
  toggleFolderCollapsed,
  updateOrder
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
})
