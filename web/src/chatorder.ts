// Order of the side panel's Chats list (spec 3.13, decision chats-ordered-by-last-activity.md). Unpinned chats are
// always grouped into date sections (Today, Yesterday, This week, This month, Older) by a snapshot of each chat's
// last activity (chatsnapshot.ts), newest first. Only Pinned chats are manual across the whole list; unpinned chats
// can be reordered within their own date section (stored in order.manual with the leading SECTION_ORDER_TAG marker).
// Legacy flat manual arrays without SECTION_ORDER_TAG are ignored so date sections always appear.
// The order is of top-level chats only; rows nested under a chat (sub-agents) are drawn inside that chat's own
// row container, so they move with it and never need a place of their own here.
export interface OrderRow {
  id: string
  started_at?: number
}

export const DAY_GROUPS = ['Today', 'Yesterday', 'This week', 'This month', 'Older'] as const
export type DayGroup = (typeof DAY_GROUPS)[number]

/** Prefix for within-section custom orders in Order.manual (no chat id starts with #). Legacy flat manual arrays
 *  from older versions lack this prefix and are ignored so date sections are always shown. */
export const SECTION_ORDER_TAG = '#sections'

/** When a chat was created, in ms. */
export const createdMs = (r: OrderRow): number => (r.started_at || 0) * 1000

const byId = (a: OrderRow, b: OrderRow) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const byActivity = <T extends OrderRow>(activity: (r: T) => number) => (a: T, b: T) =>
  activity(b) - activity(a) || createdMs(b) - createdMs(a) || byId(a, b)

/** The date group of a chat's last activity, as seen at `now` (the snapshot's time, so headings stay put too). */
export function dayLabel(ms: number, now: number = Date.now()): DayGroup {
  if (!ms) return 'Older'
  const startOf = (x: number) => new Date(new Date(x).toDateString()).getTime()
  const days = Math.round((startOf(now) - startOf(ms)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'This week'
  if (days < 31) return 'This month'
  return 'Older'
}

/** The saved within-section ids from Order.manual, ignoring legacy flat custom orders that lack SECTION_ORDER_TAG. */
export function sectionManualIds(manual: string[] | null | undefined): string[] {
  return Array.isArray(manual) && manual[0] === SECTION_ORDER_TAG ? manual.slice(1) : []
}

/** Replace one date section's ids in Order.manual while keeping other sections' custom order intact. */
export function replaceSectionOrder(manual: string[] | null | undefined, sectionIds: string[]): string[] | null {
  const drop = new Set(sectionIds)
  const kept = sectionManualIds(manual).filter(id => !drop.has(id))
  const next = [...kept, ...sectionIds]
  return next.length ? [SECTION_ORDER_TAG, ...next] : null
}

/** Remove one chat id from Order.manual (e.g. when new activity moves it to the top of Today, or on pin/delete). */
export function removeManualId(manual: string[] | null | undefined, id: string): string[] | null {
  const cur = sectionManualIds(manual)
  if (!cur.includes(id)) return cur.length ? [SECTION_ORDER_TAG, ...cur] : null
  const next = cur.filter(x => x !== id)
  return next.length ? [SECTION_ORDER_TAG, ...next] : null
}

/** Order the chats belonging to a single date section: recent activity newest-first, honouring any within-section
 *  drag order for placed chats while placing newly active/created chats above them and older newly loaded chats below. */
export function orderSection<T extends OrderRow>(
  rows: T[],
  manual: string[] | null | undefined,
  activity: (r: T) => number = createdMs
): T[] {
  const cmp = byActivity(activity)
  const ids = sectionManualIds(manual)
  if (!ids.length) return [...rows].sort(cmp)
  const pos = new Map(ids.map((id, i) => [id, i]))
  const placed = rows.filter(r => pos.has(r.id))
  if (!placed.length) return [...rows].sort(cmp)
  const newestPlaced = Math.max(...placed.map(activity))
  const above = rows.filter(r => !pos.has(r.id) && activity(r) > newestPlaced).sort(cmp)
  const middle = placed.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!)
  const below = rows.filter(r => !pos.has(r.id) && activity(r) <= newestPlaced).sort(cmp)
  return [...above, ...middle, ...below]
}

/** Group unpinned chats into non-empty date sections (Today → Older) by last activity, ordering each section by
 *  recent activity with optional within-section drag positions. */
export function groupByDate<T extends OrderRow>(
  rows: T[],
  manual: string[] | null | undefined,
  activity: (r: T) => number = createdMs,
  asOf: number = Date.now()
): Array<{ group: DayGroup; rows: T[] }> {
  const buckets = new Map<DayGroup, T[]>()
  for (const r of rows) {
    const g = dayLabel(activity(r), asOf)
    const list = buckets.get(g)
    if (list) list.push(r)
    else buckets.set(g, [r])
  }
  const out: Array<{ group: DayGroup; rows: T[] }> = []
  for (const group of DAY_GROUPS) {
    const list = buckets.get(group)
    if (list?.length) out.push({ group, rows: orderSection(list, manual, activity) })
  }
  return out
}

/** The unpinned chats in list order across all date sections (Today → Older). */
export function orderChats<T extends OrderRow>(
  rows: T[],
  manual: string[] | null = null,
  activity: (r: T) => number = createdMs,
  asOf: number = Date.now()
): T[] {
  return groupByDate(rows, manual, activity, asOf).flatMap(g => g.rows)
}

/** A saved order rebuilt from the rows on show (`shown`): the ids set aside for now (`aside`) go back to their places in
 *  `before`, so a chat that is away in the Needs you group returns where it was. */
export function restoreAside(shown: string[], before: string[], aside: ReadonlySet<string>): string[] {
  const out = shown.filter(id => !aside.has(id))
  before.forEach((id, i) => {
    if (aside.has(id)) out.splice(Math.min(i, out.length), 0, id)
  })
  return out
}

/** The activity times of a snapshot: each listed chat's time now. */
export function activityTimes<T extends OrderRow>(rows: T[], activity: (r: T) => number): Map<string, number> {
  return new Map(rows.map(r => [r.id, activity(r)]))
}

/** Whether two snapshots' times are the same (same chats, same times). */
export function sameTimes(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [id, t] of a) if (b.get(id) !== t) return false
  return true
}

/** A frozen activity: a chat's time from the snapshot, or, for a chat that came after it, its time now. */
export function frozenActivity<T extends OrderRow>(times: Map<string, number>, live: (r: T) => number): (r: T) => number {
  return r => times.get(r.id) ?? live(r)
}

/** The snapshot's times for a new list of chats, without sorting the others again: a chat the snapshot has keeps its
 *  time; a chat it lacks gets its time now when that is no newer than every time in it (a longer page, "Show older
 *  chats": it joins at the bottom), else its creation time (an old chat whose new message brought it into the page is
 *  placed where it was made, out of the way, until the next snapshot puts it on top). Chats no longer listed drop out. */
export function mergeListed<T extends OrderRow>(times: Map<string, number>, rows: T[], live: (r: T) => number): Map<string, number> {
  let oldest = Infinity
  for (const t of times.values()) oldest = Math.min(oldest, t)
  const out = new Map<string, number>()
  for (const r of rows) {
    const t = times.get(r.id)
    if (t !== undefined) out.set(r.id, t)
    else {
      const now = live(r)
      out.set(r.id, now <= oldest ? now : createdMs(r))
    }
  }
  return out
}
