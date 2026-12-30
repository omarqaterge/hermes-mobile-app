// Unified physical tree push-apart displacement engine, dynamic 3-piece compositor orange drop-frame
// controller, ancestor .folder-chats vertical guide-rail controller, and frozen-snapshot chat drag
// drop-zone + hysteresis + merge-target resolver.
//
// Performance contract (docs/decisions/redesign-costs-no-speed-or-battery.md):
// - Compositor-only transform/opacity during drag; zero layout animations.
// - Zero idle cost, zero timers, zero polling.
// - Respects document.documentElement.dataset.motion === 'off'.
// - Zero leftover inline styles, CSS variables, data attributes, or overlay nodes after cleanup.

export const CHAT_DRAG_HYSTERESIS_PX = 4
export const CHAT_SPRING_EXPAND_MS = 500
export const CHAT_MERGE_ANCHOR_RADIUS_PX = 6

const DROP_FRAME_CAP_PX = 15
const DROP_FRAME_CAP_INSET_PX = 14
const DROP_FRAME_MID_BASE_PX = 100
const SHIFT_EPSILON = 0.001
const RAIL_EPSILON = 0.0005
const OUTSIDE_EXIT_PAD_PX = 14
const UNPIN_EXIT_PAD_PX = 12

export type TreeNodeKind =
  | 'root'
  | 'static'
  | 'projects-section'
  | 'projects-list'
  | 'project-block'
  | 'project-row'
  | 'project-body'
  | 'project-empty'
  | 'pinned-title'
  | 'pin-list'
  | 'pin-empty'
  | 'folders-group'
  | 'folder-block'
  | 'folder-row'
  | 'folder-chats'
  | 'folder-subfolders'
  | 'folder-empty'
  | 'section-wrap'
  | 'section-title'
  | 'section-list'
  | 'chat'

export interface TreeNode {
  kind: TreeNodeKind
  el: HTMLElement
  parent: TreeNode | null
  children: TreeNode[]
  /** Inclusive preorder start index in snapshot.leaves. */
  leafStart: number
  /** Exclusive preorder end index in snapshot.leaves. */
  leafEnd: number
  /** Geometry in scroll-content coordinates of .drawer-list. */
  top: number
  bottom: number
  left: number
  width: number
  height: number
  id?: string
  folderId?: string
  parentFolderId?: string
  projectId?: string
  sectionGroup?: string
  depth?: number
  collapsed?: boolean
  isDateRow?: boolean
  headerEl?: HTMLElement | null
  headerTop?: number
  headerBottom?: number
  chatsEl?: HTMLElement | null
  chatsTop?: number
  chatsBottom?: number
  chatsHeight?: number
  chatsNode?: TreeNode | null
  subfoldersNode?: TreeNode | null
  emptyNode?: TreeNode | null
  bodyNode?: TreeNode | null
  foldersGroupNode?: TreeNode | null
}

export interface DragTreeSnapshot {
  scroller: HTMLElement
  scrollerTop: number
  scrollerLeft: number
  scrollTop: number
  scrollLeft: number
  scrollerWidth: number
  scrollerHeight: number
  root: TreeNode
  /** All visible leaves in strict top-to-bottom preorder. */
  leaves: TreeNode[]
  /** Every visible .folder-block indexed by folder id (root + project folders). */
  foldersById: Map<string, TreeNode>
  /** Visible chat .drag-item leaves indexed by chat id (non-project rows take priority). */
  chatsById: Map<string, TreeNode>
  /** Direct project chat .drag-item leaves indexed by `${projectId}:${chatId}`. */
  projectChatsByKey: Map<string, TreeNode>
  /** Every visible .project-block indexed by project id in DOM order. */
  projectBlocksById: Map<string, TreeNode>
  /** Optional .projects-head node when the Projects section is rendered. */
  projectsHead: TreeNode | null
  pinList: TreeNode | null
  pinnedTitle: TreeNode | null
  rootFoldersGroup: TreeNode | null
  projectFoldersGroups: Map<string, TreeNode>
  sectionsByGroup: Map<string, TreeNode>
}

export interface HighlightTarget {
  key: string
  kind: 'folder' | 'pinned' | 'project'
  tone: 'hot' | 'charging' | 'ready'
  node: TreeNode
}

export interface DisplacementPlan {
  /** Optional explicit dragged leaf range excluded from shifting; defaults to vacate range when omitted. */
  draggedLeaves?: { leafStart: number; leafEnd: number } | null
  /** Vacated slot range whose space closes upward by delta px. */
  vacate?: { leafStart: number; leafEnd: number; delta: number } | null
  /** Insertion cut opening downward by Math.max(0, delta - emptyReplaceH) px. */
  insert?: {
    cutLeafIdx: number
    delta: number
    emptyReplaceH?: number
    targetContainerChain?: TreeNode[]
  } | null
  /** Optional dynamic orange border + highlight frame target. */
  highlight?: HighlightTarget | null
}

export interface ComputedDisplacement {
  nodeShifts: Map<HTMLElement, number>
  railUpdates: Map<HTMLElement, { y: number; sy: number }>
  frameRect: {
    key: string
    kind: 'folder' | 'pinned' | 'project'
    tone: 'hot' | 'charging' | 'ready'
    left: number
    width: number
    restTop: number
    restHeight: number
    top: number
    bottom: number
  } | null
}

export type ChatDropZoneKind = 'pin' | 'folder' | 'project' | 'section' | 'unpin' | 'unfolder' | 'unproject' | 'none'

export interface ChatDropZone {
  kind: ChatDropZoneKind
  minY: number
  maxY: number
  folderId?: string
  projectId?: string
  sectionGroup?: string
  index?: number
  isNoOp: boolean
  isCollapsedTarget?: boolean
  cutLeafIdx?: number
  emptyReplaceH?: number
  plan: DisplacementPlan
}

export interface ChatDragSource {
  chatId: string
  kind: 'pinned' | 'folder' | 'project' | 'section'
  folderId?: string
  projectId?: string
  sectionGroup?: string
  step?: number
}

export interface ChatMergeRect {
  id: string
  folderId?: string
  projectId?: string
  leafIndex: number
  minY: number
  maxY: number
  centerY: number
}

export interface ChatDragSnapshot {
  source: ChatDragSource
  draggedNode: TreeNode | null
  step: number
  zones: ChatDropZone[]
  mergeTargets: ChatMergeRect[]
}

// ── DOM snapshot builder ──────────────────────────────────────

function isOverlayElement(el: HTMLElement): boolean {
  return el.dataset.dragOverlay === '1' || el.hasAttribute('data-drag-overlay') || el.classList.contains('folder-drop-line')
}

function directChild(parent: HTMLElement, predicate: (el: HTMLElement) => boolean): HTMLElement | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i]
    if (child instanceof HTMLElement && predicate(child)) return child
  }
  return null
}

