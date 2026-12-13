# Hermes and Hermes Desktop parity audit

**State:** Completed on 2026-12-12. Code-verified item-by-item comparison of pinned Hermes (`0.21.5+4582.gb8a8be1`, commit `b8a8be185`; see `hermes/README.md`) and upstream Hermes (`v0.23.6+`, commit `ba29dc354`) plus Hermes Desktop (`apps/desktop/src/`) against Hermux (`redesign` and `main` `v0.9.15`).

**Next:** Review the prioritized high-value mobile gaps in Section 4.1 to schedule the next implementation wave, and resolve open owner decisions (messaging gateway, remote Hermes connection once upstream ships).

**Needs a real phone:** None for this audit. Individual follow-up gaps in Section 4.1 state whether implementation or final verification requires a physical Android phone.

**Links:** [hermes/README.md](../../hermes/README.md), [docs/SPEC.md](../SPEC.md), [docs/status/backlog-2026-11.md](backlog-2026-11.md), [docs/decisions/README.md](../decisions/README.md), [docs/decisions/settings-layout.md](../decisions/settings-layout.md), [docs/decisions/no-update-hermes-button.md](../decisions/no-update-hermes-button.md), [docs/decisions/phone-data-read-only.md](../decisions/phone-data-read-only.md).

---

## Baseline and methodology

Every entry below was verified directly against source files rather than assumptions:

- **Pinned Hermes target:** `0.21.5+4582.gb8a8be1` (`b8a8be185`), inspected via `hermes_cli/config_defaults.py`, `hermes_cli/web_server_config.py`, all 26 `hermes_cli/web_routers/*.py` modules, `apps/desktop/src/app/routes.ts` and `apps/desktop/src/app/settings/`, `web/vendor/hermes-shared/gateway-contract.generated.ts`, `web/vendor/hermes-commands.json`, and `web/vendor/desktop-slash-registry.json`.
- **Upstream newer Hermes delta (`v0.23.6+`, `ba29dc354`):** inspected alongside the pin so features already available on the phone today are separated from features that require a future Hermes pin bump.
- **Hermux branches compared:**
  - `main` (`v0.9.15`) already includes provider usage/quota bars, dynamic provider model discovery, DeepSeek/Kimi balances, Settings backup export/import, APK reinstall settings mirroring, app language/translations with Arabic RTL, shared providers across bots, Cohere Transcribe 2.0 Nano default offline STT, and diagnostic log hardening.
  - `redesign` (ahead of `main`, awaiting phone verification) additionally includes the two-section Settings hub with attention cards and live search, glass and motion system, Dynamic Island / chip states, nested sub-agent tree in the chat list, multi-tab `/btw` side chat, composer tray and expand button, fingerprint confirmation when loosening access, disabling of 6 desktop/macOS-only bundled skills on phones, clickable link polish, and security audit hardening.

### Quantitative snapshot (pinned Hermes `b8a8be185` vs Hermux `redesign`)

| Surface | Pinned Hermes / Desktop | Hermux (`redesign`) | Notes |
|---|---|---|---|
| `config.yaml` top-level sections (`DEFAULT_CONFIG`) | 99 sections | 61 curated controls in Settings -> Behaviour (`HERMES_SETTINGS`) + dedicated pages (Models, Connectors, Access, Voice, Appearance, About) + all non-messaging schema fields in Advanced settings (`ConfigTab`) | Messaging/gateway categories (`MESSAGING_CATS`) intentionally hidden |
| Gateway JSON-RPC methods (`RpcMethods`) | 250 methods (+22 / -7 in `v0.23.6+`) | 41 called directly in `web/src/` | Many Desktop RPCs mirror REST routes Hermux calls via `/api/*` instead |
| Gateway events (`GATEWAY_EVENT_TYPES`) | 74 events | 29 handled in `web/src/` | Remaining 45 are mostly Desktop UI/window, pet/skin, display, MoA, voice/wake, and messaging |
| Gateway server requests (`ServerRequestMap`) | 8 Desktop-host requests | 0 (Desktop-only host automation/vault requests) | Approvals and clarify questions use the standard server-request flow (`answerRequest`/`rejectRequest`) |
| Slash commands (`hermes-commands.json`) | 118 names + 27 aliases | 3 intercepted locally (`/btw`, `/yolo`, `/fast`), 66 hidden from mobile autocomplete (`APP_COVERED`: UI-covered, terminal/desktop-only, or policy-held), 21 built-ins + all skills offered in `/` menu; typed commands dispatched via `slash.exec` -> `command.dispatch` | See `docs/decisions/mobile-slash-commands.md`; terminal/messaging/advanced commands also filtered via `desktop-slash-registry.json` |
| Dashboard REST routes (`web_routers/*.py`) | 277 routes in 26 routers (+18 new routers in `v0.23.6+`) | 48 official `/api/*` routes called + 67 Hermux plugin routes under `/api/plugins/hermes-mobile/*` | Plugin routes cover mobile-only features, canvas, checkpoints, Google Workspace, Claude login, backup, and usage bars |

---

## 1. Settings and configuration parity (`config.yaml` and Dashboard config)

Hermux exposes Hermes configuration through three tiers: dedicated task screens (Models, Connectors, Bots, Skills, Memory, Scheduled), curated plain-language controls in Settings -> Behaviour (`web/src/hermes-settings.ts`, 61 options across 8 groups), and a full schema-driven editor in Settings -> Advanced settings (`ConfigTab`, reading `GET /api/config/schema`, `GET /api/config`, `GET /api/config/defaults`, and writing `PUT /api/config?profile=`).

