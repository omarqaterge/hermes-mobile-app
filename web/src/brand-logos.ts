// Resolves authentic SVG brand marks for models and providers across single-vendor APIs,
// OAuth subscriptions, mixed-provider catalogs (OpenRouter, Copilot, Antigravity, Bedrock,
// Vertex, Nous Portal, Alibaba/Tencent plans, Kilo Code, OpenCode, etc.) and custom endpoints.
import type { BrandId, BrandSvg } from './brand-logos-data'
import { runLazy } from './lazy'

export type { BrandId, BrandSvg }

type BrandSvgMap = Record<BrandId, BrandSvg>
let logosMap: BrandSvgMap | null = null
let logosPending: Promise<BrandSvgMap> | null = null
const logoSubs = new Set<() => void>()

/** Subscribe to lazy brand SVG table arrival (used by BrandLogo.tsx via useSyncExternalStore). */
export function subscribeBrandLogos(fn: () => void): () => void {
  logoSubs.add(fn)
  return () => logoSubs.delete(fn)
}

export function brandLogosLoaded(): boolean {
  return logosMap !== null
}

/** Loads `hm-brand-logos.js` once (~4 ms from local WebView assets); resolves to the SVG path table. */
export function loadBrandLogos(): Promise<BrandSvgMap> {
  if (logosMap) return Promise.resolve(logosMap)
  if (!logosPending) {
    const p =
      import.meta.env.DEV || import.meta.env.MODE === 'test'
        ? import('./brand-logos-entry').then(m => m.default)
        : runLazy<BrandSvgMap>('hm-brand-logos', '__hmBrandLogos')
    logosPending = p.then(map => {
      logosMap = map
      logoSubs.forEach(f => f())
      return map
    })
    logosPending.catch(() => {
      logosPending = null
    })
  }
  return logosPending
}