export function buildDragTreeSnapshot(scroller: HTMLElement): DragTreeSnapshot {
  const sRect = scroller.getBoundingClientRect()
  const scrollerTop = sRect.top + (scroller.clientTop || 0)
  const scrollerLeft = sRect.left + (scroller.clientLeft || 0)
  const scrollTop = scroller.scrollTop || 0
  const scrollLeft = scroller.scrollLeft || 0

  const measureRect = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const top = r.top - scrollerTop + scrollTop
    const bottom = r.bottom - scrollerTop + scrollTop
    const left = r.left - scrollerLeft + scrollLeft
    return { top, bottom, left, width: r.width, height: r.height }
  }

  const leaves: TreeNode[] = []
  const foldersById = new Map<string, TreeNode>()
  const chatsById = new Map<string, TreeNode>()
  const projectChatsByKey = new Map<string, TreeNode>()
  const projectBlocksById = new Map<string, TreeNode>()
  const projectFoldersGroups = new Map<string, TreeNode>()
  const sectionsByGroup = new Map<string, TreeNode>()
  let projectsHead: TreeNode | null = null
  let pinList: TreeNode | null = null
  let pinnedTitle: TreeNode | null = null
  let rootFoldersGroup: TreeNode | null = null

  const makeNode = (
    kind: TreeNodeKind,
    el: HTMLElement,
    parent: TreeNode | null,
    rect: { top: number; bottom: number; left: number; width: number; height: number },
    extra?: Partial<TreeNode>
  ): TreeNode => ({
    kind,
    el,
    parent,
    children: [],
    leafStart: leaves.length,
    leafEnd: leaves.length,
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    ...extra
  })

  const pushLeaf = (
    kind: TreeNodeKind,
    el: HTMLElement,
    parent: TreeNode,
    rect: { top: number; bottom: number; left: number; width: number; height: number },
    extra?: Partial<TreeNode>
  ): TreeNode => {
    const idx = leaves.length
    const node = makeNode(kind, el, parent, rect, { leafStart: idx, leafEnd: idx + 1, ...extra })
    leaves.push(node)
    parent.children.push(node)
    if (kind === 'chat' && node.id) {
      if (node.projectId && !node.folderId) {
        projectChatsByKey.set(`${node.projectId}:${node.id}`, node)
      }
      if (!node.projectId || !chatsById.has(node.id)) {
        chatsById.set(node.id, node)
      }
    }
    return node
  }

  const parseFolderBlock = (
    blockEl: HTMLElement,
    parent: TreeNode,
    parentFolderId: string | undefined,
    projectId: string | undefined,
    depth: number
  ): TreeNode | null => {
    const bRect = measureRect(blockEl)
    if (bRect.height <= 0) return null
    const folderId = blockEl.dataset.folderId || blockEl.dataset.id || ''
    const headerEl = directChild(blockEl, c => c.classList.contains('folder-row'))
    const hRect = headerEl ? measureRect(headerEl) : bRect
    const chatsEl = directChild(blockEl, c => c.classList.contains('folder-chats'))
    const chatsRect = chatsEl ? measureRect(chatsEl) : null
    const isOpen = Boolean(chatsEl && chatsRect && chatsRect.height > 0)

    if (!isOpen) {
      const leaf = pushLeaf('folder-block', blockEl, parent, bRect, {
        id: folderId,
        folderId,
        parentFolderId,
        projectId,
        depth,
        collapsed: true,
        headerEl,
        headerTop: hRect.top,
        headerBottom: hRect.bottom,
        chatsEl: null
      })
      if (folderId) foldersById.set(folderId, leaf)
      return leaf
    }

    const blockNode = makeNode('folder-block', blockEl, parent, bRect, {
      id: folderId,
      folderId,
      parentFolderId,
      projectId,
      depth,
      collapsed: false,
      headerEl,
      headerTop: hRect.top,
      headerBottom: hRect.bottom,
      chatsEl,
      chatsTop: chatsRect!.top,
      chatsBottom: chatsRect!.bottom,
      chatsHeight: chatsRect!.height,
      chatsNode: null,
      subfoldersNode: null,
      emptyNode: null
    })
    parent.children.push(blockNode)
    if (folderId) foldersById.set(folderId, blockNode)

    if (headerEl && hRect.height > 0) {
      pushLeaf('folder-row', headerEl, blockNode, hRect, {
        folderId,
        parentFolderId,
        projectId,
        depth
      })
    }

    const chatsNode = makeNode('folder-chats', chatsEl!, blockNode, chatsRect!, {
      folderId,
      parentFolderId,
      projectId,
      depth
    })
    blockNode.children.push(chatsNode)
    blockNode.chatsNode = chatsNode

    for (let i = 0; i < chatsEl!.children.length; i++) {
      const child = chatsEl!.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      const cRect = measureRect(child)
      if (cRect.height <= 0) continue
      if (child.classList.contains('folder-subfolders')) {
        const subNode = makeNode('folder-subfolders', child, chatsNode, cRect, {
          folderId,
          projectId,
          depth
        })
        chatsNode.children.push(subNode)
        blockNode.subfoldersNode = subNode
        for (let j = 0; j < child.children.length; j++) {
          const sub = child.children[j]
          if (!(sub instanceof HTMLElement) || isOverlayElement(sub)) continue
          if (sub.classList.contains('folder-block')) {
            parseFolderBlock(sub, subNode, folderId || undefined, projectId, depth + 1)
          }
        }
        subNode.leafEnd = leaves.length
      } else if (child.classList.contains('drag-item')) {
        pushLeaf('chat', child, chatsNode, cRect, {
          id: child.dataset.id || '',
          folderId,
          projectId,
          isDateRow: child.dataset.dateRow === '1'
        })
      } else if (child.classList.contains('folder-empty')) {
        const emptyNode = pushLeaf('folder-empty', child, chatsNode, cRect, {
          folderId,
          projectId
        })
        blockNode.emptyNode = emptyNode
      } else {
        pushLeaf('static', child, chatsNode, cRect)
      }
    }

    chatsNode.leafEnd = leaves.length
    blockNode.leafEnd = leaves.length
    return blockNode
  }

  const parseFoldersGroup = (groupEl: HTMLElement, parent: TreeNode, projectId: string | undefined): TreeNode | null => {
    const gRect = measureRect(groupEl)
    if (gRect.height <= 0) return null
    const groupNode = makeNode('folders-group', groupEl, parent, gRect, { projectId })
    parent.children.push(groupNode)
    for (let i = 0; i < groupEl.children.length; i++) {
      const child = groupEl.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      if (child.classList.contains('folder-block')) {
        parseFolderBlock(child, groupNode, undefined, projectId, 0)
      } else {
        const cRect = measureRect(child)
        if (cRect.height > 0) pushLeaf('static', child, groupNode, cRect)
      }
    }
    groupNode.leafEnd = leaves.length
    if (projectId) projectFoldersGroups.set(projectId, groupNode)
    else rootFoldersGroup = groupNode
    return groupNode
  }

  const parseProjectBlock = (blockEl: HTMLElement, parent: TreeNode): void => {
    const bRect = measureRect(blockEl)
    if (bRect.height <= 0) return
    const projectId = blockEl.dataset.projectId || undefined
    const headerEl = directChild(blockEl, c => c.classList.contains('project-row'))
    const hRect = headerEl ? measureRect(headerEl) : bRect
    const bodyEl = directChild(blockEl, c => c.classList.contains('project-body'))
    const bodyRect = bodyEl ? measureRect(bodyEl) : null
    if (!bodyEl || !bodyRect || bodyRect.height <= 0) {
      const leaf = pushLeaf('project-block', blockEl, parent, bRect, {
        id: projectId,
        projectId,
        collapsed: true,
        headerEl,
        headerTop: hRect.top,
        headerBottom: hRect.bottom,
        bodyNode: null,
        foldersGroupNode: null,
        emptyNode: null
      })
      if (projectId) projectBlocksById.set(projectId, leaf)
      return
    }
    const blockNode = makeNode('project-block', blockEl, parent, bRect, {
      id: projectId,
      projectId,
      collapsed: false,
      headerEl,
      headerTop: hRect.top,
      headerBottom: hRect.bottom,
      bodyNode: null,
      foldersGroupNode: null,
      emptyNode: null
    })
    parent.children.push(blockNode)
    if (projectId) projectBlocksById.set(projectId, blockNode)
    for (let i = 0; i < blockEl.children.length; i++) {
      const child = blockEl.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      const cRect = measureRect(child)
      if (cRect.height <= 0) continue
      if (child.classList.contains('project-row')) {
        pushLeaf('project-row', child, blockNode, cRect, { projectId })
      } else if (child === bodyEl) {
        const bodyNode = makeNode('project-body', bodyEl, blockNode, cRect, { projectId })
        blockNode.children.push(bodyNode)
        blockNode.bodyNode = bodyNode
        for (let j = 0; j < bodyEl.children.length; j++) {
          const bc = bodyEl.children[j]
          if (!(bc instanceof HTMLElement) || isOverlayElement(bc)) continue
          if (bc.classList.contains('folders-group')) {
            const fg = parseFoldersGroup(bc, bodyNode, projectId)
            if (fg) blockNode.foldersGroupNode = fg
          } else if (bc.classList.contains('drag-item')) {
            const bcRect = measureRect(bc)
            if (bcRect.height > 0) {
              pushLeaf('chat', bc, bodyNode, bcRect, {
                id: bc.dataset.id || bc.dataset.chatId || '',
                projectId,
                isDateRow: false
              })
            }
          } else if (bc.classList.contains('project-empty')) {
            const bcRect = measureRect(bc)
            if (bcRect.height > 0) {
              const emptyNode = pushLeaf('project-empty', bc, bodyNode, bcRect, { projectId })
              blockNode.emptyNode = emptyNode
            }
          } else {
            const bcRect = measureRect(bc)
            if (bcRect.height > 0) pushLeaf('static', bc, bodyNode, bcRect, { projectId })
          }
        }
        bodyNode.leafEnd = leaves.length
      } else {
        pushLeaf('static', child, blockNode, cRect, { projectId })
      }
    }
    blockNode.leafEnd = leaves.length
  }

  const parseProjectsSection = (secEl: HTMLElement, parent: TreeNode): void => {
    const sRectSec = measureRect(secEl)
    if (sRectSec.height <= 0) return
    const secNode = makeNode('projects-section', secEl, parent, sRectSec)
    parent.children.push(secNode)
    for (let i = 0; i < secEl.children.length; i++) {
      const child = secEl.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      const cRect = measureRect(child)
      if (cRect.height <= 0) continue
      if (child.classList.contains('projects-list')) {
        const listNode = makeNode('projects-list', child, secNode, cRect)
        secNode.children.push(listNode)
        for (let j = 0; j < child.children.length; j++) {
          const pc = child.children[j]
          if (!(pc instanceof HTMLElement) || isOverlayElement(pc)) continue
          if (pc.classList.contains('project-block')) {
            parseProjectBlock(pc, listNode)
          } else {
            const pcRect = measureRect(pc)
            if (pcRect.height > 0) pushLeaf('static', pc, listNode, pcRect)
          }
        }
        listNode.leafEnd = leaves.length
      } else if (child.classList.contains('projects-head')) {
        projectsHead = pushLeaf('static', child, secNode, cRect)
      } else {
        pushLeaf('static', child, secNode, cRect)
      }
    }
    secNode.leafEnd = leaves.length
  }

  const parsePinList = (pinEl: HTMLElement, parent: TreeNode): void => {
    const pRect = measureRect(pinEl)
    if (pRect.height <= 0) return
    const pinNode = makeNode('pin-list', pinEl, parent, pRect, { emptyNode: null })
    parent.children.push(pinNode)
    for (let i = 0; i < pinEl.children.length; i++) {
      const child = pinEl.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      const cRect = measureRect(child)
      if (cRect.height <= 0) continue
      if (child.classList.contains('drag-item')) {
        pushLeaf('chat', child, pinNode, cRect, {
          id: child.dataset.id || '',
          isDateRow: false
        })
      } else if (child.classList.contains('pin-empty')) {
        const emptyNode = pushLeaf('pin-empty', child, pinNode, cRect)
        pinNode.emptyNode = emptyNode
      } else {
        pushLeaf('static', child, pinNode, cRect)
      }
    }
    pinNode.leafEnd = leaves.length
    pinList = pinNode
  }

  const parseSectionList = (listEl: HTMLElement, parent: TreeNode, group: string): void => {
    const lRect = measureRect(listEl)
    if (lRect.height <= 0) return
    const listNode = makeNode('section-list', listEl, parent, lRect, { sectionGroup: group })
    parent.children.push(listNode)
    for (let i = 0; i < listEl.children.length; i++) {
      const child = listEl.children[i]
      if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
      const cRect = measureRect(child)
      if (cRect.height <= 0) continue
      if (child.classList.contains('drag-item')) {
        pushLeaf('chat', child, listNode, cRect, {
          id: child.dataset.id || '',
          sectionGroup: group,
          isDateRow: child.dataset.dateRow === '1'
        })
      } else {
        pushLeaf('static', child, listNode, cRect, { sectionGroup: group })
      }
    }
    listNode.leafEnd = leaves.length
    if (group) sectionsByGroup.set(group, listNode)
  }

  const root = makeNode('root', scroller, null, {
    top: 0,
    bottom: scroller.scrollHeight || sRect.height,
    left: 0,
    width: sRect.width,
    height: scroller.scrollHeight || sRect.height
  })

  for (let i = 0; i < scroller.children.length; i++) {
    const child = scroller.children[i]
    if (!(child instanceof HTMLElement) || isOverlayElement(child)) continue
    const cRect = measureRect(child)
    if (cRect.height <= 0) continue

    if (child.classList.contains('projects-section')) {
      parseProjectsSection(child, root)
    } else if (child.id === 'pinned-title') {
      pinnedTitle = pushLeaf('pinned-title', child, root, cRect)
    } else if (child.classList.contains('pin-list')) {
      parsePinList(child, root)
    } else if (child.classList.contains('folders-group')) {
      parseFoldersGroup(child, root, undefined)
    } else if (child.hasAttribute('data-section')) {
      parseSectionList(child, root, child.dataset.section || '')
    } else {
      const sectionListEl = directChild(child, c => c.hasAttribute('data-section'))
      if (sectionListEl) {
        const group = sectionListEl.dataset.section || ''
        const wrapNode = makeNode('section-wrap', child, root, cRect, { sectionGroup: group })
        root.children.push(wrapNode)
        for (let j = 0; j < child.children.length; j++) {
          const sc = child.children[j]
          if (!(sc instanceof HTMLElement) || isOverlayElement(sc)) continue
          if (sc === sectionListEl) {
            parseSectionList(sc, wrapNode, group)
          } else {
            const scRect = measureRect(sc)
            if (scRect.height <= 0) continue
            if (sc.classList.contains('group-title')) {
              pushLeaf('section-title', sc, wrapNode, scRect, { sectionGroup: group })
            } else {
              pushLeaf('static', sc, wrapNode, scRect, { sectionGroup: group })
            }
          }
        }
        wrapNode.leafEnd = leaves.length
      } else {
        pushLeaf('static', child, root, cRect)
      }
    }
  }

  root.leafEnd = leaves.length

  return {
    scroller,
    scrollerTop,
    scrollerLeft,
    scrollTop,
    scrollLeft,
    scrollerWidth: sRect.width,
    scrollerHeight: sRect.height,
    root,
    leaves,
    foldersById,
    chatsById,
    projectChatsByKey,
    projectBlocksById,
    projectsHead,
    pinList,
    pinnedTitle,
    rootFoldersGroup,
    projectFoldersGroups,
    sectionsByGroup
  }
}

