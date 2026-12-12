// Settings search: one flat list of everything the Settings screen offers (its page, the words on screen, extra
// search words), searched as the user types. Choosing a result opens that page and flashes the row whose title (or
// section heading) is `find`. The Hermux settings come from the catalog in hermes-settings.ts; the rest is kept here
// by hand, so a new setting in Settings.tsx belongs in this list too.
import { HERMES_SETTINGS } from './hermes-settings'
import { t } from './i18n'

export type SettingsPageId = 'hub' | 'appearance' | 'voice' | 'stt' | 'models' | 'accounts' | 'keys' | 'connectors' | 'hermes' | 'config'

export interface SettingsEntry {
  /** The page to open. */
  page: SettingsPageId
  /** The row title or section heading to scroll to and flash (none: the page itself). */
  find?: string
  title: string
  sub?: string
  /** Where it lives, shown under the title ("Voice › Live mode"). */
  where: string
  /** Extra words that should find it. */
  words?: string
}

const PAGE_NAME: Record<SettingsPageId, string> = { hub: 'Settings', appearance: 'Appearance', voice: 'Voice', stt: 'Speech recognition', models: 'Default models', accounts: 'Model providers', keys: 'API keys', connectors: 'Connectors', hermes: 'Hermux settings', config: 'Advanced settings' }

function pageName(page: SettingsPageId): string {
  switch (page) {
    case 'hub': return t('settings.page.hub')
    case 'appearance': return t('settings.page.appearance')
    case 'voice': return t('settings.page.voice')
    case 'stt': return t('settings.page.stt')
    case 'models': return t('settings.page.models')
    case 'accounts': return t('settings.page.accounts')
    case 'keys': return t('settings.page.keys')
    case 'connectors': return t('settings.page.connectors')
    case 'hermes': return t('settings.page.hermes')
    case 'config': return t('settings.page.config')
  }
}

const e = (page: SettingsPageId, title: string, where: string, sub?: string, words?: string, find: string | null = title): SettingsEntry => ({ page, title, where, sub, words, find: find ?? undefined })

