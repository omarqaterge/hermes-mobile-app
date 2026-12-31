// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ api: apiMock }))
vi.mock('./gateway', () => ({ loadSessionsSoon: vi.fn(), requestChat: () => '' }))

import { bannerItems, resetActivityForTest, startActivityPolling } from './activity'
import { setAppAway } from './motion'
import { setState } from './store'

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

describe('activity polling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    apiMock.mockReset()
    apiMock.mockResolvedValue({ items: [], waiting: [], nested: {} })
    resetActivityForTest()
    setAppAway(false)
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    setState({ conn: 'open', activity: [], waiting: [], requests: [], active: null })
  })

  afterEach(() => {
    resetActivityForTest()
    vi.useRealTimers()
  })

  test('bannerItems hides the open chat live turn but keeps review and other chats', () => {
    const items = [
      { session: 's1', text: 'working', short: 'working', review: false, ts: 1 },
      { session: 's1', text: 'reviewing', short: 'review', review: true, ts: 2 },
      { session: 's2', text: 'other', short: 'other', review: false, ts: 3 }
    ]
    expect(bannerItems(items, 's1', true).map(i => i.text)).toEqual(['reviewing', 'other'])
    expect(bannerItems(items, 's1', false).map(i => i.text)).toEqual(['working', 'reviewing', 'other'])
  })

  test('polls at 9s when idle or during only the open chat turn, and speeds up to 3s for banner/waiting work', async () => {
    startActivityPolling()
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(1)

    // Idle: no poll at 6.5s, polls at 9s.
    await vi.advanceTimersByTimeAsync(6_500)
    expect(apiMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(apiMock).toHaveBeenCalledTimes(2)

    // Open chat's own live turn stays at 9s idle pace (it has the WebSocket stream).
    setState({
      active: { storedId: 's1', running: true } as never,
      activity: [{ session: 's1', text: 'working', short: 'working', review: false, ts: 5 }]
    })
    await vi.advanceTimersByTimeAsync(6_500)
    expect(apiMock).toHaveBeenCalledTimes(2)

    // Background work visible in the banner switches schedule to 3s.
    apiMock.mockResolvedValue({ items: [{ session: 's2', text: 'bg', short: 'bg', ts: 10 }], waiting: [], nested: {} })
    await vi.advanceTimersByTimeAsync(2_500)
    expect(apiMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(apiMock).toHaveBeenCalledTimes(4)
  })

  test('stops polling while app is away or disconnected and resumes on wake', async () => {
    startActivityPolling()
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(1)

    setAppAway(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(apiMock).toHaveBeenCalledTimes(1)

    setAppAway(false)
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(2)
  })

  test('visibilitychange always polls immediately even right after an earlier poll', async () => {
    startActivityPolling()
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(1)

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(2)

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(apiMock).toHaveBeenCalledTimes(3)
  })
})
