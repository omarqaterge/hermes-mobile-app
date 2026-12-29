// The states the agent's animations are tied to (agent-motion.css draws them; components/AgentMotion.tsx holds the
// shared marks). Each animation starts with its state and stops the moment the state is over; none of them needs a
// timer, a poll or JavaScript on each frame (docs/decisions/redesign-costs-no-speed-or-battery.md).
//
// - The composer's light: a light travels round the text box while Hermux works on this chat, and stands still in
//   amber while it waits for the person (`composerLight`).
// - A step's end: a step seen running that ends draws its tick (or its cross) once (`stepEnd`).
// - A sent message lifts out of the composer once (`noteSent`, `justSent`).
// - The finished turn's one light tick on the phone (`turnTick`).
// - The one thing that moves besides the text box's light (`liveStep`): the newest live thing in the chat (a streaming
//   reply's thinking orb or caret, a running step, a running sub-agent group's line or lanes), so at most two repeating
//   animations show while Hermux works.
// - The vertical process rail (`workRail`): links contiguous thinking and tool steps into a single quiet timeline that
//   stops cleanly before the reply, lighting the active segment in `--accent` (or `--warn` while waiting).
import type { ChatItem } from './store'

export type Light = 'working' | 'waiting' | null

/** The composer's light: working while a turn or the chat's sub-agents run, waiting (amber, still) while Hermux waits
 *  for an answer from the person, otherwise none. */
export function composerLight(running: boolean, subAgentsRun: boolean, waiting: boolean): Light {
  if (waiting && (running || subAgentsRun)) return 'waiting'
  return running || subAgentsRun ? 'working' : null
}

export type StepEnd = 'done' | 'failed' | null

/** How a step that was seen running ended: `done`, `failed`, or null while it runs (or if it was never seen running, so a
 *  step read from history never animates). */
export function stepEnd(wasLive: boolean, live: boolean, failed: boolean): StepEnd {
  if (!wasLive || live) return null
  return failed ? 'failed' : 'done'
}

/** A step runs while its tool streams its arguments or runs. */
export const toolLive = (status: string): boolean => status === 'running' || status === 'generating'

// ── a sent message ──
let sentAt = 0
/** How long after a send the new message still counts as just sent (it mounts within a frame or two). */
export const SENT_WINDOW_MS = 1500

/** The composer sent a message now (Composer.tsx `send`). */
export function noteSent(now = Date.now()): void {
  sentAt = now
}

/** True for the message the composer just sent: it lifts out of the composer once. A message from history, or one shown
 *  after reopening the chat, does not move. */
export function justSent(at: number | undefined, now = Date.now()): boolean {
  if (!sentAt || now - sentAt > SENT_WINDOW_MS) return false
  return at === undefined || at >= sentAt - SENT_WINDOW_MS
}

// ── the finished turn's tick ──
/** One light tick on the phone when a turn finishes on screen: the chat stayed the same, the app is on screen, the phone
 *  is not locked, and the turn ended with an answer (the last item is a reply with text). Never for steps, never twice
 *  for one turn (the caller asks only on the change from running to not running). */
export function turnTick(o: { wasRunning: boolean; running: boolean; sameChat: boolean; visible: boolean; locked: boolean; last?: ChatItem }): boolean {
  if (!o.wasRunning || o.running || !o.sameChat || !o.visible || o.locked) return false
  return o.last?.kind === 'assistant' && Boolean(o.last.text.trim()) && !o.last.streaming
}

// ── the running step that moves ──
/** The index of the one item whose repeating animation runs besides the text box's light: walking back from the newest
 *  item, the first that is live. A streaming reply counts while it shows its thinking orb (a thought, no words yet) or
 *  its caret (words); a running tool only in the turn that runs (after the last message sent); a running sub-agent
 *  group anywhere, by its line's index (`groupOf` gives the group a member belongs to while it runs, else -1). Every
 *  other live thing stands still meanwhile. -1: nothing moves. */
export function liveStep(items: readonly ChatItem[], groupOf: (i: number) => number): number {
  let thisTurn = true
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'user') thisTurn = false
    else if (it.kind === 'assistant' && it.streaming && (it.text || it.reasoning?.trim())) return i
    else if (it.kind === 'tool' && thisTurn && toolLive(it.status)) return i
    else if (it.kind === 'subagent') {
      const g = groupOf(i)
      if (g >= 0) return g
    }
  }
  return -1
}

// ── vertical process rail ──
export type RailPos = 'solo' | 'start' | 'mid' | 'end'

