// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { jobScheduleWords } from './components/Screens'

const NOW = new Date(2026, 10, 23, 19, 28, 0) // 23 Nov 2026 19:28 local

describe('jobScheduleWords', () => {
  it('formats daily schedules without repeating the next run', () => {
    expect(jobScheduleWords({ schedule: '0 9 * * *' }, NOW)).toBe('Every day at 09:00')
    expect(jobScheduleWords({ schedule: { kind: 'cron', expr: '0 9 * * *', display: '0 9 * * *' } }, NOW)).toBe('Every day at 09:00')
    expect(jobScheduleWords({ schedule: 'every day at 9am' }, NOW)).toBe('Every day at 09:00')
  })

  it('formats weekday schedules without repeating the next run', () => {
    expect(jobScheduleWords({ schedule: '0 8 * * 1-5' }, NOW)).toBe('Weekdays at 08:00')
    expect(jobScheduleWords({ schedule: { kind: 'cron', expr: '0 8 * * 1-5' } }, NOW)).toBe('Weekdays at 08:00')
    expect(jobScheduleWords({ schedule: 'weekdays at 8am' }, NOW)).toBe('Weekdays at 08:00')
  })

  it('formats interval schedules without repeating the next run', () => {
    expect(jobScheduleWords({ schedule: 'every 2h' }, NOW)).toBe('Every 2 hours')
    expect(jobScheduleWords({ schedule: { kind: 'interval', minutes: 120, display: 'every 2h' } }, NOW)).toBe('Every 2 hours')
    expect(jobScheduleWords({ schedule: 'every 30m' }, NOW)).toBe('Every 30 minutes')
    expect(jobScheduleWords({ schedule: { kind: 'interval', minutes: 60 } }, NOW)).toBe('Every hour')
  })

  it('shows "Runs once" for one-off jobs, including structured past one-offs', () => {
    expect(jobScheduleWords({ schedule: 'in 30m' }, NOW)).toBe('Runs once')
    expect(jobScheduleWords({ schedule: '2027-01-01T09:00:00Z' }, NOW)).toBe('Runs once')
    expect(jobScheduleWords({ schedule: { kind: 'once', run_at: '2027-01-01T09:00:00Z', display: 'once in 30m' } }, NOW)).toBe('Runs once')
    expect(jobScheduleWords({ schedule: { kind: 'once', run_at: '2020-01-01T09:00:00Z', display: 'once' } }, NOW)).toBe('Runs once')
  })

  it('returns null for complex or unreadable schedules instead of guessing', () => {
    expect(jobScheduleWords({ schedule: '0 3 1 1 *' }, NOW)).toBeNull()
    expect(jobScheduleWords({ schedule: '*/15 9-17 * * 1-5' }, NOW)).toBeNull()
    expect(jobScheduleWords({ schedule: 'whenever' }, NOW)).toBeNull()
    expect(jobScheduleWords({ schedule: '@reboot' }, NOW)).toBeNull()
    expect(jobScheduleWords({ schedule: '' }, NOW)).toBeNull()
    // Must not guess "Runs once" when jobEditSchedule falls back to next_run_at for an unreadable schedule.
    expect(jobScheduleWords({ schedule: 'custom-trigger', next_run_at: '2027-01-01T09:00:00Z' }, NOW)).toBeNull()
  })
})
