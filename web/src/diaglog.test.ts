// @vitest-environment happy-dom
// The diagnostic log's rule: free text can't get in, on any path, and the text a report may send is scrubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkedFields,
  classifyConnectError,
  clearMemoryEvents,
  logEvent,
  memoryEvents,
  noteCloseReason,
  noteConn,
  noteConnFail,
  noteRpc,
  noteWsClose,
  routeName,
  stackFrames
} from './diaglog'
import { diagnosticsText, setDiagnosticsEnabled } from './diagnostics'

const CANARIES = [
  'call my doctor about the results',
  '/sdcard/Documents/private.pdf',
  'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'me@example.org',
  'https://example.org/a?token=x',
  'line\nbreak'
]

beforeEach(() => clearMemoryEvents())
afterEach(() => localStorage.clear())

describe('logEvent', () => {
  it('turns anything but a short code into ?', () => {
    for (const c of CANARIES) {
      clearMemoryEvents()
      logEvent('area', 'event', { field: c })
      expect(memoryEvents()[0]).toMatch(/ area event field=\?$/)
    }
    expect(checkedFields({ code: 401, ok: true, name: 'TimeoutError', v: '1.4.0+devtools', none: null })).toEqual(['code', '401', 'ok', 'true', 'name', 'TimeoutError', 'v', '1.4.0+devtools'])
  })

  it('keeps only names of the right shape', () => {
    logEvent('Bad Area', 'an event', { 'a key': 1 })
    expect(memoryEvents()[0]).toMatch(/ unknown unknown unknown=1$/)
  })

  it('allows a stack only in `at`', () => {
    expect(checkedFields({ at: 'index-abc.js:1:22,other.js:3:4' })[1]).toBe('index-abc.js:1:22,other.js:3:4')
    expect(checkedFields({ other: 'index-abc.js:1:22,other.js:3:4' })[1]).toBe('?')
    expect(checkedFields({ at: 'see /sdcard/x for me@example.org' })[1]).toBe('?')
  })

  it('writes nothing while the log is off', () => {
    localStorage.setItem('hm.diagOff', '1')
    logEvent('a', 'b')
    expect(memoryEvents()).toEqual([])
  })

  it('keeps a date and no year, and stays bounded', () => {
    for (let i = 0; i < 350; i++) logEvent('a', 'b', { n: i })
    expect(memoryEvents()).toHaveLength(300)
    expect(memoryEvents()[299]).toMatch(/^\d\d-\d\d \d\d:\d\d:\d\d a b n=349$/)
  })
})