| Area | Pinned Hermes / Desktop | Hermux (`redesign` and `main`) | Parity status and rationale |
|---|---|---|---|
| Main model, provider, reasoning effort | Model settings + picker + per-model reasoning overrides | Settings -> Models + chat `ModelSheet` (`POST /api/model/set`, `PUT /api/config` `agent.reasoning_effort` & `reasoning_overrides`, favourites, custom typed model IDs, live refresh) | **Full parity** (plus dynamic OpenAI/Gemini/OpenRouter discovery via patch `0005` and shared providers across bots). |
| Provider auth, OAuth, API keys, custom endpoints | Providers, OAuth, Custom Endpoints, Keys (`env-credentials.tsx`) | Add a provider (`Providers.tsx`), Sign-in (`SignIn.tsx`: ChatGPT/Codex, Claude PKCE, Grok, Nous, MiniMax), custom OpenAI-compatible endpoints, All keys (`KeysTab` with reveal/add/remove/apply-all) | **Full parity** (with automatic cross-profile provider sharing via `shared_providers.py`). |
| Fallback models and credential rotation | Fallback chain + credential pool + strategies | Settings -> Models -> If the model fails (`Rotation.tsx`: fallback chain editor) + per-provider `KeyPoolSection` (multi-key/account pool, `fill_first`/`round_robin`/`least_used` strategies, per-account usage bars) | **Full parity**. |
| Provider usage, quota, and billing | Usage bars, Nous Portal billing/subscription/top-up/auto-reload | On-demand `GET /provider-usage` bars in `ContextSheet`, `ModelSheet`, Settings -> Models, `ProviderSheet`, and `KeyPoolSection` (ChatGPT, Claude, OpenRouter, Nous, DeepSeek, Kimi) | **Partial (intentional for billing).** Read-only quota/credit bars exceed Desktop in multi-provider coverage (DeepSeek/Kimi); Nous card-charging/plan-upgrade (`billing.*`, `subscription.*`) stays on the web portal. |
| Auxiliary task models (`auxiliary.*`) | Dedicated Auxiliary models subpage (`GET /api/model/auxiliary`: vision, compression, title, memory rewrite, review, approval, skills hub, curator, etc.) | Raw dotted keys in Advanced settings only (no model picker per task) | **Gap (Medium).** Left out of Behaviour because each slot needs a model picker; worthwhile for power users controlling cost/speed. |
| Mixture of Agents (`moa` / `auxiliary.moa_*`) | Dedicated MoA settings subpage (`GET/PUT /api/model/moa`) + live phase UI | Raw keys in Advanced settings only; no `moa.*` event renderer | **Gap (Low).** Niche desktop workflow; higher latency/cost on mobile. |
| Agent replies, limits, retries, recovery | Chat behavior & runtime settings | Curated in Settings -> Behaviour (When a model fails: 3 keys; Replies: 8 keys including `max_turns`, `run_budget_seconds`, `text_verbosity`, `image_input_mode`, `verify_on_stop`, `goals.max_turns`, `clarify_timeout`, `approvals.timeout`) | **Full parity** for mobile-relevant options; internal timeouts remain in Advanced settings. |
| Context compression (`compression.*`) | Memory -> Context subpage | Curated in Behaviour -> Long chats (`enabled`, `threshold`, `target_ratio`, `protect_last_n`, `idle_compact_after_seconds`) + Context sheet Compress button | **Full parity** for core options; 28 tuning/Codex-specific keys remain in Advanced settings. |
| Memory and memory providers (`memory.*`) | Persistent memory editor + Memory provider plugin setup/config (`Honcho`, etc.) + Reset memory | Built-in `MEMORY.md`/`USER.md` editor (`MemoryScreen`) + 6 curated toggles/limits in Behaviour -> Memory; `memory.provider` is only a raw select in Advanced settings | **Partial gap.** Missing provider plugin setup/config UI (`/api/memory/providers/{name}/*`) and Reset memory action. |
| Sub-agents and delegation (`delegation.*`) | Delegation concurrency/depth/timeout/reasoning/auto-approve + separate sub-agent model/provider (+ `v0.23.6+` backend routing) | 6 curated controls in Behaviour -> Sub-agents; `delegation.model`/`provider`/`fallback_providers` only in Advanced settings without a model picker | **Partial gap.** Dedicated sub-agent model picker would help users run cheaper models for sub-agents. |
| Connectors, MCP servers, external toolsets | Capabilities: MCP servers (add/edit/toggle/test/OAuth/catalog), toolsets config/provider/env, skill keys | Settings -> Connectors (`Connectors.tsx`: MCP list/add/toggle/OAuth/test/remove + MCP catalog install, 8 external toolsets with provider/key config, skill keys, plus Google Workspace setup wizard) | **Near-full parity.** Only missing per-toolset model picker (`GET/PUT /api/tools/toolsets/{name}/models|model`) and `POST /api/tools/toolsets/{name}/post-setup` runner. |
| Approvals, safety, privacy, checkpoints | Safety: approvals mode/smart policy/allowlist/deny, redaction, website blocklist, protected instruction files, checkpoints | Access & privacy (Auto/Full access with fingerprint gate, `approvals.mode` link, read-only Phone data toggles, sensitive background apps gate) + 9 curated switches/lists in Behaviour -> Safety and privacy + 3 checkpoint controls in Web and tools | **Near-full parity** (stronger biometric/phone-data guards than Desktop). `command_allowlist` and `approvals.smart_policy` are raw Advanced settings only. |
| Cron / Scheduled jobs (`cron.*`) | Cron page (create/edit/pause/resume/trigger/delete/runs, delivery targets, blueprints, per-job model) + `cron.*` config | Scheduled screen (`CronScreen`: full CRUD, validated schedule grammar, pause/resume/trigger, runs viewer, `deliver: "local"`) + 3 curated options in Behaviour -> Chats and housekeeping | **Partial gap.** Missing Cron Blueprints templates (`/api/cron/blueprints`) and per-job model/provider selection. |
| Skills and Curator (`skills.*`, `curator.*`) | Skills list/toggle/view/create/edit + Skills Hub (search/preview/scan/install/update/uninstall) + Curator pause/run | Skills screen (`SkillsScreen`: search, enabled filter, toggle, Markdown preview, Use in chat) + 3 Curator options in Behaviour + `skills.write_approval` | **Gap (High).** Missing Skills Hub browsing/install/update, in-app skill creation/editing (`POST /api/skills`, `PUT /api/skills/content`), and Curator run/pause controls (`/api/curator*`). |
| Profiles / Bots | Profiles screen (create/clone/rename/delete, SOUL.md, description, model, export/import, auto-describe, desktop overlay) | Bots screen (`Bots.tsx`: create/clone/rename/delete, SOUL.md, description, model, keys shortcut) + profile chips across Settings | **Near-full parity.** Missing profile export/import (`POST /api/profiles/{name}/export`, `/api/profiles/import`) and auto-describe (`POST /api/profiles/{name}/describe-auto`). |
| Backup and restore | Ops backup/download/import (`/api/ops/backup*`, `/api/ops/import*`; plus `v0.23.6+` chunked transfer) | Settings -> About & help -> Backup & restore (`backup.py`: export/inspect/atomic restore with opt-in keys and allowlisted UI settings, native Android Downloads/SAF save) | **Full parity** (plus APK reinstall UI-settings mirror via `/app-settings`). |
| Appearance, themes, typography, i18n | Themes, UI scale, chat/terminal font, RTL/text direction, language, interface mode, window/tab/tray/translucency/pet | Settings -> Appearance: 4 themes (Default, OLED black, Light, System), Text size (Phone default + 5 scales), 6 languages + automatic Arabic RTL, Glass effects, Animations (Full/Reduced/Off), Model bar (Tucked/Open) | **Full mobile parity.** Desktop window/tab/tray/terminal-font/pet options are intentionally omitted. |
| Voice, TTS, STT, Live mode | Hermes server-side TTS/STT/voice/wake-word settings (`tts.*`, `stt.*`, `voice.*`, `wake_word.*`) | Settings -> Voice & Speech recognition: Android TTS engines/voices/speed/pitch, Read every reply aloud, on-device offline STT (Cohere Transcribe 2.0 Nano + custom sherpa-onnx via URL/files), Live mode pause & barge-in, Android Phone assistant role & lock-screen talk-only toggle | **Different by design (mobile-superior).** Uses native Android audio/offline STT instead of desktop server audio; Hermes cloud TTS tool keys remain accessible under Connectors -> Voice. |
| Notifications | Desktop native notification kinds and sounds | Settings -> Notifications (`When a task finishes`, `When Hermux needs me`, Android notification channel settings link) + Android Live Update / Dynamic Island chip | **Full mobile parity.** |
| Hooks and Agent Plugins (`hooks`, `plugins.*`) | Hooks manager (`/api/ops/hooks`) + Plugin hub/catalog/install/enable/disable/settings (`/api/dashboard/agent-plugins/*`) | Only `plugins.*`/`hooks` raw keys in Advanced settings; Hermux ships its own bundled `hermes-mobile` plugin | **Gap (Low-Medium).** No UI to browse/install/toggle third-party Hermes agent plugins or manage user hooks. |
| Raw `config.yaml` editor (`GET/PUT /api/config/raw`) | Raw YAML editor tab | Structured `ConfigTab` (Advanced settings) only | **Intentionally omitted.** Structured schema editor prevents YAML syntax errors and enforces approval-loosening confirmations. |
| Messaging platforms and gateway (`telegram`, `discord`, `slack`, `whatsapp`, `signal`, `matrix`, `mattermost`, `email`, `gateway.*`, `pairing`, `webhooks`) | Messaging onboarding, platform config, pairing approval, webhooks | Explicitly hidden from Advanced settings (`MESSAGING_CATS`) and API keys (`channel_managed`) | **Intentionally omitted (pending owner decision in `backlog-2026-11.md`).** |
| Desktop/sandbox/vault/updater (`desktop.*`, `display.*`, `dashboard.*`, `bot_desktop.*`, `terminal.*` Docker/SSH/Modal/Daytona/Vercel, `computer_use.*`, `lsp.*`, `proxy.*`, `vault.*`, `local_runtime.*`, `updates.*`, `telemetry.shared_metrics`) | Desktop-specific subpages | Mostly omitted from Behaviour (some non-messaging keys still reachable in Advanced settings); no Hermes self-update button | **Intentionally omitted.** See Section 4.3 for rationale and owner decisions. |

