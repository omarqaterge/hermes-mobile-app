import { describe, expect, test } from 'vitest'
import type { NativeSetup } from './bridge'
import { appsPlan, flowNav, flowPages, nextStep, probeState, progressView, recommendedGaps, replaceDue, REPLACE_TTL_MS, setupSteps, flowWatchActive, shizukuAutoKind, shizukuWatchActive, shouldOpenFlow, termuxNoRunCommand, type FlowPage, type FlowStep, type PreHermes, type Remote, type StepId } from './setupflow'

const native: NativeSetup = { termux: true, runCommand: true, notifications: true, batteryApp: true, batteryTermux: true, termuxApi: true, shizuku: true, startError: '', maker: 'google' }
const remote: Remote = { plugin: true, enabled: true, enabledList: ['hermes-mobile'], phone: { files: true, termux_api: true, shizuku: 'ok' } }
const st = (steps: ReturnType<typeof setupSteps>, id: string) => steps.find(s => s.id === id)?.state

describe('setupSteps / nextStep', () => {
  test('a PC-installed phone with everything working has no next step', () => {
    const steps = setupSteps(native, 'open', remote, true)
    expect(nextStep(steps)).toBeNull()
    expect(steps.every(s => s.state === 'ok' || s.state === 'skip')).toBe(true)
  })
  test('Hermes not running → the next step is hermes', () => {
    expect(nextStep(setupSteps(native, 'closed', null, null))?.id).toBe('hermes')
    expect(nextStep(setupSteps(native, 'connecting', null, null))?.id).toBe('hermes') // still being checked
    // the app has not tried yet (the setup flow opens before the first connection attempt): being checked, not missing
    expect(setupSteps(native, 'idle', null, null).find(r => r.id === 'hermes')?.state).toBe('wait')
  })
  test('running, no model → model', () => {
    expect(nextStep(setupSteps(native, 'open', remote, false))?.id).toBe('model')
  })
  test('the plugin comes before the model, installed before enabled', () => {
    expect(nextStep(setupSteps(native, 'open', { ...remote, plugin: false, enabled: null }, false))?.id).toBe('plugin')
    expect(nextStep(setupSteps(native, 'open', { ...remote, enabled: false }, false))?.id).toBe('enabled')
  })
  test('answers that have not arrived are waiting, never missing', () => {
    const steps = setupSteps(native, 'open', null, null)
    expect(st(steps, 'plugin')).toBe('wait')
    expect(st(steps, 'model')).toBe('wait')
    expect(st(steps, 'files')).toBe('skip')
  })
  test('no native bridge (a browser): Android rows are skipped, never bad', () => {
    const steps = setupSteps(null, 'open', remote, true)
    for (const id of ['termux', 'run', 'notif', 'bat-app', 'bat-termux', 'autostart']) expect(st(steps, id)).toBe('skip')
    expect(nextStep(steps)).toBeNull()
  })
  test('recommended rows are listed but never block', () => {
    const steps = setupSteps({ ...native, batteryApp: false }, 'open', remote, true)
    expect(st(steps, 'bat-app')).toBe('bad')
    expect(nextStep(steps)).toBeNull()
    expect(recommendedGaps(steps).map(s => s.id)).toEqual(['bat-app'])
  })
  test('Autostart: a tip only where the shell found an Autostart page, ✓ once the user says Done', () => {
    for (const autostart of ['list', 'app', 'settings', 'info'] as const) expect(st(setupSteps({ ...native, autostart }, 'open', remote, true), 'autostart')).toBe('info')
    // no such switch on this phone (Pixel/AOSP, Samsung…), or an older shell that doesn't say: no row, whatever the maker
    expect(st(setupSteps({ ...native, autostart: '' }, 'open', remote, true), 'autostart')).toBe('skip')
    expect(st(setupSteps({ ...native, maker: 'xiaomi' }, 'open', remote, true), 'autostart')).toBe('skip')
    expect(recommendedGaps(setupSteps({ ...native, autostart: 'list' }, 'open', remote, true))).toEqual([])
    const pre = { probe: null, progress: null, shizukuDone: false, autostartDone: true }
    expect(st(setupSteps({ ...native, autostart: 'list' }, 'open', remote, true, pre), 'autostart')).toBe('ok')
  })
  test('Shizuku battery: bad when installed but limited, ok when unrestricted, skipped when not installed or an older build', () => {
    const rowOf = (n: NativeSetup) => setupSteps(n, 'open', remote, true).find(s => s.id === 'bat-shizuku')
    expect(rowOf({ ...native, shizuku: true, batteryShizuku: false })).toEqual({ id: 'bat-shizuku', required: false, state: 'bad' })
    expect(rowOf({ ...native, shizuku: true, batteryShizuku: true })).toEqual({ id: 'bat-shizuku', required: false, state: 'ok' })
    expect(rowOf({ ...native, shizuku: false, batteryShizuku: false })?.state).toBe('skip')
    expect(rowOf({ ...native, shizuku: true })?.state).toBe('skip') // older app build: not reported
    expect(setupSteps(null, 'open', remote, true).find(s => s.id === 'bat-shizuku')?.state).toBe('skip')
  })
  test('Shizuku starts by itself: required on Android 11+, only once Shizuku works, hidden on 10 and older or older builds', () => {
    const auto = { sdk: true, wss: true, paired: true, last: 'ok' }
    const rowOf = (n: NativeSetup, r = remote) => setupSteps(n, 'open', r, true).find(s => s.id === 'shizuku-auto')
    expect(rowOf({ ...native, shizukuAuto: auto })).toEqual({ id: 'shizuku-auto', required: true, state: 'ok' })
    expect(rowOf({ ...native, shizukuAuto: { ...auto, paired: false } })?.state).toBe('bad')
    expect(rowOf({ ...native, shizukuAuto: { ...auto, wss: false } })?.state).toBe('bad')
    expect(rowOf({ ...native, shizukuAuto: { ...auto, sdk: false, paired: false } })?.state).toBe('skip')
    expect(rowOf({ ...native })?.state).toBe('skip') // older app build
    expect(rowOf({ ...native, shizukuAuto: { ...auto, paired: false } }, { ...remote, phone: { ...remote.phone!, shizuku: 'off' } })?.state).toBe('skip') // Shizuku not working yet
    expect(rowOf({ ...native, shizuku: false, shizukuAuto: { ...auto, paired: false } })?.state).toBe('skip')
    expect(setupSteps(null, 'open', remote, true).find(s => s.id === 'shizuku-auto')?.state).toBe('skip')
  })
  test('shizukuAutoKind: what the row says', () => {
    expect(shizukuAutoKind({ sdk: true, wss: true, paired: true, last: 'ok' })).toBe('ok')
    expect(shizukuAutoKind({ sdk: true, wss: false, paired: false, last: '' })).toBe('installer')
    expect(shizukuAutoKind({ sdk: true, wss: true, paired: false, last: 'not-paired' })).toBe('pair')
    expect(shizukuAutoKind({ sdk: true, wss: true, paired: false, last: 'untrusted-network' })).toBe('pair')
  })
  test('Shizuku battery limit is recommended: listed, never blocks', () => {
    const steps = setupSteps({ ...native, batteryShizuku: false }, 'open', remote, true)
    expect(nextStep(steps)).toBeNull()
    expect(recommendedGaps(steps).map(s => s.id)).toEqual(['bat-shizuku'])
  })
  test('Shizuku (what Hermes can do with it) is a required row, not a recommendation', () => {
    const steps = setupSteps(native, 'open', remote, true)
    expect(steps.find(s => s.id === 'shizuku')?.required).toBe(true)
    const off = setupSteps(native, 'open', { ...remote, phone: { files: true, termux_api: true, shizuku: 'off' } }, true)
    expect(nextStep(off)?.id).toBe('shizuku')
    expect(recommendedGaps(off).map(s => s.id)).not.toContain('shizuku')
  })
  test('the phone scripts row is hidden until the shell says they are old, and never blocks', () => {
    expect(st(setupSteps(native, 'open', remote, true), 'scripts')).toBe('skip')
    expect(st(setupSteps({ ...native, phoneScriptsOld: false }, 'open', remote, true), 'scripts')).toBe('skip')
    const old = setupSteps({ ...native, phoneScriptsOld: true }, 'open', remote, true)
    expect(st(old, 'scripts')).toBe('bad')
    expect(old.find(s => s.id === 'scripts')?.required).toBe(false)
    expect(nextStep(old)).toBeNull()
  })
  test('Termux:API and Shizuku missing on Android are bad even before Hermes answers', () => {
    const steps = setupSteps({ ...native, termuxApi: false, shizuku: false }, 'closed', null, null)
    expect(st(steps, 'termux-api')).toBe('bad')
    expect(st(steps, 'shizuku')).toBe('bad')
  })
})

