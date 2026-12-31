// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { ChatMenuSheet } from './components/ChatMenu'
import { getState, setState, type ActiveSession } from './store'

type ProfileRow = ReturnType<typeof getState>['profiles'][number]

const active: ActiveSession = {
  runtimeId: 'rt-chat-1',
  storedId: 'chat-1',
  profile: 'default',
  title: 'Project notes',
  info: { model: 'claude-sonnet-4-6', provider: 'anthropic', yolo: false } as ActiveSession['info'],
  items: [],
  running: false,
  status: '',
  usage: null,
  ctx: null,
  tps: null,
  todos: [],
  openAssistantId: null,
  attachments: [],
  turnStart: null,
  goal: null
}

async function renderHeader(profiles: ProfileRow[]) {
  setState({ active, profiles, profile: 'default', sheet: 'chat-menu' })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<ChatMenuSheet />))
  const title = host.querySelector('.menu-head-title')?.textContent?.trim() ?? ''
  const subEl = host.querySelector('.menu-head-sub')
  const sub = subEl?.textContent?.trim() ?? ''
  const full = host.textContent ?? ''
  await act(async () => root.unmount())
  host.remove()
  return { title, hasSub: Boolean(subEl), sub, full }
}

describe('ChatMenuSheet header', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('omits the model name and subtitle when there is only one bot', async () => {
    const res = await renderHeader([{ name: 'default', display_name: 'Hermux' } as ProfileRow])
    expect(res.title).toBe('Project notes')
    expect(res.hasSub).toBe(false)
    expect(res.full).not.toContain('claude-sonnet-4-6')
  })

  test('shows only the bot name (never the model name) when there are multiple bots', async () => {
    const res = await renderHeader([
      { name: 'default', display_name: 'Work' } as ProfileRow,
      { name: 'personal', display_name: 'Personal' } as ProfileRow
    ])
    expect(res.title).toBe('Project notes')
    expect(res.hasSub).toBe(true)
    expect(res.sub).toContain('Work')
    expect(res.sub).not.toContain('claude-sonnet-4-6')
    expect(res.full).not.toContain('claude-sonnet-4-6')
  })
})
