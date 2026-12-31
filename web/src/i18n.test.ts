// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LANG_KEY,
  LANG_OPTIONS,
  LOCALES,
  applyLang,
  ensureLocale,
  isRtl,
  isValidLang,
  langNativeName,
  resolveLang,
  savedLang,
  setLang,
  t,
  type LocaleCode
} from './i18n'
import { registerSettingsMirror } from './settings-dirty'
import { ago } from './unread'
import { accountStatusText, formatPercent, formatResetTime, localizeQuotaPlan, localizeUsageDetail, localizeWindowLabel } from './provider-usage'
import { pluginRow } from './plugin-sync'
import { remoteDebugRow } from './remotedebug'
import { accessSummary } from './approvals-mode'
import { notifySummary } from './notifychoice'
import { scheduledValue } from './panelvalues'

const NON_EN_LOCALES: LocaleCode[] = ['ar', 'es', 'fr', 'de', 'zh']

function placeholders(str: string): string[] {
  return [...str.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
}

describe('i18n', () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(Navigator.prototype, 'languages')
  const originalLanguage = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language')

  function stubNavigatorLanguages(languages: string[], language = languages[0] ?? '') {
    Object.defineProperty(navigator, 'languages', { value: languages, configurable: true })
    Object.defineProperty(navigator, 'language', { value: language, configurable: true })
  }

  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('dir')
    document.documentElement.removeAttribute('lang')
    stubNavigatorLanguages(['en-US'], 'en-US')
    applyLang('en')
  })

  afterEach(() => {
    registerSettingsMirror(() => {})
    if (originalLanguages) Object.defineProperty(Navigator.prototype, 'languages', originalLanguages)
    else delete (navigator as unknown as Record<string, unknown>).languages
    if (originalLanguage) Object.defineProperty(Navigator.prototype, 'language', originalLanguage)
    else delete (navigator as unknown as Record<string, unknown>).language
    localStorage.clear()
    applyLang('en')
  })

  it('has 100% key completeness, no extra keys, and no empty strings across all locales', () => {
    const enKeys = Object.keys(LOCALES.en).sort()
    expect(enKeys.length).toBeGreaterThan(50)

    for (const [key, value] of Object.entries(LOCALES.en)) {
      expect(value.trim().length, `en["${key}"] must be non-empty`).toBeGreaterThan(0)
    }

    for (const code of NON_EN_LOCALES) {
      const dict = LOCALES[code]
      const keys = Object.keys(dict).sort()
      expect(keys, `${code} must match en keys exactly`).toEqual(enKeys)
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `${code}["${key}"] must be non-empty`).toBeGreaterThan(0)
      }
    }
  })

  it('preserves every {var} placeholder token across all locales', () => {
    for (const [key, enVal] of Object.entries(LOCALES.en)) {
      const expected = placeholders(enVal)
      for (const code of NON_EN_LOCALES) {
        const got = placeholders(LOCALES[code][key as keyof typeof LOCALES.en])
        expect(got, `${code}["${key}"] placeholders must match en`).toEqual(expected)
      }
    }
  })

  it('resolves system language prefixes and falls back to en for unsupported locales', () => {
    stubNavigatorLanguages(['ar-SA', 'en-US'], 'ar-SA')
    expect(resolveLang('system')).toBe('ar')

    stubNavigatorLanguages(['es-MX'], 'es-MX')
    expect(resolveLang('system')).toBe('es')

    stubNavigatorLanguages(['zh-CN'], 'zh-CN')
    expect(resolveLang('system')).toBe('zh')

    stubNavigatorLanguages(['fr-CA'], 'fr-CA')
    expect(resolveLang('system')).toBe('fr')

    stubNavigatorLanguages(['de-AT'], 'de-AT')
    expect(resolveLang('system')).toBe('de')

    stubNavigatorLanguages(['ja-JP', 'ko-KR'], 'ja-JP')
    expect(resolveLang('system')).toBe('en')

    // Falls back to navigator.language when navigator.languages is empty
    stubNavigatorLanguages([], 'ar-EG')
    expect(resolveLang('system')).toBe('ar')
  })

  it('identifies RTL locales accurately', () => {
    expect(isRtl('ar')).toBe(true)
    expect(isRtl('en')).toBe(false)
    expect(isRtl('es')).toBe(false)
    expect(isRtl('fr')).toBe(false)
    expect(isRtl('de')).toBe(false)
    expect(isRtl('zh')).toBe(false)
  })

  it('validates language choices and defaults to system when unset or invalid', () => {
    expect(LANG_OPTIONS.map(o => o.value)).toEqual(['system', 'en', 'ar', 'es', 'fr', 'de', 'zh'])
    const zhOpt = LANG_OPTIONS.find(o => o.value === 'zh')
    expect(zhOpt?.nativeLabel).toBe('简体中文')
    expect(zhOpt?.englishLabel).toBe('Chinese (Simplified)')
    expect(langNativeName('zh')).toBe('简体中文')
    expect(isValidLang('system')).toBe(true)
    expect(isValidLang('ar')).toBe(true)
    expect(isValidLang('xx')).toBe(false)

    expect(savedLang()).toBe('system')
    localStorage.setItem(LANG_KEY, 'not-a-lang')
    expect(savedLang()).toBe('system')
  })

  it('translates onboarding strings cleanly across locales while keeping English exact', () => {
    applyLang('en')
    expect(t('setup.flow.title')).toBe('Set up Hermux')
    expect(t('setup.apps.title')).toBe('Get the helper apps')
    expect(t('setup.stepOf', { n: 1, total: 4 })).toBe('Step 1 of 4')
    expect(t('welcome.title')).toBe('Connect Hermux to a model')

    applyLang('zh')
    expect(t('setup.flow.title')).toBe('设置 Hermux')
    expect(t('setup.apps.title')).toBe('安装辅助应用')
    expect(t('setup.stepOf', { n: 1, total: 4 })).toBe('第 1 步，共 4 步')
    expect(t('welcome.title')).toBe('将 Hermux 连接到模型')

    applyLang('ar')
    expect(t('setup.flow.title')).toBe('إعداد Hermux')
    expect(t('setup.apps.title')).toBe('تثبيت التطبيقات المساعدة')
    expect(t('setup.stepOf', { n: 1, total: 4 })).toBe('الخطوة 1 من 4')
    expect(t('welcome.title')).toBe('ربط Hermux بنموذج')
  })

  it('updates document dir/lang, persists hm.lang, translates strings, and triggers settings mirror dirty hook', () => {
    const onDirty = vi.fn()
    registerSettingsMirror(onDirty)

    setLang('ar')
    expect(document.documentElement.dir).toBe('rtl')
    expect(document.documentElement.lang).toBe('ar')
    expect(localStorage.getItem(LANG_KEY)).toBe('ar')
    expect(savedLang()).toBe('ar')
    expect(t('settings.title')).toBe('الإعدادات')
    expect(t('modelPicker.showAll', { count: 33 })).toBe('عرض كل النماذج (33)')
    expect(onDirty).toHaveBeenCalledTimes(1)

    setLang('es')
    expect(document.documentElement.dir).toBe('ltr')
    expect(document.documentElement.lang).toBe('es')
    expect(t('settings.title')).toBe('Ajustes')
    expect(t('modelPicker.showAll', { count: 12 })).toBe('Mostrar los 12 modelos')
    expect(onDirty).toHaveBeenCalledTimes(2)

    setLang('en')
    expect(document.documentElement.dir).toBe('ltr')
    expect(document.documentElement.lang).toBe('en')
    expect(t('settings.title')).toBe('Settings')
    expect(t('composer.placeholder')).toBe('Message Hermux')
    expect(t('modelPicker.showAll', { count: 33 })).toBe('Show all 33 models')
  })

  it('localizes relative time, quota labels, panel values, settings summaries, plugin status, and remote debugging cleanly in Arabic and English', () => {
    const now = Date.parse('2026-12-12T12:00:00Z')
    applyLang('en')
    expect(ago(now - 20_000, now)).toBe('now')
    expect(ago(now - 5 * 60_000, now)).toBe('5 min')
    expect(ago(now - 3 * 3600_000, now)).toBe('3 h')
    expect(ago(now - 2 * 86400_000, now)).toBe('2 d')
    expect(ago(now - 28 * 86400_000, now)).toBe('4 wk')
    expect(formatPercent(20)).toBe('20% used')
    expect(localizeQuotaPlan('Free')).toBe('Free')
    expect(localizeWindowLabel('Session')).toBe('Session')
    expect(localizeUsageDetail('Balance exhausted')).toBe('Balance exhausted')
    expect(accessSummary('off', 'smart')).toBe('Smart approvals')
    expect(notifySummary({ finishes: true, needsMe: true, allowed: true, canAsk: false })).toBe('On')
    expect(scheduledValue([], now)).toBe('None yet')
    expect(t('drawer.skillsOn', { count: 58 })).toBe('58 on')
    expect(t('drawer.msgsCountOne', { count: 1 })).toBe('1 msg')
    expect(t('drawer.msgsCount', { count: 14 })).toBe('14 msgs')

    applyLang('ar')
    expect(ago(now - 20_000, now)).toBe('الآن')
    expect(ago(now - 5 * 60_000, now)).toBe('5 د')
    expect(ago(now - 3 * 3600_000, now)).toBe('3 س')
    expect(ago(now - 2 * 86400_000, now)).toBe('2 ي')
    expect(ago(now - 28 * 86400_000, now)).toBe('4 أس')
    expect(ago(now - 28 * 86400_000, now)).not.toMatch(/[a-zA-Z]/)
    expect(formatPercent(20)).toBe('20% مستخدم')
    expect(formatPercent(20)).not.toMatch(/[a-zA-Z]/)
    expect(formatResetTime('2026-12-12T12:00:30Z', now)).toBe('تُجدَّد قريباً')
    expect(formatResetTime('2026-12-12T14:15:00Z', now)).toBe('تُجدَّد خلال 2 س 15 د')
    expect(localizeQuotaPlan('Free')).toBe('مجاني')
    expect(localizeWindowLabel('Session')).toBe('الجلسة')
    expect(localizeUsageDetail('Balance exhausted')).toBe('نفد الرصيد')
    expect(accountStatusText('ok')).toBe('نشط')
    expect(accessSummary('off', 'smart')).toBe('موافقات ذكية')
    expect(notifySummary({ finishes: true, needsMe: true, allowed: true, canAsk: false })).toBe('مفعّل')
    expect(scheduledValue([], now)).toBe('لا يوجد بعد')
    expect(t('drawer.skillsOn', { count: 58 })).toBe('58 مفعّلة')
    expect(t('drawer.skillsOn', { count: 58 })).not.toMatch(/[a-zA-Z]/)
    expect(t('drawer.msgsCountOne', { count: 1 })).toBe('1 رسالة')
    expect(t('drawer.msgsCount', { count: 14 })).toBe('14 رسالة')
    expect(t('drawer.msgsCountOne', { count: 1 })).not.toMatch(/[a-zA-Z]/)
    expect(t('drawer.msgsCount', { count: 14 })).not.toMatch(/[a-zA-Z]/)
    expect(pluginRow({ state: 'current', detail: '', installed: '1793648698', apk: '1793648698', running: '', tries: 0, maxTries: 3 }).sub).toBe('محدّثة ومتوافقة مع هذا التطبيق')
    expect(remoteDebugRow({ available: true, on: false, minutesLeft: 0, secondsLeft: 0 })?.sub).toBe('متوقف')
  })

  it('translates starter prompt chips, Settings -> Models, Add a provider, and fallback models cleanly', () => {
    applyLang('en')
    expect(t('empty.suggestion.calendar')).toBe("What's on my calendar today?")
    expect(t('empty.suggestion.email')).toBe('Summarise my unread email')
    expect(t('empty.suggestion.quiz')).toBe('Quiz me on Knowledge-based AI')
    expect(t('empty.suggestion.downloads')).toBe('What files are in my Downloads?')
    expect(t('settings.models.newChatsUse')).toBe('New chats use')
    expect(t('settings.models.allKeys')).toBe('All keys')
    expect(t('settings.models.newChatsAllBotsUse', { model: 'gpt-5' })).toBe('New chats of every bot use gpt-5')
    expect(t('settings.fallback.title')).toBe('If the model fails')
    expect(t('settings.fallback.rowTitle')).toBe('Fallback models')
    expect(t('settings.fallback.countOne', { count: 1 })).toBe('1 fallback model')
    expect(t('settings.fallback.countMany', { count: 2 })).toBe('2 fallback models')

    applyLang('ar')
    expect(t('empty.suggestion.calendar')).toBe('ما الموجود في تقويمي اليوم؟')
    expect(t('empty.suggestion.calendar')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.models.newChatsUse')).toBe('المحادثات الجديدة تستخدم')
    expect(t('settings.models.allKeys')).toBe('كل المفاتيح')
    expect(t('settings.fallback.title')).toBe('عند تعثّر النموذج')
    expect(t('settings.fallback.rowTitle')).toBe('النماذج البديلة')
    expect(t('settings.fallback.none')).toBe('لا يوجد')
    expect(t('settings.fallback.countOne', { count: 1 })).toBe('1 نموذج بديل')
    expect(t('settings.fallback.countMany', { count: 2 })).toBe('2 نماذج بديلة')

    applyLang('en')
    expect(t('settings.appearance.scrubVibration')).toBe('Vibration strength')
    expect(t('settings.appearance.scrubVibrationSub')).toBe('Vibration strength for the chat scrub bar and reasoning slider')
    expect(t('settings.appearance.scrubOff')).toBe('Off')

    applyLang('ar')
    expect(t('settings.appearance.scrubVibration')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.appearance.scrubVibrationSub')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.appearance.scrubOff')).not.toMatch(/[a-zA-Z]/)
  })

  it('translates Notifications, Access & privacy, Composer aria-labels, Voice, Canvas, and Markdown hold keys', () => {
    applyLang('en')
    expect(t('settings.notifications.sectionTitle')).toBe('Tell me')
    expect(t('settings.notifications.finishes')).toBe('When a task finishes')
    expect(t('settings.notifications.needsMe')).toBe('When Hermux needs me')
    expect(t('settings.notifications.soundRow')).toBe('Sound, vibration and the lock screen')
    expect(t('settings.access.approvalsMode')).toBe('Approvals mode')
    expect(t('settings.access.approvalsSmart')).toBe('Smart')
    expect(t('composer.modelAriaWithEffort', { model: 'gpt-5', effort: 'medium' })).toBe('Model: gpt-5, reasoning medium. Change model')
    expect(t('composer.contextUnknownAria')).toBe('Context not known yet. Show details')
    expect(t('composer.autoAria', { status: t('composer.autoStatusAuto') })).toBe('Auto access is on. Change how much Hermux may do without asking')
    expect(t('markdown.mermaidHeld')).toBe('mermaid (not drawn: it names an image or an address)')
    expect(t('markdown.mermaidFailed')).toBe('mermaid (not rendered)')
    expect(t('markdown.openuiHeld')).toBe('openui-lang (not shown)')

    applyLang('ar')
    expect(t('settings.notifications.sectionTitle')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.notifications.finishes')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.notifications.soundRow')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.access.approvalsMode')).not.toMatch(/[a-zA-Z]/)
    expect(t('settings.access.approvalsSmart')).not.toMatch(/[a-zA-Z]/)
    expect(t('composer.contextUnknownAria')).not.toMatch(/[a-zA-Z]/)
    expect(t('canvas.view')).not.toMatch(/[a-zA-Z]/)
    expect(t('canvas.edit')).not.toMatch(/[a-zA-Z]/)
    expect(t('canvas.askPlaceholder', { title: '\u2068Side\u2069' })).toContain('\u2068Side\u2069')

    for (const code of ['en', ...NON_EN_LOCALES] as LocaleCode[]) {
      expect(LOCALES[code]['composer.offlinePlaceholder'].length, `${code} offlinePlaceholder should stay concise`).toBeLessThanOrEqual(36)
    }
  })

  it('ensureLocale loads a missing locale lazily and restores translations', async () => {
    const savedAr = LOCALES.ar
    delete (LOCALES as Partial<typeof LOCALES>).ar
    try {
      await ensureLocale('en') // no-op
      await ensureLocale('ar')
      expect(LOCALES.ar).toBeDefined()
      applyLang('ar')
      expect(t('settings.title')).toBe('الإعدادات')
    } finally {
      LOCALES.ar = savedAr
    }
  })
})
