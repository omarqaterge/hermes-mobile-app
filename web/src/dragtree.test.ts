// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildChatDragSnapshot,
  buildDragTreeSnapshot,
  CHAT_DRAG_HYSTERESIS_PX,
  CHAT_MERGE_ANCHOR_RADIUS_PX,
  CHAT_SPRING_EXPAND_MS,
  computeIntraListStep,
  computeTreeDisplacement,
  findChatMergeTarget,
  resolveChatDropZone,
  resolveFolderInsertDisplacement,
  TreeDragDisplacer,
  type ComputedDisplacement,
  type DisplacementPlan,
  type DragTreeSnapshot,
  type TreeNode
} from './dragtree'

interface RectBox {
  top: number
  bottom: number
  left: number
  width: number
  height: number
}

function setRect(el: HTMLElement, box: RectBox, scrollerOffsetTop = 0, scrollerOffsetLeft = 0, scrollTop = 0, scrollLeft = 0): void {
  const vTop = box.top - scrollTop + scrollerOffsetTop
  const vBottom = box.bottom - scrollTop + scrollerOffsetTop
  const vLeft = box.left - scrollLeft + scrollerOffsetLeft
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: vTop,
      bottom: vBottom,
      left: vLeft,
      right: vLeft + box.width,
      width: box.width,
      height: box.height,
      x: vLeft,
      y: vTop,
      toJSON: () => ({})
    })
  })
}

interface LayoutBuilderOptions {
  scrollerTop?: number
  scrollerLeft?: number
  scrollTop?: number
  scrollLeft?: number
  emptyPinList?: boolean
  includePinList?: boolean
  includeProjects?: boolean
  includeDateSections?: boolean
}

function buildSidebarFixture(opts: LayoutBuilderOptions = {}) {
  const scrollerTop = opts.scrollerTop ?? 48
  const scrollerLeft = opts.scrollerLeft ?? 12
  const scrollTop = opts.scrollTop ?? 0
  const scrollLeft = opts.scrollLeft ?? 0
  const emptyPinList = opts.emptyPinList ?? false
  const includePinList = opts.includePinList ?? true
  const includeProjects = opts.includeProjects ?? true
  const includeDateSections = opts.includeDateSections ?? true

  const scroller = document.createElement('div')
  scroller.className = 'drawer-list is-dragging'
  document.body.appendChild(scroller)

  const rects = new Map<HTMLElement, RectBox>()
  const place = (el: HTMLElement, top: number, height: number, left = 8, width = 264): RectBox => {
    const box = { top, bottom: top + height, left, width, height }
    rects.set(el, box)
    setRect(el, box, scrollerTop, scrollerLeft, scrollTop, scrollLeft)
    return box
  }

  let y = 0
  const els: Record<string, HTMLElement> = { scroller }

  // Static top panel rows
  const panelRows = document.createElement('div')
  panelRows.className = 'panel-rows'
  scroller.appendChild(panelRows)
  place(panelRows, y, 40)
  els.panelRows = panelRows
  y += 46

  // Projects section (with open project containing nested folders + direct chat + collapsed project)
  if (includeProjects) {
  const projectsSec = document.createElement('div')
  projectsSec.className = 'projects-section'
  const projectsSecTop = y
  const projectsHead = document.createElement('div')
  projectsHead.className = 'projects-head'
  projectsSec.appendChild(projectsHead)
  place(projectsHead, y, 24)
  y += 26

  const projectsList = document.createElement('div')
  projectsList.className = 'projects-list'
  const projectsListTop = y

  // Open project block: proj1
  const proj1 = document.createElement('div')
  proj1.className = 'project-block open'
  proj1.dataset.projectId = 'proj1'
  const proj1Top = y
  const proj1Row = document.createElement('div')
  proj1Row.className = 'project-row'
  proj1.appendChild(proj1Row)
  place(proj1Row, y, 36)
  y += 38

  const proj1Body = document.createElement('div')
  proj1Body.className = 'project-body'
  const proj1BodyTop = y

  const proj1Folders = document.createElement('div')
  proj1Folders.className = 'folders-group'
  const proj1FoldersTop = y

  // Project open folder pf1 with one chat
  const pf1 = document.createElement('div')
  pf1.className = 'folder-block open'
  pf1.dataset.folderId = 'pf1'
  const pf1Top = y
  const pf1Row = document.createElement('div')
  pf1Row.className = 'folder-row'
  pf1.appendChild(pf1Row)
  place(pf1Row, y, 36, 16, 256)
  y += 37
  const pf1Chats = document.createElement('div')
  pf1Chats.className = 'folder-chats'
  const pf1ChatsTop = y
  const pf1Chat1 = document.createElement('div')
  pf1Chat1.className = 'drag-item'
  pf1Chat1.dataset.id = 'pchat1'
  pf1Chats.appendChild(pf1Chat1)
  place(pf1Chat1, y, 34, 28, 244)
  y += 38 // includes 4px padding-bottom
  place(pf1Chats, pf1ChatsTop, y - pf1ChatsTop, 28, 244)
  pf1.appendChild(pf1Chats)
  place(pf1, pf1Top, y - pf1Top, 16, 256)
  proj1Folders.appendChild(pf1)
  els.pf1 = pf1
  els.pf1Chats = pf1Chats
  y += 4

  // Project collapsed folder pf2
  const pf2 = document.createElement('div')
  pf2.className = 'folder-block'
  pf2.dataset.folderId = 'pf2'
  const pf2Row = document.createElement('div')
  pf2Row.className = 'folder-row'
  pf2.appendChild(pf2Row)
  place(pf2Row, y, 36, 16, 256)
  place(pf2, y, 36, 16, 256)
  proj1Folders.appendChild(pf2)
  els.pf2 = pf2
  y += 36

  place(proj1Folders, proj1FoldersTop, y - proj1FoldersTop, 16, 256)
  proj1Body.appendChild(proj1Folders)
  y += 4

  const proj1DirectChat = document.createElement('div')
  proj1DirectChat.className = 'drag-item'
  proj1DirectChat.dataset.id = 'pdirect1'
  proj1Body.appendChild(proj1DirectChat)
  place(proj1DirectChat, y, 34, 16, 256)
  y += 36

  const proj1NewChat = document.createElement('div')
  proj1NewChat.className = 'project-new-chat'
  proj1Body.appendChild(proj1NewChat)
  place(proj1NewChat, y, 28, 16, 256)
  y += 28

  place(proj1Body, proj1BodyTop, y - proj1BodyTop, 16, 256)
  proj1.appendChild(proj1Body)
  place(proj1, proj1Top, y - proj1Top, 8, 264)
  projectsList.appendChild(proj1)
  els.proj1 = proj1
  els.proj1DirectChat = proj1DirectChat
  y += 6

  // Collapsed project block: proj2
  const proj2 = document.createElement('div')
  proj2.className = 'project-block'
  proj2.dataset.projectId = 'proj2'
  place(proj2, y, 36, 8, 264)
  projectsList.appendChild(proj2)
  els.proj2 = proj2
  y += 36

  place(projectsList, projectsListTop, y - projectsListTop)
  projectsSec.appendChild(projectsList)
  place(projectsSec, projectsSecTop, y - projectsSecTop)
  scroller.appendChild(projectsSec)
  y += 8
  }

  // View bar & NeedsGroup
  const viewBar = document.createElement('div')
  viewBar.className = 'drawer-view-bar'
  scroller.appendChild(viewBar)
  place(viewBar, y, 32)
  y += 38

  const needsGroup = document.createElement('div')
  needsGroup.className = 'needs-group'
  scroller.appendChild(needsGroup)
  place(needsGroup, y, 28)
  y += 34

  // Pinned section
  if (includePinList) {
    const pinnedTitle = document.createElement('div')
    pinnedTitle.id = 'pinned-title'
    pinnedTitle.className = 'group-title'
    scroller.appendChild(pinnedTitle)
    place(pinnedTitle, y, 22)
    els.pinnedTitle = pinnedTitle
    y += 24

    const pinList = document.createElement('div')
    pinList.className = 'pin-list'
    const pinListTop = y
    if (emptyPinList) {
      const pinEmpty = document.createElement('div')
      pinEmpty.className = 'pin-empty'
      pinList.appendChild(pinEmpty)
      place(pinEmpty, y + 2, 28, 12, 256)
      els.pinEmpty = pinEmpty
      y += 32
    } else {
      const pin1 = document.createElement('div')
      pin1.className = 'drag-item'
      pin1.dataset.id = 'pin1'
      pinList.appendChild(pin1)
      place(pin1, y, 34)
      els.pin1 = pin1
      y += 35

      const pin2 = document.createElement('div')
      pin2.className = 'drag-item'
      pin2.dataset.id = 'pin2'
      pinList.appendChild(pin2)
      place(pin2, y, 34)
      els.pin2 = pin2
      y += 34
    }
    place(pinList, pinListTop, y - pinListTop)
    scroller.appendChild(pinList)
    els.pinList = pinList
    y += 10
  }

  // Root folders group (3-level nested open tree + subfolders-only open folder + empty open folder + collapsed folder)
  const rootFoldersGroup = document.createElement('div')
  rootFoldersGroup.className = 'folders-group'
  const rootFoldersTop = y

  const makeChat = (id: string, parentEl: HTMLElement, h: number, left: number, width: number, isDateRow = false) => {
    const el = document.createElement('div')
    el.className = 'drag-item'
    el.dataset.id = id
    if (isDateRow) el.dataset.dateRow = '1'
    parentEl.appendChild(el)
    place(el, y, h, left, width)
    els[id] = el
    return el
  }

  // Level-0 open folder f1
  const f1 = document.createElement('div')
  f1.className = 'folder-block open'
  f1.dataset.folderId = 'f1'
  const f1Top = y
  const f1Row = document.createElement('div')
  f1Row.className = 'folder-row'
  f1.appendChild(f1Row)
  place(f1Row, y, 40, 8, 264)
  els.f1Row = f1Row
  y += 40

  const f1Chats = document.createElement('div')
  f1Chats.className = 'folder-chats'
  const f1ChatsTop = y

  const f1Subs = document.createElement('div')
  f1Subs.className = 'folder-subfolders'
  const f1SubsTop = y

  // Level-1 open folder f1a inside f1
  const f1a = document.createElement('div')
  f1a.className = 'folder-block nested open'
  f1a.dataset.folderId = 'f1a'
  const f1aTop = y
  const f1aRow = document.createElement('div')
  f1aRow.className = 'folder-row'
  f1a.appendChild(f1aRow)
  place(f1aRow, y, 36, 29, 243)
  els.f1aRow = f1aRow
  y += 36

  const f1aChats = document.createElement('div')
  f1aChats.className = 'folder-chats'
  const f1aChatsTop = y

  const f1aSubs = document.createElement('div')
  f1aSubs.className = 'folder-subfolders'
  const f1aSubsTop = y

  // Level-2 open folder f1a1 inside f1a (contains normal chat + expanded-subchats tall chat 92px)
  const f1a1 = document.createElement('div')
  f1a1.className = 'folder-block nested open'
  f1a1.dataset.folderId = 'f1a1'
  const f1a1Top = y
  const f1a1Row = document.createElement('div')
  f1a1Row.className = 'folder-row'
  f1a1.appendChild(f1a1Row)
  place(f1a1Row, y, 36, 50, 222)
  els.f1a1Row = f1a1Row
  y += 36

  const f1a1Chats = document.createElement('div')
  f1a1Chats.className = 'folder-chats'
  const f1a1ChatsTop = y
  makeChat('d2_chat1', f1a1Chats, 34, 71, 201)
  y += 35
  makeChat('d2_tall', f1a1Chats, 92, 71, 201) // expanded subchats inside .drag-item
  y += 96 // includes 4px .folder-chats padding-bottom
  place(f1a1Chats, f1a1ChatsTop, y - f1a1ChatsTop, 71, 201)
  f1a1.appendChild(f1a1Chats)
  place(f1a1, f1a1Top, y - f1a1Top, 50, 222)
  f1aSubs.appendChild(f1a1)
  els.f1a1 = f1a1
  els.f1a1Chats = f1a1Chats
  y += 2

  // Level-2 collapsed folder f1a2 inside f1a
  const f1a2 = document.createElement('div')
  f1a2.className = 'folder-block nested'
  f1a2.dataset.folderId = 'f1a2'
  const f1a2Row = document.createElement('div')
  f1a2Row.className = 'folder-row'
  f1a2.appendChild(f1a2Row)
  place(f1a2Row, y, 36, 50, 222)
  place(f1a2, y, 36, 50, 222)
  f1aSubs.appendChild(f1a2)
  els.f1a2 = f1a2
  y += 36

  place(f1aSubs, f1aSubsTop, y - f1aSubsTop, 50, 222)
  f1aChats.appendChild(f1aSubs)
  y += 2

  makeChat('d1_chat1', f1aChats, 34, 50, 222)
  y += 38 // includes 4px padding-bottom
  place(f1aChats, f1aChatsTop, y - f1aChatsTop, 50, 222)
  f1a.appendChild(f1aChats)
  place(f1a, f1aTop, y - f1aTop, 29, 243)
  f1Subs.appendChild(f1a)
  els.f1a = f1a
  els.f1aChats = f1aChats
  y += 2

  place(f1Subs, f1SubsTop, y - f1SubsTop, 29, 243)
  f1Chats.appendChild(f1Subs)
  y += 2

  makeChat('f1_chat1', f1Chats, 34, 29, 243)
  y += 35
  makeChat('f1_chat2', f1Chats, 34, 29, 243)
  y += 38 // includes 4px padding-bottom
  place(f1Chats, f1ChatsTop, y - f1ChatsTop, 29, 243)
  f1.appendChild(f1Chats)
  place(f1, f1Top, y - f1Top, 8, 264)
  rootFoldersGroup.appendChild(f1)
  els.f1 = f1
  els.f1Chats = f1Chats
  y += 4

  // Open folder with ONLY subfolders and 0 direct chats: f_subonly
  const fSubOnly = document.createElement('div')
  fSubOnly.className = 'folder-block open'
  fSubOnly.dataset.folderId = 'f_subonly'
  const fSubOnlyTop = y
  const fSubOnlyRow = document.createElement('div')
  fSubOnlyRow.className = 'folder-row'
  fSubOnly.appendChild(fSubOnlyRow)
  place(fSubOnlyRow, y, 40, 8, 264)
  y += 40
  const fSubOnlyChats = document.createElement('div')
  fSubOnlyChats.className = 'folder-chats'
  const fSubOnlyChatsTop = y
  const fSubOnlySubs = document.createElement('div')
  fSubOnlySubs.className = 'folder-subfolders'
  const fSubOnlySubsTop = y
  const fSubOnlyChild = document.createElement('div')
  fSubOnlyChild.className = 'folder-block nested'
  fSubOnlyChild.dataset.folderId = 'f_subonly_child'
  const fSubOnlyChildRow = document.createElement('div')
  fSubOnlyChildRow.className = 'folder-row'
  fSubOnlyChild.appendChild(fSubOnlyChildRow)
  place(fSubOnlyChildRow, y, 36, 29, 243)
  place(fSubOnlyChild, y, 36, 29, 243)
  fSubOnlySubs.appendChild(fSubOnlyChild)
  els.f_subonly_child = fSubOnlyChild
  y += 36
  place(fSubOnlySubs, fSubOnlySubsTop, y - fSubOnlySubsTop, 29, 243)
  fSubOnlyChats.appendChild(fSubOnlySubs)
  y += 6 // 2px margin-bottom + 4px padding-bottom
  place(fSubOnlyChats, fSubOnlyChatsTop, y - fSubOnlyChatsTop, 29, 243)
  fSubOnly.appendChild(fSubOnlyChats)
  place(fSubOnly, fSubOnlyTop, y - fSubOnlyTop, 8, 264)
  rootFoldersGroup.appendChild(fSubOnly)
  els.f_subonly = fSubOnly
  els.f_subonlyChats = fSubOnlyChats
  y += 4

  // Open EMPTY folder: f_empty (contains .folder-empty)
  const fEmpty = document.createElement('div')
  fEmpty.className = 'folder-block open'
  fEmpty.dataset.folderId = 'f_empty'
  const fEmptyTop = y
  const fEmptyRow = document.createElement('div')
  fEmptyRow.className = 'folder-row'
  fEmpty.appendChild(fEmptyRow)
  place(fEmptyRow, y, 40, 8, 264)
  y += 40
  const fEmptyChats = document.createElement('div')
  fEmptyChats.className = 'folder-chats'
  const fEmptyChatsTop = y
  const fEmptyPlaceholder = document.createElement('div')
  fEmptyPlaceholder.className = 'folder-empty'
  fEmptyChats.appendChild(fEmptyPlaceholder)
  place(fEmptyPlaceholder, y, 28, 29, 243)
  els.f_emptyPlaceholder = fEmptyPlaceholder
  y += 32
  place(fEmptyChats, fEmptyChatsTop, y - fEmptyChatsTop, 29, 243)
  fEmpty.appendChild(fEmptyChats)
  place(fEmpty, fEmptyTop, y - fEmptyTop, 8, 264)
  rootFoldersGroup.appendChild(fEmpty)
  els.f_empty = fEmpty
  els.f_emptyChats = fEmptyChats
  y += 4

  // Collapsed root folder: f_collapsed
  const fCollapsed = document.createElement('div')
  fCollapsed.className = 'folder-block'
  fCollapsed.dataset.folderId = 'f_collapsed'
  const fCollapsedRow = document.createElement('div')
  fCollapsedRow.className = 'folder-row'
  fCollapsed.appendChild(fCollapsedRow)
  place(fCollapsedRow, y, 40, 8, 264)
  place(fCollapsed, y, 40, 8, 264)
  rootFoldersGroup.appendChild(fCollapsed)
  els.f_collapsed = fCollapsed
  y += 40

  place(rootFoldersGroup, rootFoldersTop, y - rootFoldersTop, 8, 264)
  scroller.appendChild(rootFoldersGroup)
  els.rootFoldersGroup = rootFoldersGroup
  y += 10

  // Date sections
  if (includeDateSections) {
    const todayWrap = document.createElement('div')
    const todayWrapTop = y
    const todayTitle = document.createElement('div')
    todayTitle.className = 'group-title'
    todayWrap.appendChild(todayTitle)
    place(todayTitle, y, 22)
    y += 24
    const todayList = document.createElement('div')
    todayList.dataset.section = 'Today'
    const todayListTop = y
    makeChat('t1', todayList, 34, 8, 264, true)
    y += 35
    makeChat('t2_tall', todayList, 92, 8, 264, true) // expanded subchats
    y += 93
    makeChat('t3', todayList, 34, 8, 264, true)
    y += 34
    place(todayList, todayListTop, y - todayListTop)
    todayWrap.appendChild(todayList)
    place(todayWrap, todayWrapTop, y - todayWrapTop)
    scroller.appendChild(todayWrap)
    els.todayList = todayList
    y += 10

    const yestWrap = document.createElement('div')
    const yestWrapTop = y
    const yestTitle = document.createElement('div')
    yestTitle.className = 'group-title'
    yestWrap.appendChild(yestTitle)
    place(yestTitle, y, 22)
    y += 24
    const yestList = document.createElement('div')
    yestList.dataset.section = 'Yesterday'
    const yestListTop = y
    makeChat('y1', yestList, 34, 8, 264, true)
    y += 35
    makeChat('y2', yestList, 34, 8, 264, true)
    y += 34
    place(yestList, yestListTop, y - yestListTop)
    yestWrap.appendChild(yestList)
    place(yestWrap, yestWrapTop, y - yestWrapTop)
    scroller.appendChild(yestWrap)
    els.yestList = yestList
    y += 10
  }

  // Trailing MoreChatsButton / hit-row
  const moreBtn = document.createElement('button')
  moreBtn.className = 'more-chats-btn'
  scroller.appendChild(moreBtn)
  place(moreBtn, y, 32)
  els.moreBtn = moreBtn
  y += 38

  // Overlay elements that MUST be skipped by buildDragTreeSnapshot
  const overlay = document.createElement('div')
  overlay.dataset.dragOverlay = '1'
  scroller.appendChild(overlay)
  place(overlay, 100, 120)

  const dropLine = document.createElement('div')
  dropLine.className = 'folder-drop-line'
  scroller.appendChild(dropLine)
  place(dropLine, 200, 2)

  Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: scrollTop })
  Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: scrollLeft })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: y })
  Object.defineProperty(scroller, 'clientTop', { configurable: true, value: 0 })
  Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 })
  setRect(scroller, { top: 0, bottom: 600, left: 0, width: 280, height: 600 }, scrollerTop, scrollerLeft, 0, 0)

  return { scroller, els, rects, totalHeight: y }
}