/** Direct lookup from normalized Hermes provider slug / alias to a bundled brand SVG. */
const PROVIDER_MAP: Record<string, BrandId> = {
  // Anthropic / Claude
  anthropic: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  claude: 'claude',
  // OpenAI / ChatGPT / Codex
  openai: 'openai',
  'openai-api': 'openai',
  'openai-codex': 'openai',
  chatgpt: 'openai',
  codex: 'openai',
  // DeepSeek
  deepseek: 'deepseek',
  // Google / Gemini / Vertex / Antigravity
  gemini: 'gemini',
  google: 'google',
  'google-ai-studio': 'gemini',
  'google-gemini': 'gemini',
  vertex: 'vertexai',
  vertexai: 'vertexai',
  'vertex-ai': 'vertexai',
  'google-vertex': 'vertexai',
  antigravity: 'antigravity',
  // xAI / Grok
  xai: 'xai',
  'x-ai': 'xai',
  'xai-oauth': 'grok',
  grok: 'grok',
  // Aggregators & multi-provider subscriptions
  openrouter: 'openrouter',
  nous: 'nous',
  'nous-portal': 'nous',
  nousresearch: 'nous',
  copilot: 'githubcopilot',
  'copilot-acp': 'githubcopilot',
  'github-copilot': 'githubcopilot',
  githubcopilot: 'githubcopilot',
  github: 'github',
  'github-models': 'github',
  'ai-gateway': 'vercel',
  vercel: 'vercel',
  'vercel-ai-gateway': 'vercel',
  bedrock: 'bedrock',
  'aws-bedrock': 'bedrock',
  aws: 'aws',
  amazon: 'aws',
  azure: 'azureai',
  'azure-openai': 'azureai',
  'azure-foundry': 'azureai',
  azureai: 'azureai',
  cloudflare: 'cloudflare',
  'cloudflare-workers-ai': 'cloudflare',
  huggingface: 'huggingface',
  hf: 'huggingface',
  kilocode: 'kilocode',
  'kilo-code': 'kilocode',
  kilo: 'kilocode',
  opencode: 'opencode',
  'opencode-go': 'opencode',
  'opencode-zen': 'opencode',
  commandcode: 'commandcode',
  'commandcode-anthropic': 'commandcode',
  // Alibaba / Qwen
  alibaba: 'alibaba',
  'alibaba-cn': 'alibaba',
  'alibaba-coding-plan': 'alibaba',
  'alibaba-coding-plan-cn': 'alibaba',
  'alibaba-token-plan': 'alibaba',
  'alibaba-token-plan-cn': 'alibaba',
  dashscope: 'alibaba',
  qwen: 'qwen',
  'qwen-oauth': 'qwen',
  // Moonshot / Kimi
  kimi: 'kimi',
  'kimi-coding': 'kimi',
  'kimi-coding-cn': 'kimi',
  moonshot: 'kimi',
  moonshotai: 'kimi',
  // Z.AI / Zhipu GLM
  zai: 'zai',
  'z-ai': 'zai',
  'zai-org': 'zai',
  zhipu: 'zhipu',
  zhipuai: 'zhipu',
  bigmodel: 'zhipu',
  glm: 'zai',
  // MiniMax
  minimax: 'minimax',
  'minimax-cn': 'minimax',
  'minimax-oauth': 'minimax',
  // Meta / Mistral / Inference clouds / Local runners
  meta: 'meta',
  'meta-ai': 'meta',
  'meta-llama': 'meta',
  mistral: 'mistral',
  mistralai: 'mistral',
  groq: 'groq',
  fireworks: 'fireworks',
  'fireworks-ai': 'fireworks',
  fireworks_ai: 'fireworks',
  together: 'together',
  'together-ai': 'together',
  togetherai: 'together',
  cerebras: 'cerebras',
  deepinfra: 'deepinfra',
  nebius: 'nebius',
  'nebius-token-factory': 'nebius',
  novita: 'novita',
  novitaai: 'novita',
  nvidia: 'nvidia',
  'nvidia-nim': 'nvidia',
  nim: 'nvidia',
  ollama: 'ollama',
  'ollama-cloud': 'ollama',
  lmstudio: 'lmstudio',
  'lm-studio': 'lmstudio',
  vllm: 'vllm',
  gmi: 'gmicloud',
  gmicloud: 'gmicloud',
  'gmi-cloud': 'gmicloud',
  chutes: 'chutes',
  sambanova: 'sambanova',
  hyperbolic: 'hyperbolic',
  featherless: 'featherless',
  lambda: 'lambda',
  lambdalabs: 'lambda',
  baseten: 'baseten',
  replicate: 'replicate',
  siliconflow: 'siliconcloud',
  siliconcloud: 'siliconcloud',
  parasail: 'parasail',
  akash: 'akash',
  aihubmix: 'aihubmix',
  zenmux: 'zenmux',
  volcengine: 'volcengine',
  ark: 'volcengine',
  bytedance: 'bytedance',
  'bytedance-seed': 'doubao',
  doubao: 'doubao',
  modelscope: 'modelscope',
  // Model labs & regional providers
  stepfun: 'stepfun',
  tencent: 'tencent',
  'tencent-tokenhub': 'tencent',
  'tencent-tokenplan': 'tencent',
  hunyuan: 'hunyuan',
  xiaomi: 'xiaomi',
  xiaomimimo: 'xiaomi',
  upstage: 'upstage',
  arcee: 'arcee',
  'arcee-ai': 'arcee',
  cohere: 'cohere',
  perplexity: 'perplexity',
  pplx: 'perplexity',
  ai21: 'ai21',
  ibm: 'ibm',
  'ibm-granite': 'ibm',
  watsonx: 'ibm',
  microsoft: 'microsoft',
  '01-ai': 'yi',
  yi: 'yi',
  baichuan: 'baichuan',
  'baichuan-inc': 'baichuan',
  internlm: 'internlm',
  baidu: 'baidu',
  sensenova: 'sensenova',
  spark: 'spark',
  iflytek: 'spark',
  reka: 'reka',
  rekaai: 'reka',
  inflection: 'inflection',
  liquid: 'liquid',
  snowflake: 'snowflake',
  databricks: 'dbrx',
  dbrx: 'dbrx',
  apple: 'apple',
  tii: 'tii',
  tiiuae: 'tii',
  bfl: 'bfl',
  'black-forest-labs': 'bfl',
  stability: 'stability',
  stabilityai: 'stability',
  inception: 'inception',
  huawei: 'huawei',
  exa: 'exa',
}