---

## 2. Gateway RPCs, events, and slash commands parity

### 2.1 Slash commands (`web/vendor/hermes-commands.json` and `web/src/commands.ts`)

Hermux caches `commands.catalog` per profile for instant inline `/` autocomplete, filters out terminal/desktop/messaging/policy-held and UI-covered entries using `desktop-slash-registry.json` and `APP_COVERED` (66 names, leaving 21 built-in commands plus all skills; see `docs/decisions/mobile-slash-commands.md`), intercepts `/btw`, `/yolo`, and `/fast` locally, and routes all other typed commands and skills through `slash.exec` with fallback to `command.dispatch` (supporting `exec`, `plugin`, `alias`, `prefill`, `send`, and `skill` responses, plus lock-screen and `phone_taint` detached-work guards).

| Command(s) | Hermux handling | Gap / notes |
|---|---|---|
| `/btw` | **Native UI + RPC** (`prompt.btw`, `btw.complete`): multi-tab side-chat sheet with source-message anchor, pull-up gesture, Clear, chat-switch isolation | Full parity (multi-tab exceeds basic single-turn `/btw`). |
| `/yolo` | **Native UI + RPC** (`config.set` `yolo`): fingerprint/screen-lock confirmation gate, synced with composer Auto button and `auto_mode.py` | Full parity (stronger biometric guard than Desktop). |
| `/fast` | **Native RPC** (`config.set` `fast`): in-process toggle without spawning slow slash worker | Works via `/fast`; no dedicated button in `ModelSheet` (spec 3.5 notes this is intentional). |
| `/branch`, `/fork` | **Native UI + RPC** (`session.branch` via message Branch action, with lock-screen guard) + `slash.exec` | Full parity. (`session.branch_stored` / `session.branch_whole` RPCs unused.) |
| `/undo` | **Native UI + RPC** (`session.undo` via Chat menu -> Undo last turn) + `slash.exec` | Full parity. |
| `/retry` | **Native UI + RPC** (`retryTurn` / `resendFrom` on messages) + `slash.exec` | Full parity (plus message edit-and-resend). |
| `/compress`, `/compact` | **Native UI + RPC** (`session.compress` via Context window sheet & `CompressHint` banner) + `slash.exec` | Full parity. |
| `/goal`, `/subgoal` | **Native UI + RPC** (`session.control.read`, `session.control`, `session.control.update` -> status bar goal line & `GoalSheet` pause/resume/clear) + `slash.exec` | Near-full parity; creating a goal uses `/goal` text command. |
| `/rollback` | **Native UI** (Chat menu -> File checkpoints & `TurnChangesCard` -> `RollbackSheet` via plugin `/checkpoints*`) + `slash.exec` | Full parity (per-chat ledger with safe restore). |
| `/context` (`/ctx`), `/usage` | **Native UI + RPC** (`session.context_breakdown`, `session.usage` -> `ContextSheet` with token bar, cost, cache hits, and `ProviderUsageCard`) + `slash.exec` | Full parity for per-chat usage; global historical analytics (`/insights`) lacks a UI screen. |
| `/review` | **Partial native UI** (`review.summary` event rendered in chat) + `slash.exec`/`command.dispatch` | Works in chat; no standalone Git diff/PR review panel. |
| `/steer` (`/s`), `/queue` (`/q`), `/agents` (`/tasks`) | **Native UI + RPC** (`session.steer`, `Queued.tsx`, `SubAgents.tsx` with `subagent.list`/`tail`/`steer`/`interrupt` + nested chat tree) | Near-full parity; lacks global `delegation.pause` toggle. |
| `/new` (`/reset`), `/resume`, `/sessions`, `/model`, `/reasoning`, `/stop`, `/profile`, `/title`, `/memory`, `/voice`, `/skills`, `/cron`, `/tools`, `/login`, `/approvals`, `/status` | **Covered by dedicated Hermux screens/sheets** (most hidden from inline autocomplete via `APP_COVERED` / `desktop-slash-registry.json`) | Full parity for mobile equivalents. |
| `/plan`, `/refine`, `/blueprint` (`/bp`) | **Fallback only** (`slash.exec` -> `command.dispatch` prompt/notice) | Works in chat; no dedicated plan or blueprint viewer/picker. |
| `/insights` | **Fallback only** (`slash.exec` text notice; marked `advanced` in desktop registry) | **Gap:** no visual Usage/Models analytics screen (`GET /api/analytics/*`, `insights.get`). |
| `/kanban` | **Fallback only** (`slash.exec` text; blocked on phone-data-tainted chats via `detachedWork`) | **Gap (Low):** no Kanban board UI (Desktop provides it as a plugin/page). |
| `/journey`, `/learning`, `/memory-graph` | **Fallback only** (`slash.exec` text) | **Gap (Low):** no Learning Graph / Starmap UI (`GET /api/learning/graph`, `learning.*`). |
| `/curator` | **Fallback only** (`slash.exec` text; schedule/days settings in Behaviour) | **Gap (Low):** no Curator status/pause/run panel (`GET /api/curator`). |
| `/save`, `/export`, `/import` | **Partial:** client-side Markdown share (`ChatMenu` -> Share chat) + full Settings Backup/Restore; `/save`, `/export`, `/import` fall back to `slash.exec` | **Gap (Medium):** no server session JSON/MD export (`GET /api/sessions/{id}/export`), session import (`POST /api/sessions/import`), or foreign ChatGPT/Claude import (`session.foreign.*`). |
| `/diff`, `/worktree` | **Fallback only** (`slash.exec`; tool diffs and checkpoints already render diffs via `DiffView`) | **Gap (Low):** no standalone Git status/diff/branch/worktree view (`git.py`). |
| `/moa` | **Fallback only** (`slash.exec`; no `moa.*` streaming UI or MoA config picker) | **Gap (Low).** |
| `/bg`, `/loop` (`/proactive`), `/heartbeat` (`/hb`) | **Fallback only** (`slash.exec`; `background.complete` event is handled in `gateway.ts`) | **Gap (Low):** no UI launcher for background prompts (`prompt.background`) or proactive loop status. |
| `/personality` | **Fallback only** (`slash.exec`; Bots screen edits `SOUL.md` directly) | **Gap (Low):** no named personality preset picker. |
| `/reload-mcp`, `/reload-skills`, `/reload` | **Fallback only** (`slash.exec`; marked `advanced`/`terminal`) | **Gap (Quick win):** no Reload button in Connectors or Skills (`reload.mcp`, `skills.reload`). |
| `/plugins` | **Fallback only** (marked `terminal` in desktop registry) | **Gap (Low-Medium):** no Hermes agent plugin browser/toggle UI (`plugins.list`/`manage`). |
| `/subscription`, `/topup` | **Fallback only** (read-only Nous credits shown in `ProviderUsageCard`) | **Intentionally omitted:** in-app card charging stays on Nous Portal web. |
| `/handoff`, `/platforms`, `/gateway`, `/approve`, `/deny` | **Omitted / messaging-only** | **Intentionally omitted** with messaging gateway. |
| `/clear`, `/copy`, `/exit`, `/quit`, `/footer`, `/history`, `/indicator`, `/palette`, `/paste`, `/pet`, `/hatch`, `/generate-pet`, `/redraw`, `/sb`, `/statusbar`, `/skin`, `/snap`, `/snapshot`, `/timestamps` (`/ts`), `/verbose`, `/update`, `/set-home`, `/busy`, `/config`, `/image`, `/compose`, `/prompt`, `/mouse`, `/density`, `/logs`, `/battery`, `/focus`, `/wake`, `/egress`, `/browser`, `/journey` (`/learning`, `/memory-graph`), `/whoami`, `/codex-runtime`, `/subscription` (`/upgrade`), `/topup`, `/bg`, `/heartbeat` (`/hb`), `/debug`, `/queue` (`/q`), `/steer` (`/s`), `/branch` (`/fork`), `/retry`, `/undo`, `/rollback`, `/save`, `/export`, `/import`, `/approvals`, `/tools`, `/status`, `/version` (`/v`), `/help` | **Intentionally hidden from `/` menu** (`APP_COVERED` or `desktop-slash-registry.json`) | Desktop/TUI-only chrome, replaced by native `redesign` UI, or held back by owner decision (`docs/decisions/mobile-slash-commands.md`, `/update`, `/bg`). |

