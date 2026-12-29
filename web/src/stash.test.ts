// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { STASH_MAX, clearStashes, deleteStash, editStash, getStash, pushStash, stashes, takeStash } from './stash'

beforeEach(() => localStorage.clear())

describe('stash', () => {
  it('keeps the newest first and takes by id', () => {
    const a = pushStash('a', null)
    const b = pushStash('b', 'c1')
    expect(stashes().map(s => s.text)).toEqual(['b', 'a'])
    expect(stashes()[0].chat).toBe('c1')
    expect(takeStash(a.id)?.text).toBe('a')
    expect(stashes().map(s => s.id)).toEqual([b.id])
  })
  it('reads by id without deleting via getStash', () => {
    const a = pushStash('first', 'c1')
    const b = pushStash('second', null)
    expect(getStash(a.id)?.text).toBe('first')
    expect(getStash('missing')).toBeNull()
    expect(stashes().map(s => s.id)).toEqual([b.id, a.id])
  })
  it('edits a stash in place and rejects missing or blank edits', () => {
    const a = pushStash('alpha', 'c1')
    const b = pushStash('beta', 'c2')
    const c = pushStash('gamma', null)
    const updated = editStash(b.id, '  beta revised\nline 2  ')
    expect(updated?.id).toBe(b.id)
    expect(updated?.chat).toBe('c2')
    expect(updated?.text).toBe('beta revised\nline 2')
    expect(stashes().map(s => [s.id, s.text])).toEqual([
      [c.id, 'gamma'],
      [b.id, 'beta revised\nline 2'],
      [a.id, 'alpha']
    ])
    expect(editStash(b.id, '   \n  ')).toBeNull()
    expect(editStash('missing', 'valid')).toBeNull()
    expect(getStash(b.id)?.text).toBe('beta revised\nline 2')
  })
  it('deletes only the matching stash via deleteStash', () => {
    const a = pushStash('a', null)
    const b = pushStash('b', 'c1')
    expect(deleteStash(a.id)).toBe(true)
    expect(stashes().map(s => s.id)).toEqual([b.id])
    expect(deleteStash(a.id)).toBe(false)
    expect(deleteStash('missing')).toBe(false)
    expect(stashes().map(s => s.id)).toEqual([b.id])
  })
  it('drops the oldest beyond the cap', () => {
    for (let i = 0; i < STASH_MAX + 3; i++) pushStash(`t${i}`, null)
    const l = stashes()
    expect(l).toHaveLength(STASH_MAX)
    expect(l[0].text).toBe(`t${STASH_MAX + 2}`)
    expect(l[l.length - 1].text).toBe('t3')
  })
  it('returns null for an unknown id', () => {
    pushStash('a', null)
    expect(takeStash('nope')).toBeNull()
    expect(stashes()).toHaveLength(1)
  })
  it('gives [] for corrupt storage and clears', () => {
    localStorage.setItem('hm.stash.v1', '{bad')
    expect(stashes()).toEqual([])
    localStorage.setItem('hm.stash.v1', '{"a":1}')
    expect(stashes()).toEqual([])
    pushStash('a', null)
    clearStashes()
    expect(stashes()).toEqual([])
  })
})
