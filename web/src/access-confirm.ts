// The confirmation in front of anything that lets Hermux run commands without asking: Auto or Full access from the Auto
// button, from Settings → Auto for all chats and from /yolo, the slash commands that turn Hermes's approvals off or hand
// them to a model (`/approvals off`, `/approvals smart`), and changing `approvals.mode` to `off` or `smart` in Advanced
// settings. Full access and loosened approvals show a warning first; then, while "Confirm approvals with fingerprint" is
// on, every one of them asks for the fingerprint or screen lock (`confirmItsYou`): that switch protects the approvals,
// and these are the ways past them. Going back to a stricter mode never asks.
import { confirmDialog } from './dialog'
import { approvalLockAvailable, approvalLockState, confirmAlways } from './approval-lock'
import type { Access } from './gateway'

const RANK: Record<Access, number> = { off: 0, auto: 1, full: 2 }

/** `next` lets more run without asking than `cur` (Off → Auto access → Full access). */
export const loosensAccess = (cur: Access, next: Access): boolean => RANK[next] > RANK[cur]

/** The fingerprint or screen lock, when "Confirm approvals with fingerprint" is on (and the shell can ask); true when the
 *  change may go through. With the switch off, or no shell (a plain browser), nothing is asked: approvals don't ask
 *  either, so there is nothing to get past. No screen lock: it goes through, with the one-time hint. */
export function confirmItsYou(what: string): Promise<boolean> {
  if (!approvalLockAvailable() || !approvalLockState().on) return Promise.resolve(true)
  return confirmAlways(what)
}

/** What the fingerprint prompt says for each loosened mode (the shell titles it "Confirm it is you"). */
const CHAT_WHAT: Record<Exclude<Access, 'off'>, string> = {
  auto: 'Give this chat Auto access',
  full: 'Give this chat Full access'
}
const ALL_WHAT: Record<Exclude<Access, 'off'>, string> = {
  auto: 'Auto access in every chat',
  full: 'Full access in every chat'
}
const APPROVALS_WHAT: Record<'off' | 'smart', (allBots: boolean) => string> = {
  off: allBots => `Turn off approvals for ${allBots ? 'every bot' : 'this bot'}`,
  smart: allBots => `Let a model approve commands for ${allBots ? 'every bot' : 'this bot'}`
}

export const FULL_ACCESS_TITLE = 'Give Hermux full access?'
export const FULL_ACCESS_CONFIRM = 'Allow full access'

const CHAT_MESSAGE =
  'Hermux will run every command in this chat without asking you first: deleting or overwriting files, killing apps and processes, installing software, changing settings, sending data over the network. A wrong step can lose your data, and nothing is checked before it runs. Only Hermux’s short catastrophic list (wiping the disk, shutting down the phone) stays blocked. Use it only for a task you trust, and turn it off afterwards.'

// Each loosened mode gets its own title and button: `smart` is not full access, and Settings has no "this chat".
const APPROVALS_TITLE: Record<'off' | 'smart', string> = {
  off: 'Turn off approvals?',
  smart: 'Let a model approve commands?'
}
const APPROVALS_CONFIRM: Record<'off' | 'smart', string> = {
  off: 'Turn off approvals',
  smart: 'Use smart approvals'
}

const where = (allBots: boolean) =>
  allBots
    ? 'in every chat of every bot, until you set each bot back to manual'
    : 'in every chat of this bot, until you set it back to manual (/approvals manual, or approvals.mode in Advanced settings)'

const APPROVALS_MESSAGE: Record<'off' | 'smart', (allBots: boolean) => string> = {
  off: allBots =>
    `Hermux will run risky commands without asking you first, ${where(allBots)}: deleting or overwriting files, killing apps and processes, installing software, changing settings, sending data over the network. A wrong step can lose your data. Use it only for a task you trust, and set it back afterwards.`,
  smart: allBots =>
    `A model will decide which risky commands run without asking you first, ${where(allBots)}: deleting or overwriting files, killing apps and processes, installing software, changing settings, sending data over the network. A model can be wrong, or be talked into it by text it reads. Use it only for a task you trust, and set it back afterwards.`
}

const ALL_FULL_MESSAGE =
  'Hermux will run every command in every chat without asking you first: deleting or overwriting files, killing apps, installing software, sending data over the network. Nothing is checked before it runs. Only Hermux’s short catastrophic list (wiping the disk, shutting down the phone) stays blocked. You can still turn it off for a single chat from its Auto button.'

/** The warning, then the fingerprint: both must say yes. */
const ask = async (what: string, message: string, title = FULL_ACCESS_TITLE, confirmLabel = FULL_ACCESS_CONFIRM): Promise<boolean> =>
  (await confirmDialog({ title, message, confirmLabel, icon: 'warning', danger: true })) && (await confirmItsYou(what))

/** Full access for this chat (the Auto button). */
export const confirmFullAccess = (): Promise<boolean> => ask(CHAT_WHAT.full, CHAT_MESSAGE)

/** This chat goes from `cur` to `next` (the Auto button, /yolo): Full access warns and asks for the fingerprint, Auto access
 *  only asks for the fingerprint, a stricter mode asks nothing. `warn` false skips the warning (a /yolo typed on purpose). */
export function confirmChatAccess(cur: Access, next: Access, warn = true): Promise<boolean> {
  if (next === 'off' || !loosensAccess(cur, next)) return Promise.resolve(true)
  return next === 'full' && warn ? confirmFullAccess() : confirmItsYou(CHAT_WHAT[next])
}

/** Settings → Auto for all chats goes from `cur` to `next`: the same steps, worded for every chat. */
export function confirmDefaultAccess(cur: Access, next: Access): Promise<boolean> {
  if (next === 'off' || !loosensAccess(cur, next)) return Promise.resolve(true)
  return next === 'full' ? ask(ALL_WHAT.full, ALL_FULL_MESSAGE, 'Full access in every chat?', 'Allow in all chats') : confirmItsYou(ALL_WHAT[next])
}

/** `/approvals off` / `/approvals smart` and `approvals.mode` in Advanced settings: a warning titled for the mode, naming this bot or every bot. */
export const confirmLooseApprovals = (mode: 'off' | 'smart', allBots = false): Promise<boolean> =>
  ask(APPROVALS_WHAT[mode](allBots), APPROVALS_MESSAGE[mode](allBots), APPROVALS_TITLE[mode], APPROVALS_CONFIRM[mode])