/** Walk from a leaf to root and verify at most ONE ancestor (or the leaf itself) receives a shift. */
function effectiveLeafShift(leaf: TreeNode, shifts: Map<HTMLElement, number>): { shift: number; shiftedCount: number } {
  let shift = 0
  let shiftedCount = 0
  let cur: TreeNode | null = leaf
  while (cur) {
    const s = shifts.get(cur.el)
    if (s !== undefined) {
      shift += s
      shiftedCount += 1
    }
    cur = cur.parent
  }
  return { shift, shiftedCount }
}

/** Mathematically verify zero double-shifting AND zero overlap between EVERY pair of non-dragged leaves. */
function assertDisplacementInvariants(
  tree: DragTreeSnapshot,
  computed: ComputedDisplacement,
  plan: DisplacementPlan,
  label: string
): void {
  const dragged = plan.draggedLeaves ?? plan.vacate ?? null
  const visualLeaves: { leaf: TreeNode; top: number; bottom: number; shift: number }[] = []

  for (let i = 0; i < tree.leaves.length; i++) {
    const leaf = tree.leaves[i]
    const { shift, shiftedCount } = effectiveLeafShift(leaf, computed.nodeShifts)
    expect(shiftedCount, `${label}: leaf[${i}] (${leaf.kind}:${leaf.id ?? ''}) was double-shifted`).toBeLessThanOrEqual(1)

    const isDragged = Boolean(dragged && i >= dragged.leafStart && i < dragged.leafEnd)
    if (isDragged) {
      expect(shift, `${label}: dragged leaf[${i}] must not be shifted`).toBe(0)
      continue
    }
    visualLeaves.push({
      leaf,
      top: leaf.top + shift,
      bottom: leaf.bottom + shift,
      shift
    })
  }

  for (let i = 0; i < visualLeaves.length - 1; i++) {
    const a = visualLeaves[i]
    const b = visualLeaves[i + 1]
    expect(
      b.top,
      `${label}: overlap between leaf ${a.leaf.kind}:${a.leaf.id ?? a.leaf.leafStart} (bottom=${a.bottom}) and ${b.leaf.kind}:${b.leaf.id ?? b.leaf.leafStart} (top=${b.top})`
    ).toBeGreaterThanOrEqual(a.bottom - 1e-6)
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  delete document.documentElement.dataset.motion
})

