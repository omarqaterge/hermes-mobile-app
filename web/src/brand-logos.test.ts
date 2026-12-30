import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BRAND_SVGS } from './brand-logos-data'
import { brandSvgMarkup, loadBrandLogos, resolveModelBrand, resolveProviderBrand, type BrandId, type BrandSvg } from './brand-logos'

describe('resolveModelBrand', () => {
  test('identifies flagship model families directly by model name', () => {
    expect(resolveModelBrand('claude-opus-4-6', 'anthropic')).toBe('claude')
    expect(resolveModelBrand('claude-sonnet-4-5-20250929', 'claude-code')).toBe('claude')
    expect(resolveModelBrand('gpt-5.4', 'openai-api')).toBe('openai')
    expect(resolveModelBrand('gpt-5.3-codex', 'openai-codex')).toBe('openai')
    expect(resolveModelBrand('o3-mini', 'openai-api')).toBe('openai')
    expect(resolveModelBrand('o4-mini-high', 'openai-api')).toBe('openai')
    expect(resolveModelBrand('chatgpt-4o-latest', 'openai-api')).toBe('openai')
    expect(resolveModelBrand('deepseek-reasoner', 'deepseek')).toBe('deepseek')
    expect(resolveModelBrand('deepseek-chat', 'deepseek')).toBe('deepseek')
    expect(resolveModelBrand('gemini-2.5-pro', 'gemini')).toBe('gemini')
    expect(resolveModelBrand('gemma-3-27b-it', 'gemini')).toBe('gemma')
    expect(resolveModelBrand('grok-4', 'xai')).toBe('grok')
    expect(resolveModelBrand('qwen3-coder-plus', 'alibaba')).toBe('qwen')
    expect(resolveModelBrand('kimi-k2.5', 'kimi-coding')).toBe('kimi')
    expect(resolveModelBrand('glm-5', 'zai')).toBe('zai')
    expect(resolveModelBrand('MiniMax-M2.5', 'minimax')).toBe('minimax')
    expect(resolveModelBrand('mistral-large-latest', 'custom:mistral')).toBe('mistral')
    expect(resolveModelBrand('devstral-small-2505', 'custom:mistral')).toBe('mistral')
    expect(resolveModelBrand('llama-3.3-70b-versatile', 'custom:groq')).toBe('meta')
  })

  test('resolves actual model maker inside mixed-provider subscriptions and routers', () => {
    // OpenRouter (mixed providers + :free/:exacto tags)
    expect(resolveModelBrand('anthropic/claude-sonnet-4.6', 'openrouter')).toBe('claude')
    expect(resolveModelBrand('openai/gpt-5.4', 'openrouter')).toBe('openai')
    expect(resolveModelBrand('deepseek/deepseek-r1:free', 'openrouter')).toBe('deepseek')
    expect(resolveModelBrand('google/gemini-2.5-pro-preview', 'openrouter')).toBe('gemini')
    expect(resolveModelBrand('x-ai/grok-4', 'openrouter')).toBe('grok')
    expect(resolveModelBrand('meta-llama/llama-4-maverick', 'openrouter')).toBe('meta')
    expect(resolveModelBrand('qwen/qwen3-235b-a22b:free', 'openrouter')).toBe('qwen')
    expect(resolveModelBrand('moonshotai/kimi-k2.5', 'openrouter')).toBe('kimi')
    expect(resolveModelBrand('z-ai/glm-5', 'openrouter')).toBe('zai')
    expect(resolveModelBrand('minimax/minimax-m2.5', 'openrouter')).toBe('minimax')
    expect(resolveModelBrand('nousresearch/hermes-4-405b', 'openrouter')).toBe('nous')
    expect(resolveModelBrand('cohere/command-a', 'openrouter')).toBe('cohere')
    expect(resolveModelBrand('perplexity/sonar-pro', 'openrouter')).toBe('perplexity')
    expect(resolveModelBrand('openrouter/auto', 'openrouter')).toBe('openrouter')

    // GitHub Copilot / Antigravity / Nous Portal / OpenCode / Kilo Code
    expect(resolveModelBrand('claude-sonnet-4.6', 'copilot')).toBe('claude')
    expect(resolveModelBrand('gpt-5.2', 'copilot-acp')).toBe('openai')
    expect(resolveModelBrand('gemini-2.5-pro', 'antigravity')).toBe('gemini')
    expect(resolveModelBrand('claude-opus-4-6-thinking', 'antigravity')).toBe('claude')
    expect(resolveModelBrand('hermes-4-70b', 'nous')).toBe('nous')
    expect(resolveModelBrand('opencode/big-pickle', 'opencode-zen')).toBe('opencode')
    expect(resolveModelBrand('kilo/auto', 'kilocode')).toBe('kilocode')

    // AWS Bedrock regional + vendor prefixes
    expect(resolveModelBrand('us.anthropic.claude-3-7-sonnet-20250219-v1:0', 'bedrock')).toBe('claude')
    expect(resolveModelBrand('eu.amazon.nova-pro-v1:0', 'bedrock')).toBe('aws')
    expect(resolveModelBrand('meta.llama3-3-70b-instruct-v1:0', 'bedrock')).toBe('meta')
    expect(resolveModelBrand('deepseek.r1-v1:0', 'bedrock')).toBe('deepseek')

    // Vertex AI & Fireworks nested paths
    expect(resolveModelBrand('publishers/anthropic/models/claude-sonnet-4@20250514', 'vertex')).toBe('claude')
    expect(resolveModelBrand('accounts/fireworks/models/deepseek-v3', 'fireworks')).toBe('deepseek')
    expect(resolveModelBrand('accounts/fireworks/models/kimi-k2-instruct', 'fireworks')).toBe('kimi')
    expect(resolveModelBrand('accounts/fireworks/models/gpt-oss-120b', 'fireworks')).toBe('openai')

    // Ollama & LM Studio GGUF/quant tags
    expect(resolveModelBrand('deepseek-r1:70b', 'custom:ollama')).toBe('deepseek')
    expect(resolveModelBrand('qwen3:32b', 'custom:ollama')).toBe('qwen')
    expect(resolveModelBrand('phi4:14b', 'custom:ollama')).toBe('microsoft')
    expect(resolveModelBrand('lmstudio-community/gemma-3-27b-it-GGUF', 'lmstudio')).toBe('gemma')
    expect(resolveModelBrand('unsloth/DeepSeek-R1-GGUF', 'lmstudio')).toBe('deepseek')
  })

  test('handles composite and distilled model precedence accurately', () => {
    expect(resolveModelBrand('nvidia/llama-3.1-nemotron-70b-instruct', 'openrouter')).toBe('nvidia')
    expect(resolveModelBrand('nousresearch/hermes-3-llama-3.1-405b', 'openrouter')).toBe('nous')
    expect(resolveModelBrand('deepseek-r1-distill-llama-70b', 'custom:groq')).toBe('deepseek')
    expect(resolveModelBrand('perplexity/llama-3.1-sonar-large-128k-online', 'openrouter')).toBe('perplexity')
    expect(resolveModelBrand('cohere/c4ai-aya-expanse-32b', 'openrouter')).toBe('aya')
  })

  test('falls back to provider slug or display name when model name is generic', () => {
    expect(resolveModelBrand('my-finetune-v1', 'anthropic')).toBe('claude')
    expect(resolveModelBrand('my-finetune-v1', 'openai-codex')).toBe('openai')
    expect(resolveModelBrand('my-finetune-v1', 'deepseek')).toBe('deepseek')
    expect(resolveModelBrand('my-finetune-v1', 'custom:groq', 'Groq')).toBe('groq')
    expect(resolveModelBrand('my-finetune-v1', 'custom:local-box', 'My Ollama')).toBe('ollama')
    expect(resolveModelBrand('unknown-model', 'mock-provider', 'Mock Provider')).toBeNull()
  })
})

