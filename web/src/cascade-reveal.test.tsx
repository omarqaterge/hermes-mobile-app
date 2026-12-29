// @vitest-environment happy-dom
// Sequential Crisp Cascade 0.85x reveal tests for Worked #s, ToolRun, SubGroupRows, Reasoning, ToolCard, and TurnChangesCard.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { setState, type ChatItem } from './store'
import { noteEvent, resetSubAgents } from './subagents'

vi.mock('./bridge', async importOriginal => {
  const actual = await importOriginal<typeof import('./bridge')>()
  return { ...actual, haptic: () => {}, copyText: vi.fn(async () => {}) }
})

vi.mock('./api', () => ({
  api: vi.fn(async () => ({}))
}))

import { Chat } from './App'
import { ItemView, ToolCard } from './components/ChatItems'
import { SubGroupRows } from './components/SubAgents'
import { TurnChangesCard } from './components/Changes'

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  resetSubAgents()
  document.documentElement.dataset.motion = 'full'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  setState({ active: null, opening: null, preview: null, requests: [] })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.motion
})

function mountChat(items: ChatItem[], storedId = 'chat-cascade') {
  setState({
    active: {
      storedId,
      runtimeId: `rt-${storedId}`,
      profile: 'default',
      title: 'Cascade test',
      items,
      info: {},
      running: false,
      status: '',
      usage: null,
      tps: null,
      turnStart: null,
      ctx: null,
      todos: [],
      openAssistantId: null,
      attachments: [],
      goal: null
    }
  })
}

const cascadeIdxOf = (el: Element): string => (el as HTMLElement).style.getPropertyValue('--cascade-i').trim()