/** Org/vendor segment prefixes found in slashed or dotted model IDs (OpenRouter, Bedrock, Vertex, HF). */
const ORG_MAP: Record<string, BrandId> = {
  ...PROVIDER_MAP,
  anthropic: 'claude',
  'x-ai': 'grok',
  xai: 'grok',
  'z-ai': 'zai',
  'zai-org': 'zai',
  zhipuai: 'zhipu',
  zhipu: 'zhipu',
  moonshotai: 'kimi',
  moonshot: 'kimi',
  'meta-llama': 'meta',
  mistralai: 'mistral',
  nousresearch: 'nous',
  'bytedance-seed': 'doubao',
  'arcee-ai': 'arcee',
  'ibm-granite': 'ibm',
  '01-ai': 'yi',
  'baichuan-inc': 'baichuan',
  'black-forest-labs': 'bfl',
  stabilityai: 'stability',
  tiiuae: 'tii',
  rekaai: 'reka',
  'cohere-for-ai': 'cohere',
  cohereforai: 'cohere',
  coherelabs: 'cohere',
  'google-deepmind': 'google',
  'deepseek-ai': 'deepseek',
  'minimaxai': 'minimax',
  'stepfun-ai': 'stepfun',
  'tencent-hunyuan': 'hunyuan',
  'xiaomimimo': 'xiaomi',
  'liquidai': 'liquid',
  'inceptionlabs': 'inception',
  'perplexity-ai': 'perplexity',
  'mistral-community': 'mistral',
}

/** Wrapper/aggregator org prefixes that host other makers' models (checked only after model-family match). */
const AGGREGATOR_ORGS = new Set([
  'openrouter',
  'opencode',
  'kilo',
  'kilocode',
  'antigravity',
  'copilot',
  'github',
  'bedrock',
  'vertex',
  'vertex_ai',
  'vertexai',
  'azure',
  'azureai',
  'vercel',
  'cloudflare',
  'huggingface',
  'hf',
  'fireworks',
  'fireworks_ai',
  'together',
  'groq',
  'deepinfra',
  'cerebras',
  'nebius',
  'novita',
  'chutes',
  'sambanova',
  'hyperbolic',
  'featherless',
  'lambda',
  'baseten',
  'replicate',
  'siliconflow',
  'siliconcloud',
  'parasail',
  'akash',
  'aihubmix',
  'zenmux',
  'volcengine',
  'modelscope',
  'ollama',
  'lmstudio',
  'vllm',
  'alibaba',
  'dashscope',
  'tencent',
  'gmi',
  'gmicloud',
  'commandcode',
])

/**
 * Ordered model-family matchers run against the normalized leaf model name (and full normalized model ID).
 * Order matters for composite / fine-tuned / distilled names:
 *  - nemotron before llama (nvidia/llama-3.1-nemotron -> nvidia)
 *  - hermes / deephermes before llama / mistral (nousresearch/hermes-3-llama -> nous)
 *  - deepseek before llama / qwen (deepseek-r1-distill-llama -> deepseek)
 *  - sonar / r1-1776 before llama (perplexity/llama-3.1-sonar -> perplexity)
 *  - gemma before google / gemini
 */