// ── Intra-list stride & physical displacement math ────────────

/** Exact intra-list stride of `node` among its same-kind siblings, so closing a vacated slot never
 *  eats into parent folder padding or border. */
export function computeIntraListStep(node: TreeNode, parent: TreeNode | null): number {
  if (parent) {
    const sameKind = parent.children.filter(c => c.kind === node.kind)
    const idx = sameKind.indexOf(node)
    if (idx >= 0) {
      if (idx + 1 < sameKind.length) {
        const stride = sameKind[idx + 1].top - node.top
        if (stride > 0) return stride
      }
      if (idx > 0) {
        const stride = node.bottom - sameKind[idx - 1].bottom
        if (stride > 0) return stride
      }
    }
  }
  return Math.max(0, node.height)
}

function normalizeZero(v: number): number {
  return Math.abs(v) < SHIFT_EPSILON ? 0 : v
}

function computeContainerShifts(
  node: TreeNode,
  vacate: { leafStart: number; leafEnd: number; delta: number } | null,
  insertCut: number | null,
  insertDelta: number,
  targetSet: ReadonlySet<TreeNode>
): { topShift: number; bottomShift: number } {
  let topShift = 0
  let bottomShift = 0

  if (vacate && vacate.delta !== 0) {
    if (vacate.leafEnd <= node.leafStart) topShift -= vacate.delta
    if (vacate.leafEnd <= node.leafEnd) bottomShift -= vacate.delta
  }

  if (insertCut !== null && insertDelta !== 0) {
    const isTarget = targetSet.has(node)
    if (insertCut < node.leafStart || (insertCut === node.leafStart && !isTarget)) {
      topShift += insertDelta
    }
    if (insertCut < node.leafEnd || (insertCut === node.leafEnd && isTarget)) {
      bottomShift += insertDelta
    }
  }

  return { topShift: normalizeZero(topShift), bottomShift: normalizeZero(bottomShift) }
}

/** Pure displacement solver: minimal-cover node transforms (zero double-shifting), split open
 *  folder vertical guide-rail transforms, and dynamic orange drop-frame bounds. */
export function computeTreeDisplacement(
  snapshot: DragTreeSnapshot,
  plan: DisplacementPlan
): ComputedDisplacement {
  const nodeShifts = new Map<HTMLElement, number>()
  const railUpdates = new Map<HTMLElement, { y: number; sy: number }>()

  const vacate = plan.vacate && plan.vacate.delta !== 0 ? plan.vacate : null
  const dragged = plan.draggedLeaves ?? plan.vacate ?? null
  const dragStart = dragged ? dragged.leafStart : -1
  const dragEnd = dragged ? dragged.leafEnd : -1
  const hasDragged = dragStart >= 0 && dragEnd > dragStart

  const insert = plan.insert ?? null
  const insertDelta = insert ? Math.max(0, insert.delta - (insert.emptyReplaceH ?? 0)) : 0
  const insertCut = insert && insertDelta > 0 ? insert.cutLeafIdx : null

  // Expand targetContainerChain upward to root so every ancestor container owning a trailing-end
  // insertion slot stays split and scales its .folder-chats vertical guide rail.
  const targetSet = new Set<TreeNode>()
  if (insert?.targetContainerChain) {
    for (const target of insert.targetContainerChain) {
      let cur: TreeNode | null = target
      while (cur) {
        targetSet.add(cur)
        cur = cur.parent
      }
    }
  }

  const leafShift = (idx: number): number => {
    let s = 0
    if (vacate && idx >= vacate.leafEnd) s -= vacate.delta
    if (insertCut !== null && idx >= insertCut) s += insertDelta
    return normalizeZero(s)
  }

  const visit = (node: TreeNode): void => {
    // Skip anything completely inside the dragged subtree (managed by pointer/ghost).
    if (hasDragged && dragStart <= node.leafStart && node.leafEnd <= dragEnd) return

    // Leaf node
    if (node.children.length === 0) {
      if (node.leafEnd > node.leafStart) {
        const s = leafShift(node.leafStart)
        if (s !== 0) nodeShifts.set(node.el, s)
      }
      return
    }

    // Check whether this container can be collapsed into a single rigid transform.
    const isRoot = node.kind === 'root'
    const isFolderChats = node.kind === 'folder-chats'
    const disjointFromDragged = !hasDragged || dragEnd <= node.leafStart || node.leafEnd <= dragStart
    const disjointFromVacate = !vacate || vacate.leafEnd <= node.leafStart || node.leafEnd <= vacate.leafStart
    const straddlesInsert = insertCut !== null && node.leafStart < insertCut && insertCut < node.leafEnd
    const inTargetChain = insertDelta > 0 && targetSet.has(node)

    if (!isRoot && !isFolderChats && disjointFromDragged && disjointFromVacate && !straddlesInsert && !inTargetChain) {
      if (node.leafEnd > node.leafStart) {
        const firstShift = leafShift(node.leafStart)
        let uniform = true
        for (let i = node.leafStart + 1; i < node.leafEnd; i++) {
          if (leafShift(i) !== firstShift) {
            uniform = false
            break
          }
        }
        if (uniform) {
          if (firstShift !== 0) nodeShifts.set(node.el, firstShift)
          return
        }
      } else {
        return
      }
    }

    // Container is split: if it is an open folder-block, update its .folder-chats vertical guide rail.
    if (node.kind === 'folder-block' && !node.collapsed && node.chatsEl) {
      const { topShift, bottomShift } = computeContainerShifts(node, vacate, insertCut, insertDelta, targetSet)
      const restChatsH = node.chatsHeight ?? Math.max(0, (node.chatsBottom ?? node.bottom) - (node.chatsTop ?? node.headerBottom ?? node.top))
      const deltaH = bottomShift - topShift
      if (Math.abs(topShift) > SHIFT_EPSILON || Math.abs(deltaH) > SHIFT_EPSILON) {
        const visualChatsH = Math.max(0, restChatsH + deltaH)
        const sy = restChatsH > 0 ? visualChatsH / restChatsH : 1
        railUpdates.set(node.chatsEl, { y: topShift, sy })
      }
    }

    for (const child of node.children) {
      visit(child)
    }
  }

  visit(snapshot.root)

  let frameRect: ComputedDisplacement['frameRect'] = null
  if (plan.highlight) {
    const { key, kind, tone, node } = plan.highlight
    const { topShift, bottomShift } = computeContainerShifts(node, vacate, insertCut, insertDelta, targetSet)
    frameRect = {
      key,
      kind,
      tone,
      left: node.left,
      width: node.width,
      restTop: node.top,
      restHeight: node.height,
      top: node.top + topShift,
      bottom: Math.max(node.top + topShift, node.bottom + bottomShift)
    }
  }

  return { nodeShifts, railUpdates, frameRect }
}

