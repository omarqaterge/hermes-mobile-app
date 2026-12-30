// Option 3 ('Tactile Drop & Catch') drop-landing animations for chat and folder drag-and-drop in the left drawer.
//
// - Reorder / open-folder / pin / unpin / unfolder / folder move: clones the lifted ghost at release, hides the
//   landed row during the short WAAPI flight to prevent double-vision, then reveals it with Tactile touchdown
//   compression (1.035 -> 0.982 -> 1.007 -> 1.0) and subtle micro-nudge on immediate sibling rows.
// - Collapsed folder drop (chat or nested folder): opens a temporary .folder-catch-pocket beneath .folder-row,
//   flies & shrinks the ghost into the pocket, springs the pocket shut and removes it, pops the folder icon, and
//   plays the odometer count tick on .folder-count.
// - Cancel / no-op release: flies the lifted ghost smoothly back to its origin row with a gentle settle.
// - Motion-gated: skips all drop animations when motionLevel() !== 'full' or prefers-reduced-motion: reduce.
// - Interruption-safe: a single DropFxController tracks every ghost, pocket, hidden target, WAAPI animation, timer,
//   and transient CSS class so starting a new drag, closing the drawer, switching profiles, or unmounting restores
//   everything instantaneously with zero stuck/invisible rows.
import { lessMotion } from './motion'

export const TACTILE_FLY_MS = 215
export const TACTILE_CANCEL_FLY_MS = 210
export const TACTILE_LAND_SETTLE_MS = 360
export const TACTILE_CANCEL_SETTLE_MS = 260
export const TACTILE_POCKET_OPEN_MS = 175
export const TACTILE_POCKET_FLY_MS = 185
export const TACTILE_POCKET_HOLD_MS = 220
export const TACTILE_POCKET_CLOSE_MS = 250
export const TACTILE_POCKET_COUNT_MS = 160
export const TACTILE_FALLBACK_FADE_MS = 160

const SUPPORTS_LINEAR =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timing-function', 'linear(0, 1)')

export const DROP_FX_EASINGS = {
  springGentle: SUPPORTS_LINEAR
    ? 'linear(0, 0.0882, 0.2594, 0.4355, 0.5868, 0.7059, 0.7949, 0.8592, 0.9045, 0.9359, 0.9573, 0.9718, 0.9814, 0.9879, 1)'
    : 'cubic-bezier(0.3, 0.7, 0.2, 1)',
  springBounce: SUPPORTS_LINEAR
    ? 'linear(0, 0.0882, 0.2846, 0.5101, 0.7158, 0.8772, 0.9877, 1.0519, 1.0796, 1.0824, 1.0707, 1.0527, 1.0341, 1.0182, 1.0063, 0.9986, 0.9945, 0.9931, 0.9934, 0.9946, 0.9962, 0.9977, 0.9989, 0.9998, 1)'
    : 'cubic-bezier(0.2, 0.9, 0.25, 1.12)',
  tactileDrop: 'cubic-bezier(0.22, 0.96, 0.32, 1)',
  tactileSuck: 'cubic-bezier(0.4, 0, 0.2, 1)'
} as const

export interface DropRect {
  left: number
  top: number
  width: number
  height: number
}

export interface DropGhostSnapshot {
  ghostEl: HTMLElement
  startRect: DropRect
}

export type DropLandingPlan =
  | { kind: 'row'; chatId: string; projectId?: string; isCancel?: boolean }
  | { kind: 'folder'; folderId: string; isCancel?: boolean }
  | { kind: 'collapsed-folder'; folderId: string; itemKind?: 'chat' | 'folder' }
  | { kind: 'collapsed-project'; projectId: string; itemKind?: 'chat' | 'folder' }
  | { kind: 'merge-folder'; folderId: string; chatId: string }

export interface DropFxOptions {
  /** Optional label inside the temporary catch pocket; omitted by default for clean locale-agnostic UI. */
  catchPocketLabel?: string
}

