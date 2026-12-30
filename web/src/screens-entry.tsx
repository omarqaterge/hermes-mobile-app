// Lazy bundle `hm-screens` (vite.config.ts, loaded by components/LazyScreens.tsx).
import type { ScreensBundle } from './components/LazyScreens'
import { LibraryScreen } from './components/Library'
import { ProjectSheet } from './components/ProjectSheet'
import { CronScreen, MemoryScreen, SkillsScreen } from './components/Screens'
import { SearchScreen } from './components/SearchScreen'

const bundle: ScreensBundle = {
  SkillsScreen,
  MemoryScreen,
  CronScreen,
  LibraryScreen,
  SearchScreen,
  ProjectSheet
}

;(window as unknown as { __hmScreens?: ScreensBundle }).__hmScreens = bundle
export default bundle
