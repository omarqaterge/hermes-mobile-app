import { describe, expect, it } from 'vitest'
import {
  ALL_PROFILES,
  filterAndGroupSkills,
  formatSkillCategory,
  mergeSkillsAcrossProfiles,
  nextGlobalToggle,
  orderSkillProfiles,
  scopeSingleProfile,
  skillTabLabel
} from './skills-scope'

describe('skills-scope', () => {
  it('orders default profile first and falls back when list is empty', () => {
    expect(orderSkillProfiles([], 'default')).toEqual([{ name: 'default', is_default: true }])
    expect(orderSkillProfiles([], ALL_PROFILES)).toEqual([{ name: 'default', is_default: true }])
    expect(
      orderSkillProfiles(
        [
          { name: 'work', display_name: 'Work' },
          { name: 'default', is_default: true },
          { name: 'coding', display_name: 'Coding' }
        ],
        'default'
      ).map(p => p.name)
    ).toEqual(['default', 'work', 'coding'])
  })

  it('formats tab labels with localized Default fallback and custom names', () => {
    expect(skillTabLabel({ name: 'default', is_default: true }, 'Default')).toBe('Default')
    expect(skillTabLabel({ name: 'default', is_default: true, display_name: 'Personal' }, 'Default')).toBe('Personal')
    expect(skillTabLabel({ name: 'work', bot_title: 'Work Bot' }, 'Default')).toBe('Work Bot')
    expect(skillTabLabel({ name: 'coding' }, 'Default')).toBe('coding')
  })

  it('formats category slugs into clean headings with acronyms preserved', () => {
    expect(formatSkillCategory('autonomous-ai-agents')).toBe('Autonomous AI agents')
    expect(formatSkillCategory('software-development')).toBe('Software development')
    expect(formatSkillCategory('note-taking')).toBe('Note taking')
    expect(formatSkillCategory('general')).toBe('General')
    expect(formatSkillCategory(undefined)).toBe('General')
  })

  it('merges skills across profiles and computes on, off, and mixed states', () => {
    const merged = mergeSkillsAcrossProfiles(
      {
        default: [
          { name: 'alpha', enabled: true, category: 'general', description: 'Alpha skill', usage: 2 },
          { name: 'beta', enabled: true, category: 'creative', usage: 1 },
          { name: 'gamma', enabled: false, category: 'creative' },
          { name: 'default-only', enabled: true, category: 'general' }
        ],
        work: [
          { name: 'alpha', enabled: true, category: 'general', usage: 3 },
          { name: 'beta', enabled: false, category: 'creative', description: 'Beta skill' },
          { name: 'gamma', enabled: false, category: 'creative' },
          { name: 'work-only', enabled: false, category: 'research' }
        ]
      },
      ['default', 'work']
    )
    const byName = new Map(merged.map(s => [s.name, s]))

    expect(byName.get('alpha')).toMatchObject({ state: 'on', enabled: true, profiles: ['default', 'work'], enabledIn: ['default', 'work'], usage: 5 })
    expect(byName.get('beta')).toMatchObject({ state: 'mixed', enabled: false, description: 'Beta skill', profiles: ['default', 'work'], enabledIn: ['default'] })
    expect(byName.get('gamma')).toMatchObject({ state: 'off', enabled: false, profiles: ['default', 'work'], enabledIn: [] })
    expect(byName.get('default-only')).toMatchObject({ state: 'on', profiles: ['default'], enabledIn: ['default'] })
    expect(byName.get('work-only')).toMatchObject({ state: 'off', profiles: ['work'], enabledIn: [] })
  })

  it('computes global toggle direction: on -> off, off/mixed -> on', () => {
    expect(nextGlobalToggle({ state: 'on' })).toBe(false)
    expect(nextGlobalToggle({ state: 'off' })).toBe(true)
    expect(nextGlobalToggle({ state: 'mixed' })).toBe(true)
  })

  it('filters by query (including formatted category) and enabled flag (keeping mixed in All)', () => {
    const merged = mergeSkillsAcrossProfiles(
      {
        default: [
          { name: 'claude-code', enabled: true, category: 'autonomous-ai-agents', description: 'Coding CLI' },
          { name: 'notes', enabled: false, category: 'note-taking', description: 'Local notes' }
        ],
        work: [
          { name: 'claude-code', enabled: false, category: 'autonomous-ai-agents', description: 'Coding CLI' },
          { name: 'notes', enabled: false, category: 'note-taking', description: 'Local notes' }
        ]
      },
      ['default', 'work']
    )
    expect(filterAndGroupSkills(merged, '', true).map(([cat, rows]) => [cat, rows.map(r => r.name)])).toEqual([
      ['autonomous-ai-agents', ['claude-code']]
    ])
    expect(filterAndGroupSkills(merged, 'note taking', false).map(([cat]) => cat)).toEqual(['note-taking'])
    expect(scopeSingleProfile([{ name: 'a', enabled: true }], 'default')[0].state).toBe('on')
  })
})