// ── Imperative compositor DOM controller ──────────────────────

interface FramePieces {
  el: HTMLDivElement
  tops: [HTMLDivElement, HTMLDivElement]
  mids: [HTMLDivElement, HTMLDivElement]
  bots: [HTMLDivElement, HTMLDivElement]
}

function createDropFrameEl(): FramePieces {
  const el = document.createElement('div')
  el.className = 'drag-drop-frame'
  el.dataset.dragOverlay = '1'
  el.setAttribute('aria-hidden', 'true')

  const makeLayer = (cls: string) => {
    const layer = document.createElement('div')
    layer.className = cls
    const top = document.createElement('div')
    top.className = 'drag-drop-piece drag-drop-top'
    const mid = document.createElement('div')
    mid.className = 'drag-drop-piece drag-drop-mid'
    const bot = document.createElement('div')
    bot.className = 'drag-drop-piece drag-drop-bot'
    layer.append(top, mid, bot)
    el.appendChild(layer)
    return { top, mid, bot }
  }

  const fill = makeLayer('drag-drop-fill')
  const border = makeLayer('drag-drop-border')
  return {
    el,
    tops: [fill.top, border.top],
    mids: [fill.mid, border.mid],
    bots: [fill.bot, border.bot]
  }
}

function computeDropFrameMidBaseHeight(restHeight: number): number {
  return Math.max(DROP_FRAME_MID_BASE_PX, Math.round(restHeight - DROP_FRAME_CAP_INSET_PX * 2))
}

function writeFramePieces(pieces: FramePieces, topY: number, bottomY: number, midBaseH: number): void {
  const visualH = Math.max(0, bottomY - topY)
  const botY = Math.max(topY, bottomY - DROP_FRAME_CAP_PX)
  const midH = Math.max(0, visualH - DROP_FRAME_CAP_INSET_PX * 2)
  const midScale = midBaseH > 0 ? midH / midBaseH : 0
  const topTf = `translate3d(0, ${topY}px, 0)`
  const midTf = `translate3d(0, ${topY + DROP_FRAME_CAP_INSET_PX}px, 0) scaleY(${midScale})`
  const botTf = `translate3d(0, ${botY}px, 0)`
  pieces.tops[0].style.transform = topTf
  pieces.tops[1].style.transform = topTf
  pieces.mids[0].style.transform = midTf
  pieces.mids[1].style.transform = midTf
  pieces.bots[0].style.transform = botTf
  pieces.bots[1].style.transform = botTf
}

function isMotionOff(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.motion === 'off'
}

export class TreeDragDisplacer {
  private scroller: HTMLElement | null = null
  private shiftValues = new Map<HTMLElement, number>()
  private railValues = new Map<HTMLElement, { y: number; sy: number }>()
  private frame: FramePieces | null = null
  private frameKey: string | null = null
  private frameTone: string | null = null
  private frameKind: string | null = null
  private frameLeft: number | null = null
  private frameWidth: number | null = null
  private frameMidBaseH: number | null = null
  private frameTop: number | null = null
  private frameBottom: number | null = null

  apply(snapshot: DragTreeSnapshot, plan: DisplacementPlan): ComputedDisplacement {
    if (this.scroller && this.scroller !== snapshot.scroller) {
      this.clearImmediate()
    }
    this.scroller = snapshot.scroller

    const computed = computeTreeDisplacement(snapshot, plan)

    // 1. Update node transforms (only write when value changes; keep data-drag-shifting while active
    //    so rows returning to 0 animate smoothly mid-drag).
    for (const [el, prevY] of this.shiftValues) {
      if (!computed.nodeShifts.has(el) && prevY !== 0) {
        el.style.transform = ''
        this.shiftValues.set(el, 0)
      }
    }
    for (const [el, nextY] of computed.nodeShifts) {
      const prevY = this.shiftValues.get(el)
      if (prevY === undefined) {
        el.dataset.dragShifting = '1'
      }
      if (prevY === undefined || Math.abs(prevY - nextY) > SHIFT_EPSILON) {
        el.style.transform = nextY === 0 ? '' : `translate3d(0, ${nextY}px, 0)`
        this.shiftValues.set(el, nextY)
      }
    }

    // 2. Update split open .folder-chats vertical guide rails.
    for (const [chatsEl, prev] of this.railValues) {
      if (!computed.railUpdates.has(chatsEl)) {
        if (Math.abs(prev.y) > SHIFT_EPSILON || Math.abs(prev.sy - 1) > RAIL_EPSILON) {
          chatsEl.style.setProperty('--folder-rail-y', '0px')
          chatsEl.style.setProperty('--folder-rail-sy', '1')
          this.railValues.set(chatsEl, { y: 0, sy: 1 })
        }
      }
    }
    for (const [chatsEl, next] of computed.railUpdates) {
      const prev = this.railValues.get(chatsEl)
      if (prev === undefined) {
        chatsEl.dataset.railActive = '1'
      }
      if (
        prev === undefined ||
        Math.abs(prev.y - next.y) > SHIFT_EPSILON ||
        Math.abs(prev.sy - next.sy) > RAIL_EPSILON
      ) {
        chatsEl.style.setProperty('--folder-rail-y', `${next.y}px`)
        chatsEl.style.setProperty('--folder-rail-sy', `${next.sy}`)
        this.railValues.set(chatsEl, { y: next.y, sy: next.sy })
      }
    }

    // 3. Update dynamic 3-piece compositor orange drop-frame.
    this.applyFrame(snapshot.scroller, computed.frameRect)

    return computed
  }

  private applyFrame(scroller: HTMLElement, rect: ComputedDisplacement['frameRect']): void {
    if (!rect) {
      this.removeFrame()
      return
    }

    const motionOff = isMotionOff()
    let pieces = this.frame
    if (!pieces || pieces.el.parentElement !== scroller) {
      this.removeFrame()
      pieces = createDropFrameEl()
      scroller.appendChild(pieces.el)
      scroller.dataset.dropFrame = '1'
      this.frame = pieces
      this.frameKey = null
      this.frameTone = null
      this.frameKind = null
      this.frameLeft = null
      this.frameWidth = null
      this.frameMidBaseH = null
      this.frameTop = null
      this.frameBottom = null
    }

    if (this.frameTone !== rect.tone) {
      pieces.el.dataset.tone = rect.tone
      this.frameTone = rect.tone
    }
    if (this.frameKind !== rect.kind) {
      pieces.el.dataset.kind = rect.kind
      this.frameKind = rect.kind
    }
    if (this.frameLeft !== rect.left) {
      pieces.el.style.left = `${rect.left}px`
      this.frameLeft = rect.left
    }
    if (this.frameWidth !== rect.width) {
      pieces.el.style.width = `${rect.width}px`
      this.frameWidth = rect.width
    }

    const targetChanged = this.frameKey !== rect.key
    if (targetChanged) {
      this.frameKey = rect.key
      delete pieces.el.dataset.frameAnimate
      const midBaseH = computeDropFrameMidBaseHeight(rect.restHeight)
      if (this.frameMidBaseH !== midBaseH) {
        pieces.mids[0].style.height = `${midBaseH}px`
        pieces.mids[1].style.height = `${midBaseH}px`
        this.frameMidBaseH = midBaseH
      }
      if (motionOff) {
        writeFramePieces(pieces, rect.top, rect.bottom, midBaseH)
      } else {
        // Snap frame to target's rest height at visualTop, flush once, then animate to visualBottom
        // in lockstep with the pushed-apart rows.
        writeFramePieces(pieces, rect.top, rect.top + rect.restHeight, midBaseH)
        void pieces.el.offsetHeight
        pieces.el.dataset.frameAnimate = '1'
        writeFramePieces(pieces, rect.top, rect.bottom, midBaseH)
      }
      this.frameTop = rect.top
      this.frameBottom = rect.bottom
      return
    }

    if (motionOff) {
      delete pieces.el.dataset.frameAnimate
    } else if (pieces.el.dataset.frameAnimate !== '1') {
      pieces.el.dataset.frameAnimate = '1'
    }

    const midBaseH = this.frameMidBaseH ?? computeDropFrameMidBaseHeight(rect.restHeight)
    if (
      this.frameTop === null ||
      this.frameBottom === null ||
      Math.abs(this.frameTop - rect.top) > SHIFT_EPSILON ||
      Math.abs(this.frameBottom - rect.bottom) > SHIFT_EPSILON
    ) {
      writeFramePieces(pieces, rect.top, rect.bottom, midBaseH)
      this.frameTop = rect.top
      this.frameBottom = rect.bottom
    }
  }

