// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest'
import { cachedChat, forgetChat, rememberChat, saveChatToDisk } from './chatcache'
import type { ChatItem } from './store'

describe('chatcache', () => {
  beforeEach(() => {
    localStorage.clear()
    forgetChat('default', 's1')
    forgetChat('default', 's2')
  })

  test('truncates bulky tool resultText and inlineDiff while keeping user and assistant text intact', () => {
    const longUser = 'u'.repeat(2500)
    const longAssistant = 'a'.repeat(2500)
    const longResult = 'r'.repeat(5000)
    const longDiff = 'd'.repeat(5000)
    const items: ChatItem[] = [
      { kind: 'user', id: '1', text: longUser },
      { kind: 'tool', id: '2', name: 'terminal', status: 'done', resultText: longResult, inlineDiff: longDiff },
      { kind: 'assistant', id: '3', text: longAssistant, reasoning: '', streaming: true }
    ]

    rememberChat('default', 's1', 'Test', items)
    const entry = cachedChat('default', 's1')
    expect(entry).not.toBeNull()
    const [u, tool, asst] = entry!.items
    expect(u.kind === 'user' && u.text).toBe(longUser)
    expect(tool.kind === 'tool' && tool.resultText?.length).toBe(1000)
    expect(tool.kind === 'tool' && tool.inlineDiff?.length).toBe(1000)
    expect(asst.kind === 'assistant' && asst.text).toBe(longAssistant)
    expect(asst.kind === 'assistant' && asst.streaming).toBe(false)
  })

  test('caps persisted localStorage payload at 300_000 chars', () => {
    const items: ChatItem[] = Array.from({ length: 40 }, (_, i) => ({
      kind: 'assistant',
      id: `a${i}`,
      text: 'x'.repeat(20_000),
      reasoning: '',
      streaming: false
    }))

    saveChatToDisk('default', 's2', 'Big', items)
    const raw = localStorage.getItem('hm.chatcache.v1')
    expect(raw).not.toBeNull()
    expect(raw!.length).toBeLessThanOrEqual(300_000)
    const parsed = JSON.parse(raw!)
    expect(parsed.items.length).toBeLessThan(40)
    expect(parsed.items.length).toBeGreaterThanOrEqual(5)
  })
})