### 2.2 Notable unused Gateway RPC and event groups

- **41 RPCs used by Hermux:** `command.dispatch`, `commands.catalog`, `config.set`, `file.attach`, `image.attach`, `image.attach_bytes`, `image.detach`, `model.options`, `profiles.list`, `projects.create|delete|list|project_sessions|set_active`, `prompt.btw|submit`, `session.active_list|branch|close|compress|context_breakdown|control|control.read|create|delete|history|interrupt|list|resume|set_hidden|steer|title|undo|usage`, `setup.runtime_check|status`, `slash.exec`, `subagent.interrupt|list|steer|tail` (plus `gateway.ping` for health checks).
- **209 unused pinned RPCs break down into:**
  - *Already covered by REST or plugin routes in Hermux (~45):* `connectors.*`, `mcp.*`, `model.save_key|disconnect`, `profiles.configure|create|describe`, `cron.manage`, `skills.manage`, `tools.*`, `toolsets.list`, `rollback.*`, `approval.*`, `usage.bars`, `i18n.*`.
  - *Desktop/TUI/messaging/pet/vault/billing-only (~130):* `pet.*` (14), `groups.*` (15), `display.*` (9), `billing.*` & `subscription.*` (9), `shared_metrics.*` (10), `vault.*` (7), `wake.*` (6), `voice.*` (3), `bot_relay.*` (4), `browser.*` (5), `handoff.*` (3), `free_tier.*` (3), `cli.exec`, `shell.exec`, `terminal.resize`, `preview.restart`, `clipboard.paste`, `paste.collapse`, `input.detect_drop`, `process.*`, `system.battery`, `diagnostics.share_nous`, `onboarding.*`, `profiles.get_asset|set_asset`.
  - *Genuine mobile-relevant unused RPCs (~34):* `insights.get`, `session.foreign.list|preview|import`, `session.save`, `session.events.since` (WS delta replay on reconnect without full refetch!), `session.cwd.set`, `session.workspace.move`, `projects.update|archive|add_folder|remove_folder|tree`, `project.facts`, `delegation.pause|status`, `prompt.background`, `reload.mcp|env`, `skills.reload`, `plugins.list|manage`, `learning.frames|detail|edit|delete`, `message.react`, `pdf.attach`, `spawn_tree.*`, `complete.path`, `verification.status`.
