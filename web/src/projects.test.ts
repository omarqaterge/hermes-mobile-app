// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PANEL_VALUES_TTL_MS } from './panelvalues'
import { setState } from './store'

const rpcMock = vi.fn()
const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({}))

vi.mock('./gateway', () => ({
  rpc: (...args: unknown[]) => rpcMock(...args),
  composerPrefill: vi.fn(),
  errText: (e: unknown) => String(e),
  newSession: vi.fn()
}))

vi.mock('./api', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  qs: () => ''
}))

const P = await import('./projects')

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function mountProjects(profile: string): {
  getSnap: () => ReturnType<typeof P.useProjects>
  rerender: (nextProfile: string) => void
  getCommits: () => number
  unmount: () => void
} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  let latest!: ReturnType<typeof P.useProjects>
  let commits = 0

  function Probe({ p }: { p: string }) {
    latest = P.useProjects(p)
    commits++
    return null
  }

  act(() => {
    root.render(createElement(Probe, { p: profile }))
  })

  return {
    getSnap: () => latest,
    rerender: (nextProfile: string) => {
      act(() => {
        root.render(createElement(Probe, { p: nextProfile }))
      })
    },
    getCommits: () => commits,
    unmount: () => {
      act(() => root.unmount())
      host.remove()
    }
  }
}

