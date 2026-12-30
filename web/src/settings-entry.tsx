// Lazy bundle `hm-settings` (vite.config.ts, loaded by components/LazyScreens.tsx).
import { BotsScreen } from './components/Bots'
import { WelcomeBody } from './components/Connect'
import { QuickConnectorsSheet } from './components/Connectors'
import type { SettingsBundle } from './components/LazyScreens'
import { SettingsScreen } from './components/Settings'
import { UninstallResume } from './components/Uninstall'

const bundle: SettingsBundle = {
  SettingsScreen,
  BotsScreen,
  QuickConnectorsSheet,
  WelcomeBody,
  UninstallResume
}

;(window as unknown as { __hmSettings?: SettingsBundle }).__hmSettings = bundle
export default bundle