test('Worked #s assigns sequential --cascade-i with no gaps across folded ToolRun members, then ToolRun cascades sub-items', async () => {
  const items: ChatItem[] = [
    { kind: 'user', id: 'u1', text: 'Inspect files', at: 1000 },
    { kind: 'assistant', id: 'a-think', text: '', reasoning: 'Planning the inspection.', streaming: false },
    { kind: 'tool', id: 't1', name: 'read_file', args: { path: 'a.ts' }, resultText: 'a', status: 'done', duration: 0.2 },
    { kind: 'tool', id: 't2', name: 'read_file', args: { path: 'b.ts' }, resultText: 'b', status: 'done', duration: 0.3 },
    { kind: 'tool', id: 't3', name: 'read_file', args: { path: 'c.ts' }, resultText: 'c', status: 'done', duration: 0.4 },
    { kind: 'assistant', id: 'a-mid', text: 'Files read, running tests.', reasoning: '', streaming: false },
    { kind: 'tool', id: 't4', name: 'terminal', args: { command: 'npm test' }, resultText: 'ok', status: 'done', duration: 1.2 },
    { kind: 'assistant', id: 'a-final', text: 'All checked.', reasoning: 'Final summary thought.', streaming: false, at: 5000 }
  ]
  mountChat(items)
  await act(async () => root.render(<Chat onPick={() => {}} />))

  // Closed by default: solo rail node (clean circle, no vertical stem) and no turn-reveal or cascade-sub items mounted.
  const turnBtn = host.querySelector('button.turn-work') as HTMLButtonElement | null
  expect(turnBtn).not.toBeNull()
  expect(turnBtn!.getAttribute('aria-expanded')).toBe('false')
  expect(turnBtn!.getAttribute('data-rail')).toBe('solo')
  expect(host.querySelectorAll('.turn-reveal')).toHaveLength(0)
  expect(host.querySelectorAll('.cascade-sub')).toHaveLength(0)

  // Open Worked #s: TurnWorkHead draws its downward stem first (.cascade-rail-head), then visible revealed items are
  // [a-think (0), ToolRunHead (1), a-mid (2), terminal t4 (3), final Reasoning (4)].
  // Folded tool-run members t2 and t3 stay hidden and do not leave timing gaps.
  await act(async () => turnBtn!.click())
  expect(turnBtn!.getAttribute('data-rail')).toBe('start')
  expect(turnBtn!.classList.contains('cascade-rail-head')).toBe(true)
  const turnReveals = Array.from(host.querySelectorAll('.turn-reveal'))
  expect(turnReveals.map(cascadeIdxOf)).toEqual(['0', '1', '2', '3', '4'])

  // Rail-bearing wrappers get .rail-reveal (stationary box so vertical rail segments stay joined); plain text a-mid does not.
  expect(turnReveals[0].classList.contains('rail-reveal')).toBe(true)
  expect(turnReveals[1].classList.contains('rail-reveal')).toBe(true)
  expect(turnReveals[2].classList.contains('rail-reveal')).toBe(false)
  expect(turnReveals[3].classList.contains('rail-reveal')).toBe(true)

  // Matching rail rows get .cascade-rail (+ half-segment start/end modifiers) with the exact same --cascade-i.
  const railRows = Array.from(host.querySelectorAll('.rail-row.cascade-rail'))
  expect(railRows).toHaveLength(4)
  for (const row of railRows) {
    const owner = row.classList.contains('turn-reveal') ? row : row.closest('.turn-reveal')
    expect(owner).not.toBeNull()
    expect(cascadeIdxOf(row)).toBe(cascadeIdxOf(owner!))
  }
  // Rail segment geometry classes match data-rail positions: a-think (mid), ToolRunHead (end before a-mid), t4 (start), final Reasoning (end).
  expect(railRows[0].getAttribute('data-rail')).toBe('mid')
  expect(railRows[1].getAttribute('data-rail')).toBe('end')
  expect(railRows[1].classList.contains('cascade-rail-end')).toBe(true)
  expect(railRows[2].getAttribute('data-rail')).toBe('start')
  expect(railRows[2].classList.contains('cascade-rail-start')).toBe(true)
  expect(railRows[3].getAttribute('data-rail')).toBe('end')
  expect(railRows[3].classList.contains('cascade-rail-end')).toBe(true)

  // Final answer message itself is not wrapped in .turn-reveal (only its newly revealed Reasoning is).
  const allMsgs = Array.from(host.querySelectorAll('.msg.assistant'))
  const finalMsg = allMsgs[allMsgs.length - 1]!
  expect(finalMsg.textContent).toContain('All checked.')
  expect(finalMsg.classList.contains('turn-reveal')).toBe(false)
  expect(finalMsg.parentElement?.classList.contains('turn-reveal')).toBe(false)

  // Expand the folded ToolRun (3 read_file calls): ToolRunHead extends its downward stem (.cascade-rail-head.cascade-rail-extend)
  // without replaying .cascade-rail, and revealed members mount with stationary .cascade-sub.rail-reveal indices 0, 1, 2.
  const runBtn = host.querySelector('button.tool-run') as HTMLButtonElement | null
  expect(runBtn).not.toBeNull()
  expect(runBtn!.getAttribute('aria-expanded')).toBe('false')
  await act(async () => runBtn!.click())
  expect(runBtn!.getAttribute('aria-expanded')).toBe('true')
  expect(runBtn!.getAttribute('data-rail')).toBe('mid')
  expect(runBtn!.classList.contains('cascade-rail-head')).toBe(true)
  expect(runBtn!.classList.contains('cascade-rail-extend')).toBe(true)
  expect(runBtn!.classList.contains('cascade-rail')).toBe(false)

  const runSubs = Array.from(host.querySelectorAll('.cascade-sub'))
  expect(runSubs.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
  expect(runSubs.every(el => el.classList.contains('rail-reveal'))).toBe(true)
  // Each revealed tool card inside the run gets matching rail cascade indices, with the last card marked cascade-rail-end.
  const runToolRails = runSubs.map(el => el.querySelector('.tool.rail-row.cascade-rail')).filter(Boolean) as Element[]
  expect(runToolRails.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
  expect(runToolRails[0].getAttribute('data-rail')).toBe('mid')
  expect(runToolRails[1].getAttribute('data-rail')).toBe('mid')
  expect(runToolRails[2].getAttribute('data-rail')).toBe('end')
  expect(runToolRails[2].classList.contains('cascade-rail-end')).toBe(true)

  // Closing the ToolRun hides its members again and does not replay .cascade-rail or .cascade-rail-head on ToolRunHead.
  await act(async () => runBtn!.click())
  expect(host.querySelectorAll('.cascade-sub')).toHaveLength(0)
  expect(runBtn!.classList.contains('cascade-rail-head')).toBe(false)
  expect(runBtn!.classList.contains('cascade-rail')).toBe(false)

  // Closing Worked #s removes .cascade-rail-head and returns it to solo.
  await act(async () => turnBtn!.click())
  expect(turnBtn!.getAttribute('data-rail')).toBe('solo')
  expect(turnBtn!.classList.contains('cascade-rail-head')).toBe(false)
})

test('Reasoning keeps body unmounted while closed and cascades rendered Markdown blocks sequentially on open', async () => {
  const reasoning = [
    '## Plan',
    '',
    'First paragraph.',
    '',
    'Second paragraph.',
    '',
    '- bullet one',
    '- bullet two',
    '',
    '```ts',
    'const x = 1',
    '```'
  ].join('\n')
  const item: Extract<ChatItem, { kind: 'assistant' }> = {
    kind: 'assistant',
    id: 'a-r',
    text: 'Done.',
    reasoning,
    streaming: false
  }
  await act(async () => root.render(<ItemView item={item} />))

  // Closed by default: unmounted.
  expect(host.querySelector('.reasoning-body')).toBeNull()

  const head = host.querySelector('.reasoning-head') as HTMLButtonElement
  await act(async () => head.click())

  const md = host.querySelector('.reasoning-body > .md')!
  expect(md).not.toBeNull()
  const blocks = Array.from(md.children)
  expect(blocks.length).toBe(5)
  expect(blocks.every(b => b.classList.contains('cascade-sub'))).toBe(true)
  expect(blocks.map(cascadeIdxOf)).toEqual(['0', '1', '2', '3', '4'])
})

test('ToolCard keeps body unmounted while closed and cascades sections sequentially on open', async () => {
  const item: Extract<ChatItem, { kind: 'tool' }> = {
    kind: 'tool',
    id: 'tool-1',
    name: 'terminal',
    risk: 'Runs shell command',
    args: { command: 'echo hi' },
    summary: 'Printed greeting',
    resultText: 'hi',
    status: 'done',
    duration: 0.4
  }
  await act(async () => root.render(<ToolCard item={item} />))

  expect(host.querySelector('.tool-body')).toBeNull()

  const head = host.querySelector('.tool-head') as HTMLButtonElement
  await act(async () => head.click())

  const body = host.querySelector('.tool-body')!
  expect(body).not.toBeNull()
  const subs = Array.from(body.querySelectorAll('.cascade-sub'))
  expect(subs.map(cascadeIdxOf)).toEqual(['0', '1', '2', '3'])
})

test('ToolCard todo steps cascade each list item sequentially on open', async () => {
  const item: Extract<ChatItem, { kind: 'tool' }> = {
    kind: 'tool',
    id: 'todo-1',
    name: 'todo',
    args: {
      todos: [
        { content: 'Step one', status: 'completed' },
        { content: 'Step two', status: 'in_progress' },
        { content: 'Step three', status: 'pending' }
      ]
    },
    status: 'done'
  }
  await act(async () => root.render(<ToolCard item={item} />))
  expect(host.querySelector('.tool-body')).toBeNull()

  await act(async () => (host.querySelector('.tool-head') as HTMLButtonElement).click())
  const lis = Array.from(host.querySelectorAll('.tool-steps li'))
  expect(lis).toHaveLength(3)
  expect(lis.every(li => li.classList.contains('cascade-sub'))).toBe(true)
  expect(lis.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
})

test('SubGroupRows gives each SubRow .cascade-sub with sequential --cascade-i', async () => {
  noteEvent('chatS', 'subagent.start', { subagent_id: 'sa1', goal: 'First worker' })
  noteEvent('chatS', 'subagent.start', { subagent_id: 'sa2', goal: 'Second worker' })
  noteEvent('chatS', 'subagent.start', { subagent_id: 'sa3', goal: 'Third worker' })
  await act(async () =>
    root.render(
      <SubGroupRows
        chat="chatS"
        keys={['sa1', 'sa2', 'sa3']}
        items={[
          { kind: 'subagent', id: 's1', agent: 'sa1', goal: 'First worker', status: 'done', tools: 1 },
          { kind: 'subagent', id: 's2', agent: 'sa2', goal: 'Second worker', status: 'done', tools: 2 },
          { kind: 'subagent', id: 's3', agent: 'sa3', goal: 'Third worker', status: 'done', tools: 3 }
        ]}
      />
    )
  )
  const rows = Array.from(host.querySelectorAll('.sub-row'))
  expect(rows).toHaveLength(3)
  expect(rows.every(r => r.classList.contains('cascade-sub'))).toBe(true)
  expect(rows.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
})

test('Standalone ToolRunHead draws its downward stem from solo to start when expanded', async () => {
  // Turn without a final answer stays unfolded so ToolRunHead renders standalone as a solo rail node.
  const items: ChatItem[] = [
    { kind: 'user', id: 'u1', text: 'Read files', at: 1000 },
    { kind: 'tool', id: 't1', name: 'read_file', args: { path: 'a.ts' }, resultText: 'a', status: 'done', duration: 0.2 },
    { kind: 'tool', id: 't2', name: 'read_file', args: { path: 'b.ts' }, resultText: 'b', status: 'done', duration: 0.3 },
    { kind: 'tool', id: 't3', name: 'read_file', args: { path: 'c.ts' }, resultText: 'c', status: 'done', duration: 0.4 }
  ]
  mountChat(items, 'chat-standalone-run')
  await act(async () => root.render(<Chat onPick={() => {}} />))

  const runBtn = host.querySelector('button.tool-run') as HTMLButtonElement | null
  expect(runBtn).not.toBeNull()
  expect(runBtn!.getAttribute('data-rail')).toBe('solo')
  expect(runBtn!.classList.contains('cascade-rail-head')).toBe(false)

  await act(async () => runBtn!.click())
  expect(runBtn!.getAttribute('data-rail')).toBe('start')
  expect(runBtn!.classList.contains('cascade-rail-head')).toBe(true)
  expect(runBtn!.classList.contains('cascade-rail-extend')).toBe(false)
  const toolRails = Array.from(host.querySelectorAll('.tool.rail-row.cascade-rail'))
  expect(toolRails.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
  expect(toolRails[2].classList.contains('cascade-rail-end')).toBe(true)
})

test('TurnChangesCard keeps file list unmounted while closed and cascades rows sequentially on open', async () => {
  const changes = {
    added: 12,
    removed: 4,
    files: [
      { path: 'web/src/motion.css', added: 8, removed: 2, diffs: ['+a'], rewritten: false },
      { path: 'web/src/motion.ts', added: 4, removed: 2, diffs: ['+b'], rewritten: false }
    ]
  }
  await act(async () => root.render(<TurnChangesCard changes={changes} />))
  expect(host.querySelector('.turn-changes-list')).toBeNull()

  const head = host.querySelector('.turn-changes-head') as HTMLButtonElement
  await act(async () => head.click())

  const subs = Array.from(host.querySelectorAll('.turn-changes-list .cascade-sub'))
  expect(subs).toHaveLength(3)
  expect(subs.map(cascadeIdxOf)).toEqual(['0', '1', '2'])
})