function staticEntries(): SettingsEntry[] {
  const sSettings = t('settings.page.hub')
  const sAppearance = t('settings.page.appearance')
  const sVoice = t('settings.page.voice')
  const sHermux = t('settings.section.hermux')
  const sBackup = t('settings.section.backup')
  return [
  // Hub
  e('appearance', sAppearance, sSettings, t('settings.appearance.rowSub'), 'appearance theme dark light oled font look language languages translation translations arabic spanish french german chinese rtl', null),
  e('hub', t('settings.voice.readAloud'), `${sSettings} › ${sVoice}`, t('settings.voice.readAloudSub'), 'read every reply aloud tts speak speech auto read'),
  e('voice', sVoice, sSettings, t('settings.voice.rowSub'), 'voice tts speech speak', null),
  e('models', t('settings.page.models'), `${sSettings} › ${sHermux}`, t('settings.hermux.modelsSub'), 'default models model bot profile', null),
  e('accounts', t('settings.page.accounts'), `${sSettings} › ${sHermux}`, t('accounts.searchSub'), 'model providers login account chatgpt claude openai nous grok minimax quota usage limits credits', null),
  e('keys', t('settings.page.keys'), `${sSettings} › ${sHermux}`, t('settings.hermux.keysSub'), 'api keys token secret env openai tavily', null),
  e('connectors', t('settings.page.connectors'), `${sSettings} › ${sHermux}`, t('settings.hermux.connectorsSub'), 'connectors mcp integrations services plugins skills', null),
  e('hermes', t('settings.page.hermes'), `${sSettings} › ${sHermux}`, t('settings.hermux.hermesSub'), 'hermux settings agent hermes config', null),
  e('config', t('settings.page.config'), `${sSettings} › ${sHermux}`, t('settings.hermux.configSub'), 'advanced settings config yaml hermes agent options', null),
  e('hub', t('settings.permissions.autoAll'), `${sSettings} › ${t('settings.section.permissions')}`, 'What new and existing chats start in', 'auto for all chats yolo full access approve run without asking permission'),
  e('hub', t('settings.permissions.approvalLock'), `${sSettings} › ${t('settings.section.permissions')}`, undefined, 'confirm approvals with fingerprint biometric lock screen security approval'),
  e('hub', t('settings.replies.dynamicUi'), `${sSettings} › ${t('settings.section.replies')}`, t('settings.replies.dynamicUiSub'), 'dynamic ui openui cards plugin'),
  e('hub', t('settings.section.phoneData'), sSettings, 'Contacts, calendar, call log, messages, location and latest photos', 'phone data read permission privacy sms contacts calls location photos'),
  e('hub', t('settings.phoneData.master'), `${sSettings} › ${t('settings.section.phoneData')}`, undefined, 'let the agent read phone data contacts calendar call log messages sms location photos privacy master'),
  e('hub', t('settings.bgApps.allowSensitive'), `${sSettings} › ${t('settings.section.bgApps')}`, t('settings.bgApps.allowSensitiveSub'), 'allow banking payment password 2fa apps hidden screen phone control sensitive'),
  e('hub', t('settings.connection.status'), `${sSettings} › ${t('settings.section.connection')}`, undefined, 'status connected offline'),
  e('hub', t('settings.connection.reconnect'), `${sSettings} › ${t('settings.section.connection')}`, undefined, 'reconnect start hermux restart connection'),
  e('hub', t('settings.connection.setupCheck'), `${sSettings} › ${t('settings.section.connection')}`, t('settings.connection.setupCheckSub'), 'setup check battery notifications diagnose'),
  e('hub', t('settings.about.checkUpdates'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'check for updates update app version install download'),
  e('hub', t('settings.about.reportProblem'), `${sSettings} › ${t('settings.section.about')}`, t('settings.about.reportProblemSub'), 'report a problem bug issue feedback'),
  e('hub', t('settings.about.diagLog'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'keep a diagnostic log debug logs'),
  e('hub', t('settings.about.hermuxAgent'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'hermux agent hermes version'),
  e('hub', t('settings.about.hermuxPlugin'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'hermux plugin plugin update sync'),
  e('hub', t('settings.about.statsTitle'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'share anonymous usage stats analytics telemetry privacy'),
  e('hub', t('settings.about.remoteDebug'), `${sSettings} › ${t('settings.section.about')}`, undefined, 'remote debugging developer adb'),
  e('hub', t('backup.title'), `${sSettings} › ${sBackup}`, t('backup.rowSub'), 'backup restore import export archive tar'),
  e('hub', t('settings.danger.uninstall'), `${sSettings} › ${t('settings.section.dangerZone')}`, t('settings.danger.uninstallSub'), 'uninstall hermux danger zone remove delete backup'),
  // Appearance
  e('appearance', t('settings.appearance.theme'), sAppearance, 'Default, OLED black, Light or System', 'theme dark light oled black system colors'),
  e('appearance', t('settings.appearance.textSize'), sAppearance, undefined, 'text size font bigger larger smaller zoom'),
  e('appearance', t('settings.appearance.language'), sAppearance, t('settings.lang.followPhone'), 'language languages translation translations arabic spanish french german chinese rtl locale'),
  // Voice
  e('voice', 'Speech engine', sVoice, undefined, 'tts text to speech'),
  e('voice', 'Speed', `${sVoice} › Sound`, undefined, 'rate faster slower'),
  e('voice', 'Pitch', `${sVoice} › Sound`, undefined, 'tone'),
  e('voice', 'Speech recognition', `${sVoice} › Dictation`, 'Speech-to-text for the microphone button and Live mode', 'stt dictation microphone cohere whisper model offline'),
  e('voice', 'Live mode', sVoice, undefined, 'conversation hands free'),
  e('voice', 'Pause before sending', `${sVoice} › Live mode`, undefined, 'silence wait'),
  e('voice', 'Interrupt by talking', `${sVoice} › Live mode`, 'Talk over Hermux to cut it off', 'barge in'),
  e('voice', 'Test voice', sVoice, 'Plays a sample sentence with these settings'),
  e('voice', 'Reset voice settings', sVoice),
  e('stt', "Phone’s speech recognition", t('settings.page.stt'), 'Android’s recogniser (usually Google’s)', 'stt google'),
  e('stt', 'Dictation language', t('settings.page.stt'), 'Used by Cohere Transcribe', 'stt language cohere'),
  e('stt', 'Add from Hugging Face', t('settings.page.stt'), 'Paste the model’s link', 'model download onnx'),
  e('stt', 'Add files from this phone', t('settings.page.stt'), 'The model’s .onnx files and tokens.txt, or a .zip', 'model import'),
  // Models, providers, keys
  e('models', t('models.setAllBots'), t('settings.page.models'), undefined, 'set one model for all bots default'),
  e('accounts', t('fallback.title'), t('settings.page.accounts'), t('fallback.searchSub'), 'fallback models rotation backup failover'),
  e('accounts', t('context.accountQuota'), t('settings.page.accounts'), t('accounts.quotaSearchSub'), 'account quota usage limits credits rate limit headroom', null),
  e('keys', 'Only keys that are set', t('settings.page.keys'), 'Turn off to see every key Hermux supports'),
  e('keys', 'Add a custom key', t('settings.page.keys'), undefined, 'env variable secret'),
  // Connectors
  e('connectors', 'Apps and services (MCP)', t('settings.page.connectors'), 'Notion, Linear, GitHub, your own server…', 'mcp server notion github linear'),
  e('connectors', 'Add from the catalog', t('settings.page.connectors'), 'Services Hermux knows how to connect', 'mcp'),
  e('connectors', 'Add a server', t('settings.page.connectors'), 'By its address, or a command that starts it', 'mcp url'),
  e('connectors', 'Tools with a key or an account', t('settings.page.connectors'), undefined, 'web search home assistant toolsets'),
  e('connectors', 'Keys for skills', t('settings.page.connectors'), 'Hermux’s skills read the key from the bot’s .env', 'skills api key')
  ]
}

const HERMUX: SettingsEntry[] = HERMES_SETTINGS.flatMap(g => g.items.map(s => ({ page: 'hermes' as const, find: s.label, title: s.label, sub: s.help, where: `Hermux settings › ${g.title}`, words: s.key.replace(/[._]/g, ' ') })))

/** Dotted config paths the running Hermes has (set by the Hermux settings page once loaded); null: not known yet. */
let known: ((key: string) => boolean) | null = null
export function setKnownHermesKeys(has: ((key: string) => boolean) | null): void {
  known = has
}

function all(): SettingsEntry[] {
  const base = staticEntries()
  if (!known) return [...base, ...HERMUX]
  const keys = new Map(HERMES_SETTINGS.flatMap(g => g.items.map(s => [s.label, s.key] as const)))
  return [...base, ...HERMUX.filter(h => known!(keys.get(h.title) || ''))]
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ’']/g, '')

/** Entries whose title, text, place or search words contain every word typed, best first (title starts > title has > rest). */
export function searchSettings(query: string, limit = 30): SettingsEntry[] {
  const terms = norm(query).split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const scored: Array<[number, SettingsEntry]> = []
  for (const en of all()) {
    const title = norm(en.title)
    const hay = `${title} ${norm(en.sub || '')} ${norm(en.where)} ${norm(PAGE_NAME[en.page])} ${norm(pageName(en.page))} ${norm(en.words || '')}`
    if (!terms.every(t => hay.includes(t))) continue
    const score = terms.every(t => title.startsWith(t) || title.includes(` ${t}`)) ? 0 : terms.every(t => title.includes(t)) ? 1 : 2
    scored.push([score, en])
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map(x => x[1])
}

export { PAGE_NAME as SETTINGS_PAGE_NAME }
