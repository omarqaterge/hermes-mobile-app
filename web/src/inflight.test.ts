// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { applyInflight, finalTailForTurn, stripShownAssistant } from './inflight'
import { hydrate, type ChatItem } from './store'

const apiMock = vi.hoisted(() => ({
  api: vi.fn()
}))

vi.mock('./api', async original => ({
  ...(await original<typeof import('./api')>()),
  api: apiMock.api
}))

describe('stripShownAssistant', () => {
  test('strips multi-step tool commentary joined by blank lines (the mid-turn reconnect copy bug)', () => {
    const s1 = "I'll start by loading the relevant skills and checking the current state of both ends."
    const s2 = 'Current pipeline confirmed: phone-side listener -> executor -> VPS bridge.'
    const s3 = 'Phone side stopped. Copying the working state, session and code to the VPS.'
    const flat = `${s1}\n\n${s2}\n\n${s3}`
    expect(stripShownAssistant(flat, [s1, s2, s3])).toBe('')
    expect(stripShownAssistant(`${flat}\n\nNow verifying the VPS copy `, [s1, s2, s3])).toBe('Now verifying the VPS copy ')
  })

  test('handles DB running ahead of inflight (parallel REST fetch captured more text than inflight)', () => {
    const s1 = 'Checking files.'
    const s2 = 'Found two issues and patching them now.'
    expect(stripShownAssistant(`${s1}\n\nFound two`, [s1, s2])).toBe('')
  })

  test('strips stored segments when pagination cut off the start of the turn', () => {
    const s1 = 'First paragraph on an earlier page.'
    const s2 = 'Second paragraph visible on this page.'
    const s3 = 'Third paragraph visible on this page.'
    const flat = `${s1}\n\n${s2}\n\n${s3}`
    expect(stripShownAssistant(flat, [s2, s3], true)).toBe('')
    expect(stripShownAssistant(`${flat}\n\nFourth paragraph streaming`, [s2, s3], true)).toBe('Fourth paragraph streaming')
  })

  test('keeps a genuinely repeated second segment while stripping the already-stored first one', () => {
    expect(stripShownAssistant('Checking…\n\nChecking…', ['Checking…'])).toBe('Checking…')
    expect(stripShownAssistant('Checking…\n\nChecking…', ['Checking…', 'Checking…'])).toBe('')
  })

  test('does not false-match a short word inside a new streamed sentence', () => {
    expect(stripShownAssistant('Here is the result:\n\nOK\n\nAll tests pass.', ['OK'])).toBe(
      'Here is the result:\n\nOK\n\nAll tests pass.'
    )
  })
})

