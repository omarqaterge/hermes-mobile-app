// Renders authentic vendored SVG logos for AI models and providers.
// SVG path data lives in `hm-brand-logos.js` (loaded on demand in ~4 ms from local assets);
// while loading, a fixed-size neutral monogram/box holds the exact width/height for zero layout shift (CLS = 0).
import { useEffect, useId, useSyncExternalStore } from 'react'
import {
  brandLogosLoaded,
  brandSvgMarkup,
  loadBrandLogos,
  resolveModelBrand,
  resolveProviderBrand,
  subscribeBrandLogos,
  type BrandId
} from '../brand-logos'
import { Icon } from './icons'

export { HermuxMark } from './HermuxMark'

export function BrandLogo({
  brand,
  size = 16,
  className,
  fallback = 'sparkles',
}: {
  brand: BrandId | null
  size?: number
  className?: string
  fallback?: 'sparkles' | 'none'
}) {
  const uid = useId()
  const loaded = useSyncExternalStore(subscribeBrandLogos, brandLogosLoaded)
  useEffect(() => {
    if (brand && !loaded) void loadBrandLogos().catch(() => {})
  }, [brand, loaded])
  const cls = className ? `brand-logo ${className}` : 'brand-logo'
  if (!brand) {
    if (fallback === 'none') return null
    return (
      <span className={`${cls} brand-logo-fallback`} data-brand="fallback" aria-hidden="true" style={{ width: size, height: size }}>
        <Icon n="sparkles" size={Math.max(12, size - 2)} />
      </span>
    )
  }
  const svg = loaded ? brandSvgMarkup(brand, uid) : null
  if (!svg) {
    return (
      <span
        className={`${cls} brand-logo-pending`}
        data-brand={brand}
        aria-hidden="true"
        style={{ width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
      />
    )
  }
  return (
    <span className={cls} data-brand={brand} aria-hidden="true" style={{ width: size, height: size }}>
      <svg
        viewBox={svg.viewBox}
        width={size}
        height={size}
        fill={svg.currentColor ? 'currentColor' : 'none'}
        fillRule={svg.evenOdd ? 'evenodd' : undefined}
        aria-hidden="true"
        focusable="false"
        dangerouslySetInnerHTML={{ __html: svg.html }}
      />
    </span>
  )
}

export function ModelLogo({
  model,
  provider,
  providerName,
  size = 16,
  className,
  fallback = 'sparkles',
}: {
  model?: string | null
  provider?: string | null
  providerName?: string | null
  size?: number
  className?: string
  fallback?: 'sparkles' | 'none'
}) {
  const brand = resolveModelBrand(model, provider, providerName)
  return <BrandLogo brand={brand} size={size} className={className} fallback={fallback} />
}

export function ProviderLogo({
  provider,
  providerName,
  size = 14,
  className,
  fallback = 'none',
}: {
  provider?: string | null
  providerName?: string | null
  size?: number
  className?: string
  fallback?: 'sparkles' | 'none'
}) {
  const brand = resolveProviderBrand(provider, providerName)
  return <BrandLogo brand={brand} size={size} className={className} fallback={fallback} />
}