- **Notable unused Gateway events (of 45 unused):**
  - *Mobile-relevant:* `cron.changed` (live refresh of Scheduled badge/list), `projects.changed`, `moa.phase|reference|aggregating|progress`, `message.interim`, `message.reaction`, `session.resume_progress`, `subagent.spawn_requested`.
  - *Desktop/messaging/pet/voice-only:* `display.*`, `pet.*`, `layout.apply`, `pane.reveal`, `preview.*`, `tip.show`, `skin.changed`, `browser.*`, `voice.*`, `wake.detected`, `platforms.changed`, `pairing.changed`, `bot_relay.outbox.pending`, `billing.step_up.verification`, `agent.terminal.output`, `terminal.close`.

---

## 3. Dashboard REST APIs and Hermes Desktop feature parity

### 3.1 Pinned `hermes_cli/web_routers/*` (26 modules, 277 routes) vs Hermux

| Router (`b8a8be185`) | Routes | Used by Hermux | Desktop feature | Hermux parity assessment |
|---|---:|---|---|---|
| `sessions.py` | 17 | `GET /api/sessions/search`, `GET /api/sessions/{id}`, `GET /api/sessions/{id}/messages` (sub-agents only), `PATCH /api/sessions/{id}` | Session list, search, paginated messages, timeline jump, export, import, bulk delete, prune, stats | **Key gap:** `resumeSession` downloads full transcript via `session.resume` instead of using `omit_messages: true` + paginated `GET /api/sessions/{id}/messages?limit=&offset=&order=latest` (and `/timeline` + `/messages/around`). Also unused: `/export`, `/import`, `/bulk-delete`, `/empty`, `/prune`, `/stats`. |
| `config_env.py` | 15 | 13 of 15 routes (`config`, `defaults`, `schema`, `env`, `env/reveal`, `custom-endpoints*`) | Settings, API keys, custom endpoints | **Full parity.** Unused: `GET /api/egress/status` (Docker iron-proxy) and `POST /api/providers/validate` (Hermux validates custom endpoints). |
| `models.py` | 7 | `GET /api/model/info`, `/options`, `POST /api/model/set` | Main model, Auxiliary models, MoA, recommended default | **Partial gap:** `/api/model/auxiliary` and `/api/model/moa` have no UI. |
| `oauth.py` | 6 | All 6 routes (via `Providers.tsx` and `SignIn.tsx`) | Provider OAuth sign-in | **Full parity** (plus plugin `/claude-login/*` PKCE flow). |
| `mcp.py` | 12 | 11 of 12 routes (`servers*`, `test`, `auth`, `oauth/flows/*`, `enabled`, `catalog`, `catalog/install`) | MCP server manager and catalog | **Full parity.** |
| `tools.py` | 12 | `GET/PUT /api/tools/toolsets*` (`config`, `provider`, `env`) | Toolsets, per-toolset models, terminal backends, computer-use | **Near-full parity** for phone-relevant toolsets. Unused: `models`/`model` per toolset, `post-setup` runner, `terminal/backends` (desktop sandboxes), `computer-use` (desktop). |
| `cron.py` | 13 | 9 routes (`jobs` CRUD, `runs`, `pause`, `resume`, `trigger`) | Scheduled jobs, delivery targets, blueprints | **Partial gap:** `/api/cron/blueprints` and `/instantiate` unused; `/delivery-targets` omitted with messaging gateway. |
| `skills.py` | 13 | 3 routes (`GET /api/skills`, `PUT /toggle`, `GET /content`) | Skills manager + Skills Hub (search/official/sources/preview/scan/install/update/uninstall) + create/edit | **High-value gap:** 10 of 13 routes unused (entire Skills Hub + skill create/edit). |
| `profiles.py` | 20 | 7 routes (`GET/POST/PATCH/DELETE /api/profiles*`, `soul`, `description`) | Profiles/Bots + cross-profile session sidebar, export/import, auto-describe | **Near-full parity.** Unused: `export`, `import`, `describe-auto`, `open-terminal`/`setup-command` (desktop), `desktop-overlay`. |
| `files.py` | 17 | 5 routes (`GET /api/files`, `read`, `upload`, `mkdir`, `DELETE /api/files`) | Files browser, streaming download/upload, editor (`/api/fs/*`) | **Strong mobile parity** (Files screen + Canvas `open-file`/`save-file` + plugin streaming `/media`). Missing: direct file download/save-to-Downloads from Files screen (`/api/files/download`) and streaming upload for large files (`/api/files/upload-stream`). |
| `ops.py` | 28 | 3 routes (`GET/POST/DELETE /api/credentials/pool*`) | Credential pools, memory provider/reset, doctor, security-audit, backup/import, hooks, checkpoints, pairing, webhooks, gateway start/stop | **Mixed:** credential pool, backup/restore, built-in memory, and per-chat checkpoints are all built (via official or superior Hermux plugin routes). Unused genuine gaps: `/api/ops/doctor`, `/api/ops/security-audit`, `/api/ops/hooks`, `/api/memory/provider`, `/api/memory/reset`. Omitted: pairing, webhooks. |
| `memory_providers.py` | 3 | 0 | Memory provider plugin setup/config | **Gap (Medium):** no UI to configure external memory providers. |
| `analytics.py` | 4 | 0 | Usage & token/cost analytics charts, raw `config.yaml` editor | **Gap (High-Medium):** `/api/analytics/usage` and `/api/analytics/models` unused (easy mobile stats view); `/api/config/raw` intentionally omitted. |
| `status.py` | 20 | `GET /api/status` | Health/status, system stats, logs, Curator, Learning graph, prompt-size, dump, debug-share | **Partial gap:** Backend status sheet covers health/memory/storage via `/api/status`; unused gaps: `GET /api/logs`, `/api/curator*`, `/api/learning/*`, `/api/ops/prompt-size`. |
| `actions.py` | 8 | `GET /api/hermes/update/check` (version mismatch check only) | Gateway restart/migrate/drain, Hermes self-update | **Intentionally omitted:** no Hermes self-update button (`no-update-hermes-button.md`); supervisor handles restarts on the phone. |
| `dashboard_ui.py` | 17 | `GET /api/dashboard/plugins` (health/discovery only) | Dashboard themes/fonts, Agent plugins hub/catalog/install/enable/disable/update/delete | **Gap (Low-Medium)** for agent plugins (`agent-plugins/*`, `plugins/hub|catalog`); dashboard themes/fonts are replaced by Hermux Appearance. |
| `git.py` | 21 | 0 | Git status, branches, worktrees, diff review, stage/unstage/revert/commit/push/PR | **Gap (Low — desktop dev workflow).** Useful only for phone users doing git coding inside Termux. |
| `local_models.py` | 18 | 0 | Desktop local model runtime (hardware check, catalog, HuggingFace download, local server) | **Intentionally omitted (separate mobile track).** Phone-side on-device LLM (`llama.cpp`/MLC) is tracked separately in `backlog-2026-11.md` under device work. |
| `messaging.py` | 11 | 0 | WhatsApp/Telegram onboarding, messaging platforms | **Intentionally omitted** (pending owner decision). |
| `audio.py` | 8 | 0 | Server-side STT/TTS/voice-live/ElevenLabs | **Intentionally omitted:** replaced by native Android TTS/STT/Live mode. |
| `chat_ws.py`, `chat_workspaces.py`, `display.py` | 7 | `/api/ws` (main JSON-RPC socket) | WebSocket console/PTY, virtual desktop display stream, workspaces | **Desktop-only** (`/api/pty`, `/api/console`, `/api/display/ws`). Hermux uses `BgHost` for hidden Android app display. |

