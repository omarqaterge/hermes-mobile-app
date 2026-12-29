// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import {
  FOLDER_DRAG_HYSTERESIS_PX,
  FOLDER_NEST_ANCHOR_RADIUS_PX,
  FOLDER_NEST_CHARGE_MS,
  FOLDER_NEST_EXIT_HYSTERESIS_PX,
  FOLDER_NEST_READY_MS,
  FOLDER_SPRING_EXPAND_MS,
  RowLine,
  buildFolderDragSnapshot,
  createFolderNestDwellState,
  evaluateFolderNestDwell,
  formatMessageCount,
  hasValidFolderDestination,
  resolveFolderDropIntent,
  resolveMessageCount,
  type MeasuredFolderNode,
  type MeasuredProjectNode
} from './components/SessionList'
import { applyLang } from './i18n'

function row(overrides: Partial<SessionListRow> = {}): SessionListRow {
  return {
    id: 's-test',
    title: 'Test chat',
    started_at: Math.floor((Date.now() - 2 * 86400_000) / 1000),
    message_count: 14,
    source: 'mobile',
    ...overrides
  }
}

describe('session row message count helpers', () => {
  beforeEach(() => {
    localStorage.clear()
    applyLang('en')
  })

  afterEach(() => {
    localStorage.clear()
    applyLang('en')
  })

  it('resolves listed and live message counts cleanly', () => {
    expect(resolveMessageCount(undefined)).toBeUndefined()
    expect(resolveMessageCount(null)).toBeUndefined()
    expect(resolveMessageCount(-1)).toBeUndefined()
    expect(resolveMessageCount(Number.NaN)).toBeUndefined()
    expect(resolveMessageCount(0)).toBe(0)
    expect(resolveMessageCount(1)).toBe(1)
    expect(resolveMessageCount(14)).toBe(14)
    // Active chat raises count live when newly sent/received messages outpace session.list
    expect(resolveMessageCount(2, 4)).toBe(4)
    // Never drops below listed count (e.g. when backend count includes tool messages)
    expect(resolveMessageCount(10, 4)).toBe(10)
    // Falls back to live count if listed count was absent
    expect(resolveMessageCount(undefined, 2)).toBe(2)
  })

  it('formats singular, plural, zero, and missing counts across locales', () => {
    expect(formatMessageCount(undefined)).toBe('')
    expect(formatMessageCount(null)).toBe('')
    expect(formatMessageCount(-3)).toBe('')
    expect(formatMessageCount(0)).toBe('0 msgs')
    expect(formatMessageCount(1)).toBe('1 msg')
    expect(formatMessageCount(2)).toBe('2 msgs')
    expect(formatMessageCount(14)).toBe('14 msgs')

    applyLang('ar')
    expect(formatMessageCount(1)).toBe('1 رسالة')
    expect(formatMessageCount(14)).toBe('14 رسالة')

    applyLang('es')
    expect(formatMessageCount(1)).toBe('1 msg')
    expect(formatMessageCount(5)).toBe('5 msgs')

    applyLang('fr')
    expect(formatMessageCount(1)).toBe('1 msg')
    expect(formatMessageCount(5)).toBe('5 msgs')

    applyLang('de')
    expect(formatMessageCount(1)).toBe('1 Nachr.')
    expect(formatMessageCount(5)).toBe('5 Nachr.')

    applyLang('zh')
    expect(formatMessageCount(1)).toBe('1 条消息')
    expect(formatMessageCount(5)).toBe('5 条消息')
  })
})