/** True only when full motion is active and the system does not request reduced motion. */
export function canPlayDropFx(): boolean {
  return !lessMotion()
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

function isOverlayNode(el: HTMLElement): boolean {
  return (
    el.dataset.dragOverlay === '1' ||
    el.hasAttribute('data-drag-overlay') ||
    el.classList.contains('drag-drop-frame') ||
    el.classList.contains('folder-drop-line') ||
    el.classList.contains('folder-catch-pocket')
  )
}

function findNeighborRow(el: HTMLElement, dir: -1 | 1): HTMLElement | null {
  let cur: Element | null = dir < 0 ? el.previousElementSibling : el.nextElementSibling
  while (cur) {
    const h = cur as HTMLElement
    if (!isOverlayNode(h) && (h.classList.contains('drag-item') || h.classList.contains('folder-block'))) {
      return h
    }
    cur = dir < 0 ? cur.previousElementSibling : cur.nextElementSibling
  }
  return null
}

function isRectVisibleInScroller(rect: DOMRect, scroller: HTMLElement): boolean {
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || rect.width <= 0 || rect.height <= 0) {
    return false
  }
  const sr = scroller.getBoundingClientRect()
  if (sr.width <= 0 || sr.height <= 0) return true
  return rect.bottom >= sr.top - 12 && rect.top <= sr.bottom + 12
}

function findProjectBlock(root: ParentNode, projectId: string): HTMLElement | null {
  const esc = cssEscape(projectId)
  return root.querySelector<HTMLElement>(`.project-block[data-project-id="${esc}"]`)
}

function findProjectRow(projectBlock: HTMLElement): HTMLElement | null {
  return (
    projectBlock.querySelector<HTMLElement>(':scope > .project-row') ??
    projectBlock.querySelector<HTMLElement>('.project-row')
  )
}

function findChatItem(root: ParentNode, chatId: string, projectId?: string): HTMLElement | null {
  const esc = cssEscape(chatId)
  const selector = `.drag-item[data-chat-id="${esc}"], .drag-item[data-id="${esc}"]`
  if (projectId) {
    const block = findProjectBlock(root, projectId)
    return block ? block.querySelector<HTMLElement>(selector) : null
  }
  const matches = root.querySelectorAll<HTMLElement>(selector)
  for (const el of matches) {
    if (!el.closest('.project-block')) return el
  }
  return matches[0] ?? null
}

function findFolderBlock(root: ParentNode, folderId: string): HTMLElement | null {
  const esc = cssEscape(folderId)
  return root.querySelector<HTMLElement>(`.folder-block[data-folder-id="${esc}"]`)
}

function findFolderRow(folderBlock: HTMLElement): HTMLElement | null {
  return (
    folderBlock.querySelector<HTMLElement>(':scope > .folder-row') ??
    folderBlock.querySelector<HTMLElement>('.folder-row')
  )
}

function isFolderBlockCollapsed(folderBlock: HTMLElement): boolean {
  if (folderBlock.classList.contains('open')) return false
  return !folderBlock.querySelector(':scope > .folder-chats')
}

export class DropFxController {
  private runId = 0
  private activeAnims = new Set<Animation>()
  private activeTimers = new Set<ReturnType<typeof setTimeout>>()
  private activeGhost: HTMLElement | null = null
  private activePocket: HTMLElement | null = null
  private hiddenTarget: { el: HTMLElement; prevOpacity: string; prevVisibility: string } | null = null
  private activeClasses: Array<{ el: HTMLElement; cls: string }> = []
  private animatedEls = new Set<HTMLElement>()

  /** True while any flying ghost, catch pocket, hidden target, timer, animation, or transient class is active. */
  isActive(): boolean {
    return (
      this.activeGhost !== null ||
      this.activePocket !== null ||
      this.hiddenTarget !== null ||
      this.activeAnims.size > 0 ||
      this.activeTimers.size > 0 ||
      this.activeClasses.length > 0
    )
  }