const MODEL_RULES: [RegExp, BrandId][] = [
  // High-specificity model families & distills first
  [/(?:^|[^a-z0-9])claude(?:[^a-z0-9]|$)/, 'claude'],
  [/(?:^|[^a-z0-9])deepseek(?:[^a-z0-9]|$)/, 'deepseek'],
  [/(?:^|[^a-z0-9])nemotron(?:[^a-z0-9]|$)/, 'nvidia'],
  [/(?:^|[^a-z0-9])(?:deep)?hermes(?:[-_\s.]?\d|[-_]|$)/, 'nous'],
  [/(?:^|[^a-z0-9])(?:sonar|r1-1776)(?:[^a-z0-9]|$)/, 'perplexity'],
  // OpenAI: gpt-*, chatgpt-*, o1/o3/o4(-mini/-pro/-high/-preview), codex-*, davinci/whisper/dall-e/sora
  [/(?:^|[^a-z0-9])(?:gpt|chatgpt|codex)(?:[-_.]?\d|[-_.]?(?:oss|image|audio|realtime|mini|nano|pro|turbo)|$)/, 'openai'],
  [/(?:^|[^a-z0-9])o[134](?:[-_](?:mini|pro|preview|high|low|medium|deep-research)|$)/, 'openai'],
  // Google Gemini & Gemma
  [/(?:^|[^a-z0-9])(?:code|shield|pali|med)?gemma(?:[-_.]?\d|[^a-z0-9]|$)/, 'gemma'],
  [/(?:^|[^a-z0-9])gemini(?:[-_.]?\d|[^a-z0-9]|$)/, 'gemini'],
  [/(?:^|[^a-z0-9])(?:palm|learnlm|imagen|veo)(?:[-_.]?\d|[^a-z0-9]|$)/, 'google'],
  // xAI Grok
  [/(?:^|[^a-z0-9])grok(?:[-_.]?\d|[^a-z0-9]|$)/, 'grok'],
  // Alibaba Qwen / QwQ / QVQ
  [/(?:^|[^a-z0-9])(?:qwen|qwq|qvq)(?:[-_.]?\d|[^a-z0-9]|$)/, 'qwen'],
  // Moonshot Kimi
  [/(?:^|[^a-z0-9])(?:kimi|moonshot)(?:[-_.]?k?\d|[^a-z0-9]|$)/, 'kimi'],
  // Z.AI / Zhipu GLM
  [/(?:^|[^a-z0-9])(?:chat)?glm(?:[-_.]?\d|[^a-z0-9]|$)/, 'zai'],
  [/(?:^|[^a-z0-9])codegeex(?:[-_.]?\d|[^a-z0-9]|$)/, 'zai'],
  // MiniMax
  [/(?:^|[^a-z0-9])(?:minimax|abab\d)(?:[^a-z0-9]|$)/, 'minimax'],
  // Mistral family
  [/(?:^|[^a-z0-9])(?:mistral|mixtral|codestral|pixtral|ministral|devstral|magistral|voxtral|mathstral)(?:[-_.]?\d|[^a-z0-9]|$)/, 'mistral'],
  // Meta Llama (after nemotron/hermes/deepseek/sonar)
  [/(?:^|[^a-z0-9])(?:code)?llama(?:[-_.]?v?\d|[^a-z0-9]|$)/, 'meta'],
  // Cohere Command & Aya
  [/(?:^|[^a-z0-9])aya(?:[-_](?:expanse|vision|23)|$)/, 'aya'],
  [/(?:^|[^a-z0-9])(?:c4ai-)?command(?:[-_](?:a|r|light|nightly)|$)/, 'cohere'],
  // Microsoft Phi / MAI
  [/(?:^|[^a-z0-9])phi[-_.]?[1-5](?:[^a-z0-9]|$)/, 'microsoft'],
  [/(?:^|[^a-z0-9])mai[-_](?:ds|1|2)(?:[^a-z0-9]|$)/, 'microsoft'],
  // AWS Nova / Titan
  [/(?:^|[^a-z0-9])(?:amazon\.)?(?:nova|titan)[-_](?:pro|lite|micro|premier|sonic|reel|canvas|text|embed|2)/, 'aws'],
  // ByteDance Doubao / Seed / UI-TARS
  [/(?:^|[^a-z0-9])(?:doubao|ui-tars)(?:[^a-z0-9]|$)/, 'doubao'],
  [/(?:^|[^a-z0-9])seed[-_](?:1|2|oss|coder|thinking|pro)(?:[^a-z0-9]|$)/, 'doubao'],
  // StepFun
  [/(?:^|[^a-z0-9])step[-_.]?[1-9](?:[^a-z0-9]|$)/, 'stepfun'],
  // Xiaomi MiMo
  [/(?:^|[^a-z0-9])mimo[-_.]?(?:v?\d|vl|audio|pro|flash)/, 'xiaomi'],
  // Tencent Hunyuan
  [/(?:^|[^a-z0-9])hunyuan(?:[^a-z0-9]|$)/, 'hunyuan'],
  // Upstage Solar
  [/(?:^|[^a-z0-9])solar[-_](?:pro|mini|1|2|3)/, 'upstage'],
  // Arcee
  [/(?:^|[^a-z0-9])(?:arcee|trinity[-_](?:mini|large|nano)|virtuoso|maestro)(?:[^a-z0-9]|$)/, 'arcee'],
  // AI21 Jamba
  [/(?:^|[^a-z0-9])jamba(?:[^a-z0-9]|$)/, 'ai21'],
  // IBM Granite
  [/(?:^|[^a-z0-9])granite(?:[-_.]?\d|[^a-z0-9]|$)/, 'ibm'],
  // 01.AI Yi
  [/(?:^|[^a-z0-9])yi[-_](?:large|medium|lightning|vision|coder|1\.5|34b|9b|6b)/, 'yi'],
  // Baichuan
  [/(?:^|[^a-z0-9])baichuan(?:[-_.]?\d|[^a-z0-9]|$)/, 'baichuan'],
  // InternLM
  [/(?:^|[^a-z0-9])intern(?:lm|vl)(?:[-_.]?\d|[^a-z0-9]|$)/, 'internlm'],
  // Baidu ERNIE
  [/(?:^|[^a-z0-9])ernie(?:[-_.]?\d|[^a-z0-9]|$)/, 'baidu'],
  // SenseNova / Spark / Reka / Inflection / Liquid / Snowflake / DBRX / Falcon / Flux / SD / Mercury / PanGu
  [/(?:^|[^a-z0-9])sensenova(?:[^a-z0-9]|$)/, 'sensenova'],
  [/(?:^|[^a-z0-9])spark[-_](?:max|pro|lite|ultra|4|x1)/, 'spark'],
  [/(?:^|[^a-z0-9])reka(?:[-_](?:core|flash|edge|3)|$)/, 'reka'],
  [/(?:^|[^a-z0-9])inflection[-_.]?\d/, 'inflection'],
  [/(?:^|[^a-z0-9])lfm[-_.]?\d/, 'liquid'],
  [/(?:^|[^a-z0-9])snowflake[-_]arctic/, 'snowflake'],
  [/(?:^|[^a-z0-9])dbrx(?:[^a-z0-9]|$)/, 'dbrx'],
  [/(?:^|[^a-z0-9])falcon[-_.]?\d/, 'tii'],
  [/(?:^|[^a-z0-9])flux[-_.]?[12]/, 'bfl'],
  [/(?:^|[^a-z0-9])(?:stable-diffusion|sd3|sdxl)(?:[^a-z0-9]|$)/, 'stability'],
  [/(?:^|[^a-z0-9])mercury[-_](?:coder|2|small|mini)/, 'inception'],
  [/(?:^|[^a-z0-9])pangu(?:[-_.]?\d|[^a-z0-9]|$)/, 'huawei'],
  [/(?:^|[^a-z0-9])exa[-_](?:pro|research|fast)/, 'exa'],
]