### 3.2 Upstream Hermes `v0.23.6+` additions (requires Hermes pin bump)

Moving Hermux's pin from `b8a8be185` to `v0.23.6+` (`ba29dc354`) would unlock 18 new router modules and 22 new RPCs:

- **Remote & Cloud connections (`gateway_connections.py`, `gateway_connections_reach.py`, `cloud.py`, `webapp*.py`):** multi-gateway connection registry, OAuth/SSH reachability, cloud machines/agents — directly relevant to the backlog item **Local <-> remote Hermes switch**.
- **Delegation backend routing (`delegation.py`):** per-backend model map and profile routes for sub-agents.
- **Chunked backup/transfer (`transfer.py`) & file uploads (`uploads.py`):** resumable chunked backup transfer (`POST /api/ops/transfer/chunk`) and dedicated chat file upload (`POST /api/chat/file-upload`).
- **Multi-bot group chats (`groups.*` RPC additions: attachments, context, continue, members)** and **messaging relay (`messaging_relay.py`)**.
- **Desktop/Electron-only additions:** `desktop_plugins.py`, `backend_migration.py`, `ui_preferences.py`, `shared_metrics.py`, `update_wait.py`, `vault.preview.fill`, `onboarding.*`, `machine.facts`.

---

## 4. Actionable prioritized gap list

### 4.1 High-value mobile gaps (worth building next)

