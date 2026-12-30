// Settings search: one flat list of everything the Settings screen offers (its page, the words on screen, extra
// search words), searched as the user types. Choosing a result opens that page and flashes the row whose title (or
// section heading) is `find`. The Behaviour page's options come from the catalog in hermes-settings.ts; the rest is kept
// here by hand, so a new setting in Settings.tsx belongs in this list too. `where` names the place as the pages show it
// (Settings → Access & privacy → Approvals).
import { HERMES_SETTINGS } from './hermes-settings'
import { t } from './i18n'

export type SettingsPageId = 'hub' | 'appearance' | 'voice' | 'stt' | 'models' | 'add' | 'keys' | 'connectors' | 'skills' | 'hermes' | 'memory' | 'config' | 'access' | 'about' | 'whatsNew' | 'notifications'

export interface SettingsEntry {
  /** The page to open. */
  page: SettingsPageId
  /** The row title or section heading to scroll to and flash (none: the page itself). */
  find?: string
  title: string
  sub?: string
  /** Where it lives, shown under the title ("Voice → Live mode"). */
  where: string
  /** Extra words that should find it. */
  words?: string
  /** Advanced settings: open it with this in its search box (a config option by name). */
  query?: string
  /** A screen outside Settings to open instead of a page (Skills, Bots). */
  screen?: 'skills' | 'bots'
}

/** Each page's name in English (also searched alongside the active locale). */
const PAGE_NAME: Record<SettingsPageId, string> = {
  hub: 'Settings', appearance: 'Appearance', voice: 'Voice', stt: 'Speech recognition', models: 'Models', add: 'Add a provider',
  keys: 'API keys', connectors: 'Connectors', skills: 'Skills', hermes: 'Behaviour', memory: 'Memory', config: 'Advanced settings',
  access: 'Access & privacy', about: 'About & help', whatsNew: "What's new", notifications: 'Notifications'
}

export function pageName(page: SettingsPageId): string {
  switch (page) {
    case 'hub': return t('settings.page.hub')
    case 'appearance': return t('settings.page.appearance')
    case 'voice': return t('settings.page.voice')
    case 'stt': return t('settings.page.stt')
    case 'models': return t('settings.page.models')
    case 'add': return t('settings.page.add')
    case 'keys': return t('settings.page.keys')
    case 'connectors': return t('settings.page.connectors')
    case 'skills': return t('settings.page.skills')
    case 'hermes': return t('settings.page.hermes')
    case 'memory': return t('settings.page.memory')
    case 'config': return t('settings.page.config')
    case 'access': return t('settings.page.access')
    case 'about': return t('settings.page.about')
    case 'whatsNew': return t('settings.about.whatsNew')
    case 'notifications': return t('settings.page.notifications')
  }
}

const e = (page: SettingsPageId, title: string, where: string, sub?: string, words?: string, find: string | null = title): SettingsEntry => ({ page, title, where, sub, words, find: find ?? undefined })