describe('shouldOpenFlow', () => {
  const none = { welcomeDone: false, flowDone: false }
  test('everything fine → never opens', () => {
    expect(shouldOpenFlow(setupSteps(native, 'open', remote, true), none)).toBe(false)
  })
  test('no model on a first run → opens', () => {
    expect(shouldOpenFlow(setupSteps(native, 'open', remote, false), none)).toBe(true)
  })
  test('a recommended gap opens it once, on a first run only', () => {
    const steps = setupSteps({ ...native, batteryTermux: false }, 'open', remote, true)
    expect(shouldOpenFlow(steps, none)).toBe(true)
    expect(shouldOpenFlow(steps, { welcomeDone: false, flowDone: true })).toBe(false)
    expect(shouldOpenFlow(steps, { welcomeDone: true, flowDone: false })).toBe(false)
  })
  test('a plugin that is installed but not enabled for this profile does not interrupt', () => {
    expect(shouldOpenFlow(setupSteps(native, 'open', { ...remote, enabled: false }, true), none)).toBe(false)
  })
  test('Shizuku not working on a first run → opens (it is required)', () => {
    const off = setupSteps(native, 'open', { ...remote, phone: { files: true, termux_api: true, shizuku: 'off' } }, true)
    expect(shouldOpenFlow(off, none)).toBe(true)
    expect(shouldOpenFlow(off, { welcomeDone: false, flowDone: true })).toBe(false)
  })
  test('only Shizuku starting by itself missing on a first run → opens', () => {
    const steps = setupSteps({ ...native, shizukuAuto: { sdk: true, wss: true, paired: false, last: '' } }, 'open', remote, true)
    expect(steps.find(s => s.id === 'shizuku-auto')?.state).toBe('bad')
    expect(shouldOpenFlow(steps, none)).toBe(true)
    expect(shouldOpenFlow(steps, { welcomeDone: false, flowDone: true })).toBe(false)
  })
  test('plugin not installed on a first run → opens', () => {
    expect(shouldOpenFlow(setupSteps(native, 'open', { ...remote, plugin: false }, true), none)).toBe(true)
  })
})