  private removeFrame(): void {
    if (this.frame) {
      this.frame.el.remove()
      this.frame = null
    }
    if (this.scroller) {
      delete this.scroller.dataset.dropFrame
    }
    this.frameKey = null
    this.frameTone = null
    this.frameKind = null
    this.frameLeft = null
    this.frameWidth = null
    this.frameMidBaseH = null
    this.frameTop = null
    this.frameBottom = null
  }

  /** Strip transition-enabling attributes BEFORE clearing inline transforms and rail CSS variables
   *  so zero reverse-snap transition plays on drop/cancel. */
  clearImmediate(): void {
    for (const el of this.shiftValues.keys()) {
      delete el.dataset.dragShifting
    }
    for (const chatsEl of this.railValues.keys()) {
      delete chatsEl.dataset.railActive
    }
    for (const el of this.shiftValues.keys()) {
      el.style.transform = ''
    }
    for (const chatsEl of this.railValues.keys()) {
      chatsEl.style.removeProperty('--folder-rail-y')
      chatsEl.style.removeProperty('--folder-rail-sy')
    }
    this.shiftValues.clear()
    this.railValues.clear()
    this.removeFrame()
  }

  destroy(): void {
    this.clearImmediate()
    this.scroller = null
  }
}

// ── Frozen-snapshot chat drag drop-zones & merge resolver ─────

interface RawChatZone {
  kind: ChatDropZoneKind
  minY: number
  maxY: number
  folderId?: string
  projectId?: string
  sectionGroup?: string
  index?: number
  isNoOp: boolean
  isCollapsedTarget?: boolean
  cutLeafIdx?: number
  emptyReplaceH?: number
  plan: DisplacementPlan
}

function sameChatDropZoneKey(a: RawChatZone, b: RawChatZone): boolean {
  return (
    a.kind === b.kind &&
    (a.folderId ?? '') === (b.folderId ?? '') &&
    (a.projectId ?? '') === (b.projectId ?? '') &&
    (a.sectionGroup ?? '') === (b.sectionGroup ?? '') &&
    (a.index ?? -1) === (b.index ?? -1) &&
    Boolean(a.isCollapsedTarget) === Boolean(b.isCollapsedTarget)
  )
}

function folderAncestorChain(node: TreeNode): TreeNode[] {
  const chain: TreeNode[] = []
  let cur: TreeNode | null = node
  while (cur) {
    if (cur.kind === 'folder-block') chain.push(cur)
    cur = cur.parent
  }
  return chain
}

export function findChatNode(tree: DragTreeSnapshot, source: ChatDragSource): TreeNode | null {
  if (source.kind === 'project' && source.projectId) {
    return (
      tree.projectChatsByKey.get(`${source.projectId}:${source.chatId}`) ??
      tree.chatsById.get(source.chatId) ??
      null
    )
  }
  if (source.kind === 'folder' && source.folderId) {
    const folderNode = tree.foldersById.get(source.folderId)
    const direct = folderNode?.chatsNode?.children.find(c => c.kind === 'chat' && c.id === source.chatId)
    if (direct) return direct
  }
  if (source.kind === 'pinned' && tree.pinList) {
    const pinned = tree.pinList.children.find(c => c.kind === 'chat' && c.id === source.chatId)
    if (pinned) return pinned
  }
  if (source.kind === 'section' && source.sectionGroup) {
    const sec = tree.sectionsByGroup.get(source.sectionGroup)
    const row = sec?.children.find(c => c.kind === 'chat' && c.id === source.chatId)
    if (row) return row
  }
  return tree.chatsById.get(source.chatId) ?? null
}

