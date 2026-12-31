// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { backTop } from './backstack'
import * as bridge from './bridge'
import { resetInstallsForTest, SetupFlow } from './components/Setup'
import { setLang } from './i18n'
import { getState, setState } from './store'

const missingHelpers: bridge.NativeSetup = {
  termux: false,
  runCommand: false,
  notifications: false,
  batteryApp: false,
  batteryTermux: false,
  termuxApi: false,
  termuxBoot: false,
  termuxBootStopped: false,
  shizuku: false,
  canInstall: true,
  devOptions: false,
  wirelessDebugging: false,
  termuxSigner: '',
  probe: true,
  startError: '',
  maker: 'generic'
}

describe('SetupFlow helper apps step', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
    resetInstallsForTest()
    setLang('ar')
    setState({ conn: 'closed', toasts: [], screen: 'setup' })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    resetInstallsForTest()
    setLang('en')
    vi.restoreAllMocks()
  })

  test('wraps F-Droid in <bdi> with nowrap, skips probeTermux when runCommand is false, and back cancels active install without dismissing flow', async () => {
    vi.spyOn(bridge, 'setupState').mockReturnValue(missingHelpers)
    vi.spyOn(bridge, 'installHelperApp').mockReturnValue(true)
    const probeSpy = vi.spyOn(bridge, 'probeTermux').mockReturnValue(false)

    await act(async () => {
      root.render(<SetupFlow />)
    })
    await act(async () => {
      await new Promise(r => setTimeout(r, 20))
    })

    // F-Droid self-install links isolate F-Droid in a nowrap <bdi> so Arabic RTL never splits it.
    const bdis = [...host.querySelectorAll('.app-own-link bdi')]
    expect(bdis.length).toBeGreaterThan(0)
    expect(bdis.every(el => el.textContent === 'F-Droid' && (el as HTMLElement).style.whiteSpace === 'nowrap')).toBe(true)

    // probeTermux must NOT be called when runCommand === false.
    expect(probeSpy).not.toHaveBeenCalled()

    // Start installing all helper apps; pressing Android Back must stay on the step and cancel the queue instead of closing SetupFlow.
    const installAllBtn = host.querySelector('.setup-actions .btn.primary') as HTMLButtonElement | null
    expect(installAllBtn).not.toBeNull()
    await act(async () => installAllBtn!.click())

    let handled = false
    await act(async () => {
      handled = backTop()
    })
    expect(handled).toBe(true)
    expect(getState().screen).toBe('setup')
  })
})