// App-first setup: the steps before Hermes exists (get the apps, start Shizuku, run the installer, its progress).
describe('app-first steps', () => {
  const fresh: NativeSetup = {
    ...native, termux: false, runCommand: false, termuxApi: false, termuxBoot: false, termuxBootStopped: false, shizuku: false,
    canInstall: false, devOptions: false, wirelessDebugging: false, termuxSigner: ''
  }
  const allApps: NativeSetup = { ...fresh, termux: true, termuxApi: true, termuxBoot: true, shizuku: true, runCommand: true, canInstall: true, termuxSigner: 'fdroid' }
  const pre = (p: Partial<PreHermes> = {}): PreHermes => ({ probe: 'unknown', progress: null, shizukuDone: false, ...p })
  const active = { active: true, lines: ['STEP packages Termux packages'], done: false, fail: '' }
  test('no Termux → the next step is apps', () => {
    expect(nextStep(setupSteps(fresh, 'closed', null, null, pre()))?.id).toBe('apps')
  })
  test('one helper app missing → still apps (all four are required)', () => {
    for (const k of ['termuxApi', 'termuxBoot', 'shizuku'] as const) expect(nextStep(setupSteps({ ...allApps, [k]: false }, 'closed', null, null, pre()))?.id).toBe('apps')
  })
  test('apps present → Start Shizuku comes before the installer, and moves on once Shizuku was seen running', () => {
    expect(nextStep(setupSteps(allApps, 'closed', null, null, pre({ probe: 'not-allowed' })))?.id).toBe('shizuku-start')
    expect(nextStep(setupSteps(allApps, 'closed', null, null, pre({ probe: 'not-allowed', shizukuDone: true })))?.id).toBe('installer')
  })
  test('no skip: without a stored "done" the Start Shizuku step stays, whatever else is known', () => {
    for (const probe of ['unknown', 'not-allowed', 'no-services', 'denied'] as const) {
      expect(st(setupSteps(allApps, 'closed', null, null, pre({ probe, shizukuDone: false })), 'shizuku-start')).toBe('bad')
    }
    expect(st(setupSteps(allApps, 'closed', null, null, pre({ probe: 'not-allowed', shizukuDone: true })), 'shizuku-start')).toBe('ok')
    // Shizuku seen running: the step stays up for its tick; the page then stores "done" itself
    expect(st(setupSteps({ ...allApps, shizukuRunning: true }, 'closed', null, null, pre({ probe: 'not-allowed' })), 'shizuku-start')).toBe('bad')
  })
  test('apps present, no dashboard, Termux refuses commands (start fails) → installer', () => {
    const steps = setupSteps({ ...allApps, startError: 'refused' }, 'closed', null, null, pre({ probe: 'not-allowed', shizukuDone: true }))
    expect(nextStep(steps)?.id).toBe('installer')
    expect(st(steps, 'installer')).toBe('bad')
  })
  test('a half-finished install (Termux allows us, not finished) → installer', () => {
    expect(nextStep(setupSteps(allApps, 'closed', null, null, pre({ probe: 'no-services', shizukuDone: true })))?.id).toBe('installer')
  })
  test('Termux there but Hermux may not run commands → run, before the installer', () => {
    expect(nextStep(setupSteps({ ...allApps, runCommand: false }, 'closed', null, null, pre({ probe: 'denied', shizukuDone: true })))?.id).toBe('run')
  })
  test('installed but stopped → hermes (Start Hermes); the Shizuku step is not shown any more', () => {
    const steps = setupSteps(allApps, 'closed', null, null, pre({ probe: 'stopped' }))
    expect(nextStep(steps)?.id).toBe('hermes')
    expect(st(steps, 'shizuku-start')).toBe('skip')
    expect(st(steps, 'installer')).toBe('ok')
  })
  test('the installer is running → installer, waiting (the progress view), never Start Hermes', () => {
    const steps = setupSteps(allApps, 'closed', null, null, pre({ probe: 'no-services', progress: active }))
    expect(nextStep(steps)?.id).toBe('installer')
    expect(st(steps, 'installer')).toBe('wait')
  })
  test('the installer failed → installer is bad again', () => {
    expect(st(setupSteps(allApps, 'closed', null, null, pre({ probe: 'no-services', progress: { ...active, fail: 'debian' } })), 'installer')).toBe('bad')
  })
  test('the installer went quiet (lost) → installer is bad, not waiting', () => {
    expect(st(setupSteps(allApps, 'closed', null, null, pre({ probe: 'no-services', progress: { ...active, lost: true } })), 'installer')).toBe('bad')
  })
  test('DONE → installer ok; once Hermes answers the model step is next', () => {
    const done = pre({ probe: 'no-services', progress: { active: false, lines: ['DONE'], done: true, fail: '' } })
    expect(st(setupSteps(allApps, 'connecting', null, null, done), 'installer')).toBe('ok')
    expect(nextStep(setupSteps(allApps, 'open', remote, false, done))?.id).toBe('model')
  })
  test('the probe has not answered yet → installer waits', () => {
    expect(st(setupSteps(allApps, 'closed', null, null, pre({ shizukuDone: true })), 'installer')).toBe('wait')
  })
  test('a PC-installed phone with everything working never sees the new rows', () => {
    const steps = setupSteps(allApps, 'open', remote, true, pre())
    expect(nextStep(steps)).toBeNull()
    for (const id of ['shizuku-start', 'termux']) expect(st(steps, id)).toBe('skip')
    expect(st(steps, 'apps')).toBe('ok')
    expect(st(steps, 'installer')).toBe('ok')
    expect(shouldOpenFlow(steps, { welcomeDone: false, flowDone: false })).toBe(false)
  })
  test('an older app build (no install support, no probe) keeps the old rows', () => {
    const steps = setupSteps(native, 'closed', null, null)
    for (const id of ['apps', 'shizuku-start', 'installer']) expect(st(steps, id)).toBe('skip')
    expect(st(steps, 'termux')).toBe('ok')
  })
  test('Termux:Boot never opened is a recommended gap, not a blocker', () => {
    const steps = setupSteps({ ...allApps, termuxBootStopped: true }, 'open', remote, true, pre())
    expect(st(steps, 'termux-boot')).toBe('bad')
    expect(nextStep(steps)).toBeNull()
  })
})

