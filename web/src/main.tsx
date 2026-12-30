import './secure-bridge' // first: takes the native bridge key before anything else can use the bridge
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './share'
import './notif-answer'
import './styles.css'
import './glass.css' // the glass material, after the base styles it covers
import './motion.css' // the motion system's springs and timings
import './panel.css' // the side panel: a glass sheet over the chat, or the docked column
import './menu.css' // the menus' shared look (ui.tsx Menu*), and the picker rows
import './subagents-core.css' // sub-agents: what shows before their lazy bundle has run
import './settings.css' // the Settings main page: one-line rows and the attention cards
import './pages.css' // the inner pages: centred widths, 44 px targets, empty states, the bot tag, Light contrast
import './agent-motion.css' // the animations that show the agent at work (agentmotion.ts)
import { applyLang, ensureLocale, resolveLang } from './i18n'
import { applyLook } from './motion'
import { applyTheme, savedTheme } from './theme'
import { bootMark } from './boot'
import { connect } from './gateway'
import { openFirstRun } from './setup-boot'
import { startStats } from './stats'
import { startAppLog } from './applog'
import { startRemoteBlock } from './phone-data-taint'

bootMark('script')
startAppLog()
startRemoteBlock() // tell the shell whether the chat on screen has read phone data (it starts every page load blocked)

const activeLang = resolveLang()
applyLang()
applyTheme(savedTheme())
applyLook() // glass and motion level: the person's choice, else what the phone can carry (decided once, here)
openFirstRun() // a fresh install starts in the setup flow, not in a chat waiting for a Hermes that isn't installed
void connect() // start token + WebSocket handshake concurrently with initial render

function mount(): void {
  createRoot(document.getElementById('root')!).render(<App />)
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => startStats())
  else setTimeout(startStats, 0)
  ;(window as unknown as { __hmRan?: boolean }).__hmRan = true // index.html shows an "update WebView" note without it
}

if (activeLang !== 'en') {
  void ensureLocale(activeLang).catch(() => {}).finally(mount)
} else {
  mount()
}