| Priority | Gap | Exact Hermes API / RPC (available on pinned `b8a8be185`) | Mobile value | Effort | Needs a phone? |
|---|---|---|---|---|---|
| 1 | **Paginated chat history ("Load earlier messages")** | `session.resume` with `omit_messages: true` + `GET /api/sessions/{id}/messages?limit=50&offset=&order=latest` (and `/timeline`, `/messages/around`) | Fast open and low WebView memory on long chats under proot | M | No (final feel check on device) |
| 2 | **Skills Hub browse/install + skill create/edit** | `GET /api/skills/hub/official\|sources\|search\|preview\|scan`, `POST /api/skills/hub/install\|uninstall\|update`, `POST /api/skills`, `PUT /api/skills/content` | Turns Skills from a read-only toggle list into a real on-phone skill store and editor | M | No |
| 3 | **Usage and model analytics screen (`/insights` UI)** | `GET /api/analytics/usage`, `GET /api/analytics/models`, `insights.get` RPC | Gives users token/cost/model history across chats, complementing the new live quota bars | S-M | No |
| 4 | **Auxiliary task models and sub-agent model pickers** | `GET /api/model/auxiliary`, `POST /api/model/set` (auxiliary scopes), `delegation.model` / `delegation.provider` | Lets users route vision, compression, titles, and sub-agents to fast/cheap models without editing raw config | M | No |
| 5 | **Session export (JSON/Markdown) and foreign chat import** | `GET /api/sessions/{id}/export`, `POST /api/sessions/import`, `session.foreign.list\|preview\|import` | Easy migration from ChatGPT/Claude exports and structured chat archival beyond Markdown share | M | No |
| 6 | **Cron blueprints and per-job model picker** | `GET /api/cron/blueprints`, `POST /api/cron/blueprints/instantiate`, `cron.model` / `cron.provider` | Makes creating recurring jobs effortless on a small screen and lets background jobs use cheaper models | S-M | No |
| 7 | **In-app Logs, Doctor, and Security Audit** | `GET /api/logs`, `POST /api/ops/doctor`, `POST /api/ops/security-audit` | Lets users diagnose proot/Hermes issues and run security checks without opening Termux | S-M | No (verify log paths on device) |
| 8 | **One-tap MCP and Skills hot-reload + `cron.changed` live sync** | `reload.mcp`, `skills.reload` RPCs; `cron.changed` & `projects.changed` events | Avoids restarting or opening a new chat after editing MCP servers or skills, and keeps Scheduled live | S | No |
| 9 | **WebSocket event replay on reconnect (`session.events.since`)** | `session.events.since` RPC | Recovers missed streaming deltas cleanly after Android backgrounding / brief socket drops without full chat reload | M | Final check on device |
| 10 | **Memory provider setup and Reset memory** | `GET/PUT /api/memory/providers/{name}/config`, `POST /api/memory/providers/{name}/setup`, `PUT /api/memory/provider`, `POST /api/memory/reset` | Supports Honcho and other Hermes memory plugins plus clean memory reset | S-M | No |
| 11 | **Profile export/import and auto-describe** | `POST /api/profiles/{name}/export`, `POST /api/profiles/import`, `POST /api/profiles/{name}/describe-auto` | Easy sharing/cloning of configured bots between devices or backups | S | No |

### 4.2 Nice-to-have / low-priority gaps

- **Agent plugins manager:** browse, install, enable/disable, and update Hermes agent plugins (`GET /api/dashboard/plugins/hub|catalog`, `POST /api/dashboard/agent-plugins/*`, `plugins.list`/`manage`). Effort: M; phone: no.
- **Hooks and approval allowlist UI:** manage `hooks` (`/api/ops/hooks`), `command_allowlist`, and `approvals.smart_policy` outside raw JSON in Advanced settings. Effort: M; phone: no.
- **Mixture of Agents (MoA) configuration & streaming UI:** `GET/PUT /api/model/moa` plus rendering `moa.phase`/`reference`/`aggregating`/`progress` events. Effort: M; phone: no.
- **Skill Curator controls:** surface stale/archived skill status, pause toggle, and Run now (`GET /api/curator`, `PUT /api/curator/paused`, `POST /api/curator/run`). Effort: S; phone: no.
- **Learning Graph / Starmap viewer:** inspect and edit Hermes's learning graph (`GET/PUT/DELETE /api/learning/*`, `learning.*`). Effort: M-L; phone: no.
- **Global sub-agent pause & background prompt launcher:** `delegation.pause`/`status` toggle in `SubAgents` and UI entry for `prompt.background` (`/bg`). Effort: S; phone: no.
- **Message reactions & interim messages:** `message.react` RPC + `message.reaction` and `message.interim` event rendering. Effort: S; phone: no.
- **Personality preset picker & Quick commands editor:** dedicated picker for `personalities` (`config.set` `personality`) and editor for `quick_commands`. Effort: S; phone: no.
- **Bulk session housekeeping:** delete empty chats, bulk-delete, and manual prune (`DELETE /api/sessions/empty`, `POST /api/sessions/bulk-delete`, `POST /api/sessions/prune`). Effort: S; phone: no.
- **Project folder editing & `project.facts`:** edit project name/description/folders (`projects.update`, `add_folder`/`remove_folder`) and show detected manifests/verify commands (`project.facts`). Effort: S; phone: no.
- **Direct file download & streaming upload in Files:** save any Debian file to Android Downloads (`/api/files/download`) and stream large uploads (`/api/files/upload-stream`). Effort: S; phone: final check on device.
- **Git status / diff / branch viewer (`git.py`):** useful for mobile coding workflows, but secondary to chat/agent features. Effort: L; phone: no.
- **Upstream `v0.23.6+` features (after pin bump):** remote/cloud gateway connections (`gateway_connections*.py`, `cloud.py` — aligns with the blocked "Local <-> remote Hermes switch" item), delegation backend routing (`delegation.py`), and multi-bot group chats (`groups.*`).

### 4.3 Intentionally omitted / desktop-only

