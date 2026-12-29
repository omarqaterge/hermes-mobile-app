// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canPlayDropFx,
  DropFxController,
  TACTILE_CANCEL_FLY_MS,
  TACTILE_CANCEL_SETTLE_MS,
  TACTILE_FALLBACK_FADE_MS,
  TACTILE_FLY_MS,
  TACTILE_LAND_SETTLE_MS,
  TACTILE_POCKET_CLOSE_MS,
  TACTILE_POCKET_COUNT_MS,
  TACTILE_POCKET_FLY_MS,
  TACTILE_POCKET_HOLD_MS,
  TACTILE_POCKET_OPEN_MS
} from './dragdropfx'

interface MockAnimRecord {
  el: HTMLElement
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  cancelled: boolean
  resolve: () => void
  cancel: ReturnType<typeof vi.fn<() => void>>
}

function mockRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect
}

function setRect(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () => mockRect(left, top, width, height)
}

function installMockAnimate() {
  const records: MockAnimRecord[] = []
  const originalAnimate = HTMLElement.prototype.animate
  const originalGetAnimations = HTMLElement.prototype.getAnimations
  const byEl = new Map<HTMLElement, Animation[]>()

  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    let resolveFn!: () => void
    const finished = new Promise<Animation>(resolve => {
      resolveFn = () => resolve(anim)
    })
    const rec: MockAnimRecord = {
      el: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === 'number' ? { duration: options } : (options ?? {}),
      cancelled: false,
      resolve: () => resolveFn(),
      cancel: vi.fn()
    }
    const anim = {
      finished,
      cancel: () => {
        rec.cancelled = true
        rec.cancel()
        resolveFn()
      }
    } as unknown as Animation
    records.push(rec)
    const list = byEl.get(this) ?? []
    list.push(anim)
    byEl.set(this, list)
    return anim
  }

  HTMLElement.prototype.getAnimations = function (this: HTMLElement): Animation[] {
    return [...(byEl.get(this) ?? [])]
  }

  return {
    records,
    resolveAllPending: () => {
      for (const r of records) r.resolve()
    },
    restore: () => {
      HTMLElement.prototype.animate = originalAnimate
      HTMLElement.prototype.getAnimations = originalGetAnimations
    }
  }
}

function makeChatRow(id: string, top: number): { item: HTMLDivElement; row: HTMLDivElement } {
  const item = document.createElement('div')
  item.className = 'drag-item'
  item.dataset.id = id
  item.dataset.chatId = id
  const row = document.createElement('div')
  row.className = 'session-row'
  row.textContent = `Chat ${id}`
  item.appendChild(row)
  setRect(item, 12, top, 280, 48)
  setRect(row, 12, top, 280, 48)
  return { item, row }
}

function makeFolderBlock(id: string, top: number, open: boolean, count = 2) {
  const block = document.createElement('div')
  block.className = open ? 'folder-block open' : 'folder-block'
  block.dataset.id = id
  block.dataset.folderId = id
  const row = document.createElement('div')
  row.className = 'folder-row'
  const icon = document.createElement('span')
  icon.className = 'folder-icon'
  const countEl = document.createElement('span')
  countEl.className = 'folder-count'
  countEl.textContent = String(count)
  row.append(icon, countEl)
  block.appendChild(row)
  let chats: HTMLDivElement | null = null
  if (open) {
    chats = document.createElement('div')
    chats.className = 'folder-chats'
    block.appendChild(chats)
  }
  setRect(block, 12, top, 280, 40)
  setRect(row, 12, top, 280, 40)
  return { block, row, icon, countEl, chats }
}

function makeProjectBlock(id: string, top: number, open: boolean) {
  const block = document.createElement('div')
  block.className = open ? 'project-block open' : 'project-block'
  block.dataset.projectId = id
  const row = document.createElement('div')
  row.className = 'project-row'
  const icon = document.createElement('span')
  icon.className = 'project-icon'
  row.appendChild(icon)
  block.appendChild(row)
  let body: HTMLDivElement | null = null
  if (open) {
    body = document.createElement('div')
    body.className = 'project-body'
    block.appendChild(body)
  }
  setRect(block, 12, top, 280, 42)
  setRect(row, 12, top, 280, 42)
  return { block, row, icon, body }
}

