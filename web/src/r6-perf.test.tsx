// @vitest-environment happy-dom
// Round 6 Web Wave W1 regression tests: occluded EmptyBg, Spinner occlusion & idle long chat,
// stream-tail delta decoupling, binary-search railPosition, and isAppAway timer gating.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EmptyBg } from './components/EmptyBg'
import { spinnersTicking, trackSpinner } from './components/Spinner'
import { Scrubber } from './components/Scrubber'
import { Chat } from './App'
import { client } from './gateway'
import { getState, setState, type ActiveSession, type ChatItem } from './store'
import { appendStreamTail, clearStreamTail, getStreamTail, useStreamTail } from './stream-tail'
import { railPosition } from './scrub'
import { setAppAway } from './motion'
import { splitStream } from './mdsplit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RT = 'rt-r6'
const STORED = 's-r6'
const emit = (type: string, payload: Record<string, unknown> = {}, session_id = RT) =>
  (client as unknown as { events: { dispatch(e: unknown): void } }).events.dispatch({ type, session_id, payload })

function makeSession(items: ChatItem[] = [], extra: Partial<ActiveSession> = {}): ActiveSession {
  return {
    runtimeId: RT,
    storedId: STORED,
    profile: 'default',
    title: 'R6',
    info: {} as ActiveSession['info'],
    items,
    running: false,
    status: '',
    usage: null,
    ctx: null,
    tps: null,
    todos: [],
    openAssistantId: null,
    attachments: [],
    turnStart: null,
    goal: null,
    ...extra
  }
}