These Hermes / Hermes Desktop capabilities are deliberately excluded (or replaced by Android-native equivalents) and should **not** be treated as regressions:

- **Messaging gateway & chat platforms** (Telegram, Discord, Slack, WhatsApp, Signal, Matrix, Mattermost, Email, pairing, webhooks, `/handoff`): hidden by design (`MESSAGING_CATS`, `channel_managed`), pending the owner's decision in `backlog-2026-11.md`.
- **Desktop window chrome, multi-pane layout, command palette, HUD, quick entry, keyboard shortcuts, system tray, and PTY host terminal** (`layout.apply`, `pane.reveal`, `tip.show`, `display.*`, `terminal.resize`, `ServerRequestMap`, `/api/pty`, `/api/console`): desktop ergonomics that do not fit a phone touchscreen.
- **Desktop `computer_use`, virtual X11/Wayland display, and non-mobile bundled skills** (28 skills in `default_skills.py` `DEFAULT_DISABLED_SKILLS`: macOS/desktop-only `apple-notes`, `apple-reminders`, `computer-use`, `findmy`, `imessage`, `inspecting-hermes-desktop-dom`, plus gateway/Kanban/external-CLI/heavy-renderer/TUI-debugger/coding-workstation skills `ascii-video`, `box`, `claude-code`, `codebase-inspection`, `codex`, `dogfood`, `github`, `hermes-agent-skill-authoring`, `himalaya`, `manim-video`, `node-inspect-debugger`, `opencode`, `python-debugpy`, `requesting-code-review`, `sdlc-review`, `simplify-code`, `songsee`, `spike`, `systematic-debugging`, `teams-meeting-pipeline`, `test-driven-development`, `xurl`; `bot_desktop.*`, `/api/tools/computer-use/*`): disabled by default on phones via `default_skills.py` (decision: [mobile-default-skills.md](../decisions/mobile-default-skills.md)); Hermux uses Shizuku + `phone_app` instead.
- **Container/cloud terminal backends & iron-proxy** (`docker`, `ssh`, `modal`, `daytona`, `vercel_sandbox`, `singularity`, `proxy.*`, `lsp.*`): Android proot has no Docker daemon or local IDE LSP workflow (advanced users can still reach non-messaging keys in Advanced settings).
- **Desktop real Chrome profile & browser extension control** (`browser.use_real_profile`, `browser.extension_control`): desktop Chrome profile paths do not exist on Android.
- **Desktop password-manager CLI vaults** (`vault.*`, `secrets.*` 1Password/Bitwarden CLI): desktop keychain workflow.
- **Desktop pet, TUI skin, and terminal statusbar chrome** (`pet.*`, `skin.*`, `display.pet`, `display.skin`, `/pet`, `/hatch`, `/statusbar`): TUI/Desktop cosmetics.
- **Desktop local model runtime** (`local_models.py`, `local_runtime.*`): assumes desktop GPU/CPU runtimes; phone-side on-device inference (`llama.cpp` / MLC) is tracked separately as mobile hardware work.
- **In-app Hermes self-updater** (`POST /api/hermes/update`, `updates.*`): owner decision (`docs/decisions/no-update-hermes-button.md`) — Hermes updates ship with tested app releases.
- **Nous Portal in-app payment charging** (`billing.charge`, `subscription.upgrade`): read-only usage/credits are shown in `ProviderUsageCard`; payment actions remain on the web portal.
- **Hermes server-side audio & wake-word pipelines** (`/api/audio/*`, `voice.*`, `wake.*`): replaced by native Android TTS engines, offline sherpa-onnx / Cohere Transcribe 2.0 Nano STT, and Android Live mode.
- **Desktop shared-metrics telemetry** (`shared_metrics.*`): Hermux uses its own opt-in Aptabase stats (`docs/decisions/usage-stats-opt-in.md`).

### 4.4 Hermux-only mobile superpowers (context)

For parity context, Hermux provides substantial capabilities that Hermes Desktop does not ship:

- **Hidden background Android app control (`phone_app` + `BgHost` + Shizuku):** lets Hermes open and drive Android apps on a virtual display while the user keeps the real screen, with a live viewer, "Using `<app>`" status chip, and biometric-gated sensitive-app blocklist (banking, payments, passwords, 2FA).
- **Read-only phone data with taint protection (`phone_data` + `phone_taint.py`):** per-read approval for Contacts, Calendar, Call log, SMS, Location, and photo metadata, with automatic exfiltration gating on subsequent tool calls, terminal commands, `/btw`, and previews.
- **Native Android voice, offline STT, Live mode, and Phone assistant role:** on-device Cohere Transcribe 2.0 Nano and custom sherpa-onnx models, installed Android TTS engine picker, hands-free Live mode with barge-in, power-button assistant trigger, and lock-screen talk-only safety.
- **Android Foreground Service and Live Update / Dynamic Island status chip:** persistent live progress, background notifications with safe Stop/Approve controls, and zero-polling battery discipline (including `slow_desktop_watchers` proot throttling).
- **Mobile-first security hardening:** biometric/screen-lock confirmation when loosening access to Auto or Full access, mutual local authentication (`hermux-local-v1`) on loopback ports, hardened canvas save/open path guards, and strict no-secret backup/reinstall sync.
- **Cross-profile shared providers and in-app sign-ins:** automatic syncing of OAuth logins, API keys, credential pools, and custom endpoints across all bots (`shared_providers.py`), plus in-app Claude PKCE login and Google Workspace OAuth setup wizard.
- **Inline interactive OpenUI cards and mobile Canvas/Gallery:** rich tap-interactive tables/charts/forms via the `openui` skill (`POST /openui/call` read-only allowlist), versioned Canvas documents with phone file open/save, and a unified cross-chat Gallery.
- **Per-chat File Checkpoints ledger and APK reinstall survival:** per-chat safe file rollback (`checkpoints.py`) and safe non-secret UI settings mirroring (`/app-settings`) across APK reinstalls.