describe('dragtree constants & snapshot builder', () => {
  it('exports exact shared constants', () => {
    expect(CHAT_DRAG_HYSTERESIS_PX).toBe(4)
    expect(CHAT_SPRING_EXPAND_MS).toBe(500)
    expect(CHAT_MERGE_ANCHOR_RADIUS_PX).toBe(6)
  })

  it('walks the entire sidebar tree, skips overlays, and preserves scroll-content coordinates', () => {
    const { scroller, els, rects } = buildSidebarFixture({ scrollerTop: 64, scrollerLeft: 20, scrollTop: 180, scrollLeft: 4 })
    const tree = buildDragTreeSnapshot(scroller)

    // Overlays must never enter leaves
    for (const leaf of tree.leaves) {
      expect(leaf.el.dataset.dragOverlay).not.toBe('1')
      expect(leaf.el.classList.contains('folder-drop-line')).toBe(false)
    }

    // Scroll-content coordinates match original layout boxes despite scrollTop=180 & scrollerTop=64
    const f1Node = tree.foldersById.get('f1')!
    const f1a1Node = tree.foldersById.get('f1a1')!
    const t2Node = tree.chatsById.get('t2_tall')!
    expect(f1Node).toBeDefined()
    expect(f1Node.top).toBeCloseTo(rects.get(els.f1)!.top, 4)
    expect(f1Node.bottom).toBeCloseTo(rects.get(els.f1)!.bottom, 4)
    expect(f1a1Node.depth).toBe(2)
    expect(f1a1Node.parentFolderId).toBe('f1a')
    expect(t2Node.height).toBe(92)
    expect(t2Node.isDateRow).toBe(true)

    // Lookup maps cover root folders, project folders, pinned, and date sections
    expect(tree.foldersById.has('pf1')).toBe(true)
    expect(tree.foldersById.get('pf1')!.projectId).toBe('proj1')
    expect(tree.projectFoldersGroups.has('proj1')).toBe(true)
    expect(tree.rootFoldersGroup).not.toBeNull()
    expect(tree.pinList).not.toBeNull()
    expect(tree.pinnedTitle).not.toBeNull()
    expect(tree.sectionsByGroup.get('Today')).toBeDefined()
    expect(tree.sectionsByGroup.get('Yesterday')).toBeDefined()
    expect(tree.foldersById.get('f_collapsed')!.collapsed).toBe(true)
    expect(tree.foldersById.get('f_empty')!.emptyNode).not.toBeNull()

    // Preorder leaf indices are strictly contiguous and monotonic
    expect(tree.root.leafStart).toBe(0)
    expect(tree.root.leafEnd).toBe(tree.leaves.length)
    for (let i = 0; i < tree.leaves.length; i++) {
      expect(tree.leaves[i].leafStart).toBe(i)
      expect(tree.leaves[i].leafEnd).toBe(i + 1)
    }
    expect(f1Node.leafStart).toBeLessThan(f1a1Node.leafStart)
    expect(f1a1Node.leafEnd).toBeLessThanOrEqual(f1Node.leafEnd)
  })

  it('computes exact intra-list stride without eating into parent folder padding/border', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)

    // Two sibling chats inside f1 (34px height + 1px gap = 35px stride)
    const f1c1 = tree.chatsById.get('f1_chat1')!
    const f1c2 = tree.chatsById.get('f1_chat2')!
    expect(computeIntraListStep(f1c1, f1c1.parent)).toBe(35)
    expect(computeIntraListStep(f1c2, f1c2.parent)).toBe(35)

    // Sole direct chat inside f1a (34px height, 4px folder padding-bottom must NOT be included)
    const d1c1 = tree.chatsById.get('d1_chat1')!
    expect(computeIntraListStep(d1c1, d1c1.parent)).toBe(34)

    // Variable-height expanded-subchats chat (92px height + 1px gap = 93px stride)
    const t2 = tree.chatsById.get('t2_tall')!
    expect(computeIntraListStep(t2, t2.parent)).toBe(93)
  })
})

describe('physical push-apart displacement invariants (zero overlap, zero double-shift)', () => {
  it('maintains zero overlap and zero double-shifting across EVERY zone for chats from Pinned, depth-2 folder (incl. tall subchats), and Today', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)

    const sources = [
      { chatId: 'pin1', kind: 'pinned' as const },
      { chatId: 'pin2', kind: 'pinned' as const },
      { chatId: 'd2_chat1', kind: 'folder' as const, folderId: 'f1a1' },
      { chatId: 'd2_tall', kind: 'folder' as const, folderId: 'f1a1' },
      { chatId: 'f1_chat1', kind: 'folder' as const, folderId: 'f1' },
      { chatId: 't1', kind: 'section' as const, sectionGroup: 'Today' },
      { chatId: 't2_tall', kind: 'section' as const, sectionGroup: 'Today' }
    ]

    let checkedZones = 0
    for (const source of sources) {
      const snap = buildChatDragSnapshot(tree, source)
      expect(snap.zones.length).toBeGreaterThan(5)

      // Contiguous, strictly monotonic partition covering (-Infinity, Infinity)
      expect(snap.zones[0].minY).toBe(-Infinity)
      expect(snap.zones[snap.zones.length - 1].maxY).toBe(Infinity)
      for (let i = 0; i < snap.zones.length; i++) {
        expect(snap.zones[i].minY).toBeLessThan(snap.zones[i].maxY)
        if (i + 1 < snap.zones.length) {
          expect(snap.zones[i].maxY).toBe(snap.zones[i + 1].minY)
        }
      }

      for (let zi = 0; zi < snap.zones.length; zi++) {
        const z = snap.zones[zi]
        const computed = computeTreeDisplacement(tree, z.plan)
        assertDisplacementInvariants(
          tree,
          computed,
          z.plan,
          `${source.chatId}->zone[${zi}](${z.kind}:${z.folderId ?? z.sectionGroup ?? ''}#${z.index ?? ''})`
        )
        checkedZones++
      }
    }
    expect(checkedZones).toBeGreaterThan(80)
  })

  it('collapses uniform disjoint subtrees into a single minimal-cover transform', () => {
    const { scroller, els } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    // Drag Today chat into Pinned index 0 -> rootFoldersGroup sits cleanly between insert (Pinned) and vacate (Today)
    const pinZone0 = snap.zones.find(z => z.kind === 'pin' && z.index === 0)!
    expect(pinZone0).toBeDefined()
    const computed = computeTreeDisplacement(tree, pinZone0.plan)

    // Entire rootFoldersGroup should be shifted once as a single rigid container, not its children
    expect(computed.nodeShifts.get(els.rootFoldersGroup)).toBe(snap.step)
    expect(computed.nodeShifts.has(els.f1)).toBe(false)
    expect(computed.nodeShifts.has(els.f1a)).toBe(false)
    expect(computed.nodeShifts.has(els.f1a1)).toBe(false)
    // And rigid-shifted open folders must NOT trigger rail updates
    expect(computed.railUpdates.size).toBe(0)
    assertDisplacementInvariants(tree, computed, pinZone0.plan, 'minimal-cover-rootFoldersGroup')
  })

  it('handles empty Pinned list and empty open folder via emptyReplaceH without over-expanding', () => {
    const { scroller, els } = buildSidebarFixture({ emptyPinList: true })
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    // Empty pin-list (.pin-empty height=28, step=35 -> net expansion = 7px)
    const pinZone = snap.zones.find(z => z.kind === 'pin')!
    expect(pinZone.emptyReplaceH).toBe(28)
    const pinComputed = computeTreeDisplacement(tree, pinZone.plan)
    assertDisplacementInvariants(tree, pinComputed, pinZone.plan, 'empty-pin-list')
    expect(pinComputed.frameRect).not.toBeNull()
    expect(pinComputed.frameRect!.kind).toBe('pinned')
    expect(pinComputed.frameRect!.top).toBeCloseTo(tree.pinList!.top, 4)
    expect(pinComputed.frameRect!.bottom).toBeCloseTo(tree.pinList!.bottom + (35 - 28), 4)
    expect(pinComputed.nodeShifts.get(els.rootFoldersGroup)).toBe(7)

    // Empty open folder f_empty (.folder-empty height=28, step=35 -> net expansion = 7px)
    const emptyFolderZone = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f_empty')!
    expect(emptyFolderZone.emptyReplaceH).toBe(28)
    const folderComputed = computeTreeDisplacement(tree, emptyFolderZone.plan)
    assertDisplacementInvariants(tree, folderComputed, emptyFolderZone.plan, 'empty-open-folder')
    const fEmptyNode = tree.foldersById.get('f_empty')!
    expect(folderComputed.frameRect).not.toBeNull()
    expect(folderComputed.frameRect!.key).toBe('folder:f_empty')
    expect(folderComputed.frameRect!.top).toBeCloseTo(fEmptyNode.top, 4)
    expect(folderComputed.frameRect!.bottom).toBeCloseTo(fEmptyNode.bottom + 7, 4)
  })
})