  /** Cancel any in-flight drop animation and synchronously restore all DOM state. */
  cancelAll(): void {
    this.runId++
    for (const timer of this.activeTimers) clearTimeout(timer)
    this.activeTimers.clear()
    for (const anim of this.activeAnims) {
      try {
        anim.cancel()
      } catch {
        /* ignore */
      }
    }
    this.activeAnims.clear()
    for (const el of this.animatedEls) {
      if (typeof el.getAnimations === 'function') {
        for (const a of el.getAnimations()) {
          try {
            a.cancel()
          } catch {
            /* ignore */
          }
        }
      }
    }
    this.animatedEls.clear()
    this.restoreTarget()
    this.clearClasses()
    this.removeGhost()
    this.removePocket()
  }

  /**
   * Snapshot and clone the currently lifted drag ghost into a fixed-position flying overlay owned by this
   * controller. Call immediately before React unmounts the drag portal on pointer-up.
   */
  armGhost(ghostEl: HTMLElement | null): DropGhostSnapshot | null {
    this.cancelAll()
    if (!canPlayDropFx() || !ghostEl) return null
    const rect = ghostEl.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : ghostEl.offsetWidth
    const height = rect.height > 0 ? rect.height : ghostEl.offsetHeight
    if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || width <= 0 || height <= 0) {
      return null
    }