function makeGhost(left: number, top: number, width = 280, height = 48): HTMLDivElement {
  const ghost = document.createElement('div')
  ghost.className = 'chat-drag-ghost chat-drag-ghost--merge-armed'
  ghost.id = 'portal-ghost'
  ghost.textContent = 'Dragged Chat'
  setRect(ghost, left, top, width, height)
  document.body.appendChild(ghost)
  return ghost
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('DropFxController (Option 3 Tactile Drop & Catch)', () => {
  let scroller: HTMLDivElement
  let controller: DropFxController
  let mockAnimate: ReturnType<typeof installMockAnimate>
  let origMatchMedia: typeof window.matchMedia

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
    document.documentElement.dataset.motion = 'full'
    origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
    mockAnimate = installMockAnimate()
    scroller = document.createElement('div')
    scroller.className = 'drawer-list'
    setRect(scroller, 0, 0, 320, 600)
    document.body.appendChild(scroller)
    controller = new DropFxController()
  })

  afterEach(() => {
    controller.cancelAll()
    mockAnimate.restore()
    window.matchMedia = origMatchMedia
    document.documentElement.removeAttribute('data-motion')
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('flies ghost to landed chat row, plays touchdown compression + neighbor micro-nudges, and cleans up completely', async () => {
    const sec = document.createElement('div')
    const r1 = makeChatRow('c1', 40)
    const r2 = makeChatRow('c2', 92)
    const r3 = makeChatRow('c3', 144)
    sec.append(r1.item, r2.item, r3.item)
    scroller.appendChild(sec)

    const portalGhost = makeGhost(12, 220)
    const snap = controller.armGhost(portalGhost)
    portalGhost.remove()

    expect(snap).not.toBeNull()
    expect(snap!.ghostEl.classList.contains('fx-drop-ghost')).toBe(true)
    expect(snap!.ghostEl.classList.contains('chat-drag-ghost--merge-armed')).toBe(false)
    expect(snap!.ghostEl.dataset.dragOverlay).toBe('1')
    expect(snap!.ghostEl.id).toBe('')
    expect(document.body.contains(snap!.ghostEl)).toBe(true)

    const done = controller.play(scroller, snap, { kind: 'row', chatId: 'c2' })

    // Mid-flight: landed row hidden, flight WAAPI started
    expect(r2.item.style.opacity).toBe('0')
    expect(r2.item.style.visibility).toBe('hidden')
    expect(mockAnimate.records).toHaveLength(1)
    expect(mockAnimate.records[0].options.duration).toBe(TACTILE_FLY_MS)
    expect(String(mockAnimate.records[0].keyframes[0].transform)).toContain('translate3d(12px, 220px, 0)')
    expect(String(mockAnimate.records[0].keyframes[1].transform)).toContain('translate3d(12px, 92px, 0)')

    // Complete flight -> ghost removed, target revealed, touchdown + micro-nudges applied
    mockAnimate.records[0].resolve()
    await flushMicrotasks()

    expect(document.body.contains(snap!.ghostEl)).toBe(false)
    expect(r2.item.style.opacity).toBe('')
    expect(r2.item.style.visibility).toBe('')
    expect(r2.row.classList.contains('fx-tactile-land')).toBe(true)
    expect(r1.item.classList.contains('fx-tactile-nudge-up')).toBe(true)
    expect(r3.item.classList.contains('fx-tactile-nudge-down')).toBe(true)

    // After touchdown settle timer -> every transient class cleared
    vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
    await done

    expect(r2.row.classList.contains('fx-tactile-land')).toBe(false)
    expect(r1.item.classList.contains('fx-tactile-nudge-up')).toBe(false)
    expect(r3.item.classList.contains('fx-tactile-nudge-down')).toBe(false)
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(controller.isActive()).toBe(false)
  })

  it('plays folder reorder flight + touchdown compression + sibling folder micro-nudges', async () => {
    const group = document.createElement('div')
    const f1 = makeFolderBlock('f1', 40, false)
    const f2 = makeFolderBlock('f2', 84, false)
    const f3 = makeFolderBlock('f3', 128, false)
    group.append(f1.block, f2.block, f3.block)
    scroller.appendChild(group)

    const ghost = makeGhost(12, 180, 280, 40)
    const snap = controller.armGhost(ghost)
    ghost.remove()

    const done = controller.play(scroller, snap, { kind: 'folder', folderId: 'f2' })
    expect(f2.block.style.opacity).toBe('0')
    mockAnimate.records[0].resolve()
    await flushMicrotasks()

    expect(f2.block.style.opacity).toBe('')
    expect(f2.row.classList.contains('fx-tactile-land')).toBe(true)
    expect(f1.block.classList.contains('fx-tactile-nudge-up')).toBe(true)
    expect(f3.block.classList.contains('fx-tactile-nudge-down')).toBe(true)

    vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
    await done
    expect(f2.row.classList.contains('fx-tactile-land')).toBe(false)
    expect(f1.block.classList.contains('fx-tactile-nudge-up')).toBe(false)
    expect(f3.block.classList.contains('fx-tactile-nudge-down')).toBe(false)
    expect(controller.isActive()).toBe(false)
  })

  it('opens a catch pocket with full chat content, shows it briefly, then sucks it into the collapsed folder', async () => {
    const f1 = makeFolderBlock('f1', 60, false, 4)
    scroller.appendChild(f1.block)

    const ghost = makeGhost(12, 220)
    ghost.innerHTML = '<span class="chat-drag-ghost-main"><span class="chat-drag-ghost-title">Weekly standup notes</span><span class="chat-drag-ghost-sub">2m · 12 msgs</span></span>'
    const snap = controller.armGhost(ghost)
    ghost.remove()

    const done = controller.play(scroller, snap, { kind: 'collapsed-folder', folderId: 'f1', itemKind: 'chat' })

    // Phase 1: catch pocket inserted directly after .folder-row, populated with cloned chat card (hidden during flight)
    const pocket = f1.block.querySelector<HTMLElement>('.folder-catch-pocket')
    const inner = pocket?.querySelector<HTMLElement>('.folder-catch-pocket-inner') ?? null
    expect(pocket).not.toBeNull()
    expect(inner).not.toBeNull()
    expect(pocket!.previousElementSibling).toBe(f1.row)
    expect(pocket!.dataset.dragOverlay).toBe('1')
    expect(inner!.textContent).toContain('Weekly standup notes')
    expect(inner!.textContent).toContain('2m · 12 msgs')
    expect(inner!.style.visibility).toBe('hidden')

    // Phase 1 animations: pocket open, folder lift, icon tilt, full-opacity ghost fly-in
    expect(mockAnimate.records).toHaveLength(4)
    expect(mockAnimate.records[0].el).toBe(pocket)
    expect(mockAnimate.records[0].options.duration).toBe(TACTILE_POCKET_OPEN_MS)
    expect(mockAnimate.records[1].el).toBe(f1.block)
    expect(mockAnimate.records[2].el).toBe(f1.icon)
    expect(mockAnimate.records[3].el).toBe(snap!.ghostEl)
    expect(mockAnimate.records[3].options.duration).toBe(TACTILE_POCKET_FLY_MS)
    expect(mockAnimate.records[3].keyframes[1].opacity).toBe(1)

    // Resolve Phase 1 -> ghost removed, real chat card revealed inside pocket for the brief hold beat
    mockAnimate.records[0].resolve()
    mockAnimate.records[3].resolve()
    await flushMicrotasks()

    expect(document.body.contains(snap!.ghostEl)).toBe(false)
    expect(inner!.style.visibility).toBe('')
    expect(inner!.style.opacity).toBe('')
    expect(mockAnimate.records).toHaveLength(5)
    expect(mockAnimate.records[4].el).toBe(inner)
    expect(mockAnimate.records[4].options.duration).toBe(TACTILE_POCKET_HOLD_MS)
    expect(f1.block.querySelector('.folder-catch-pocket')).toBe(pocket)

    // Resolve Phase 2 hold -> Phase 3 sucks card upward + closes pocket + bounces block + pops icon + ticks count
    mockAnimate.records[4].resolve()
    await flushMicrotasks()

    expect(f1.countEl.classList.contains('fx-odometer-in')).toBe(true)
    expect(mockAnimate.records).toHaveLength(9)
    expect(mockAnimate.records[5].el).toBe(inner)
    expect(mockAnimate.records[5].options.duration).toBe(TACTILE_POCKET_CLOSE_MS)
    expect(mockAnimate.records[6].el).toBe(pocket)
    expect(mockAnimate.records[6].options.duration).toBe(TACTILE_POCKET_CLOSE_MS)
    expect(mockAnimate.records[7].el).toBe(f1.block)
    expect(mockAnimate.records[8].el).toBe(f1.icon)

    // Resolve Phase 3 suction & pocket close -> pocket removed from DOM
    mockAnimate.records[5].resolve()
    mockAnimate.records[6].resolve()
    await flushMicrotasks()
    expect(f1.block.querySelector('.folder-catch-pocket')).toBeNull()

    // Resolve bounce/icon pop and settle timer -> count odometer class & animations cleared
    mockAnimate.records[7].resolve()
    mockAnimate.records[8].resolve()
    vi.advanceTimersByTime(TACTILE_POCKET_COUNT_MS)
    await done

    expect(f1.countEl.classList.contains('fx-odometer-in')).toBe(false)
    expect(controller.isActive()).toBe(false)
  })

  it('handles merge-folder drops into both expanded child rows and collapsed folders', async () => {
    // Expanded newly created folder -> flies into landed child row
    const openFolder = makeFolderBlock('f-new', 50, true, 2)
    const child1 = makeChatRow('c-target', 94)
    const child2 = makeChatRow('c-dragged', 146)
    openFolder.chats!.append(child1.item, child2.item)
    scroller.appendChild(openFolder.block)

    const ghost1 = makeGhost(12, 260)
    const snap1 = controller.armGhost(ghost1)
    ghost1.remove()

    const done1 = controller.play(scroller, snap1, { kind: 'merge-folder', folderId: 'f-new', chatId: 'c-dragged' })
    expect(child2.item.style.opacity).toBe('0')
    mockAnimate.records[0].resolve()
    await flushMicrotasks()
    expect(child2.row.classList.contains('fx-tactile-land')).toBe(true)
    vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
    await done1
    expect(child2.row.classList.contains('fx-tactile-land')).toBe(false)

    // Collapsed newly created folder -> opens catch pocket
    const collapsedFolder = makeFolderBlock('f-collapsed-new', 220, false, 2)
    scroller.appendChild(collapsedFolder.block)
    const ghost2 = makeGhost(12, 300)
    const snap2 = controller.armGhost(ghost2)
    ghost2.remove()

    const done2 = controller.play(scroller, snap2, { kind: 'merge-folder', folderId: 'f-collapsed-new', chatId: 'c-x' })
    expect(collapsedFolder.block.querySelector('.folder-catch-pocket')).not.toBeNull()
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    mockAnimate.resolveAllPending()
    vi.advanceTimersByTime(TACTILE_POCKET_COUNT_MS)
    await done2
    expect(collapsedFolder.block.querySelector('.folder-catch-pocket')).toBeNull()
  })

  it('snaps ghost back gently on cancel/no-op without nudging neighbors', async () => {
    const sec = document.createElement('div')
    const r1 = makeChatRow('c1', 40)
    const r2 = makeChatRow('c2', 92)
    const r3 = makeChatRow('c3', 144)
    sec.append(r1.item, r2.item, r3.item)
    scroller.appendChild(sec)

    const ghost = makeGhost(12, 160)
    const snap = controller.armGhost(ghost)
    ghost.remove()

    const done = controller.play(scroller, snap, { kind: 'row', chatId: 'c2', isCancel: true })
    expect(r2.item.style.opacity).toBe('0')
    expect(mockAnimate.records[0].options.duration).toBe(TACTILE_CANCEL_FLY_MS)

    mockAnimate.records[0].resolve()
    await flushMicrotasks()

    expect(r2.item.style.opacity).toBe('')
    expect(r2.row.classList.contains('fx-tactile-cancel')).toBe(true)
    expect(r2.row.classList.contains('fx-tactile-land')).toBe(false)
    expect(r1.item.classList.contains('fx-tactile-nudge-up')).toBe(false)
    expect(r3.item.classList.contains('fx-tactile-nudge-down')).toBe(false)

    vi.advanceTimersByTime(TACTILE_CANCEL_SETTLE_MS)
    await done
    expect(r2.row.classList.contains('fx-tactile-cancel')).toBe(false)
    expect(controller.isActive()).toBe(false)
  })

  it('immediately removes temporary DOM and restores hidden target on mid-flight interruption', async () => {
    const sec = document.createElement('div')
    const r1 = makeChatRow('c1', 40)
    const r2 = makeChatRow('c2', 92)
    sec.append(r1.item, r2.item)
    scroller.appendChild(sec)

    const ghost = makeGhost(12, 220)
    const snap = controller.armGhost(ghost)
    ghost.remove()

    const done = controller.play(scroller, snap, { kind: 'row', chatId: 'c2' })
    expect(r2.item.style.opacity).toBe('0')
    expect(r2.item.style.visibility).toBe('hidden')
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(1)

    // Interrupt mid-flight (e.g. new drag started, drawer closed, profile switched, or unmount)
    controller.cancelAll()
    await done

    expect(mockAnimate.records[0].cancelled).toBe(true)
    expect(r2.item.style.opacity).toBe('')
    expect(r2.item.style.visibility).toBe('')
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(r2.row.classList.contains('fx-tactile-land')).toBe(false)
    expect(r1.item.classList.contains('fx-tactile-nudge-up')).toBe(false)
    expect(controller.isActive()).toBe(false)

    // Also verify mid-pocket interruption cleans up .folder-catch-pocket immediately
    const f1 = makeFolderBlock('f1', 150, false, 3)
    scroller.appendChild(f1.block)
    const ghost2 = makeGhost(12, 240)
    const snap2 = controller.armGhost(ghost2)
    ghost2.remove()

    const pocketDone = controller.play(scroller, snap2, { kind: 'collapsed-folder', folderId: 'f1' })
    expect(f1.block.querySelector('.folder-catch-pocket')).not.toBeNull()

    controller.cancelAll()
    await pocketDone

    expect(f1.block.querySelector('.folder-catch-pocket')).toBeNull()
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(controller.isActive()).toBe(false)
  })

  it('skips all animations when motionLevel() !== full or prefers-reduced-motion matches', async () => {
    const r1 = makeChatRow('c1', 40)
    scroller.appendChild(r1.item)

    // Reduced motion
    document.documentElement.dataset.motion = 'reduced'
    expect(canPlayDropFx()).toBe(false)
    const g1 = makeGhost(12, 120)
    expect(controller.armGhost(g1)).toBeNull()
    g1.remove()
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(mockAnimate.records).toHaveLength(0)

    // Motion off
    document.documentElement.dataset.motion = 'off'
    expect(canPlayDropFx()).toBe(false)
    const g2 = makeGhost(12, 120)
    expect(controller.armGhost(g2)).toBeNull()
    g2.remove()
    expect(mockAnimate.records).toHaveLength(0)

    // Full motion but system prefers-reduced-motion: reduce
    document.documentElement.dataset.motion = 'full'
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    expect(canPlayDropFx()).toBe(false)
    const g3 = makeGhost(12, 120)
    expect(controller.armGhost(g3)).toBeNull()
    g3.remove()
    expect(mockAnimate.records).toHaveLength(0)
  })

  it('fades ghost gracefully when target is missing or scrolled off-screen, and handles absent WAAPI', async () => {
    // Off-screen target (scroller is 0..600, target is at top=900)
    const offscreen = makeChatRow('c-far', 900)
    scroller.appendChild(offscreen.item)
    const g1 = makeGhost(12, 200)
    const s1 = controller.armGhost(g1)
    g1.remove()

    const done1 = controller.play(scroller, s1, { kind: 'row', chatId: 'c-far' })
    expect(offscreen.item.style.opacity).toBe('')
    expect(mockAnimate.records).toHaveLength(1)
    expect(mockAnimate.records[0].options.duration).toBe(TACTILE_FALLBACK_FADE_MS)
    expect(String(mockAnimate.records[0].keyframes[1].transform)).toContain('translate3d(12px, 200px, 0)')
    mockAnimate.records[0].resolve()
    await done1
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)

    // Missing target
    const g2 = makeGhost(12, 200)
    const s2 = controller.armGhost(g2)
    g2.remove()
    const done2 = controller.play(scroller, s2, { kind: 'row', chatId: 'non-existent' })
    mockAnimate.records[1].resolve()
    await done2
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)

    // Absent Element.prototype.animate fallback
    mockAnimate.restore()
    const savedAnimate = HTMLElement.prototype.animate
    ;(HTMLElement.prototype as { animate?: unknown }).animate = undefined
    try {
      const r1 = makeChatRow('c-nowaapi', 50)
      scroller.appendChild(r1.item)
      const g3 = makeGhost(12, 160)
      const s3 = controller.armGhost(g3)
      g3.remove()
      const done3 = controller.play(scroller, s3, { kind: 'row', chatId: 'c-nowaapi' })
      await flushMicrotasks()
      vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
      await done3
      expect(r1.item.style.opacity).toBe('')
      expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
      expect(controller.isActive()).toBe(false)
    } finally {
      HTMLElement.prototype.animate = savedAnimate
    }
  })

  it('plays Tactile Drop & Catch catch-pocket choreography for collapsed-project drops and cleans up on cancel', async () => {
    const proj = makeProjectBlock('proj-c', 80, false)
    scroller.appendChild(proj.block)
    const ghost = makeGhost(12, 240, 280, 48)
    const snap = controller.armGhost(ghost)
    ghost.remove()

    const done = controller.play(scroller, snap, {
      kind: 'collapsed-project',
      projectId: 'proj-c',
      itemKind: 'chat'
    })

    // Catch pocket is inserted directly after :scope > .project-row
    const pocket = proj.block.querySelector<HTMLElement>('.folder-catch-pocket')
    expect(pocket).not.toBeNull()
    expect(pocket?.previousElementSibling).toBe(proj.row)
    expect(pocket?.dataset.dragOverlay).toBe('1')

    // Open pocket + block lift + icon tilt + ghost fly-and-shrink animations are scheduled
    expect(mockAnimate.records.some(r => r.el === pocket && r.options.duration === TACTILE_POCKET_OPEN_MS)).toBe(true)
    expect(mockAnimate.records.some(r => r.el === proj.block && r.options.duration === TACTILE_POCKET_OPEN_MS)).toBe(true)
    expect(mockAnimate.records.some(r => r.el === proj.icon && r.options.duration === TACTILE_POCKET_OPEN_MS)).toBe(true)
    const ghostFly = mockAnimate.records.find(r => r.el.classList.contains('fx-drop-ghost'))
    expect(ghostFly).toBeDefined()
    expect(ghostFly!.options.duration).toBe(TACTILE_POCKET_FLY_MS)

    // Resolve Phase 1 open + fly -> Phase 2 brief hold on the populated inner card
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    const projInner = pocket?.querySelector<HTMLElement>('.folder-catch-pocket-inner') ?? null
    expect(projInner?.textContent).toContain('Dragged Chat')
    expect(mockAnimate.records.some(r => r.el === projInner && r.options.duration === TACTILE_POCKET_HOLD_MS)).toBe(true)

    // Resolve Phase 2 hold -> Phase 3 card suck + pocket close + block bounce + icon pop
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    expect(mockAnimate.records.some(r => r.el === projInner && r.options.duration === TACTILE_POCKET_CLOSE_MS)).toBe(true)
    expect(mockAnimate.records.some(r => r.el === pocket && r.options.duration === TACTILE_POCKET_CLOSE_MS)).toBe(true)
    expect(mockAnimate.records.some(r => r.el === proj.block && r.options.duration === 300)).toBe(true)
    expect(mockAnimate.records.some(r => r.el === proj.icon && r.options.duration === 320)).toBe(true)

    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    vi.advanceTimersByTime(TACTILE_POCKET_COUNT_MS)
    await done

    expect(proj.block.querySelector('.folder-catch-pocket')).toBeNull()
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(controller.isActive()).toBe(false)

    // Mid-flight cancel for folder drop into collapsed project removes pocket and ghost immediately
    const g2 = makeGhost(12, 260, 280, 40)
    const s2 = controller.armGhost(g2)
    g2.remove()
    const done2 = controller.play(scroller, s2, {
      kind: 'collapsed-project',
      projectId: 'proj-c',
      itemKind: 'folder'
    })
    expect(proj.block.querySelector('.folder-catch-pocket')).not.toBeNull()
    controller.cancelAll()
    await done2
    expect(proj.block.querySelector('.folder-catch-pocket')).toBeNull()
    expect(document.querySelectorAll('.fx-drop-ghost')).toHaveLength(0)
    expect(controller.isActive()).toBe(false)
  })

  it('scopes row landing targets by projectId when the same chat appears in both a project and the main list', async () => {
    const proj = makeProjectBlock('proj-open', 60, true)
    const projCopy = makeChatRow('dup-1', 108)
    proj.body!.appendChild(projCopy.item)
    const mainCopy = makeChatRow('dup-1', 260)
    scroller.append(proj.block, mainCopy.item)

    // Landing with projectId targets the project copy only
    const g1 = makeGhost(12, 300)
    const s1 = controller.armGhost(g1)
    g1.remove()
    const done1 = controller.play(scroller, s1, { kind: 'row', chatId: 'dup-1', projectId: 'proj-open' })
    expect(projCopy.item.style.opacity).toBe('0')
    expect(mainCopy.item.style.opacity).toBe('')
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    expect(projCopy.row.classList.contains('fx-tactile-land')).toBe(true)
    expect(mainCopy.row.classList.contains('fx-tactile-land')).toBe(false)
    vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
    await done1
    expect(projCopy.item.style.opacity).toBe('')

    // Landing without projectId targets the non-project main-list copy only
    const g2 = makeGhost(12, 120)
    const s2 = controller.armGhost(g2)
    g2.remove()
    const done2 = controller.play(scroller, s2, { kind: 'row', chatId: 'dup-1' })
    expect(mainCopy.item.style.opacity).toBe('0')
    expect(projCopy.item.style.opacity).toBe('')
    mockAnimate.resolveAllPending()
    await flushMicrotasks()
    expect(mainCopy.row.classList.contains('fx-tactile-land')).toBe(true)
    expect(projCopy.row.classList.contains('fx-tactile-land')).toBe(false)
    vi.advanceTimersByTime(TACTILE_LAND_SETTLE_MS)
    await done2
    expect(mainCopy.item.style.opacity).toBe('')
  })
})
