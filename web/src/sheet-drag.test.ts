// @vitest-environment happy-dom
// Bottom sheets (useSheetDrag.ts): where a sheet goes when let go, and how much it stretches when pulled up.
import { describe, expect, test } from 'vitest'
import { CLOSE_PX, STRETCH_MAX, sheetRest, sheetStretch } from './components/useSheetDrag'

describe('sheetRest: a sheet let go goes back to its height or closes', () => {
  test('a short slow drag springs back', () => {
    expect(sheetRest(60, 600, 600)).toBe('open')
  })
  test('a long drag closes', () => {
    expect(sheetRest(CLOSE_PX + 1, 2000, 600)).toBe('closed')
  })
  test('a short sheet closes at a third of its height', () => {
    expect(sheetRest(70, 2000, 180)).toBe('closed')
    expect(sheetRest(50, 2000, 180)).toBe('open')
  })
  test('a flick closes after a short distance, a twitch does not', () => {
    expect(sheetRest(40, 50, 600)).toBe('closed')
    expect(sheetRest(20, 10, 600)).toBe('open')
  })
  test('a pull up always springs back', () => {
    expect(sheetRest(-300, 50, 600)).toBe('open')
  })
  test('trailing velocity: flicking back up cancels closing unless pulled past 60 %', () => {
    expect(sheetRest(150, 400, 600, -0.8)).toBe('open')
    expect(sheetRest(400, 400, 600, -0.8)).toBe('closed')
  })
})

describe('sheetStretch: pulled up, the sheet stretches less and less', () => {
  test('nothing for no pull or a downward one', () => {
    expect(sheetStretch(0, 600)).toBe(0)
    expect(sheetStretch(-20, 600)).toBe(0)
  })
  test('grows with the pull but never past the most', () => {
    const a = sheetStretch(50, 600)
    const b = sheetStretch(200, 600)
    const c = sheetStretch(5000, 600)
    expect(a).toBeGreaterThan(0)
    expect(b).toBeGreaterThan(a)
    expect(c).toBeLessThanOrEqual(STRETCH_MAX)
    expect(b - a).toBeLessThan(a * 3) // slower than the finger
  })
})
