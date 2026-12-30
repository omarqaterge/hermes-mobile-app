// Lazy bundle `hm-brand-logos` (vite.config.ts, loaded on demand by brand-logos.ts): all 90 vendor SVG marks.
import { BRAND_SVGS } from './brand-logos-data'

if (typeof window !== 'undefined') (window as unknown as { __hmBrandLogos?: typeof BRAND_SVGS }).__hmBrandLogos = BRAND_SVGS
export default BRAND_SVGS