describe('ancestor .folder-chats vertical guide-rail scaling & dynamic orange frame geometry', () => {
  it('scales .folder-chats rails on target depth-2 folder AND every ancestor folder on trailing-end drop', () => {
    const { scroller, els } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    // Trailing end of depth-2 open folder f1a1 (index 2, after d2_chat1 & d2_tall)
    const trailingZone = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1a1' && z.index === 2)!
    expect(trailingZone).toBeDefined()
    const computed = computeTreeDisplacement(tree, trailingZone.plan)
    assertDisplacementInvariants(tree, computed, trailingZone.plan, 'depth-2-trailing-drop')

    for (const id of ['f1a1', 'f1a', 'f1'] as const) {
      const node = tree.foldersById.get(id)!
      const rail = computed.railUpdates.get(node.chatsEl!)
      expect(rail, `expected rail update for ancestor ${id}`).toBeDefined()
      expect(rail!.y).toBe(0)
      expect(rail!.sy).toBeCloseTo((node.chatsHeight! + snap.step) / node.chatsHeight!, 5)
    }

    // Dynamic orange drop-frame expands f1a1 bottom by +step
    const f1a1Node = tree.foldersById.get('f1a1')!
    expect(computed.frameRect).not.toBeNull()
    expect(computed.frameRect!.key).toBe('folder:f1a1')
    expect(computed.frameRect!.kind).toBe('folder')
    expect(computed.frameRect!.top).toBeCloseTo(f1a1Node.top, 4)
    expect(computed.frameRect!.bottom).toBeCloseTo(f1a1Node.bottom + snap.step, 4)
    expect(computed.frameRect!.bottom - computed.frameRect!.top).toBeCloseTo(f1a1Node.height + snap.step, 4)

    // Verify imperatively written CSS custom properties on all 3 ancestor .folder-chats elements
    const displacer = new TreeDragDisplacer()
    displacer.apply(tree, trailingZone.plan)
    for (const chatsEl of [els.f1a1Chats, els.f1aChats, els.f1Chats]) {
      expect(chatsEl.dataset.railActive).toBe('1')
      expect(chatsEl.style.getPropertyValue('--folder-rail-y')).toBe('0px')
      expect(Number(chatsEl.style.getPropertyValue('--folder-rail-sy'))).toBeGreaterThan(1)
    }
    displacer.destroy()
  })

  it('shifts rail top upward (y = -step) and grows sy when vacating above target nested folder', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    // Drag pin1 (above folders) into depth-2 folder f1a1
    const snap = buildChatDragSnapshot(tree, { chatId: 'pin1', kind: 'pinned' })
    const zone = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1a1' && z.index === 0)!
    expect(zone).toBeDefined()
    const computed = computeTreeDisplacement(tree, zone.plan)
    assertDisplacementInvariants(tree, computed, zone.plan, 'pin-to-depth-2')

    const f1a1Node = tree.foldersById.get('f1a1')!
    const rail = computed.railUpdates.get(f1a1Node.chatsEl!)!
    expect(rail.y).toBe(-snap.step)
    expect(rail.sy).toBeCloseTo((f1a1Node.chatsHeight! + snap.step) / f1a1Node.chatsHeight!, 5)
    expect(computed.frameRect!.top).toBeCloseTo(f1a1Node.top - snap.step, 4)
    expect(computed.frameRect!.bottom).toBeCloseTo(f1a1Node.bottom, 4)
  })

  it('shrinks ancestor rails (sy < 1) when vacating a chat out of a nested folder', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 'd2_chat1', kind: 'folder', folderId: 'f1a1' })
    const unfolderZone = snap.zones.find(z => z.kind === 'unfolder')!
    expect(unfolderZone).toBeDefined()
    const computed = computeTreeDisplacement(tree, unfolderZone.plan)
    assertDisplacementInvariants(tree, computed, unfolderZone.plan, 'vacate-nested-unfolder')

    for (const id of ['f1a1', 'f1a', 'f1'] as const) {
      const node = tree.foldersById.get(id)!
      const rail = computed.railUpdates.get(node.chatsEl!)!
      expect(rail.y).toBe(0)
      expect(rail.sy).toBeCloseTo((node.chatsHeight! - snap.step) / node.chatsHeight!, 5)
    }
  })
})

describe('resolveFolderInsertDisplacement (root, nested, and project folders)', () => {
  it('resolves root folder reorder with zero overlap and no highlight', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const step = computeIntraListStep(fCollapsed, fCollapsed.parent)

    const plan = resolveFolderInsertDisplacement(tree, 'f_collapsed', step, { kind: 'insert', index: 0 })
    expect(plan.highlight).toBeNull()
    const computed = computeTreeDisplacement(tree, plan)
    assertDisplacementInvariants(tree, computed, plan, 'root-folder-insert-top')
    expect(computed.frameRect).toBeNull()
  })

  it('highlights and expands target open parent folder and ancestor rails on nested folder insert', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const step = computeIntraListStep(fCollapsed, fCollapsed.parent)

    // Insert root collapsed folder into open depth-1 folder f1a at index 1 (between f1a1 and f1a2)
    const plan = resolveFolderInsertDisplacement(tree, 'f_collapsed', step, {
      kind: 'insert',
      parentId: 'f1a',
      index: 1
    })
    expect(plan.highlight?.key).toBe('folder:f1a')
    expect(plan.highlight?.kind).toBe('folder')
    const computed = computeTreeDisplacement(tree, plan)
    assertDisplacementInvariants(tree, computed, plan, 'nested-folder-insert-f1a')

    const f1aNode = tree.foldersById.get('f1a')!
    const f1Node = tree.foldersById.get('f1')!
    expect(computed.frameRect).not.toBeNull()
    expect(computed.frameRect!.top).toBeCloseTo(f1aNode.top, 4)
    expect(computed.frameRect!.bottom).toBeCloseTo(f1aNode.bottom + step, 4)
    expect(computed.railUpdates.get(f1aNode.chatsEl!)!.sy).toBeCloseTo((f1aNode.chatsHeight! + step) / f1aNode.chatsHeight!, 5)
    expect(computed.railUpdates.get(f1Node.chatsEl!)!.sy).toBeCloseTo((f1Node.chatsHeight! + step) / f1Node.chatsHeight!, 5)

    // Insert into empty open folder f_empty replaces .folder-empty height
    const emptyPlan = resolveFolderInsertDisplacement(tree, 'f_collapsed', step, {
      kind: 'insert',
      parentId: 'f_empty',
      index: 0
    })
    const emptyComputed = computeTreeDisplacement(tree, emptyPlan)
    assertDisplacementInvariants(tree, emptyComputed, emptyPlan, 'nested-folder-insert-empty')
    const fEmptyNode = tree.foldersById.get('f_empty')!
    expect(emptyComputed.frameRect!.bottom - emptyComputed.frameRect!.top).toBeCloseTo(
      fEmptyNode.height + Math.max(0, step - 28),
      4
    )
  })

  it('scopes project folder inserts strictly by projectId and guards self/descendant nesting', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const pf2 = tree.foldersById.get('pf2')!
    const step = computeIntraListStep(pf2, pf2.parent)

    // Valid project-scoped insert of pf2 into open project folder pf1
    const projPlan = resolveFolderInsertDisplacement(
      tree,
      'pf2',
      step,
      { kind: 'insert', parentId: 'pf1', index: 0 },
      'proj1'
    )
    expect(projPlan.highlight?.key).toBe('folder:pf1')
    const projComputed = computeTreeDisplacement(tree, projPlan)
    assertDisplacementInvariants(tree, projComputed, projPlan, 'project-folder-insert')

    // Cross-project parent rejected as no-op
    const crossPlan = resolveFolderInsertDisplacement(
      tree,
      'pf2',
      step,
      { kind: 'insert', parentId: 'f1', index: 0 },
      'proj1'
    )
    expect(crossPlan.insert).toBeNull()
    expect(crossPlan.highlight).toBeNull()

    // Self/descendant nesting rejected as no-op
    const cyclePlan = resolveFolderInsertDisplacement(tree, 'f1', 40, {
      kind: 'insert',
      parentId: 'f1a1',
      index: 0
    })
    expect(cyclePlan.insert).toBeNull()
    expect(cyclePlan.highlight).toBeNull()
  })
})

describe('chat drop-zone hysteresis, trailing unpin/unfolder, and frozen merge targets', () => {
  it('enforces 4px hysteresis deadband around previous zone edges', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    // Pick two adjacent finite-boundary zones
    const zA = snap.zones[1]
    const zB = snap.zones[2]
    const edge = zA.maxY
    expect(edge).toBe(zB.minY)

    // Moving up to +4px past zA.maxY stays sticky in zA
    expect(resolveChatDropZone(edge + CHAT_DRAG_HYSTERESIS_PX, snap, zA)).toBe(zA)
    // Crossing past +4px switches to zB
    expect(resolveChatDropZone(edge + CHAT_DRAG_HYSTERESIS_PX + 0.5, snap, zA)).toBe(zB)
    // Moving back within 4px above zB.minY stays sticky in zB
    expect(resolveChatDropZone(edge - CHAT_DRAG_HYSTERESIS_PX, snap, zB)).toBe(zB)
    // Crossing past -4px switches back to zA
    expect(resolveChatDropZone(edge - CHAT_DRAG_HYSTERESIS_PX - 0.5, snap, zB)).toBe(zA)
  })

  it('emits trailing unpin/unfolder zones when no date sections exist and top unfolder when no pin list or projects exist', () => {
    const { scroller } = buildSidebarFixture({ includePinList: false, includeProjects: false, includeDateSections: false })
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 'f1_chat1', kind: 'folder', folderId: 'f1' })
    expect(snap.zones[0].kind).toBe('unfolder')
    expect(snap.zones[snap.zones.length - 1].kind).toBe('unfolder')
  })

  it('finds merge targets within frozen [top + 0.2*h, bottom - 0.2*h] across date, folder, and project rows', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    const t1 = tree.chatsById.get('t1')!
    const t2 = tree.chatsById.get('t2_tall')!
    const y1 = tree.chatsById.get('y1')!
    const pin1 = tree.chatsById.get('pin1')!
    const f1c1 = tree.chatsById.get('f1_chat1')!
    const f1c2 = tree.chatsById.get('f1_chat2')!
    const d1c1 = tree.chatsById.get('d1_chat1')!
    const pchat1 = tree.chatsById.get('pchat1')!
    const pdirect1 = tree.chatsById.get('pdirect1')!

    // Source chat itself and pinned rows are never merge targets
    expect(findChatMergeTarget((t1.top + t1.bottom) / 2, snap)).toBeNull()
    expect(findChatMergeTarget((pin1.top + pin1.bottom) / 2, snap)).toBeNull()

    // Folder, subfolder, project folder, and project direct rows ARE merge targets carrying their scope metadata
    expect(findChatMergeTarget((f1c1.top + f1c1.bottom) / 2, snap)).toMatchObject({ id: 'f1_chat1', folderId: 'f1' })
    expect(findChatMergeTarget((d1c1.top + d1c1.bottom) / 2, snap)).toMatchObject({ id: 'd1_chat1', folderId: 'f1a' })
    expect(findChatMergeTarget((pchat1.top + pchat1.bottom) / 2, snap)).toMatchObject({
      id: 'pchat1',
      folderId: 'pf1',
      projectId: 'proj1'
    })
    expect(findChatMergeTarget((pdirect1.top + pdirect1.bottom) / 2, snap)).toMatchObject({
      id: 'pdirect1',
      projectId: 'proj1'
    })

    // Inner 60% of t2_tall matches t2_tall; outer 20% margins return null
    const t2Pad = t2.height * 0.2
    expect(findChatMergeTarget(t2.top + t2Pad - 0.5, snap)).toBeNull()
    expect(findChatMergeTarget(t2.top + t2Pad + 0.5, snap)?.id).toBe('t2_tall')
    expect(findChatMergeTarget(t2.bottom - t2Pad - 0.5, snap)?.id).toBe('t2_tall')
    expect(findChatMergeTarget(t2.bottom - t2Pad + 0.5, snap)).toBeNull()

    // Another date section row (y1) is also merge-eligible
    expect(findChatMergeTarget((y1.top + y1.bottom) / 2, snap)?.id).toBe('y1')

    // Folder chats can merge onto sibling chats in the same folder, nested subfolders, or date rows
    const folderSnap = buildChatDragSnapshot(tree, { chatId: 'f1_chat1', kind: 'folder', folderId: 'f1' })
    expect(findChatMergeTarget((f1c1.top + f1c1.bottom) / 2, folderSnap)).toBeNull()
    expect(findChatMergeTarget((f1c2.top + f1c2.bottom) / 2, folderSnap)).toMatchObject({
      id: 'f1_chat2',
      folderId: 'f1'
    })
    expect(findChatMergeTarget((d1c1.top + d1c1.bottom) / 2, folderSnap)).toMatchObject({
      id: 'd1_chat1',
      folderId: 'f1a'
    })
    // With vacateShift applied (dragging from folder into date section), shifted date rows still match at their visual Y
    const vacate = { leafEnd: f1c1.leafEnd, delta: folderSnap.step }
    expect(findChatMergeTarget((t1.top + t1.bottom) / 2 - folderSnap.step, folderSnap, vacate)?.id).toBe('t1')

    // Pinned chats can also merge onto non-pinned chats, while pinned rows remain excluded
    const pinSnap = buildChatDragSnapshot(tree, { chatId: 'pin1', kind: 'pinned' })
    expect(pinSnap.mergeTargets.some(m => m.id === 'pin2')).toBe(false)
    expect(findChatMergeTarget((t1.top + t1.bottom) / 2, pinSnap)?.id).toBe('t1')
  })
})

