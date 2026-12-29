// The states the agent's animations are tied to (agentmotion.ts): each starts with its state and stops with it.
import { expect, test } from 'vitest'
import { composerLight, justSent, liveStep, noteSent, SENT_WINDOW_MS, stepEnd, toolLive, turnTick, workRail, type RailInput } from './agentmotion'
import { foldMap } from './fold'
import type { ChatItem } from './store'

test('the composer light: working while a turn or sub-agents run, amber and still while Hermux waits, none at rest', () => {
  expect(composerLight(false, false, false)).toBe(null)
  expect(composerLight(true, false, false)).toBe('working')
  expect(composerLight(false, true, false)).toBe('working')
  expect(composerLight(true, false, true)).toBe('waiting')
  expect(composerLight(false, true, true)).toBe('waiting')
  // A request left over after the turn ended lights nothing: the light is tied to the turn.
  expect(composerLight(false, false, true)).toBe(null)
})

test('a step ends once: only a step seen running animates its tick or its cross', () => {
  expect(stepEnd(true, true, false)).toBe(null) // still running
  expect(stepEnd(true, false, false)).toBe('done')
  expect(stepEnd(true, false, true)).toBe('failed')
  expect(stepEnd(false, false, false)).toBe(null) // from history: never seen running
  expect(stepEnd(false, false, true)).toBe(null)
  expect(toolLive('running') && toolLive('generating')).toBe(true)
  expect(toolLive('done') || toolLive('error')).toBe(false)
})

test('a sent message lifts once, just after the send; history does not move', () => {
  const t = 1_000_000
  expect(justSent(t, t)).toBe(false) // nothing sent yet
  noteSent(t)
  expect(justSent(t + 10, t + 50)).toBe(true)
  expect(justSent(undefined, t + 50)).toBe(true)
  expect(justSent(t - 10 * SENT_WINDOW_MS, t + 50)).toBe(false) // an older message mounting now (a window drawn)
  expect(justSent(t + 10, t + SENT_WINDOW_MS + 1)).toBe(false) // too late: a chat reopened later
})

const reply = (text: string, streaming = false): ChatItem => ({ kind: 'assistant', id: 'a', text, reasoning: '', streaming }) as ChatItem

test('the finished turn ticks once, on screen, unlocked, with an answer; never while it runs or for another chat', () => {
  const base = { wasRunning: true, running: false, sameChat: true, visible: true, locked: false, last: reply('Done.') }
  expect(turnTick(base)).toBe(true)
  expect(turnTick({ ...base, running: true })).toBe(false) // still running: steps never tick
  expect(turnTick({ ...base, wasRunning: false })).toBe(false) // nothing ended
  expect(turnTick({ ...base, sameChat: false })).toBe(false) // another chat opened
  expect(turnTick({ ...base, visible: false })).toBe(false) // the app is away
  expect(turnTick({ ...base, locked: true })).toBe(false) // over the lock screen
  expect(turnTick({ ...base, last: reply('  ') })).toBe(false) // no answer (stopped)
  expect(turnTick({ ...base, last: { kind: 'notice', id: 'n', level: 'error', text: 'failed' } as ChatItem })).toBe(false)
})

