// @vitest-environment happy-dom
// While Hermes is away the page retries with backoff; the shell's "Hermes answers" signal (window.__hmHermesReady, bridge
// watchHermes) cuts the wait short. A fresh gateway module per test: its connection state lives in module variables.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const bridge = vi.hoisted(() => ({
  wsUrl: vi.fn(async (): Promise<string | null> => null),
  watchHermes: vi.fn(),
  startHermes: vi.fn()
}))

vi.mock('./bridge', async original => ({ ...(await original<typeof import('./bridge')>()), ...bridge }))

const settle = () => vi.advanceTimersByTimeAsync(0)
const tries = () => bridge.wsUrl.mock.calls.length

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.clearAllMocks()
  bridge.wsUrl.mockImplementation(async () => null)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Start the gateway with Hermes away: the first try has failed and the next one waits for its backoff. */
async function hermesAway() {
  const gateway = await import('./gateway')
  void gateway.connect()
  await settle()
  expect(tries()).toBe(1)
  return gateway
}

describe('reconnecting when Hermes answers', () => {
  test('the signal reconnects at once instead of waiting for the backoff', async () => {
    await hermesAway()
    await vi.advanceTimersByTimeAsync(100)
    expect(tries()).toBe(1)
    window.__hmHermesReady?.()
    await settle()
    expect(tries()).toBe(2)
  })

  test('it replaces the waiting try: no second one when that timer would have run', async () => {
    await hermesAway()
    bridge.wsUrl.mockImplementation(() => new Promise(() => {})) // the try the signal starts stays under way
    window.__hmHermesReady?.()
    await settle()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tries()).toBe(2)
  })

  test('without the signal the backoff still retries: 0.6, 1.2, 2.4 s', async () => {
    await hermesAway()
    await vi.advanceTimersByTimeAsync(599)
    expect(tries()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(tries()).toBe(2)
    await vi.advanceTimersByTimeAsync(1200)
    expect(tries()).toBe(3)
    await vi.advanceTimersByTimeAsync(2400)
    expect(tries()).toBe(4)
  })

  test('the shell is asked to watch once per outage, not on every try', async () => {
    await hermesAway()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tries()).toBeGreaterThan(4)
    expect(bridge.watchHermes).toHaveBeenCalledTimes(1)
  })

  test('a user reconnect asks again: the earlier watch may have ended', async () => {
    const gateway = await hermesAway()
    gateway.reconnectNow(false)
    await settle()
    expect(bridge.watchHermes).toHaveBeenCalledTimes(2)
  })

  test('a signal during a try that then fails: the next try goes at once, later ones back off again', async () => {
    const gateway = await import('./gateway')
    let fail = (_: string | null) => {}
    bridge.wsUrl.mockImplementationOnce(() => new Promise(resolve => (fail = resolve)))
    void gateway.connect()
    await settle()
    window.__hmHermesReady?.()
    fail(null)
    await settle()
    await settle()
    expect(tries()).toBe(2)
    await vi.advanceTimersByTimeAsync(1199)
    expect(tries()).toBe(2) // back to the backoff (attempt 2: 1.2 s)
    await vi.advanceTimersByTimeAsync(1)
    expect(tries()).toBe(3)
  })

  test('a dashboard that answers while the socket keeps failing does not loop', async () => {
    await hermesAway()
    window.__hmHermesReady?.()
    await settle()
    expect(tries()).toBe(2)
    await vi.advanceTimersByTimeAsync(1199)
    expect(tries()).toBe(2) // the backoff did not start over
    expect(bridge.watchHermes).toHaveBeenCalledTimes(1)
  })

  test('nothing happens before the first connect or with the socket open', async () => {
    const gateway = await import('./gateway')
    const { setState } = await import('./store')
    window.__hmHermesReady?.()
    await settle()
    expect(tries()).toBe(0)
    void gateway.connect()
    await settle()
    setState({ conn: 'open' })
    window.__hmHermesReady?.()
    await settle()
    expect(tries()).toBe(1)
  })

  test('logs connect_failed with its reason both for no_token and after client.connect errors', async () => {
    const diag = await import('./diaglog')
    diag.clearMemoryEvents()
    const gateway = await hermesAway()
    // Simulate dashboard coming up and client.connect rejecting after moving state to 'error' (attempt is already > 0).
    bridge.wsUrl.mockResolvedValue('ws://127.0.0.1:9119/api/ws?token=abc')
    vi.spyOn(gateway.client, 'connect').mockRejectedValue(new Error('WebSocket connection failed (WebSocket error before open)'))
    window.__hmHermesReady?.()
    await settle()
    await settle()
    const lines = diag.memoryEvents().map(l => l.slice(15))
    expect(lines).toContain('conn connect_failed why=no_token')
    expect(lines).toContain('conn connect_failed why=before_open')
  })

  test('overlapping connect and reconnectNow share one try and never run afterConnect before open', async () => {
    const sockets: FakeSocket[] = []
    class FakeSocket extends EventTarget {
      static readonly CONNECTING = 0
      static readonly OPEN = 1
      static readonly CLOSING = 2
      static readonly CLOSED = 3
      readyState = FakeSocket.CONNECTING
      sent: string[] = []
      constructor(public readonly url: string) {
        super()
        sockets.push(this)
      }
      send(data: string) {
        this.sent.push(data)
      }
      close() {
        this.readyState = FakeSocket.CLOSED
      }
      open() {
        this.readyState = FakeSocket.OPEN
        this.dispatchEvent(new Event('open'))
      }
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const gateway = await import('./gateway')
    let giveUrl = (_: string | null) => {}
    bridge.wsUrl.mockImplementation(() => new Promise(resolve => (giveUrl = resolve)))
    const req = vi.spyOn(gateway.client, 'request').mockResolvedValue({ sessions: [] } as never)

    // Two callers while wsUrl() is still pending share one try.
    const p1 = gateway.connect()
    const p2 = gateway.reconnectNow(false)
    expect(p2).toBe(p1)
    expect(tries()).toBe(1)

    // Handshake starts; socket is still CONNECTING.
    giveUrl('ws://127.0.0.1:9119/api/ws?token=abc')
    await settle()
    expect(sockets).toHaveLength(1)
    expect(gateway.client.connectionState).toBe('connecting')

    // Another reconnectNow and ready signal during CONNECTING must not open a second socket
    // or run afterConnect() while the socket is still connecting.
    const p3 = gateway.reconnectNow(false)
    expect(p3).toBe(p1)
    window.__hmHermesReady?.()
    await settle()
    expect(sockets).toHaveLength(1)
    expect(req).not.toHaveBeenCalled()

    // Socket finally opens: afterConnect runs once.
    sockets[0].open()
    await settle()
    await p1
    const listCalls = req.mock.calls.filter(([method]) => method === 'session.list').length
    expect(listCalls).toBe(1)

    // Calling connect() again while open is a no-op (no duplicate wsUrl or afterConnect).
    await gateway.connect()
    expect(tries()).toBe(1)
    expect(req.mock.calls.filter(([method]) => method === 'session.list').length).toBe(1)
  })

  test('reconnectNow while a try is in flight retries immediately if that try fails', async () => {
    const gateway = await import('./gateway')
    let finish = (_: string | null) => {}
    bridge.wsUrl.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)))
    void gateway.connect()
    await settle()
    expect(tries()).toBe(1)

    // User reconnect arrives while the first wsUrl() is still waiting.
    void gateway.reconnectNow(false)
    expect(tries()).toBe(1)

    // First try fails: the retry runs at once (0 ms) instead of waiting for backoff.
    finish(null)
    await settle()
    await settle()
    expect(tries()).toBe(2)
    expect(bridge.watchHermes).toHaveBeenCalledTimes(1)
  })

  test('closing the socket during afterConnect still schedules a reconnect', async () => {
    const sockets: FakeSocket[] = []
    class FakeSocket extends EventTarget {
      static readonly CONNECTING = 0
      static readonly OPEN = 1
      static readonly CLOSING = 2
      static readonly CLOSED = 3
      readyState = FakeSocket.CONNECTING
      constructor(public readonly url: string) {
        super()
        sockets.push(this)
      }
      send() {}
      close() {
        this.readyState = FakeSocket.CLOSED
      }
      open() {
        this.readyState = FakeSocket.OPEN
        this.dispatchEvent(new Event('open'))
      }
      drop() {
        this.readyState = FakeSocket.CLOSED
        this.dispatchEvent(new CloseEvent('close', { code: 1006 }))
      }
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const gateway = await import('./gateway')
    bridge.wsUrl
      .mockResolvedValueOnce('ws://127.0.0.1:9119/api/ws?token=abc')
      .mockResolvedValue(null)
    vi.spyOn(gateway.client, 'request').mockImplementation(() => new Promise(() => {}))

    const p = gateway.connect()
    await settle()
    sockets[0].open()
    await settle()
    expect(gateway.client.connectionState).toBe('open')

    // Socket drops while afterConnect is running: connectInFlight is already cleared so reconnect schedules.
    sockets[0].drop()
    await settle()
    await vi.advanceTimersByTimeAsync(600)
    expect(tries()).toBe(2)
    await p
  })
})