export function buildChatDragSnapshot(tree: DragTreeSnapshot, source: ChatDragSource): ChatDragSnapshot {
  const draggedNode = findChatNode(tree, source)
  const step =
    typeof source.step === 'number' && source.step > 0
      ? source.step
      : draggedNode
        ? computeIntraListStep(draggedNode, draggedNode.parent)
        : 0
  const draggedLeaves = draggedNode
    ? { leafStart: draggedNode.leafStart, leafEnd: draggedNode.leafEnd }
    : null
  const vacate = draggedNode && step > 0 ? { leafStart: draggedNode.leafStart, leafEnd: draggedNode.leafEnd, delta: step } : null

  const makeNoOpPlan = (): DisplacementPlan => ({
    draggedLeaves,
    vacate: null,
    insert: null,
    highlight: null
  })

  const makeVacateOnlyPlan = (): DisplacementPlan => ({
    draggedLeaves,
    vacate,
    insert: null,
    highlight: null
  })

  const rawZones: RawChatZone[] = []

  const emitPinZones = (pinList: TreeNode): void => {
    const allPinChats = pinList.children.filter(c => c.kind === 'chat')
    const sourcePinIdx = source.kind === 'pinned' ? allPinChats.findIndex(c => c.id === source.chatId) : -1
    const otherPinChats = allPinChats.filter(c => (draggedNode ? c !== draggedNode : c.id !== source.chatId))
    const pinStart = tree.pinnedTitle ? Math.min(tree.pinnedTitle.top, pinList.top) : pinList.top
    const pinEnd = pinList.bottom
    const highlight: HighlightTarget | null =
      source.kind === 'pinned'
        ? null
        : { key: 'pinned', kind: 'pinned', tone: 'hot', node: pinList }

    if (otherPinChats.length === 0) {
      const isNoOp = source.kind === 'pinned'
      const emptyReplaceH = !isNoOp && pinList.emptyNode ? pinList.emptyNode.height : 0
      const cutLeafIdx = pinList.emptyNode ? pinList.emptyNode.leafEnd : pinList.leafEnd
      rawZones.push({
        kind: 'pin',
        minY: pinStart,
        maxY: pinEnd,
        index: 0,
        isNoOp,
        cutLeafIdx,
        emptyReplaceH,
        plan: isNoOp
          ? makeNoOpPlan()
          : {
              draggedLeaves,
              vacate,
              insert: step > 0 ? { cutLeafIdx, delta: step, emptyReplaceH, targetContainerChain: [pinList] } : null,
              highlight
            }
      })
    } else {
      for (let i = 0; i <= otherPinChats.length; i++) {
        const minY = i === 0 ? pinStart : (otherPinChats[i - 1].top + otherPinChats[i - 1].bottom) / 2
        const maxY =
          i === otherPinChats.length
            ? pinEnd
            : (otherPinChats[i].top + otherPinChats[i].bottom) / 2
        const isNoOp = source.kind === 'pinned' && i === sourcePinIdx
        const cutLeafIdx = i < otherPinChats.length ? otherPinChats[i].leafStart : pinList.leafEnd
        rawZones.push({
          kind: 'pin',
          minY,
          maxY,
          index: i,
          isNoOp,
          cutLeafIdx,
          plan: isNoOp
            ? makeNoOpPlan()
            : {
                draggedLeaves,
                vacate,
                insert: step > 0 ? { cutLeafIdx, delta: step, targetContainerChain: [pinList] } : null,
                highlight
              }
        })
      }
    }
  }

  const emitFolderZones = (folderNode: TreeNode): void => {
    const folderId = folderNode.folderId || folderNode.id || ''
    if (!folderId) return
    const folderProjectId = folderNode.projectId || undefined
    const isOwnFolder = source.kind === 'folder' && source.folderId === folderId
    const highlight: HighlightTarget | null = isOwnFolder
      ? null
      : { key: `folder:${folderId}`, kind: 'folder', tone: 'hot', node: folderNode }
    const chain = folderAncestorChain(folderNode)

    // Collapsed folder: whole block is a single drop target (spring-expand eligible; no internal gap yet).
    // Keep vacate null when source lies above the collapsed folder so the target header never flees upward under the pointer.
    if (folderNode.collapsed || !folderNode.chatsNode) {
      const vacateAbove = Boolean(vacate && vacate.leafEnd <= folderNode.leafStart)
      rawZones.push({
        kind: 'folder',
        folderId,
        projectId: folderProjectId,
        index: 0,
        minY: folderNode.top,
        maxY: folderNode.bottom,
        isNoOp: isOwnFolder,
        isCollapsedTarget: true,
        plan: isOwnFolder
          ? makeNoOpPlan()
          : {
              draggedLeaves,
              vacate: vacateAbove ? null : vacate,
              insert: null,
              highlight
            }
      })
      return
    }

    const chatsNode = folderNode.chatsNode
    const allDirectChats = chatsNode.children.filter(c => c.kind === 'chat')
    const sourceDirectIdx = isOwnFolder ? allDirectChats.findIndex(c => c.id === source.chatId) : -1
    const otherDirectChats = allDirectChats.filter(c => (draggedNode ? c !== draggedNode : !isOwnFolder || c.id !== source.chatId))
    const subBlocks = (folderNode.subfoldersNode?.children ?? []).filter(c => c.kind === 'folder-block')
    const headerTop = folderNode.headerTop ?? folderNode.top
    const headerBottom = folderNode.headerBottom ?? folderNode.top

    // Open empty folder (no subfolders and no other direct chats)
    if (subBlocks.length === 0 && otherDirectChats.length === 0) {
      const isNoOp = isOwnFolder
      const emptyReplaceH = !isNoOp && folderNode.emptyNode ? folderNode.emptyNode.height : 0
      const cutLeafIdx = folderNode.emptyNode ? folderNode.emptyNode.leafEnd : folderNode.leafEnd
      rawZones.push({
        kind: 'folder',
        folderId,
        projectId: folderProjectId,
        index: 0,
        minY: folderNode.top,
        maxY: folderNode.bottom,
        isNoOp,
        cutLeafIdx,
        emptyReplaceH,
        plan: isNoOp
          ? makeNoOpPlan()
          : {
              draggedLeaves,
              vacate,
              insert: step > 0 ? { cutLeafIdx, delta: step, emptyReplaceH, targetContainerChain: chain } : null,
              highlight
            }
      })
      return
    }

    // Helper for index 0 (used on header and above first direct chat)
    const firstSlotCut = otherDirectChats.length > 0 ? otherDirectChats[0].leafStart : folderNode.leafEnd
    const firstSlotIsNoOp = isOwnFolder && (otherDirectChats.length === 0 || sourceDirectIdx === 0)
    const firstSlotPlan: DisplacementPlan = firstSlotIsNoOp
      ? makeNoOpPlan()
      : {
          draggedLeaves,
          vacate,
          insert: step > 0 ? { cutLeafIdx: firstSlotCut, delta: step, targetContainerChain: chain } : null,
          highlight
        }

    // Folder header targets direct chat index 0 of this folder.
    rawZones.push({
      kind: 'folder',
      folderId,
      projectId: folderProjectId,
      index: 0,
      minY: headerTop,
      maxY: headerBottom,
      isNoOp: firstSlotIsNoOp,
      cutLeafIdx: firstSlotCut,
      plan: firstSlotPlan
    })

    // Subfolders inside .folder-subfolders
    for (const sub of subBlocks) {
      emitFolderZones(sub)
    }

    // Direct chats (or trailing edge of subfolders-only open folder)
    const directAreaTop =
      subBlocks.length > 0
        ? folderNode.subfoldersNode!.bottom
        : headerBottom
    if (otherDirectChats.length === 0) {
      if (folderNode.bottom > directAreaTop) {
        rawZones.push({
          kind: 'folder',
          folderId,
          projectId: folderProjectId,
          index: 0,
          minY: directAreaTop,
          maxY: folderNode.bottom,
          isNoOp: firstSlotIsNoOp,
          cutLeafIdx: firstSlotCut,
          plan: firstSlotPlan
        })
      }
    } else {
      for (let i = 0; i <= otherDirectChats.length; i++) {
        const minY =
          i === 0
            ? directAreaTop
            : (otherDirectChats[i - 1].top + otherDirectChats[i - 1].bottom) / 2
        const maxY =
          i === otherDirectChats.length
            ? folderNode.bottom
            : (otherDirectChats[i].top + otherDirectChats[i].bottom) / 2
        const isNoOp = isOwnFolder && i === sourceDirectIdx
        const cutLeafIdx =
          i < otherDirectChats.length ? otherDirectChats[i].leafStart : folderNode.leafEnd
        rawZones.push({
          kind: 'folder',
          folderId,
          projectId: folderProjectId,
          index: i,
          minY,
          maxY,
          isNoOp,
          cutLeafIdx,
          plan: isNoOp
            ? makeNoOpPlan()
            : {
                draggedLeaves,
                vacate,
                insert: step > 0 ? { cutLeafIdx, delta: step, targetContainerChain: chain } : null,
                highlight
              }
        })
      }
    }
  }

  const emitProjectZones = (projectNode: TreeNode): void => {
    const projectId = projectNode.projectId || projectNode.id || ''
    if (!projectId) return
    const isOwnProject = source.kind === 'project' && source.projectId === projectId
    const highlight: HighlightTarget | null = isOwnProject
      ? null
      : { key: `project:${projectId}`, kind: 'project', tone: 'hot', node: projectNode }

    // Collapsed project: whole block is a single drop target (spring-expand eligible; no internal gap yet).
    if (projectNode.collapsed || !projectNode.bodyNode) {
      const vacateAbove = Boolean(vacate && vacate.leafEnd <= projectNode.leafStart)
      rawZones.push({
        kind: 'project',
        projectId,
        index: 0,
        minY: projectNode.top,
        maxY: projectNode.bottom,
        isNoOp: isOwnProject,
        isCollapsedTarget: true,
        plan: isOwnProject
          ? makeNoOpPlan()
          : {
              draggedLeaves,
              vacate: vacateAbove ? null : vacate,
              insert: null,
              highlight
            }
      })
      return
    }

    const bodyNode = projectNode.bodyNode
    const allDirectChats = bodyNode.children.filter(c => c.kind === 'chat')
    const sourceDirectIdx = isOwnProject ? allDirectChats.findIndex(c => c.id === source.chatId) : -1
    const otherDirectChats = allDirectChats.filter(c =>
      isOwnProject ? (draggedNode ? c !== draggedNode : c.id !== source.chatId) : true
    )
    const folderBlocks = (projectNode.foldersGroupNode?.children ?? []).filter(c => c.kind === 'folder-block')
    const headerTop = projectNode.headerTop ?? projectNode.top
    const headerBottom = projectNode.headerBottom ?? projectNode.top
    const projectChain = [bodyNode]

    // Open empty project (no folders and no other direct chats)
    if (folderBlocks.length === 0 && otherDirectChats.length === 0) {
      const isNoOp = isOwnProject
      const emptyReplaceH = !isNoOp && projectNode.emptyNode ? projectNode.emptyNode.height : 0
      const cutLeafIdx = projectNode.emptyNode ? projectNode.emptyNode.leafEnd : bodyNode.leafEnd
      rawZones.push({
        kind: 'project',
        projectId,
        index: 0,
        minY: projectNode.top,
        maxY: projectNode.bottom,
        isNoOp,
        cutLeafIdx,
        emptyReplaceH,
        plan: isNoOp
          ? makeNoOpPlan()
          : {
              draggedLeaves,
              vacate,
              insert: step > 0 ? { cutLeafIdx, delta: step, emptyReplaceH, targetContainerChain: projectChain } : null,
              highlight
            }
      })
      return
    }

    const firstSlotCut = otherDirectChats.length > 0 ? otherDirectChats[0].leafStart : bodyNode.leafEnd
    const firstSlotIsNoOp = isOwnProject && (otherDirectChats.length === 0 || sourceDirectIdx === 0)
    const firstSlotPlan: DisplacementPlan = firstSlotIsNoOp
      ? makeNoOpPlan()
      : {
          draggedLeaves,
          vacate,
          insert: step > 0 ? { cutLeafIdx: firstSlotCut, delta: step, targetContainerChain: projectChain } : null,
          highlight
        }

    // Project header targets direct chat index 0 of this project.
    rawZones.push({
      kind: 'project',
      projectId,
      index: 0,
      minY: headerTop,
      maxY: headerBottom,
      isNoOp: firstSlotIsNoOp,
      cutLeafIdx: firstSlotCut,
      plan: firstSlotPlan
    })

    // Folders inside the project emit normal folder zones (with projectId set).
    for (const fb of folderBlocks) {
      emitFolderZones(fb)
    }

    const directAreaTop = projectNode.foldersGroupNode ? projectNode.foldersGroupNode.bottom : headerBottom
    if (otherDirectChats.length === 0) {
      if (projectNode.bottom > directAreaTop) {
        rawZones.push({
          kind: 'project',
          projectId,
          index: 0,
          minY: directAreaTop,
          maxY: projectNode.bottom,
          isNoOp: firstSlotIsNoOp,
          cutLeafIdx: firstSlotCut,
          plan: firstSlotPlan
        })
      }
    } else {
      for (let i = 0; i <= otherDirectChats.length; i++) {
        const minY =
          i === 0
            ? directAreaTop
            : (otherDirectChats[i - 1].top + otherDirectChats[i - 1].bottom) / 2
        const maxY =
          i === otherDirectChats.length
            ? projectNode.bottom
            : (otherDirectChats[i].top + otherDirectChats[i].bottom) / 2
        const isNoOp = isOwnProject && i === sourceDirectIdx
        const cutLeafIdx = i < otherDirectChats.length ? otherDirectChats[i].leafStart : bodyNode.leafEnd
        rawZones.push({
          kind: 'project',
          projectId,
          index: i,
          minY,
          maxY,
          isNoOp,
          cutLeafIdx,
          plan: isNoOp
            ? makeNoOpPlan()
            : {
                draggedLeaves,
                vacate,
                insert: step > 0 ? { cutLeafIdx, delta: step, targetContainerChain: projectChain } : null,
                highlight
              }
        })
      }
    }
  }

  const emitSectionZones = (group: string, secNode: TreeNode): void => {
    const secTop = secNode.parent?.kind === 'section-wrap' ? secNode.parent.top : secNode.top
    const secBottom = secNode.bottom
    if (source.kind === 'section' && source.sectionGroup === group) {
      const allSecChats = secNode.children.filter(c => c.kind === 'chat')
      const sourceSecIdx = allSecChats.findIndex(c => c.id === source.chatId)
      const otherSecChats = allSecChats.filter(c => (draggedNode ? c !== draggedNode : c.id !== source.chatId))
      if (otherSecChats.length === 0) {
        rawZones.push({
          kind: 'section',
          sectionGroup: group,
          index: 0,
          minY: secTop,
          maxY: secBottom,
          isNoOp: true,
          cutLeafIdx: secNode.leafEnd,
          plan: makeNoOpPlan()
        })
      } else {
        for (let i = 0; i <= otherSecChats.length; i++) {
          const minY =
            i === 0
              ? secTop
              : (otherSecChats[i - 1].top + otherSecChats[i - 1].bottom) / 2
          const maxY =
            i === otherSecChats.length
              ? secBottom
              : (otherSecChats[i].top + otherSecChats[i].bottom) / 2
          const isNoOp = i === sourceSecIdx
          const cutLeafIdx =
            i < otherSecChats.length ? otherSecChats[i].leafStart : secNode.leafEnd
          rawZones.push({
            kind: 'section',
            sectionGroup: group,
            index: i,
            minY,
            maxY,
            isNoOp,
            cutLeafIdx,
            plan: isNoOp
              ? makeNoOpPlan()
              : {
                  draggedLeaves,
                  vacate,
                  insert: step > 0 ? { cutLeafIdx, delta: step, targetContainerChain: [secNode] } : null,
                  highlight: null
                }
          })
        }
      }
    } else if (source.kind === 'pinned') {
      rawZones.push({
        kind: 'unpin',
        minY: secTop,
        maxY: secBottom,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    } else if (source.kind === 'folder') {
      rawZones.push({
        kind: 'unfolder',
        minY: secTop,
        maxY: secBottom,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    } else if (source.kind === 'project') {
      rawZones.push({
        kind: 'unproject',
        minY: secTop,
        maxY: secBottom,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    } else {
      rawZones.push({
        kind: 'none',
        sectionGroup: group,
        minY: secTop,
        maxY: secBottom,
        isNoOp: true,
        plan: makeNoOpPlan()
      })
    }
  }

  // Walk root children in DOM order so rawZones are always strictly top-to-bottom regardless of section ordering.
  let hasDateSectionZones = false
  for (const child of tree.root.children) {
    if (child.kind === 'projects-section') {
      for (const secChild of child.children) {
        if (secChild.kind === 'projects-list') {
          for (const pc of secChild.children) {
            if (pc.kind === 'project-block') emitProjectZones(pc)
          }
        }
      }
    } else if (child.kind === 'pin-list') {
      emitPinZones(child)
    } else if (child.kind === 'folders-group' && child === tree.rootFoldersGroup) {
      // If dragging out of a root folder and nothing interactive sits above it, dragging clearly above yields unfolder.
      if (source.kind === 'folder' && !source.projectId && !tree.pinList && tree.projectBlocksById.size === 0) {
        rawZones.push({
          kind: 'unfolder',
          minY: -Infinity,
          maxY: child.top - OUTSIDE_EXIT_PAD_PX,
          isNoOp: false,
          plan: makeVacateOnlyPlan()
        })
      }
      for (const fgChild of child.children) {
        if (fgChild.kind === 'folder-block') emitFolderZones(fgChild)
      }
    } else if (child.kind === 'section-wrap') {
      const secList = child.children.find(c => c.kind === 'section-list')
      if (secList) {
        hasDateSectionZones = true
        emitSectionZones(secList.sectionGroup || child.sectionGroup || '', secList)
      }
    } else if (child.kind === 'section-list') {
      hasDateSectionZones = true
      emitSectionZones(child.sectionGroup || '', child)
    }
  }

  // Trailing unpin / unfolder / unproject zone when no date sections exist below Projects / Pinned / Folders.
  if (!hasDateSectionZones) {
    let lowestBottom = -Infinity
    if (tree.pinList) lowestBottom = Math.max(lowestBottom, tree.pinList.bottom)
    if (tree.rootFoldersGroup) lowestBottom = Math.max(lowestBottom, tree.rootFoldersGroup.bottom)
    for (const pb of tree.projectBlocksById.values()) lowestBottom = Math.max(lowestBottom, pb.bottom)

    if (source.kind === 'pinned' && tree.pinList) {
      const exitY = Math.max(
        tree.pinList.bottom + UNPIN_EXIT_PAD_PX,
        tree.rootFoldersGroup ? tree.rootFoldersGroup.bottom + OUTSIDE_EXIT_PAD_PX : -Infinity
      )
      rawZones.push({
        kind: 'unpin',
        minY: exitY,
        maxY: Infinity,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    } else if (source.kind === 'folder' && Number.isFinite(lowestBottom)) {
      rawZones.push({
        kind: 'unfolder',
        minY: lowestBottom + OUTSIDE_EXIT_PAD_PX,
        maxY: Infinity,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    } else if (source.kind === 'project' && Number.isFinite(lowestBottom)) {
      rawZones.push({
        kind: 'unproject',
        minY: lowestBottom + OUTSIDE_EXIT_PAD_PX,
        maxY: Infinity,
        isNoOp: false,
        plan: makeVacateOnlyPlan()
      })
    }
  }

  // Merge consecutive identical zones (e.g. open folder header + top half of first direct chat
  // when there are no subfolders, or consecutive unpin/unfolder sections).
  const merged: RawChatZone[] = []
  for (const z of rawZones) {
    const prev = merged[merged.length - 1]
    if (prev && sameChatDropZoneKey(prev, z)) {
      prev.maxY = Math.max(prev.maxY, z.maxY)
    } else {
      merged.push({ ...z })
    }
  }

  // Convert into a contiguous, strictly monotonic partition covering (-Infinity, Infinity).
  const zones: ChatDropZone[] = []
  if (merged.length === 0) {
    zones.push({
      kind: 'none',
      minY: -Infinity,
      maxY: Infinity,
      isNoOp: true,
      plan: makeNoOpPlan()
    })
  } else {
    const boundaries: number[] = []
    for (let i = 0; i < merged.length - 1; i++) {
      const a = merged[i]
      const b = merged[i + 1]
      let mid = (a.maxY + b.minY) / 2
      if (!Number.isFinite(mid)) {
        mid = Number.isFinite(a.maxY) ? a.maxY : Number.isFinite(b.minY) ? b.minY : 0
      }
      boundaries.push(mid)
    }

    for (let i = 0; i < merged.length; i++) {
      const minY = i === 0 ? -Infinity : boundaries[i - 1]
      const maxY = i === merged.length - 1 ? Infinity : boundaries[i]
      if (maxY <= minY) {
        // Degenerate overlapping geometry: skip zero/negative-width slice and stitch previous edge.
        continue
      }
      const prevOut = zones[zones.length - 1]
      const stitchedMin = prevOut ? prevOut.maxY : -Infinity
      if (maxY <= stitchedMin) continue
      zones.push({
        ...merged[i],
        minY: stitchedMin,
        maxY
      })
    }
    if (zones.length === 0) {
      zones.push({
        ...merged[0],
        minY: -Infinity,
        maxY: Infinity
      })
    } else {
      zones[0].minY = -Infinity
      zones[zones.length - 1].maxY = Infinity
    }
  }

  // Frozen chat-row merge rects [top + 0.2*h, bottom - 0.2*h] for hold-to-create-folder.
  // Any dragged chat can merge onto any other non-pinned chat (date section, folder/subfolder, or project).
  const mergeTargets: ChatMergeRect[] = []
  for (const leaf of tree.leaves) {
    if (
      leaf.kind !== 'chat' ||
      !leaf.id ||
      leaf.id === source.chatId ||
      leaf.height <= 0 ||
      leaf.parent?.kind === 'pin-list'
    ) {
      continue
    }
    if (!leaf.isDateRow && !leaf.folderId && !leaf.projectId) {
      continue
    }
    const pad = leaf.height * 0.2
    mergeTargets.push({
      id: leaf.id,
      ...(leaf.folderId ? { folderId: leaf.folderId } : {}),
      ...(leaf.projectId ? { projectId: leaf.projectId } : {}),
      leafIndex: leaf.leafStart,
      minY: leaf.top + pad,
      maxY: leaf.bottom - pad,
      centerY: (leaf.top + leaf.bottom) / 2
    })
  }

  return {
    source,
    draggedNode,
    step,
    zones,
    mergeTargets
  }
}

export function resolveChatDropZone(
  py: number,
  snap: ChatDragSnapshot,
  prev: ChatDropZone | null
): ChatDropZone {
  const zones = snap.zones
  let raw = zones[zones.length - 1]
  for (let i = 0; i < zones.length; i++) {
    if (py < zones[i].maxY) {
      raw = zones[i]
      break
    }
  }
  if (!prev) return raw
  if (sameChatDropZoneKey(raw, prev)) return raw
  if (py >= prev.minY - CHAT_DRAG_HYSTERESIS_PX && py <= prev.maxY + CHAT_DRAG_HYSTERESIS_PX) {
    return prev
  }
  return raw
}

export function findChatMergeTarget(
  py: number,
  snap: ChatDragSnapshot,
  vacateShift?: { leafEnd: number; delta: number } | null
): ChatMergeRect | null {
  let best: ChatMergeRect | null = null
  let bestDist = Infinity
  for (const target of snap.mergeTargets) {
    const shift = vacateShift && target.leafIndex >= vacateShift.leafEnd ? -vacateShift.delta : 0
    const minY = target.minY + shift
    const maxY = target.maxY + shift
    if (py >= minY && py <= maxY) {
      const dist = Math.abs(py - (target.centerY + shift))
      if (dist < bestDist) {
        bestDist = dist
        best = target
      }
    }
  }
  return best
}

// ── Folder insert displacement resolver ───────────────────────

export function resolveFolderInsertDisplacement(
  tree: DragTreeSnapshot,
  draggedFolderId: string,
  draggedFolderStep: number,
  intent:
    | { kind: 'insert'; projectId?: string; parentId?: string; index: number }
    | { kind: 'project'; projectId: string; collapsed?: boolean }
    | null,
  projectId?: string
): DisplacementPlan {
  const draggedNode = tree.foldersById.get(draggedFolderId) ?? null
  const draggedLeaves = draggedNode
    ? { leafStart: draggedNode.leafStart, leafEnd: draggedNode.leafEnd }
    : null
  const step =
    draggedFolderStep > 0
      ? draggedFolderStep
      : draggedNode
        ? computeIntraListStep(draggedNode, draggedNode.parent)
        : 0

  if (!intent || step <= 0) {
    return { draggedLeaves, vacate: null, insert: null, highlight: null }
  }

  const vacate = draggedLeaves ? { leafStart: draggedLeaves.leafStart, leafEnd: draggedLeaves.leafEnd, delta: step } : null

  // Direct project target (collapsed project block, or expanded project header / empty project body)
  if (intent.kind === 'project') {
    const projectBlock = tree.projectBlocksById.get(intent.projectId) ?? null
    if (!projectBlock) {
      return { draggedLeaves, vacate: null, insert: null, highlight: null }
    }
    const highlight: HighlightTarget = {
      key: `project:${intent.projectId}`,
      kind: 'project',
      tone: 'hot',
      node: projectBlock
    }
    if (projectBlock.collapsed || !projectBlock.bodyNode) {
      const vacateAbove = Boolean(vacate && vacate.leafEnd <= projectBlock.leafStart)
      return { draggedLeaves, vacate: vacateAbove ? null : vacate, insert: null, highlight }
    }
    const groupNode = projectBlock.foldersGroupNode ?? tree.projectFoldersGroups.get(intent.projectId) ?? null
    if (groupNode) {
      const siblings = groupNode.children.filter(
        c => c.kind === 'folder-block' && c.folderId !== draggedFolderId
      )
      const cutLeafIdx = siblings.length > 0 ? siblings[0].leafStart : groupNode.leafEnd
      return {
        draggedLeaves,
        vacate,
        insert: {
          cutLeafIdx,
          delta: step,
          targetContainerChain: [groupNode]
        },
        highlight
      }
    }
    const bodyNode = projectBlock.bodyNode
    const emptyReplaceH = projectBlock.emptyNode ? projectBlock.emptyNode.height : 0
    const cutLeafIdx = projectBlock.emptyNode ? projectBlock.emptyNode.leafEnd : bodyNode.leafStart
    return {
      draggedLeaves,
      vacate,
      insert: {
        cutLeafIdx,
        delta: step,
        emptyReplaceH,
        targetContainerChain: [bodyNode]
      },
      highlight
    }
  }

  const normProject = 'projectId' in intent ? intent.projectId || undefined : projectId || undefined

  if (intent.parentId) {
    const parentNode = tree.foldersById.get(intent.parentId) ?? null
    if (
      !parentNode ||
      (parentNode.projectId || undefined) !== normProject ||
      (draggedNode && draggedNode.leafStart <= parentNode.leafStart && parentNode.leafEnd <= draggedNode.leafEnd)
    ) {
      return { draggedLeaves, vacate: null, insert: null, highlight: null }
    }
    const highlight: HighlightTarget = {
      key: `folder:${parentNode.folderId || intent.parentId}`,
      kind: 'folder',
      tone: 'hot',
      node: parentNode
    }
    if (parentNode.collapsed || !parentNode.chatsNode) {
      return { draggedLeaves, vacate, insert: null, highlight }
    }

    const siblings = (parentNode.subfoldersNode?.children ?? []).filter(
      c => c.kind === 'folder-block' && c.folderId !== draggedFolderId
    )
    const idx = Math.max(0, Math.min(intent.index, siblings.length))
    let cutLeafIdx: number
    let emptyReplaceH = 0

    if (siblings.length === 0) {
      if (parentNode.emptyNode) {
        cutLeafIdx = parentNode.emptyNode.leafEnd
        emptyReplaceH = parentNode.emptyNode.height
      } else {
        // Insert at top of .folder-chats (above direct chats) when parent has direct chats and 0 other subfolders.
        const hasDirectChats = parentNode.chatsNode.children.some(c => c.kind === 'chat')
        cutLeafIdx = hasDirectChats ? parentNode.chatsNode.leafStart : parentNode.leafEnd
      }
    } else if (idx < siblings.length) {
      cutLeafIdx = siblings[idx].leafStart
    } else {
      cutLeafIdx = siblings[siblings.length - 1].leafEnd
    }

    return {
      draggedLeaves,
      vacate,
      insert: {
        cutLeafIdx,
        delta: step,
        emptyReplaceH,
        targetContainerChain: folderAncestorChain(parentNode)
      },
      highlight
    }
  }

  // Top-level folder insert (scoped by projectId; supports open project without .folders-group yet)
  const projectBlock = normProject ? tree.projectBlocksById.get(normProject) ?? null : null
  const isCrossProject = Boolean(normProject && projectBlock && (draggedNode?.projectId || undefined) !== normProject)
  const projectHighlight: HighlightTarget | null = isCrossProject && projectBlock
    ? { key: `project:${normProject}`, kind: 'project', tone: 'hot', node: projectBlock }
    : null
  const groupNode = normProject ? tree.projectFoldersGroups.get(normProject) ?? null : tree.rootFoldersGroup
  if (!groupNode) {
    if (normProject && projectBlock && !projectBlock.collapsed && projectBlock.bodyNode) {
      const bodyNode = projectBlock.bodyNode
      const emptyReplaceH = projectBlock.emptyNode ? projectBlock.emptyNode.height : 0
      const cutLeafIdx = projectBlock.emptyNode ? projectBlock.emptyNode.leafEnd : bodyNode.leafStart
      return {
        draggedLeaves,
        vacate,
        insert: {
          cutLeafIdx,
          delta: step,
          emptyReplaceH,
          targetContainerChain: [bodyNode]
        },
        highlight: projectHighlight
      }
    }
    // Root drop when root has no folders-group yet (e.g. moving the last folder out of a project to root)
    if (!normProject && draggedNode?.projectId) {
      return { draggedLeaves, vacate, insert: null, highlight: null }
    }
    return { draggedLeaves, vacate: null, insert: null, highlight: null }
  }
  const siblings = groupNode.children.filter(
    c => c.kind === 'folder-block' && c.folderId !== draggedFolderId
  )
  const idx = Math.max(0, Math.min(intent.index, siblings.length))
  const cutLeafIdx =
    siblings.length === 0
      ? groupNode.leafEnd
      : idx < siblings.length
        ? siblings[idx].leafStart
        : siblings[siblings.length - 1].leafEnd

  return {
    draggedLeaves,
    vacate,
    insert: {
      cutLeafIdx,
      delta: step,
      targetContainerChain: [groupNode]
    },
    highlight: projectHighlight
  }
}