    const clone = ghostEl.cloneNode(true) as HTMLElement
    clone.classList.remove('chat-drag-ghost--merge-armed', 'is-outside')
    clone.classList.add('fx-drop-ghost')
    clone.setAttribute('data-drag-overlay', '1')
    clone.setAttribute('aria-hidden', 'true')
    clone.removeAttribute('id')
    for (const child of clone.querySelectorAll('[id]')) {
      child.removeAttribute('id')
    }
    clone.style.position = 'fixed'
    clone.style.top = '0px'
    clone.style.left = '0px'
    clone.style.width = `${Math.round(width)}px`
    clone.style.height = `${Math.round(height)}px`
    clone.style.margin = '0'
    clone.style.pointerEvents = 'none'
    clone.style.zIndex = '110'
    clone.style.transformOrigin = 'center'
    clone.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`
    document.body.appendChild(clone)

    const startRect: DropRect = { left: rect.left, top: rect.top, width, height }
    this.activeGhost = clone
    return { ghostEl: clone, startRect }
  }

  /**
   * Play the Option 3 ('Tactile Drop & Catch') landing animation after the state/DOM drop has committed.
   */
  async play(
    scroller: HTMLElement | null,
    snapshot: DropGhostSnapshot | null,
    plan: DropLandingPlan,
    opts?: DropFxOptions
  ): Promise<void> {
    if (!snapshot) return
    if (!canPlayDropFx()) {
      if (this.activeGhost === snapshot.ghostEl) this.cancelAll()
      else snapshot.ghostEl.remove()
      return
    }

    // Adopt externally created snapshots cleanly while keeping armGhost -> play on the same runId.
    if (this.activeGhost !== snapshot.ghostEl) {
      this.cancelAll()
      if (!snapshot.ghostEl.isConnected) document.body.appendChild(snapshot.ghostEl)
      this.activeGhost = snapshot.ghostEl
    }

    const runId = this.runId
    if (!scroller || !scroller.isConnected) {
      await this.playFallbackFade(snapshot, runId)
      return
    }

    if (plan.kind === 'collapsed-folder') {
      await this.playCollapsedFolderCatch(scroller, snapshot, plan.folderId, runId, opts)
      return
    }

    if (plan.kind === 'collapsed-project') {
      await this.playCollapsedProjectCatch(scroller, snapshot, plan.projectId, runId, opts)
      return
    }

    if (plan.kind === 'merge-folder') {
      const folderBlock = findFolderBlock(scroller, plan.folderId)
      if (folderBlock && isFolderBlockCollapsed(folderBlock)) {
        await this.playCollapsedFolderCatch(scroller, snapshot, plan.folderId, runId, opts)
        return
      }
      const landedChild = findChatItem(folderBlock ?? scroller, plan.chatId)
      if (landedChild) {
        const rowEl = landedChild.querySelector<HTMLElement>('.session-row') ?? landedChild
        await this.playRowOrFolderLanding(scroller, snapshot, landedChild, rowEl, false, runId)
        return
      }
      if (folderBlock) {
        const rowEl = findFolderRow(folderBlock) ?? folderBlock
        await this.playRowOrFolderLanding(scroller, snapshot, folderBlock, rowEl, false, runId)
        return
      }
      await this.playFallbackFade(snapshot, runId)
      return
    }

    if (plan.kind === 'row') {
      const targetEl = findChatItem(scroller, plan.chatId, plan.projectId)
      const targetRowEl = targetEl?.querySelector<HTMLElement>('.session-row') ?? targetEl
      if (!targetEl || !targetRowEl) {
        await this.playFallbackFade(snapshot, runId)
        return
      }
      await this.playRowOrFolderLanding(scroller, snapshot, targetEl, targetRowEl, Boolean(plan.isCancel), runId)
      return
    }

    // plan.kind === 'folder'
    const targetEl = findFolderBlock(scroller, plan.folderId)
    const targetRowEl = targetEl ? (findFolderRow(targetEl) ?? targetEl) : null
    if (!targetEl || !targetRowEl) {
      await this.playFallbackFade(snapshot, runId)
      return
    }
    await this.playRowOrFolderLanding(scroller, snapshot, targetEl, targetRowEl, Boolean(plan.isCancel), runId)
  }

  private isAlive(runId: number): boolean {
    return this.runId === runId
  }

  private hideTarget(el: HTMLElement): void {
    this.restoreTarget()
    this.hiddenTarget = {
      el,
      prevOpacity: el.style.opacity,
      prevVisibility: el.style.visibility
    }
    el.style.opacity = '0'
    el.style.visibility = 'hidden'
  }

  private restoreTarget(): void {
    if (!this.hiddenTarget) return
    const { el, prevOpacity, prevVisibility } = this.hiddenTarget
    el.style.opacity = prevOpacity
    el.style.visibility = prevVisibility
    this.hiddenTarget = null
  }

  private removeGhost(): void {
    if (!this.activeGhost) return
    this.activeGhost.remove()
    this.activeGhost = null
  }

  private removePocket(): void {
    if (!this.activePocket) return
    this.activePocket.remove()
    this.activePocket = null
  }

  private addTransientClass(el: HTMLElement, cls: string): void {
    el.classList.add(cls)
    this.activeClasses.push({ el, cls })
  }

  private clearClasses(): void {
    for (const { el, cls } of this.activeClasses) {
      el.classList.remove(cls)
    }
    this.activeClasses = []
  }

  private wait(ms: number, runId: number): Promise<void> {
    if (!this.isAlive(runId) || ms <= 0) return Promise.resolve()
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.activeTimers.delete(timer)
        resolve()
      }, ms)
      this.activeTimers.add(timer)
    })
  }

  private animateEl(
    el: HTMLElement,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions,
    trackForCleanup = false
  ): Promise<void> {
    if (typeof el.animate !== 'function') return Promise.resolve()
    try {
      const anim = el.animate(keyframes, options)
      if (!anim) return Promise.resolve()
      if (trackForCleanup) this.animatedEls.add(el)
      this.activeAnims.add(anim)
      const finished = anim.finished
      if (!finished || typeof finished.then !== 'function') {
        this.activeAnims.delete(anim)
        return Promise.resolve()
      }
      return finished
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          this.activeAnims.delete(anim)
        })
    } catch {
      return Promise.resolve()
    }
  }

  private cancelElementAnimations(el: HTMLElement | null): void {
    if (!el) return
    this.animatedEls.delete(el)
    if (typeof el.getAnimations === 'function') {
      for (const a of el.getAnimations()) {
        this.activeAnims.delete(a)
        try {
          a.cancel()
        } catch {
          /* ignore */
        }
      }
    }
  }

  private async playFallbackFade(snapshot: DropGhostSnapshot, runId: number): Promise<void> {
    const { ghostEl, startRect } = snapshot
    await this.animateEl(
      ghostEl,
      [
        { transform: `translate3d(${startRect.left}px, ${startRect.top}px, 0) scale(1.03)`, opacity: 1 },
        { transform: `translate3d(${startRect.left}px, ${startRect.top}px, 0) scale(0.92)`, opacity: 0 }
      ],
      { duration: TACTILE_FALLBACK_FADE_MS, easing: DROP_FX_EASINGS.tactileDrop, fill: 'forwards' }
    )
    if (!this.isAlive(runId)) return
    this.removeGhost()
  }

  private async playRowOrFolderLanding(
    scroller: HTMLElement,
    snapshot: DropGhostSnapshot,
    targetEl: HTMLElement,
    targetRowEl: HTMLElement,
    isCancel: boolean,
    runId: number
  ): Promise<void> {
    const endRect = targetRowEl.getBoundingClientRect()
    if (!isRectVisibleInScroller(endRect, scroller)) {
      await this.playFallbackFade(snapshot, runId)
      return
    }

    const { ghostEl, startRect } = snapshot
    const sx = endRect.width / Math.max(1, startRect.width)
    const sy = endRect.height / Math.max(1, startRect.height)
    const startScale = isCancel ? 1.03 : 1.04
    const landScale = isCancel ? 1.015 : 1.035
    const endLeft = endRect.left + (endRect.width - startRect.width) / 2
    const endTop = endRect.top + (endRect.height - startRect.height) / 2

    // Hide landed row while the ghost flies in so there is zero double-vision.
    this.hideTarget(targetEl)

    await this.animateEl(
      ghostEl,
      [
        {
          transform: `translate3d(${startRect.left}px, ${startRect.top}px, 0) scale(${startScale})`,
          opacity: 1
        },
        {
          transform: `translate3d(${endLeft}px, ${endTop}px, 0) scale(${(sx * landScale).toFixed(3)}, ${(sy * landScale).toFixed(3)})`,
          opacity: 0.98
        }
      ],
      {
        duration: isCancel ? TACTILE_CANCEL_FLY_MS : TACTILE_FLY_MS,
        easing: DROP_FX_EASINGS.tactileDrop,
        fill: 'forwards'
      }
    )

    if (!this.isAlive(runId)) return
    this.restoreTarget()
    this.removeGhost()

    if (isCancel) {
      this.addTransientClass(targetRowEl, 'fx-tactile-cancel')
      await this.wait(TACTILE_CANCEL_SETTLE_MS, runId)
      if (!this.isAlive(runId)) return
      this.clearClasses()
      return
    }

    // Tactile touchdown compression (1.035 -> 0.982 -> 1.007 -> 1.0) + neighbor micro-nudge.
    this.addTransientClass(targetRowEl, 'fx-tactile-land')
    const prevSib = findNeighborRow(targetEl, -1)
    const nextSib = findNeighborRow(targetEl, 1)
    if (prevSib) this.addTransientClass(prevSib, 'fx-tactile-nudge-up')
    if (nextSib) this.addTransientClass(nextSib, 'fx-tactile-nudge-down')

    await this.wait(TACTILE_LAND_SETTLE_MS, runId)
    if (!this.isAlive(runId)) return
    this.clearClasses()
  }

  private async playCollapsedFolderCatch(
    scroller: HTMLElement,
    snapshot: DropGhostSnapshot,
    folderId: string,
    runId: number,
    opts?: DropFxOptions
  ): Promise<void> {
    const folderBlockEl = findFolderBlock(scroller, folderId)
    const folderRowEl = folderBlockEl ? findFolderRow(folderBlockEl) : null
    if (!folderBlockEl || !folderRowEl) {
      await this.playFallbackFade(snapshot, runId)
      return
    }
    const folderIconEl = folderRowEl.querySelector<HTMLElement>('.folder-icon')
    const countEl = folderRowEl.querySelector<HTMLElement>('.folder-count')
    await this.playCollapsedContainerCatch(
      scroller,
      snapshot,
      folderBlockEl,
      folderRowEl,
      folderIconEl,
      countEl,
      runId,
      opts
    )
  }

  private async playCollapsedProjectCatch(
    scroller: HTMLElement,
    snapshot: DropGhostSnapshot,
    projectId: string,
    runId: number,
    opts?: DropFxOptions
  ): Promise<void> {
    const projectBlockEl = findProjectBlock(scroller, projectId)
    const projectRowEl = projectBlockEl ? findProjectRow(projectBlockEl) : null
    if (!projectBlockEl || !projectRowEl) {
      await this.playFallbackFade(snapshot, runId)
      return
    }
    const projectIconEl = projectRowEl.querySelector<HTMLElement>('.project-icon')
    const countEl = projectRowEl.querySelector<HTMLElement>('.project-count')
    await this.playCollapsedContainerCatch(
      scroller,
      snapshot,
      projectBlockEl,
      projectRowEl,
      projectIconEl,
      countEl,
      runId,
      opts
    )
  }

  private async playCollapsedContainerCatch(
    scroller: HTMLElement,
    snapshot: DropGhostSnapshot,
    blockEl: HTMLElement,
    rowEl: HTMLElement,
    iconEl: HTMLElement | null,
    countEl: HTMLElement | null,
    runId: number,
    opts?: DropFxOptions
  ): Promise<void> {
    const endRect = rowEl.getBoundingClientRect()
    if (!isRectVisibleInScroller(endRect, scroller)) {
      await this.playFallbackFade(snapshot, runId)
      return
    }

    const { ghostEl, startRect } = snapshot

    // Insert temporary catch pocket directly beneath .folder-row / .project-row inside its block,
    // populated with the full dragged chat/folder card so the user sees the real item briefly before suction.
    const cardHeight = Math.max(40, Math.round(startRect.height))
    const pocket = document.createElement('div')
    pocket.className = 'folder-catch-pocket'
    pocket.setAttribute('data-drag-overlay', '1')
    pocket.setAttribute('aria-hidden', 'true')
    const inner = document.createElement('div')
    inner.className = ghostEl.classList.contains('folder-drag-ghost')
      ? 'folder-catch-pocket-inner folder-catch-pocket-inner--folder'
      : 'folder-catch-pocket-inner'
    for (const child of ghostEl.childNodes) {
      inner.appendChild(child.cloneNode(true))
    }
    if (!inner.childNodes.length && opts?.catchPocketLabel) {
      inner.textContent = opts.catchPocketLabel
    }
    inner.style.minHeight = `${cardHeight}px`
    inner.style.opacity = '0'
    inner.style.visibility = 'hidden'
    pocket.appendChild(inner)
    rowEl.insertAdjacentElement('afterend', pocket)
    this.activePocket = pocket

    // Measure slot rect from the inserted inner node (works in LTR, RTL, nested folders, projects, and scaled fonts).
    const innerRect = inner.getBoundingClientRect()
    const pocketHeight = Math.max(cardHeight, Math.ceil(innerRect.height))
    const slotWidth = innerRect.width > 0 ? innerRect.width : Math.max(120, endRect.width - 21)
    const slotLeft = innerRect.width > 0 ? innerRect.left : endRect.left + 21
    const slotTop = endRect.bottom + 3
    const sx = slotWidth / Math.max(1, startRect.width)
    const sy = pocketHeight / Math.max(1, startRect.height)
    const flyEndLeft = slotLeft + (slotWidth - startRect.width) / 2
    const flyEndTop = slotTop + (pocketHeight - startRect.height) / 2

    // Phase 1: open the pocket under the header and fly the full-opacity ghost directly into the slot.
    const pocketOpen = this.animateEl(
      pocket,
      [
        { height: '0px', opacity: 0, marginTop: '0px', marginBottom: '0px' },
        { height: `${pocketHeight}px`, opacity: 1, marginTop: '3px', marginBottom: '4px' }
      ],
      { duration: TACTILE_POCKET_OPEN_MS, easing: DROP_FX_EASINGS.springGentle, fill: 'forwards' }
    )

    void this.animateEl(
      blockEl,
      [{ transform: 'scale(1)' }, { transform: 'scale(1.018)' }],
      { duration: TACTILE_POCKET_OPEN_MS, easing: DROP_FX_EASINGS.springGentle, fill: 'forwards' },
      true
    )

    if (iconEl) {
      void this.animateEl(
        iconEl,
        [{ transform: 'scale(1.12) rotate(0deg)' }, { transform: 'scale(1.2) rotate(-10deg)' }],
        { duration: TACTILE_POCKET_OPEN_MS, easing: DROP_FX_EASINGS.springGentle, fill: 'forwards' },
        true
      )
    }

    const flyAnim = this.animateEl(
      ghostEl,
      [
        {
          transform: `translate3d(${startRect.left}px, ${startRect.top}px, 0) scale(1.03)`,
          opacity: 1
        },
        {
          transform: `translate3d(${flyEndLeft}px, ${flyEndTop}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
          opacity: 1
        }
      ],
      { duration: TACTILE_POCKET_FLY_MS, easing: DROP_FX_EASINGS.tactileDrop, fill: 'forwards' }
    )

    await Promise.all([pocketOpen, flyAnim])
    if (!this.isAlive(runId)) return

    // Phase 2: hand off seamlessly to the real chat/folder card inside the pocket so the user sees it briefly.
    inner.style.opacity = ''
    inner.style.visibility = ''
    this.removeGhost()

    const cardHold = this.animateEl(
      inner,
      [
        { transform: 'translate3d(0, 0, 0) scale(1.018)', opacity: 1 },
        { transform: 'translate3d(0, 0, 0) scale(0.992)', opacity: 1, offset: 0.45 },
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 }
      ],
      { duration: TACTILE_POCKET_HOLD_MS, easing: DROP_FX_EASINGS.tactileDrop, fill: 'forwards' }
    )

    await cardHold
    if (!this.isAlive(runId)) return

    // Phase 3: suck the chat card upward into the folder while the pocket snaps shut + bounce + icon pop + count tick.
    const pullY = Math.max(16, Math.round(pocketHeight * 0.65))
    const cardSuck = this.animateEl(
      inner,
      [
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
        { transform: `translate3d(0, -${Math.round(pullY * 0.35)}px, 0) scale(0.9, 0.72)`, opacity: 0.85, offset: 0.42 },
        { transform: `translate3d(0, -${pullY}px, 0) scale(0.62, 0.25)`, opacity: 0 }
      ],
      { duration: TACTILE_POCKET_CLOSE_MS, easing: DROP_FX_EASINGS.tactileSuck, fill: 'forwards' }
    )

    const pocketClose = this.animateEl(
      pocket,
      [
        { height: `${pocketHeight}px`, opacity: 1, marginTop: '3px', marginBottom: '4px' },
        { height: '0px', opacity: 0, marginTop: '0px', marginBottom: '0px' }
      ],
      { duration: TACTILE_POCKET_CLOSE_MS, easing: DROP_FX_EASINGS.tactileSuck, fill: 'forwards' }
    )

    const blockBounce = this.animateEl(
      blockEl,
      [
        { transform: 'scale(1.018)' },
        { transform: 'scale(0.985)', offset: 0.42 },
        { transform: 'scale(1)' }
      ],
      { duration: 300, easing: DROP_FX_EASINGS.springBounce, fill: 'forwards' },
      true
    )

    const iconPop = iconEl
      ? this.animateEl(
          iconEl,
          [
            { transform: 'scale(1.2) rotate(-10deg)' },
            { transform: 'scale(0.94) rotate(4deg)', offset: 0.5 },
            { transform: 'scale(1) rotate(0deg)' }
          ],
          { duration: 320, easing: DROP_FX_EASINGS.springBounce, fill: 'forwards' },
          true
        )
      : Promise.resolve()

    if (countEl) {
      countEl.classList.remove('fx-odometer-in')
      void countEl.offsetWidth
      this.addTransientClass(countEl, 'fx-odometer-in')
    }

    await Promise.all([pocketClose, cardSuck])
    if (!this.isAlive(runId)) return
    this.removePocket()

    await Promise.all([blockBounce, iconPop, this.wait(TACTILE_POCKET_COUNT_MS, runId)])
    if (!this.isAlive(runId)) return
    this.clearClasses()
    this.cancelElementAnimations(blockEl)
    this.cancelElementAnimations(iconEl)
  }
}
