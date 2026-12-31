// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  setAccess: vi.fn(),
  newSession: vi.fn()
}))

vi.mock('./api', () => ({
  api: (...args: unknown[]) => mocks.api(...args),
  qs: (o: Record<string, string>) => new URLSearchParams(o).toString(),
  refreshLogins: vi.fn()
}))
vi.mock('./access-confirm', () => ({
  confirmChatAccess: () => Promise.resolve(true),
  confirmDefaultAccess: () => Promise.resolve(true),
  confirmLooseApprovals: () => Promise.resolve(true)
}))
vi.mock('./gateway', () => ({
  accessOf: (a: { info?: { yolo?: boolean }; autoAccess?: boolean } | null | undefined) =>
    !a?.info?.yolo ? 'off' : a.autoAccess ? 'auto' : 'full',
  defaultAccess: () => 'off',
  errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  loadDefaultModel: vi.fn(),
  loadProfiles: vi.fn(),
  newSession: () => mocks.newSession(),
  reconnectNow: vi.fn(),
  setAccess: (...args: unknown[]) => mocks.setAccess(...args),
  setDefaultAccess: vi.fn()
}))

import { LOCALES, applyLang, ensureLocale, t } from './i18n'
import { resetPanelValues, usePanelValues } from './panelvalues'
import { AutoButton, autoOptions } from './components/AutoAccess'
import {
  approvalsModeNote,
  autoButtonLabel,
  defaultAccessSub,
  doneOffToast,
  offOptionSub,
  readProfileConfig,
  resetApprovalsModeForTest
} from './approvals-mode'
import { StatusLine, TrayHandle } from './components/Tray'
import { resetTrayForTests, setModelBarMode, setTrayOpen, trayFirstSend } from './tray'
import { AssistantSection, VoiceSettings } from './components/Settings'
import { setState, type ActiveSession } from './store'

const makeChat = (over: Partial<ActiveSession> = {}): ActiveSession => ({
  runtimeId: 'rt-i18n',
  storedId: 's-i18n',
  profile: 'default',
  title: 'Test',
  info: { model: 'm', provider: 'p', yolo: false } as ActiveSession['info'],
  items: [],
  running: false,
  status: '',
  usage: null,
  ctx: null,
  tps: null,
  todos: [],
  openAssistantId: null,
  attachments: [],
  turnStart: null,
  goal: null,
  ...over
})

