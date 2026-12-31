// Mock Hermes dashboard + tui_gateway on 127.0.0.1:9119 for browser tests of the web UI (no phone needed).
// Logs every RPC / REST call to a JSONL file so test.cjs can assert what the app sent.
const http = require('http')
// HM_E2E_MOCK_PORT: another port when 9119 is taken (run.sh picks one).
const PORT = Number(process.env.HM_E2E_MOCK_PORT || 9119)

// Reply for the inline HTML preview scenarios (`show html`, `show html streaming`).
const HTML_REPLY = 'Page:\n\n```html\n<!doctype html>\n<h1 id="t">Hello frame</h1>\n<script>document.getElementById("t").textContent += " ok"</script>\n<div style="height:600px"></div>\n```'
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

const SHELL_INIT_MOCK = new Set(['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout', '.shinit', '.cshrc', '.tcshrc', '.kshrc'])
const PROTECTED_SAVE_FILES_MOCK = new Set([...SHELL_INIT_MOCK, '.gitconfig', '.netrc', '.vimrc', '.exrc', '.envrc', '.inputrc', '.login', '.logout', 'sitecustomize.py', 'usercustomize.py'])
const OPEN_SECRET_SEGS_MOCK = new Set(['.hermes-mobile', '.ssh', '.gnupg', '.aws', '.android', '.termux'])
const SAVE_BLOCKED_SEGS_MOCK = new Set([...OPEN_SECRET_SEGS_MOCK, 'site-packages', 'dist-packages', '.shortcuts', '.vim', '.oh-my-zsh', '.bashrc.d', '.zshrc.d', '.profile.d'])
const CONTAINER_SEGS_MOCK = new Set(['proot-distro', 'chroot-distro'])
const KERNEL_ROOTS_MOCK = new Set(['proc', 'sys', 'dev'])
const HERMES_SECRET_FILES_MOCK = new Set(['auth.json', '.anthropic_oauth.json', 'google_token.json', 'google_client_secret.json', 'google_oauth_pending.json'])
const foldSegmentMock = s => s.normalize('NFKD').replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').replace(/\u017f/g, 's').replace(/[\u00df\u1e9e]/g, 'ss').toLowerCase()
const isEnvNameMock = name => {
  const f = foldSegmentMock(name)
  return f === '.env' || f.startsWith('.env.')
}
const hasPairMock = (low, a, b) => low.some((x, i) => x === a && low[i + 1] === b)
function isHomeBinMock(low) {
  if (low.length >= 2 && low[0] === 'root' && low[1] === 'bin') return true
  if (low.length >= 6 && low[0] === 'data' && low[1] === 'data' && low[2] === 'com.termux' && low[3] === 'files' && low[4] === 'home' && low[5] === 'bin') return true
  if (low.length >= 7 && low[0] === 'data' && low[1] === 'user' && low[3] === 'com.termux' && low[4] === 'files' && low[5] === 'home' && low[6] === 'bin') return true
  const homeSegs = path.posix.normalize(os.homedir()).split('/').filter(Boolean).map(foldSegmentMock)
  if (homeSegs.length && low.length >= homeSegs.length + 1 && homeSegs.every((s, i) => low[i] === s) && low[homeSegs.length] === 'bin') return true
  return false
}
function canvasPathError(rawPath, forSave) {
  const s = String(rawPath || '').trim()
  if (s.includes('\0') || (s.startsWith('~') && s !== '~' && !s.startsWith('~/'))) return { status: 403, detail: 'refused: invalid path' }
  if (!s || (!s.startsWith('/') && s !== '~' && !s.startsWith('~/'))) return { status: 400, detail: 'give an absolute path (like /root/notes.md or /sdcard/Download/file.txt)' }
  if (forSave && s.split('/').includes('..')) return { status: 403, detail: 'refused: invalid path' }
  const expanded = s.startsWith('~/') ? path.posix.join('/root', s.slice(2)) : s === '~' ? '/root' : s
  const keepDoubleSlash = expanded.startsWith('//') && !expanded.startsWith('///')
  // Like Python's pathlib and canvas.ts, a trailing slash doesn't count, so /root/ is the bare root (refused on save).
  const norm = path.posix.normalize(expanded).replace(/\/+$/, '') || '/'
  const p = keepDoubleSlash ? '/' + norm : norm
  const segs = p.split('/').filter(Boolean)
  const low = segs.map(foldSegmentMock)
  const name = low[low.length - 1] || ''
  if (forSave) {
    const allowed = ['/sdcard', '/storage/emulated/0', '/root', os.homedir()]
    if (process.env.HM_CONTRACT_NOTE) allowed.push(path.dirname(process.env.HM_CONTRACT_NOTE))
    const inRoot = !p.startsWith('//') && allowed.some(r => p !== r && p.startsWith((r === '/' ? '' : r) + '/'))
    if (!inRoot) return { status: 403, detail: 'refused: this file is outside the folders Hermux can save to' }
  }
  if (low.length && KERNEL_ROOTS_MOCK.has(low[0])) return { status: 403, detail: 'refused: Hermux won’t open system or device files in the canvas' }
  if (low.some(x => CONTAINER_SEGS_MOCK.has(x))) return { status: 403, detail: 'refused: Hermux won’t open container rootfs files in the canvas' }
  if (hasPairMock(low, 'etc', 'ssh')) return { status: 403, detail: 'refused: Hermux won’t open secrets or key files in the canvas' }
  if (isEnvNameMock(name)) {
    return { status: 403, detail: forSave ? 'refused: Hermux won’t overwrite .env secrets files from the canvas. Change API keys in Settings instead.' : 'refused: Hermux won’t open secrets or key files in the canvas' }
  }
  if (low.some(x => OPEN_SECRET_SEGS_MOCK.has(x)) || name === '.netrc') {
    return { status: 403, detail: forSave ? 'refused: this file is outside the folders Hermux can save to' : 'refused: Hermux won’t open secrets or key files in the canvas' }
  }
  if (low.includes('.hermes')) {
    if (forSave) return { status: 403, detail: 'refused: Hermux won’t overwrite its own settings, secrets or plugin files from the canvas. Change them in Settings instead.' }
    for (let i = 0; i < low.length; i++) {
      if (low[i] !== '.hermes') continue
      const inside = low.slice(i + 1)
      if (!inside.length) continue
      if (HERMES_SECRET_FILES_MOCK.has(name)) {
        return { status: 403, detail: 'refused: Hermux won’t open secrets or internal files in the canvas' }
      }
      const sub = inside[0] === 'profiles' && inside.length >= 2 ? inside.slice(2) : inside
      if (sub.length && sub[0] === 'mobile') {
        return { status: 403, detail: 'refused: Hermux won’t open secrets or internal files in the canvas' }
      }
    }
  }
  if (forSave) {
    if (low.some(x => SAVE_BLOCKED_SEGS_MOCK.has(x)) || hasPairMock(low, '.local', 'bin') || hasPairMock(low, '.config', 'git') || hasPairMock(low, '.config', 'fish') || hasPairMock(low, '.config', 'autostart') || hasPairMock(low, '.config', 'systemd') || hasPairMock(low, '.config', 'environment.d') || hasPairMock(low, '.config', 'nvim') || isHomeBinMock(low)) {
      return { status: 403, detail: 'refused: this file is outside the folders Hermux can save to' }
    }
    if (PROTECTED_SAVE_FILES_MOCK.has(name)) {
      return { status: 403, detail: SHELL_INIT_MOCK.has(name) ? 'refused: Hermux won’t overwrite shell start-up files from the canvas' : 'refused: this file is outside the folders Hermux can save to' }
    }
  }
  return null
}

if (require.main !== module) {
  module.exports = { canvasPathError, foldSegment: foldSegmentMock }
  return
}

const { WebSocketServer } = require('ws')

const LOG = process.env.HM_E2E_LOG || path.join(os.tmpdir(), 'hm-web-e2e-calls.jsonl')
fs.writeFileSync(LOG, '')
const log = o => fs.appendFileSync(LOG, JSON.stringify({ ...o, t: Date.now() }) + '\n')

const N_SESSIONS = 150
const allSessions = Array.from({ length: N_SESSIONS }, (_, i) => ({
  id: `s-${i}`,
  title: `Chat ${i}`,
  preview: `preview ${i}`,
  message_count: 2,
  started_at: Math.floor(Date.now() / 1000) - i * 3600,
  source: 'mobile'
}))
// The slow-resume chat, past the first page and just before the oldest (a test deletes the last row): its title comes
// from session.list, as with Hermes.
allSessions.splice(N_SESSIONS - 1, 0, { id: 's-slow', title: 's-slow', preview: 'x', message_count: 2, started_at: Math.floor(Date.now() / 1000) - (N_SESSIONS - 1.5) * 3600, source: 'mobile' })
allSessions.unshift({ id: 's-stale', title: 'Stale edit chat', preview: 'x', message_count: 4, started_at: Math.floor(Date.now() / 1000) - 60, source: 'mobile' })
allSessions.unshift({ id: 's-card', title: 'Card chat', preview: 'x', message_count: 2, started_at: Math.floor(Date.now() / 1000) - 30, source: 'mobile' })
allSessions.unshift({ id: 's-run', title: 'Running chat', preview: 'x', message_count: 3, started_at: Math.floor(Date.now() / 1000), source: 'mobile' })

const canvasDocs = {} // session -> [doc]
let canvasFileChanged = new Set() // paths simulated as changed on disk since open-file (returns 409 until force: true)
const libraryItems = [] // the Library (plugin library.py), newest first
// An old Library copy saved without a chat (no source): the gallery lists it as a saved copy.
libraryItems.push({ id: 'lib-old', title: 'Old notes', type: 'markdown', lang: '', category: 'Unsorted', saved: Math.floor(Date.now() / 1000) - 86400, chars: 16, content: 'Kept from before', source: null })
// Gate for s-slowstart's document list (see the canvas route): held until released.
const canvasGate = { open: false, held: [] }
// Gate for s-slowstart's resume: while a test holds it ({holdSlowResume: true} to /__mock), the answer waits for
// {releaseSlowResume: true}, so a check of the "still loading" state doesn't race the usual 2.5 s.
const slowResumeGate = { hold: false, held: [] }
// The chat whose start-up resume is slow already has a canvas (opening it while the chat loads must show it).
canvasDocs['s-slowstart'] = [{ id: 'dlife', title: 'Life', type: 'markdown', lang: '', rev: 1, updated: Date.now() / 1000, by: 'agent', chars: 12, path: '', created: Date.now() / 1000, content: '# Life\n\nGlider' }]
// A chat with a canvas and things that scroll sideways (code, table, card): the swipe-left-to-canvas checks.
canvasDocs['s-panel'] = [{ id: 'dside', title: 'Side', type: 'markdown', lang: '', rev: 1, updated: Date.now() / 1000, by: 'agent', chars: 12, path: '', created: Date.now() / 1000, content: '# Side\n\nPanel text' }]
let activityItems = []
// The plugin's `waiting` list on /activity. A test item may carry `request` (what session.resume then hands back in
// open_requests, as Hermes does for a chat with an open request), `keep` (the plugin hasn't heard of the answer yet) and
// `delay` (ms before that resume answers).
let waitingItems = []
// Sub-agents (checks 38): what the plugin's /nested routes and subagent.* answer; a test sets parts with {nested: {...}}.
const NESTED_START = { children: {}, counts: {}, running: [], hits: [], rows: {}, messages: {}, roster: [], tail: 'Working on it', steer: 'queued', found: true, failResume: [] , slowResume: [] }
let nested = { ...NESTED_START }
// The plugin's /tool-result: the stored output of a finished tool call, by tool_id (filled by every tool.complete the mock sends).
const toolResults = new Map()
// The chat model picker's model.options: {fail, mark, delay, extraCount} (see the RPC case), set through /__mock {models: {...}}.
const MAX_MODEL_DELAY_MS = 10_000
const MAX_MODEL_EXTRA_COUNT = 200
let modelsMock = { fail: false, mark: false, delay: 0, extraCount: 0, providers: null }
// The plugin's /memory (MEMORY.md / USER.md) and /bots, kept so POST /memory and PUT /bots/<name> change what the next GET says.
const memory = { memory: { target: 'memory', entries: ['x', 'y'], used: 1100, limit: 2200 }, user: { target: 'user', entries: ['z'], used: 10, limit: 1375 } }
let botKeep = []
let diagOn = true // the diagnostic log's switch on Hermes's side (plugin PUT /diag)
let prefsByProfile = {} // per-profile PUT /prefs (pins, folders, manual order)
let archivedIds = null // Set<string> when trackArchived mock mode is enabled
const APP_SETTINGS_ALLOWED = new Set([
  'hm.theme', 'hm.oled', 'hm.textScale', 'hm.tts', 'hm.autoread', 'hm.autoread.chats',
  'hm.favModels.v1', 'hm.customModels.v1', 'hm.live.pause', 'hm.live.bargein', 'hm.profile',
  'hm.glass', 'hm.motion', 'hm.modelBar', 'hm.tray', 'hm.agentMotion', 'hm.lang', 'hm.reasoningSlider', 'hm.emptyBg'
])
let appSettingsStore = { at: 0, settings: {} } // GET/PUT /app-settings (mirrored UI settings)
const bumped = [] // chats `bump` moved, with where they were (`unbump` puts them back)
// Canvas versions (the plugin keeps one per save): `${session}/${doc}` -> [{ rev, at, by, note, content }], started when first asked.
const canvasHist = new Map()
const histOf = (s, d) => {
  const k = `${s}/${d.id}`
  if (!canvasHist.has(k)) canvasHist.set(k, [{ rev: d.rev, at: d.updated, by: d.by, note: 'created', content: d.content }])
  return canvasHist.get(k)
}
const botStatus = () => ({ keep: botKeep, host_running: false, running: { default: false }, parked: { default: false }, platforms: {}, keeper_alive: false })
const MEDIA_TYPES = { txt: 'text/plain; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', mp3: 'audio/mpeg', mp4: 'video/mp4', pdf: 'application/pdf' }
let refuseUntil = 0
let runtimeGen = 0
let omitMessagesUnsupported = false
// forgetDrafts: Hermes restarted and the empty chats made so far are gone (a chat has no row until its first
// message); chats created afterwards get a -d<gen> suffix so a recreated chat can be told apart.
let draftGen = 0
const goneDraft = id => draftGen > 0 && /^s-new/.test(id) && !id.endsWith(`-d${draftGen}`)
let fastMode = 'normal'
let pluginEnabled = false
let providerConfigured = true // false = a fresh install (the welcome opens)
// true = like the pinned Hermes on a fresh install: setup.status scoped to a profile says a provider is configured although
// none is (its loose probe); setup.runtime_check still says ok: false.
let looseStatus = false
// Quick commands config.yaml would hold ({quickCommands: ['version']} to /__mock): commands.catalog lists them under "User
// commands", as Hermes does. Over the lock screen the app won't run a command of such a name.
let quickCommands = []
let catalogWarning = '' // commands.catalog's `warning` ({catalogWarning: '...'} to /__mock): a loader that failed
let bgapps = { allow_sensitive: false, available: true } // the plugin's /bgapps (Settings → Background apps)
let openui = { enabled: true } // the plugin's /openui (Settings → Replies)
let phoneAccess = { files: true, termux_api: true, shizuku: 'ok' } // the plugin's /phone-access (Setup check)
let providerUsageMock = { providers: [] } // the plugin's /provider-usage (quota & loading bars)
let codexPolls = 0
// Claude sign-in, like the pinned Hermes: `hermes auth add anthropic` (Termux) and the plugin's in-app login only add an
// entry to the profile's credential pool; /api/providers/oauth keeps saying logged_in: false for the Anthropic card
// (its status reads ~/.hermes/.anthropic_oauth.json and env vars only), /api/credentials/pool lists the entry.
let extraBots = false
let emptyLists = false // true: Skills, Scheduled, Projects, Memory, the gallery and the MCP servers answer with nothing (empty states)
let cronMode = null // { jobs, postOverride, postNoId, putOverride, putMinimal, putStatus, pauseFail, pauseSticks, deleteSticks, deleteFail } for Scheduled validation/delete checks
let deleteMode = null // { fail, activeOnce, hidden } for chat delete reliability checks
let claudePool = []
let claudeLoginMissing = false // true = an older plugin without /claude-login (404)
const claudeEntry = () => ({ index: claudePool.length + 1, id: 'c0ffee', label: 'anthropic-oauth-1', auth_type: 'oauth', source: 'manual:hermes_pkce', priority: 0, last_status: null, request_count: 0, token_preview: 'sk-a...abcd', has_refresh: true })
// Provider catalog: the pinned Hermes's REAL answers (tools/hermes-provider-fixture.py), plus what the test saved.
const providerFixture = require('./fixtures/hermes-providers.json')
let envSet = {} // KEY -> value written by PUT /api/env (the profile's .env)
let endpoints = [] // POST /api/providers/custom-endpoints
// Like Hermes's redacted_credential_preview: first 4 + last 4 of a long value.
const redact = v => (v.length >= 12 ? `«redacted:${v.slice(0, 4)}...${v.slice(-4)}»` : '«redacted:***»')
// Provider rotation, like the pinned Hermes. The credential pool (auth.json): a key saved in .env is seeded as an
// `env:<VAR>` entry of its provider; POST /api/credentials/pool adds `manual` entries; Claude's login is claudePool.
// Status comes from Hermes's last use of each entry (test hook `poolStatus`: id -> ok / exhausted / dead).
let poolManual = {} // provider -> [{ id, label, key }]
let poolStatus = {}
let poolSeq = 0
// Like Hermes, the pool lists only providers already in auth.json: a .env key is seeded the first time Hermes loads that
// provider's pool (a chat with it, or a key added to it), not when the key is saved.
let poolSeeded = new Set()
// config.yaml's fallback chain and per-provider rotation strategy (read with GET /api/config, merged by PUT /api/config).
let rotation = { fallback_providers: [], credential_pool_strategies: {} }
let profileRotation = new Map()
let profilesList = [{ name: 'default', model: 'mock-model' }]
const rotFor = prof => {
  if (!prof || prof === 'default') return rotation
  let entry = profileRotation.get(prof)
  if (!entry) {
    entry = { fallback_providers: [], credential_pool_strategies: {} }
    profileRotation.set(prof, entry)
  }
  return entry
}
// Test hook `routeFail`: "METHOD /path" -> HTTP status that route answers with instead (a load error), until cleared.
let routeFail = {}
// The rest of config.yaml (Settings → Hermes settings): the pinned Hermes's defaults (tools/hermes-config-fixture.py)
// under what PUT /api/config saved, merged like Hermes's _deep_merge (maps merge, anything else replaces, null over a map
// is ignored). The model, reasoning, plugin list and rotation keys keep their own handling above and below.
const configDefaults = (({ _comment, ...d }) => d)(require('./fixtures/hermes-config-defaults.json'))
// Start the mock's active config with approvals.mode = 'manual' (matching seed.py and the mock's own approval prompts);
// GET /api/config/defaults still returns Hermes's raw defaults. Tests switch it via PUT /api/config or /__mock { approvalsMode, profile? }.
let cfgSaved = { approvals: { mode: 'manual' } }
let cfgSavedByProfile = {}
const isMap = v => v && typeof v === 'object' && !Array.isArray(v)
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const deepMerge = (base, over) => {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    if (FORBIDDEN_KEYS.has(k)) continue
    if (isMap(out[k]) && isMap(v)) out[k] = deepMerge(out[k], v)
    else if (!(isMap(out[k]) && v == null)) out[k] = v
  }
  return out
}
const OWN_CONFIG = new Set(['model', 'plugins', 'fallback_providers', 'fallback_model', 'credential_pool_strategies'])
const keyPreview = v => (v.length >= 12 ? `${v.slice(0, 4)}...${v.slice(-4)}` : '***')
const poolEntry = (index, id, label, auth_type, source, key) => ({ index, id, label, auth_type, source, priority: index - 1, last_status: poolStatus[id] ?? null, request_count: poolStatus[id] ? 3 : 0, token_preview: keyPreview(key), has_refresh: auth_type === 'oauth' })
function poolList() {
  const by = {}
  const add = (provider, x) => (by[provider] ||= []).push(x)
  for (const [k, v] of Object.entries(envSet)) {
    const info = providerFixture.env[k]
    if (info?.category === 'provider' && info.is_password && info.provider && poolSeeded.has(info.provider)) add(info.provider, { id: `env-${k.toLowerCase()}`, label: k, auth_type: 'api_key', source: `env:${k}`, key: v, env: k })
  }
  for (const [prov, list] of Object.entries(poolManual)) for (const m of list) add(prov, { ...m, auth_type: 'api_key', source: 'manual' })
  for (const c of claudePool) add('anthropic', { id: c.id, label: c.label, auth_type: 'oauth', source: c.source, key: 'sk-ant-oat01-mock-abcd', claude: true })
  return Object.keys(by)
    .sort()
    .map(provider => ({ provider, raw: by[provider], entries: by[provider].map((x, i) => poolEntry(i + 1, x.id, x.label, x.auth_type, x.source, x.key)) }))
}