describe('resolveProviderBrand', () => {
  test('covers Hermes pinned provider catalog from fixture', () => {
    const fixture = JSON.parse(
      readFileSync(resolve(__dirname, '../../tools/web-e2e/fixtures/hermes-providers.json'), 'utf8')
    )
    const slugs = new Set<string>()
    for (const v of Object.values(fixture.env || {}) as Array<{ category?: string; provider?: string; provider_profiles?: Array<{ provider?: string }> }>) {
      if (v.category !== 'provider') continue
      if (v.provider) slugs.add(v.provider)
      for (const s of v.provider_profiles || []) {
        if (s.provider) slugs.add(s.provider)
      }
    }
    const oauthList = Array.isArray(fixture.oauth) ? fixture.oauth : fixture.oauth?.providers || []
    for (const a of oauthList as Array<{ id?: string }>) {
      if (a.id) slugs.add(a.id)
    }
    expect(slugs.size).toBeGreaterThanOrEqual(30)
    const unmapped = [...slugs].filter(s => !resolveProviderBrand(s))
    // Only niche providers without an official bundled mark (actual, router) should be null.
    expect(unmapped.sort()).toEqual(['actual', 'router'])
  })
})

describe('BRAND_SVGS integrity', () => {
  test('every bundled SVG is valid, non-empty, has no <title>, and scopes internal IDs', async () => {
    await loadBrandLogos()
    const ids = Object.keys(BRAND_SVGS) as BrandId[]
    expect(ids.length).toBeGreaterThanOrEqual(80)
    for (const id of ids) {
      const entry: BrandSvg = BRAND_SVGS[id]
      expect(entry.d.length, `${id} has SVG content`).toBeGreaterThan(20)
      expect(entry.d, `${id} has no <title> element`).not.toContain('<title')
      const hasPlaceholder = /__ID\d+__/.test(entry.d)
      expect(Boolean(entry.u), `${id} u flag matches __IDn__ placeholders`).toBe(hasPlaceholder)
      // Zero raw un-scoped id= or url(#...) references.
      const rawIds = [...entry.d.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
      for (const rid of rawIds) {
        expect(rid, `${id} id is scoped`).toMatch(/^__ID\d+__$/)
      }
      const rawUrls = [...entry.d.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1])
      for (const rurl of rawUrls) {
        expect(rurl, `${id} url(#...) is scoped`).toMatch(/^__ID\d+__$/)
      }
    }
    // Verify per-instance ID rewriting produces distinct IDs for gradient marks.
    const a = brandSvgMarkup('gemini', ':r1:')!
    const b = brandSvgMarkup('gemini', ':r2:')!
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a.html).not.toContain('__ID0__')
    expect(a.html).toContain('bl-gemini-r1-0')
    expect(b.html).toContain('bl-gemini-r2-0')
    expect(a.html).not.toBe(b.html)
  })
})