describe('Arabic localization leak fixes', () => {
  let host: HTMLDivElement
  let root: Root
  const originalAndroid = window.HermesAndroid

  beforeEach(() => {
    localStorage.clear()
    mocks.api.mockReset()
    mocks.setAccess.mockReset()
    mocks.newSession.mockReset()
    resetPanelValues()
    resetApprovalsModeForTest()
    resetTrayForTests()
    applyLang('en')
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    window.HermesAndroid = originalAndroid
    window.hermesLockView?.(false)
    resetPanelValues()
    resetApprovalsModeForTest()
    resetTrayForTests()
    setState({ active: null, opening: null, toasts: [] })
    localStorage.clear()
    applyLang('en')
  })

  it('updates usePanelValues from English fallback to Arabic once LOCALES.ar loads asynchronously', async () => {
    localStorage.setItem('hm.panelvalues.v1.default', '[]')
    resetPanelValues()
    setState({ profile: 'default' })

    function Probe() {
      const { scheduled } = usePanelValues()
      return <div data-testid="sched">{scheduled ?? ''}</div>
    }

    const savedAr = LOCALES.ar
    delete (LOCALES as Partial<typeof LOCALES>).ar
    try {
      // Trigger switch to Arabic before LOCALES.ar has resolved: locale is 'ar' while dict falls back to English.
      applyLang('ar')
      act(() => {
        root.render(<Probe />)
      })
      expect(host.textContent).toBe('None yet')

      await act(async () => {
        await ensureLocale('ar')
      })
      expect(host.textContent).toBe('لا يوجد بعد')
    } finally {
      LOCALES.ar = savedAr
    }
  })

  it('localizes AutoButton, autoOptions, and approvals-mode helpers in Arabic (including live language switch)', async () => {
    setState({ conn: 'open', profile: 'default', active: makeChat(), opening: null, toasts: [] })
    mocks.api.mockResolvedValue({ approvals: { mode: 'smart' } })
    await readProfileConfig('default')

    // Mount in English first so AutoButton memoizes English options, then switch to Arabic.
    await act(async () => {
      root.render(<AutoButton />)
    })
    const btn = host.querySelector('button.auto-btn') as HTMLButtonElement
    expect(btn.getAttribute('aria-label')).toBe(
      'Auto is off. Hermux approves low-risk commands by itself. Change how much Hermux may do without asking'
    )

    await act(async () => {
      applyLang('ar')
    })
    expect(btn.getAttribute('title')).toBe(t('composer.autoStatusSmart'))
    expect(btn.getAttribute('aria-label')).toBe(t('composer.autoAria', { status: t('composer.autoStatusSmart') }))

    // Open the picker sheet and verify title, options, and approvals note are in Arabic.
    await act(async () => {
      btn.click()
    })
    expect(host.textContent).toContain(t('approvals.pickerTitle'))
    expect(host.textContent).toContain(t('common.off'))
    expect(host.textContent).toContain(t('settings.permissions.autoAccess'))
    expect(host.textContent).toContain(t('settings.permissions.fullAccess'))
    expect(host.textContent).toContain(t('approvals.offSubSmart'))
    expect(host.textContent).toContain(`${t('settings.access.approvalsMode')} · ${t('settings.access.approvalsSmart')}`)
    expect(host.textContent).not.toContain('Auto: run without asking')
    expect(host.textContent).not.toContain('Full access')

    // Direct helper checks in Arabic
    expect(autoOptions('manual')[0].sub).toBe(t('settings.permissions.autoOffSub'))
    expect(autoOptions('off')[0].sub).toBe(t('approvals.offSubOff'))
    expect(autoOptions(null)[0].sub).toBe(t('approvals.offSubUnknown'))
    expect(autoButtonLabel('auto', 'manual')).toBe(t('composer.autoStatusAuto'))
    expect(autoButtonLabel('full', 'manual')).toBe(t('composer.autoStatusFull'))
    expect(autoButtonLabel('off', 'off')).toBe(t('composer.autoStatusApprovalsOff'))
    expect(doneOffToast('manual')).toBe(t('approvals.doneOffManual'))
    expect(doneOffToast('smart')).toBe(t('approvals.doneOffSmart'))
    expect(doneOffToast('off')).toBe(t('approvals.doneOffOff'))
    expect(doneOffToast(null)).toBe(t('approvals.doneOffUnknown'))
    expect(defaultAccessSub('off', 'smart')).toBe(t('approvals.defaultSubSmart'))
    expect(defaultAccessSub('off', 'off')).toBe(t('approvals.defaultSubOff'))
    expect(defaultAccessSub('off', null)).toBe(t('approvals.defaultSubUnknown'))
    expect(approvalsModeNote('smart')).toEqual({
      title: t('settings.access.approvalsMode'),
      value: t('settings.access.approvalsSmart'),
      sub: t('settings.access.approvalsSmartSub')
    })
    expect(approvalsModeNote('off')).toEqual({
      title: t('settings.access.approvalsMode'),
      value: t('common.off'),
      sub: t('settings.access.approvalsOffSub')
    })
  })

  it('localizes TrayHandle aria-label (open/closed), tray-hint, and StatusLine fallback in Arabic', async () => {
    setModelBarMode('tucked')
    applyLang('ar')
    setState({ active: makeChat({ running: true, status: '' }) })

    await act(async () => {
      root.render(
        <>
          <TrayHandle />
          <StatusLine />
        </>
      )
    })

    const handle = host.querySelector('button.tray-handle') as HTMLButtonElement
    expect(handle).toBeTruthy()
    expect(handle.getAttribute('aria-label')).toBe(t('tray.handleOpenAria'))
    expect(handle.getAttribute('aria-label')).not.toMatch(/[a-zA-Z]/)

    // Trigger first send so tray closes and shows the one-time hint.
    await act(async () => {
      trayFirstSend()
    })
    expect(handle.getAttribute('aria-label')).toBe(t('tray.handleClosedAria'))
    expect(handle.getAttribute('aria-label')).not.toMatch(/[a-zA-Z]/)
    const hint = host.querySelector('.tray-hint')
    expect(hint?.textContent).toBe(t('tray.hint'))
    expect(hint?.textContent).not.toMatch(/[a-zA-Z]/)

    // Re-open explicitly and verify open aria-label again.
    await act(async () => {
      setTrayOpen(true)
    })
    expect(handle.getAttribute('aria-label')).toBe(t('tray.handleOpenAria'))

    // StatusLine fallback when status is empty
    const statusText = host.querySelector('.status-text')
    expect(statusText?.textContent).toBe(t('header.working'))
    expect(statusText?.textContent).not.toMatch(/[a-zA-Z]/)
  })

  it('renders VoiceSettings and AssistantSection headings, rows, and voice labels in Arabic', async () => {
    applyLang('ar')
    window.HermesAndroid = {
      listVoices: () => {},
      openAssistantSettings: () => {},
      isAssistant: () => false,
      setLockAssist: () => {},
      openTtsEngineApp: () => {}
    } as unknown as typeof window.HermesAndroid

    // Feed a TTS catalog with a non-Google engine and Google-style voice IDs so voice labels & footers render.
    window.__hmVoice?.(
      'voices',
      JSON.stringify({
        engine: 'com.example.tts',
        engines: [{ name: 'com.example.tts', label: 'ExampleTTS' }],
        voices: [
          { name: 'ar-sa-x-abc-local', locale: 'ar-SA', label: 'العربية', quality: 400, online: false },
          { name: 'ar-sa-x-def-network', locale: 'ar-SA', label: 'العربية', quality: 400, online: true }
        ]
      })
    )

    await act(async () => {
      root.render(<VoiceSettings openStt={() => {}} />)
    })

    const text = host.textContent || ''
    expect(text).toContain(t('settings.voice.readAloudSection'))
    expect(text).toContain(t('settings.voice.readAloud'))
    expect(text).toContain(t('settings.voice.readAloudAllSub'))
    expect(text).toContain(t('settings.voice.speechEngine'))
    expect(text).toContain(t('settings.section.voice'))
    expect(text).toContain(t('settings.voice.defaultForLang'))
    expect(text).toContain(t('settings.voice.openEngine', { engine: 'ExampleTTS' }))
    expect(text).toContain(t('settings.voice.engineVoicesFooter', { engine: 'ExampleTTS' }))
    expect(text).toContain(t('settings.voice.sound'))
    expect(text).toContain(t('settings.voice.speed'))
    expect(text).toContain(t('settings.voice.pitch'))
    expect(text).toContain(t('settings.voice.liveMode'))
    expect(text).toContain(t('settings.voice.pauseBeforeSending'))
    expect(text).toContain(t('settings.voice.interruptByTalking'))
    expect(text).toContain(t('settings.voice.phoneAssistant'))
    expect(text).toContain(t('settings.voice.useAsAssistant'))
    expect(text).toContain(t('settings.voice.assistantSubOff'))
    expect(text).toContain(t('settings.voice.talkOnLockScreen'))
    expect(text).toContain(t('settings.voice.lockFooterOff'))
    expect(text).toContain(t('settings.voice.testVoice'))
    expect(text).toContain(t('settings.voice.resetVoice'))
    expect(text).not.toContain('Read aloud')
    expect(text).not.toContain('Speech engine')
    expect(text).not.toContain('Pause before sending')
    expect(text).not.toContain('Phone assistant')
    expect(text).not.toContain('Test voice')

    // Also verify AssistantSection standalone when active as assistant
    window.HermesAndroid = {
      openAssistantSettings: () => {},
      isAssistant: () => true,
      setLockAssist: () => {}
    } as unknown as typeof window.HermesAndroid
    await act(async () => {
      root.render(<AssistantSection />)
    })
    expect(host.textContent).toContain(t('settings.voice.assistantSubOn'))
    expect(host.textContent).toContain(t('common.on'))
  })
})