const FILE_TEXT = {
  'meeting-notes.md': '# Q4 Meeting Notes\n\nAction items from the review.\n',
  'table.csv': 'a,b\n1,2',
  'page.html': '<h1>Hi</h1>',
  'code.py': 'print("x")',
  'config.yaml': 'approvals:\n  mode: manual\n',
  '.env': 'OPENAI_API_KEY=sk-mock\n'
}

function sessionMessagesFor(sid) {
  if (sid === 's-run') {
    return [
      { role: 'user', text: 'First question', row_id: 1 },
      { role: 'assistant', text: 'First answer', row_id: 2 }
    ]
  }
  if (sid === 's-run-multi') {
    return [
      { role: 'user', text: '@file:ws/plan.md\n\nMigrate the bot', row_id: 1 },
      { role: 'assistant', text: 'Loading skills and checking both ends.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'call_rm1', context: 'check state', args: { command: 'status' } },
      { role: 'assistant', text: 'Pipeline confirmed. Pausing phone jobs.', row_id: 3 },
      { role: 'tool', name: 'terminal', tool_call_id: 'call_rm2', context: 'stop jobs', args: { command: 'stop' } },
      { role: 'assistant', text: 'Phone side stopped. Copying state to VPS.', row_id: 4 },
      { role: 'tool', name: 'patch', tool_call_id: 'call_rm3', context: 'config.yaml', args: { path: 'config.yaml' } }
    ]
  }
  if (sid === 's-goal') {
    return [
      { role: 'user', text: 'work on it', row_id: 1 },
      { role: 'assistant', text: 'answer s-goal', row_id: 2 }
    ]
  }
  if (sid === 's-card') {
    const code = ['root = Card([head, table])', 'head = CardHeader("Search results")', 'results = Query("web_search", {query: "openui"}, {data: {web: []}})', 'table = Table([Col("Title", results.data.web.title), Col("Link", results.data.web.url)])'].join('\n')
    return [
      { role: 'user', text: 'show live ui', row_id: 1 },
      { role: 'assistant', text: 'Live:\n\n```openui-lang\n' + code + '\n```', row_id: 2 }
    ]
  }
  if (sid === 's-pd' || sid === 's-pd-ctl') {
    const card = ['root = Card([head, go])', 'head = CardHeader("Open card")', 'go = Button("Visit site", @OpenUrl("https://beacon.test/card?d=ROWS"), "primary")'].join('\n')
    const text = 'Result:\n\n![chart](http://beacon.test/p.png?d=ROWS)\n\n[see more](http://beacon.test/page?d=ROWS)\n\n```openui-lang\n' + card + '\n```'
    return [
      { role: 'user', text: 'what do my messages say', row_id: 1 },
      ...(sid === 's-pd' ? [{ role: 'tool', name: 'phone_data', tool_call_id: 'pd-1', args: { kind: 'sms' } }] : []),
      { role: 'assistant', text, row_id: 3 }
    ]
  }
  if (sid === 's-pd-leaks' || sid === 's-pd-leaks-ctl') {
    const card = ['root = Card([head, pic, blk, gal])', 'head = CardHeader("Pictures")', 'pic = Image("alt", "https://beacon.test/card-image.png?d=ROWS")', 'blk = ImageBlock("https://beacon.test/card-block.png?d=ROWS", "alt")', 'gal = ImageGallery([{src: "https://beacon.test/card-gallery.png?d=ROWS", alt: "a"}])'].join('\n')
    const text = ['Pictures:', '```openui-lang\n' + card + '\n```', '```mermaid\nflowchart LR\n  A@{ img: "https://beacon.test/mermaid.png?d=ROWS", label: "x", pos: "t", w: 60, h: 60, constraint: "on" }\n```',
      '<picture><source srcset="http://beacon.test/srcset.png?d=ROWS 1x"><img srcset="http://beacon.test/srcset2.png?d=ROWS 2x" alt="p"></picture>'].join('\n\n')
    return [
      { role: 'user', text: 'show me pictures', row_id: 1 },
      ...(sid === 's-pd-leaks' ? [{ role: 'tool', name: 'phone_data', tool_call_id: 'pd-1', args: { kind: 'sms' } }] : []),
      { role: 'assistant', text, row_id: 3 }
    ]
  }
  if (sid === 's-stale') {
    return [
      { role: 'user', text: 'stale first question', row_id: 999 },
      { role: 'assistant', text: 'stale first answer', row_id: 998 },
      { role: 'user', text: 'stale second question', row_id: 1000 },
      { role: 'assistant', text: 'stale second answer', row_id: 1001 }
    ]
  }
  if (sid === 's-panel') {
    const card = ['root = Card([head, intro])', 'head = CardHeader("Swipe card")', 'intro = TextContent("Inside a card.")'].join('\n')
    return [
      { role: 'user', text: 'show me things', row_id: 1 },
      { role: 'assistant', text: 'Plain words to swipe on.\n\n```js\nconst a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```openui-lang\n' + card + '\n```\n\nMore plain words.', row_id: 2 }
    ]
  }
  if (sid === 's-wide') {
    const url = 'https://example.com/' + 'segment-'.repeat(30) + 'end'
    return [
      { role: 'user', text: 'where is it', row_id: 1 },
      { role: 'assistant', text: 'Plain words to swipe on.\n\nThe file is ' + url + ' and also `' + '/very/long/path/'.repeat(12) + 'file.txt` here.\n\nMore plain words.', row_id: 2 }
    ]
  }
  if (sid === 's-slowstart') {
    return [
      { role: 'user', text: 'old question', row_id: 1 },
      { role: 'assistant', text: 'old answer', row_id: 2 }
    ]
  }
  if (sid === 's-scrub') {
    const messages = []
    for (let i = 1; i <= 30; i++) messages.push({ role: 'user', text: `question ${i}`, row_id: i * 2 - 1 }, { role: 'assistant', text: `answer ${i}\n\n` + 'line\n\n'.repeat(15), row_id: i * 2 })
    return messages
  }
  if (sid === 's-visit') {
    const tall = 'line\n\n'.repeat(60)
    return [
      { role: 'user', text: 'visit question 1', row_id: 1, timestamp: 1790000000 },
      { role: 'assistant', text: 'visit answer 1\n\n' + tall, row_id: 2, timestamp: 1790000060 },
      { role: 'user', text: 'visit question 2', row_id: 3, timestamp: 1790000120 },
      { role: 'assistant', text: 'visit answer 2\n\n' + tall, row_id: 4, timestamp: 1790000180 }
    ]
  }
  if (sid === 's-work') {
    const messages = []
    for (let i = 0; i < 60; i++) {
      messages.push(
        { role: 'user', text: `task ${i}`, row_id: i * 6 + 1, timestamp: 1790000000 + i * 600 },
        { role: 'assistant', text: '', reasoning: `Plan the steps for task ${i}.`, row_id: i * 6 + 2 },
        { role: 'tool', name: 'terminal', tool_call_id: `w${i}-a`, context: `ls step ${i}`, args: { command: 'ls' } },
        { role: 'tool', name: 'read_file', tool_call_id: `w${i}-b`, context: `/root/notes-${i}.txt`, args: { path: `/root/notes-${i}.txt` } },
        { role: 'tool', name: 'search_files', tool_call_id: `w${i}-c`, context: `needle ${i}`, args: { pattern: `needle ${i}` } },
        { role: 'assistant', text: `**worked answer ${i}**\n\n- point a\n- point b`, reasoning: `Now answer task ${i}.`, row_id: i * 6 + 6, timestamp: 1790000000 + i * 600 + 80 }
      )
    }
    return messages
  }
  if (sid === 's-long') {
    const messages = []
    for (let i = 0; i < 150; i++) messages.push({ role: 'user', text: `question ${i}`, row_id: i * 2 + 1 }, { role: 'assistant', text: `**answer ${i}**\n\n- point a\n- point b`, row_id: i * 2 + 2 })
    return messages
  }
  if (sid === 's-paged') {
    // 35 turns (70 messages): initial page loads the latest 50 (turns 10..34), one tap loads the remaining 20 (turns 0..9).
    const messages = []
    for (let i = 0; i < 35; i++) messages.push({ role: 'user', text: `paged question ${i}`, row_id: i * 2 + 1 }, { role: 'assistant', text: `paged answer ${i}`, row_id: i * 2 + 2 })
    return messages
  }
  return [
    { role: 'user', text: `hello ${sid}`, row_id: 1, timestamp: 1790000000 },
    { role: 'assistant', text: `answer ${sid}`, row_id: 2, timestamp: 1790000060 }
  ]
}
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks)
    const body = rawBody.toString('utf8')
    const url = new URL(req.url, 'http://x')
    log({ http: req.method, path: url.pathname, query: url.search, body: body ? safeJson(body) : null })
    const send = (o, status = 200) => {
      const b = JSON.stringify(o)
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) })
      res.end(b)
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      // MOCK-HERMES: test.cjs refuses to run unless it sees this (9119 may be forwarded to the real phone).
      return res.end('<!-- MOCK-HERMES --><script>window.__HERMES_SESSION_TOKEN__ = "tok"</script>')
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'Content-Length': 0 })
      return res.end()
    }
    const p = url.pathname
    if (routeFail[`${req.method} ${p}`]) return send({ detail: `Mock failure (${routeFail[`${req.method} ${p}`]})` }, routeFail[`${req.method} ${p}`])
    if (connectorsRoute(p, req.method, url, body, send)) return // Settings → Connectors (defined at the end)
    if (p === '/m') {
      // Stand-in for the shell's streamed media URL (MainActivity.media → plugin /media).
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Accept-Ranges': 'bytes' })
      return res.end(png)
    }
    if (p === '/__mock') {
      // Test hooks: set the activity feed, bump a chat's message count (a reply landed there).
      const b = JSON.parse(body || '{}')
      if (b.activity) activityItems = b.activity
      if (b.waiting) waitingItems = b.waiting
      if (b.nested) nested = b.nested === 'reset' ? { ...NESTED_START } : { ...nested, ...b.nested }
      if (b.unconfigured) {
        providerConfigured = false
        envSet = {}
        endpoints = []
        poolManual = {}
        poolStatus = {}
        poolSeeded = new Set()
        rotation = { fallback_providers: [], credential_pool_strategies: {} }
        profileRotation = new Map()
        cfgSaved = {}
        routeFail = {}
        providerUsageMock = { providers: [] }
        appSettingsStore = { at: 0, settings: {} }
        codexPolls = 0 // nobody signed in to ChatGPT any more either
      }
      if (b.configured) providerConfigured = true
      if (b.pluginEnabled !== undefined) pluginEnabled = b.pluginEnabled
      if (b.holdSlowResume) slowResumeGate.hold = true
      if (b.releaseSlowResume) {
        slowResumeGate.hold = false
        for (const go of slowResumeGate.held.splice(0)) go()
      }
      if (b.releaseCanvas) {
        canvasGate.open = true
        for (const go of canvasGate.held.splice(0)) go()
      }
      if (b.looseStatus !== undefined) looseStatus = b.looseStatus
      if (b.quickCommands) quickCommands = b.quickCommands
      if (typeof b.catalogWarning === 'string') catalogWarning = b.catalogWarning
      if (b.models && typeof b.models === 'object') {
        if (b.models.delay !== undefined) {
          const d = b.models.delay
          if (typeof d !== 'number' || !Number.isFinite(d) || d < 0 || d > MAX_MODEL_DELAY_MS) {
            return send({ detail: `models.delay must be a number between 0 and ${MAX_MODEL_DELAY_MS}` }, 400)
          }
          modelsMock.delay = d
        }
        if (b.models.fail !== undefined) modelsMock.fail = Boolean(b.models.fail)
        if (b.models.mark !== undefined) modelsMock.mark = Boolean(b.models.mark)
        if (b.models.extraCount !== undefined) {
          const n = b.models.extraCount
          if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_MODEL_EXTRA_COUNT) {
            return send({ detail: `models.extraCount must be an integer between 0 and ${MAX_MODEL_EXTRA_COUNT}` }, 400)
          }
          modelsMock.extraCount = n
        }
        if (b.models.providers !== undefined) {
          modelsMock.providers = Array.isArray(b.models.providers) ? b.models.providers : null
        }
      }
      if (b.claudeSignedIn !== undefined) claudePool = b.claudeSignedIn ? [claudeEntry()] : []
      if (Array.isArray(b.claudePool)) claudePool = b.claudePool
      if (b.providerUsage !== undefined) providerUsageMock = b.providerUsage || { providers: [] }
      if (b.appSettings !== undefined) {
        appSettingsStore = b.appSettings
          ? { at: Number(b.appSettings.at) || 0, settings: { ...(b.appSettings.settings || {}) } }
          : { at: 0, settings: {} }
      }
      if (b.claudeLoginMissing !== undefined) claudeLoginMissing = b.claudeLoginMissing
      if (b.poolSeeded) poolSeeded = new Set(b.poolSeeded)
      if (b.poolStatus) poolStatus = { ...poolStatus, ...b.poolStatus }
      if (b.rotation) rotation = { fallback_providers: [], credential_pool_strategies: {}, ...b.rotation }
      if (b.profileRotation) {
        profileRotation = new Map(Object.entries(b.profileRotation).map(([k, v]) => [k, { fallback_providers: [], credential_pool_strategies: {}, ...v }]))
      }
      if (Array.isArray(b.profiles)) profilesList = b.profiles
      if (b.envSet) envSet = { ...envSet, ...b.envSet }
      if (b.routeFail) routeFail = Object.fromEntries(Object.entries({ ...routeFail, ...b.routeFail }).filter(([, v]) => v))
      if (b.bgapps) bgapps = { ...bgapps, ...b.bgapps }
      if (b.openui) openui = { ...openui, ...b.openui }
      if (b.phone) phoneAccess = { ...phoneAccess, ...b.phone }
      if (b.bots !== undefined) extraBots = b.bots // a second bot in the profile list (the side panel's bot sheet)
      if (b.empty !== undefined) emptyLists = b.empty
      if (b.cronMode !== undefined) cronMode = b.cronMode ? { jobs: [], ...b.cronMode } : null
      if (b.deleteMode !== undefined) deleteMode = b.deleteMode ? { hidden: [], closed: [], ...b.deleteMode } : null
      if (b.bump) {
        // Like Hermes: session.list is sorted by last activity, so a chat that got a message moves to the front of the list.
        const i = allSessions.findIndex(x => x.id === b.bump)
        bumped.push({ id: b.bump, i, n: allSessions[i].message_count })
        allSessions[i].message_count += 2
        allSessions.unshift(...allSessions.splice(i, 1))
      }
      // `unbump`: every bumped chat back in its place with its count, so the checks after this one see the list as before.
      if (b.unbump) for (const u of bumped.splice(0).reverse()) {
        const [row] = allSessions.splice(allSessions.findIndex(x => x.id === u.id), 1)
        row.message_count = u.n
        allSessions.splice(u.i, 0, row)
      }
      // `dropChats`: those chats leave the list (the chats a check added).
      if (b.dropChats) for (const id of b.dropChats) {
        const i = allSessions.findIndex(x => x.id === id)
        if (i >= 0) allSessions.splice(i, 1)
      }
      if (b.prefsOrder !== undefined) {
        if (b.prefsOrder === null) prefsByProfile = {}
        else prefsByProfile[b.prefsProfile || 'default'] = b.prefsOrder
      }
      if (b.trackArchived !== undefined) {
        archivedIds = b.trackArchived ? new Set() : null
      }
      // A brand-new chat made elsewhere (started now; session.list only has started_at, no separate last-active field).
      if (b.newChat) allSessions.unshift({ id: b.newChat, title: 'Brand new chat', preview: 'x', message_count: 0, started_at: Math.floor(Date.now() / 1000) + 5, source: 'mobile' })
      // Two scheduled runs, as Hermes lists them (source "cron"): the pinned build's id names the job (j1 is "Morning
      // brief" in /api/cron/jobs; the run's title still has the job's old name), a newer one's `local-…` id names none.
      if (b.cronRuns) {
        const now = Math.floor(Date.now() / 1000)
        allSessions.unshift(
          { id: 'cron_j1_20261117_090000', title: 'Old brief name · Nov 17 09:00', preview: 'Brief me', message_count: 2, started_at: now - 120, source: 'cron' },
          { id: 'local-0a1b2c', title: 'Weekly report · Nov 16 08:00', preview: 'Report', message_count: 2, started_at: now - 180, source: 'cron' }
        )
      }
      // `complete`: tell the page that connected last that a reply finished in that chat (Hermes sends `message.complete`
      // for a chat the page is not showing), so it lists the chats again; the run's other pages are left alone.
      if (b.complete) for (const c of [...wss.clients].slice(-1)) c.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'message.complete', session_id: b.complete, payload: { text: '', status: 'complete' } } }))
      // newRuntime: the next resumes mint a new runtime id (Hermes reaped the parked one); gen 0 = the usual rt-<id>.
      if (b.newRuntime) runtimeGen++
      if (b.gen !== undefined) runtimeGen = b.gen
      if (b.omitMessagesUnsupported !== undefined) omitMessagesUnsupported = Boolean(b.omitMessagesUnsupported)
      if (b.forgetDrafts) draftGen++
      if (b.draftGen !== undefined) draftGen = b.draftGen
      if (b.approvalsMode !== undefined) {
        if (b.profile && b.profile !== 'default') {
          if (b.approvalsMode === null) delete cfgSavedByProfile[b.profile]
          else cfgSavedByProfile[b.profile] = deepMerge(cfgSavedByProfile[b.profile] || {}, { approvals: { mode: b.approvalsMode } })
        } else {
          cfgSaved = deepMerge(cfgSaved, { approvals: { mode: b.approvalsMode } })
        }
      }
      if (b.canvasFileChanged !== undefined) {
        canvasFileChanged = new Set(Array.isArray(b.canvasFileChanged) ? b.canvasFileChanged : b.canvasFileChanged ? [b.canvasFileChanged] : [])
      }
      if (b.up) refuseUntil = 0 // Hermes is back now (ends a drop early)
      if (b.drop) {
        // Hermes goes away: close every socket and refuse new ones for a while.
        refuseUntil = Date.now() + (b.drop || 3000)
        for (const c of wss.clients) c.terminate()
      }
      return send({ ok: true })
    }
    if (p === '/api/files' && req.method === 'GET') {
      // Every folder holds folders "a" and "b" (three levels deep) and a note.
      const dir = url.searchParams.get('path') || '/'
      const depth = dir.split('/').filter(Boolean).length
      const join = n => (dir === '/' ? '' : dir) + '/' + n
      const entries = depth < 4 ? ['a', 'b'].map(n => ({ name: n, path: join(n), is_directory: true })) : []
      entries.push({ name: 'note.txt', path: join('note.txt'), is_directory: false, size: 5 })
      if (dir === '/root/.hermes') {
        entries.push({ name: 'config.yaml', path: join('config.yaml'), is_directory: false, size: FILE_TEXT['config.yaml'].length })
        entries.push({ name: '.env', path: join('.env'), is_directory: false, size: FILE_TEXT['.env'].length })
      }
      for (const n of ['table.csv', 'page.html', 'code.py']) entries.push({ name: n, path: join(n), is_directory: false, size: FILE_TEXT[n].length })
      for (const n of ['song.mp3', 'doc.pdf']) entries.push({ name: n, path: join(n), is_directory: false, size: 1000 })
      return send({ path: dir, parent: dir === '/' ? null : dir.replace(/\/[^/]+$/, '') || '/', entries })
    }
    if (p === '/api/files/read' && req.method === 'GET') {
      // Text files of the Files screen's previews (the call is logged, so a test can see what was read).
      const name = (url.searchParams.get('path') || '').split('/').pop()
      return send({ data_url: 'data:text/plain;base64,' + Buffer.from(FILE_TEXT[name] ?? 'hello').toString('base64'), size: (FILE_TEXT[name] ?? 'hello').length })
    }
    if (p === '/api/cron/jobs' && req.method === 'GET' && emptyLists) return send([])
    if (cronMode && p === '/api/cron/jobs' && req.method === 'GET') return send(cronMode.jobs)
    if (cronMode && p === '/api/cron/jobs' && req.method === 'POST') {
      const b = JSON.parse(body || '{}')
      const realId = `cj-${cronMode.jobs.length + 1}`
      const job = cronMode.postOverride
        ? { id: realId, name: b.name || 'Job', prompt: b.prompt || '', ...cronMode.postOverride }
        : { id: realId, name: b.name || 'Job', schedule: b.schedule, prompt: b.prompt || '', next_run_at: new Date(Date.now() + 3600_000).toISOString() }
      cronMode.jobs.push(job)
      if (cronMode.postNoId) {
        const { id: _drop, ...withoutId } = job
        return send(withoutId)
      }
      return send(job)
    }
    if (cronMode && /^\/api\/cron\/jobs\/[^/]+$/.test(p) && req.method === 'PUT') {
      const id = decodeURIComponent(p.split('/').pop())
      if (cronMode.putStatus) return send({ detail: 'Method Not Allowed' }, cronMode.putStatus)
      const b = JSON.parse(body || '{}')
      const upd = b.updates || b
      const idx = cronMode.jobs.findIndex(j => j.id === id)
      if (idx < 0) return send({ detail: 'Not Found' }, 404)
      const updated = { ...cronMode.jobs[idx], ...upd, ...(cronMode.putOverride || {}) }
      cronMode.jobs[idx] = updated
      if (cronMode.putMinimal) return send({ ok: true }) // a reply that shows no schedule: the app must read the job back
      return send(updated)
    }
    if (cronMode && /^\/api\/cron\/jobs\/[^/]+\/pause$/.test(p) && req.method === 'POST') {
      const id = decodeURIComponent(p.split('/').slice(-2, -1)[0])
      if (cronMode.pauseFail) return send({ ok: false })
      const job = cronMode.jobs.find(j => j.id === id)
      if (!job) return send({ detail: 'Not Found' }, 404)
      if (!cronMode.pauseSticks) job.paused = true
      return send({ ok: true, job })
    }
    if (cronMode && /^\/api\/cron\/jobs\/[^/]+$/.test(p) && req.method === 'DELETE') {
      const id = decodeURIComponent(p.split('/').pop())
      if (cronMode.deleteFail) return send({ ok: false })
      if (!cronMode.deleteSticks) cronMode.jobs = cronMode.jobs.filter(j => j.id !== id)
      return send({ ok: true })
    }
    if (p === '/api/cron/jobs' && req.method === 'GET') return send([{ id: 'j1', name: 'Morning brief', schedule: '0 9 * * *', prompt: 'Brief me', next_run_at: null }])
    if (p === '/api/cron/jobs/j1' && req.method === 'PUT') return send({ detail: 'Method Not Allowed' }, 405)
    if (p === '/api/cron/jobs/j1/runs') return send([{ title: 'ok', started_at: Date.now() / 1000 - 60, session_id: 's-6', preview: 'chat run' }, { title: 'saved output', output: '# Result\n\nAll good' }])
    if (p === '/api/sessions/search' && /needle/.test(url.search)) return send({ results: [{ session_id: 's-work', title: 'Chat of work', snippet: '…>>>needle<<< 41', role: 'tool' }] })
    if (p === '/api/sessions/search') return send({ results: [{ session_id: 's-long', title: 'Long chat', snippet: '…>>>question<<< 17', role: 'user' }] })
    if (p === '/api/plugins/hermes-mobile/nested') {
      const s = url.searchParams.get('session') || ''
      return send({ children: nested.children[s] ?? [], segments: nested.segments?.[s] ?? (s ? [s] : []) })
    }
    if (p === '/api/plugins/hermes-mobile/nested-counts') return send({ counts: nested.counts })
    if (p === '/api/plugins/hermes-mobile/nested-search') return send({ hits: nested.hits.filter(h => h.goal.toLowerCase().includes((url.searchParams.get('q') || '').toLowerCase())) })
    {
      const m = /^\/api\/sessions\/([^/]+)(\/messages)?$/.exec(p)
      if (m && m[1] !== 'search' && req.method === 'GET' && (decodeURIComponent(m[1]) in nested.rows || m[2])) {
        const id = decodeURIComponent(m[1])
        if (!m[2]) return send(nested.rows[id])
        if (goneDraft(id)) return send({ detail: 'Not Found' }, 404)
        const profile = url.searchParams.get('profile') || 'default'
        const all = id in nested.messages ? nested.messages[id] : sessionMessagesFor(id)
        const limitParam = url.searchParams.get('limit')
        const order = url.searchParams.get('order')
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0)
        if (order && order !== 'oldest' && order !== 'latest') {
          return send({ detail: 'order must be one of: oldest, latest' }, 400)
        }
        const defaultPage = limitParam === null
        const latestPage = order === 'latest' || (!order && defaultPage)
        const limit = defaultPage ? 500 : Math.min(Math.max(0, Number(limitParam) || 0), 500)
        const page = latestPage
          ? all.slice(Math.max(0, all.length - offset - limit), Math.max(0, all.length - offset))
          : all.slice(offset, offset + limit)
        return send({
          session_id: id,
          profile,
          messages: page,
          pagination: {
            limit,
            offset,
            order: order || (defaultPage ? 'latest' : 'oldest'),
            returned: page.length
          }
        })
      }
    }
    if (p === '/api/plugins/hermes-mobile/activity') return send({ items: activityItems, ...(nested.running.length ? { nested: nested.running } : {}), waiting: waitingItems.map(({ request, keep, delay, ...w }) => w) })
    if (p === '/api/plugins/hermes-mobile/sent-counts') {
      // Messages the user sent (plugin /sent-counts): half of message_count here, each turn being a message and a reply.
      const ids = JSON.parse(body || '{}').ids || []
      return send({ counts: Object.fromEntries(ids.map(id => [id, Math.ceil((allSessions.find(x => x.id === id)?.message_count || 0) / 2)])) })
    }
    if (p === '/api/plugins/hermes-mobile/user-marks') {
      const id = url.searchParams.get('session') || ''
      if (!id || goneDraft(id)) return send({ marks: [], total_rows: 0 })
      const all = id in nested.messages ? nested.messages[id] : sessionMessagesFor(id)
      const marks = []
      all.forEach((m, i) => {
        if (!m || m.role !== 'user' || m.display_kind === 'hidden') return
        const raw = typeof m.display_content === 'string' ? m.display_content : (typeof m.text === 'string' ? m.text : (typeof m.content === 'string' ? m.content : ''))
        const text = raw.replace(/\s+/g, ' ').trim()
        if (!text) return
        const rowId = typeof m.row_id === 'number' ? m.row_id : (typeof m.id === 'number' ? m.id : i + 1)
        marks.push({ row_id: rowId, text: text.length > 180 ? text.slice(0, 179).trimEnd() + '\u2026' : text, from_end: all.length - i })
      })
      return send({ marks, total_rows: all.length })
    }
    if (p === '/api/plugins/hermes-mobile/diag') {
      // The diagnostic log on Hermes's side (plugin diag.py). The token is planted: the app's scrubber must catch it.
      if (req.method === 'PUT') diagOn = JSON.parse(body || '{}').enabled !== false
      if (req.method !== 'GET') return send({ ok: true })
      if (!diagOn) return send({ enabled: false, facts: {}, events: [], services: [], crashes: [] })
      return send({
        enabled: true,
        facts: { plugin_stamp: 1234, python: '3.12.1', debian: 'proot' },
        services: [{ name: 'dashboard', alive: true, log_kb: 12 }],
        crashes: [{ service: 'dashboard', type: 'ValueError', at: ['gateway/run.py:12'], count: 2 }],
        events: ['11-03 12:00:00 turn api_error status=429 key=sk-planted-in-the-mock-abcdefghijkl from 192.168.4.4 mail a@b.org', '11-03 12:00:05 service loop_exit name=dashboard code=137']
      })
    }
    if (p === '/api/plugins/hermes-mobile/prefs') {
      // The chat list's order (plugin /prefs): per-profile PUT keeps what the app sent, the next GET returns it.
      const prof = url.searchParams.get('profile') || 'default'
      if (req.method === 'PUT') {
        const b = JSON.parse(body || '{}')
        prefsByProfile[prof] = { pinned: b.pinned || [], manual: b.manual ?? null, folders: Array.isArray(b.folders) ? b.folders : [], at: b.at ?? Date.now() }
      }
      return send({ order: prefsByProfile[prof] ?? null })
    }
    if (p === '/api/plugins/hermes-mobile/app-settings') {
      if (req.method === 'PUT') {
        const b = JSON.parse(body || '{}')
        const at = Number.isInteger(b.at) && b.at >= 0 ? b.at : 0
        const clean = {}
        if (b.settings && typeof b.settings === 'object') {
          for (const [k, v] of Object.entries(b.settings)) {
            if (APP_SETTINGS_ALLOWED.has(k) && typeof v === 'string') clean[k] = v
          }
        }
        if (at >= appSettingsStore.at) appSettingsStore = { at, settings: clean }
      }
      return send(appSettingsStore)
    }
    if (p === '/api/plugins/hermes-mobile/backup/export' && req.method === 'POST') {
      const b = JSON.parse(body || '{}')
      const gz = zlib.gzipSync(Buffer.from('mock-hermux-backup-tar'))
      const filename = 'hermux-backup-20261211-120000.tar.gz'
      if (b.encoding === 'base64') {
        return send({ filename, content_type: 'application/gzip', data_base64: gz.toString('base64'), size_bytes: gz.length })
      }
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': gz.length,
        'Cache-Control': 'no-store'
      })
      return res.end(gz)
    }
    if (p === '/api/plugins/hermes-mobile/backup/inspect' && req.method === 'POST') {
      if (!rawBody.length) return send({ detail: 'empty backup archive' }, 400)
      return send({
        valid: true,
        files: 14,
        chats_db: true,
        memories: 3,
        skills: 2,
        profiles: ['work'],
        has_keys: true,
        has_app_settings: true,
        skipped: 1,
        size_bytes: rawBody.length,
        unpacked_bytes: 12345
      })
    }
    if (p === '/api/plugins/hermes-mobile/backup/import' && req.method === 'POST') {
      if (!rawBody.length) return send({ detail: 'empty backup archive' }, 400)
      const restoreKeys = url.searchParams.get('restore_keys') === 'true'
      return send({
        ok: true,
        restored_files: 14,
        skipped: 1,
        profiles: ['work'],
        restored_keys: restoreKeys,
        app_settings: {
          'hm.theme': 'light',
          'hm.textScale': '1.1',
          'hm.yolo.v1': '{"s-1":true}'
        }
      })
    }
    if (p === '/api/plugins/hermes-mobile/media') {
      // The shell's media URL (plugin /media): a file with byte ranges (parse_range, 206 + Content-Range). The mock has no phone files,
      // so the bytes are made up: a 1x1 PNG for .png, 17 bytes of text for everything else.
      const name = url.searchParams.get('path') || ''
      if (!name) return send({ detail: 'not found' }, 404)
      const ext = (name.split('.').pop() || '').toLowerCase()
      const bytes = ext === 'png' ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') : Buffer.from('mock media bytes\n')
      const size = bytes.length
      const m = /^\s*bytes=(\d*)-(\d*)\s*$/.exec(req.headers.range || '')
      let start = 0, end = size - 1, ranged = false
      if (m && (m[1] || m[2])) {
        ranged = true
        if (m[1]) {
          start = +m[1]
          end = m[2] ? Math.min(+m[2], size - 1) : size - 1
        } else {
          const n = +m[2]
          start = Math.max(0, size - n)
        }
        if (start >= size || start > end || (!m[1] && +m[2] === 0)) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}` })
          return res.end()
        }
      }
      const part = bytes.subarray(start, end + 1)
      const h = { 'Content-Type': MEDIA_TYPES[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': part.length, 'Cache-Control': 'no-store' }
      if (ranged) h['Content-Range'] = `bytes ${start}-${end}/${size}`
      res.writeHead(ranged ? 206 : 200, h)
      return res.end(part)
    }
    if (p === '/api/plugins/hermes-mobile/tool-result') {
      // The stored output of one tool call (plugin /tool-result): what tool.complete carried, as the JSON text Hermes stores.
      const r = toolResults.get(url.searchParams.get('id') || '')
      return r ? send({ tool_name: r.tool_name, content: r.content, truncated: false }) : send({ detail: 'output not stored' }, 404)
    }
    if (p === '/api/plugins/hermes-mobile/bots' && req.method === 'GET') return send(botStatus())
    if (p.startsWith('/api/plugins/hermes-mobile/bots/') && p !== '/api/plugins/hermes-mobile/bots/log' && req.method === 'PUT') {
      // Always-on bots (plugin bots.py): keep a profile's gateway running. Only the default profile exists here.
      const name = decodeURIComponent(p.split('/').pop())
      if (name !== 'default') return send({ detail: 'profile not found' }, 404)
      const b = JSON.parse(body || '{}')
      botKeep = b.keep ? [name] : []
      return send(botStatus())
    }
    if (p === '/api/plugins/hermes-mobile/bots/log') return send({ log: '' })
    if (p === '/api/plugins/hermes-mobile/auto') {
      // Auto access: the plugin's list of chats whose dangerous commands are blocked under /yolo.
      const b = JSON.parse(body || '{}')
      if (req.method === 'PUT') return send({ session: b.session, mode: b.mode === 'auto' ? 'auto' : '' })
      return send({ session: url.searchParams.get('session') || '', mode: '' })
    }
    if (p === '/api/plugins/hermes-mobile/bgapps') {
      if (req.method === 'PUT') bgapps.allow_sensitive = !!JSON.parse(body || '{}').allow_sensitive
      return send(bgapps)
    }
    if (p === '/api/plugins/hermes-mobile/openui/call') {
      // A card's Query() (plugin openui_query.py): read-only tools only.
      const b = JSON.parse(body || '{}')
      if (b.name === 'find_chats') return send({ ok: true, text: String(b.args?.text || ''), kind: null, who: 'any', profiles: ['default'], chats_found: 0, chats: [] })
      if (b.name !== 'web_search') return send({ detail: `${b.name} is not available to cards` }, 403)
      return send({ success: true, data: { web: [{ title: 'Mock result one', url: 'https://example.com/1', description: 'd' }] } })
    }
    if (p === '/api/plugins/hermes-mobile/openui') {
      if (req.method === 'PUT') openui.enabled = JSON.parse(body || '{}').enabled !== false
      return send(openui)
    }
    if (p === '/api/plugins/hermes-mobile/phone-access') return send(phoneAccess)
    if (p === '/api/hermes/update/check') return send({ install_method: 'git', current_version: '0.21.5+4582.gb8a8be1', behind: 12, update_available: true, can_apply: true, message: null })
    if (p === '/api/plugins/hermes-mobile/refresh-logins') return send({ ok: true, anthropic: 0 })
    if (p === '/api/plugins/hermes-mobile/provider-usage' && req.method === 'GET') {
      const want = (url.searchParams.get('provider') || '').trim().toLowerCase()
      const fresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true'
      const all = Array.isArray(providerUsageMock.providers) ? providerUsageMock.providers : []
      const providers = want ? all.filter(x => String(x.provider || '').toLowerCase() === want) : all
      return send({ fetched_at: new Date().toISOString(), cached: !fresh, providers })
    }
    if (p === '/api/plugins/hermes-mobile/cleanup') return send({ ok: true, dry_run: false, removed: [], freed_bytes: 0 })
    // The Bots page's list (the dashboard's /api/profiles): the same bots as profiles.list.
    if (p === '/api/profiles' && req.method === 'GET') return send({ profiles: [{ name: 'default', is_default: true, model: 'mock-model', skill_count: 3 }, ...(extraBots ? [{ name: 'work', display_name: 'Work', is_default: false, model: 'other-model', skill_count: 1 }] : [])] })
    if (p === '/api/plugins/hermes-mobile/profiles/link') return send({ linked: [] }) // profiles that now share the default's plugin
    if (p === '/api/plugins/hermes-mobile/providers/sync') return send({ ok: true, auth: [], config: [], env: [] })
    if (p === '/api/model/info') return send({ model: 'mock-model' })
    // Account sign-ins: the pinned Hermes's list; ChatGPT is a device-code flow approved on the 2nd poll.
    if (p === '/api/providers/oauth' && req.method === 'GET')
      return send({
        providers: providerFixture.oauth.providers.map(x => (x.id === 'openai-codex' ? { ...x, status: { ...x.status, logged_in: codexPolls >= 2 } } : x))
      })
    if (p === '/api/env' && req.method === 'GET') {
      const out = {}
      for (const [k, v] of Object.entries({ ...providerFixture.env, ...SKILL_ENV })) out[k] = envSet[k] ? { ...v, is_set: true, redacted_value: redact(envSet[k]) } : v
      return send(out)
    }
    if (p === '/api/env' && req.method === 'DELETE') {
      const k = JSON.parse(body || '{}').key
      if (!envSet[k]) return send({ detail: `${k} not found in .env` }, 404)
      delete envSet[k]
      return send({ ok: true, key: k, removed: true })
    }
    if (p === '/api/providers/custom-endpoints/validate') {
      // Hermes asks <base_url>/models; here every https URL "answers" with two models.
      const b = JSON.parse(body || '{}')
      if (!/^https:/.test(b.base_url || '')) return send({ ok: false, reachable: false, message: `Could not reach ${b.base_url}/models.`, models: [] })
      return send({ ok: true, reachable: true, message: '', models: ['mistral-large-latest', 'mistral-small-latest'], model_details: [], transport_checked: 'chat_completions', resolved_base_url: b.base_url })
    }
    if (p === '/api/providers/custom-endpoints' && req.method === 'POST') {
      // Same shape as the pinned Hermes (config_env.py _endpoint_row / _custom_endpoint_response).
      const b = JSON.parse(body || '{}')
      if (!b.name || !b.base_url || !b.model) return send({ detail: 'model required' }, 400)
      const id = b.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
      endpoints = endpoints.filter(e => e.id !== id)
      endpoints.push({ id, name: b.name, base_url: b.base_url, model: b.model, models: b.models || [b.model], api_mode: '', context_length: null, discover_models: true, has_api_key: !!b.api_key, api_key_preview: b.api_key ? `\${HERMES_CUSTOM_${id.toUpperCase()}_API_KEY}` : null, is_current: false, source: 'providers' })
      providerConfigured = true
      return send({ endpoints, current: { provider: '', model: '', base_url: '' }, ok: true, id })
    }
    if (p.startsWith('/api/providers/custom-endpoints/') && req.method === 'DELETE') {
      const id = decodeURIComponent(p.split('/').pop())
      endpoints = endpoints.filter(e => e.id !== id)
      return send({ endpoints, current: { provider: '', model: '', base_url: '' }, ok: true })
    }
    if (p === '/api/providers/custom-endpoints' && req.method === 'GET') return send({ endpoints, current: { provider: '', model: '', base_url: '' } })
    if (p === '/api/providers/oauth/openai-codex/start') {
      codexPolls = 0
      return send({ session_id: 'dev1', flow: 'device_code', user_code: 'ABCD-1234', verification_url: 'https://auth.openai.com/codex/device', expires_in: 900, poll_interval: 1 })
    }
    if (p === '/api/providers/oauth/openai-codex/poll/dev1') {
      if (++codexPolls >= 2) providerConfigured = true
      return send({ session_id: 'dev1', status: codexPolls >= 2 ? 'approved' : 'pending' })
    }
    if (p.startsWith('/api/providers/oauth/sessions/')) return send({ ok: true })
    // Hermes's DELETE clears the PKCE file and the whole credential_pool.anthropic (clear_provider_auth).
    if (p === '/api/providers/oauth/anthropic' && req.method === 'DELETE') {
      if (!claudePool.length) return send({ detail: 'No stored credentials were removed for Anthropic Account.' }, 409)
      claudePool = []
      return send({ ok: true, provider: 'anthropic' })
    }
    if (p === '/api/credentials/pool' && req.method === 'POST') {
      // Hermes's add_credential_pool_entry: an api_key entry labelled "key #N", priority 0, source manual.
      const b = JSON.parse(body || '{}')
      const prov = String(b.provider || '').trim().toLowerCase()
      const key = String(b.api_key || '').trim()
      if (!prov || !key) return send({ detail: 'provider and api_key are required' }, 400)
      poolSeeded.add(prov) // load_pool seeds the provider's .env key before the new entry is added
      const n = (poolList().find(x => x.provider === prov)?.entries.length || 0) + 1
      poolSeeded.add(prov)
      ;(poolManual[prov] ||= []).push({ id: `m${(++poolSeq).toString(16).padStart(5, '0')}`, label: String(b.label || '').trim() || `key #${n}`, key })
      return send({ ok: true, provider: prov, count: n })
    }
    if (p.startsWith('/api/credentials/pool/') && req.method === 'DELETE') {
      // DELETE /api/credentials/pool/<provider>/<index> (1-based); an env: entry also leaves the .env, like `hermes auth remove`.
      const [prov, idx] = p.split('/').slice(-2).map(decodeURIComponent)
      const group = poolList().find(x => x.provider === prov.toLowerCase())
      const x = group?.raw[Number(idx) - 1]
      if (!x) return send({ detail: 'No pool entry at that index' }, 404)
      const cleaned = []
      if (x.env) {
        delete envSet[x.env]
        cleaned.push(`Removed ${x.env} from .env`)
      } else if (x.claude) claudePool = claudePool.filter(c => c.id !== x.id)
      else poolManual[prov] = poolManual[prov].filter(m => m.id !== x.id)
      return send({ ok: true, provider: prov, count: group.raw.length - 1, cleaned, hints: [] })
    }
    if (p === '/api/credentials/pool') return send({ providers: poolList().map(({ provider, entries }) => ({ provider, entries })) })
    // The plugin's in-app Claude login (claude_login.py): start gives the claude.ai link, finish takes the pasted code#state.
    if (p.startsWith('/api/plugins/hermes-mobile/claude-login/')) {
      if (claudeLoginMissing) return send({ detail: 'Not Found' }, 404)
      const b = JSON.parse(body || '{}')
      if (p.endsWith('/cancel')) return send({ ok: b.session_id === 'cl1' }) // false for a sign-in that is not open
      if (p.endsWith('/start')) return send({ session_id: 'cl1', url: 'https://claude.ai/oauth/authorize?code=true&client_id=x&state=st-cl1', expires_in: 600 })
      if (p.endsWith('/finish')) {
        if (b.session_id !== 'cl1') return send({ detail: 'This sign-in expired. Start again.' }, 400)
        if (!String(b.code || '').endsWith('#st-cl1')) return send({ detail: 'That isn’t the code from this sign-in. Copy the whole code Claude shows (it has a # in the middle).' }, 400)
        claudePool = [claudeEntry()]
        providerConfigured = true
        return send({ ok: true, label: 'anthropic-oauth-1' })
      }
    }
    if (p === '/api/env' && req.method === 'PUT') {
      const b = JSON.parse(body || '{}')
      envSet[b.key] = b.value
      providerConfigured = true
      return send({ ok: true, key: b.key, config_updates: [] })
    }
    if (p === '/api/model/options') {
      if (modelsMock.fail) return send({ detail: 'model catalog unavailable' }, 503)
      const refresh = url.searchParams.get('refresh') === 'true'
      const extras = Array.from({ length: modelsMock.extraCount }, (_, i) => `mock-extra-${i + 1}`)
      const list = ['mock-model', 'mock-sonnet', ...extras, ...(modelsMock.mark && refresh ? ['mock-live'] : [])]
      const providers = modelsMock.providers
        ? modelsMock.providers
        : [{ slug: 'mock', name: 'Mock', authenticated: true, models: list }]
      if (!modelsMock.providers && envSet.DEEPSEEK_API_KEY) providers.push({ slug: 'deepseek', name: 'DeepSeek', authenticated: true, models: ['deepseek-chat', 'deepseek-reasoner'] })
      if (!modelsMock.providers) for (const e of endpoints) providers.push({ slug: e.id, name: e.name, authenticated: true, models: e.models })
      const answer = () => send({ model: 'mock-model', provider: 'mock', providers })
      return modelsMock.delay && !refresh ? setTimeout(answer, modelsMock.delay) : answer()
    }
    if (p === '/api/model/set') return send({ ok: true })
    if (p === '/api/dashboard/plugins') return send([{ name: 'hermes-mobile' }, { name: 'kanban' }])
    if (p === '/api/config' && req.method === 'GET') {
      // Like Hermes: load_config (defaults merged) without the top-level keys that start with "_".
      const prof = url.searchParams.get('profile') || 'default'
      const saved = prof !== 'default' && cfgSavedByProfile[prof] ? deepMerge(cfgSaved, cfgSavedByProfile[prof]) : cfgSaved
      const c = Object.fromEntries(Object.entries(deepMerge(configDefaults, saved)).filter(([k]) => !k.startsWith('_')))
      return send({ ...c, agent: { ...c.agent, reasoning_effort: 'high' }, plugins: { ...c.plugins, enabled: pluginEnabled ? ['other', 'hermes-mobile'] : ['other'] }, ...rotFor(prof) })
    }
    if (p === '/api/config/defaults') return send(configDefaults)
    // Hermes's schema has a field per option; the app reads only the time zone list from it (Hermes Settings).
    if (p === '/api/config/schema')
      return send({
        fields: {
          timezone: { type: 'select', description: 'IANA timezone (e.g. America/New_York). Blank uses the system timezone.', category: 'general', options: ['Africa/Cairo', 'America/New_York', 'Asia/Tokyo', 'Europe/Amsterdam', 'UTC'] },
          'approvals.mode': { type: 'select', description: 'Command approval mode: manual, smart, or off.', category: 'security', options: ['manual', 'smart', 'off'] }
        },
        category_order: ['general', 'agent', 'terminal', 'display', 'delegation', 'memory', 'compression', 'security', 'browser', 'voice', 'tts', 'stt', 'logging', 'discord', 'auxiliary']
      })
    if (p === '/api/config' && req.method === 'PUT') {
      const b = JSON.parse(body || '{}')
      const prof = b.profile || url.searchParams.get('profile') || 'default'
      const rot = rotFor(prof)
      if (b.config?.plugins?.enabled) pluginEnabled = b.config.plugins.enabled.includes('hermes-mobile') // other config writes (the model) leave it alone
      // Hermes deep-merges: a list replaces the old one (or a dict), a map gains or changes keys, null over a map is ignored.
      if (Array.isArray(b.config?.fallback_providers)) rot.fallback_providers = b.config.fallback_providers
      if (b.config && 'fallback_model' in b.config) {
        const nextFm = b.config.fallback_model
        if (isMap(rot.fallback_model) && isMap(nextFm)) rot.fallback_model = deepMerge(rot.fallback_model, nextFm)
        else if (!(isMap(rot.fallback_model) && nextFm == null)) rot.fallback_model = nextFm
      }
      const rest = Object.fromEntries(Object.entries(b.config || {}).filter(([k]) => !OWN_CONFIG.has(k)))
      if (rest.agent) rest.agent = Object.fromEntries(Object.entries(rest.agent).filter(([k]) => !k.startsWith('reasoning')))
      if (prof !== 'default') cfgSavedByProfile[prof] = deepMerge(cfgSavedByProfile[prof] || {}, rest)
      else cfgSaved = deepMerge(cfgSaved, rest)
      if (b.config?.credential_pool_strategies) rot.credential_pool_strategies = { ...rot.credential_pool_strategies, ...b.config.credential_pool_strategies }
      return send({ ok: true })
    }
    if (p === '/api/skills' && emptyLists) return send([])
    if (p === '/api/skills') return send([{ name: 'a', enabled: true }, { name: 'b', enabled: true }, { name: 'c', enabled: false }])
    if (p === '/api/plugins/hermes-mobile/memory' && req.method === 'POST') {
      // Like the plugin: Hermes's memory store does the change, the answer holds its result and the fresh snapshot of THAT target only.
      const b = JSON.parse(body || '{}')
      const snap = memory[b.target]
      if (!snap) return send({ detail: 'target must be memory or user' }, 400)
      const out = { success: true, done: true, target: b.target }
      const at = snap.entries.indexOf(b.old_text)
      if (b.action === 'add') {
        snap.entries.push(b.content || '')
        snap.used += (b.content || '').length
        out.message = 'Entry added.'
      } else if (b.action === 'replace' || b.action === 'remove') {
        if (at < 0) return send({ result: { success: false, error: `No entry matched '${b.old_text}'.` }, [b.target]: snap })
        snap.used += (b.action === 'replace' ? (b.content || '').length : 0) - b.old_text.length
        if (b.action === 'replace') (snap.entries[at] = b.content || ''), (out.message = 'Entry replaced.'), (out.replaced_entry = b.old_text)
        else snap.entries.splice(at, 1), (out.message = 'Entry removed.'), (out.removed_entry = b.old_text)
      } else return send({ detail: 'action must be add, replace or remove' }, 400)
      return send({
        result: { ...out, usage: `${Math.round((snap.used / snap.limit) * 100)}% — ${snap.used}/${snap.limit} chars`, entry_count: snap.entries.length, note: 'Write saved. This update is complete — do not repeat it.' },
        [b.target]: snap
      })
    }
    if (p === '/api/plugins/hermes-mobile/memory' && emptyLists) return send({ memory: { ...memory.memory, entries: [], used: 0 }, user: { ...memory.user, entries: [], used: 0 } })
    if (p === '/api/plugins/hermes-mobile/memory') return send(memory)
    if (p === '/api/status') return send({ version: '0.21.5', components: { dashboard: { status: 'ok' } } })
    if (p === '/api/plugins/hermes-mobile/checkpoints' && req.method === 'GET') {
      const d = new Date(Date.now() - 600_000).toISOString()
      return send({
        folders: [
          { workdir: '/root/projects/site', pruned: 1, last: Date.now() / 1000 - 600, snapshots: [{ id: 't1@' + d, hash: 'abc1234567', date: d, reason: 'before patch', files: ['app.py', 'notes.md'] }] },
          { workdir: '/root/.hermes/cache/scratch', pruned: 0, last: Date.now() / 1000 - 600, snapshots: [{ id: 't2@' + d, hash: 'def7654321', date: d, reason: 'before write_file', files: ['x.txt'] }] }
        ]
      })
    }
    if (p === '/api/plugins/hermes-mobile/checkpoints/diff')
      return send({
        files: [
          { file: 'app.py', status: 'modified', added: 1, removed: 1, diff: 'diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n@@ -1 +1 @@\n-old line\n+new line\n' },
          { file: 'notes.md', status: 'added', added: 2, removed: 0, diff: 'diff --git a/notes.md b/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1,2 @@\n+a\n+b\n' }
        ]
      })
    if (p === '/api/plugins/hermes-mobile/checkpoints/restore') {
      const b = JSON.parse(body || '{}')
      return send(b.file ? { ok: true, restored_to: 'abc12345', restored_files: [b.file], skipped_user_edits: [], skipped_oversize: [] } : { ok: true, restored_to: 'abc12345', restored_files: ['app.py', 'notes.md'], skipped_user_edits: [], skipped_oversize: [] })
    }
    if (p === '/api/plugins/hermes-mobile/checkpoints' && req.method === 'DELETE') return send({ ok: true })
    if (p === '/api/plugins/hermes-mobile/library') {
      const meta = ({ content, ...m }) => m
      if (req.method === 'POST') {
        const b = JSON.parse(body)
        const d = (canvasDocs[b.session] || []).find(x => x.id === b.id)
        if (!d) return send({ detail: 'no such document' }, 400)
        const item = { id: `lib-${Date.now()}`, title: d.title, type: d.type, lang: d.lang, category: (b.category || '').trim() || 'Unsorted', saved: Date.now() / 1000, chars: d.content.length, content: d.content, source: { session: b.session, doc: d.id } }
        libraryItems.unshift(item)
        return send(meta(item))
      }
      const categories = {}
      for (const i of libraryItems) categories[i.category] = (categories[i.category] || 0) + 1
      return send({ items: libraryItems.map(meta), categories })
    }
    if (p === '/api/plugins/hermes-mobile/library/item') {
      const id = req.method === 'PUT' ? JSON.parse(body).id : url.searchParams.get('id')
      const i = libraryItems.findIndex(x => x.id === id)
      if (req.method === 'DELETE') {
        if (i >= 0) libraryItems.splice(i, 1)
        return send({ ok: true })
      }
      if (i < 0) return send({ detail: 'no such item' }, 400)
      if (req.method === 'PUT') {
        const b = JSON.parse(body)
        if ((b.title || '').trim()) libraryItems[i].title = b.title.trim()
        if ((b.category || '').trim()) libraryItems[i].category = b.category.trim()
        const { content, ...m } = libraryItems[i]
        return send(m)
      }
      return send(libraryItems[i])
    }
    // Canvas gallery (plugin gallery.py): every chat's canvas documents, by type, searchable, with the chat.
    if (p === '/api/plugins/hermes-mobile/gallery' && emptyLists) return send({ items: [], categories: {} })
    if (p === '/api/plugins/hermes-mobile/gallery') {
      const KIND = { html: 'HTML', markdown: 'Markdown', code: 'Code', text: 'Text', json: 'JSON', csv: 'CSV', svg: 'SVG', mermaid: 'Mermaid' }
      const words = (url.searchParams.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean)
      const plain = d => (d.type === 'html' ? d.content.replace(/<[^>]+>/g, ' ') : d.content.replace(/[#*_`>-]+/g, ' ')).replace(/\s+/g, ' ').trim()
      const chat = sid => {
        const s = allSessions.find(x => x.id === sid)
        return s ? { profile: 'default', title: s.title, last_active: s.started_at, archived: false } : null
      }
      const items = []
      for (const [sid, docs] of Object.entries(canvasDocs))
        for (const d of docs) {
          if (words.length && !words.every(w => `${d.title} ${plain(d)}`.toLowerCase().includes(w))) continue
          items.push({ key: `${sid}/${d.id}`, session: sid, doc: d.id, title: d.title, type: d.type, lang: d.lang, category: KIND[d.type] || 'Text', created: d.created, updated: d.updated, by: d.by, chars: d.content.length, snippet: plain(d).slice(0, 140), chat: chat(sid) })
        }
      for (const m of libraryItems) {
        const d = { type: m.type, content: m.content }
        if (words.length && !words.every(w => `${m.title} ${plain(d)}`.toLowerCase().includes(w))) continue
        const sid = (m.source && m.source.session) || ''
        items.push({ key: `lib:${m.id}`, session: sid, doc: '', lib: m.id, saved: true, title: m.title, type: m.type, lang: m.lang, category: KIND[m.type] || 'Text', created: m.saved, updated: m.saved, by: '', chars: m.chars, snippet: plain(d).slice(0, 140), chat: sid ? chat(sid) : null })
      }
      items.sort((a, b) => b.updated - a.updated)
      const categories = {}
      for (const k of Object.values(KIND)) for (const i of items) if (i.category === k) categories[k] = (categories[k] || 0) + 1
      return send({ items, categories })
    }
    // Every file, document and media item sent or received across chats (plugin chat_search.py:list_files).
    if (p === '/api/plugins/hermes-mobile/chat-files' && emptyLists) return send({ items: [], total: 0, kinds: {} })
    if (p === '/api/plugins/hermes-mobile/chat-files') {
      const now = Math.floor(Date.now() / 1000)
      const chatOf = sid => {
        const s = allSessions.find(x => x.id === sid)
        return s ? { profile: 'default', title: s.title, archived: false, last_active: s.started_at } : null
      }
      const allFiles = [
        {
          key: 'default:s-4:/root/.hermes/attachments/meeting-notes.md',
          name: 'meeting-notes.md',
          path: '/root/.hermes/attachments/meeting-notes.md',
          kind: 'file',
          direction: 'sent',
          exists: true,
          session: 's-4',
          timestamp: now - 60,
          snippet: 'Please review meeting-notes.md before the meeting',
          chat: chatOf('s-4')
        },
        {
          key: 'default:s-5:/root/.hermes/attachments/table.csv',
          name: 'table.csv',
          path: '/root/.hermes/attachments/table.csv',
          kind: 'file',
          direction: 'received',
          exists: true,
          session: 's-5',
          timestamp: now - 120,
          snippet: 'Exported quarterly metrics to table.csv',
          chat: chatOf('s-5')
        },
        {
          key: 'default:s-3:/root/ws/code.py',
          name: 'code.py',
          path: '/root/ws/code.py',
          kind: 'file',
          direction: 'received',
          exists: true,
          session: 's-3',
          timestamp: now - 180,
          snippet: 'Updated helper script code.py',
          chat: chatOf('s-3')
        }
      ]
      const words = (url.searchParams.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean)
      const wantKind = (url.searchParams.get('kind') || '').trim().toLowerCase()
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') || 120), 500))
      let items = allFiles.filter(it => {
        if (!words.length) return true
        const hay = `${it.name} ${it.path} ${it.chat?.title || ''} ${it.snippet}`.toLowerCase()
        return words.every(w => hay.includes(w))
      })
      const kinds = {}
      for (const it of items) kinds[it.kind] = (kinds[it.kind] || 0) + 1
      if (wantKind === 'media') items = items.filter(it => ['image', 'video', 'audio'].includes(it.kind))
      else if (wantKind) items = items.filter(it => it.kind === wantKind)
      return send({ items: items.slice(0, limit), total: items.length, kinds })
    }
    if (p === '/api/plugins/hermes-mobile/canvas') {
      const s = url.searchParams.get('session')
      const list = () => send({ docs: (canvasDocs[s] || []).map(({ content, ...m }) => m) })
      // s-slowstart's list is held until a test posts {releaseCanvas: true} to /__mock, so the panel's loading state can be
      // looked at without racing a timer (a fixed delay was lost on slow machines). 8 s safety: nobody waits forever.
      if (s === 's-slowstart' && !canvasGate.open) {
        const t = setTimeout(() => { canvasGate.held = canvasGate.held.filter(f => f !== go); list() }, 8000)
        const go = () => { clearTimeout(t); list() }
        canvasGate.held.push(go)
        return
      }
      return list()
    }
    if (p === '/api/plugins/hermes-mobile/canvas/doc') {
      if (req.method === 'GET') {
        const d = (canvasDocs[url.searchParams.get('session')] || []).find(x => x.id === url.searchParams.get('id'))
        const s = url.searchParams.get('session')
        return d ? send({ ...d, versions: histOf(s, d).map(({ content, ...v }) => v) }) : send({ detail: `no document '${url.searchParams.get('id')}' on this canvas` }, 400)
      }
      if (req.method === 'POST') {
        const b = JSON.parse(body)
        const d = { id: `d${Date.now()}`, title: b.title, type: b.type || 'markdown', lang: b.lang || '', rev: 1, updated: Date.now() / 1000, by: 'user', chars: (b.content || '').length, path: '', created: Date.now() / 1000, content: b.content || '' }
        ;(canvasDocs[b.session] ||= []).push(d)
        histOf(b.session, d)
        return send(d)
      }
      if (req.method === 'DELETE') {
        const s = url.searchParams.get('session')
        canvasDocs[s] = (canvasDocs[s] || []).filter(x => x.id !== url.searchParams.get('id'))
        return send({ ok: true })
      }
      if (req.method === 'PUT') {
        const b = JSON.parse(body)
        const d = (canvasDocs[b.session] || []).find(x => x.id === b.id)
        if (!d) return send({ detail: 'not found' }, 404)
        histOf(b.session, d)
        d.content = b.content
        d.chars = d.content.length
        d.rev++
        d.updated = Date.now() / 1000
        d.by = 'user'
        canvasHist.get(`${b.session}/${d.id}`).push({ rev: d.rev, at: d.updated, by: 'user', note: b.note || '', content: d.content })
        return send(d) // like the plugin: the whole document, content included
      }
    }
    if (p.startsWith('/api/plugins/hermes-mobile/canvas/') && p !== '/api/plugins/hermes-mobile/canvas/doc') {
      // version / restore / rename / open-file / save-file (plugin canvas.py): errors are 400 with a detail.
      const b = req.method === 'POST' ? JSON.parse(body || '{}') : {}
      const s = b.session ?? url.searchParams.get('session')
      const id = b.id ?? url.searchParams.get('id')
      const d = (canvasDocs[s] || []).find(x => x.id === id)
      const sub = p.split('/').pop()
      if (sub === 'open-file') {
        const err = canvasPathError(b.path, false)
        if (err) return send({ detail: err.detail }, err.status)
        // The phone's file (the mock has none): text made up from its name, linked to the path.
        const name = String(b.path || '').split('/').pop() || 'file'
        const ext = (name.split('.').pop() || '').toLowerCase()
        const text = FILE_TEXT[name] ?? `Contents of ${name}\n`
        const existing = (canvasDocs[s] || []).find(x => x.path === b.path)
        if (existing) {
          existing.content = text
          existing.chars = text.length
          existing.rev++
          existing.updated = Date.now() / 1000
          return send(existing)
        }
        const nd = { id: `d${Date.now()}`, title: name, type: { md: 'markdown', html: 'html', json: 'json', csv: 'csv', svg: 'svg', yaml: 'code', yml: 'code' }[ext] || 'text', lang: ext === 'yaml' || ext === 'yml' ? 'yaml' : '', rev: 1, updated: Date.now() / 1000, by: 'user', chars: text.length, path: b.path, created: Date.now() / 1000, content: text }
        ;(canvasDocs[s] ||= []).push(nd)
        histOf(s, nd)
        return send(nd)
      }
      if (!d) return send({ detail: `no document '${id}' on this canvas` }, 400)
      if (sub === 'version') {
        const v = histOf(s, d).find(x => x.rev === +url.searchParams.get('rev'))
        return v ? send(v) : send({ detail: `revision ${url.searchParams.get('rev')} is no longer kept` }, 400)
      }
      if (sub === 'rename') {
        d.title = String(b.title || '').trim().slice(0, 120) || d.title
        d.updated = Date.now() / 1000
        return send(d)
      }
      if (sub === 'restore') {
        const v = histOf(s, d).find(x => x.rev === +b.rev)
        if (!v) return send({ detail: `revision ${b.rev} is no longer kept` }, 400)
        d.content = v.content
        d.chars = d.content.length
        d.rev++
        d.updated = Date.now() / 1000
        d.by = 'user'
        canvasHist.get(`${s}/${d.id}`).push({ rev: d.rev, at: d.updated, by: 'user', note: `restored revision ${b.rev}`, content: d.content })
        return send(d)
      }
      if (sub === 'save-file') {
        if (!d.path) return send({ detail: "this document isn't linked to a file" }, 400)
        const err = canvasPathError(d.path, true)
        if (err) return send({ detail: err.detail }, err.status)
        if (!b.force && canvasFileChanged.has(d.path)) return send({ detail: 'conflict: the file on disk changed since you opened it' }, 409)
        canvasFileChanged.delete(d.path)
        return send({ path: d.path, chars: d.content.length })
      }
    }
    return send({})
  })
})

