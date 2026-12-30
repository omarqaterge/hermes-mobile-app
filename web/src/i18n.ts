// Lightweight zero-dependency i18n with instant language & RTL switching (no page reload).
// Stored in localStorage `hm.lang` and mirrored via settings-sync.ts so APK reinstalls keep it.
import { useSyncExternalStore } from 'react'
import { loadLazy } from './lazy'
import { markSettingsDirty } from './settings-dirty'
import { en, type MessageKey, type Messages } from './locales/en'
import { ar as testAr } from './locales/ar'
import { es as testEs } from './locales/es'
import { fr as testFr } from './locales/fr'
import { de as testDe } from './locales/de'
import { zh as testZh } from './locales/zh'

export type { MessageKey, Messages }

export type LocaleCode = 'en' | 'ar' | 'es' | 'fr' | 'de' | 'zh'
export type LangChoice = 'system' | LocaleCode

export const LANG_KEY = 'hm.lang'

const SUPPORTED_LOCALES = new Set<string>(['en', 'ar', 'es', 'fr', 'de', 'zh'])

export const LOCALES: Record<LocaleCode, Messages> = { en } as Record<LocaleCode, Messages>

// In Vitest (MODE === 'test'), populate every locale synchronously so unit tests stay sync;
// in production builds Vite replaces import.meta.env.MODE with 'production' and tree-shakes these imports.
if (import.meta.env.MODE === 'test') {
  LOCALES.ar = testAr
  LOCALES.es = testEs
  LOCALES.fr = testFr
  LOCALES.de = testDe
  LOCALES.zh = testZh
}

const RTL_LOCALES = new Set<LocaleCode>(['ar'])

export interface LangOption {
  value: LangChoice
  nativeLabel: string
  englishLabel: string
  rtl: boolean
}

export const LANG_OPTIONS: readonly LangOption[] = [
  { value: 'system', nativeLabel: 'Follow phone language', englishLabel: 'Follow phone language', rtl: false },
  { value: 'en', nativeLabel: 'English', englishLabel: 'English', rtl: false },
  { value: 'ar', nativeLabel: 'العربية', englishLabel: 'Arabic', rtl: true },
  { value: 'es', nativeLabel: 'Español', englishLabel: 'Spanish', rtl: false },
  { value: 'fr', nativeLabel: 'Français', englishLabel: 'French', rtl: false },
  { value: 'de', nativeLabel: 'Deutsch', englishLabel: 'German', rtl: false },
  { value: 'zh', nativeLabel: '简体中文', englishLabel: 'Chinese (Simplified)', rtl: false }
] as const

const VALID_CHOICES = new Set<string>(LANG_OPTIONS.map(o => o.value))

export function isValidLang(value: string): value is LangChoice {
  return VALID_CHOICES.has(value)
}

export function langNativeName(code: LocaleCode): string {
  return LANG_OPTIONS.find(o => o.value === code)?.nativeLabel ?? 'English'
}

export function savedLang(): LangChoice {
  try {
    const raw = localStorage.getItem(LANG_KEY)
    if (raw && isValidLang(raw)) return raw
  } catch {
    /* ignore */
  }
  return 'system'
}

function detectSystemLocale(): LocaleCode {
  if (typeof navigator === 'undefined') return 'en'
  const tags =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : []
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const prefix = tag.trim().toLowerCase().split(/[-_]/)[0]
    if (SUPPORTED_LOCALES.has(prefix)) return prefix as LocaleCode
  }
  return 'en'
}

export function resolveLang(choice?: LangChoice): LocaleCode {
  const c = choice ?? currentChoice
  if (c === 'system') return detectSystemLocale()
  if (SUPPORTED_LOCALES.has(c)) return c as LocaleCode
  return 'en'
}

export function isRtl(code?: LocaleCode): boolean {
  return RTL_LOCALES.has(code ?? currentLocale)
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const dict = LOCALES[currentLocale] ?? en
  const raw = dict[key] ?? en[key] ?? key
  if (!vars) return raw
  return raw.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
}

export interface LangState {
  choice: LangChoice
  locale: LocaleCode
  rtl: boolean
  t: typeof t
}

let currentChoice: LangChoice = savedLang()
let currentLocale: LocaleCode = resolveLang(currentChoice)

function makeSnapshot(choice: LangChoice, locale: LocaleCode): LangState {
  // Fresh `t` wrapper per snapshot so `useMemo(..., [locale, t])` recomputes when an async locale finishes loading.
  const translate: typeof t = (key, vars) => t(key, vars)
  return { choice, locale, rtl: isRtl(locale), t: translate }
}

let snapshot: LangState = makeSnapshot(currentChoice, currentLocale)

const listeners = new Set<() => void>()

function emit(): void {
  for (const fn of listeners) fn()
}

const pendingLocales = new Map<LocaleCode, Promise<void>>()

/** Load a non-English locale dictionary on demand and notify subscribers once registered. */
export async function ensureLocale(lang?: LangChoice): Promise<void> {
  const code = resolveLang(lang)
  if (code === 'en' || LOCALES[code]) return
  let p = pendingLocales.get(code)
  if (!p) {
    p = (async () => {
      let dict: Messages | undefined
      if (import.meta.env.DEV) {
        const loaders: Record<Exclude<LocaleCode, 'en'>, () => Promise<Messages>> = {
          ar: () => import('./locales/ar').then(m => m.ar),
          de: () => import('./locales/de').then(m => m.de),
          es: () => import('./locales/es').then(m => m.es),
          fr: () => import('./locales/fr').then(m => m.fr),
          zh: () => import('./locales/zh').then(m => m.zh)
        }
        dict = await loaders[code]()
      } else {
        await loadLazy(`locale-${code}`)
        dict = (window as unknown as { __hmLocales?: Partial<Record<LocaleCode, Messages>> }).__hmLocales?.[code]
      }
      if (dict) {
        LOCALES[code] = dict
        if (currentLocale === code) {
          snapshot = makeSnapshot(currentChoice, currentLocale)
          emit()
        }
      }
    })()
    pendingLocales.set(code, p)
    p.finally(() => pendingLocales.delete(code))
  }
  return p
}

export function applyLang(choice?: LangChoice): void {
  const nextChoice = choice !== undefined && isValidLang(choice) ? choice : currentChoice
  const nextLocale = resolveLang(nextChoice)
  const rtl = isRtl(nextLocale)
  const changed = nextChoice !== currentChoice || nextLocale !== currentLocale
  currentChoice = nextChoice
  currentLocale = nextLocale
  if (typeof document !== 'undefined') {
    document.documentElement.lang = nextLocale
    document.documentElement.dir = rtl ? 'rtl' : 'ltr'
  }
  if (changed) {
    snapshot = makeSnapshot(nextChoice, nextLocale)
    emit()
  }
  if (nextLocale !== 'en' && !LOCALES[nextLocale]) {
    void ensureLocale(nextLocale).catch(() => {})
  }
}

export function setLang(choice: LangChoice): void {
  const valid: LangChoice = isValidLang(choice) ? choice : 'system'
  try {
    localStorage.setItem(LANG_KEY, valid)
  } catch {
    /* ignore */
  }
  applyLang(valid)
  void ensureLocale(valid).catch(() => {})
  markSettingsDirty()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): LangState {
  return snapshot
}

export function useLang(): LangState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('languagechange', () => {
    if (currentChoice === 'system') applyLang('system')
  })
}