describe('probeState', () => {
  test('maps the native probe answer', () => {
    expect(probeState({ result: 'denied' }, false)).toBe('denied')
    expect(probeState({ result: 'not-allowed' }, false)).toBe('not-allowed')
    expect(probeState({ result: 'ran', services: false, installed: false, dash: 0 }, false)).toBe('no-services')
    expect(probeState({ result: 'ran', services: true, installed: true, dash: 0 }, false)).toBe('stopped')
    expect(probeState({ result: 'ran', services: true, installed: false, dash: 200 }, true)).toBe('running')
    expect(probeState(null, false)).toBe('unknown')
  })
  test('the supervisor exists mid-install: stopped only when no installer is running (older installs have no marker)', () => {
    expect(probeState({ result: 'ran', services: true, installed: false, dash: 0 }, false)).toBe('stopped')
    expect(probeState({ result: 'ran', services: true, installed: false, dash: 0 }, true)).toBe('no-services')
  })
})

describe('progressView', () => {
  test('every step is listed: done, the current one, those still to come; the latest phone hint and the TODO lines', () => {
    const v = progressView(['STEP packages Termux packages', 'STEP access Access', 'phone: tap Allow', 'STEP android limit', 'android: lifted', 'TODO files: allow', 'STEP debian Debian'])
    expect(v.steps.map(s => [s.id, s.state])).toEqual([['packages', 'ok'], ['access', 'ok'], ['android', 'ok'], ['debian', 'run'], ['hermes', 'todo'], ['plugin', 'todo'], ['start', 'todo']])
    expect(v.hint).toBe('tap Allow')
    expect(v.todo).toEqual(['files: allow'])
    expect(v.fail).toBe('')
  })
  test('FAIL marks the step that stopped; DONE ticks every step', () => {
    const f = progressView(['STEP packages x', 'STEP debian y', 'FAIL debian (line 120)'])
    expect(f.fail).toBe('debian')
    expect(f.steps.find(s => s.id === 'debian')?.state).toBe('bad')
    const d = progressView(['STEP packages x', 'STEP start y', 'DONE'])
    expect(d.done).toBe(true)
    expect(d.steps.every(s => s.state === 'ok')).toBe(true)
  })
  test('lost: the running step reads as stopped there, without a FAIL line', () => {
    const v = progressView(['STEP packages x', 'STEP debian y'], undefined, 0, true)
    expect([v.fail, v.lost]).toEqual(['debian', true])
    expect(v.steps.find(s => s.id === 'debian')?.state).toBe('bad')
    expect(v.steps.find(s => s.id === 'packages')?.state).toBe('ok')
    const f = progressView(['STEP debian y', 'FAIL debian x'], undefined, 0, true)
    expect([f.fail, f.lost]).toEqual(['debian', false])
    expect(progressView(['STEP start y', 'DONE'], undefined, 0, true).lost).toBe(false)
    expect(progressView([], undefined, 0, true)).toMatchObject({ fail: '', lost: false })
  })
  test('lost: the clock stops when the installer was last heard, not at now', () => {
    const lines = ['STEP packages x', 'STEP hermes y']
    const times = [1000, 1100]
    const v = progressView(lines, times, 5000, true, 1400)
    expect(v.total).toBe(400)
    expect(v.steps.find(s => s.id === 'hermes')?.secs).toBe(300)
    expect(progressView(lines, times, 5000, true).total).toBe(100) // no heardAt: the last line's time
    expect(progressView(lines, times, 1200, true, 1400).total).toBe(200) // never past now
    expect(progressView(lines, times, 5000, false, 1400).total).toBe(4000) // still running: the clock runs
  })
})