describe('applyInflight', () => {
  test('multi-step running turn with stored user + commentary adds nothing when no new text streamed yet', () => {
    const items = hydrate([
      { role: 'user', text: 'Move trading bot to VPS', row_id: 1 },
      { role: 'assistant', text: 'Step one.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'c1' },
      { role: 'assistant', text: 'Step two.', row_id: 3 },
      { role: 'tool', name: 'terminal', tool_call_id: 'c2' },
      { role: 'assistant', text: 'Step three.', row_id: 4 },
      { role: 'tool', name: 'patch', tool_call_id: 'c3' }
    ] as never)

    const openId = applyInflight(items, {
      user: 'Move trading bot to VPS',
      assistant: 'Step one.\n\nStep two.\n\nStep three.',
      streaming: true
    })

    expect(openId).toBeNull()
    expect(items.filter(i => i.kind === 'user')).toHaveLength(1)
    expect(items.filter(i => i.kind === 'assistant').map(i => (i.kind === 'assistant' ? i.text : ''))).toEqual([
      'Step one.',
      'Step two.',
      'Step three.'
    ])
  })

  test('does not clone user message when stored message had @file:/@image: attachments or extra blank lines', () => {
    const items = hydrate([
      {
        role: 'user',
        text: '@file:ws/report.pdf\n\nSummarize this\n\n\nPlease\n--- Attached Context ---\n\n📎 binary',
        row_id: 10
      },
      { role: 'assistant', text: 'Reading the PDF.', row_id: 11 },
      { role: 'tool', name: 'read_file', tool_call_id: 'c10' }
    ] as never)

    const openId = applyInflight(items, {
      user: '@file:ws/report.pdf\n\nSummarize this\n\n\nPlease',
      assistant: 'Reading the PDF.\n\nHere is the summary',
      streaming: true
    })

    expect(openId).toBeTruthy()
    expect(items.filter(i => i.kind === 'user')).toHaveLength(1)
    expect(items.filter(i => i.kind === 'assistant').map(i => (i.kind === 'assistant' ? i.text : ''))).toEqual([
      'Reading the PDF.',
      'Here is the summary'
    ])
  })

  test('does not clone original user message after a mid-turn /steer correction', () => {
    const items = hydrate([
      { role: 'user', text: 'Deploy the service', row_id: 1 },
      { role: 'assistant', text: 'Checking current deployment status.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'c1' },
      { role: 'user', text: 'Also keep the old config backed up', row_id: 3, display_kind: 'steer' },
      { role: 'assistant', text: 'Backing up the old config first.', row_id: 4 },
      { role: 'tool', name: 'terminal', tool_call_id: 'c2' }
    ] as never)

    const openId = applyInflight(items, {
      user: 'Deploy the service',
      corrections: ['Also keep the old config backed up'],
      assistant: 'Checking current deployment status.\n\nBacking up the old config first.',
      streaming: true
    })

    expect(openId).toBeNull()
    expect(items.filter(i => i.kind === 'user').map(i => (i.kind === 'user' ? i.text : ''))).toEqual([
      'Deploy the service',
      'Also keep the old config backed up'
    ])
    expect(items.filter(i => i.kind === 'assistant')).toHaveLength(2)
  })

  test('does not clone original user message when paginated 50-row page cut off the start of a long running turn', () => {
    const items = hydrate([
      { role: 'tool', name: 'terminal', tool_call_id: 'c40' },
      { role: 'assistant', text: 'Second milestone reached.', row_id: 50 },
      { role: 'tool', name: 'terminal', tool_call_id: 'c41' }
    ] as never)

    const openId = applyInflight(
      items,
      {
        user: 'Original prompt on earlier page',
        assistant: 'First milestone on earlier page.\n\nSecond milestone reached.\n\nFinishing up',
        streaming: true
      },
      { historyHasMore: true }
    )

    expect(openId).toBeTruthy()
    expect(items.filter(i => i.kind === 'user')).toHaveLength(0)
    expect(items.filter(i => i.kind === 'assistant').map(i => (i.kind === 'assistant' ? i.text : ''))).toEqual([
      'Second milestone reached.',
      'Finishing up'
    ])
  })

  test('does not clone original user message on a paginated turn that only has a mid-turn steer on the latest page', () => {
    const items = hydrate([
      { role: 'tool', name: 'terminal', tool_call_id: 'c40' },
      { role: 'user', text: 'Keep logs verbose', row_id: 55, display_kind: 'steer' },
      { role: 'assistant', text: 'Enabled verbose logging.', row_id: 56 }
    ] as never)

    const openId = applyInflight(
      items,
      {
        user: 'Original prompt on earlier page',
        corrections: ['Keep logs verbose'],
        assistant: 'Earlier step.\n\nEnabled verbose logging.',
        streaming: true
      },
      { historyHasMore: true }
    )

    expect(openId).toBeNull()
    expect(items.filter(i => i.kind === 'user').map(i => (i.kind === 'user' ? i.text : ''))).toEqual([
      'Keep logs verbose'
    ])
    expect(items.filter(i => i.kind === 'assistant')).toHaveLength(1)
  })

  test('does not clone a skill prompt when stored row holds the slash command', () => {
    const items = hydrate([
      { role: 'user', text: '/deploy-bot', row_id: 1, display_kind: 'skill' },
      { role: 'assistant', text: 'Starting deploy skill.', row_id: 2 }
    ] as never)

    const openId = applyInflight(items, {
      user: 'You are running the deploy-bot skill. Follow steps 1..5.',
      display_kind: 'skill',
      assistant: 'Starting deploy skill.',
      streaming: true
    })

    expect(openId).toBeNull()
    expect(items.filter(i => i.kind === 'user')).toHaveLength(1)
    expect(items.filter(i => i.kind === 'assistant')).toHaveLength(1)
  })

  test('still appends an unpersisted user question and streaming partial reply (e.g. cold open right after submit)', () => {
    const items = hydrate([
      { role: 'user', text: 'First question', row_id: 1 },
      { role: 'assistant', text: 'First answer', row_id: 2 }
    ] as never)

    const openId = applyInflight(items, {
      user: '@file:ws/a.txt\n\nExplain streams',
      assistant: 'Streams are a sequence of',
      streaming: true
    })

    expect(openId).toBeTruthy()
    expect(items.filter(i => i.kind === 'user')).toHaveLength(2)
    const addedUser = items[2]
    expect(addedUser).toMatchObject({ kind: 'user', text: 'Explain streams', files: ['a.txt'], fileRefs: ['@file:ws/a.txt'] })
    expect(items[3]).toMatchObject({ kind: 'assistant', id: openId, text: 'Streams are a sequence of', streaming: true })
  })

  test('never appends a user bubble for a hidden inflight turn', () => {
    const items = hydrate([{ role: 'user', text: 'Visible turn', row_id: 1 }] as never)
    applyInflight(items, { user: 'Internal diagnostic prompt', display_kind: 'hidden', assistant: '', streaming: true })
    expect(items.filter(i => i.kind === 'user')).toHaveLength(1)
  })
})

describe('finalTailForTurn', () => {
  test('keeps a non-streaming final answer after a tool call', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'check' },
      { kind: 'assistant', id: 'a1', text: 'Checking.', reasoning: '', streaming: false },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' }
    ]
    expect(finalTailForTurn(items, 'All good.')).toBe('All good.')
  })

  test('drops exact duplicate of the last assistant item or previewed multi-segment replay', () => {
    const sameEnd: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'q' },
      { kind: 'assistant', id: 'a1', text: 'Already shown.', reasoning: '', streaming: false }
    ]
    expect(finalTailForTurn(sameEnd, 'Already shown.')).toBe('')

    const multi: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'q' },
      { kind: 'assistant', id: 'a1', text: 'Step one.', reasoning: '', streaming: false },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' },
      { kind: 'assistant', id: 'a2', text: 'Step two.', reasoning: '', streaming: false },
      { kind: 'tool', id: 'c2', name: 'terminal', status: 'done' }
    ]
    expect(finalTailForTurn(multi, 'Step one.\n\nStep two.')).toBe('')
    expect(finalTailForTurn(multi, 'Step one.\n\nStep two.\n\nStep three.')).toBe('Step three.')
    expect(finalTailForTurn(multi.slice(0, 3), 'Step one.', true)).toBe('')
  })
})