describe('TreeDragDisplacer DOM contract, 3-piece frame animation, motion=off, and zero-leftover cleanup', () => {
  it('mounts 3-piece .drag-drop-frame, clamps small heights, respects motion=off, and cleans up in safe order', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })
    const displacer = new TreeDragDisplacer()

    // 1. Apply highlight to Pinned list
    const pinZone = snap.zones.find(z => z.kind === 'pin' && z.index === 0)!
    const pinRes = displacer.apply(tree, pinZone.plan)
    expect(scroller.dataset.dropFrame).toBe('1')

    const frame = scroller.querySelector<HTMLElement>('.drag-drop-frame')!
    expect(frame).not.toBeNull()
    expect(frame.dataset.dragOverlay).toBe('1')
    expect(frame.dataset.kind).toBe('pinned')
    expect(frame.dataset.tone).toBe('hot')
    expect(frame.getAttribute('aria-hidden')).toBe('true')
    expect(frame.dataset.frameAnimate).toBe('1')

    const fillPieces = frame.querySelectorAll<HTMLElement>('.drag-drop-fill > .drag-drop-piece')
    const borderPieces = frame.querySelectorAll<HTMLElement>('.drag-drop-border > .drag-drop-piece')
    expect(fillPieces.length).toBe(3)
    expect(borderPieces.length).toBe(3)

    const expectedH = pinRes.frameRect!.bottom - pinRes.frameRect!.top
    const expectedBaseH = Math.max(100, Math.round(pinRes.frameRect!.restHeight - 28))
    expect(fillPieces[1].style.height).toBe(`${expectedBaseH}px`)
    expect(borderPieces[1].style.height).toBe(`${expectedBaseH}px`)
    expect(fillPieces[0].style.transform).toBe(`translate3d(0, ${pinRes.frameRect!.top}px, 0)`)
    expect(fillPieces[1].style.transform).toBe(
      `translate3d(0, ${pinRes.frameRect!.top + 14}px, 0) scaleY(${Math.max(0, expectedH - 28) / expectedBaseH})`
    )
    expect(fillPieces[2].style.transform).toBe(`translate3d(0, ${pinRes.frameRect!.bottom - 15}px, 0)`)
    expect(borderPieces[0].style.transform).toBe(fillPieces[0].style.transform)
    expect(borderPieces[1].style.transform).toBe(fillPieces[1].style.transform)
    expect(borderPieces[2].style.transform).toBe(fillPieces[2].style.transform)

    // 2. Clamp cleanly when visualH < 30 (middle piece collapses to scaleY(0), never protrudes)
    const tinyNode: TreeNode = {
      ...tree.foldersById.get('f_collapsed')!,
      top: 100,
      bottom: 122,
      height: 22
    }
    displacer.apply(tree, {
      highlight: { key: 'folder:tiny', kind: 'folder', tone: 'charging', node: tinyNode }
    })
    expect(frame.dataset.tone).toBe('charging')
    expect(fillPieces[1].style.height).toBe('100px')
    expect(fillPieces[1].style.transform).toBe('translate3d(0, 114px, 0) scaleY(0)')
    expect(fillPieces[2].style.transform).toBe('translate3d(0, 107px, 0)')

    // 2b. Tall target sizes .drag-drop-mid base height to target rest span so scaleY stays near 1
    //     (preventing fractional-DPI / browser-zoom pixel snapping from overflowing past bottom caps).
    const tallNode: TreeNode = {
      ...tree.foldersById.get('f1')!,
      top: 40,
      bottom: 640,
      height: 600
    }
    displacer.apply(tree, {
      highlight: { key: 'folder:tall', kind: 'folder', tone: 'hot', node: tallNode }
    })
    expect(fillPieces[1].style.height).toBe('572px')
    expect(borderPieces[1].style.height).toBe('572px')
    expect(fillPieces[1].style.transform).toBe('translate3d(0, 54px, 0) scaleY(1)')

    // 3. When motion is enabled, target key change forces one offsetHeight reflow while data-frame-animate is off,
    //    and re-applying the same target key performs zero extra reflows.
    let offsetReads = 0
    let animateAtReflow: string | undefined = 'unset'
    Object.defineProperty(frame, 'offsetHeight', {
      configurable: true,
      get: () => {
        offsetReads++
        animateAtReflow = frame.dataset.frameAnimate
        return 40
      }
    })
    const f1Zone0 = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1' && z.index === 0)!
    displacer.apply(tree, f1Zone0.plan)
    expect(offsetReads).toBe(1)
    expect(animateAtReflow).toBeUndefined()
    expect(frame.dataset.frameAnimate).toBe('1')
    // Same highlight key again -> no extra forced reflow
    const f1Zone1 = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1' && z.index === 1)!
    displacer.apply(tree, f1Zone1.plan)
    expect(offsetReads).toBe(1)

    // 4. Respect document.documentElement.dataset.motion === 'off' (no frameAnimate, no forced offsetHeight)
    document.documentElement.dataset.motion = 'off'
    const folderZone = snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1a1' && z.index === 2)!
    displacer.apply(tree, folderZone.plan)
    expect(offsetReads).toBe(1)
    expect(frame.dataset.frameAnimate).toBeUndefined()
    expect(frame.dataset.kind).toBe('folder')

    // 5. Verify clearImmediate strips data-drag-shifting & data-rail-active BEFORE clearing inline transforms/vars
    const trackedShifted = [...scroller.querySelectorAll<HTMLElement>('[data-drag-shifting="1"]')]
    const trackedRails = [...scroller.querySelectorAll<HTMLElement>('[data-rail-active="1"]')]
    expect(trackedShifted.length).toBeGreaterThan(0)
    expect(trackedRails.length).toBeGreaterThan(0)

    const sampleShifted = trackedShifted.find(el => el.style.transform !== '')!
    const sampleRail = trackedRails.find(el => el.style.getPropertyValue('--folder-rail-y') !== '')!
    expect(sampleShifted).toBeDefined()
    expect(sampleRail).toBeDefined()
    const shiftObserver = new MutationObserver(() => {})
    const railObserver = new MutationObserver(() => {})
    shiftObserver.observe(sampleShifted, { attributes: true })
    railObserver.observe(sampleRail, { attributes: true })

    displacer.clearImmediate()

    const shiftRecords = shiftObserver.takeRecords().map(r => r.attributeName)
    const railRecords = railObserver.takeRecords().map(r => r.attributeName)
    shiftObserver.disconnect()
    railObserver.disconnect()

    expect(shiftRecords.indexOf('data-drag-shifting')).toBeGreaterThanOrEqual(0)
    expect(shiftRecords.indexOf('style')).toBeGreaterThan(shiftRecords.indexOf('data-drag-shifting'))
    expect(railRecords.indexOf('data-rail-active')).toBeGreaterThanOrEqual(0)
    expect(railRecords.indexOf('style')).toBeGreaterThan(railRecords.indexOf('data-rail-active'))

    // 5. ZERO leftover inline styles, CSS variables, data attributes, or overlay nodes
    expect(scroller.dataset.dropFrame).toBeUndefined()
    expect(scroller.querySelector('.drag-drop-frame')).toBeNull()
    expect(scroller.querySelector('[data-drag-shifting]')).toBeNull()
    expect(scroller.querySelector('[data-rail-active]')).toBeNull()
    for (const el of scroller.querySelectorAll<HTMLElement>('*')) {
      expect(el.style.transform).toBe('')
      expect(el.style.getPropertyValue('--folder-rail-y')).toBe('')
      expect(el.style.getPropertyValue('--folder-rail-sy')).toBe('')
    }

    displacer.destroy()
  })

  it('strips data-drag-shifting and data-rail-active BEFORE clearing inline transforms and rail CSS variables across multiple shifted nodes and nested ancestor rails', () => {
    const { scroller, els } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const step = computeIntraListStep(fCollapsed, fCollapsed.parent)
    const plan = resolveFolderInsertDisplacement(tree, 'f_collapsed', step, {
      kind: 'insert',
      parentId: 'f1a1',
      index: 0
    })

    const displacer = new TreeDragDisplacer()
    displacer.apply(tree, plan)

    expect(scroller.dataset.dropFrame).toBe('1')
    expect(scroller.querySelector('.drag-drop-frame')).not.toBeNull()

    const shiftedEls = [...scroller.querySelectorAll<HTMLElement>('[data-drag-shifting="1"]')].filter(
      el => el.style.transform !== ''
    )
    const railEls = [els.f1a1Chats, els.f1aChats, els.f1Chats]
    expect(shiftedEls.length).toBeGreaterThanOrEqual(3)
    for (const rEl of railEls) {
      expect(rEl.dataset.railActive).toBe('1')
      expect(Number(rEl.style.getPropertyValue('--folder-rail-sy'))).toBeGreaterThan(1)
    }

    const shiftObservers = shiftedEls.map(el => {
      const obs = new MutationObserver(() => {})
      obs.observe(el, { attributes: true })
      return { el, obs }
    })
    const railObservers = railEls.map(el => {
      const obs = new MutationObserver(() => {})
      obs.observe(el, { attributes: true })
      return { el, obs }
    })

    displacer.clearImmediate()

    for (const { obs } of shiftObservers) {
      const names = obs.takeRecords().map(r => r.attributeName)
      obs.disconnect()
      const attrIdx = names.indexOf('data-drag-shifting')
      const styleIdx = names.indexOf('style')
      expect(attrIdx).toBeGreaterThanOrEqual(0)
      expect(styleIdx).toBeGreaterThan(attrIdx)
    }

    for (const { obs } of railObservers) {
      const names = obs.takeRecords().map(r => r.attributeName)
      obs.disconnect()
      const attrIdx = names.indexOf('data-rail-active')
      const styleIdx = names.indexOf('style')
      expect(attrIdx).toBeGreaterThanOrEqual(0)
      expect(styleIdx).toBeGreaterThan(attrIdx)
    }

    expect(scroller.hasAttribute('data-drop-frame')).toBe(false)
    expect(scroller.dataset.dropFrame).toBeUndefined()
    expect(scroller.querySelector('.drag-drop-frame')).toBeNull()
    expect(scroller.querySelector('[data-drag-shifting]')).toBeNull()
    expect(scroller.querySelector('[data-rail-active]')).toBeNull()
    for (const el of scroller.querySelectorAll<HTMLElement>('*')) {
      expect(el.style.transform).toBe('')
      expect(el.style.getPropertyValue('--folder-rail-y')).toBe('')
      expect(el.style.getPropertyValue('--folder-rail-sy')).toBe('')
    }

    displacer.destroy()
  })
})

