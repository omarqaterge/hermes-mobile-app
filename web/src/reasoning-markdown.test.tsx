// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { setState, type ChatItem } from './store'

const { copyRichMock, copyTextMock } = vi.hoisted(() => ({
  copyRichMock: vi.fn(async (_text: string, _html: string) => {}),
  copyTextMock: vi.fn(async (_text: string) => {})
}))

vi.mock('./bridge', async importOriginal => {
  const actual = await importOriginal<typeof import('./bridge')>()
  return { ...actual, copyRich: copyRichMock, copyText: copyTextMock, haptic: () => {} }
})

import { ItemView } from './components/ChatItems'

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  copyRichMock.mockClear()
  copyTextMock.mockClear()
  document.documentElement.dataset.motion = 'off'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  setState({ active: null })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.motion
})

const assistant = (over: Partial<Extract<ChatItem, { kind: 'assistant' }>>): Extract<ChatItem, { kind: 'assistant' }> => ({
  kind: 'assistant',
  id: 'a-1',
  text: 'Final **answer**.',
  reasoning: '',
  streaming: false,
  ...over
})

test('expanded reasoning renders Markdown elements (headings, bold, lists, code, tables, links)', async () => {
  const reasoning = [
    '## Plan',
    '',
    'Check **details** and `config.json`:',
    '',
    '- First item',
    '- Second [doc](https://example.com/doc)',
    '',
    '```js',
    'const x = 1',
    '```',
    '',
    '| Key | Val |',
    '|---|---|',
    '| a | 1 |'
  ].join('\n')

  await act(async () => root.render(<ItemView item={assistant({ reasoning })} actions />))

  // Closed by default: reasoning body is not mounted.
  expect(host.querySelector('.reasoning-body')).toBeNull()

  const head = host.querySelector('.reasoning-head') as HTMLButtonElement
  await act(async () => head.click())

  const body = host.querySelector('.reasoning-body')!
  expect(body).not.toBeNull()
  const md = body.querySelector('.md')!
  expect(md).not.toBeNull()
  expect(md.querySelector('h2')?.textContent).toBe('Plan')
  expect(md.querySelector('strong')?.textContent).toBe('details')
  expect(md.querySelector('code')?.textContent).toBe('config.json')
  expect(md.querySelectorAll('ul li')).toHaveLength(2)
  expect(md.querySelector('a')?.getAttribute('href')).toBe('https://example.com/doc')
  expect(md.querySelector('.codeblock pre')?.textContent).toContain('const x = 1')
  expect(md.querySelector('table tbody td')?.textContent).toBe('a')
})

test('streaming reasoning renders Markdown while expanded', async () => {
  const item = assistant({ text: '', reasoning: '**Thinking**\n\n- step one', streaming: true })
  await act(async () => root.render(<ItemView item={item} />))

  const head = host.querySelector('.reasoning-head') as HTMLButtonElement
  await act(async () => head.click())

  const md = host.querySelector('.reasoning-body .md')!
  expect(md.querySelector('strong')?.textContent).toBe('Thinking')
  expect(md.querySelector('ul li')?.textContent).toBe('step one')
})

test('Copy with formatting copies the reply Markdown, not the expanded reasoning Markdown', async () => {
  const item = assistant({
    reasoning: '## Secret thought\n\nInternal **scratchpad**.',
    text: '## Visible reply\n\nFinal **answer**.'
  })
  await act(async () => root.render(<ItemView item={item} actions />))

  // Expand the reasoning block first so .reasoning-body > .md sits before the reply's .md.
  await act(async () => (host.querySelector('.reasoning-head') as HTMLButtonElement).click())
  expect(host.querySelectorAll('.msg.assistant .md')).toHaveLength(2)

  // Open Copy reply picker and pick "With formatting".
  const copyBtn = host.querySelector('button[aria-label="Copy"]') as HTMLButtonElement
  await act(async () => copyBtn.click())
  const richOpt = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('With formatting'))!
  await act(async () => richOpt.click())

  expect(copyRichMock).toHaveBeenCalledTimes(1)
  const [raw, html] = copyRichMock.mock.calls[0]
  expect(raw).toBe(item.text)
  expect(html).toContain('Visible reply')
  expect(html).not.toContain('Secret thought')
})

test('reasoning Markdown inherits the phone-data taint guard', async () => {
  const items: ChatItem[] = [
    { kind: 'tool', id: 't1', name: 'phone_data', status: 'done' },
    assistant({
      reasoning: '```html\n<p>hi</p>\n<p>2</p>\n<p>3</p>\n```\n\n![pic](https://example.com/a.png)'
    })
  ]
  setState({
    active: {
      storedId: 's-taint',
      runtimeId: 'rt-taint',
      profile: 'default',
      title: 'Tainted',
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

  await act(async () => root.render(<ItemView item={items[1]} actions />))
  await act(async () => (host.querySelector('.reasoning-head') as HTMLButtonElement).click())

  const body = host.querySelector('.reasoning-body')!
  expect(body.querySelector('.html-note')).not.toBeNull()
  expect(body.querySelector('.remote-hold')).not.toBeNull()
})