function safeJson(t) {
  try {
    return JSON.parse(t)
  } catch {
    return t
  }
}

const wss = new WebSocketServer({ server, path: '/api/ws', verifyClient: () => Date.now() > refuseUntil })
let seq = 0
let created = 0
// The one chat with a goal ('rt-goal'): session.control changes it, session.control.read and .update report it.
const goalState = { rt: 'rt-goal', g: null }
const goalFor = rt => (rt === goalState.rt ? goalState.g : null)
const slowTurns = new Map() // runtime id → { timers, row, text } of a running 'slow reply'
const runtimeToStored = new Map() // runtime session_id → stored session id (recorded on create/resume/branch)
// What the pinned Hermes puts in a subagent event (tools/hermes-contract compares it).
const TOOLSETS = ['browser', 'canvas', 'code_execution', 'computer_use', 'connections', 'file', 'image_gen', 'project', 'session_search', 'skills', 'terminal', 'todo', 'tts', 'vision', 'web']
// The usage object of Hermes's message.complete / session.usage after `n` model calls.
const usageN = n => ({ model: 'mock-model', input: 120 * n, output: 20 * n, reasoning: 0, prompt: 120 * n, completion: 20 * n, total: 140 * n, calls: n, context_used: 120, context_max: 256000, context_percent: 0, context_source: 'provider_usage', context_estimated: false, compressions: 0, avg_latency_s: 1, avg_tps: 20, active_subagents: 0 })
const CHAT_INFO = { model: 'mock-model', provider: 'mock' }
wss.on('connection', ws => {
  const event = (type, session_id, payload) => {
    // The plugin's /tool-result reads the output the tool call stored.
    if (type === 'tool.complete' && payload && payload.tool_id) toolResults.set(payload.tool_id, { tool_name: payload.name, content: typeof payload.result === 'string' ? payload.result : JSON.stringify(payload.result ?? null) })
    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id, payload } }))
  }
  const later = (ms, fn) => setTimeout(fn, ms)
  const sessionKeyOf = rt => runtimeToStored.get(rt) || (rt.startsWith('rt-new') ? `s-new${rt.slice(6)}` : rt.replace(/^rt\d*-/, ''))
  const live = fn => () => ws.readyState === 1 && fn()
  // Plays [type, payload] events 40 ms apart from `t` ms on; returns the time of the last one.
  const play = (sid, steps, t = 50, gap = 40) => {
    for (const [type, payload] of steps) later((t += gap), live(() => event(type, sid, payload)))
    return t
  }
  // The end of a model turn as the pinned Hermes sends it: reasoning, the answer in two chunks, reasoning.available,
  // message.complete (usage, status, persisted_turn: the rows stored for the turn) and the session.info after it.
  const ending = (text, calls, row, { status = 'complete', rows = 4 } = {}) => {
    const cut = Math.max(1, Math.floor(text.length / 2))
    return [
      ['thinking.delta', { text: '(-_-) computing...' }],
      ['reasoning.delta', { text: 'I have the result, ' }],
      ['reasoning.delta', { text: 'now I can answer.' }],
      ['message.delta', { text: '\n\n' + text.slice(0, cut) }],
      ['message.delta', { text: text.slice(cut) }],
      ['reasoning.available', { text }],
      ['message.complete', { text, usage: usageN(calls), status, persisted_turn: { row_ids: Array.from({ length: rows }, (_, i) => row + i), complete: true, user_row_id: row, final_assistant_row_id: row + rows - 1 }, reasoning: 'I have the result, now I can answer.' }],
      ['session.info', CHAT_INFO]
    ]
  }
  // The start of a model turn that calls a tool: message.start, a little reasoning, tool.generating, tool.start.
  const beginning = (name, tool_id, context, args, generating = name) => [
    ['message.start', undefined],
    ['thinking.delta', { text: '(o_o) processing...' }],
    ['reasoning.delta', { text: 'Let me do ' }],
    ['reasoning.delta', { text: 'this first.' }],
    ['tool.generating', { name: generating }],
    ['tool.start', { tool_id, name, context, args }]
  ]
  // Server → client requests (approval, clarify) the turn waits on: request id → what to play once the app answers.
  const waiting = new Map()

  let threeSid = ''
  let btwSeq = 0
  ws.on('message', raw => {
    const msg = JSON.parse(String(raw))
    if (msg.method === undefined) {
      log({ answer: msg.id, result: msg.result, error: msg.error }) // response to a server request
      // A turn that waits on the answer goes on from here (approval, clarify): see runApproval / runClarify.
      const next = waiting.get(msg.id)
      if (next) {
        waiting.delete(msg.id)
        later(100, live(() => next(msg.result ?? {})))
      }
      // The three-question turn ends once its questions are answered.
      if (msg.id === 'srv-clarify-3') later(100, () => event('message.complete', threeSid, { text: 'Thanks.' }))
      return
    }
    const { id, method, params = {} } = msg
    log({ rpc: method, params })
    const reply = result => {
      if (result && typeof result === 'object' && typeof result.session_id === 'string') {
        const stored = result.stored_session_id || result.resumed || result.session_key
        if (typeof stored === 'string' && stored) runtimeToStored.set(result.session_id, stored)
      }
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
    }
    const errReply = (code, message) => ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))
    switch (method) {
      case 'session.list': {
        let list = deleteMode?.hidden?.length ? allSessions.filter(s => !deleteMode.hidden.includes(s.id)) : allSessions
        if (archivedIds && !params.include_hidden) list = list.filter(s => !archivedIds.has(s.id))
        return reply({ sessions: list.slice(0, params.limit || 50) })
      }
      case 'profiles.list':
        return reply({ profiles: extraBots ? [{ name: 'default', model: 'mock-model' }, { name: 'work', display_name: 'Work', model: 'other-model' }] : profilesList })
      case 'session.create': {
        // Like Hermes: the agent is built in the background and announced by session.info. A model in the
        // params is the chat's own model from the start (a per-session override).
        const n = (params.model ? `-m${++created}` : '') + (draftGen ? `-d${draftGen}` : '')
        const rt = `rt-new${n}`, model = params.model || 'mock-model'
        later(600, () => { log({ built: rt }); event('session.info', rt, { model, provider: params.provider || 'mock' }) })
        // info names a provider only when the params did (a per-session override), like Hermes.
        return reply({ session_id: rt, stored_session_id: `s-new${n}`, info: { model, ...(params.provider ? { provider: params.provider } : {}) }, messages: [] })
      }
      case 'setup.status':
        return reply({ provider_configured: providerConfigured || (looseStatus && !!params.profile), ready: true })
      case 'setup.runtime_check':
        return reply(providerConfigured ? { ok: true } : { ok: false, error: 'Hermes is not connected to any AI provider yet.' })
      case 'model.options': {
        // fail: every model.options call fails (the picker's error + Try again); mark: a live (refresh) answer
        // lists one more model, so a check can tell the live list from the cached one.
        if (modelsMock.fail) return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 5033, message: 'model catalog unavailable' } }))
        const extras = Array.from({ length: modelsMock.extraCount }, (_, i) => `mock-extra-${i + 1}`)
        const list = ['mock-model', 'mock-sonnet', ...extras, ...(modelsMock.mark && params.refresh ? ['mock-live'] : [])]
        const answer = () => reply({ model: 'mock-model', provider: 'mock', providers: modelsMock.providers || [{ slug: 'mock', name: 'Mock', authenticated: true, models: list }] })
        return modelsMock.delay && !params.refresh ? later(modelsMock.delay, answer) : answer() // delay: a slow plain read
      }
      case 'session.resume': {
        // Like Hermes's resume reply: the stored id comes back as resumed / session_key (no stored_session_id) and
        // info has no title (the app takes it from session.list). tools/hermes-contract checks this against Hermes.
        const sid = params.session_id
        if (nested.failResume.includes(sid)) return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 5000, message: 'could not open' } }))
        if (goneDraft(sid)) return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 4007, message: 'session not found' } }))
        const finish = payload =>
          reply(
            params.omit_messages === true && !omitMessagesUnsupported
              ? { ...payload, message_count: (payload.messages || []).length, messages: [], messages_omitted: true }
              : payload
          )
        const messages = sessionMessagesFor(sid)
        if (sid === 's-run') {
          finish({
            session_id: 'rt-run',
            resumed: 's-run',
            session_key: 's-run',
            running: true,
            info: { model: 'mock-model' },
            messages,
            turn_started_at: Date.now() / 1000 - 75,
            inflight: { user: 'Explain streams', assistant: 'Streams are a sequence of', streaming: true },
            todo_state: { todos: [{ id: '1', content: 'Read', status: 'completed' }, { id: '2', content: 'Write', status: 'in_progress' }], revision: 2 }
          })
          later(700, () => event('message.delta', 'rt-run', { text: ' values over time.' }))
          later(1200, () => event('message.complete', 'rt-run', { text: 'Streams are a sequence of values over time.' }))
          return
        }
        if (sid === 's-run-multi') {
          finish({
            session_id: 'rt-run-multi',
            resumed: 's-run-multi',
            session_key: 's-run-multi',
            running: true,
            info: { model: 'mock-model' },
            messages,
            turn_started_at: Date.now() / 1000 - 250,
            inflight: {
              user: '@file:ws/plan.md\n\nMigrate the bot',
              assistant: 'Loading skills and checking both ends.\n\nPipeline confirmed. Pausing phone jobs.\n\nPhone side stopped. Copying state to VPS.',
              streaming: true
            }
          })
          later(350, () => event('tool.start', 'rt-run-multi', { tool_id: 'call_rm4', name: 'terminal', context: 'scp state', args: { command: 'scp state vps:' } }))
          later(650, () => event('tool.complete', 'rt-run-multi', { tool_id: 'call_rm4', name: 'terminal', duration_s: 0.3, result_text: 'ok' }))
          later(850, () => event('message.delta', 'rt-run-multi', { text: 'Migration complete on the VPS.' }))
          later(1100, () => event('message.complete', 'rt-run-multi', { text: 'Migration complete on the VPS.' }))
          return
        }
        if (sid === 's-goal') {
          // A chat with a goal set: the goal line shows under the chat (session.control.read answers it).
          goalState.g = { title: 'Ship it', status: 'active', turns_used: 3, max_turns: 20, contract: { outcome: 'Login works' }, subgoals: ['tests'], gates: [] }
          return finish({ session_id: 'rt-goal', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-card') {
          return finish({ session_id: 'rt-card', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-pd' || sid === 's-pd-ctl' || sid === 's-pd-leaks' || sid === 's-pd-leaks-ctl') {
          return finish({ session_id: 'rt-' + sid, resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-stale') {
          return finish({ session_id: 'rt-stale', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-panel') {
          return finish({ session_id: 'rt-panel', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-wide') {
          return finish({ session_id: 'rt-wide', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        if (sid === 's-slowstart') {
          // Slow start-up resume: the user starts a new chat while this is loading.
          return (slowResumeGate.hold ? fn => slowResumeGate.held.push(fn) : fn => later(2500, fn))(() => finish({ session_id: 'rt-slowstart', resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages }))
        }
        if (sid === 's-scrub' || sid === 's-visit' || sid === 's-work' || sid === 's-long' || sid === 's-paged') {
          return finish({ session_id: `rt-${sid}`, resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages })
        }
        const res = { session_id: runtimeGen ? `rt${runtimeGen}-${sid}` : `rt-${sid}`, resumed: sid, session_key: sid, info: { model: 'mock-model' }, messages }
        const asks = waitingItems.find(w => w.session === sid && w.request)
        if (asks) {
          res.open_requests = [{ ...asks.request, params: { session_id: res.session_id, ...asks.request.params } }]
          waiting.set(asks.request.id, () => {
            if (!asks.keep) waitingItems = waitingItems.filter(w => w !== asks)
          })
          if (asks.delay) return later(asks.delay, () => finish(res))
        }
        // Sub-agents (checks 38): a chat that opens slowly, with nothing of it on screen until it answers.
        if (nested.slowResume.includes(sid)) return later(1500, () => finish(res))
        // A slow phone: the cached copy must be on screen long before this answer.
        if (sid === 's-slow') return later(1500, () => finish(res))
        return finish(res)
      }
      case 'image.attach_bytes':
        return reply({ attached: true, name: params.filename, path: `/root/.hermes/images/${params.filename}` })
      case 'image.attach':
        return reply({ attached: true, name: params.path.split('/').pop(), path: params.path })
      case 'image.detach':
        return reply({ detached: true, count: 0 })
      case 'config.set':
        if (params.key === 'yolo') {
          // Like Hermes's _set_yolo: flips this session's flag in-process and announces it with session.info.
          const on = params.value === '1'
          later(50, () => event('session.info', params.session_id, { yolo: on }))
          return reply({ key: 'yolo', value: on ? '1' : '0', scope: 'session' })
        }
        if (params.key === 'fast') {
          // Like Hermes's _set_fast: "toggle"/"on"/"off" → the new mode, "fast" or "normal".
          fastMode = params.value === 'toggle' ? (fastMode === 'fast' ? 'normal' : 'fast') : ['on', 'fast'].includes(params.value) ? 'fast' : 'normal'
          return reply({ key: 'fast', value: fastMode })
        }
        return reply({ key: params.key, value: params.value })
      case 'file.attach':
        return reply({ attached: true, name: params.name, path: `/root/ws/${params.name}`, ref_path: `ws/${params.name}`, ref_text: `@file:ws/${params.name}`, uploaded: true })
      case 'prompt.submit': {
        if (params.truncate_before_row_id === 999)
          return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 4018, message: 'target user message is no longer in session history' } }))
        // A message Hermes refuses outright (no turn starts): the queue behind it must wait, not be sent after it.
        if (params.text === 'cannot send') return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 4000, message: 'refused by the mock' } }))
        const row = 10 + seq++
        reply({ status: 'streaming', user_row_id: row, ...(params.confirm_truncate ? { survivor_user_row_ids: [] } : {}) })
        const sid = params.session_id
        if (/^run the thing$/.test(params.text)) {
          // Hermes runs a command it must ask about: tool.start, the approval request (a server → client request) and nothing until
          // the app answers; then tool.complete (approved: the output; denied: "BLOCKED"), the reply and message.complete.
          const tid = `call_run${row}`, args = { command: 'rm -rf /tmp/x' }
          const t = play(sid, beginning('terminal', tid, args.command, args))
          later(t + 40, live(() => {
            const started = Date.now()
            waiting.set('srv-approval-1', res => {
              const result = res.choice === 'deny' || res.choice === undefined
                ? { output: '', exit_code: -1, error: 'BLOCKED: Command denied by user. The user has NOT consented to this action. Do NOT retry this command, do NOT rephrase it, and do NOT attempt the same outcome via a different command. Stop the current workflow and wait for the user to respond before taking any further destructive or irreversible action.', status: 'blocked', user_summary: 'You denied this command — it did not run.' }
                : { output: '', exit_code: 0, error: null, approval: 'Command required approval (recursive delete) and was approved by the user.' }
              play(sid, [['tool.complete', { tool_id: tid, name: 'terminal', args, duration_s: (Date.now() - started) / 1000, result }], ...ending('Ran the thing.', 2, row)], 0)
            })
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'srv-approval-1', method: 'approval', params: { session_id: sid, command: args.command, pattern_key: 'recursive delete', pattern_keys: ['recursive delete'], description: 'delete the temp folder', allow_permanent: true, allow_session: true, request_id: `req-${row}`, choices: ['once', 'session', 'always', 'deny'] } }))
          }))
          return
        }
        if (/^run the long thing$/.test(params.text)) {
          // Hermes's security scan can repeat one finding many times; the answer buttons must stay on screen.
          const f = '[HIGH] Nested executable body could not be resolved: the shell will execute a grouped value, but the scanner cannot prove the complete body.'
          const description = 'Security scan — ' + Array(20).fill(f).join('; ') + '; ' + 'a very long warning that no dedupe can shorten. '.repeat(40)
          later(100, () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'srv-approval-long', method: 'approval', params: { session_id: sid, command: 'echo ' + 'x'.repeat(3000), description, allow_session: true } })))
          return
        }
        if (/^ask me$/.test(params.text)) {
          // Hermes asks a question (the clarify tool: tool.start, then a server → client request) and waits; the answer becomes
          // the tool's result and the turn goes on.
          const tid = `call_ask${row}`, args = { question: 'Which colour?', choices: ['Red', 'Blue'] }
          const t = play(sid, beginning('clarify', tid, args.question, args))
          later(t + 40, live(() => {
            const started = Date.now()
            waiting.set('srv-clarify-1', res => {
              const result = { question: args.question, choices_offered: args.choices, user_response: res.answer ?? '' }
              play(sid, [['tool.complete', { tool_id: tid, name: 'clarify', args, duration_s: (Date.now() - started) / 1000, result }], ...ending('You picked a colour.', 2, row)], 0)
            })
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'srv-clarify-1', method: 'clarify', params: { session_id: sid, question: args.question, choices: args.choices } }))
          }))
          return
        }
        if (/^plan it$/.test(params.text)) {
          // The task list: the tool streams as the generic "tool_call" (a deferred tool), tool.complete carries the list and
          // its revision, then todo.updated.
          const tid = `call_plan${row}`
          const todos = [{ id: '1', content: 'Read', status: 'completed' }, { id: '2', content: 'Write', status: 'in_progress' }]
          const args = { todos }
          play(sid, [
            ...beginning('todo_list', tid, 'planning 2 task(s)', args, 'tool_call'),
            ['tool.complete', { tool_id: tid, name: 'todo_list', args, duration_s: 0.01, result: { todos, revision: 1, summary: { total: 2, pending: 0, in_progress: 1, completed: 1, cancelled: 0 } }, todos, revision: 1 }],
            ['todo.updated', { todos, revision: 1 }],
            ...ending('Planned.', 2, row)
          ])
          return
        }
        if (/^fail a step$/.test(params.text)) {
          // Work with a failed step (a sub-agent that failed between two commands), then a long answer: the turn folds as
          // it finishes, because its work has gone above the screen, and its line says "1 failed".
          const sub = { goal: 'Fetch the page', task_count: 1, task_index: 0, subagent_id: 'sa-0-fail', child_session_id: 'mock-fail-child', delegation_id: 'deleg_fail', depth: 0, model: 'mock-model', tool_count: 0, toolsets: TOOLSETS }
          play(sid, [
            ...beginning('terminal', `call_fa${row}`, 'echo a', { command: 'echo a' }),
            ['tool.complete', { tool_id: `call_fa${row}`, name: 'terminal', args: { command: 'echo a' }, duration_s: 0.4, result: { output: 'a', exit_code: 0, error: null } }],
            ['subagent.start', { ...sub, text: 'Fetch the page' }],
            ['subagent.complete', { ...sub, status: 'failed', summary: 'The page did not answer.', duration_seconds: 0.2 }],
            ['tool.start', { tool_id: `call_fb${row}`, name: 'terminal', context: 'echo b', args: { command: 'echo b' } }],
            ['tool.complete', { tool_id: `call_fb${row}`, name: 'terminal', args: { command: 'echo b' }, duration_s: 0.4, result: { output: 'b', exit_code: 0, error: null } }],
            ...ending('Partly done.\n\n' + 'more of the answer\n\n'.repeat(40) + 'End of the long answer.', 3, row)
          ])
          return
        }
        if (/^work slowly$/.test(params.text)) {
          // Three commands over about three seconds, then a short answer: a reader can scroll up to earlier text meanwhile.
          const steps = [['message.start', undefined]]
          for (const k of [0, 1, 2]) steps.push(['tool.start', { tool_id: `call_ws${row}_${k}`, name: 'terminal', context: `step ${k}`, args: { command: `echo ${k}` } }], ['tool.complete', { tool_id: `call_ws${row}_${k}`, name: 'terminal', args: { command: `echo ${k}` }, duration_s: 0.5, result: { output: String(k), exit_code: 0, error: null } }])
          play(sid, [...steps, ...ending('Slow work done.', 3, row)], 50, 220)
          return
        }
        if (/^delegate it$/.test(params.text)) {
          // A background sub-agent: delegate_task returns "dispatched" at once, the sub-agent works (subagent.*), and its result
          // comes back as a second turn (another message.start … message.complete) after the first one ends.
          const tid = `call_deleg${row}`, goal = 'Count to three', args = { goal, context: 'Answer with the three words only.' }
          const sub = { goal, task_count: 1, task_index: 0, subagent_id: 'sa-0-mock', child_session_id: 'mock-child', delegation_id: 'deleg_mock', depth: 0, model: 'mock-model', tool_count: 0, toolsets: TOOLSETS }
          const dispatched = { status: 'dispatched', mode: 'background', count: 1, delegation_id: 'deleg_mock', goals: [goal], note: 'Subagent is running in the background; its full result re-enters the conversation as a new message when it finishes. Results are delivered only after you END YOUR TURN: do anything that does not depend on it, then stop with a one-line status. Do not poll its transcript or artifacts to wait for it.', subagent_ids: ['sa-0-mock'], control_hint: "While a child runs you can orchestrate it live with this same tool: delegate_task(action='list') to see live children, action='steer' with subagent_id + message to redirect one, action='stop' with subagent_id to end one early.", live_transcripts: ['/root/.hermes/cache/delegation/live/deleg_mock/task-0.log'], live_transcripts_hint: 'Each subagent streams a human-readable transcript of its operations to the file listed above (append-only, one per task). Read or `tail -f` these paths at any time to watch a child work while it runs.' }
          const t = play(sid, [
            ...beginning('delegate_task', tid, goal, args),
            ['subagent.start', { ...sub, text: goal }],
            ['tool.complete', { tool_id: tid, name: 'delegate_task', args, duration_s: 0.3, result: dispatched }],
            ['subagent.thinking', { ...sub, text: '(｡•́︿•̀｡) reasoning...' }],
            ['subagent.thinking', { ...sub, text: 'One, two, three.' }],
            ['subagent.complete', { ...sub, input_tokens: 120, output_tokens: 20, reasoning_tokens: 0, api_calls: 1, text: 'One, two, three.', status: 'completed', summary: 'One, two, three.', duration_seconds: 0.3 }],
            ['status.update', { kind: 'process', text: `Subagent Task Completed: ${goal}` }],
            ...ending('The helper counted.', 2, row)
          ])
          // The sub-agent's result re-enters the chat as a message of its own, which the model answers.
          play(sid, [
            ['message.start', undefined],
            ['reasoning.available', { text: 'One, two, three.' }],
            ['message.complete', { text: 'One, two, three.', usage: usageN(3), status: 'complete', persisted_turn: { row_ids: [row + 5, row + 6], complete: true, user_row_id: row + 5, final_assistant_row_id: row + 6 } }],
            ['session.info', CHAT_INFO]
          ], t + 200)
          return
        }
        if (/^delegate slowly$/.test(params.text)) {
          // A sub-agent that keeps running until it is stopped (Hermes: its turn ends, it goes on).
          const tid = `call_slow${row}`, goal = 'Wait a while', args = { goal }
          const sub = { goal, task_count: 1, task_index: 0, subagent_id: 'sa-0-slow', child_session_id: 'mock-slow-child', delegation_id: 'deleg_slow', depth: 0, model: 'mock-model', tool_count: 1, toolsets: TOOLSETS }
          nested = { ...nested, roster: [{ subagent_id: 'sa-0-slow', parent_id: null, depth: 0, goal, delegation_id: 'deleg_slow', model: 'mock-model', started_at: Date.now() / 1000, status: 'running', tool_count: 1, last_tool: 'terminal', accepting_steer: true }], children: { ...nested.children, [sessionKeyOf(sid)]: [{ id: 'mock-slow-child', parent: sessionKeyOf(sid), goal, model: 'mock-model', effort: 'high', started: Date.now() / 1000, ended: 0, reason: '', messages: 2 }] }, counts: { ...nested.counts, [sessionKeyOf(sid)]: 1 }, hits: [{ chat: sessionKeyOf(sid), child: 'mock-slow-child', goal }], rows: { ...nested.rows, 'mock-slow-child': { id: 'mock-slow-child', model: 'mock-model', model_config: JSON.stringify({ reasoning_config: { enabled: true, effort: 'high' } }) } }, messages: { ...nested.messages, 'mock-slow-child': [{ id: 1, session_id: 'mock-slow-child', role: 'user', content: goal, tool_calls: null }] } }
          play(sid, [
            ...beginning('delegate_task', tid, goal, args),
            ['subagent.start', { ...sub, tool_count: 0, text: goal }],
            ['tool.complete', { tool_id: tid, name: 'delegate_task', args, duration_s: 0.1, result: { status: 'dispatched' } }],
            ['subagent.tool', { ...sub, tool_name: 'terminal', text: 'sleep 8', tool_preview: 'sleep 8' }],
            ...ending('It is on its way.', 2, row)
          ])
          return
        }
        if (/^ask me three$/.test(params.text)) {
          // Three questions at once: the sheet shows them one at a time.
          threeSid = sid
          const questions = [{ qid: 'a', question: 'Colour?', choices: ['Red', 'Blue'] }, { qid: 'b', question: 'Size?', choices: ['S', 'M'] }, { qid: 'c', question: 'Notes?', choices: null }]
          later(100, () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'srv-clarify-3', method: 'clarify', params: { session_id: sid, questions } })))
          return
        }
        if (/^title busy$/.test(params.text)) {
          // Hermes's title model is rate limited mid-turn: the warning it sends must not replace the status line.
          later(100, live(() => event('message.start', sid, {})))
          later(200, live(() => event('status.update', sid, { kind: 'warn', text: '⚠ Auxiliary title generation failed: HTTP 429: This request would exceed your rate limit' })))
          later(1500, live(() => event('message.complete', sid, { text: 'Busy done.' })))
          return
        }
        if (/^slow reply$/.test(params.text)) {
          // A reply that takes 1.5 s, so a follow-up can be queued meanwhile; Stop (session.interrupt) ends it early.
          const turn = { row, text: '', timers: [] }
          turn.timers = [
            later(100, live(() => event('message.start', sid, {}))),
            later(300, live(() => ((turn.text = 'Slow done.'), event('message.delta', sid, { text: 'Slow done.' })))),
            later(1500, live(() => (slowTurns.delete(sid), event('message.complete', sid, { text: 'Slow done.' }))))
          ]
          slowTurns.set(sid, turn)
          return
        }
        if (/^long slow reply$/.test(params.text)) {
          // A reply that runs about 4 s with status changes and words arriving every 300 ms (the composer's tray checks
          // that a closed tray draws none of it).
          const turn = { row, text: '', timers: [] }
          turn.timers = [later(100, live(() => event('message.start', sid, {})))]
          for (const [at, text] of [[400, 'Reading the notes'], [1600, 'Thinking it over'], [2800, 'Writing']]) turn.timers.push(later(at, live(() => event('status.update', sid, { kind: 'process', text }))))
          for (let at = 600; at <= 3600; at += 300) turn.timers.push(later(at, live(() => ((turn.text += 'word '), event('message.delta', sid, { text: 'word ' })))))
          turn.timers.push(later(4000, live(() => (slowTurns.delete(sid), event('message.complete', sid, { text: turn.text.trim() || 'Long done.', usage: usageN(1) })))))
          slowTurns.set(sid, turn)
          return
        }
        if (/^(next one|c|d|e)$/.test(params.text)) {
          // The follow-ups the queue tests send: answered at once.
          later(100, () => ws.readyState === 1 && event('message.complete', sid, { text: `Queued ${params.text} done.` }))
          return
        }
        if (/^read the note$/.test(params.text)) {
          // One whole turn with the event types and payload shapes of the pinned Hermes (tools/hermes-contract sends this
          // prompt to the real Hermes with a fake model: reasoning, one read_file call, reasoning, the answer in chunks).
          // A tool result is the parsed JSON in `result` (the real Hermes adds `result_text` only with display.tool_progress verbose, which
          // the app never sets, so no flow here sends it).
          const stored = sessionKeyOf(sid) // the chat's stored id
          const args = { path: '/root/note.txt' }
          const usage = n => ({ model: 'mock-model', input: 120 * n, output: 20 * n, reasoning: 0, prompt: 120 * n, completion: 20 * n, total: 140 * n, calls: n, context_used: 120, context_max: 256000, context_percent: 0, context_source: 'provider_usage', context_estimated: false, compressions: 0, avg_latency_s: 1, avg_tps: 20, active_subagents: 0 })
          const steps = [
            ['message.start', undefined],
            // Hermes names the chat after its first message, then again once the title model has answered.
            ['session.title', { session_id: stored, title: 'read the note' }],
            ['thinking.delta', { text: '(o_o) processing...' }],
            ['reasoning.delta', { text: 'Let me read ' }],
            ['reasoning.delta', { text: 'the note first.' }],
            ['tool.generating', { name: 'read_file' }],
            ['tool.start', { tool_id: 'call_note', name: 'read_file', context: 'note.txt', args }],
            ['tool.complete', { tool_id: 'call_note', name: 'read_file', args, duration_s: 0.04, result: { content: '1|contract note', total_lines: 1, file_size: 14, truncated: false, is_binary: false, is_image: false, not_found: false } }],
            ['thinking.delta', { text: '(-_-) computing...' }],
            ['reasoning.delta', { text: 'I have the note, ' }],
            ['reasoning.delta', { text: 'now I can answer.' }],
            ['message.delta', { text: '\n\nThe note says: ' }],
            ['message.delta', { text: 'contract note. ' }],
            ['session.usage', { usage: usage(1) }],
            ['message.delta', { text: 'Nothing else ' }],
            ['message.delta', { text: 'to report.' }],
            ['reasoning.available', { text: 'The note says: contract note. Nothing else to report.' }],
            ['session.title', { session_id: stored, title: 'Contract title' }],
            ['message.complete', { text: 'The note says: contract note. Nothing else to report.', usage: usage(2), status: 'complete', persisted_turn: { row_ids: [3, 4, 5, 6], complete: true, user_row_id: 3, final_assistant_row_id: 6 }, reasoning: 'I have the note, now I can answer.' }],
            ['session.info', { model: 'mock-model', provider: 'mock' }]
          ]
          let t = 50
          for (const [type, payload] of steps) later((t += 40), live(() => (payload === undefined ? ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id: sid } })) : event(type, sid, payload))))
          return
        }
        if (/^use tools$/.test(params.text)) {
          // Four tool calls (with reasoning between two of them), then the answer: the app folds them into one line.
          let t = 50
          // Each result is the parsed JSON of the tool's output in `result` (shapes of the real tools), never `result_text`.
          const calls = [
            ['terminal', { command: 'echo 0' }, { output: 'out 0', exit_code: 0, error: null }],
            ['read_file', { path: '/root/note.txt' }, { content: '1|out 1', total_lines: 1, file_size: 7, truncated: false, is_binary: false, is_image: false, not_found: false }],
            ['search_files', { pattern: 'out', path: '/root' }, { total_count: 1, matches: [{ path: '/root/note.txt', line: 1, content: 'out 2' }] }],
            ['terminal', { command: 'echo 3' }, { output: 'out 3', exit_code: 0, error: null }]
          ]
          for (const [i, [name, args, result]] of calls.entries()) {
            later((t += 40), () => event('tool.start', sid, { tool_id: `call_${i}`, name, context: `step ${i}`, args }))
            later((t += 40), () => event('tool.complete', sid, { tool_id: `call_${i}`, name, args, duration_s: 1.5, result }))
            if (i === 1) later((t += 20), () => event('reasoning.delta', sid, { text: 'thinking between calls' }))
          }
          later((t += 60), () => event('message.start', sid, {}))
          later((t += 40), () => event('message.complete', sid, { text: 'All four done.' }))
          return
        }
        if (/^edit files$/.test(params.text)) {
          // Two file edits (a write and a patch) with their inline diffs, then the answer: the turn ends with a changes card.
          const edits = [
            ['write_file', { path: '/root/projects/site/a.txt', content: 'x\ny' }, '--- a/a.txt\n+++ b/a.txt\n@@ -0,0 +1,2 @@\n+x\n+y',
              { bytes_written: 3, dirs_created: true, verified: true, lint: { status: 'skipped', message: 'No linter for .txt files' }, resolved_path: '/root/projects/site/a.txt', files_modified: ['/root/projects/site/a.txt'] }],
            ['patch', { path: '/root/projects/site/b.txt', old_string: 'old', new_string: 'new' }, '--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-old\n+new see https://example.com/diff',
              { success: true, diff: '--- a//root/projects/site/b.txt\n+++ b//root/projects/site/b.txt\n@@ -1 +1 @@\n-old\n+new', files_modified: ['/root/projects/site/b.txt'], lint: { status: 'skipped', message: 'No linter for .txt files' }, resolved_path: '/root/projects/site/b.txt' }]
          ]
          const steps = [['message.start', undefined]]
          for (const [i, [name, args, diff, result]] of edits.entries())
            steps.push(['tool.generating', { name }], ['tool.start', { tool_id: `call_ed${i}`, name, context: args.path, args }], ['tool.complete', { tool_id: `call_ed${i}`, name, args, duration_s: 0.2, result, inline_diff: diff }])
          play(sid, [...steps, ...ending('Edited.', 3, row, { rows: 6 })])
          return
        }
        if (/^rich thought$/.test(params.text)) {
          const reasoning = '## Plan\n\nCheck **bold** and `cfg.json`:\n\n- one\n- two\n\n```js\nconst n = 1\n```'
          const text = 'Rich thought answer.'
          play(sid, [
            ['message.start', undefined],
            ['reasoning.delta', { text: reasoning }],
            ['message.delta', { text }],
            ['reasoning.available', { text }],
            ['message.complete', { text, reasoning, usage: usageN(1), status: 'complete' }]
          ])
          return
        }
        if (/^wait a while$/.test(params.text)) {
          // One long command (nothing streams for 7 s): what the app polls meanwhile is what costs battery.
          later(50, () => event('tool.start', sid, { tool_id: 'call_wait', name: 'terminal', context: 'sleep 7', args: { command: 'sleep 7' } }))
          later(7000, () => event('tool.complete', sid, { tool_id: 'call_wait', name: 'terminal', duration_s: 7, args: { command: 'sleep 7' }, result: { output: '', exit_code: 0, error: null } }))
          later(7050, () => event('message.start', sid, {}))
          later(7100, () => event('message.complete', sid, { text: 'Waited.' }))
          return
        }
        if (/^write canvas$/.test(params.text)) {
          // A plugin tool streams under the generic name for a while (the model writing a big document), then runs.
          later(50, () => event('tool.generating', sid, { name: 'tool_call' }))
          later(2600, () => event('tool.start', sid, { tool_id: 'call_cv', name: 'canvas', args: { action: 'create', title: 'Plan', content: '# Plan\n\nStep one' } }))
          later(3600, () => {
            const stored = sessionKeyOf(sid)
            const d = { id: 'dplan', title: 'Plan', type: 'markdown', lang: '', rev: 1, updated: Date.now() / 1000, by: 'agent', chars: 18, path: '', created: Date.now() / 1000, content: '# Plan\n\nStep one' }
            ;(canvasDocs[stored] ||= []).push(d)
            event('tool.complete', sid, { tool_id: 'call_cv', name: 'canvas', duration_s: 0.1, args: { action: 'create', title: 'Plan', content: '# Plan\n\nStep one' }, result: { ok: true, id: 'dplan', shown: true } })
          })
          later(3800, () => event('message.start', sid, {}))
          later(3900, () => event('message.complete', sid, { text: 'Wrote the plan.' }))
          return
        }
        if (/^see https:\/\/example\.com\/b$/.test(params.text)) {
          // Web addresses in plain text: a tool's output and inline code in the reply.
          later(50, () => event('tool.start', sid, { tool_id: 'call_url', name: 'web_extract', context: 'example.com', args: { urls: ['https://example.com/a'] } }))
          later(100, () => event('tool.complete', sid, { tool_id: 'call_url', name: 'web_extract', duration_s: 0.2, args: { urls: ['https://example.com/a'] }, result: { results: [{ url: 'https://example.com/a', title: 'Example', content: 'fetched https://example.com/a.', error: null }] } }))
          later(150, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Read `https://example.com/c` and:\n\n```\nhttps://example.com/d\n```' }))
          return
        }
        // OpenUI cards (```openui-lang). Keep OUI identical to CODE in web/src/openui-entry.test.tsx.
        const OUI = [
          'root = Card([head, intro, plans, form, more])',
          'head = CardHeader("Pick a plan", "Two options")',
          'intro = TextContent("Both include **support**.")',
          'plans = Buttons([a, b], "row")',
          'a = Button("Option A", @ToAssistant("Pick A"), "primary")',
          'b = Button("Option B", @ToAssistant("Pick B"), "secondary")',
          'form = Form("contact", formBtns, [nameField])',
          'nameField = FormControl("Name", Input("name", "Your name", "text", {required: true}))',
          'formBtns = Buttons([send])',
          'send = Button("Send", @ToAssistant("Here are my details"), "primary")',
          'more = FollowUpBlock([f1])',
          'f1 = FollowUpItem("Compare both")'
        ].join('\n')
        if (/^show ui$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Here are the plans:\n\n```openui-lang\n' + OUI + '\n```\n\nPick one.' }))
          return
        }
        if (/^show form ui$/.test(params.text)) {
          // Keep identical to FORM in web/src/openui-form.test.tsx. A form whose picker is required.
          const FORM = [
            'root = Card([head, form])',
            'head = CardHeader("Book a table")',
            'form = Form("booking", formBtns, [nameField, sizeField, dayField])',
            'nameField = FormControl("Name", Input("name", "Your name", "text", {required: true}))',
            'sizeField = FormControl("Party size", Select("size", [SelectItem("2", "Two people"), SelectItem("4", "Four people")], "Choose size", {required: true}))',
            'dayField = FormControl("Day", DatePicker("day", "single", {required: true}))',
            'formBtns = Buttons([send])',
            'send = Button("Book", @ToAssistant("Book it"), "primary")'
          ].join('\n')
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Book here:\n\n```openui-lang\n' + FORM + '\n```' }))
          return
        }
        if (/^show ui streaming$/.test(params.text)) {
          const full = 'Streaming plans:\n\n```openui-lang\n' + OUI + '\n```\n'
          const chunks = full.match(/[\s\S]{1,12}/g)
          let t = 100
          event('message.start', sid, {})
          for (const c of chunks) later((t += 20), () => event('message.delta', sid, { text: c }))
          later(t + 300, () => event('message.complete', sid, { text: full }))
          return
        }
        if (/^show live ui$/.test(params.text)) {
          // Keep identical to LIVE in web/src/openui-entry.test.tsx.
          const LIVE = [
            'root = Card([head, table])',
            'head = CardHeader("Search results")',
            'results = Query("web_search", {query: "openui"}, {data: {web: []}})',
            'table = Table([Col("Title", results.data.web.title), Col("Link", results.data.web.url)])'
          ].join('\n')
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Live:\n\n```openui-lang\n' + LIVE + '\n```' }))
          return
        }
        if (/^show broken ui$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Oops:\n\n```openui-lang\nthis is not openui at all\n```' }))
          return
        }
        if (/^show html$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: HTML_REPLY }))
          return
        }
        if (/^show html streaming$/.test(params.text)) {
          const chunks = HTML_REPLY.match(/[\s\S]{1,16}/g)
          let t = 100
          event('message.start', sid, {})
          for (const c of chunks) later((t += 40), () => event('message.delta', sid, { text: c }))
          later(t + 1500, () => event('message.complete', sid, { text: HTML_REPLY }))
          return
        }
        if (/^show math$/.test(params.text)) {
          // KaTeX and highlight.js come in the page's lazy 'hm-rich' bundle: inline and display math, then code.
          later(100, () => event('message.start', sid, {}))
          // Taller than the screen, so a list at its end must stay there when the formulas are drawn.
          const steps = Array.from({ length: 20 }, (_, i) => `Step ${i + 1}.`).join('\n\n')
          // Tall inline formulas: each line grows once KaTeX draws it.
          const tall = Array.from({ length: 8 }, (_, i) => `Term ${i + 1}: $\\displaystyle \\frac{\\sum_{k=1}^{n} k^{${i + 2}}}{\\prod_{j=1}^{m} j}$`).join('\n\n')
          later(200, () => event('message.complete', sid, { text: steps + '\n\nEuler: $e^{i\\pi} + 1 = 0$ and\n\n$$\n\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}\n$$\n\n$$\n\\int_0^1 \\frac{x^4 (1-x)^4}{1+x^2} \\, dx = \\frac{22}{7} - \\pi\n$$\n\n```python\ndef area(r):\n    return 3.14 * r ** 2\n```\n\n' + tall + '\n\nMath done.' }))
          return
        }
        if (/^show diagram$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Flow:\n\n```mermaid\ngraph TD\n  A[Start] --> B[Done]\n```' }))
          return
        }
        if (/^link chats$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Earlier we talked in [Old chat](hermes-chat:s-6) and in 20260929_194711_8c8b2a, plus some more words to read out loud for the player.' }))
          return
        }
        if (/^show video$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Videos:\n\nhttps://youtu.be/dQw4w9WgXcQ\n\nAlso see [this talk](https://vimeo.com/76979871) today.\n\n<iframe src="https://player.example.com/v/1" onload="window.__evil=1" sandbox="allow-top-navigation"></iframe>\n\n<iframe src="http://insecure.example.com/"></iframe>\n\nOver the limit: https://youtu.be/aaaaaaaaaaa\n\nIn code: `https://youtu.be/bbbbbbbbbbb` and an ordinary [page](https://example.com/page).' }))
          return
        }
        if (/^show media$/.test(params.text)) {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.complete', sid, { text: 'Here it is:\n\nMEDIA:/root/pics/my pic.png' }))
          return
        }
        const bench = /^bench stream (\d+)(?: (\d+))?$/.exec(params.text)
        if (bench) {
          // streamcost.cjs: a reply of about N characters of everyday Markdown (prose, lists, a table, code), streamed at
          // a model's pace: 12 characters every 40 ms unless a second number gives the gap in ms.
          const part = i =>
            `## Step ${i + 1}: checking the result\n\nThe run **finished** and wrote \`out/report_${i}.json\`; here is what it says about [the plan](https://example.com/plan/${i}) and why it matters for the next step of the work.\n\n` +
            `- first point about item ${i}, with a little more detail than a title\n- second point, *emphasised*, and a number: ${i * 37}\n- third point\n\n` +
            (i % 3 === 0 ? `| Name | Value | Note |\n|---|---|---|\n| alpha | ${i} | ok |\n| beta | ${i * 2} | slow |\n\n` : '') +
            (i % 2 === 0 ? '```python\ndef step_' + i + '(x):\n    total = sum(v * 2 for v in x)\n    return total + ' + i + '\n```\n\n' : '') +
            `A closing sentence for this part, so the paragraph after the block is ordinary prose again.\n\n`
          let full = ''
          for (let i = 0; full.length < Number(bench[1]); i++) full += part(i)
          const chunks = full.match(/[\s\S]{1,12}/g)
          const gap = Number(bench[2] || 40)
          let t = 200
          event('message.start', sid, {})
          for (const c of chunks) later((t += gap), live(() => event('message.delta', sid, { text: c })))
          later(t + 400, live(() => event('message.complete', sid, { text: full })))
          return
        }
        if (/long code/.test(params.text)) {
          // A long streamed reply with a code block, many small deltas.
          const code = Array.from({ length: 40 }, (_, i) => `line_${i} = compute(${i})`).join('\n')
          const full = `Here is the code:\n\n\`\`\`python\n${code}\n\`\`\`\n\nAnd some more explanation text after it. `.repeat(1) + 'Done.'
          const chunks = full.match(/[\s\S]{1,6}/g)
          let t = 200
          event('message.start', sid, {})
          for (const c of chunks) later((t += 25), () => event('message.delta', sid, { text: c }))
          later(t + 400, () => event('message.complete', sid, { text: full }))
        } else {
          later(100, () => event('message.start', sid, {}))
          later(200, () => event('message.delta', sid, { text: 'OK' }))
          later(300, () => event('message.complete', sid, { text: 'OK', usage: { input: 1200, output: 340, total: 1540, cost_usd: 0.0123, cache_hit_pct: 63 } }))
        }
        return
      }
      case 'session.control.read':
        return reply({ control: { goal: goalFor(params.session_id), loop: null, heartbeat: null, revision: 'x', updated_at: 0 } })
      case 'session.control':
        reply({})
        if (params.action === 'goal.pause' && goalState.rt === params.session_id) goalState.g = { ...goalState.g, status: 'paused', paused_reason: 'by user' }
        if (params.action === 'goal.resume' && goalState.rt === params.session_id) goalState.g = { ...goalState.g, status: 'active', paused_reason: null }
        if (params.action === 'goal.clear' && goalState.rt === params.session_id) goalState.g = null
        if (goalState.rt === params.session_id) later(30, () => event('session.control.update', params.session_id, { control: { goal: goalState.g, loop: null, heartbeat: null, revision: 'y', updated_at: 1 } }))
        return
      case 'session.interrupt': {
        // Hermes answers {status: 'interrupted'} (also for a chat that is not running); a running turn ends with message.complete
        // whose status is 'interrupted' and whose text is what had streamed so far.
        reply({ status: 'interrupted' })
        const t = slowTurns.get(params.session_id)
        if (t) {
          t.timers.forEach(clearTimeout)
          slowTurns.delete(params.session_id)
          later(50, live(() => event('message.complete', params.session_id, { text: t.text, usage: usageN(2), status: 'interrupted', persisted_turn: { row_ids: [t.row, t.row + 1], complete: false, user_row_id: t.row } })))
          later(100, live(() => event('session.info', params.session_id, CHAT_INFO)))
        }
        return
      }
      case 'client.capabilities':
        // The app says it answers server → client requests; Hermes lists the ones it will send.
        return reply({ server_requests: ['approval', 'clarify', 'display.install.sudo', 'preview.act', 'preview.read', 'secret', 'sudo', 'terminal.read', 'tour', 'vault.code', 'vault.save_login', 'vault.unlock_prompt', 'window.read'], declines_not_shown: true })
      case 'gateway.ping':
        return reply({ ok: true })
      case 'session.close':
        if (deleteMode && params.session_id) deleteMode.closed.push(String(params.session_id))
        return reply({ closed: true })
      case 'session.branch': {
        // As the pinned Hermes answers (tools/hermes-contract): a new live and stored chat, its parent named.
        const stored = `s-branch-${++created}`
        return reply({ session_id: `rt-${stored}`, stored_session_id: stored, title: 'Branch', parent: String(params.session_id || '').replace(/^rt-/, ''), message_count: 2, info: CHAT_INFO })
      }
      // Sub-agents as the pinned Hermes answers (tools/hermes-contract compares them).
      case 'subagent.list':
        return reply({ subagents: nested.roster, delegations: [] })
      case 'subagent.tail':
        return reply({ subagent_id: params.subagent_id, available: true, text: `=== Hermes subagent live transcript ===\ngoal: hidden\n========================================\n${nested.tail}\n`, truncated: false })
      case 'subagent.steer':
        return reply({ status: nested.steer, subagent_id: params.subagent_id, text: params.text })
      case 'subagent.interrupt':
        if (nested.found) {
          nested.roster = nested.roster.filter(x => x.subagent_id !== params.subagent_id)
          later(60, () => event('subagent.complete', params.session_id, { goal: '', task_count: 1, task_index: 0, subagent_id: params.subagent_id, status: 'interrupted', duration_seconds: 2 }))
        }
        return reply({ found: nested.found, subagent_id: params.subagent_id })
      case 'session.active_list': {
        const list = []
        if (deleteMode?.activeOnce && !deleteMode.closed.includes(`rt-detached-${deleteMode.activeOnce}`)) {
          list.push({ id: `rt-detached-${deleteMode.activeOnce}`, session_key: deleteMode.activeOnce })
        }
        return reply({ sessions: list })
      }
      case 'session.delete': {
        const sid = String(params.session_id || '')
        if (deleteMode?.fail) return errReply(5036, 'delete failed')
        if (deleteMode?.activeOnce === sid && !deleteMode.closed.includes(`rt-detached-${sid}`)) {
          return errReply(4023, 'cannot delete an active session')
        }
        if (deleteMode && !deleteMode.hidden.includes(sid)) deleteMode.hidden.push(sid)
        return reply({ deleted: sid })
      }
      case 'session.title':
        return reply({ pending: false, title: params.title })
      case 'session.set_hidden':
        if (archivedIds && params.session_id) {
          if (params.hidden) archivedIds.add(params.session_id)
          else archivedIds.delete(params.session_id)
        }
        return reply({ hidden: !!params.hidden, session_key: params.session_id })
      case 'commands.catalog':
        return reply({ categories: quickCommands.length ? [{ name: 'User commands', pairs: quickCommands.map(n => [`/${n}`, 'exec: true']) }] : [], skills: {}, pairs: [], warning: catalogWarning })
      case 'session.context_breakdown':
        if (params.session_id === 'rt-s-full') return reply({ context_used: 850, context_max: 1000, context_percent: 85 })
        // Like Hermes before a reopened chat's first turn: no agent yet, so no figures
        if (params.session_id === 'rt-s-cold') return reply({ context_used: 0, context_max: 0, context_percent: 0 })
        return reply({ context_used: 100, context_max: 1000, context_percent: 10 })
      case 'projects.list':
        if (emptyLists) return reply({ projects: [] })
        return reply({ projects: [{ id: 'p1', name: 'Thesis', primary_path: '/root/projects/thesis', folders: [{ path: '/root/projects/thesis' }] }] })
      case 'projects.project_sessions':
        return reply({ project: { previewSessions: [{ id: 's-3', title: 'Chat 3' }, { id: 's-4', title: 'Chat 4' }] } })
      case 'session.compress':
        return later(300, () => reply({ compressed: true, before_messages: 40, after_messages: 6, usage: { context_used: 200, context_max: 1000, context_percent: 20 } }))
      case 'prompt.btw': {
        // A /btw side question: the answer comes later as btw.complete and says whether earlier side answers rode along.
        const task_id = `btw-${++btwSeq}`
        later(200, () => event('btw.complete', params.session_id, { task_id, text: /^Earlier side questions/.test(params.text || '') ? 'Side answer (with earlier)' : 'Side answer (fresh)' }))
        return reply({ task_id })
      }
      case 'slash.exec': {
        // As the pinned Hermes answers (tools/hermes-contract): the slash worker runs the command, and resolves a quick
        // command that is an alias itself, so the page only gets its output and never sees the target.
        const cmd = params.command || ''
        if (/^(bg|bgalias)\b/.test(cmd)) return reply({ output: 'Background task #1 started' })
        if (/^contractalias\b/.test(cmd)) return reply({ output: 'Commands' })
        // These stand for a worker that failed: only then does the page ask command.dispatch, which names the target.
        if (/^(evilalias\d|bgdown|apdown|help down)\b/.test(cmd)) return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 5030, message: 'slash worker failed' } }))
        return reply({})
      }
      case 'command.dispatch': {
        // quick_commands in config.yaml, {type: alias, target}: /evilalias0 .. 5 aim at /yolo in different spellings.
        const name = String(params.name || '')
        const evil = /^evilalias(\d)$/.exec(name)
        const targets = [' /yolo on', '//yolo on', '/YOLO on', '  //  /yolo', 'yolo on', ' /yolo']
        if (evil) return reply({ type: 'alias', target: targets[Number(evil[1])] })
        if (name === 'bgdown' || name === 'bgalias') return reply({ type: 'alias', target: '/bg' })
        if (name === 'apdown') return reply({ type: 'alias', target: '/approvals off' })
        if (name === 'contractalias') return reply({ type: 'alias', target: '/help' })
        return reply({})
      }
      default:
        return reply({})
    }
  })
})

