// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LANG_KEY,
  LANG_OPTIONS,
  LOCALES,
  applyLang,
  isRtl,
  isValidLang,
  resolveLang,
  savedLang,
  setLang,
  t,
  type LocaleCode
} from './i18n'
import { registerSettingsMirror } from './settings-dirty'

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
    expect(isValidLang('system')).toBe(true)
    expect(isValidLang('ar')).toBe(true)
    expect(isValidLang('xx')).toBe(false)

    expect(savedLang()).toBe('system')
    localStorage.setItem(LANG_KEY, 'not-a-lang')
    expect(savedLang()).toBe('system')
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
})