function staticEntries(): SettingsEntry[] {
  const sSettings = t('settings.title')
  const sHermux = t('settings.section.hermux')
  const sThisApp = t('settings.section.thisApp')
  const sAppearance = t('settings.page.appearance')
  const sVoice = t('settings.page.voice')
  const sAbout = t('settings.page.about')
  const sModels = t('settings.page.models')
  const sAccess = t('settings.page.access')
  const sBehaviour = t('settings.page.hermes')
  const sNotifications = t('settings.page.notifications')
  const sConnectors = t('settings.page.connectors')
  const sSkills = t('settings.page.skills')
  const sStt = t('settings.page.stt')
  return [
  // The main page: Hermux
  e('models', sModels, `${sSettings} → ${sHermux}`, 'The model new chats use, providers and keys', 'models model bot profile provider default quota usage limits remaining credits', null),
  e('connectors', sConnectors, `${sSettings} → ${sHermux}`, t('settings.hub.connectorsSub'), 'connectors mcp integrations services plugins home assistant', null),
  e('skills', sSkills, `${sSettings} → ${sHermux}`, t('settings.hub.skillsSub'), 'skills skill reusable tasks instructions prompts slash commands', null),
  e('hermes', sBehaviour, `${sSettings} → ${sHermux}`, t('settings.hub.behaviourSub'), 'behaviour behavior hermux settings agent hermes config safety', null),
  e('access', sAccess, `${sSettings} → ${sHermux}`, 'Approvals, phone data, background apps, what stays on this phone', 'access permissions privacy security', null),
  // The main page: This app
  e('appearance', sAppearance, `${sSettings} → ${sThisApp}`, t('settings.appearance.rowSub'), 'appearance theme dark light oled font look glass animations model bar reasoning slider empty chat background ascii braille starfield dots contour molten blueprint caduceus horizon spectrum gold thermal mono language languages translation translations arabic spanish french german chinese rtl', null),
  e('voice', sVoice, `${sSettings} → ${sThisApp}`, t('settings.hub.voiceSub'), 'voice tts speech speak', null),
  e('notifications', sNotifications, `${sSettings} → ${sThisApp}`, 'When a task finishes, when Hermux needs me', 'notifications notify alerts sound vibration lock screen silent quiet', null),
  e('about', sAbout, `${sSettings} → ${sThisApp}`, 'Updates, help, versions', 'about help version info', null),
  // Models
  e('models', t('settings.models.newChatsUse'), `${sSettings} → ${sModels}`, t('settings.hermux.modelsSub'), 'new chats use default models model bot profile'),
  e('models', t('providers.connected'), `${sSettings} → ${sModels}`, 'The providers this bot can use', 'connected model providers sign-ins accounts quota usage limits remaining credits'),
  e('add', t('settings.page.add'), `${sSettings} → ${sModels}`, 'Sign in, paste an API key or use your own server', 'add a provider model providers connect login account chatgpt claude openai nous grok minimax', null),
  e('keys', t('settings.models.allKeys'), `${sSettings} → ${sModels}`, t('settings.models.allKeysSub'), 'all keys api keys token secret env openai tavily', null),
  // Behaviour
  e('hermes', t('settings.replies.dynamicUi'), `${sBehaviour} → ${t('settings.section.replies')}`, t('settings.replies.dynamicUiSub'), 'dynamic ui openui cards plugin'),
  e('memory', t('settings.page.memory'), `${sBehaviour} → ${t('settings.page.memory')}`, 'See what Hermux remembers', 'remember notes profile of you', null),
  e('config', t('settings.page.config'), sBehaviour, 'Every option, by its config name', 'config yaml hermes agent options', null),
  // Access & privacy
  e('access', t('settings.permissions.autoAll'), `${sAccess} → ${t('settings.section.approvals')}`, 'What new and existing chats start in', 'auto for all chats yolo full access approve run without asking permission smart approvals.mode'),
  e('access', t('settings.permissions.approvalLock'), `${sAccess} → ${t('settings.section.approvals')}`, undefined, 'confirm approvals with fingerprint biometric lock screen security approval permission'),
  e('access', t('settings.section.phoneData'), sAccess, 'Contacts, calendar, call log, messages, location and latest photos', 'phone data read permission privacy sms contacts calls location photos'),
  e('access', t('settings.phoneData.master'), `${sAccess} → ${t('settings.section.phoneData')}`, undefined, 'let the agent read phone data contacts calendar call log messages sms location photos privacy master'),
  e('access', t('settings.bgApps.allowSensitive'), `${sAccess} → ${t('settings.section.bgApps')}`, t('settings.bgApps.allowSensitiveSub'), 'allow banking payment password 2fa apps hidden screen phone control sensitive'),
  e('access', t('settings.about.diagLog'), `${sAccess} → ${t('settings.section.keptOnPhone')}`, undefined, 'keep a diagnostic log debug logs'),
  e('access', t('settings.about.statsTitle'), `${sAccess} → ${t('settings.section.keptOnPhone')}`, undefined, 'share anonymous usage stats analytics telemetry privacy'),
  // About & help
  e('about', t('settings.about.checkUpdates'), `${sAbout} → ${t('settings.section.updates')}`, undefined, 'check for updates update app version install download'),
  e('about', t('settings.about.reportProblem'), `${sAbout} → ${t('settings.section.help')}`, t('settings.about.reportProblemSub'), 'report a problem bug issue feedback'),
  e('about', t('settings.connection.setupCheck'), `${sAbout} → ${t('settings.section.help')}`, t('settings.connection.setupCheckSub'), 'setup check battery notifications diagnose'),
  e('about', t('settings.connection.status'), `${sAbout} → ${t('settings.section.help')}`, undefined, 'status connected offline connection'),
  e('about', t('settings.connection.reconnect'), `${sAbout} → ${t('settings.section.help')}`, undefined, 'reconnect restart connection'),
  e('about', t('settings.about.hermuxAgent'), `${sAbout} → ${t('settings.section.versions')}`, undefined, 'hermes agent hermux version'),
  e('about', t('settings.about.hermuxPlugin'), `${sAbout} → ${t('settings.section.versions')}`, undefined, 'hermux plugin update sync'),
  e('about', t('settings.about.remoteDebug'), `${sAbout} → ${t('settings.section.developer')}`, undefined, 'remote debugging developer adb'),
  e('about', t('backup.title'), `${sAbout} → ${t('settings.section.backup')}`, t('backup.rowSub'), 'backup restore import export archive tar'),
  e('about', t('settings.danger.uninstall'), `${sAbout} → ${t('settings.section.dangerZone')}`, t('settings.danger.uninstallSub'), 'uninstall hermux danger zone remove delete backup'),
  // Appearance
  e('appearance', t('settings.appearance.theme'), sAppearance, 'Default, OLED black, Light or System', 'theme dark light oled black system colors'),
  e('appearance', t('settings.appearance.reasoningSlider'), sAppearance, '13 styles (ASCII, ANSI & Liquid), characters, color and speed', 'reasoning slider ascii ansi block shade liquid fill capsule v2 spectrum molten pure gold thermal mono style speed'),
  e('appearance', t('settings.appearance.emptyBg'), sAppearance, 'Braille starfield, ASCII halos, classic dots or none', 'empty chat background backdrop ascii braille starfield contour halo molten aura blueprint grid caduceus lattice signal horizon dots motion presence'),
  e('appearance', t('settings.appearance.textSize'), sAppearance, 'Phone default or one of five sizes', 'text size font bigger larger smaller zoom phone default system accessibility'),
  e('appearance', t('settings.appearance.language'), `${sSettings} → ${sAppearance}`, 'English, العربية, Español, Français, Deutsch, 中文', 'language languages translation translations locale i18n arabic spanish french german chinese rtl'),
  // Notifications
  e('notifications', 'When a task finishes', sNotifications, 'A reply, a scheduled job or a background task is done.', 'done reply cron scheduled job notify'),
  e('notifications', 'When Hermux needs me', sNotifications, 'An approval or a question is waiting.', 'approval question ask notify silent'),
  e('notifications', 'Sound, vibration and the lock screen', sNotifications, 'Android’s settings for Hermux’s notifications', 'channels sound vibrate lock screen android'),
  e('appearance', t('settings.appearance.glassEffects'), `${sAppearance} → ${t('settings.section.effects')}`, t('settings.appearance.glassEffectsSub'), 'glass blur translucent transparent solid look battery'),
  e('appearance', t('settings.appearance.animations'), `${sAppearance} → ${t('settings.section.effects')}`, 'Full, Reduced or Off', 'animations motion animation reduce remove movement springs battery'),
  e('appearance', t('settings.appearance.scrubVibration'), `${sAppearance} → ${t('settings.section.effects')}`, t('settings.appearance.scrubVibrationSub'), 'vibration strength scrub bar chat scrub scrubber reasoning slider effort vibrate haptic haptics tactile intensity percentage subtle off'),
  e('appearance', t('settings.appearance.modelBar'), `${sAppearance} → ${t('settings.section.chatScreen')}`, 'Tucked away or Always open', 'model bar chip auto context ring status tray handle tucked hide show always open'),
  // Voice
  e('voice', t('settings.voice.readAloud'), `${sVoice} → Read aloud`, t('settings.voice.readAloudSub'), 'tts speak speech auto read'),
  e('voice', 'Speech engine', sVoice, undefined, 'tts text to speech'),
  e('voice', 'Speed', `${sVoice} → Sound`, undefined, 'rate faster slower'),
  e('voice', 'Pitch', `${sVoice} → Sound`, undefined, 'tone'),
  e('voice', sStt, `${sVoice} → Dictation`, 'Speech-to-text for the microphone button and Live mode', 'stt dictation microphone cohere whisper model offline'),
  e('voice', 'Live mode', sVoice, undefined, 'conversation hands free'),
  e('voice', 'Pause before sending', `${sVoice} → Live mode`, undefined, 'silence wait'),
  e('voice', 'Interrupt by talking', `${sVoice} → Live mode`, 'Talk over Hermux to cut it off', 'barge in'),
  e('voice', 'Test voice', sVoice, 'Plays a sample sentence with these settings'),
  e('voice', 'Reset voice settings', sVoice),
  e('stt', "Phone’s speech recognition", sStt, 'Android’s recogniser (usually Google’s)', 'stt google'),
  e('stt', 'Dictation language', sStt, 'Used by Cohere Transcribe', 'stt language cohere'),
  e('stt', 'Add from Hugging Face', sStt, 'Paste the model’s link', 'model download onnx'),
  e('stt', 'Add files from this phone', sStt, 'The model’s .onnx files and tokens.txt, or a .zip', 'model import'),
  // Models: the model new chats use, the fallback list, keys
  e('models', t('settings.models.setAllBots'), `${sModels} → ${t('settings.models.newChatsUse')}`, undefined, 'set one model for all bots', t('settings.models.newChatsUse')),
  e('models', t('settings.fallback.rowTitle'), `${sModels} → ${t('settings.fallback.title')}`, 'Tried when a model fails', 'fallback models if the model fails rotation backup failover'),
  e('keys', 'Only keys that are set', `${sModels} → ${t('settings.models.allKeys')}`, 'Turn off to see every key Hermux supports'),
  e('keys', 'Add a custom key', `${sModels} → ${t('settings.models.allKeys')}`, undefined, 'env variable secret'),
  // Connectors
  e('connectors', 'Apps and services (MCP)', sConnectors, 'Notion, Linear, GitHub, your own server…', 'mcp server notion github linear'),
  e('connectors', 'Add from the catalog', sConnectors, 'Services Hermux knows how to connect', 'mcp'),
  e('connectors', 'Add a server', sConnectors, 'By its address, or a command that starts it', 'mcp url'),
  e('connectors', 'Tools with a key or an account', sConnectors, undefined, 'web search home assistant toolsets'),
  e('connectors', 'Keys for skills', sConnectors, 'Hermux’s skills read the key from the bot’s .env', 'skills api key')
  ]
}