describe('what is taken from an error', () => {
  it('keeps file places, not the words', () => {
    const e = new TypeError('Cannot read /sdcard/Documents/private.pdf for me@example.org')
    e.stack = `TypeError: Cannot read /sdcard/Documents/private.pdf for me@example.org\n    at send (file:///android_asset/assets/index-abc.js:12:34)\n    at file:///android_asset/assets/index-abc.js:56:78\n    at file:///android_asset/assets/index-abc.js:56:78`
    expect(stackFrames(e)).toBe('index-abc.js:12:34,index-abc.js:56:78')
    const msg = new Error('could not open my_private_diary.ts:12:3')
    msg.stack = `Error: could not open my_private_diary.ts:12:3\n    at run (file:///a/index-abc.js:1:2)`
    expect(stackFrames(msg)).toBe('index-abc.js:1:2')
    const inApp = new Error('x')
    inApp.stack = 'Error: x\n    at run (file:///android_asset/www/index.html:2:81234)\n    at file:///android_asset/www/index.html:2:555'
    expect(stackFrames(inApp)).toBe('index.html:2:81234,index.html:2:555')
    const noStack = new Error('words')
    noStack.stack = ''
    expect(stackFrames(noStack)).toBe('none')
    const longFrames = Array.from({ length: 6 }, (_, i) => `    at fn (file:///a/${'longname'.repeat(12)}${i}.js:10:20)`).join('\n')
    const longErr = new Error('x')
    longErr.stack = `Error: x\n${longFrames}`
    const bounded = stackFrames(longErr)
    expect(bounded.length).toBeLessThanOrEqual(400)
    expect(bounded).not.toBe('none')
    expect(checkedFields({ at: bounded })[1]).toBe(bounded)
  })

  it('a failed call keeps its method and code, mapping gateway client errors without words', () => {
    noteRpc('session.list', 5, Object.assign(new Error('call my doctor about the results'), { code: -32000 }))
    noteRpc('prompt.submit', 5, new TypeError('me@example.org'))
    noteRpc('session.list', 5, 'a plain string with call my doctor')
    noteRpc('model.options', 2, new Error('gateway not connected'))
    noteRpc('session.list', 100, new Error('WebSocket closed'))
    noteRpc('session.resume', 120_000, new Error('request timed out after 120s: session.resume'))
    expect(memoryEvents().map(l => l.slice(15))).toEqual([
      'rpc fail method=session.list ms=5 code=-32000',
      'rpc fail method=prompt.submit ms=5 code=TypeError',
      'rpc fail method=session.list ms=5 code=other',
      'rpc fail method=model.options ms=2 code=not_connected',
      'rpc fail method=session.list ms=100 code=ws_closed',
      'rpc fail method=session.resume ms=120000 code=timeout'
    ])
  })

  it('a quick answer is not logged, a slow one is', () => {
    noteRpc('session.list', 200)
    expect(memoryEvents()).toEqual([])
    noteRpc('session.list', 12_000)
    expect(memoryEvents()[0]).toMatch(/rpc slow method=session\.list ms=12000$/)
  })

  it('an outage is two lines, however many tries it took', () => {
    noteConn('closed')
    noteConn('error')
    noteConn('closed')
    noteConn('open')
    const lines = memoryEvents().map(l => l.slice(15))
    expect(lines[0]).toBe('conn lost state=closed')
    expect(lines[1]).toMatch(/^conn open down_s=\d+ tries=3$/)
    expect(lines).toHaveLength(2)
  })

  it('classifies WebSocket connect failures and close codes once per outage without free text', () => {
    expect(classifyConnectError(new Error('WebSocket connection failed (WebSocket error before open)'))).toEqual({ why: 'before_open' })
    expect(classifyConnectError(new Error('WebSocket connection failed (WebSocket closed during handshake: code 4403 origin_mismatch call my doctor)'))).toEqual({
      why: 'handshake_close',
      code: 4403
    })
    expect(classifyConnectError(new Error('WebSocket connection failed (no WebSocket open within 15000 ms)'))).toEqual({ why: 'timeout' })
    expect(classifyConnectError(new Error('gateway connect() requires a ws:// or wss:// URL string, got "secret"'))).toEqual({ why: 'bad_url' })
    expect(classifyConnectError(new TypeError('call my doctor'))).toEqual({ why: 'other', error: 'TypeError' })

    // Startup no_token, then dashboard comes up and WebSocket errors before open with close 1006: each logged once.
    noteConnFail('no_token')
    noteConnFail('no_token')
    noteConn('error')
    noteConnFail(new Error('WebSocket connection failed (WebSocket error before open)'))
    noteWsClose(1006)
    noteConn('closed')
    // Retry with the same error + close code produces no duplicates.
    noteConn('error')
    noteConnFail(new Error('WebSocket connection failed (WebSocket error before open)'))
    noteWsClose(1006)
    noteConn('closed')
    noteConn('open')

    // Later drop from open folds the close code or invalidation reason straight into `conn lost`.
    noteWsClose(1001)
    noteConn('closed')
    noteConn('open')
    noteCloseReason('heartbeat')
    noteConn('closed')

    const lines = memoryEvents().map(l => l.slice(15))
    expect(lines[0]).toBe('conn connect_failed why=no_token')
    expect(lines[1]).toBe('conn lost state=error')
    expect(lines[2]).toBe('conn connect_failed why=before_open')
    expect(lines[3]).toBe('conn ws_close code=1006')
    expect(lines[4]).toMatch(/^conn open down_s=\d+ tries=4$/)
    expect(lines[5]).toBe('conn lost state=closed code=1001')
    expect(lines[6]).toMatch(/^conn open down_s=\d+ tries=1$/)
    expect(lines[7]).toBe('conn lost state=closed why=heartbeat')
    expect(lines).toHaveLength(8)
  })

  it('a route is only its first part', () => {
    expect(routeName('/api/plugins/hermes-mobile/canvas/doc?id=My%20secret%20note')).toBe('canvas')
    expect(routeName('/api/profiles/work-private?x=1')).toBe('profiles')
    expect(routeName('/api/plugins/hermes-mobile/')).toBe('other')
    expect(routeName('/Weird/Path')).toBe('other')
  })

  it('api() logs HTTP 403 refusals alongside 0, 401 and 5xx without free text', async () => {
    const { api } = await import('./api')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.includes('/forbidden')) return new Response(JSON.stringify({ detail: 'call my doctor secret' }), { status: 403 })
      if (u.includes('/missing')) return new Response(JSON.stringify({ detail: 'not found' }), { status: 404 })
      return new Response('{}', { status: 200 })
    })
    try {
      await expect(api('GET', '/api/forbidden/private-name', undefined, { profile: false })).rejects.toThrow()
      await expect(api('GET', '/api/missing', undefined, { profile: false })).rejects.toThrow()
      await api('GET', '/api/ok', undefined, { profile: false })
      const lines = memoryEvents().map(l => l.slice(15))
      expect(lines.some(l => /^api fail method=get route=forbidden status=403 ms=\d+$/.test(l))).toBe(true)
      expect(lines.some(l => l.includes('route=missing'))).toBe(false)
      expect(lines.join('\n')).not.toContain('private-name')
      expect(lines.join('\n')).not.toContain('doctor')
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('the text a report may send', () => {
  const native = { enabled: true, phone: { maker: 'somemaker', api: 34 }, lines: ['11-03 12:00:00 app start version=1.4.0', '11-03 12:00:01 crash java type=RuntimeException thread=main at=MainActivity.onCreate:12'] }
  const plugin = {
    enabled: true,
    facts: { python: '3.12.1' },
    services: [{ name: 'dashboard', alive: false, log_kb: 3 }],
    crashes: [{ service: 'dashboard', type: 'ValueError', at: ['gateway/run.py:12'], count: 2 }],
    events: ['11-03 12:00:02 turn end secs=3']
  }

  it('has every section, with the phone last so a cut keeps it', () => {
    const t = diagnosticsText(native, plugin, [], [])
    expect(t.indexOf('# Agent side')).toBeLessThan(t.indexOf('# App events'))
    expect(t.indexOf('# App events')).toBeLessThan(t.indexOf('# Phone'))
    expect(t).toContain('maker=somemaker api=34')
    expect(t).toContain('at=MainActivity.onCreate:12')
    expect(t).toContain('crash service=dashboard type=ValueError count=2 at=gateway/run.py:12')
    expect(t).toContain('service name=dashboard alive=false log_kb=3')
  })

  it('a crash type of the wrong shape from the plugin is not shown', () => {
    const t = diagnosticsText(native, { ...plugin, crashes: [{ service: 'dashboard', type: 'Alice my private message', at: [], count: 1 }] }, [], [])
    expect(t).toContain('type=unknown')
    expect(t).not.toContain('Alice')
  })

  it('scrubs every section, so a line that got past the rules is still caught', () => {
    const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
    const chat = 'please call my doctor about the results'
    const t = diagnosticsText(
      { ...native, lines: [`x ${key}`, `y ${chat}`, 'z me@example.org'] },
      { ...plugin, events: [`a ${key}`, `b ${chat}`], crashes: [] },
      [chat],
      []
    )
    expect(t).not.toContain(key)
    expect(t).not.toContain('call my doctor')
    expect(t).not.toContain('me@example.org')
  })

  it('a phone-side version survives the scrubber', () => {
    const t = diagnosticsText({ ...native, phone: { webview: '140.0.7339.207', termux: '0.118.1', android: '14' } }, null, [], [])
    expect(t).toContain('webview=140.0.7339.207 termux=0.118.1 android=14')
  })

  it('says when the agent side is missing', () => {
    expect(diagnosticsText(native, null, [], [])).toContain('Not available')
  })

  it('in a plain browser it has the memory events and no phone section', () => {
    const t = diagnosticsText(null, plugin, [], ['11-03 12:00:00 conn lost state=closed'])
    expect(t).toContain('conn lost')
    expect(t).not.toContain('# Phone')
  })

  it('stays under what the relay takes, even with every section full, and keeps agent facts, services and crashes', () => {
    const many = Array.from({ length: 2000 }, (_, i) => `11-03 12:00:00 fill the_log number=${i} aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`)
    const t = diagnosticsText({ ...native, lines: many }, { ...plugin, events: many }, [], [])
    expect(t.length).toBeLessThanOrEqual(60_000)
    expect(t).toContain('# Phone')
    expect(t).toContain('number=1999')
    expect(t).toContain('python=3.12.1')
    expect(t).toContain('service name=dashboard alive=false log_kb=3')
    expect(t).toContain('crash service=dashboard type=ValueError count=2 at=gateway/run.py:12')
  })

  it('turning the log off then back on while offline keeps the pending clear for Hermes', () => {
    setDiagnosticsEnabled(false)
    setDiagnosticsEnabled(true)
    const pending = JSON.parse(localStorage.getItem('hm.diagPending') || '{}') as { enabled?: boolean; clear?: boolean }
    expect(pending.clear).toBe(true)
    expect(pending.enabled).toBe(true)
  })

  it('survives malformed plugin fields without dropping App events or Phone', () => {
    const weird = { facts: 'bad', services: { dashboard: 'up' }, crashes: 'bad', events: 123 } as unknown as Parameters<typeof diagnosticsText>[1]
    const t = diagnosticsText(native, weird, [], [])
    expect(t).toContain('# App events')
    expect(t).toContain('app start version=1.4.0')
    expect(t).toContain('# Phone')
    expect(t).toContain('maker=somemaker')
  })
})
