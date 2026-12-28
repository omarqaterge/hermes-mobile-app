// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { RowLine, formatMessageCount, resolveFolderDropIntent, resolveMessageCount, type FolderDragCandidate } from './components/SessionList'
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

describe('resolveFolderDropIntent', () => {
  const mixedCandidates: FolderDragCandidate[] = [
    { id: 'f1', projectId: undefined, parentId: undefined, siblingIndex: 0, depth: 0, blockTop: 100, blockBottom: 140 },
    { id: 'f2', projectId: undefined, parentId: undefined, siblingIndex: 1, depth: 0, blockTop: 146, blockBottom: 280 },
    { id: 'f2a', projectId: undefined, parentId: 'f2', siblingIndex: 0, depth: 1, blockTop: 190, blockBottom: 226 },
    { id: 'f3', projectId: undefined, parentId: undefined, siblingIndex: 2, depth: 0, blockTop: 286, blockBottom: 400 },
    { id: 'p1f1', projectId: 'p1', parentId: undefined, siblingIndex: 0, depth: 0, blockTop: 40, blockBottom: 80 }
  ]

  it('splits same-level siblings cleanly by vertical midpoint and never emits nest intent', () => {
    // Root siblings after excluding dragged f4 (original index 3):
    // f1 mid=120, f2 mid=213, f3 mid=343
    const beforeF1 = resolveFolderDropIntent(115, mixedCandidates, undefined, undefined, 3, null)
    expect(beforeF1.intent).toEqual({ kind: 'insert', parentId: undefined, index: 0, lineY: 100, depth: 0 })

    const betweenF1F2 = resolveFolderDropIntent(160, mixedCandidates, undefined, undefined, 3, null)
    expect(betweenF1F2.intent).toEqual({ kind: 'insert', parentId: undefined, index: 1, lineY: 143, depth: 0 })

    const betweenF2F3 = resolveFolderDropIntent(220, mixedCandidates, undefined, undefined, 3, null)
    expect(betweenF2F3.intent).toEqual({ kind: 'insert', parentId: undefined, index: 2, lineY: 283, depth: 0 })

    // Below f3 midpoint for original index 3 is a no-op
    expect(resolveFolderDropIntent(360, mixedCandidates, undefined, undefined, 3, null).intent).toBeNull()
    // Below f3 midpoint for original index 0 inserts after f3
    const afterF3 = resolveFolderDropIntent(360, mixedCandidates, undefined, undefined, 0, null)
    expect(afterF3.intent).toEqual({ kind: 'insert', parentId: undefined, index: 3, lineY: 400, depth: 0 })
  })

  it('applies a 4px hysteresis deadband around sibling midpoints', () => {
    // f2 midpoint is 213: start below it (index 2)
    const belowMid = resolveFolderDropIntent(220, mixedCandidates, undefined, undefined, 3, null)
    expect(belowMid.intent).toEqual({ kind: 'insert', parentId: undefined, index: 2, lineY: 283, depth: 0 })
    // Crossing midpoint 213 upward by only 3px (to 210) holds index 2
    const held = resolveFolderDropIntent(210, mixedCandidates, undefined, undefined, 3, belowMid)
    expect(held.intent).toEqual({ kind: 'insert', parentId: undefined, index: 2, lineY: 283, depth: 0 })
    // Crossing beyond 4px (to 208) switches to index 1
    const switched = resolveFolderDropIntent(208, mixedCandidates, undefined, undefined, 3, held)
    expect(switched.intent).toEqual({ kind: 'insert', parentId: undefined, index: 1, lineY: 143, depth: 0 })
    // Jittering +-1px back toward 209..217 stays locked on index 1
    const jittered = resolveFolderDropIntent(215, mixedCandidates, undefined, undefined, 3, switched)
    expect(jittered.intent).toEqual({ kind: 'insert', parentId: undefined, index: 1, lineY: 143, depth: 0 })
  })

  it('clamps nested subfolder drag inside its parent sibling list and filters cross-project/no-op slots', () => {
    // Dragging f2b (originally index 1 under f2) well above parent f2 header still clamps to f2 index 0 depth 1
    const farAboveParent = resolveFolderDropIntent(20, mixedCandidates, undefined, 'f2', 1, null)
    expect(farAboveParent.intent).toEqual({ kind: 'insert', parentId: 'f2', index: 0, lineY: 190, depth: 1 })

    // Below f2a midpoint (208) resolves to index 1 under f2, which is a no-op for original index 1
    const sameSlot = resolveFolderDropIntent(360, mixedCandidates, undefined, 'f2', 1, null)
    expect(sameSlot.intent).toBeNull()

    // Dragging f2a (index 0) below sibling f2b inserts at index 1 under f2
    const nestedSiblings: FolderDragCandidate[] = [
      { id: 'f2b', projectId: undefined, parentId: 'f2', siblingIndex: 0, depth: 1, blockTop: 230, blockBottom: 270 }
    ]
    const afterF2b = resolveFolderDropIntent(400, nestedSiblings, undefined, 'f2', 0, null)
    expect(afterF2b.intent).toEqual({ kind: 'insert', parentId: 'f2', index: 1, lineY: 270, depth: 1 })

    // Strictly scopes by projectId: dragging a p1 folder only sees p1 siblings, never root folders
    const projOnly = resolveFolderDropIntent(350, mixedCandidates, 'p1', undefined, 1, null)
    expect(projOnly.intent).toBeNull()
    const projBefore = resolveFolderDropIntent(50, mixedCandidates, 'p1', undefined, 1, null)
    expect(projBefore.intent).toEqual({ kind: 'insert', parentId: undefined, index: 0, lineY: 40, depth: 0 })

    // Empty compatible sibling set returns null
    expect(resolveFolderDropIntent(100, [], undefined, undefined, 0, null).intent).toBeNull()
  })
})