describe('progressView step times', () => {
  const L = ['STEP packages P', 'STEP access A', 'phone: tap', 'STEP debian D']
  test('finished steps get their own duration, the running one counts up to now, total spans the first STEP to now', () => {
    const v = progressView(L, [1000, 1102, 1110, 1130], 1190)
    expect(v.steps.map(s => [s.id, s.secs])).toEqual([['packages', 102], ['access', 28], ['android', null], ['debian', 60], ['hermes', null], ['plugin', null], ['start', null]])
    expect(v.total).toBe(190)
  })
  test('DONE and FAIL stop the clock (now is ignored afterwards)', () => {
    const d = progressView([...L, 'DONE'], [1000, 1102, 1110, 1130, 1400], 9999)
    expect(d.steps.find(s => s.id === 'debian')?.secs).toBe(270)
    expect(d.total).toBe(400)
    const f = progressView([...L, 'FAIL debian x'], [1000, 1102, 1110, 1130, 1200], 9999)
    expect(f.steps.find(s => s.id === 'debian')?.secs).toBe(70)
    expect(f.total).toBe(200)
  })
  test('a step run again after a FAIL adds its segments', () => {
    const v = progressView(['STEP debian a', 'FAIL debian x', 'STEP debian a'], [100, 160, 500], 530)
    expect(v.steps.find(s => s.id === 'debian')?.secs).toBe(60 + 30)
  })
  test('no times (older app build) or a length mismatch: no durations, nothing breaks', () => {
    for (const t of [undefined, [1, 2]]) {
      const v = progressView(L, t, 5000)
      expect(v.total).toBeNull()
      expect(v.steps.every(s => s.secs === null)).toBe(true)
      expect(v.steps.find(s => s.id === 'debian')?.state).toBe('run')
    }
  })
  test('a clock that went backwards never gives a negative time', () => {
    expect(progressView(['STEP packages P'], [500], 100).steps[0].secs).toBe(0)
  })
})