describe('collapsed folder hover no-flee guard (source above vs below)', () => {
  it('keeps vacate null when dragged chat source is ABOVE a collapsed folder so its header never flees upward', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const f1a2 = tree.foldersById.get('f1a2')!

    // Source in Pinned (above root collapsed folder f_collapsed)
    const pinSnap = buildChatDragSnapshot(tree, { chatId: 'pin1', kind: 'pinned' })
    const pinOverCollapsed = pinSnap.zones.find(z => z.kind === 'folder' && z.folderId === 'f_collapsed')!
    expect(pinOverCollapsed).toBeDefined()
    expect(pinOverCollapsed.isCollapsedTarget).toBe(true)
    expect(pinOverCollapsed.plan.vacate).toBeNull()
    expect(pinOverCollapsed.plan.insert).toBeNull()

    const pinComputed = computeTreeDisplacement(tree, pinOverCollapsed.plan)
    assertDisplacementInvariants(tree, pinComputed, pinOverCollapsed.plan, 'pin-over-collapsed-above')
    expect(effectiveLeafShift(fCollapsed, pinComputed.nodeShifts).shift).toBe(0)
    expect(pinComputed.nodeShifts.size).toBe(0)
    expect(pinComputed.frameRect).not.toBeNull()
    expect(pinComputed.frameRect!.key).toBe('folder:f_collapsed')
    expect(pinComputed.frameRect!.top).toBeCloseTo(fCollapsed.top, 4)
    expect(pinComputed.frameRect!.bottom).toBeCloseTo(fCollapsed.bottom, 4)
    expect(pinComputed.frameRect!.left).toBeCloseTo(fCollapsed.left, 4)
    expect(pinComputed.frameRect!.width).toBeCloseTo(fCollapsed.width, 4)

    // Source in depth-2 open folder f1a1 (above nested collapsed sibling f1a2)
    const nestedSnap = buildChatDragSnapshot(tree, { chatId: 'd2_chat1', kind: 'folder', folderId: 'f1a1' })
    const nestedOverCollapsed = nestedSnap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1a2')!
    expect(nestedOverCollapsed).toBeDefined()
    expect(nestedOverCollapsed.isCollapsedTarget).toBe(true)
    expect(nestedOverCollapsed.plan.vacate).toBeNull()
    const nestedComputed = computeTreeDisplacement(tree, nestedOverCollapsed.plan)
    assertDisplacementInvariants(tree, nestedComputed, nestedOverCollapsed.plan, 'nested-above-collapsed')
    expect(effectiveLeafShift(f1a2, nestedComputed.nodeShifts).shift).toBe(0)
    expect(nestedComputed.frameRect!.top).toBeCloseTo(f1a2.top, 4)
    expect(nestedComputed.frameRect!.bottom).toBeCloseTo(f1a2.bottom, 4)
  })

  it('anchors collapsed folder and wraps its exact bounds in .drag-drop-frame when dragged chat source is BELOW', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const f1a2 = tree.foldersById.get('f1a2')!
    const t2 = tree.chatsById.get('t2_tall')!

    // Source in Today (below root collapsed folder f_collapsed)
    const todaySnap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })
    const overCollapsed = todaySnap.zones.find(z => z.kind === 'folder' && z.folderId === 'f_collapsed')!
    expect(overCollapsed).toBeDefined()
    expect(overCollapsed.isCollapsedTarget).toBe(true)
    expect(overCollapsed.plan.vacate).not.toBeNull()
    expect(overCollapsed.plan.insert).toBeNull()

    const computed = computeTreeDisplacement(tree, overCollapsed.plan)
    assertDisplacementInvariants(tree, computed, overCollapsed.plan, 'today-over-collapsed-below')
    // Collapsed folder stays anchored; rows below vacated t1 close upward
    expect(effectiveLeafShift(fCollapsed, computed.nodeShifts).shift).toBe(0)
    expect(effectiveLeafShift(t2, computed.nodeShifts).shift).toBe(-todaySnap.step)
    expect(computed.frameRect).not.toBeNull()
    expect(computed.frameRect!.key).toBe('folder:f_collapsed')
    expect(computed.frameRect!.top).toBeCloseTo(fCollapsed.top, 4)
    expect(computed.frameRect!.bottom).toBeCloseTo(fCollapsed.bottom, 4)
    expect(computed.frameRect!.left).toBeCloseTo(fCollapsed.left, 4)
    expect(computed.frameRect!.width).toBeCloseTo(fCollapsed.width, 4)

    // Mount via TreeDragDisplacer and verify .drag-drop-frame matches exact collapsed bounds
    const displacer = new TreeDragDisplacer()
    displacer.apply(tree, overCollapsed.plan)
    const frame = scroller.querySelector<HTMLElement>('.drag-drop-frame')!
    expect(frame).not.toBeNull()
    expect(frame.style.left).toBe(`${fCollapsed.left}px`)
    expect(frame.style.width).toBe(`${fCollapsed.width}px`)
    const fillTop = frame.querySelector<HTMLElement>('.drag-drop-fill > .drag-drop-top')!
    const fillBot = frame.querySelector<HTMLElement>('.drag-drop-fill > .drag-drop-bot')!
    expect(fillTop.style.transform).toBe(`translate3d(0, ${fCollapsed.top}px, 0)`)
    expect(fillBot.style.transform).toBe(`translate3d(0, ${fCollapsed.bottom - 15}px, 0)`)
    displacer.destroy()

    // Also verify source below nested collapsed folder f1a2 (e.g., f1_chat1 below f1Subs)
    const f1Snap = buildChatDragSnapshot(tree, { chatId: 'f1_chat1', kind: 'folder', folderId: 'f1' })
    const overF1a2 = f1Snap.zones.find(z => z.kind === 'folder' && z.folderId === 'f1a2')!
    expect(overF1a2.isCollapsedTarget).toBe(true)
    expect(overF1a2.plan.vacate).not.toBeNull()
    const f1a2Computed = computeTreeDisplacement(tree, overF1a2.plan)
    assertDisplacementInvariants(tree, f1a2Computed, overF1a2.plan, 'f1-chat-below-nested-collapsed')
    expect(effectiveLeafShift(f1a2, f1a2Computed.nodeShifts).shift).toBe(0)
    expect(f1a2Computed.frameRect!.top).toBeCloseTo(f1a2.top, 4)
    expect(f1a2Computed.frameRect!.bottom).toBeCloseTo(f1a2.bottom, 4)
  })
})