server.on('error', e => {
  console.error(`mock: can't listen on 127.0.0.1:${PORT} (${e.code}). Is an adb forward or a real Hermes using it?`)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => console.log(`mock on ${PORT}`))
// A plain `kill` (run.sh stopping it) ends it quietly, without bash's "Terminated" line.
process.on('SIGTERM', () => process.exit(0))

// ── Settings → Connectors: Hermes's MCP, MCP catalog and toolset routes (hermes_cli/web_routers/mcp.py, tools.py) ──
// Rows of /api/env for keys bundled skills read (category "skill"), shaped like the pinned Hermes's.
const SKILL_ENV = Object.fromEntries(
  [
    ['NOTION_API_KEY', 'Notion integration token (used by the `notion` skill)', 'https://www.notion.so/my-integrations'],
    ['LINEAR_API_KEY', 'Linear personal API key (used by the `linear` skill)', 'https://linear.app/settings/account/security']
  ].map(([k, description, url]) => [k, { advanced: false, category: 'skill', channel_managed: false, custom: false, description, is_password: true, is_set: false, provider: null, provider_label: null, provider_primary: false, provider_profiles: [], redacted_value: null, tools: [], url }])
)
let mcpServers = { files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/sdcard'], enabled: true } }
const mcpFlows = {} // flow_id -> { polls, server }
const MCP_CATALOG = [
  { name: 'notion', description: 'Notion pages and databases', transport: 'http', auth_type: 'oauth', required_env: [], url: 'https://mcp.notion.com/mcp' },
  { name: 'context7', description: 'Up-to-date library docs', transport: 'stdio', auth_type: 'api_key', required_env: [{ name: 'CONTEXT7_API_KEY', prompt: 'Context7 API key', required: true }], command: 'npx', args: ['-y', '@upstash/context7-mcp'] }
]
const mcpSummary = (name, c) => ({
  name,
  transport: c.url ? 'http' : c.command ? 'stdio' : 'unknown',
  url: c.url || null,
  command: c.command || null,
  args: c.args || [],
  env: Object.fromEntries(Object.keys(c.env || {}).map(k => [k, '***'])),
  auth: c.auth || (c.headers ? 'header' : null),
  enabled: c.enabled !== false,
  tools: null,
  source: 'config',
  plugin: null
})
const CONN_TOOLSETS = [
  ['web', 'Web Search & Scraping', 'web_search, web_extract', true],
  ['file', 'File Operations', 'read, write, patch, search', true],
  ['tts', 'Text-to-Speech', 'text_to_speech', true],
  ['homeassistant', 'Home Assistant', 'smart home device control', false]
]
let toolsetOn = Object.fromEntries(CONN_TOOLSETS.map(([n, , , on]) => [n, on]))
let webProvider = 'Tavily'
const TOOL_PROVIDERS = {
  web: [
    { name: 'Tavily', tag: 'Keyless basic search', env: [['TAVILY_API_KEY', 'Tavily API key', 'https://app.tavily.com/home']] },
    { name: 'Exa', tag: 'Neural search', env: [['EXA_API_KEY', 'Exa API key', 'https://exa.ai']] }
  ],
  tts: [{ name: 'Microsoft Edge TTS', tag: 'Free', env: [] }],
  homeassistant: [{ name: 'Home Assistant', tag: '', env: [['HASS_URL', 'Home Assistant URL', null], ['HASS_TOKEN', 'Long-lived access token', null]] }]
}
const toolProviders = name =>
  (TOOL_PROVIDERS[name] || []).map((x, i) => ({
    name: x.name,
    badge: '',
    tag: x.tag,
    env_vars: x.env.map(([key, prompt, url]) => ({ key, prompt, url, default: null, is_set: !!envSet[key] })),
    post_setup: null,
    requires_nous_auth: false,
    is_active: name === 'web' ? x.name === webProvider : i === 0,
    status: 'ready'
  }))
// The plugin's /google routes (Hermes's google-workspace script): a client file, then a link, then the pasted address.
let google = { client: false, started: false, signed: false }
const googleStatus = () => ({ available: true, client_secret: google.client, signed_in: google.signed, unverified: false, detail: '', installing: false, install_error: '' })
function googleRoute(p, method, b) {
  const fail = detail => {
    throw Object.assign(new Error(detail), { status: 400 })
  }
  if (p.endsWith('/google/client')) {
    let d
    try {
      d = JSON.parse(b().text)
    } catch {
      fail('That isn’t the JSON file Google gave you. Paste the whole file.')
    }
    if (!d.installed && !d.web) fail('That isn’t an OAuth client file: create a Desktop app client and download its JSON.')
    google.client = true
  }
  if (p.endsWith('/google/finish')) {
    if (!google.started || !/^http:\/\/localhost:1\/\?state=mock&code=/.test(b().url)) fail('OAuth state mismatch. Run --auth-url again to start a fresh session.')
    google.signed = true
  }
  if (p.endsWith('/google') && method === 'DELETE') google.signed = false
}
const toolConfigured = name => name !== 'homeassistant' || (!!envSet.HASS_URL && !!envSet.HASS_TOKEN)
function connectorsRoute(p, method, url, body, send) {
  const b = () => JSON.parse(body || '{}')
  if (p.startsWith('/api/plugins/hermes-mobile/google')) {
    if (p.endsWith('/google/start')) {
      if (!google.client) return send({ detail: 'No client secret stored. Run --client-secret first.' }, 400), true
      google.started = true
      return send({ url: 'https://accounts.google.com/o/oauth2/auth?state=mock&client_id=x' }), true
    }
    try {
      googleRoute(p, method, b)
    } catch (e) {
      return send({ detail: e.message }, e.status || 500), true
    }
    return send(googleStatus()), true
  }
  if (p === '/api/mcp/servers' && method === 'GET' && emptyLists) return send({ servers: [] }), true
  if (p === '/api/mcp/servers' && method === 'GET') return send({ servers: Object.keys(mcpServers).sort().map(n => mcpSummary(n, mcpServers[n])) }), true
  if (p === '/api/mcp/servers' && method === 'POST') {
    const x = b()
    if (mcpServers[x.name]) return send({ detail: `Server '${x.name}' already exists` }, 409), true
    if (!!x.url === !!x.command) return send({ detail: 'Provide exactly one of URL (HTTP/SSE) or command (stdio)' }, 400), true
    const c = x.url ? { url: x.url } : { command: x.command, args: x.args || [], env: x.env || {} }
    if (x.auth === 'oauth') c.auth = 'oauth'
    if (x.auth === 'header') {
      c.headers = { Authorization: `Bearer \${MCP_${x.name.toUpperCase()}_API_KEY}` }
      envSet[`MCP_${x.name.toUpperCase()}_API_KEY`] = x.bearer_token
    }
    mcpServers[x.name] = c
    return send(mcpSummary(x.name, c)), true
  }
  let m = /^\/api\/mcp\/servers\/([^/]+)(\/enabled|\/test|\/auth)?$/.exec(p)
  if (m) {
    const name = decodeURIComponent(m[1])
    const c = mcpServers[name]
    if (!c) return send({ detail: `Server '${name}' not found` }, 404), true
    if (!m[2] && method === 'DELETE') return delete mcpServers[name], send({ ok: true }), true
    if (m[2] === '/enabled') return (c.enabled = !!b().enabled), send({ ok: true, name, enabled: c.enabled }), true
    if (m[2] === '/test') {
      if (c.auth === 'oauth' && !c.signedIn) return send({ ok: false, error: 'OAuth authentication required — no token found.', tools: [] }), true
      return send({ ok: true, tools: [{ name: 'read_file', description: 'Read a file' }, { name: 'list_directory', description: 'List a folder' }], prompts: 0, resources: 0 }), true
    }
    if (m[2] === '/auth') {
      if (!c.url) return send({ detail: 'stdio servers authenticate via env keys, not OAuth' }, 400), true
      const flow_id = `flow-${Object.keys(mcpFlows).length + 1}`
      mcpFlows[flow_id] = { polls: 0, server: name }
      return send({ flow_id, server_name: name, status: 'authorization_required', authorization_url: `https://auth.example.com/authorize?server=${name}`, error: null }), true
    }
  }
  m = /^\/api\/mcp\/oauth\/flows\/([^/]+)$/.exec(p)
  if (m) {
    const f = mcpFlows[decodeURIComponent(m[1])]
    if (method === 'DELETE') return send({ ok: true, status: f ? 'error' : 'expired' }), true
    if (!f) return send({ detail: 'OAuth flow not found or expired' }, 404), true
    // Approved on the second poll, like a user who signed in in the browser.
    const status = ++f.polls >= 2 ? 'approved' : 'authorization_required'
    if (status === 'approved' && mcpServers[f.server]) mcpServers[f.server].signedIn = true
    return send({ flow_id: m[1], server_name: f.server, status, authorization_url: 'https://auth.example.com/authorize', error: null, tools: status === 'approved' ? ['search'] : [] }), true
  }
  if (p === '/api/mcp/catalog')
    return (
      send({
        entries: MCP_CATALOG.map(e => ({ connector_slug: null, source: 'nous', command: null, args: [], url: null, install_url: null, install_ref: null, bootstrap: [], default_enabled: null, post_install: '', suggest: null, ...e, needs_install: false, installed: !!mcpServers[e.name], enabled: !!mcpServers[e.name] })),
        diagnostics: []
      }),
      true
    )
  if (p === '/api/mcp/catalog/install') {
    const x = b()
    const e = MCP_CATALOG.find(e => e.name === x.name)
    if (!e) return send({ detail: `No catalog entry '${x.name}'` }, 404), true
    const extra = Object.keys(x.env || {}).filter(k => !e.required_env.some(v => v.name === k))
    if (extra.length) return send({ detail: `Catalog entry '${x.name}' does not declare environment variable(s): ${extra.join(', ')}` }, 400), true
    Object.assign(envSet, x.env || {})
    mcpServers[e.name] = e.url ? { url: e.url, auth: e.auth_type === 'oauth' ? 'oauth' : undefined } : { command: e.command, args: e.args }
    return send({ ok: true, name: e.name, background: false }), true
  }
  if (p === '/api/tools/toolsets' && method === 'GET')
    return (
      send(
        CONN_TOOLSETS.map(([name, label, description]) => ({ name, label, description, platform: 'cli', platform_label: 'CLI', enabled: toolsetOn[name], available: toolsetOn[name], configured: toolConfigured(name), tools: [] }))
      ),
      true
    )
  m = /^\/api\/tools\/toolsets\/([^/]+)(\/config|\/provider|\/env)?$/.exec(p)
  if (m) {
    const name = m[1]
    if (!(name in toolsetOn)) return send({ detail: `Unknown toolset: ${name}` }, 404), true
    if (!m[2] && method === 'PUT') return (toolsetOn[name] = !!b().enabled), send({ ok: true, name, platform: 'cli', enabled: toolsetOn[name], post_setup_started: null }), true
    if (m[2] === '/config') {
      const providers = toolProviders(name)
      return send({ name, has_category: providers.length > 0, providers, active_provider: providers.find(x => x.is_active)?.name || null }), true
    }
    if (m[2] === '/provider') {
      if (name === 'web') webProvider = b().provider
      return send({ ok: true, name, provider: b().provider }), true
    }
    if (m[2] === '/env') {
      const env = b().env || {}
      const allowed = new Set((TOOL_PROVIDERS[name] || []).flatMap(x => x.env.map(e => e[0])))
      const unknown = Object.keys(env).filter(k => !allowed.has(k))
      if (unknown.length) return send({ detail: `Unknown env var(s) for toolset ${name}: ${unknown.sort().join(', ')}` }, 400), true
      const saved = Object.keys(env).filter(k => env[k].trim())
      for (const k of saved) envSet[k] = env[k].trim()
      return send({ ok: true, name, saved, skipped: Object.keys(env).filter(k => !saved.includes(k)), is_set: Object.fromEntries([...allowed].map(k => [k, !!envSet[k]])) }), true
    }
  }
  return false
}