// The Start Shizuku step re-asks the app whether Shizuku runs, but only while it is on screen (battery).
describe('flowWatchActive', () => {
  test('re-checks only a step whose fix happens elsewhere, while visible, for at most 10 minutes', () => {
    const base = { id: 'shizuku' as StepId, visible: true, startedAt: 1000, now: 2000 }
    expect(flowWatchActive(base)).toBe(true)
    for (const id of ['plugin', 'enabled', 'shizuku-auto', 'run', 'hermes'] as StepId[]) expect(flowWatchActive({ ...base, id })).toBe(true)
    for (const id of ['apps', 'shizuku-start', 'installer', 'model'] as StepId[]) expect(flowWatchActive({ ...base, id })).toBe(false) // their own watch
    expect(flowWatchActive({ ...base, id: null })).toBe(false)
    expect(flowWatchActive({ ...base, visible: false })).toBe(false)
    expect(flowWatchActive({ ...base, now: 1000 + 10 * 60 * 1000 - 1 })).toBe(true)
    expect(flowWatchActive({ ...base, now: 1000 + 10 * 60 * 1000 })).toBe(false)
  })
})

describe('shizukuWatchActive', () => {
  const base = { visible: true, running: false, startedAt: 1000, now: 1000 + 5000 }
  test('polls while the step is visible and Shizuku is not running yet', () => {
    expect(shizukuWatchActive(base)).toBe(true)
  })
  test('stops when Shizuku is running, when the app is hidden and after 10 minutes', () => {
    expect(shizukuWatchActive({ ...base, running: true })).toBe(false)
    expect(shizukuWatchActive({ ...base, visible: false })).toBe(false)
    expect(shizukuWatchActive({ ...base, now: 1000 + 10 * 60 * 1000 - 1 })).toBe(true)
    expect(shizukuWatchActive({ ...base, now: 1000 + 10 * 60 * 1000 })).toBe(false)
  })
})