describe('Round 6 Wave W1 performance & battery invariants', () => {
  let host: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    clearStreamTail()
    setAppAway(false)
    setState({ screen: null, sheet: null, drawer: false, active: null, preview: null, opening: null })
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
      root = null
    }
    host?.remove()
    host = null
    clearStreamTail()
    setAppAway(false)
    setState({ screen: null, sheet: null, drawer: false, active: null, preview: null, opening: null })
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  test('occluded EmptyBg schedules 0 rAF frames while paused and resumes when unpaused', () => {
    let rafCalls = 0
    let nextId = 1
    const pending = new Map<number, FrameRequestCallback>()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      rafCalls++
      const id = nextId++
      pending.set(id, cb)
      return id
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      pending.delete(id)
    })
    const ctxStub = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillText: vi.fn(),
      fillRect: vi.fn(),
      font: '',
      textBaseline: '',
      textAlign: '',
      fillStyle: ''
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctxStub as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200, x: 0, y: 0, toJSON: () => ({})
    })

    document.documentElement.setAttribute('data-motion', 'full')
    const pref = { style: 'contour' as const, motion: 'gentle' as const, presence: 'balanced' as const }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    act(() => {
      root!.render(createElement(EmptyBg, { pref, paused: true }))
    })
    expect(rafCalls).toBe(0)
    expect(pending.size).toBe(0)

    act(() => {
      root!.render(createElement(EmptyBg, { pref, paused: false }))
    })
    expect(rafCalls).toBeGreaterThan(0)
    expect(pending.size).toBe(1)

    act(() => {
      root!.render(createElement(EmptyBg, { pref, paused: true }))
    })
    expect(pending.size).toBe(0)
  })

  test('Spinner inside .stage stops ticking when covered by a full-screen overlay', () => {
    vi.useFakeTimers()
    const stage = document.createElement('div')
    stage.className = 'stage'
    const el = document.createElement('span')
    stage.appendChild(el)
    document.body.appendChild(stage)

    const stop = trackSpinner(el)
    expect(spinnersTicking()).toBe(true)

    setState({ screen: 'settings' })
    expect(spinnersTicking()).toBe(false)

    setState({ screen: null })
    expect(spinnersTicking()).toBe(true)

    stop()
    stage.remove()
    expect(spinnersTicking()).toBe(false)
  })

  test('idle long chat does not mount a ticking Spinner in .chat-earlier', () => {
    vi.useFakeTimers()
    const many: ChatItem[] = Array.from({ length: 50 }, (_, i) =>
      i % 2 === 0
        ? { kind: 'user', id: `u-${i}`, text: `Prompt ${i}` }
        : { kind: 'assistant', id: `a-${i}`, text: `Reply ${i}`, reasoning: '', streaming: false }
    )
    setState({ active: makeSession(many, { historyHasMore: true, loadingEarlier: false }) })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    act(() => {
      root!.render(createElement(Chat, { onPick: () => {} }))
    })
    const earlier = host.querySelector('.chat-earlier')
    expect(earlier).not.toBeNull()
    expect(earlier?.querySelector('.spin')).toBeNull()
    expect(spinnersTicking()).toBe(false)
  })

  test('streaming deltas bypass active.items and commit cleanly on completion or structural event', () => {
    vi.useFakeTimers()
    setState({ active: makeSession() })

    emit('message.start')
    emit('message.delta', { text: 'Hello ' })
    vi.advanceTimersByTime(100)
    const itemsAfterFirst = getState().active!.items
    const revAfterFirst = getState().active!.structureRev
    const openId = getState().active!.openAssistantId!
    expect(openId).toBeTruthy()

    // Subsequent pure text deltas go to stream-tail without cloning active.items or bumping structureRev
    emit('message.delta', { text: 'world' })
    vi.advanceTimersByTime(100)
    expect(getState().active!.items).toBe(itemsAfterFirst)
    expect(getState().active!.structureRev).toBe(revAfterFirst)
    expect(getStreamTail(openId)?.text).toBe('world')

    // message.complete without payload.text commits the tail back into store.ts
    emit('message.complete', { status: 'complete' })
    const finalItem = getState().active!.items.find(i => i.id === openId)
    expect(finalItem?.kind === 'assistant' ? finalItem.text : '').toBe('Hello world')
    expect(getStreamTail(openId)).toBeUndefined()
  })

  test('useStreamTail notifies only the matching streaming item', () => {
    let rendersA = 0
    let rendersB = 0
    let textA = ''
    function ProbeA() {
      rendersA++
      textA = useStreamTail('a', true)?.text ?? ''
      return null
    }
    function ProbeB() {
      rendersB++
      useStreamTail('b', true)
      return null
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement('div', null, createElement(ProbeA), createElement(ProbeB)))
    })
    rendersA = 0
    rendersB = 0

    act(() => {
      appendStreamTail('a', 'chunk1', '')
    })
    expect(rendersA).toBe(1)
    expect(rendersB).toBe(0)
    expect(textA).toBe('chunk1')
  })

  test('railPosition binary search matches expected indices including duplicate leading zeros', () => {
    expect(railPosition([], 100)).toBe(0)
    expect(railPosition([100, 300], 50)).toBe(0)
    expect(railPosition([0, 0, 100, 300], 0)).toBe(1)
    expect(railPosition([0, 0, 100, 300], 50)).toBeCloseTo(1.5)
    expect(railPosition([0, 0, 100, 300], 200)).toBeCloseTo(2.5)
    expect(railPosition([0, 0, 100, 300], 500)).toBe(3)
  })

  test('Scrubber derives current mark from pos.current when current prop is omitted', () => {
    const rail = createRef<HTMLDivElement>()
    const pos = { current: 2.3 }
    const onPick = vi.fn()
    const marks = [
      { idx: 0, text: 'One' },
      { idx: 2, text: 'Two' },
      { idx: 4, text: 'Three' },
      { idx: 6, text: 'Four' }
    ]
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(Scrubber, { marks, rail, pos, onPick }))
    })
    const el = host.querySelector<HTMLElement>('.scrubber')!
    expect(el.getAttribute('aria-valuenow')).toBe('3')
    act(() => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(onPick).toHaveBeenCalledWith(3)
  })

  test('mdsplit clean-block fast path preserves exact text across paragraph and fence boundaries', () => {
    const p1 = 'First paragraph with enough words to exceed the minimum split threshold easily. '.repeat(6) + '\n\n'
    const fence = '```ts\nconst x = 1\nconst y = 2\n```\n\n'
    const p2 = 'Second paragraph after the fenced code block with plenty of content. '.repeat(6) + '\n\n'
    const full = p1 + fence + p2
    let state = splitStream(null, full.slice(0, 420))
    state = splitStream(state, full.slice(0, 820))
    state = splitStream(state, full)
    expect(state.parts.join('')).toBe(full)
    expect(state.parts.length).toBeGreaterThan(1)
  })
})