export interface RailInfo {
  /** Rail position on the primary work row at this index (tool, reasoning, sub-group, closed run/turn head). */
  item?: RailPos
  /** Rail position on an open TurnWorkHead sitting above the item at this index. */
  turnHead?: RailPos
  /** Rail position on an open ToolRunHead sitting above the item at this index. */
  runHead?: RailPos
  /** Connects upward to the previous visible `.chat` child (tightens the flex gap so rail segments meet). */
  joinTop?: boolean
  /** Ends a rail run before a non-rail sibling (adds breathing space before the reply). */
  padBottom?: boolean
  /** Primary row is actively running or thinking. */
  active?: boolean
  /** Open run head at this index is actively running. */
  runActive?: boolean
  /** The next row down on the rail is active (lights the outgoing connector into it). */
  activeDown?: boolean
  /** Open turn head's outgoing connector leads into an active step. */
  turnActiveDown?: boolean
  /** Open run head's outgoing connector leads into an active step. */
  runActiveDown?: boolean
  /** Active work is paused waiting for user approval/answer (amber, still). */
  wait?: boolean
}

export interface RailInput {
  turns: {
    heads: ReadonlyMap<number, { open: boolean }>
    hidden: ReadonlySet<number>
    quiet: ReadonlySet<number>
  }
  folds: ReadonlyMap<number, { head: { running: boolean }; open: boolean } | { hidden: true }>
  subs: ReadonlyMap<number, { head: { running: number } } | { hidden: true }>
  waiting?: boolean
  breakAt?: number
}

/** Computes the vertical process rail positions and active-progress links for visible work rows in a chat.
 *  Pure function with no timers: hidden/folded items are skipped, user messages / notices / plain replies / `breakAt`
 *  dividers end a rail run, and an assistant reply with both reasoning and text connects into its reasoning and
 *  terminates the rail before the answer text begins. */
export function workRail(items: readonly ChatItem[], o: RailInput): Map<number, RailInfo> {
  type Part = 'item' | 'turnHead' | 'runHead'
  interface Slot {
    idx: number
    part: Part
    active: boolean
    endsRail: boolean
    newChild: boolean
  }
  const out = new Map<number, RailInfo>()
  const get = (idx: number): RailInfo => {
    let r = out.get(idx)
    if (!r) {
      r = {}
      out.set(idx, r)
    }
    return r
  }
  let group: Slot[] = []
  const flush = () => {
    const n = group.length
    if (n === 0) return
    for (let j = 0; j < n; j++) {
      const s = group[j]
      const pos: RailPos = n === 1 ? 'solo' : j === 0 ? 'start' : j === n - 1 ? 'end' : 'mid'
      const info = get(s.idx)
      info[s.part] = pos
      if (j > 0 && s.newChild) info.joinTop = true
      if (j === n - 1 && !s.endsRail) info.padBottom = true
      if (s.active) {
        if (s.part === 'runHead') info.runActive = true
        else info.active = true
        if (o.waiting) info.wait = true
      }
      if (j < n - 1 && group[j + 1].active) {
        if (s.part === 'turnHead') info.turnActiveDown = true
        else if (s.part === 'runHead') info.runActiveDown = true
        else info.activeDown = true
        if (o.waiting) info.wait = true
      }
    }
    group = []
  }

  for (let i = 0; i < items.length; i++) {
    if (o.breakAt !== undefined && i === o.breakAt) flush()
    const turn = o.turns.heads.get(i)
    if (turn) {
      if (!turn.open) {
        group.push({ idx: i, part: 'item', active: false, endsRail: false, newChild: true })
        continue
      }
      group.push({ idx: i, part: 'turnHead', active: false, endsRail: false, newChild: true })
    } else if (o.turns.hidden.has(i)) {
      continue
    }
    const nc = !turn
    const sub = o.subs.get(i)
    if (sub) {
      if ('head' in sub) group.push({ idx: i, part: 'item', active: sub.head.running > 0, endsRail: false, newChild: nc })
      continue
    }
    const f = o.folds.get(i)
    if (f) {
      if (!('head' in f)) continue
      if (!f.open) {
        group.push({ idx: i, part: 'item', active: f.head.running, endsRail: false, newChild: nc })
        continue
      }
      group.push({ idx: i, part: 'runHead', active: f.head.running, endsRail: false, newChild: nc })
      const it = items[i]
      group.push({ idx: i, part: 'item', active: it.kind === 'tool' && toolLive(it.status), endsRail: false, newChild: false })
      continue
    }
    const it = items[i]
    if (it.kind === 'tool') {
      group.push({ idx: i, part: 'item', active: toolLive(it.status), endsRail: false, newChild: nc })
    } else if (it.kind === 'assistant') {
      const hasReasoning = Boolean(it.reasoning?.trim()) && !o.turns.quiet.has(i)
      const hasText = Boolean(it.text)
      if (hasReasoning) {
        group.push({ idx: i, part: 'item', active: Boolean(it.streaming && !hasText), endsRail: hasText, newChild: nc })
        if (hasText) flush()
      } else {
        flush()
      }
    } else {
      flush()
    }
  }
  flush()
  return out
}