test('one thing moves besides the light: the newest live item; older live things stand still', () => {
  const tool = (id: string, status: string): ChatItem => ({ kind: 'tool', id, name: 'terminal', status }) as unknown as ChatItem
  const user = { kind: 'user', id: 'u', text: 'go' } as ChatItem
  const reply = (text: string, reasoning = '', streaming = true): ChatItem => ({ kind: 'assistant', id: 'r', text, reasoning, streaming }) as unknown as ChatItem
  const sub = { kind: 'subagent', id: 's' } as unknown as ChatItem
  const none = () => -1
  expect(liveStep([user, tool('a', 'running'), tool('b', 'running')], none)).toBe(2)
  expect(liveStep([user, tool('a', 'running'), tool('b', 'done')], none)).toBe(1)
  expect(liveStep([user, tool('a', 'done')], none)).toBe(-1)
  expect(liveStep([tool('old', 'running'), user, tool('a', 'done')], none)).toBe(-1) // an earlier turn's card never moves
  // A streaming reply moves while it shows its orb (a thought) or its caret (words); an empty one shows nothing.
  expect(liveStep([user, tool('a', 'running'), reply('', 'hmm')], none)).toBe(2)
  expect(liveStep([user, tool('a', 'running'), reply('Hello')], none)).toBe(2)
  expect(liveStep([user, tool('a', 'running'), reply('')], none)).toBe(1)
  expect(liveStep([user, reply('done', '', false)], none)).toBe(-1)
  // A running sub-agent group moves by its line's index, in any turn, unless something newer is live.
  const group = (i: number) => (i === 1 ? 1 : -1)
  expect(liveStep([user, sub, reply('on its way', '', false)], group)).toBe(1)
  expect(liveStep([user, sub, user, reply('', 'thinking')], group)).toBe(3)
  expect(liveStep([user, sub, user, tool('a', 'running')], group)).toBe(3)
  expect(liveStep([user, sub, user, reply('done', '', false)], group)).toBe(1)
})

test('workRail: links thinking and tool steps into a timeline that stops before the reply and lights active progress', () => {
  const empty: RailInput = {
    turns: { heads: new Map(), hidden: new Set(), quiet: new Set() },
    folds: new Map(),
    subs: new Map()
  }
  const user = (id: string): ChatItem => ({ kind: 'user', id, text: 'hi' }) as ChatItem
  const tool = (id: string, status: string): ChatItem => ({ kind: 'tool', id, name: 'terminal', status }) as unknown as ChatItem
  const asst = (id: string, text: string, reasoning = '', streaming = false): ChatItem =>
    ({ kind: 'assistant', id, text, reasoning, streaming }) as ChatItem

  // Plain Q&A: no rail on any item.
  expect(workRail([user('u1'), asst('a1', 'hello')], empty).size).toBe(0)

  // Thinking-only + answer in one assistant item: solo rail ending before .md (no padBottom needed).
  const single = workRail([user('u1'), asst('a1', 'hello', 'hmm')], empty)
  expect(single.get(1)).toEqual({ item: 'solo' })

  // Multi-step live sequence: thought -> done tool -> running tool.
  const live = workRail([user('u1'), asst('r1', '', 'plan'), tool('t1', 'done'), tool('t2', 'running')], empty)
  expect(live.get(1)).toEqual({ item: 'start' })
  expect(live.get(2)).toEqual({ item: 'mid', joinTop: true, activeDown: true })
  expect(live.get(3)).toEqual({ item: 'end', joinTop: true, padBottom: true, active: true })

  // Waiting for user approval marks the active step and incoming connector with wait (amber, still).
  const waiting = workRail([user('u1'), tool('t1', 'done'), tool('t2', 'running')], { ...empty, waiting: true })
  expect(waiting.get(1)).toEqual({ item: 'start', activeDown: true, wait: true })
  expect(waiting.get(2)).toEqual({ item: 'end', joinTop: true, padBottom: true, active: true, wait: true })

  // Final answer with its own reasoning connects from the tools above and terminates before the answer text.
  const settled = workRail([user('u1'), tool('t1', 'done'), asst('a1', 'Done.', 'checked')], empty)
  expect(settled.get(1)).toEqual({ item: 'start' })
  expect(settled.get(2)).toEqual({ item: 'end', joinTop: true })

  // Open tool run connects its head down through its expanded tools; breakAt splits across "New Messages".
  const openRun = workRail(
    [user('u1'), tool('t1', 'done'), tool('t2', 'done'), asst('a1', 'All done.')],
    {
      ...empty,
      folds: new Map<number, { head: { running: boolean }; open: boolean } | { hidden: true }>([
        [1, { head: { running: false }, open: true }]
      ])
    }
  )
  expect(openRun.get(1)).toEqual({ runHead: 'start', item: 'mid' })
  expect(openRun.get(2)).toEqual({ item: 'end', joinTop: true, padBottom: true })
  expect(openRun.get(3)).toBeUndefined()

  const broken = workRail([tool('t1', 'done'), tool('t2', 'done')], { ...empty, breakAt: 1 })
  expect(broken.get(0)).toEqual({ item: 'solo', padBottom: true })
  expect(broken.get(1)).toEqual({ item: 'solo', padBottom: true })
})

