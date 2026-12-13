// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { matchCommands, usableInApp, type CommandEntry } from './commands'
import hermesCommands from '../vendor/hermes-commands.json'
import desktopRegistry from '../vendor/desktop-slash-registry.json'

const cmd = (name: string): CommandEntry => ({ name, desc: `/${name}`, kind: 'command' })
const skill = (name: string): CommandEntry => ({ name, desc: 'Skill', kind: 'skill' })

// Commands intentionally kept in the mobile slash autocomplete menu (docs/decisions/mobile-slash-commands.md).
const KEPT_COMMANDS = [
  'agents',
  'blueprint',
  'btw',
  'bundles',
  'compress',
  'context',
  'diff',
  'goal',
  'init',
  'learn',
  'loop',
  'moa',
  'personality',
  'plan',
  'refine',
  'review',
  'subgoal',
  'suggestions',
  'usage',
  'worktree',
  'yolo'
]

// Commands removed from the mobile slash autocomplete menu (canonical names + aliases).
const REMOVED_COMMANDS = [
  // Terminal / TUI / desktop / server-only
  'mouse', 'density', 'logs', 'battery', 'focus', 'prompt', 'compose', 'wake', 'egress', 'handoff',
  'browser', 'journey', 'learning', 'memory-graph', 'whoami', 'codex-runtime', 'codex_runtime',
  'subscription', 'upgrade', 'topup',
  // Mobile architecture / policy
  'bg', 'heartbeat', 'hb', 'debug',
  // Replaced by redesign UI
  'queue', 'q', 'steer', 's', 'branch', 'fork', 'retry', 'undo', 'rollback', 'save', 'export',
  'import', 'approvals', 'tools', 'status', 'version', 'v', 'help'
]

describe('mobile slash autocomplete filtering', () => {
  it('keeps every approved mobile slash command', () => {
    for (const name of KEPT_COMMANDS) {
      expect(usableInApp(cmd(name)), `/${name} should stay visible`).toBe(true)
    }
  })

  it('hides terminal, policy-held, and UI-covered commands and their aliases', () => {
    for (const name of REMOVED_COMMANDS) {
      expect(usableInApp(cmd(name)), `/${name} should be hidden`).toBe(false)
      expect(usableInApp(cmd(name.toUpperCase())), `/${name.toUpperCase()} should be hidden`).toBe(false)
    }
  })

  it('always keeps skills regardless of command hide lists', () => {
    expect(usableInApp(skill('debug'))).toBe(true)
    expect(usableInApp(skill('status'))).toBe(true)
    expect(usableInApp(skill('custom-skill'))).toBe(true)
  })

  it('matches the exact visible canonical command set from pinned Hermes + TUI extras', () => {
    const aliases = new Set(Object.keys(hermesCommands.aliases))
    const tuiExtra = ['density', 'logs', 'mouse', 'sessions']
    const catalogCanonical = [...new Set([...hermesCommands.names.filter(n => !aliases.has(n)), ...tuiExtra])]
    const visible = catalogCanonical.filter(n => usableInApp(cmd(n))).sort()
    expect(visible).toEqual([...KEPT_COMMANDS].sort())
  })

  it('filters matchCommands results while sorting commands before skills', () => {
    const entries: CommandEntry[] = [
      cmd('bg'),
      cmd('branch'),
      cmd('btw'),
      cmd('bundles'),
      cmd('mouse'),
      skill('build-apk')
    ]
    expect(matchCommands(entries, '/b').map(e => e.name)).toEqual(['btw', 'bundles', 'build-apk'])
    expect(matchCommands(entries, '/m')).toEqual([])
  })

  it('leaves /fast disposition owned by desktop-slash-registry.json for now', () => {
    expect((desktopRegistry as Record<string, string | null>)['/fast']).toBe('advanced')
    expect(usableInApp(cmd('fast'))).toBe(false)
  })
})
