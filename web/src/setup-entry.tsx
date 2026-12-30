// Lazy bundle `hm-setup` (vite.config.ts, loaded by components/LazyScreens.tsx).
import type { SetupBundle } from './components/LazyScreens'
import { SetupFlow, SetupScreen } from './components/Setup'
import { setupSteps, shouldOpenFlow } from './setupflow'

const bundle: SetupBundle = {
  SetupScreen,
  SetupFlow,
  setupSteps,
  shouldOpenFlow
}

if (typeof window !== 'undefined') (window as unknown as { __hmSetup?: SetupBundle }).__hmSetup = bundle
export default bundle
