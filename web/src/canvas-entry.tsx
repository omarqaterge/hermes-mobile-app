// Lazy bundle `hm-canvas` (vite.config.ts, loaded by components/CanvasCore.tsx): CanvasPanelInner + CodeEditor + DocView.
import { CanvasPanelInner } from './components/Canvas'
import type { CanvasBundle } from './components/CanvasCore'

const bundle: CanvasBundle = { CanvasPanelInner }
;(window as unknown as { __hmCanvas?: CanvasBundle }).__hmCanvas = bundle
export default bundle
