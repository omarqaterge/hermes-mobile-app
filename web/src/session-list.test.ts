// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { RowLine, formatMessageCount, resolveMessageCount } from './components/SessionList'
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