describe('projects store caching, throttling, and race safety', () => {
  beforeEach(() => {
    localStorage.clear()
    rpcMock.mockReset()
    apiMock.mockReset()
    apiMock.mockResolvedValue({})
    setState({ conn: 'open', profile: 'default' })
    P.resetProjects()
  })

  afterEach(() => {
    vi.useRealTimers()
    P.resetProjects()
  })

  it('hydrates synchronously from localStorage hm.projects.v1.<profile> with caps and ignores corrupt JSON', () => {
    const manyProjects = Array.from({ length: 25 }, (_, i) => ({
      id: `p-${i}`,
      name: `Project ${i}`
    }))
    const manySessions = Array.from({ length: 65 }, (_, i) => ({
      id: `s-${i}`,
      title: `Session ${i}`,
      last_active: 1000 + i
    }))
    localStorage.setItem(
      'hm.projects.v1.default',
      JSON.stringify({
        projects: manyProjects,
        activeId: 'p-1',
        sessions: { 'p-0': manySessions, 'p-24': [{ id: 'dropped', title: 'Dropped' }] }
      })
    )
    localStorage.setItem('hm.projects.v1.broken', '{not valid json')

    const m = mountProjects('default')
    expect(m.getSnap().loaded).toBe(true)
    expect(m.getSnap().projects).toHaveLength(20)
    expect(m.getSnap().activeId).toBe('p-1')
    expect(m.getSnap().sessions['p-0']).toHaveLength(50)
    expect(m.getSnap().sessions['p-24']).toBeUndefined()
    expect(rpcMock).not.toHaveBeenCalled()

    m.rerender('broken')
    expect(m.getSnap().loaded).toBe(false)
    expect(m.getSnap().projects).toEqual([])
    m.unmount()
  })

  it('preserves per-profile projects and sessions across A -> B -> A profile switches without flashing empty', async () => {
    rpcMock.mockImplementation(async (method: string) => {
      if (method === 'projects.list') {
        const p = localStorage.getItem('test.which') || 'a'
        return { projects: [{ id: `proj-${p}`, name: `Proj ${p}` }], active_id: `proj-${p}` }
      }
      return {}
    })

    setState({ conn: 'open', profile: 'alpha' })
    localStorage.setItem('test.which', 'alpha')
    const m = mountProjects('alpha')
    P.refreshProjects()
    await act(async () => {
      await flush()
    })
    expect(m.getSnap().projects.map(p => p.id)).toEqual(['proj-alpha'])

    setState({ profile: 'beta' })
    localStorage.setItem('test.which', 'beta')
    m.rerender('beta')
    P.refreshProjects()
    await act(async () => {
      await flush()
    })
    expect(m.getSnap().projects.map(p => p.id)).toEqual(['proj-beta'])

    // Switch back to alpha: immediately returns cached alpha projects with loaded: true
    setState({ profile: 'alpha' })
    m.rerender('alpha')
    expect(m.getSnap().loaded).toBe(true)
    expect(m.getSnap().projects.map(p => p.id)).toEqual(['proj-alpha'])
    expect(m.getSnap().activeId).toBe('proj-alpha')
    m.unmount()
  })

  it('throttles refreshProjects by TTL, deduplicates concurrent calls, and skips emit when unchanged', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)

    let resolveFirst!: (v: unknown) => void
    const firstPending = new Promise(r => {
      resolveFirst = r
    })
    const payload = { projects: [{ id: 'p1', name: 'One' }], active_id: 'p1' }
    rpcMock.mockImplementationOnce(() => firstPending).mockImplementation(async () => payload)

    const m = mountProjects('default')
    const beforeCommits = m.getCommits()

    // Two concurrent refreshProjects calls produce only one RPC.
    P.refreshProjects()
    P.refreshProjects()
    expect(rpcMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst(payload)
      await Promise.resolve()
    })
    expect(m.getSnap().projects).toHaveLength(1)
    const commitsAfterLoad = m.getCommits()
    expect(commitsAfterLoad).toBeGreaterThan(beforeCommits)

    // Within TTL: skipped
    vi.advanceTimersByTime(PANEL_VALUES_TTL_MS - 1000)
    P.refreshProjects()
    expect(rpcMock).toHaveBeenCalledTimes(1)

    // After TTL with identical data: fetches once, emits 0 times (no extra commit)
    vi.advanceTimersByTime(2000)
    await act(async () => {
      P.refreshProjects()
      await Promise.resolve()
    })
    expect(rpcMock).toHaveBeenCalledTimes(2)
    expect(m.getCommits()).toBe(commitsAfterLoad)

    // force = true bypasses TTL
    await act(async () => {
      P.refreshProjects(true)
      await Promise.resolve()
    })
    expect(rpcMock).toHaveBeenCalledTimes(3)
    m.unmount()
  })

  it('does not orphan in-flight loadProjectSessions when refreshProjects runs concurrently', async () => {
    let resolveSessions!: (v: unknown) => void
    const sessionsPending = new Promise(r => {
      resolveSessions = r
    })
    rpcMock.mockImplementation((method: string) => {
      if (method === 'projects.project_sessions') return sessionsPending
      if (method === 'projects.list') {
        return Promise.resolve({ projects: [{ id: 'p1', name: 'Project 1' }], active_id: 'p1' })
      }
      return Promise.resolve({})
    })

    const m = mountProjects('default')
    act(() => {
      P.loadProjectSessions('p1')
    })
    expect(m.getSnap().loadingSessions['p1']).toBe(true)

    // Concurrent refreshProjects completes before project_sessions resolves
    await act(async () => {
      P.refreshProjects(true)
      await flush()
    })
    expect(m.getSnap().projects).toHaveLength(1)

    // Now project_sessions resolves: must NOT be discarded by listToken
    await act(async () => {
      resolveSessions({
        project: {
          previewSessions: [{ id: 'c1', title: 'Chat 1', last_active: 200 }],
          repos: [{ groups: [{ sessions: [{ id: 'c2', title: 'Chat 2', last_active: 300 }] }] }]
        }
      })
      await flush()
    })
    expect(m.getSnap().loadingSessions['p1']).toBeUndefined()
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['c2', 'c1'])
    m.unmount()
  })

  it('fails open on RPC errors and allows retries', async () => {
    rpcMock
      .mockRejectedValueOnce(new Error('list down'))
      .mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Recovered' }], active_id: null })
      .mockRejectedValueOnce(new Error('sessions down'))

    const m = mountProjects('default')
    await act(async () => {
      P.refreshProjects()
      await flush()
    })
    expect(m.getSnap().loaded).toBe(false)

    // Retry succeeds immediately without waiting for TTL
    await act(async () => {
      P.refreshProjects()
      await flush()
    })
    expect(m.getSnap().loaded).toBe(true)
    expect(m.getSnap().projects[0]?.name).toBe('Recovered')

    // loadProjectSessions fails open and clears loading flag
    await act(async () => {
      P.loadProjectSessions('p1')
      await flush()
    })
    expect(m.getSnap().loadingSessions['p1']).toBeUndefined()
    expect(m.getSnap().sessions['p1']).toEqual([])
    m.unmount()
  })

  it('addProjectSessionLocal and removeProjectSessionLocal update state, cache, and emit optimistically', async () => {
    rpcMock.mockImplementation(async (method: string) => {
      if (method === 'projects.list') return { projects: [{ id: 'p1', name: 'Proj 1' }], active_id: 'p1' }
      return {}
    })
    const m = mountProjects('default')
    await act(async () => {
      P.refreshProjects(true)
      await flush()
    })

    act(() => {
      P.addProjectSessionLocal('p1', { id: 'c1', title: 'First', last_active: 100 })
      P.addProjectSessionLocal('p1', { id: 'c2', title: 'Second', last_active: 200 })
      P.addProjectSessionLocal('p1', { id: 'c3', title: 'Middle', last_active: 150 }, 1)
    })
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['c2', 'c3', 'c1'])

    // Re-adding an existing session dedupes and preserves missing fields.
    act(() => {
      P.addProjectSessionLocal('p1', { id: 'c1' }, 0)
    })
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['c1', 'c2', 'c3'])
    expect(m.getSnap().sessions['p1']?.[0].title).toBe('First')

    // Persisted in localStorage cache.
    const cached = JSON.parse(localStorage.getItem('hm.projects.v1.default') || 'null')
    expect(cached.sessions.p1.map((s: { id: string }) => s.id)).toEqual(['c1', 'c2', 'c3'])

    // Removing updates snapshot and cache.
    act(() => {
      P.removeProjectSessionLocal('p1', 'c2')
    })
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['c1', 'c3'])
    const cachedAfter = JSON.parse(localStorage.getItem('hm.projects.v1.default') || 'null')
    expect(cachedAfter.sessions.p1.map((s: { id: string }) => s.id)).toEqual(['c1', 'c3'])
    m.unmount()
  })

  it('assignChatToProject persists via membership PATCH when backend supports project_id/project_membership', async () => {
    apiMock.mockResolvedValueOnce({ ok: true, project_id: 'p1' })
    rpcMock.mockResolvedValue({
      project: { previewSessions: [{ id: 'c1', title: 'Chat 1', last_active: 500 }] }
    })
    const m = mountProjects('default')
    let res!: Awaited<ReturnType<typeof P.assignChatToProject>>
    await act(async () => {
      res = await P.assignChatToProject({ id: 'p1', name: 'One', primary_path: '/work/one' }, { id: 'c1', title: 'Chat 1' })
      await flush()
    })
    expect(res).toEqual({ ok: true, persistedVia: 'membership' })
    expect(apiMock).toHaveBeenCalledWith('PATCH', '/api/sessions/c1', {
      project_membership: { state: 'assigned', project_id: 'p1' }
    })
    expect(rpcMock).not.toHaveBeenCalledWith('session.workspace.move', expect.anything())
    expect(rpcMock).toHaveBeenCalledWith('projects.project_sessions', { project_id: 'p1', session_limit: 50 })
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['c1'])
    m.unmount()
  })

  it('assignChatToProject falls back to session.workspace.move on Hermes 0.21.5 when PATCH omits project_id', async () => {
    // Older Hermes 0.21.5 ignores unknown body fields and returns { ok: true } without project_id/project_membership.
    apiMock.mockResolvedValueOnce({ ok: true })
    rpcMock.mockImplementation(async (method: string) => {
      if (method === 'session.workspace.move') return { ok: true }
      if (method === 'projects.project_sessions') {
        return { project: { previewSessions: [{ id: 'c2', title: 'Chat 2', last_active: 600 }] } }
      }
      return {}
    })
    const m = mountProjects('default')
    let res!: Awaited<ReturnType<typeof P.assignChatToProject>>
    await act(async () => {
      res = await P.assignChatToProject(
        { id: 'p2', name: 'Legacy', folders: [{ path: '/root/projects/legacy' }] },
        { id: 'c2', title: 'Chat 2' }
      )
      await flush()
    })
    expect(res).toEqual({ ok: true, persistedVia: 'workspace' })
    expect(rpcMock).toHaveBeenCalledWith('session.workspace.move', {
      session_key: 'c2',
      cwd: '/root/projects/legacy'
    })
    expect(rpcMock).toHaveBeenCalledWith('projects.project_sessions', { project_id: 'p2', session_limit: 50 })
    expect(m.getSnap().sessions['p2']?.map(s => s.id)).toEqual(['c2'])
    m.unmount()
  })

  it('assignChatToProject keeps optimistic local assignment for folderless projects or offline backends', async () => {
    apiMock.mockRejectedValueOnce(new Error('offline'))
    const m = mountProjects('default')
    let res!: Awaited<ReturnType<typeof P.assignChatToProject>>
    await act(async () => {
      res = await P.assignChatToProject({ id: 'p-nofolder', name: 'Folderless' }, { id: 'c3', title: 'Local Chat' })
      await flush()
    })
    expect(res).toEqual({ ok: true, persistedVia: 'local' })
    expect(rpcMock).not.toHaveBeenCalled()
    // Must NOT roll back local assignment.
    expect(m.getSnap().sessions['p-nofolder']?.map(s => s.id)).toEqual(['c3'])

    // Workspace move failure also keeps optimistic assignment.
    apiMock.mockResolvedValueOnce({ ok: true })
    rpcMock.mockRejectedValueOnce(new Error('move failed'))
    await act(async () => {
      res = await P.assignChatToProject(
        { id: 'p-nofolder', name: 'WithDir', primary_path: '/tmp/dir' },
        { id: 'c4', title: 'Local Chat 2' }
      )
      await flush()
    })
    expect(res).toEqual({ ok: true, persistedVia: 'local' })
    expect(m.getSnap().sessions['p-nofolder']?.map(s => s.id)).toEqual(['c4', 'c3'])
    m.unmount()
  })

  it('assignChatsToProject assigns deduplicated batches and detachChatFromProject removes locally and best-effort PATCHes', async () => {
    apiMock.mockResolvedValue({ ok: true, project_membership: { state: 'assigned', project_id: 'p1' } })
    rpcMock.mockResolvedValue({ project: { previewSessions: [] } })
    const m = mountProjects('default')
    await act(async () => {
      await P.assignChatsToProject({ id: 'p1', name: 'Batch' }, [
        { id: 'b1', title: 'B1' },
        { id: 'b2', title: 'B2' },
        { id: 'b1', title: 'B1 dup' }
      ])
    })
    expect(apiMock).toHaveBeenCalledTimes(2)

    // Seed local sessions, then detach one even if PATCH rejects on an older backend.
    act(() => {
      P.addProjectSessionLocal('p1', { id: 'b1', title: 'B1' })
      P.addProjectSessionLocal('p1', { id: 'b2', title: 'B2' })
    })
    apiMock.mockRejectedValueOnce(new Error('405 unsupported'))
    await act(async () => {
      await P.detachChatFromProject('p1', 'b1')
    })
    expect(m.getSnap().sessions['p1']?.map(s => s.id)).toEqual(['b2'])
    expect(apiMock).toHaveBeenLastCalledWith('PATCH', '/api/sessions/b1', {
      project_membership: { state: 'detached' }
    })
    m.unmount()
  })
})
