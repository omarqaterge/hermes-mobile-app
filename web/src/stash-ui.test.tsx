// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  confirmDialog: vi.fn()
}))

vi.mock('./api', () => ({
  api: vi.fn(async () => ({ children: [], segments: [] }))
}))
vi.mock('./dialog', () => ({
  confirmDialog: (...args: unknown[]) => mocks.confirmDialog(...args)
}))

import { Composer } from './components/Composer'
import { resetDraftsForTest } from './drafts'
import { pushStash, stashes } from './stash'
import { getState, setState, type ActiveSession } from './store'

function makeChat(storedId = 'chat-1'): ActiveSession {
  return {
    runtimeId: `rt-${storedId}`,
    storedId,
    profile: 'default',
    title: 'Test chat',
    info: { model: 'm', provider: 'p', yolo: false } as ActiveSession['info'],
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
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Stashed prompts UI', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    resetDraftsForTest()
    mocks.confirmDialog.mockReset()
    setState({
      active: makeChat('chat-1'),
      sessions: [{ id: 'chat-1', title: 'Project Alpha', updatedAt: Date.now(), count: 1 } as never],
      opening: null,
      preview: null,
      conn: 'open',
      profile: 'default',
      toasts: []
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    setState({ active: null, sessions: [], opening: null, toasts: [] })
    localStorage.clear()
    resetDraftsForTest()
  })

  const renderComposer = async () => {
    await act(async () => {
      root.render(<Composer injected={null} onInjected={() => {}} />)
    })
  }

  const openAddMenu = async () => {
    const addBtn = host.querySelector('button[aria-label="Add"]') as HTMLButtonElement
    await act(async () => {
      addBtn.click()
    })
  }

  const openStashSheet = async () => {
    await openAddMenu()
    const stashesBtn = [...host.querySelectorAll('.picker-opt')].find(el =>
      el.textContent?.includes('Stashed drafts')
    ) as HTMLButtonElement
    expect(stashesBtn).toBeTruthy()
    await act(async () => {
      stashesBtn.click()
    })
  }

  const composerTextarea = () => host.querySelector('.composer textarea') as HTMLTextAreaElement

  it('keeps stashed prompts after loading them into the composer', async () => {
    pushStash('Summarize the sprint risks', 'chat-1')
    await renderComposer()

    await openStashSheet()
    const pickBtn = host.querySelector('.stash-pick') as HTMLButtonElement
    expect(pickBtn.textContent).toContain('Summarize the sprint risks')
    expect(pickBtn.textContent).toContain('Project Alpha')

    await act(async () => {
      pickBtn.click()
    })
    expect(composerTextarea().value).toBe('Summarize the sprint risks')
    expect(host.querySelector('.stash-sheet')).toBeNull()
    // Stash stays saved for reuse
    expect(stashes().map(s => s.text)).toEqual(['Summarize the sprint risks'])

    // Re-opening Add still shows Stashed drafts (1)
    await openAddMenu()
    const countOpt = [...host.querySelectorAll('.picker-opt')].find(el =>
      el.textContent?.includes('Stashed drafts (1)')
    )
    expect(countOpt).toBeTruthy()
  })

  it('saves unsaved composer text on swap without duplicating already-stashed prompts', async () => {
    pushStash('Prompt A', 'chat-1')
    pushStash('Prompt B', 'chat-1')
    await renderComposer()

    // Composer has unsaved text not in stash -> switching saves it with a toast
    await act(async () => {
      setTextareaValue(composerTextarea(), 'Fresh unsaved typing')
    })
    await openStashSheet()
    const pickA = [...host.querySelectorAll('.stash-pick')].find(el => el.textContent?.includes('Prompt A')) as HTMLButtonElement
    await act(async () => {
      pickA.click()
    })
    expect(composerTextarea().value).toBe('Prompt A')
    expect(stashes().map(s => s.text)).toEqual(['Fresh unsaved typing', 'Prompt B', 'Prompt A'])
    expect(getState().toasts.at(-1)?.text).toBe('Current draft stashed')

    // Now composer holds 'Prompt A' (with surrounding whitespace) which is already stashed -> switching to 'Prompt B' must NOT duplicate it
    setState({ toasts: [] })
    await act(async () => {
      setTextareaValue(composerTextarea(), '  Prompt A  ')
    })
    await openStashSheet()
    const pickB = [...host.querySelectorAll('.stash-pick')].find(el => el.textContent?.includes('Prompt B')) as HTMLButtonElement
    await act(async () => {
      pickB.click()
    })
    expect(composerTextarea().value).toBe('Prompt B')
    expect(stashes().map(s => s.text)).toEqual(['Fresh unsaved typing', 'Prompt B', 'Prompt A'])
    expect(getState().toasts).toEqual([])
  })

  it('supports inline editing with cancel and save without loading or closing the sheet', async () => {
    pushStash('Line 1\nLine 2 original', 'chat-1')
    await renderComposer()

    await openStashSheet()
    const editBtn = host.querySelector('button[aria-label="Edit stashed prompt"]') as HTMLButtonElement
    await act(async () => {
      editBtn.click()
    })

    // Sheet stays open and composer stays empty
    expect(host.querySelector('.stash-sheet')).not.toBeNull()
    expect(composerTextarea().value).toBe('')

    const box = host.querySelector('.stash-edit textarea.edit-box') as HTMLTextAreaElement
    expect(box).not.toBeNull()
    expect(box.value).toBe('Line 1\nLine 2 original')

    // Cancel discards changes
    await act(async () => {
      setTextareaValue(box, 'Discarded edit')
    })
    const cancelBtn = host.querySelector('.stash-edit .edit-cancel') as HTMLButtonElement
    await act(async () => {
      cancelBtn.click()
    })
    expect(stashes()[0].text).toBe('Line 1\nLine 2 original')
    expect(host.querySelector('.stash-edit')).toBeNull()

    // Re-enter edit, test empty Save disabled, then save valid text
    await act(async () => {
      ;(host.querySelector('button[aria-label="Edit stashed prompt"]') as HTMLButtonElement).click()
    })
    const box2 = host.querySelector('.stash-edit textarea.edit-box') as HTMLTextAreaElement
    const saveBtn = host.querySelector('.stash-edit .edit-send') as HTMLButtonElement
    await act(async () => {
      setTextareaValue(box2, '   ')
    })
    expect(saveBtn.disabled).toBe(true)

    await act(async () => {
      setTextareaValue(box2, '  Updated prompt\nSecond line  ')
    })
    expect(saveBtn.disabled).toBe(false)
    await act(async () => {
      saveBtn.click()
    })

    expect(stashes()[0].text).toBe('Updated prompt\nSecond line')
    expect(host.querySelector('.stash-edit')).toBeNull()
    expect(host.querySelector('.stash-pick')?.textContent).toContain('Updated prompt')
  })

  it('deletes a single stash immediately and closes the sheet when the last one is deleted', async () => {
    pushStash('Older prompt', 'chat-1')
    pushStash('Newer prompt', 'chat-1')
    await renderComposer()

    await openStashSheet()
    const deleteBtns = [...host.querySelectorAll('button[aria-label="Delete stashed prompt"]')] as HTMLButtonElement[]
    expect(deleteBtns).toHaveLength(2)

    // Delete first (Newer prompt): sheet stays open with 1 remaining, composer untouched
    await act(async () => {
      deleteBtns[0].click()
    })
    expect(composerTextarea().value).toBe('')
    expect(stashes().map(s => s.text)).toEqual(['Older prompt'])
    expect(host.querySelector('.stash-sheet')).not.toBeNull()
    expect(host.querySelectorAll('.stash-item')).toHaveLength(1)

    // Delete last remaining stash: sheet closes automatically
    const lastDel = host.querySelector('button[aria-label="Delete stashed prompt"]') as HTMLButtonElement
    await act(async () => {
      lastDel.click()
    })
    expect(stashes()).toEqual([])
    expect(host.querySelector('.stash-sheet')).toBeNull()

    // Add menu no longer shows Stashed drafts
    await openAddMenu()
    const stashesOpt = [...host.querySelectorAll('.picker-opt')].find(el =>
      el.textContent?.includes('Stashed drafts')
    )
    expect(stashesOpt).toBeUndefined()
  })

  it('confirms before clearing all stashed drafts', async () => {
    pushStash('One', 'chat-1')
    pushStash('Two', 'chat-1')
    await renderComposer()

    await openStashSheet()
    const clearBtn = [...host.querySelectorAll('.picker-opt.danger')].find(el =>
      el.textContent?.includes('Clear all stashed drafts')
    ) as HTMLButtonElement
    expect(clearBtn).toBeTruthy()

    // Cancelling confirmation keeps stashes and sheet open
    mocks.confirmDialog.mockResolvedValueOnce(false)
    await act(async () => {
      clearBtn.click()
      await Promise.resolve()
    })
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1)
    expect(stashes()).toHaveLength(2)
    expect(host.querySelector('.stash-sheet')).not.toBeNull()

    // Confirming clears all and closes sheet
    mocks.confirmDialog.mockResolvedValueOnce(true)
    await act(async () => {
      clearBtn.click()
      await Promise.resolve()
    })
    expect(stashes()).toEqual([])
    expect(host.querySelector('.stash-sheet')).toBeNull()
  })
})