describe('appsPlan: what Install all does', () => {
  const none: NativeSetup = { ...native, termux: false, termuxApi: false, termuxBoot: false, shizuku: false, termuxSigner: '' }
  test('nothing installed → all four, Termux first', () => {
    expect(appsPlan(none)).toEqual({ missing: ['termux', 'termux-api', 'termux-boot', 'shizuku'], installed: 0, action: 'install' })
  })
  test('only Shizuku missing → still Install all, just Shizuku', () => {
    expect(appsPlan({ ...none, termux: true, termuxSigner: 'fdroid', termuxApi: true, termuxBoot: true })).toEqual({ missing: ['shizuku'], installed: 3, action: 'install' })
  })
  test('Termux from another source without its add-ons → replace Termux first (also once Shizuku is in)', () => {
    expect(appsPlan({ ...none, termux: true, termuxSigner: 'other' }).action).toBe('replace-termux')
    expect(appsPlan({ ...none, termux: true, termuxSigner: 'other', shizuku: true }).action).toBe('replace-termux')
  })
  test('Termux from another source with Termux:API and Termux:Boot from the same place → only Shizuku, no replace', () => {
    expect(appsPlan({ ...none, termux: true, termuxSigner: 'other', termuxApi: true, termuxBoot: true })).toEqual({ missing: ['shizuku'], installed: 3, action: 'install' })
  })
  test('Termux without RUN_COMMAND (Google Play Termux) → replace Termux even when all four apps are installed', () => {
    const playAll: NativeSetup = { ...none, termux: true, termuxSigner: 'other', termuxVersion: 'googleplay.2026.10.09', termuxRunCommand: false, termuxApi: true, termuxBoot: true, shizuku: true, canInstall: true }
    expect(termuxNoRunCommand(playAll)).toBe(true)
    expect(appsPlan(playAll)).toEqual({ missing: [], installed: 3, action: 'replace-termux' })
    const steps = setupSteps(playAll, 'closed', null, null, { probe: 'denied', progress: null, shizukuDone: false })
    expect(st(steps, 'apps')).toBe('bad')
    expect(nextStep(steps)?.id).toBe('apps')
  })
  test('termuxRunCommand undefined (older shell) or true (F-Droid) does not flag termuxNoRunCommand', () => {
    expect(termuxNoRunCommand({ ...none, termux: true, termuxSigner: 'fdroid', termuxRunCommand: true })).toBe(false)
    expect(termuxNoRunCommand({ ...none, termux: true, termuxSigner: 'other' })).toBe(false)
    expect(termuxNoRunCommand({ ...none, termux: false, termuxRunCommand: false })).toBe(false)
    expect(termuxNoRunCommand(null)).toBe(false)
  })
  test('all four installed → nothing to do', () => {
    expect(appsPlan({ ...none, termux: true, termuxSigner: 'fdroid', termuxApi: true, termuxBoot: true, shizuku: true }).action).toBe('none')
  })
})