describe('gateway mid-turn reconnect reconciliation', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('keeps live screen intact without duplicating commentary or rolling back replayed deltas', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    const emit = (type: string, payload: Record<string, unknown> = {}, session_id = 'rt-live') =>
      (gateway.client as unknown as { events: { dispatch(e: unknown): void } }).events.dispatch({
        type,
        session_id,
        payload
      })

    store.setState({
      conn: 'open',
      active: {
        runtimeId: 'rt-live',
        storedId: 's-live',
        profile: 'default',
        title: 'Live chat',
        info: {} as never,
        items: [
          { kind: 'user', id: 'u1', text: 'Migrate bot', rowId: 1 },
          { kind: 'assistant', id: 'a1', text: 'Step one.', reasoning: '', streaming: false },
          { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' },
          { kind: 'assistant', id: 'a2', text: 'Step two.', reasoning: '', streaming: false },
          { kind: 'tool', id: 'c2', name: 'patch', status: 'done' }
        ],
        running: true,
        status: '',
        usage: null,
        ctx: null,
        tps: null,
        todos: [],
        openAssistantId: null,
        attachments: [],
        turnStart: Date.now() - 10_000,
        goal: null,
        historyHasMore: false,
        historyOffset: null
      }
    })

    let resolveResume!: (v: unknown) => void
    vi.spyOn(gateway.client, 'request').mockImplementation(async method => {
      if (method === 'session.resume') {
        return new Promise(resolve => {
          resolveResume = resolve
        })
      }
      return {}
    })

    apiMock.api.mockImplementation(async (_m: string, path: string) => {
      if (path.includes('/api/sessions/s-live/messages')) {
        return {
          session_id: 's-live',
          profile: 'default',
          messages: [
            { role: 'user', text: 'Migrate bot', row_id: 1 },
            { role: 'assistant', text: 'Step one.', row_id: 2 },
            { role: 'tool', name: 'terminal', tool_call_id: 'c1', row_id: 3 },
            { role: 'assistant', text: 'Step two.', row_id: 4 },
            { role: 'tool', name: 'patch', tool_call_id: 'c2', row_id: 5 }
          ],
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 5 }
        }
      }
      return {}
    })

    const resuming = gateway.resumeSession('s-live', { keepItemsIfSame: true, auto: true })

    // Live delta arrives while session.resume is still in flight (buffered in `pending`).
    emit('message.delta', { text: 'Step three live.' })

    resolveResume({
      session_id: 'rt-live',
      resumed: 's-live',
      stored_session_id: 's-live',
      running: true,
      messages: [],
      messages_omitted: true,
      info: { model: 'mock-model' },
      inflight: {
        user: 'Migrate bot',
        assistant: 'Step one.\n\nStep two.',
        streaming: true
      }
    })

    await resuming

    const active = store.getState().active!
    expect(active.items.filter(i => i.kind === 'user')).toHaveLength(1)
    expect(active.items.filter(i => i.kind === 'assistant').map(i => (i.kind === 'assistant' ? i.text : ''))).toEqual([
      'Step one.',
      'Step two.',
      'Step three live.'
    ])
    expect(active.openAssistantId).toBe(active.items[active.items.length - 1].id)
  })
})
