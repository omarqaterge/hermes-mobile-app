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
})