describe('replaceDue: after Android uninstalled the other Termux', () => {
  const now = 1_000_000_000
  test('no mark → none', () => expect(replaceDue(null, native, now)).toBe('none'))
  test('Termux gone → install the set', () => expect(replaceDue(now - 5000, { ...native, termux: false }, now)).toBe('install'))
  test('other Termux still there (prompt open or cancelled) → wait', () =>
    expect(replaceDue(now - 5000, { ...native, termux: true, termuxSigner: 'other' }, now)).toBe('wait'))
  test('an F-Droid Termux is there now → drop the mark', () =>
    expect(replaceDue(now - 5000, { ...native, termux: true, termuxSigner: 'fdroid' }, now)).toBe('drop'))
  test('older than the TTL → drop (a later Uninstall-Hermes must never reinstall Termux)', () =>
    expect(replaceDue(now - REPLACE_TTL_MS - 1, { ...native, termux: false }, now)).toBe('drop'))
  test('no native state yet → wait', () => expect(replaceDue(now - 5000, null, now)).toBe('wait'))
})

describe('step order: Shizuku comes right after the install, before the model', () => {
  test('shizuku and shizuku-auto rows are before model', () => {
    const order = setupSteps(native, 'open', remote, true).map(s => s.id)
    expect(order.indexOf('shizuku-auto')).toBeLessThan(order.indexOf('model'))
    expect(order.indexOf('shizuku')).toBeLessThan(order.indexOf('model'))
    expect(order.indexOf('enabled')).toBeLessThan(order.indexOf('shizuku'))
  })
  test('with Shizuku working but unpaired and no model, the pairing step comes before the model', () => {
    const steps = setupSteps({ ...native, shizukuAuto: { sdk: true, wss: true, paired: false, last: '' } }, 'open', remote, false)
    expect(nextStep(steps)?.id).toBe('shizuku-auto')
  })
})

describe('flowPages / flowNav: Back and Next in the setup flow', () => {
  const ids: StepId[] = ['apps', 'shizuku-start', 'installer', 'shizuku-auto', 'model']
  const steps: FlowStep[] = ids.map(id => ({ id, required: true, state: 'bad' }))
  test('pages follow the step order, include the current step, end last', () => {
    expect(flowPages(['model', 'apps'], steps, 'installer')).toEqual(['apps', 'installer', 'model', 'end'])
    expect(flowPages([], steps, null)).toEqual(['end'])
  })
  const pages: FlowPage[] = ['apps', 'installer', 'model', 'end']
  test('no page picked: shows the current step; Back = the one before; no Next', () => {
    expect(flowNav(pages, 'installer', null)).toMatchObject({ page: 'installer', index: 1, steps: 3, prev: 'apps', next: null, atCurrent: true })
  })
  test('went back: shows that page; Next walks towards the current step', () => {
    expect(flowNav(pages, 'model', 'apps')).toMatchObject({ page: 'apps', index: 0, prev: null, next: 'installer', atCurrent: false })
  })
  test('never past the current step (required steps have no skip)', () => {
    expect(flowNav(pages, 'installer', 'model')).toMatchObject({ page: 'installer', next: null, atCurrent: true })
    expect(flowNav(pages, 'installer', 'end')).toMatchObject({ page: 'installer' })
  })
  test('all done: the end page; Back = the last step', () => {
    expect(flowNav(pages, null, null)).toMatchObject({ page: 'end', prev: 'model', next: null, atCurrent: true })
  })
  test('only the end page: no Back, no Next', () => {
    expect(flowNav(['end'], null, null)).toMatchObject({ page: 'end', prev: null, next: null, steps: 0 })
  })
})