/** Keyword matchers against a human display name (for custom endpoints like "My Ollama" or "Work OpenAI"). */
const DISPLAY_NAME_RULES: [RegExp, BrandId][] = [
  [/\bclaude\b|\banthropic\b/, 'claude'],
  [/\bchatgpt\b|\bcodex\b|\bopenai\b/, 'openai'],
  [/\bdeepseek\b/, 'deepseek'],
  [/\bantigravity\b/, 'antigravity'],
  [/\bvertex\b/, 'vertexai'],
  [/\bgemini\b|\bgoogle ai\b/, 'gemini'],
  [/\bgoogle\b/, 'google'],
  [/\bgrok\b/, 'grok'],
  [/\bxai\b|\bx\.ai\b/, 'xai'],
  [/\bopenrouter\b/, 'openrouter'],
  [/\bcopilot\b/, 'githubcopilot'],
  [/\bgithub\b/, 'github'],
  [/\bnous\b/, 'nous'],
  [/\bqwen\b/, 'qwen'],
  [/\balibaba\b|\bdashscope\b/, 'alibaba'],
  [/\bkimi\b|\bmoonshot\b/, 'kimi'],
  [/\bz\.ai\b|\bzai\b|\bglm\b/, 'zai'],
  [/\bzhipu\b/, 'zhipu'],
  [/\bminimax\b/, 'minimax'],
  [/\bmistral\b/, 'mistral'],
  [/\bmeta\b|\bllama\b/, 'meta'],
  [/\bgroq\b/, 'groq'],
  [/\bfireworks\b/, 'fireworks'],
  [/\btogether\b/, 'together'],
  [/\bcerebras\b/, 'cerebras'],
  [/\bdeepinfra\b/, 'deepinfra'],
  [/\bnebius\b/, 'nebius'],
  [/\bnovita\b/, 'novita'],
  [/\bnvidia\b/, 'nvidia'],
  [/\bbedrock\b/, 'bedrock'],
  [/\baws\b|\bamazon\b/, 'aws'],
  [/\bazure\b/, 'azureai'],
  [/\bvercel\b|\bai gateway\b/, 'vercel'],
  [/\bcloudflare\b/, 'cloudflare'],
  [/\bhugging\s*face\b/, 'huggingface'],
  [/\bollama\b/, 'ollama'],
  [/\blm\s*studio\b/, 'lmstudio'],
  [/\bvllm\b/, 'vllm'],
  [/\bkilo\b/, 'kilocode'],
  [/\bopencode\b/, 'opencode'],
  [/\bcommandcode\b/, 'commandcode'],
  [/\bgmi\b/, 'gmicloud'],
  [/\bchutes\b/, 'chutes'],
  [/\bsambanova\b/, 'sambanova'],
  [/\bhyperbolic\b/, 'hyperbolic'],
  [/\bstepfun\b/, 'stepfun'],
  [/\btencent\b|\bhunyuan\b/, 'tencent'],
  [/\bxiaomi\b|\bmimo\b/, 'xiaomi'],
  [/\bupstage\b|\bsolar\b/, 'upstage'],
  [/\barcee\b/, 'arcee'],
  [/\bcohere\b/, 'cohere'],
  [/\bperplexity\b/, 'perplexity'],
  [/\bai21\b/, 'ai21'],
  [/\bvolcengine\b|\bdoubao\b|\bbytedance\b/, 'volcengine'],
  [/\bmodelscope\b/, 'modelscope'],
  [/\bsiliconflow\b|\bsiliconcloud\b/, 'siliconcloud'],
  [/\baihubmix\b/, 'aihubmix'],
  [/\bzenmux\b/, 'zenmux'],
  [/\bhuawei\b/, 'huawei'],
]

