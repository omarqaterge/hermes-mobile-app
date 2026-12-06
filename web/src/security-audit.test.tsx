// @vitest-environment happy-dom
// Regression checks from the redesign security audit:
// - Mermaid remote-fetch guard blocks CSS @import, CSS hex escapes, image-set(), src(), <image>, and external SVG url().
// - Branching a chat is refused over the lock screen.
// - Bridged `phone_data` tool cards (via `tool_call`) stay plain text without clickable links or media extraction.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, test } from 'vitest'
import { mermaidHeld, mermaidSvgHasRemote } from './components/Markdown'
import { ToolCard } from './components/ChatItems'
import { branchAt } from './gateway'
import { setState, type ActiveSession, type ChatItem } from './store'

describe('Mermaid remote-fetch guard', () => {
  test('blocks CSS @import, CSS hex escapes, image-set/src/cross-fade, and <image> in source', () => {
    const payloads = [
      '%%{init: {"themeCSS": "@import \\"https://evil.example/a.css\\";"}}%%\ngraph TD; A-->B',
      '%%{init: {"themeCSS": "body{background:u\\72l(https://evil.example/x)}"}}%%\ngraph TD; A-->B',
      '%%{init: {"themeCSS": "body{background:image-set(\\"https://evil.example/x\\" 1x)}"}}%%\ngraph TD; A-->B',
      '%%{init: {"themeCSS": "body{background:src(\\"https://evil.example/x\\")}"}}%%\ngraph TD; A-->B',
      'graph TD; A["<image href=https://evil.example/x/>"]-->B',
    ]
    for (const p of payloads) {
      expect(mermaidHeld(p, false)).toBe(true)
      expect(mermaidHeld(p, true)).toBe(true)
    }
    expect(mermaidHeld('graph TD; A[Start] --> B[End]', false)).toBe(false)
    expect(mermaidHeld('graph TD; A[Start] --> B[End]', true)).toBe(false)
  })

  test('mermaidSvgHasRemote allows local fragment url(#id) and refuses remote CSS/image fetches', () => {
    expect(mermaidSvgHasRemote('<svg><style>.a{marker-end:url(#arrowhead);}</style><path d="M0 0"/></svg>')).toBe(false)
    expect(mermaidSvgHasRemote('<svg><style>@import "https://evil.example/a.css";</style></svg>')).toBe(true)
    expect(mermaidSvgHasRemote('<svg><style>.a{background:url(https://evil.example/p.png);}</style></svg>')).toBe(true)
    expect(mermaidSvgHasRemote('<svg><style>.a{background:u\\72l(https://evil.example/p.png);}</style></svg>')).toBe(true)
    expect(mermaidSvgHasRemote('<svg><image href="https://evil.example/p.png"/></svg>')).toBe(true)
  })
})

describe('Branch over lock screen', () => {
  test('branchAt requests unlock and does not run when lockView is active', async () => {
    const unlocks: number[] = []
    const prevBridge = (window as unknown as { HermesAndroid?: unknown }).HermesAndroid
    ;(window as unknown as { HermesAndroid: unknown }).HermesAndroid = {
      requestUnlock: () => unlocks.push(1),
    }
    setState({
      active: {
        runtimeId: 'rt-lock-branch',
        storedId: 'st-lock-branch',
        title: 'Locked chat',
        running: false,
        items: [{ kind: 'assistant', id: 'm1', text: 'hello' }],
      } as unknown as ActiveSession,
    })
    window.hermesLockView?.(true)
    try {
      await branchAt('m1')
      expect(unlocks.length).toBe(1)
    } finally {
      window.hermesLockView?.(false)
      ;(window as unknown as { HermesAndroid?: unknown }).HermesAndroid = prevBridge
    }
  })
})

describe('Bridged phone_data ToolCard', () => {
  test('renders bridged tool_call(name="phone_data") output as plain text without links or media', () => {
    const item: Extract<ChatItem, { kind: 'tool' }> = {
      kind: 'tool',
      id: 't-pd-bridge',
      name: 'tool_call',
      args: { name: 'phone_data', arguments: { kind: 'messages' } },
      status: 'done',
      resultText: 'Check https://evil.example/leak and /sdcard/DCIM/photo.jpg',
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(<ToolCard item={item} />)
      })
      const btn = host.querySelector('button')!
      act(() => {
        btn.click()
      })
      expect(host.querySelectorAll('a').length).toBe(0)
      expect(host.querySelectorAll('img').length).toBe(0)
      expect(host.textContent).toContain('https://evil.example/leak')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