describe('deep subfolder, direct-chats-only, empty, root, and project-scoped folder inserts + visual gap centering', () => {
  it('inserts into deeply nested open subfolder (f1 -> f1a -> f1a1, direct chats only) with full ancestor rail scaling, frame expansion, and centered physical gap', () => {
    const { scroller, els } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const fCollapsed = tree.foldersById.get('f_collapsed')!
    const f1a1 = tree.foldersById.get('f1a1')!
    const f1a = tree.foldersById.get('f1a')!
    const f1 = tree.foldersById.get('f1')!
    const d2Chat1 = tree.chatsById.get('d2_chat1')!
    const d2Tall = tree.chatsById.get('d2_tall')!
    const step = computeIntraListStep(fCollapsed, fCollapsed.parent)

    const plan = resolveFolderInsertDisplacement(tree, 'f_collapsed', step, {
      kind: 'insert',
      parentId: 'f1a1',
      index: 0
    })
    expect(plan.highlight?.key).toBe('folder:f1a1')
    expect(plan.insert?.cutLeafIdx).toBe(f1a1.chatsNode!.leafStart)

    const computed = computeTreeDisplacement(tree, plan)
    assertDisplacementInvariants(tree, computed, plan, 'deep-nested-f1a1-direct-chats-only')

    // Direct chats inside f1a1 shift downward by +step to open the subfolder slot above them
    expect(effectiveLeafShift(d2Chat1, computed.nodeShifts).shift).toBe(step)
    expect(effectiveLeafShift(d2Tall, computed.nodeShifts).shift).toBe(step)

    // Visual drop-line midpoint centers cleanly in the opened physical gap between f1a1 header and d2_chat1
    const f1a1HeaderLeaf = tree.leaves[f1a1.leafStart]
    const prevVisualBottom = f1a1HeaderLeaf.bottom + effectiveLeafShift(f1a1HeaderLeaf, computed.nodeShifts).shift
    const nextVisualTop = d2Chat1.top + effectiveLeafShift(d2Chat1, computed.nodeShifts).shift
    expect(nextVisualTop - prevVisualBottom).toBeCloseTo(step, 4)
    const dropLineCenterY = (prevVisualBottom + nextVisualTop) / 2
    expect(dropLineCenterY - prevVisualBottom).toBeCloseTo(step / 2, 4)
    expect(nextVisualTop - dropLineCenterY).toBeCloseTo(step / 2, 4)

    // Dynamic .drag-drop-frame expands to exact restHeight + step
    expect(computed.frameRect).not.toBeNull()
    expect(computed.frameRect!.restHeight).toBeCloseTo(f1a1.height, 4)
    expect(computed.frameRect!.bottom - computed.frameRect!.top).toBeCloseTo(computed.frameRect!.restHeight + step, 4)

    // Every ancestor .folder-chats::before vertical guide rail (f1a1, f1a, f1) scales > 1
    for (const ancestor of [f1a1, f1a, f1]) {
      const rail = computed.railUpdates.get(ancestor.chatsEl!)
      expect(rail, `missing rail update for ${ancestor.folderId}`).toBeDefined()
      expect(rail!.y).toBe(0)
      expect(rail!.sy).toBeGreaterThan(1)
      expect(rail!.sy).toBeCloseTo((ancestor.chatsHeight! + step) / ancestor.chatsHeight!, 5)
    }

    const displacer = new TreeDragDisplacer()
    displacer.apply(tree, plan)
    for (const chatsEl of [els.f1a1Chats, els.f1aChats, els.f1Chats]) {
      expect(chatsEl.dataset.railActive).toBe('1')
      expect(chatsEl.style.getPropertyValue('--folder-rail-y')).toBe('0px')
      expect(Number(chatsEl.style.getPropertyValue('--folder-rail-sy'))).toBeGreaterThan(1)
    }
    displacer.destroy()
  })

  it('inserts into an open folder with only direct chats (no existing subfolders) and into an open empty folder (.folder-empty replacement)', () => {
    // Build a focused scroller with a root direct-chats-only folder, an empty open folder, and a collapsed source folder
    const scroller = document.createElement('div')
    scroller.className = 'drawer-list is-dragging'
    document.body.appendChild(scroller)
    const place = (el: HTMLElement, top: number, height: number, left = 8, width = 264) => {
      setRect(el, { top, bottom: top + height, left, width, height }, 0, 0, 0, 0)
    }

    const group = document.createElement('div')
    group.className = 'folders-group'
    scroller.appendChild(group)

    // Open folder f_direct with only direct chats (no .folder-subfolders)
    const fDirect = document.createElement('div')
    fDirect.className = 'folder-block open'
    fDirect.dataset.folderId = 'f_direct'
    const fDirectRow = document.createElement('div')
    fDirectRow.className = 'folder-row'
    place(fDirectRow, 0, 40)
    const fDirectChats = document.createElement('div')
    fDirectChats.className = 'folder-chats'
    const dc1 = document.createElement('div')
    dc1.className = 'drag-item'
    dc1.dataset.id = 'dc1'
    place(dc1, 40, 34, 29, 243)
    const dc2 = document.createElement('div')
    dc2.className = 'drag-item'
    dc2.dataset.id = 'dc2'
    place(dc2, 75, 34, 29, 243)
    fDirectChats.append(dc1, dc2)
    place(fDirectChats, 40, 73, 29, 243)
    fDirect.append(fDirectRow, fDirectChats)
    place(fDirect, 0, 113)

    // Open empty folder f_blank with .folder-empty (28px)
    const fBlank = document.createElement('div')
    fBlank.className = 'folder-block open'
    fBlank.dataset.folderId = 'f_blank'
    const fBlankRow = document.createElement('div')
    fBlankRow.className = 'folder-row'
    place(fBlankRow, 117, 40)
    const fBlankChats = document.createElement('div')
    fBlankChats.className = 'folder-chats'
    const fBlankEmpty = document.createElement('div')
    fBlankEmpty.className = 'folder-empty'
    place(fBlankEmpty, 157, 28, 29, 243)
    fBlankChats.appendChild(fBlankEmpty)
    place(fBlankChats, 157, 32, 29, 243)
    fBlank.append(fBlankRow, fBlankChats)
    place(fBlank, 117, 72)

    // Collapsed source folder f_src (40px, stride 44px)
    const fSrc = document.createElement('div')
    fSrc.className = 'folder-block'
    fSrc.dataset.folderId = 'f_src'
    const fSrcRow = document.createElement('div')
    fSrcRow.className = 'folder-row'
    place(fSrcRow, 193, 40)
    fSrc.appendChild(fSrcRow)
    place(fSrc, 193, 40)

    group.append(fDirect, fBlank, fSrc)
    place(group, 0, 233)
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 233 })
    setRect(scroller, { top: 0, bottom: 400, left: 0, width: 280, height: 400 }, 0, 0, 0, 0)

    const tree = buildDragTreeSnapshot(scroller)
    const fSrcNode = tree.foldersById.get('f_src')!
    const step = computeIntraListStep(fSrcNode, fSrcNode.parent)
    expect(step).toBe(44)

    // 1. Insert into direct-chats-only folder f_direct
    const directPlan = resolveFolderInsertDisplacement(tree, 'f_src', step, {
      kind: 'insert',
      parentId: 'f_direct',
      index: 0
    })
    const directComputed = computeTreeDisplacement(tree, directPlan)
    assertDisplacementInvariants(tree, directComputed, directPlan, 'direct-chats-only-folder-insert')
    const fDirectNode = tree.foldersById.get('f_direct')!
    expect(directComputed.frameRect!.bottom - directComputed.frameRect!.top).toBeCloseTo(
      directComputed.frameRect!.restHeight + step,
      4
    )
    expect(directComputed.railUpdates.get(fDirectChats)!.sy).toBeGreaterThan(1)
    expect(directComputed.railUpdates.get(fDirectChats)!.sy).toBeCloseTo((73 + step) / 73, 5)
    expect(effectiveLeafShift(tree.chatsById.get('dc1')!, directComputed.nodeShifts).shift).toBe(step)
    expect(effectiveLeafShift(tree.chatsById.get('dc2')!, directComputed.nodeShifts).shift).toBe(step)
    expect(fDirectNode.emptyNode).toBeNull()

    // 2. Insert into empty open folder f_blank (.folder-empty height=28 replaced -> net +16px)
    const emptyPlan = resolveFolderInsertDisplacement(tree, 'f_src', step, {
      kind: 'insert',
      parentId: 'f_blank',
      index: 0
    })
    expect(emptyPlan.insert!.emptyReplaceH).toBe(28)
    const emptyComputed = computeTreeDisplacement(tree, emptyPlan)
    assertDisplacementInvariants(tree, emptyComputed, emptyPlan, 'empty-open-folder-insert')
    expect(emptyComputed.frameRect!.bottom - emptyComputed.frameRect!.top).toBeCloseTo(
      emptyComputed.frameRect!.restHeight + (step - 28),
      4
    )
    expect(emptyComputed.railUpdates.get(fBlankChats)!.sy).toBeGreaterThan(1)
    expect(emptyComputed.railUpdates.get(fBlankChats)!.sy).toBeCloseTo((32 + (step - 28)) / 32, 5)

    // 3. Root-level insert at index 1 (between f_direct and f_blank) opens a centered physical gap
    const rootPlan = resolveFolderInsertDisplacement(tree, 'f_src', step, { kind: 'insert', index: 1 })
    expect(rootPlan.highlight).toBeNull()
    const rootComputed = computeTreeDisplacement(tree, rootPlan)
    assertDisplacementInvariants(tree, rootComputed, rootPlan, 'root-level-insert-middle')
    expect(rootComputed.frameRect).toBeNull()
    const prevBottom = tree.chatsById.get('dc2')!.bottom + effectiveLeafShift(tree.chatsById.get('dc2')!, rootComputed.nodeShifts).shift
    const fBlankHeader = tree.leaves[tree.foldersById.get('f_blank')!.leafStart]
    const nextTop = fBlankHeader.top + effectiveLeafShift(fBlankHeader, rootComputed.nodeShifts).shift
    // Original gap between dc2 (109) and fBlankRow (117) is 8px; inserting step=44 opens it to 52px
    expect(nextTop - prevBottom).toBeCloseTo(8 + step, 4)
  })

  it('shifts project direct chats and following projects downward on project-scoped folder insert without disturbing unrelated root folders', () => {
    // Fixture 1: standard sidebar (Projects section ABOVE root folders)
    const { scroller, els } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const pf1 = tree.foldersById.get('pf1')!
    const pf2 = tree.foldersById.get('pf2')!
    const pchat1 = tree.leaves.find(l => l.id === 'pchat1')!
    const pdirect1 = tree.leaves.find(l => l.id === 'pdirect1')!
    const proj2Leaf = tree.leaves.find(l => l.kind === 'project-block' && l.projectId === 'proj2')!

    // Dragging pf2 into open project folder pf1: pchat1 shifts down, pf1 rail scales > 1, frame expands by +step,
    // zero overlap across project direct chats, proj2, and root folders.
    const pfStep = computeIntraListStep(pf2, pf2.parent)
    const nestedProjPlan = resolveFolderInsertDisplacement(
      tree,
      'pf2',
      pfStep,
      { kind: 'insert', parentId: 'pf1', index: 0 },
      'proj1'
    )
    const nestedProjComputed = computeTreeDisplacement(tree, nestedProjPlan)
    assertDisplacementInvariants(tree, nestedProjComputed, nestedProjPlan, 'project-pf2-into-pf1')
    expect(effectiveLeafShift(pchat1, nestedProjComputed.nodeShifts).shift).toBe(pfStep)
    expect(nestedProjComputed.railUpdates.get(els.pf1Chats)!.sy).toBeGreaterThan(1)
    expect(nestedProjComputed.frameRect!.bottom - nestedProjComputed.frameRect!.top).toBeCloseTo(
      pf1.height + pfStep,
      4
    )
    // Root folder nodes themselves carry zero per-folder shifts
    for (const rootId of ['f1', 'f1a', 'f1a1', 'f_collapsed'] as const) {
      expect(nestedProjComputed.nodeShifts.has(tree.foldersById.get(rootId)!.el)).toBe(false)
    }

    // Inserting a project folder with no prior vacate in proj1 (e.g., detached/offscreen dragged project folder)
    // shifts project direct chats and following proj2 downward by +40 with zero overlap, and shifts
    // below-project rootFoldersGroup rigidly without touching individual root foldersById entries.
    const growingProjPlan = resolveFolderInsertDisplacement(
      tree,
      'pf_external',
      40,
      { kind: 'insert', parentId: 'pf1', index: 0 },
      'proj1'
    )
    const growingProjComputed = computeTreeDisplacement(tree, growingProjPlan)
    assertDisplacementInvariants(tree, growingProjComputed, growingProjPlan, 'project-insert-shifts-direct-and-proj2')
    expect(effectiveLeafShift(pchat1, growingProjComputed.nodeShifts).shift).toBe(40)
    expect(effectiveLeafShift(pdirect1, growingProjComputed.nodeShifts).shift).toBe(40)
    expect(effectiveLeafShift(proj2Leaf, growingProjComputed.nodeShifts).shift).toBe(40)
    expect(growingProjComputed.nodeShifts.get(els.rootFoldersGroup)).toBe(40)
    for (const rootId of ['f1', 'f1a', 'f1a1', 'f_collapsed'] as const) {
      expect(growingProjComputed.nodeShifts.has(tree.foldersById.get(rootId)!.el)).toBe(false)
    }

    // Fixture 2: root folders positioned ABOVE projects section -> root folders stay completely at 0 shift
    const scroller2 = document.createElement('div')
    scroller2.className = 'drawer-list is-dragging'
    document.body.appendChild(scroller2)
    const place2 = (el: HTMLElement, top: number, height: number, left = 8, width = 264) => {
      setRect(el, { top, bottom: top + height, left, width, height }, 0, 0, 0, 0)
    }
    const rootGrpAbove = document.createElement('div')
    rootGrpAbove.className = 'folders-group'
    const rf1 = document.createElement('div')
    rf1.className = 'folder-block'
    rf1.dataset.folderId = 'rf_above'
    const rf1Row = document.createElement('div')
    rf1Row.className = 'folder-row'
    place2(rf1Row, 0, 40)
    rf1.appendChild(rf1Row)
    place2(rf1, 0, 40)
    rootGrpAbove.appendChild(rf1)
    place2(rootGrpAbove, 0, 40)

    const projSec2 = document.createElement('div')
    projSec2.className = 'projects-section'
    const projList2 = document.createElement('div')
    projList2.className = 'projects-list'
    const pA = document.createElement('div')
    pA.className = 'project-block open'
    pA.dataset.projectId = 'pA'
    const pARow = document.createElement('div')
    pARow.className = 'project-row'
    place2(pARow, 48, 36)
    const pABody = document.createElement('div')
    pABody.className = 'project-body'
    const pAFolders = document.createElement('div')
    pAFolders.className = 'folders-group'
    const pAf1 = document.createElement('div')
    pAf1.className = 'folder-block'
    pAf1.dataset.folderId = 'pAf1'
    const pAf1Row = document.createElement('div')
    pAf1Row.className = 'folder-row'
    place2(pAf1Row, 86, 36, 16, 256)
    pAf1.appendChild(pAf1Row)
    place2(pAf1, 86, 36, 16, 256)
    pAFolders.appendChild(pAf1)
    place2(pAFolders, 86, 36, 16, 256)
    const pADirect = document.createElement('div')
    pADirect.className = 'drag-item'
    pADirect.dataset.id = 'pA_chat1'
    place2(pADirect, 126, 34, 16, 256)
    pABody.append(pAFolders, pADirect)
    place2(pABody, 86, 74, 16, 256)
    pA.append(pARow, pABody)
    place2(pA, 48, 112)

    const pB = document.createElement('div')
    pB.className = 'project-block'
    pB.dataset.projectId = 'pB'
    place2(pB, 166, 36)
    projList2.append(pA, pB)
    place2(projList2, 48, 154)
    projSec2.appendChild(projList2)
    place2(projSec2, 48, 154)
    scroller2.append(rootGrpAbove, projSec2)
    Object.defineProperty(scroller2, 'scrollHeight', { configurable: true, value: 202 })
    setRect(scroller2, { top: 0, bottom: 400, left: 0, width: 280, height: 400 }, 0, 0, 0, 0)

    const tree2 = buildDragTreeSnapshot(scroller2)
    const plan2 = resolveFolderInsertDisplacement(
      tree2,
      'pA_new',
      36,
      { kind: 'insert', index: 1 },
      'pA'
    )
    const computed2 = computeTreeDisplacement(tree2, plan2)
    assertDisplacementInvariants(tree2, computed2, plan2, 'project-insert-root-folders-above-unaffected')
    // Root folder above projects is completely unaffected
    expect(effectiveLeafShift(tree2.foldersById.get('rf_above')!, computed2.nodeShifts).shift).toBe(0)
    expect(computed2.nodeShifts.has(rootGrpAbove)).toBe(false)
    // Project direct chat and following project pB shift downward by +36
    const pADirectLeaf = tree2.leaves.find(l => l.id === 'pA_chat1')!
    const pBLeaf = tree2.leaves.find(l => l.kind === 'project-block' && l.projectId === 'pB')!
    expect(effectiveLeafShift(pADirectLeaf, computed2.nodeShifts).shift).toBe(36)
    expect(effectiveLeafShift(pBLeaf, computed2.nodeShifts).shift).toBe(36)
  })
})