function normalizeSlug(raw?: string | null): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^custom:/, '')
    .replace(/^provider:/, '')
}

/** Resolve a provider/subscription slug (and optional display name) to its official brand SVG id. */
export function resolveProviderBrand(provider?: string | null, providerName?: string | null): BrandId | null {
  const slug = normalizeSlug(provider)
  if (slug) {
    if (slug in PROVIDER_MAP) return PROVIDER_MAP[slug]
    // Try prefix before first dash/underscore/slash (e.g. "antigravity-pro", "openai-work", "ollama-home").
    const first = slug.split(/[-_/:.\s]+/)[0]
    if (first && first in PROVIDER_MAP) return PROVIDER_MAP[first]
    // Try keyword scan across the whole slug (e.g. "work-openrouter-eu").
    for (const [re, id] of DISPLAY_NAME_RULES) {
      if (re.test(slug.replace(/[-_]/g, ' '))) return id
    }
  }
  const label = (providerName || '').trim().toLowerCase()
  if (label) {
    for (const [re, id] of DISPLAY_NAME_RULES) {
      if (re.test(label)) return id
    }
  }
  return null
}

/**
 * Resolve the best authentic SVG brand mark for a model row.
 *
 * For mixed-provider subscriptions and routers (OpenRouter, Copilot, Antigravity, Bedrock,
 * Vertex, Nous Portal, Alibaba/Tencent plans, Kilo Code, OpenCode, Ollama, custom servers),
 * the model maker is inferred from the model ID first (e.g. `anthropic/claude-sonnet-4.6`
 * -> Claude, `openai/gpt-5.4` -> OpenAI, `deepseek/deepseek-r1` -> DeepSeek), falling back
 * to the provider/subscription mark when the model name does not identify a known family.
 */