test('workRail: closed Worked, ToolRun, and SubGroup tabs stay solo when alone and connect only to visible adjacent rail rows', () => {
  const user = (id: string): ChatItem => ({ kind: 'user', id, text: 'hi' }) as ChatItem
  const tool = (id: string, status: 'done' | 'running'): ChatItem => ({ kind: 'tool', id, name: 'terminal', status }) as unknown as ChatItem
  const asst = (id: string, text: string, reasoning = ''): ChatItem =>
    ({ kind: 'assistant', id, text, reasoning, streaming: false }) as ChatItem
  const sub = (id: string): ChatItem => ({ kind: 'subagent', id }) as ChatItem

  // Closed TurnWorkHead (turnFoldMap puts w.head in both heads and hidden): solo rail node, no dangling connector.
  const turnItems = [user('u1'), tool('t1', 'done'), tool('t2', 'done'), asst('a1', 'Done.', 'checked')]
  const closedTurnRail = workRail(turnItems, {
    turns: { heads: new Map([[1, { open: false }]]), hidden: new Set([1, 2]), quiet: new Set([3]) },
    folds: new Map(),
    subs: new Map()
  })
  expect(closedTurnRail.get(1)).toEqual({ item: 'solo', padBottom: true })
  expect(closedTurnRail.get(2)).toBeUndefined()
  expect(closedTurnRail.get(3)).toBeUndefined()

  // Opening Worked #s connects turnHead down through its revealed steps and final reasoning.
  const openTurnRail = workRail(turnItems, {
    turns: { heads: new Map([[1, { open: true }]]), hidden: new Set(), quiet: new Set() },
    folds: new Map(),
    subs: new Map()
  })
  expect(openTurnRail.get(1)).toEqual({ turnHead: 'start', item: 'mid' })
  expect(openTurnRail.get(2)).toEqual({ item: 'mid', joinTop: true })
  expect(openTurnRail.get(3)).toEqual({ item: 'end', joinTop: true })

  // Closed finished ToolRunHead followed by a plain reply: solo (no line under the circle).
  const doneRunItems = [user('u1'), tool('t1', 'done'), tool('t2', 'done'), tool('t3', 'done'), asst('a1', 'Done.')]
  const doneRunRail = workRail(doneRunItems, {
    turns: { heads: new Map(), hidden: new Set(), quiet: new Set() },
    folds: foldMap(doneRunItems, new Set()),
    subs: new Map()
  })
  expect(doneRunRail.get(1)).toEqual({ item: 'solo', padBottom: true })
  expect(doneRunRail.get(2)).toBeUndefined()
  expect(doneRunRail.get(3)).toBeUndefined()

  // Closed running ToolRunHead keeps the last running tool visible below it, so it connects start -> end.
  const liveRunItems = [user('u1'), tool('t1', 'done'), tool('t2', 'done'), tool('t3', 'running')]
  const liveRunRail = workRail(liveRunItems, {
    turns: { heads: new Map(), hidden: new Set(), quiet: new Set() },
    folds: foldMap(liveRunItems, new Set()),
    subs: new Map()
  })
  expect(liveRunRail.get(1)).toEqual({ item: 'start', active: true, activeDown: true })
  expect(liveRunRail.get(2)).toBeUndefined()
  expect(liveRunRail.get(3)).toEqual({ item: 'end', joinTop: true, padBottom: true, active: true })

  // Closed solo SubGroupHead (working): solo rail node with active circle and no dangling line.
  const subRail = workRail([user('u1'), sub('s1')], {
    turns: { heads: new Map(), hidden: new Set(), quiet: new Set() },
    folds: new Map(),
    subs: new Map([[1, { head: { running: 1 } }]])
  })
  expect(subRail.get(1)).toEqual({ item: 'solo', padBottom: true, active: true })
})

