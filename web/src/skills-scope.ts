// Pure helpers for Skills profile tabs and global (All profiles) skill toggling.
export const ALL_PROFILES = '*'

export interface SkillRow {
  name: string
  description?: string
  category?: string
  enabled?: boolean
  usage?: number
  provenance?: string
  path?: string
  revoked?: string
}

export interface SkillProfile {
  name: string
  is_default?: boolean
  display_name?: string
  bot_title?: string
}

export type SkillToggleState = 'on' | 'off' | 'mixed'

export interface ScopedSkill extends SkillRow {
  /** Profile ids that contain this skill. */
  profiles: string[]
  /** Profile ids where this skill is currently enabled. */
  enabledIn: string[]
  /** Aggregate toggle state across `profiles`: on (all), off (none), or mixed (some). */
  state: SkillToggleState
}

const ACRONYMS = new Set(['ai', 'api', 'cli', 'css', 'db', 'html', 'ios', 'json', 'llm', 'mcp', 'ml', 'os', 'pdf', 'sql', 'ssh', 'stt', 'tts', 'ui', 'url', 'ux'])

/** Order profiles with the default profile first; fall back to `fallbackProfile` before profiles finish loading. */
export function orderSkillProfiles(profiles: SkillProfile[], fallbackProfile: string): SkillProfile[] {
  if (!profiles.length) {
    const name = fallbackProfile && fallbackProfile !== ALL_PROFILES ? fallbackProfile : 'default'
    return [{ name, is_default: name === 'default' }]
  }
  const isDef = (p: SkillProfile) => Boolean(p.is_default || p.name === 'default')
  return [...profiles.filter(isDef), ...profiles.filter(p => !isDef(p))]
}

/** Display label for a profile tab: custom display/bot title, else `defaultLabel` for the default profile, else its name. */
export function skillTabLabel(p: SkillProfile, defaultLabel: string): string {
  const custom = (p.display_name || p.bot_title || '').trim()
  if (custom) return custom
  if (p.is_default || p.name === 'default') return defaultLabel
  return p.name
}

/** Turn a category slug (e.g. `autonomous-ai-agents`) into a readable heading (`Autonomous AI agents`). */
export function formatSkillCategory(cat?: string): string {
  const raw = (cat || 'general').trim()
  if (!raw) return 'General'
  const words = raw.split(/[-_/\s]+/).filter(Boolean)
  return words
    .map((w, i) => {
      const lower = w.toLowerCase()
      if (ACRONYMS.has(lower)) return lower === 'ios' ? 'iOS' : lower.toUpperCase()
      if (i === 0) return lower.charAt(0).toUpperCase() + lower.slice(1)
      return lower
    })
    .join(' ')
}

/** Convert one profile's skill list into `ScopedSkill` rows. */
export function scopeSingleProfile(skills: SkillRow[], profile: string): ScopedSkill[] {
  return skills.map(s => {
    const on = Boolean(s.enabled)
    return {
      ...s,
      enabled: on,
      profiles: [profile],
      enabledIn: on ? [profile] : [],
      state: on ? 'on' : 'off'
    }
  })
}

/** Merge skills across multiple profiles by skill name, preserving order and computing on/off/mixed state. */
export function mergeSkillsAcrossProfiles(byProfile: Record<string, SkillRow[]>, orderedProfileNames: string[]): ScopedSkill[] {
  const byName = new Map<
    string,
    {
      base: SkillRow
      profiles: string[]
      enabledIn: string[]
      usage: number
    }
  >()

  for (const prof of orderedProfileNames) {
    const list = byProfile[prof]
    if (!list) continue
    for (const s of list) {
      const existing = byName.get(s.name)
      if (!existing) {
        byName.set(s.name, {
          base: { ...s },
          profiles: [prof],
          enabledIn: s.enabled ? [prof] : [],
          usage: s.usage ?? 0
        })
      } else {
        if (!existing.profiles.includes(prof)) existing.profiles.push(prof)
        if (s.enabled && !existing.enabledIn.includes(prof)) existing.enabledIn.push(prof)
        existing.usage += s.usage ?? 0
        if (!existing.base.description && s.description) existing.base.description = s.description
        if (!existing.base.category && s.category) existing.base.category = s.category
        if (!existing.base.provenance && s.provenance) existing.base.provenance = s.provenance
        if (!existing.base.path && s.path) existing.base.path = s.path
      }
    }
  }

  const out: ScopedSkill[] = []
  for (const entry of byName.values()) {
    const state: SkillToggleState =
      entry.enabledIn.length === 0 ? 'off' : entry.enabledIn.length === entry.profiles.length ? 'on' : 'mixed'
    out.push({
      ...entry.base,
      usage: entry.usage,
      enabled: state === 'on',
      profiles: entry.profiles,
      enabledIn: entry.enabledIn,
      state
    })
  }
  return out
}

/** Next target value when toggling a skill globally: all-on turns off; off or mixed turns on for all profiles. */
export function nextGlobalToggle(skill: Pick<ScopedSkill, 'state'>): boolean {
  return skill.state !== 'on'
}

/** Filter skills by search query and enabled-only flag, then group by category (A–Z). */
export function filterAndGroupSkills(skills: ScopedSkill[], query: string, onlyOn: boolean): Array<[string, ScopedSkill[]]> {
  const needle = query.trim().toLowerCase()
  const out: Record<string, ScopedSkill[]> = {}
  for (const s of skills) {
    if (onlyOn && s.state === 'off') continue
    const cat = s.category || 'general'
    if (needle) {
      const hay = `${s.name} ${s.description || ''} ${cat} ${formatSkillCategory(cat)}`.toLowerCase()
      if (!hay.includes(needle)) continue
    }
    ;(out[cat] ||= []).push(s)
  }
  return Object.entries(out).sort(([a], [b]) => a.localeCompare(b))
}
