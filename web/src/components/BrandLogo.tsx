// Renders authentic vendored SVG logos for AI models and providers.
// Zero network fetches; monochrome marks inherit `currentColor` for dark/OLED/light contrast,
// and gradient IDs are scoped per mounted instance via React `useId()`.
import { useId } from 'react'
import { brandSvgMarkup, resolveModelBrand, resolveProviderBrand, type BrandId } from '../brand-logos'
import { Icon } from './icons'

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
  const cls = className ? `brand-logo ${className}` : 'brand-logo'
  if (!brand) {
    if (fallback === 'none') return null
    return (
      <span className={`${cls} brand-logo-fallback`} data-brand="fallback" aria-hidden="true" style={{ width: size, height: size }}>
        <Icon n="sparkles" size={Math.max(12, size - 2)} />
      </span>
    )
  }
  const svg = brandSvgMarkup(brand, uid)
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