test('solo rail rows omit the vertical ::before line so closed solo work tabs show only a clean circle', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8')
  expect(css).toMatch(/\.rail-row\[data-rail='solo'\]::before\s*\{\s*content:\s*none;\s*\}/)
  expect(css).toMatch(/\.rail-row\[data-rail='start'\]::before\s*\{[^}]*top:\s*var\(--rail-y\);[^}]*bottom:\s*0;/)
})

test('rail line and circles share exact border-box integer centering across every rail row variant', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8')
  const block = (sel: string): string => {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    const re = new RegExp(String.raw`(?:^|[}\n])\s*` + escaped + String.raw`\s*\{([^}]*)\}`, 'g')
    const matches = [...css.matchAll(re)].map(m => m[1])
    expect(matches.length, `missing CSS rule for ${sel}`).toBeGreaterThan(0)
    return matches.join('\n')
  }
  const px = (body: string, prop: string): number => {
    const m = body.match(new RegExp(String.raw`(?:^|[;\s])` + prop + String.raw`\s*:\s*(-?\d+(?:\.\d+)?)px`))
    expect(m, `missing ${prop} in rule`).not.toBeNull()
    return Number(m![1])
  }

  const base = block('.rail-row')
  const railX = px(base, '--rail-x')
  const railW = px(base, '--rail-w')
  const railNode = px(base, '--rail-node')
  const defaultY = px(base, '--rail-y')
  // Even integer widths around an integer axis prevent subpixel drift on high-DPR Android screens.
  expect(Number.isInteger(railX)).toBe(true)
  expect(railW % 2).toBe(0)
  expect(railNode % 2).toBe(0)

  // Pseudo-elements do not inherit `* { box-sizing: border-box }`: both ::before and ::after must declare it explicitly.
  const lineRule = block('.rail-row::before')
  const nodeRule = block('.rail-row::after')
  expect(lineRule).toMatch(/box-sizing:\s*border-box;/)
  expect(nodeRule).toMatch(/box-sizing:\s*border-box;/)
  expect(lineRule).toMatch(/z-index:\s*0;/)
  expect(nodeRule).toMatch(/z-index:\s*1;/)
  expect(lineRule).toMatch(/inset-inline-start:\s*calc\(var\(--rail-x\)\s*-\s*var\(--rail-w\)\s*\/\s*2\);/)
  expect(lineRule).toMatch(/width:\s*var\(--rail-w\);/)
  expect(nodeRule).toMatch(/inset-inline-start:\s*calc\(var\(--rail-x\)\s*-\s*var\(--rail-node\)\s*\/\s*2\);/)
  expect(nodeRule).toMatch(/top:\s*calc\(var\(--rail-y\)\s*-\s*var\(--rail-node\)\s*\/\s*2\);/)
  expect(nodeRule).toMatch(/width:\s*var\(--rail-node\);/)
  expect(nodeRule).toMatch(/height:\s*var\(--rail-node\);/)
  expect(nodeRule).toMatch(/background:\s*var\(--bg\);/)

  // Reasoning rows: centered dot on same axis, opaque background (no line bleed-through), cancels .msg.assistant 2px padding.
  const reasoning = block('.reasoning.rail-row')
  const reasoningNode = px(reasoning, '--rail-node')
  const reasoningY = px(reasoning, '--rail-y')
  expect(reasoningNode % 2).toBe(0)
  const reasoningAfter = block('.reasoning.rail-row::after')
  expect(reasoningAfter).toMatch(/border-width:\s*0;/)
  expect(reasoningAfter).not.toMatch(/opacity:/)
  const assistant = block('.msg.assistant')
  const assistantPadX = Number(assistant.match(/padding:\s*0\s+(\d+)px/)?.[1])
  const assistantReasoning = block('.msg.assistant > .reasoning.rail-row')
  const assistantPull = px(assistantReasoning, 'margin-inline-start')
  expect(assistantPadX + assistantPull).toBe(0)

  // Error and risk tool boxes: margin-inline-start + 1px border shifts padding box; --rail-x override must return to railX.
  const errRisk = block('.tool.rail-row.tool-error, .tool.rail-row.tool-risk')
  const errMarginStart = px(errRisk, 'margin-inline-start')
  const errRailX = px(errRisk, '--rail-x')
  const errBorder = Number(block('.tool-error').match(/border:\s*(\d+)px\s+solid/)?.[1])
  const riskBorder = Number(block('.tool-risk').match(/border:\s*(\d+)px\s+solid/)?.[1])
  expect(errBorder).toBe(1)
  expect(riskBorder).toBe(1)
  expect(errMarginStart + errBorder + errRailX).toBe(railX)

  // Verify every row variant's line center and node center match railX in chat content coordinates.
  const variants = [
    { name: 'turn-work / tool-run / sub-group', padBoxX: 0, localRailX: railX, nodeW: railNode, railY: px(block('.tool-run.rail-row, .turn-work.rail-row'), '--rail-y') },
    { name: 'tool (normal)', padBoxX: 0, localRailX: railX, nodeW: railNode, railY: defaultY },
    { name: 'tool-error / tool-risk', padBoxX: errMarginStart + errBorder, localRailX: errRailX, nodeW: railNode, railY: defaultY },
    { name: 'reasoning (in .msg.assistant)', padBoxX: assistantPadX + assistantPull, localRailX: railX, nodeW: reasoningNode, railY: reasoningY },
    { name: 'reasoning (standalone)', padBoxX: 0, localRailX: railX, nodeW: reasoningNode, railY: reasoningY }
  ]
  for (const v of variants) {
    const lineLeft = v.padBoxX + v.localRailX - railW / 2
    const lineCenter = lineLeft + railW / 2
    const nodeLeft = v.padBoxX + v.localRailX - v.nodeW / 2
    const nodeCenter = nodeLeft + v.nodeW / 2
    const nodeTop = v.railY - v.nodeW / 2
    const nodeCenterY = nodeTop + v.nodeW / 2
    expect(lineCenter, `${v.name} line X`).toBe(railX)
    expect(nodeCenter, `${v.name} node X`).toBe(railX)
    expect(nodeCenterY, `${v.name} node Y`).toBe(v.railY)
    expect(Number.isInteger(lineLeft), `${v.name} lineLeft integer`).toBe(true)
    expect(Number.isInteger(nodeLeft), `${v.name} nodeLeft integer`).toBe(true)
    expect(Number.isInteger(nodeTop), `${v.name} nodeTop integer`).toBe(true)
  }

  // Error/risk vertical seam: margin-top (2px) + border-top (1px) = 3px must match ::before top/bottom/height extension.
  const errMarginTop = px(errRisk, 'margin-top')
  const errMarginBottom = px(errRisk, 'margin-bottom')
  expect(px(block(".tool.rail-row.tool-error[data-rail='mid']::before, .tool.rail-row.tool-risk[data-rail='mid']::before"), 'top')).toBe(-(errMarginTop + errBorder))
  expect(px(block(".tool.rail-row.tool-error[data-rail='mid']::before, .tool.rail-row.tool-risk[data-rail='mid']::before"), 'bottom')).toBe(-(errMarginBottom + errBorder))
  expect(px(block(".tool.rail-row.tool-error[data-rail='start']::before, .tool.rail-row.tool-risk[data-rail='start']::before"), 'bottom')).toBe(-(errMarginBottom + errBorder))
  const errEnd = block(".tool.rail-row.tool-error[data-rail='end']::before, .tool.rail-row.tool-risk[data-rail='end']::before")
  expect(px(errEnd, 'top')).toBe(-(errMarginTop + errBorder))
  expect(errEnd).toMatch(new RegExp(String.raw`height:\s*calc\(var\(--rail-y\)\s*\+\s*` + `${errMarginTop + errBorder}` + String.raw`px\);`))
})
