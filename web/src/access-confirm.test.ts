// Loosening access asks first (docs/decisions/approval-needs-fingerprint.md): Full access and loosened approvals show a
// warning, then every switch to Auto or Full access (one chat, every chat, /yolo) and every loosened approvals mode asks for
// the fingerprint or screen lock while "Confirm approvals with fingerprint" is on. A stricter mode never asks.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  dialog: vi.fn<(o: { title: string; message: string; confirmLabel?: string }) => Promise<boolean>>(),
  always: vi.fn<(what: string) => Promise<boolean>>(),
  lock: { available: true, on: true }
}))
vi.mock('./dialog', () => ({ confirmDialog: (o: { title: string; message: string; confirmLabel?: string }) => m.dialog(o) }))
vi.mock('./approval-lock', () => ({
  approvalLockAvailable: () => m.lock.available,
  approvalLockState: () => ({ on: m.lock.on, secure: true }),
  confirmAlways: (what: string) => m.always(what)
}))

import { confirmChatAccess, confirmDefaultAccess, confirmFullAccess, confirmItsYou, confirmLooseApprovals, loosensAccess } from './access-confirm'

beforeEach(() => {
  m.dialog.mockReset().mockResolvedValue(true)
  m.always.mockReset().mockResolvedValue(true)
  m.lock.available = true
  m.lock.on = true
})

describe('loosensAccess', () => {
  it('orders Off, Auto access, Full access', () => {
    expect(loosensAccess('off', 'auto')).toBe(true)
    expect(loosensAccess('off', 'full')).toBe(true)
    expect(loosensAccess('auto', 'full')).toBe(true)
    expect(loosensAccess('full', 'auto')).toBe(false)
    expect(loosensAccess('auto', 'off')).toBe(false)
    expect(loosensAccess('full', 'full')).toBe(false)
  })
})

describe('confirmItsYou', () => {
  it('asks the shell while the switch is on', async () => {
    expect(await confirmItsYou('Give this chat Auto access')).toBe(true)
    expect(m.always).toHaveBeenCalledWith('Give this chat Auto access')
  })
  it('a cancelled fingerprint says no', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmItsYou('x')).toBe(false)
  })
  it('asks nothing with the switch off or without the shell', async () => {
    m.lock.on = false
    expect(await confirmItsYou('x')).toBe(true)
    m.lock.on = true
    m.lock.available = false
    expect(await confirmItsYou('x')).toBe(true)
    expect(m.always).not.toHaveBeenCalled()
  })
})

describe('confirmChatAccess (the Auto button, /yolo)', () => {
  it('Full access: the warning, then the fingerprint', async () => {
    expect(await confirmChatAccess('off', 'full')).toBe(true)
    expect(m.dialog).toHaveBeenCalledTimes(1)
    expect(m.always).toHaveBeenCalledWith('Give this chat Full access')
    expect(m.dialog.mock.invocationCallOrder[0]).toBeLessThan(m.always.mock.invocationCallOrder[0])
  })
  it('a cancelled warning never shows the fingerprint', async () => {
    m.dialog.mockResolvedValue(false)
    expect(await confirmChatAccess('auto', 'full')).toBe(false)
    expect(m.always).not.toHaveBeenCalled()
  })
  it('a cancelled fingerprint after the warning says no', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmChatAccess('off', 'full')).toBe(false)
  })
  it('Auto access: only the fingerprint', async () => {
    expect(await confirmChatAccess('off', 'auto')).toBe(true)
    expect(m.dialog).not.toHaveBeenCalled()
    expect(m.always).toHaveBeenCalledWith('Give this chat Auto access')
  })
  it('/yolo (no warning) still asks for the fingerprint for Full access', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmChatAccess('off', 'full', false)).toBe(false)
    expect(m.dialog).not.toHaveBeenCalled()
    expect(m.always).toHaveBeenCalledWith('Give this chat Full access')
  })
  it('a stricter or the same mode asks nothing', async () => {
    for (const [cur, next] of [['full', 'auto'], ['full', 'off'], ['auto', 'off'], ['off', 'off'], ['full', 'full']] as const) {
      expect(await confirmChatAccess(cur, next)).toBe(true)
    }
    expect(m.dialog).not.toHaveBeenCalled()
    expect(m.always).not.toHaveBeenCalled()
  })
  it('with the switch off only Full access warns', async () => {
    m.lock.on = false
    expect(await confirmChatAccess('off', 'auto')).toBe(true)
    expect(await confirmChatAccess('off', 'full')).toBe(true)
    expect(m.dialog).toHaveBeenCalledTimes(1)
    expect(m.always).not.toHaveBeenCalled()
  })
})

describe('confirmDefaultAccess (Settings → Auto for all chats)', () => {
  it('Full access in every chat: its own warning, then the fingerprint', async () => {
    expect(await confirmDefaultAccess('off', 'full')).toBe(true)
    expect(m.dialog.mock.calls[0][0].title).toBe('Full access in every chat?')
    expect(m.dialog.mock.calls[0][0].confirmLabel).toBe('Allow in all chats')
    expect(m.always).toHaveBeenCalledWith('Full access in every chat')
  })
  it('Auto access in every chat: the fingerprint, and a cancel says no', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmDefaultAccess('off', 'auto')).toBe(false)
    expect(m.dialog).not.toHaveBeenCalled()
    expect(m.always).toHaveBeenCalledWith('Auto access in every chat')
  })
  it('going back asks nothing', async () => {
    expect(await confirmDefaultAccess('full', 'off')).toBe(true)
    expect(await confirmDefaultAccess('full', 'auto')).toBe(true)
    expect(m.always).not.toHaveBeenCalled()
  })
})

describe('confirmLooseApprovals and confirmFullAccess', () => {
  it('approvals off or smart: the warning, then the fingerprint naming the bots', async () => {
    expect(await confirmLooseApprovals('off')).toBe(true)
    expect(m.always).toHaveBeenLastCalledWith('Turn off approvals for this bot')
    expect(await confirmLooseApprovals('smart', true)).toBe(true)
    expect(m.always).toHaveBeenLastCalledWith('Let a model approve commands for every bot')
    expect(m.dialog).toHaveBeenCalledTimes(2)
  })
  it('a cancelled fingerprint keeps approvals as they are', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmLooseApprovals('off', true)).toBe(false)
  })
  it('confirmFullAccess asks both', async () => {
    m.always.mockResolvedValue(false)
    expect(await confirmFullAccess()).toBe(false)
    expect(m.dialog).toHaveBeenCalledTimes(1)
  })
})