describe('RowLine', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    applyLang('en')
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    localStorage.clear()
    applyLang('en')
  })

  it('shows the message count right next to the relative time', () => {
    act(() => root.render(createElement(RowLine, { s: row({ message_count: 14 }), state: '' })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 d · 14 msgs')
  })

  it('uses singular for 1 message and shows 0 msgs for an empty saved chat', () => {
    act(() => root.render(createElement(RowLine, { s: row({ message_count: 1 }), state: '' })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 d · 1 msg')

    act(() => root.render(createElement(RowLine, { s: row({ message_count: 0 }), state: '' })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 d · 0 msgs')
  })

  it('omits the message count cleanly when unavailable', () => {
    act(() => root.render(createElement(RowLine, { s: row({ message_count: undefined }), state: '' })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 d')
  })

  it('places message count before state word, sub-agents, and source while keeping state aria-hidden', () => {
    act(() => root.render(createElement(RowLine, { s: row({ message_count: 7, source: 'telegram' }), state: 'Working', agents: 2 })))
    const sub = host.querySelector('.session-sub')
    expect(sub?.textContent).toBe('2 d · 7 msgs · Working · 2 sub-agents · telegram')
    expect(sub?.querySelector('.session-state')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('reflects live active-chat message count increases immediately', () => {
    act(() => root.render(createElement(RowLine, { s: row({ message_count: 2 }), state: '', liveMsgs: 4 })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 d · 4 msgs')
  })

  it('localizes age and message count in Arabic RTL', () => {
    applyLang('ar')
    act(() => root.render(createElement(RowLine, { s: row({ message_count: 14 }), state: '' })))
    expect(host.querySelector('.session-sub')?.textContent).toBe('2 ي · 14 رسالة')
  })
})

function mNode(overrides: Partial<MeasuredFolderNode> & { id: string; blockTop: number; blockBottom: number }): MeasuredFolderNode {
  const headerTop = overrides.headerTop ?? overrides.blockTop
  const headerBottom = overrides.headerBottom ?? Math.min(overrides.blockBottom, headerTop + 40)
  return {
    depth: 0,
    collapsed: true,
    hasChildrenOrChats: true,
    headerTop,
    headerBottom,
    children: [],
    ...overrides
  }
}

describe('folder drag snapshot & resolveFolderDropIntent', () => {
  it('exports the exact spec constants', () => {
    expect(FOLDER_DRAG_HYSTERESIS_PX).toBe(4)
    expect(FOLDER_NEST_ANCHOR_RADIUS_PX).toBe(6)
    expect(FOLDER_NEST_CHARGE_MS).toBe(120)
    expect(FOLDER_NEST_READY_MS).toBe(320)
    expect(FOLDER_NEST_EXIT_HYSTERESIS_PX).toBe(4)
    expect(FOLDER_SPRING_EXPAND_MS).toBe(650)
  })

  it('builds a contiguous, non-overlapping full-tree slot partition and suppresses no-op while preserving hysteresis', () => {
    const tree: MeasuredFolderNode[] = [
      mNode({ id: 'f1', blockTop: 100, blockBottom: 140 }),
      mNode({ id: 'f2', blockTop: 146, blockBottom: 186 }),
      mNode({ id: 'f3', blockTop: 192, blockBottom: 232 }),
      mNode({ id: 'f4', blockTop: 238, blockBottom: 278 })
    ]
    // Dragging f4 (original index 3) leaves f1 (mid 120), f2 (mid 166), f3 (mid 212)
    const snap = buildFolderDragSnapshot(tree, 'f4')
    expect(snap.draggedParentId).toBeUndefined()
    expect(snap.draggedOriginalSiblingIndex).toBe(3)
    expect(snap.slots).toHaveLength(4)
    expect(snap.slots[0].minY).toBe(-Infinity)
    expect(snap.slots[snap.slots.length - 1].maxY).toBe(Infinity)
    for (let i = 0; i < snap.slots.length; i++) {
      expect(snap.slots[i].minY).toBeLessThan(snap.slots[i].maxY)
      if (i > 0) expect(snap.slots[i].minY).toBe(snap.slots[i - 1].maxY)
    }

    expect(resolveFolderDropIntent(110, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 0,
      lineY: 100,
      depth: 0
    })
    expect(resolveFolderDropIntent(140, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 1,
      lineY: 143,
      depth: 0
    })
    expect(resolveFolderDropIntent(180, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 2,
      lineY: 189,
      depth: 0
    })
    // Original slot (index 3) is suppressed as null while preserving its [212, Infinity] zone
    const noOpZone = resolveFolderDropIntent(250, snap, null)
    expect(noOpZone.intent).toBeNull()
    expect(noOpZone.minY).toBe(212)
    expect(noOpZone.maxY).toBe(Infinity)
    // Crossing upward by only 3px (to 209) stays inside the 4px hysteresis deadband of the no-op zone
    expect(resolveFolderDropIntent(209, snap, noOpZone).intent).toBeNull()
    // Crossing beyond 4px (to 207) switches to index 2
    expect(resolveFolderDropIntent(207, snap, noOpZone).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 2,
      lineY: 189,
      depth: 0
    })
  })

  it('targets open folder chat-area and empty bodies cleanly without dead-zoning or snapping to root', () => {
    // Open folder f1 with direct chats only (0 subfolders) + open folder f2 with 1 subfolder and direct chats below
    const tree: MeasuredFolderNode[] = [
      mNode({
        id: 'f1',
        collapsed: false,
        blockTop: 100,
        headerTop: 100,
        headerBottom: 140,
        chatsTop: 140,
        chatsBottom: 240,
        blockBottom: 240,
        children: []
      }),
      mNode({
        id: 'f2',
        collapsed: false,
        blockTop: 246,
        headerTop: 246,
        headerBottom: 286,
        chatsTop: 286,
        subfoldersBottom: 326,
        chatsBottom: 420,
        blockBottom: 420,
        children: [
          mNode({
            id: 'f2a',
            parentId: 'f2',
            depth: 1,
            collapsed: true,
            blockTop: 288,
            headerTop: 288,
            headerBottom: 324,
            blockBottom: 324
          })
        ]
      }),
      mNode({ id: 'dragged', blockTop: 426, blockBottom: 466 })
    ]
    const snap = buildFolderDragSnapshot(tree, 'dragged')

    // Scrubbing over f1's direct chats (y=190) targets inside f1 at index 0, anchored at chatsTop (140)
    expect(resolveFolderDropIntent(190, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: 'f1',
      index: 0,
      lineY: 140,
      depth: 1
    })
    // Bottom exit strip of f1 (y=235, below 240 - 12 = 228) steps out cleanly to root between f1 and f2
    expect(resolveFolderDropIntent(235, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 1,
      lineY: 243,
      depth: 0
    })
    // Scrubbing over f2's direct chats below f2a (y=370) targets inside f2 at index 1, anchored at subfoldersBottom (326)
    expect(resolveFolderDropIntent(370, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: 'f2',
      index: 1,
      lineY: 326,
      depth: 1
    })
    // Bottom exit strip of f2 (y=415) steps out to root index 2 (which is dragged's own original index -> no-op)
    expect(resolveFolderDropIntent(415, snap, null).intent).toBeNull()
  })

  it('produces a monotonic nested exit ladder (>= 8px per slot) for multi-level open folders with no direct chats', () => {
    // 3 nested open folders (depth 0 -> 1 -> 2) with tightly stacked DOM bottom borders (only 4px apart)
    const tree: MeasuredFolderNode[] = [
      mNode({
        id: 'rootA',
        depth: 0,
        collapsed: false,
        blockTop: 100,
        headerTop: 100,
        headerBottom: 140,
        chatsTop: 140,
        subfoldersBottom: 256,
        blockBottom: 260,
        children: [
          mNode({
            id: 'midA',
            parentId: 'rootA',
            depth: 1,
            collapsed: false,
            blockTop: 142,
            headerTop: 142,
            headerBottom: 178,
            chatsTop: 178,
            subfoldersBottom: 252,
            blockBottom: 256,
            children: [
              mNode({
                id: 'leafA',
                parentId: 'midA',
                depth: 2,
                collapsed: true,
                blockTop: 180,
                headerTop: 180,
                headerBottom: 216,
                blockBottom: 216
              }),
              mNode({
                id: 'leafB',
                parentId: 'midA',
                depth: 2,
                collapsed: true,
                blockTop: 218,
                headerTop: 218,
                headerBottom: 250,
                blockBottom: 250
              })
            ]
          })
        ]
      }),
      mNode({ id: 'rootB', depth: 0, collapsed: true, blockTop: 266, headerTop: 266, headerBottom: 306, blockBottom: 306 }),
      mNode({ id: 'dragged', depth: 0, collapsed: true, blockTop: 312, headerTop: 312, headerBottom: 352, blockBottom: 352 })
    ]
    const snap = buildFolderDragSnapshot(tree, 'dragged')

    // Verify all slots are contiguous, strictly monotonic, and finite slots have >= 8px width
    for (let i = 0; i < snap.slots.length; i++) {
      const s = snap.slots[i]
      expect(s.minY).toBeLessThan(s.maxY)
      if (i > 0) expect(s.minY).toBe(snap.slots[i - 1].maxY)
      if (Number.isFinite(s.minY) && Number.isFinite(s.maxY)) {
        expect(s.maxY - s.minY).toBeGreaterThanOrEqual(8)
      }
    }

    // Locate the 3 exit ladder slots stepping out depth 2 -> depth 1 -> depth 0
    const exitDepth2 = snap.slots.find(s => s.parentId === 'midA' && s.index === 2 && s.depth === 2)!
    const exitDepth1 = snap.slots.find(s => s.parentId === 'rootA' && s.index === 1 && s.depth === 1)!
    const exitDepth0 = snap.slots.find(s => s.parentId === undefined && s.index === 1 && s.depth === 0)!
    expect(exitDepth2).toBeDefined()
    expect(exitDepth1).toBeDefined()
    expect(exitDepth0).toBeDefined()
    expect(exitDepth2.maxY).toBe(exitDepth1.minY)
    expect(exitDepth1.maxY).toBe(exitDepth0.minY)

    // Scrubbing downward across the ladder visits depth 2 -> depth 1 -> depth 0 in order
    const mid2 = (exitDepth2.minY + exitDepth2.maxY) / 2
    const mid1 = (exitDepth1.minY + exitDepth1.maxY) / 2
    const mid0 = (exitDepth0.minY + exitDepth0.maxY) / 2
    expect(resolveFolderDropIntent(mid2, snap, null).intent).toMatchObject({ kind: 'insert', parentId: 'midA', index: 2, depth: 2 })
    expect(resolveFolderDropIntent(mid1, snap, null).intent).toMatchObject({ kind: 'insert', parentId: 'rootA', index: 1, depth: 1 })
    expect(resolveFolderDropIntent(mid0, snap, null).intent).toMatchObject({ kind: 'insert', parentId: undefined, index: 1, depth: 0 })
  })

  it('supports cross-level moves, unnesting, and lone subfolder drag eligibility', () => {
    // Lone subfolder inside a single open root folder must be draggable to unnest above or below parent
    const loneSubTree: MeasuredFolderNode[] = [
      mNode({
        id: 'parent',
        depth: 0,
        collapsed: false,
        blockTop: 100,
        headerTop: 100,
        headerBottom: 140,
        chatsTop: 140,
        blockBottom: 200,
        children: [
          mNode({ id: 'onlyChild', parentId: 'parent', depth: 1, collapsed: true, blockTop: 144, blockBottom: 184 })
        ]
      })
    ]
    const loneSubSnap = buildFolderDragSnapshot(loneSubTree, 'onlyChild')
    expect(hasValidFolderDestination(loneSubSnap)).toBe(true)
    expect(loneSubSnap.nestTargets).toHaveLength(0) // cannot nest into its own direct parent
    // Above parent headerMid -> unnest to root index 0
    expect(resolveFolderDropIntent(110, loneSubSnap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 0,
      lineY: 100,
      depth: 0
    })
    // Inside parent -> no-op (original slot)
    expect(resolveFolderDropIntent(160, loneSubSnap, null).intent).toBeNull()
    // Below parent exit strip -> unnest to root index 1
    expect(resolveFolderDropIntent(210, loneSubSnap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 1,
      lineY: 200,
      depth: 0
    })

    // Truly lone root folder has no valid destinations
    const loneRootSnap = buildFolderDragSnapshot([mNode({ id: 'solo', blockTop: 100, blockBottom: 140 })], 'solo')
    expect(hasValidFolderDestination(loneRootSnap)).toBe(false)
    expect(resolveFolderDropIntent(120, loneRootSnap, null).intent).toBeNull()

    // Newly created second root folder can drag freely
    const twoRootSnap = buildFolderDragSnapshot(
      [mNode({ id: 'f1', blockTop: 100, blockBottom: 140 }), mNode({ id: 'f2', blockTop: 146, blockBottom: 186 })],
      'f2'
    )
    expect(hasValidFolderDestination(twoRootSnap)).toBe(true)
    expect(twoRootSnap.nestTargets.map(t => t.id)).toEqual(['f1'])
  })

  it('enforces 4px hysteresis deadband around slot boundaries', () => {
    const tree: MeasuredFolderNode[] = [
      mNode({ id: 'f1', blockTop: 100, blockBottom: 140 }),
      mNode({ id: 'f2', blockTop: 146, blockBottom: 186 }),
      mNode({ id: 'f3', blockTop: 192, blockBottom: 232 }),
      mNode({ id: 'f4', blockTop: 238, blockBottom: 278 })
    ]
    const snap = buildFolderDragSnapshot(tree, 'f4')
    // f2 midpoint is 166
    const belowMid = resolveFolderDropIntent(175, snap, null)
    expect(belowMid.intent).toEqual({ kind: 'insert', parentId: undefined, index: 2, lineY: 189, depth: 0 })
    // Crossing 166 upward by 3px (163) holds index 2
    const held = resolveFolderDropIntent(163, snap, belowMid)
    expect(held.intent).toEqual({ kind: 'insert', parentId: undefined, index: 2, lineY: 189, depth: 0 })
    // Crossing beyond 4px (161) switches to index 1
    const switched = resolveFolderDropIntent(161, snap, held)
    expect(switched.intent).toEqual({ kind: 'insert', parentId: undefined, index: 1, lineY: 143, depth: 0 })
    // Jittering back by +3px past boundary (169) stays locked on index 1
    const jittered = resolveFolderDropIntent(169, snap, switched)
    expect(jittered.intent).toEqual({ kind: 'insert', parentId: undefined, index: 1, lineY: 143, depth: 0 })
  })

  it('strictly excludes dragged folder descendants and enforces projectId scope', () => {
    const mixedTree: MeasuredFolderNode[] = [
      mNode({
        id: 'dragged',
        depth: 0,
        collapsed: false,
        blockTop: 100,
        headerTop: 100,
        headerBottom: 140,
        blockBottom: 220,
        children: [
          mNode({
            id: 'child1',
            parentId: 'dragged',
            depth: 1,
            collapsed: false,
            blockTop: 144,
            blockBottom: 216,
            children: [mNode({ id: 'grandchild1', parentId: 'child1', depth: 2, blockTop: 182, blockBottom: 214 })]
          })
        ]
      }),
      mNode({ id: 'sibling', depth: 0, blockTop: 226, blockBottom: 266 }),
      mNode({ id: 'p1f1', projectId: 'p1', depth: 0, blockTop: 300, blockBottom: 340 }),
      mNode({ id: 'p1f2', projectId: 'p1', depth: 0, blockTop: 346, blockBottom: 386 })
    ]

    const rootSnap = buildFolderDragSnapshot(mixedTree, 'dragged', undefined)
    expect(rootSnap.nestTargets.map(t => t.id)).toEqual(['sibling'])
    expect(rootSnap.slots.every(s => s.parentId !== 'dragged' && s.parentId !== 'child1' && s.parentId !== 'grandchild1')).toBe(true)
    expect(rootSnap.nestTargets.every(t => t.id !== 'p1f1' && t.id !== 'p1f2')).toBe(true)

    const projSnap = buildFolderDragSnapshot(mixedTree, 'p1f2', 'p1')
    expect(projSnap.nestTargets.map(t => t.id)).toEqual(['p1f1'])
    expect(resolveFolderDropIntent(310, projSnap, null).intent).toEqual({
      kind: 'insert',
      projectId: 'p1',
      parentId: undefined,
      index: 0,
      lineY: 300,
      depth: 0
    })
  })

  it('resolves cross-project folder intents across collapsed projects, open projects, and root fallback', () => {
    const p1f1 = mNode({ id: 'p1f1', projectId: 'p1', depth: 0, blockTop: 142, headerTop: 142, headerBottom: 182, blockBottom: 182 })
    const projects: MeasuredProjectNode[] = [
      {
        id: 'p1',
        collapsed: false,
        hasFoldersOrChats: true,
        blockTop: 100,
        blockBottom: 210,
        headerTop: 100,
        headerBottom: 138,
        bodyTop: 140,
        bodyBottom: 210,
        folders: [p1f1]
      },
      {
        id: 'p2',
        collapsed: true,
        hasFoldersOrChats: false,
        blockTop: 216,
        blockBottom: 256,
        headerTop: 216,
        headerBottom: 256,
        folders: []
      }
    ]
    const rootFolders: MeasuredFolderNode[] = [
      mNode({ id: 'rf1', depth: 0, blockTop: 300, headerTop: 300, headerBottom: 340, blockBottom: 340 })
    ]

    // Root folder dragged across projects: open p1 header -> kind=project, p1 body -> insert in p1, collapsed p2 -> kind=project(collapsed)
    const rootToProjSnap = buildFolderDragSnapshot(rootFolders, 'rf1', undefined, undefined, undefined, projects, { minY: 256, lineY: 280 })
    expect(hasValidFolderDestination(rootToProjSnap)).toBe(true)
    expect(resolveFolderDropIntent(120, rootToProjSnap, null).intent).toEqual({
      kind: 'project',
      projectId: 'p1',
      collapsed: false
    })
    expect(resolveFolderDropIntent(145, rootToProjSnap, null).intent).toEqual({
      kind: 'insert',
      projectId: 'p1',
      parentId: undefined,
      index: 0,
      lineY: 142,
      depth: 0
    })
    expect(resolveFolderDropIntent(236, rootToProjSnap, null).intent).toEqual({
      kind: 'project',
      projectId: 'p2',
      collapsed: true
    })

    // Project folder dragged out to root when root has no other folders -> rootDropArea fallback slot
    const projToRootSnap = buildFolderDragSnapshot([], 'p1f1', 'p1', undefined, undefined, projects, { minY: 256, lineY: 280 })
    expect(hasValidFolderDestination(projToRootSnap)).toBe(true)
    // Dropping onto p1's own header is a no-op
    expect(resolveFolderDropIntent(120, projToRootSnap, null).intent).toBeNull()
    // Dropping onto collapsed p2 targets p2
    expect(resolveFolderDropIntent(236, projToRootSnap, null).intent).toEqual({
      kind: 'project',
      projectId: 'p2',
      collapsed: true
    })
    // Dropping below projects into rootDropArea moves folder back to root
    expect(resolveFolderDropIntent(300, projToRootSnap, null).intent).toEqual({
      kind: 'insert',
      projectId: undefined,
      parentId: undefined,
      index: 0,
      lineY: 280,
      depth: 0
    })
  })

  it('handles dwell-to-nest charging, ready, exit hysteresis, jitter tolerance, scrub reset, and spring-expand', () => {
    const tree: MeasuredFolderNode[] = [
      mNode({ id: 'f1', collapsed: true, hasChildrenOrChats: true, blockTop: 100, headerTop: 100, headerBottom: 140, blockBottom: 140 }),
      mNode({ id: 'f2', collapsed: true, hasChildrenOrChats: false, blockTop: 146, headerTop: 146, headerBottom: 186, blockBottom: 186 }),
      mNode({ id: 'dragged', collapsed: true, blockTop: 192, headerTop: 192, headerBottom: 232, blockBottom: 232 })
    ]
    const snap = buildFolderDragSnapshot(tree, 'dragged')
    const f1Target = snap.nestTargets.find(t => t.id === 'f1')!
    // headerH = 40 -> pad = min(8, 40 * 0.22 = 8.8) = 8 -> dwell band [108, 132]
    expect(f1Target.dwellMinY).toBe(108)
    expect(f1Target.dwellMaxY).toBe(132)

    const expanded = new Set<string>()
    let dwell = createFolderNestDwellState()

    // Top 22% of header (y=104) is an immediate edge-scrub zone: no dwell starts
    let res = evaluateFolderNestDwell(dwell, 50, 104, 0, snap, expanded)
    expect(res.dwell.targetId).toBeNull()
    dwell = res.dwell

    // Enter inner dwell band of f1 at t=100
    res = evaluateFolderNestDwell(dwell, 50, 120, 100, snap, expanded)
    expect(res.dwell.targetId).toBe('f1')
    expect(res.dwell.phase).toBe('')
    expect(res.anchorChanged).toBe(true)
    dwell = res.dwell

    // Jitter within 6px (dx=3, dy=4 => dist=5 <= 6) keeps anchor & timers running
    res = evaluateFolderNestDwell(dwell, 53, 124, 180, snap, expanded)
    expect(res.anchorChanged).toBe(false)
    expect(res.dwell.anchorAt).toBe(100)
    expect(res.dwell.phase).toBe('')
    dwell = res.dwell

    // At t=220 (120ms elapsed) -> charging; resolveFolderDropIntent emits nest charging
    res = evaluateFolderNestDwell(dwell, 53, 124, 220, snap, expanded)
    expect(res.dwell.phase).toBe('charging')
    dwell = res.dwell
    const chargingZone = resolveFolderDropIntent(124, snap, null, { targetFolderId: 'f1', phase: 'charging' })
    expect(chargingZone.intent).toEqual({ kind: 'nest', targetFolderId: 'f1', phase: 'charging', depth: 0 })
    // Underlying insert fallback at same py remains available for early release / drop line
    expect(resolveFolderDropIntent(124, snap, null).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 1,
      lineY: 143,
      depth: 0
    })

    // Scrubbing > 6px (dy from anchor 120 -> 128, dist=8 > 6) while charging resets anchor and reverts to scrub insert
    res = evaluateFolderNestDwell(dwell, 50, 128, 260, snap, expanded)
    expect(res.anchorChanged).toBe(true)
    expect(res.dwell.phase).toBe('')
    expect(res.dwell.anchorAt).toBe(260)
    dwell = res.dwell

    // Hold stationary from t=260 -> t=580 (320ms elapsed) -> ready
    res = evaluateFolderNestDwell(dwell, 51, 128, 580, snap, expanded)
    expect(res.dwell.phase).toBe('ready')
    expect(res.becameReady).toBe(true)
    expect(res.shouldSpringExpandId).toBeNull()
    dwell = res.dwell
    expect(resolveFolderDropIntent(128, snap, null, { targetFolderId: 'f1', phase: 'ready' }).intent).toEqual({
      kind: 'nest',
      targetFolderId: 'f1',
      phase: 'ready',
      depth: 0
    })

    // Exit hysteresis around full header [100 - 4, 140 + 4] = [96, 144]:
    // At y=144 (still inside +4px exit hysteresis) stays locked in ready!
    const stillReady = evaluateFolderNestDwell(dwell, 51, 144, 600, snap, expanded)
    expect(stillReady.dwell.phase).toBe('ready')
    expect(stillReady.dwell.targetId).toBe('f1')
    expect(resolveFolderDropIntent(144, snap, null, { targetFolderId: 'f1', phase: 'ready' }).intent).toEqual({
      kind: 'nest',
      targetFolderId: 'f1',
      phase: 'ready',
      depth: 0
    })
    // At y=145 (beyond +4px hysteresis) unlocks immediately into scrub insert
    const exitedReady = evaluateFolderNestDwell(dwell, 51, 145, 610, snap, expanded)
    expect(exitedReady.dwell.phase).toBe('')
    expect(resolveFolderDropIntent(145, snap, null, { targetFolderId: 'f1', phase: 'ready' }).intent).toEqual({
      kind: 'insert',
      parentId: undefined,
      index: 1,
      lineY: 143,
      depth: 0
    })

    // Stationary for 650ms total (t=260 + 650 = 910) on collapsed f1 with children/chats triggers spring-expand once
    res = evaluateFolderNestDwell(dwell, 51, 128, 910, snap, expanded)
    expect(res.shouldSpringExpandId).toBe('f1')
    expect(res.dwell.phase).toBe('ready')
    expanded.add('f1')
    dwell = res.dwell
    // Subsequent tick does not re-trigger spring-expand (monotonic)
    const afterSpring = evaluateFolderNestDwell(dwell, 51, 128, 1200, snap, expanded)
    expect(afterSpring.shouldSpringExpandId).toBeNull()
    expect(afterSpring.dwell.phase).toBe('ready')

    // Collapsed empty target (f2, hasChildrenOrChats=false) reaches ready at 320ms but never spring-expands at 650ms
    let d2 = createFolderNestDwellState()
    d2 = evaluateFolderNestDwell(d2, 50, 166, 0, snap, expanded).dwell
    const f2At700 = evaluateFolderNestDwell(d2, 50, 166, 700, snap, expanded)
    expect(f2At700.dwell.phase).toBe('ready')
    expect(f2At700.shouldSpringExpandId).toBeNull()
  })
})