const HERMUX: SettingsEntry[] = HERMES_SETTINGS.flatMap(g => g.items.map(s => ({ page: 'hermes' as const, find: s.label, title: s.label, sub: s.help, where: `Behaviour → ${g.title}`, words: s.key.replace(/[._]/g, ' ') })))

/** Dotted config paths the running Hermes has (set by the Behaviour page once loaded); null: not known yet. */
let known: ((key: string) => boolean) | null = null
export function setKnownHermesKeys(has: ((key: string) => boolean) | null): void {
  known = has
}

/** Names from the running Hermes (settings-live.ts): connectors, providers, config options, skills, bots. */
let live: SettingsEntry[] = []
export function setLiveSettings(list: SettingsEntry[]): void {
  live = list
}

function all(): SettingsEntry[] {
  return [...fixed(), ...live]
}

function fixed(): SettingsEntry[] {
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
    const hay = `${title} ${norm(en.sub || '')} ${norm(en.where)} ${en.screen ? '' : `${norm(PAGE_NAME[en.page])} ${norm(pageName(en.page))}`} ${norm(en.words || '')}`
    if (!terms.every(t => hay.includes(t))) continue
    const score = terms.every(t => title.startsWith(t) || title.includes(` ${t}`)) ? 0 : terms.every(t => title.includes(t)) ? 1 : 2
    scored.push([score, en])
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map(x => x[1])
}

export { PAGE_NAME as SETTINGS_PAGE_NAME }
