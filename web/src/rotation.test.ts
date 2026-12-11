// @vitest-environment happy-dom
// Provider rotation helpers: reading fallback chains (fallback_providers + legacy fallback_model), detecting legacy
// fallback_model values that need clearing, credential pool strategies and next-key selection.
import { describe, expect, it } from 'vitest'
import { chainOf, effectiveChain, hasLegacyFallback, nextUp, sourceText, strategyOf } from './components/Rotation'

describe('chainOf', () => {
  it('reads valid dicts from a list or single dict and keeps routing keys', () => {
    expect(chainOf([{ provider: 'deepseek', model: 'deepseek-chat', base_url: 'https://gw.example/v1' }, 'bad', { provider: 'openai' }])).toEqual([
      { provider: 'deepseek', model: 'deepseek-chat', base_url: 'https://gw.example/v1' }
    ])
    expect(chainOf({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4' })).toEqual([
      { provider: 'openrouter', model: 'anthropic/claude-sonnet-4' }
    ])
    expect(chainOf(null)).toEqual([])
  })
})

describe('effectiveChain', () => {
  it('merges fallback_providers first and appends deduplicated legacy fallback_model entries', () => {
    expect(
      effectiveChain({
        fallback_providers: [{ provider: 'openai', model: 'gpt-4o' }],
        fallback_model: { provider: 'openrouter', model: 'anthropic/claude-sonnet-4' }
      })
    ).toEqual([
      { provider: 'openai', model: 'gpt-4o' },
      { provider: 'openrouter', model: 'anthropic/claude-sonnet-4' }
    ])
  })

  it('deduplicates legacy entries case-insensitively and across custom: prefix / trailing slash', () => {
    expect(
      effectiveChain({
        fallback_providers: [{ provider: 'custom:local', model: 'Llama-3', base_url: 'http://127.0.0.1:8000/v1/' }],
        fallback_model: [
          { provider: 'local', model: 'llama-3', base_url: 'http://127.0.0.1:8000/v1' },
          { provider: 'deepseek', model: 'deepseek-chat' }
        ]
      })
    ).toEqual([
      { provider: 'custom:local', model: 'Llama-3', base_url: 'http://127.0.0.1:8000/v1/' },
      { provider: 'deepseek', model: 'deepseek-chat' }
    ])
  })

  it('returns only legacy entries when fallback_providers is empty', () => {
    expect(effectiveChain({ fallback_providers: [], fallback_model: { provider: 'openai', model: 'gpt-4.1' } })).toEqual([
      { provider: 'openai', model: 'gpt-4.1' }
    ])
  })
})

describe('hasLegacyFallback', () => {
  it('is true when fallback_model holds a dict, non-empty list, or non-empty scalar', () => {
    expect(hasLegacyFallback({ fallback_model: { provider: 'openai', model: 'gpt-4o' } })).toBe(true)
    expect(hasLegacyFallback({ fallback_model: [{ provider: 'openai', model: 'gpt-4o' }] })).toBe(true)
    expect(hasLegacyFallback({ fallback_model: { provider: 'openai' } })).toBe(true)
  })

  it('is false when fallback_model is absent, null, empty list, or empty object', () => {
    expect(hasLegacyFallback(null)).toBe(false)
    expect(hasLegacyFallback({})).toBe(false)
    expect(hasLegacyFallback({ fallback_model: null })).toBe(false)
    expect(hasLegacyFallback({ fallback_model: '' })).toBe(false)
    expect(hasLegacyFallback({ fallback_model: [] })).toBe(false)
    expect(hasLegacyFallback({ fallback_model: {} })).toBe(false)
  })
})

describe('pool helpers', () => {
  it('defaults unknown strategy to fill_first and picks next entry accordingly', () => {
    expect(strategyOf(null, 'openai')).toBe('fill_first')
    expect(strategyOf({ credential_pool_strategies: { openai: 'least_used' } }, 'openai')).toBe('least_used')
    const entries = [
      { id: 'a', index: 1, priority: 0, request_count: 5, last_status: 'exhausted' },
      { id: 'b', index: 2, priority: 1, request_count: 4, last_status: 'ok' },
      { id: 'c', index: 3, priority: 2, request_count: 1, last_status: null }
    ]
    expect(nextUp(entries, 'fill_first')?.id).toBe('b')
    expect(nextUp(entries, 'least_used')?.id).toBe('c')
    expect(nextUp(entries, 'random')).toBeUndefined()
    expect(sourceText({ source: 'env:OPENAI_API_KEY' })).toBe('Saved key (OPENAI_API_KEY)')
  })
})