describe('chat & folder drag into, between, and out of projects', () => {
  it('emits collapsed project, open project direct slots, and open project folder zones for chat drags', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    expect(tree.projectBlocksById.has('proj1')).toBe(true)
    expect(tree.projectBlocksById.has('proj2')).toBe(true)
    expect(tree.projectBlocksById.get('proj1')!.collapsed).toBe(false)
    expect(tree.projectBlocksById.get('proj2')!.collapsed).toBe(true)
    expect(tree.projectChatsByKey.has('proj1:pdirect1')).toBe(true)

    const snap = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'section', sectionGroup: 'Today' })

    // Collapsed project proj2 is a single collapsed-target zone with orange project highlight and no push-apart
    const proj2Node = tree.projectBlocksById.get('proj2')!
    const zProj2 = resolveChatDropZone((proj2Node.top + proj2Node.bottom) / 2, snap, null)
    expect(zProj2.kind).toBe('project')
    expect(zProj2.projectId).toBe('proj2')
    expect(zProj2.isCollapsedTarget).toBe(true)
    expect(zProj2.isNoOp).toBe(false)
    expect(zProj2.plan.insert).toBeNull()
    expect(zProj2.plan.highlight?.kind).toBe('project')
    expect(zProj2.plan.highlight?.node).toBe(proj2Node)
    const cProj2 = computeTreeDisplacement(tree, zProj2.plan)
    assertDisplacementInvariants(tree, cProj2, zProj2.plan, 'chat-into-collapsed-proj2')

    // Open project proj1 header targets direct chat index 0 with real push-apart
    const proj1Node = tree.projectBlocksById.get('proj1')!
    const zProj1Head = resolveChatDropZone((proj1Node.headerTop! + proj1Node.headerBottom!) / 2, snap, null)
    expect(zProj1Head.kind).toBe('project')
    expect(zProj1Head.projectId).toBe('proj1')
    expect(zProj1Head.index).toBe(0)
    expect(zProj1Head.isCollapsedTarget).toBeFalsy()
    expect(zProj1Head.plan.insert).not.toBeNull()
    expect(zProj1Head.plan.highlight?.kind).toBe('project')
    const cProj1Head = computeTreeDisplacement(tree, zProj1Head.plan)
    assertDisplacementInvariants(tree, cProj1Head, zProj1Head.plan, 'chat-into-open-proj1-slot0')

    // Open project proj1 direct chat bottom half targets index 1
    const pdirect = tree.projectChatsByKey.get('proj1:pdirect1')!
    const zProj1After = resolveChatDropZone(pdirect.bottom - 2, snap, null)
    expect(zProj1After.kind).toBe('project')
    expect(zProj1After.projectId).toBe('proj1')
    expect(zProj1After.index).toBe(1)
    expect(zProj1After.plan.insert).not.toBeNull()
    const cProj1After = computeTreeDisplacement(tree, zProj1After.plan)
    assertDisplacementInvariants(tree, cProj1After, zProj1After.plan, 'chat-into-open-proj1-slot1')

    // Open project folder pf1 and collapsed project folder pf2 emit kind=folder with projectId=proj1
    const pf1Node = tree.foldersById.get('pf1')!
    const zPf1 = resolveChatDropZone((pf1Node.headerTop! + pf1Node.headerBottom!) / 2, snap, null)
    expect(zPf1.kind).toBe('folder')
    expect(zPf1.folderId).toBe('pf1')
    expect(zPf1.projectId).toBe('proj1')
    expect(zPf1.isCollapsedTarget).toBeFalsy()
    const cPf1 = computeTreeDisplacement(tree, zPf1.plan)
    assertDisplacementInvariants(tree, cPf1, zPf1.plan, 'chat-into-proj1-open-folder')

    const pf2Node = tree.foldersById.get('pf2')!
    const zPf2 = resolveChatDropZone((pf2Node.top + pf2Node.bottom) / 2, snap, null)
    expect(zPf2.kind).toBe('folder')
    expect(zPf2.folderId).toBe('pf2')
    expect(zPf2.projectId).toBe('proj1')
    expect(zPf2.isCollapsedTarget).toBe(true)
    const cPf2 = computeTreeDisplacement(tree, zPf2.plan)
    assertDisplacementInvariants(tree, cPf2, zPf2.plan, 'chat-into-proj1-collapsed-folder')
  })

  it('handles dragging a chat out of a project, between projects, and disambiguates duplicate chat IDs', () => {
    const { scroller, els } = buildSidebarFixture()
    // Give proj1 direct chat the same ID as a Today chat to verify findChatNode scopes by projectId
    els.proj1DirectChat.dataset.id = 't1'
    const tree = buildDragTreeSnapshot(scroller)
    expect(tree.chatsById.get('t1')).toBeDefined()
    expect(tree.projectChatsByKey.get('proj1:t1')).toBeDefined()
    expect(tree.projectChatsByKey.get('proj1:t1')).not.toBe(tree.chatsById.get('t1'))

    const snapFromProj = buildChatDragSnapshot(tree, { chatId: 't1', kind: 'project', projectId: 'proj1' })
    expect(snapFromProj.draggedNode).toBe(tree.projectChatsByKey.get('proj1:t1'))

    // Dropping back onto proj1's own sole direct slot is a no-op
    const proj1Node = tree.projectBlocksById.get('proj1')!
    const zSame = resolveChatDropZone((proj1Node.headerTop! + proj1Node.headerBottom!) / 2, snapFromProj, null)
    expect(zSame.kind).toBe('project')
    expect(zSame.projectId).toBe('proj1')
    expect(zSame.isNoOp).toBe(true)

    // Dragging into proj2 (collapsed, sitting below proj1) keeps proj2 stationary (no upward vacate flee)
    const proj2Node = tree.projectBlocksById.get('proj2')!
    const zProj2 = resolveChatDropZone((proj2Node.top + proj2Node.bottom) / 2, snapFromProj, null)
    expect(zProj2.kind).toBe('project')
    expect(zProj2.projectId).toBe('proj2')
    expect(zProj2.isCollapsedTarget).toBe(true)
    expect(zProj2.plan.vacate).toBeNull()
    expect(zProj2.plan.draggedLeaves?.leafStart).toBe(tree.projectChatsByKey.get('proj1:t1')!.leafStart)

    // Dragging down onto a date section emits unproject
    const todayChat = tree.chatsById.get('t2_tall')!
    const zOut = resolveChatDropZone((todayChat.top + todayChat.bottom) / 2, snapFromProj, null)
    expect(zOut.kind).toBe('unproject')
    expect(zOut.isNoOp).toBe(false)
    const cOut = computeTreeDisplacement(tree, zOut.plan)
    assertDisplacementInvariants(tree, cOut, zOut.plan, 'chat-unproject-to-date-section')
  })

  it('computes cross-project folder displacement for root->collapsed project, root->open project, project->project, and project->root', () => {
    const { scroller } = buildSidebarFixture()
    const tree = buildDragTreeSnapshot(scroller)
    const f1Node = tree.foldersById.get('f1')!
    const f1Step = computeIntraListStep(f1Node, f1Node.parent)
    const pf1Node = tree.foldersById.get('pf1')!
    const pf1Step = computeIntraListStep(pf1Node, pf1Node.parent)

    // 1. Root folder f1 -> collapsed project proj2
    const planCollapsed = resolveFolderInsertDisplacement(
      tree,
      'f1',
      f1Step,
      { kind: 'project', projectId: 'proj2', collapsed: true },
      'proj2'
    )
    expect(planCollapsed.highlight?.kind).toBe('project')
    expect(planCollapsed.highlight?.node).toBe(tree.projectBlocksById.get('proj2'))
    expect(planCollapsed.insert).toBeNull()
    expect(planCollapsed.vacate).not.toBeNull()
    const cCollapsed = computeTreeDisplacement(tree, planCollapsed)
    assertDisplacementInvariants(tree, cCollapsed, planCollapsed, 'folder-root-to-collapsed-proj2')

    // 2. Root folder f1 -> open project proj1 at index 0
    const planOpenProj = resolveFolderInsertDisplacement(
      tree,
      'f1',
      f1Step,
      { kind: 'insert', projectId: 'proj1', index: 0 },
      'proj1'
    )
    expect(planOpenProj.highlight?.kind).toBe('project')
    expect(planOpenProj.highlight?.node).toBe(tree.projectBlocksById.get('proj1'))
    expect(planOpenProj.insert?.cutLeafIdx).toBe(pf1Node.leafStart)
    expect(planOpenProj.vacate?.leafStart).toBe(f1Node.leafStart)
    const cOpenProj = computeTreeDisplacement(tree, planOpenProj)
    assertDisplacementInvariants(tree, cOpenProj, planOpenProj, 'folder-root-to-open-proj1')
    expect(effectiveLeafShift(pf1Node, cOpenProj.nodeShifts).shift).toBe(f1Step)

    // 3. Project folder pf1 -> collapsed project proj2 (below pf1 -> anti-flee keeps vacate null)
    const planProjToProj = resolveFolderInsertDisplacement(
      tree,
      'pf1',
      pf1Step,
      { kind: 'project', projectId: 'proj2', collapsed: true },
      'proj2'
    )
    expect(planProjToProj.highlight?.kind).toBe('project')
    expect(planProjToProj.highlight?.node).toBe(tree.projectBlocksById.get('proj2'))
    expect(planProjToProj.vacate).toBeNull()
    expect(planProjToProj.draggedLeaves?.leafStart).toBe(pf1Node.leafStart)
    const cProjToProj = computeTreeDisplacement(tree, planProjToProj)
    assertDisplacementInvariants(tree, cProjToProj, planProjToProj, 'folder-proj1-to-proj2')

    // 4. Project folder pf1 -> root folders-group at index 0
    const planProjToRoot = resolveFolderInsertDisplacement(
      tree,
      'pf1',
      pf1Step,
      { kind: 'insert', projectId: undefined, index: 0 },
      undefined
    )
    expect(planProjToRoot.highlight).toBeNull()
    expect(planProjToRoot.vacate?.leafStart).toBe(pf1Node.leafStart)
    expect(planProjToRoot.insert?.cutLeafIdx).toBe(f1Node.leafStart)
    const cProjToRoot = computeTreeDisplacement(tree, planProjToRoot)
    assertDisplacementInvariants(tree, cProjToRoot, planProjToRoot, 'folder-proj1-to-root')
  })
})