export function resolveModelBrand(
  model?: string | null,
  provider?: string | null,
  providerName?: string | null
): BrandId | null {
  const raw = (model || '').trim().toLowerCase()
  if (raw) {
    // Strip OpenRouter/Ollama routing tags (`:free`, `:exacto`, `:32b`, `:latest`, `@20250514`).
    const clean = raw.replace(/:[^/]+$/, '').replace(/@[^/]+$/, '')
    const parts = clean.split('/').filter(Boolean)
    const leaf = parts[parts.length - 1] || clean

    // 1. Leaf model name match first (handles Fireworks/Vertex/Bedrock/GGUF/distill paths cleanly).
    for (const [re, id] of MODEL_RULES) {
      if (re.test(leaf)) return id
    }

    // 2. Non-aggregator org segment match (e.g. `anthropic/...`, `openai/...`, `publishers/anthropic/models/...`).
    // Check from innermost org outward so `openrouter/anthropic/custom` picks `claude`, not `openrouter`.
    for (let i = parts.length - 2; i >= 0; i--) {
      const seg = parts[i]
      if (seg === 'models' || seg === 'publishers' || seg === 'accounts') continue
      if (!AGGREGATOR_ORGS.has(seg) && seg in ORG_MAP) return ORG_MAP[seg]
    }

    // 3. Bedrock dotted vendor prefix: `[us|eu|apac|global].vendor.model` or `vendor.model`.
    const dotParts = leaf.split('.')
    if (dotParts.length >= 2) {
      const start = /^(?:us|eu|apac|global|ap|ca|sa|me|af)$/.test(dotParts[0]) ? 1 : 0
      const vendor = dotParts[start]
      if (vendor && !AGGREGATOR_ORGS.has(vendor) && vendor in ORG_MAP) return ORG_MAP[vendor]
    }

    // 4. Full path fallback against model rules (catches cases like `google/palm-2` or `meta-llama/...`).
    if (parts.length > 1) {
      for (const [re, id] of MODEL_RULES) {
        if (re.test(clean)) return id
      }
    }

    // 5. Aggregator-owned virtual models (e.g. `openrouter/auto`, `opencode/big-pickle`, `kilo/auto`).
    for (let i = parts.length - 2; i >= 0; i--) {
      const seg = parts[i]
      if (seg in ORG_MAP) return ORG_MAP[seg]
    }
  }

  // 6. Fallback to the provider/subscription logo.
  return resolveProviderBrand(provider, providerName)
}

/**
 * Prepare the inner SVG markup and outer attributes for a bundled brand mark.
 * When the SVG defines internal IDs (`u: 1`, e.g. linearGradient/mask), pass a per-instance
 * `uid` so multiple copies in the same DOM never collide.
 */
export function brandSvgMarkup(
  id: BrandId,
  uid = '',
  map: BrandSvgMap | null = logosMap
): { html: string; viewBox: string; currentColor: boolean; evenOdd: boolean } | null {
  const entry: BrandSvg | undefined = map?.[id]
  if (!entry) return null
  let html = entry.d
  if (entry.u && uid) {
    const safe = uid.replace(/[^a-zA-Z0-9_-]/g, '')
    html = html.replace(/__ID(\d+)__/g, (_, n: string) => `bl-${id}-${safe}-${n}`)
  }
  return {
    html,
    viewBox: entry.vb || '0 0 24 24',
    currentColor: Boolean(entry.cc),
    evenOdd: Boolean(entry.eo),
  }
}
