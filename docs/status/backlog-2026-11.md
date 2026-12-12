# Backlog triage and progress (2026-11)

**State:** In progress on `redesign` (updated 2026-11-29). All 3 open `redesign` follow-up PRs (`#241`–`#243`) and all 7 quick/contained non-phone backlog items are merged into `redesign` (`#244`–`#263`); remaining non-phone work consists of the larger web/plugin features below.

**Next:** Work through the remaining larger web/plugin features (backup import from Settings, APK reinstall settings mirror, app language/translations, Hermes Desktop parity audit) or phone-verify `redesign` once a device is available.

**Needs a real phone:** Trying the `redesign` build on a phone (gate for merging `redesign` into `main`), Live mode continuous STT + redesigned screen, notification reading/summarization, on-device LLM, Cactus STT, Clicky-style overlay, phone screenshots for the README, and confirming the 8 already-built items listed under "Built, awaiting phone confirmation".

**Links:** [docs/decisions/hermux-where-it-shows.md](../decisions/hermux-where-it-shows.md), [docs/decisions/approval-needs-fingerprint.md](../decisions/approval-needs-fingerprint.md), [docs/manual-tests.md](../manual-tests.md), [docs/status/ui-revamp.md](ui-revamp.md), [docs/status/repo-rename.md](repo-rename.md).

---

## Done (already built before triage or merged in this workstream)

### Merged into `redesign` during this workstream (2026-11-28 – 2026-11-29)
- [x] Fingerprint / screen-lock confirmation when loosening access to Auto or Full access (one chat, `/yolo`, all chats, approvals) — PR #244
- [x] Rename "Thought process" cards to "Thoughts" — PR #245
- [x] Composer expand button to grow the text box to full height — PR #246
- [x] Bottom sheets draggable up and down with magnetic snap/spring — PR #247
- [x] Remove "Unofficial community project" badge from README — PR #248
- [x] `/btw` tabs inside the side-chat sheet, each indicating which main-chat message it answers from — PR #249
- [x] Settings search covers connectors, providers, config options, skills, and bots — PR #250
- [x] Settings search scopes connectors, providers, and skills to the active bot — PR #251
- [x] "Enjoying Hermux? Star us on GitHub" rare bottom card — PR #252
- [x] Label the agent's version "Hermes agent" (About row, Backend status sheet, version warning, problem reports) while keeping Hermux elsewhere — PR #253
- [x] Fix clipped bottom edge on Connected / Needs setup / Off pills in Settings → Connectors — PR #254
- [x] Fix two timing-race browser e2e checks (`05-questions-and-approvals.cjs` and `12-app-shell.cjs`) — PR #255
- [x] Persistent November 2026 backlog tracker (`docs/status/backlog-2026-11.md`) — PR #256
- [x] Move Prompt cache (Claude) out of Behaviour → Replies into Advanced settings — PR #257
- [x] Clickable links audit & CSV canvas, tool-card task steps, and `/btw` questions — PR #258
- [x] Settings toggle audit & revert failed boolean save in Advanced settings — PR #259
- [x] Disable desktop/macOS-only bundled Hermes skills by default on phones (+ CI wiring) — PRs #260, #261
- [x] Security audit hardening (7 findings across taint AST, `/btw` isolation, canvas save denylist, Mermaid CSS fetch guard, bridged `phone_data`, lock-screen `Branch`, `default_skills.py`) — PR #262

### Already built before this workstream
- [x] Hide "Auxiliary title generation failed: HTTP 429" warning and back off quietly (`hermes/patches/0004`, `web/src/quietstatus.ts`)
- [x] `/btw` Clear button and harder pull-up threshold (230 px + stiffer rubber band)
- [x] Move Auto button next to the model picker — PR #69
- [x] Provider rotation and fallback models (Settings → Models → Fallback models / Keys and logins)
- [x] Connectors (Google Gmail/Calendar/Drive/Docs/Sheets/Contacts, MCP catalog, custom MCP servers, toolsets)
- [x] Fingerprint once per chat session when Auto is off (`docs/decisions/approval-needs-fingerprint.md`)
- [x] Faster model list loading (cached list shown immediately, throttled live refresh)
- [x] Local model servers (Ollama, LM Studio, any OpenAI-compatible server)
- [x] Dynamic TTS/STT lists (installed phone TTS engines; sherpa-onnx STT models by URL)
- [x] OpenUI packaged as a Hermes skill (`openui`)
- [x] App view from chip (tapping "Using `<app>`" opens the live viewer; needs Android 16 phone check)
- [x] Research on how people use Hermes (`docs/research/hermes-usage-and-phone-ui.md`)
- [x] ChatGPT UI prompts & inventory (`docs/design/ui-inventory.md`, `docs/design/chatgpt-ui-prompts.md`)
- [x] Rename UI to Hermux everywhere on screen (repo rename waits on release)
- [x] Multi-question auto-advance on single-choice pick (`05-questions-and-approvals.cjs`)

---

## Open PRs to review / land

- [x] PR #242 (`redesign`): Check a scheduled job's stored schedule when the save reply shows none (F3 follow-up) — merged
- [x] PR #243 (`redesign`): Keep another tab's canvas edit when one document's save fails (F11 follow-up) — merged
- [x] PR #241 (`redesign`): Release microphone on screen navigation and keep phone-data HTML/image guards (F2) — conflict resolved & merged
- [ ] PR #219 (`main`): Lock screen checks slash commands first; approval confirmation per live session — mergeable (owner review for `main`)
- [ ] PR #4 (`main`, external): `docs: add trust boundary overview` — conflicting (owner decision)

---

## Ready to work on without a phone

### Quick / contained items
- [x] **Prompt cache (Claude) setting:** moved out of Behaviour → Replies into Advanced settings (`prompt_caching.cache_ttl`, keeping Hermes's own default).
- [x] **Clickable links in tool output & canvas:** verified tool output, diffs, Markdown/HTML/plain-text canvas already open externally, and added clickable links for CSV canvas tables, tool-card task steps, and `/btw` questions.
- [x] **Default skills:** disabled the 6 desktop/macOS-only bundled Hermes skills (`apple-notes`, `apple-reminders`, `computer-use`, `findmy`, `imessage`, `inspecting-hermes-desktop-dom`) once per profile on phone installs (`default_skills.py`), preserving user overrides via `mobile/.default-skills-v1`.
- [x] **Settings & toggles audit:** audited every switch across Settings (Access & privacy, Appearance, Behaviour, Advanced settings, Voice, Notifications, Connectors, Models, Diagnostics, Stats, Uninstall); all are wired and functional. Fixed a bug in Advanced settings (`ConfigTab`) where a failed boolean save did not revert the optimistic switch flip.
- [x] **Security scan (`hermes-security`):** installed `hermes-security` v0.1.6 and ran dependency audit (`osv-scanner` across 500 packages + `npm audit` in `web/` and `tools/web-e2e/`: 0 vulnerabilities) plus a full security audit of `redesign`'s Android, Python plugin, and React web UI changes. Fixed 7 verified findings: `phone_taint.py` `_py_unclear_write` gaps (`Path` variables, `Path.replace`/`rename`/`symlink_to` destination args, `from io import FileIO`, stdlib file writers), `/btw` sheet closing/resetting on chat switch to prevent cross-chat taint/data leakage, expanded `canvas.py`/`canvas.ts`/`mock.cjs` code-execution save denylist (`site-packages`, `sitecustomize.py`, `usercustomize.py`, `.shortcuts`, `.config/autostart`, `.vimrc`, `.envrc`), Mermaid remote-fetch guard (`@import`, CSS hex escapes, `image-set`/`src`/`cross-fade`, `<image>`, post-render SVG check), bridged `phone_data` `ToolCard` plain-text handling, `Branch` lock-screen guard, and `default_skills.py` `O_NOFOLLOW`/size-cap/`0o600` lock hardening. Full 53-packet `hermes-security` LLM scan (`scan_24997c3595628b40e44ab7d0`) is initialized locally if the owner wants to run it under their chosen Hermes model.
- [x] **README rewrite:** refreshed `README.md` with current verified engineering metrics (`2,518` browser checks in `45` files, `1,148` web unit tests, `83` plugin/script/JVM test files, `974` spec-checked items, `127` contract tests), `redesign` capabilities (glass & motion, Dynamic Island, nested sub-agents, multi-tab `/btw`, multi-bot profiles/rotation, OpenUI skill), and updated security history.
- [x] **Animation story:** documented the cohesive motion narrative across Web (`motion.css`, `agent-motion.css`, `motion.ts`, `agentmotion.ts`) and native Android (`IslandMotion.java`) in `docs/design/animation-story.md` and linked it from `README.md`.

### Medium / larger features (web & plugin work, final check on device)
- [x] **Provider usage, quota & loading bars:** surface remaining quota and subscription/API consumption bars per provider and account (on-demand plugin endpoint with sanitization and 60 s cache, `ContextSheet` Account quota + *All providers* link to Settings → Models, `ModelSheet` compact preview, Settings → Models connected rows inline bars, `ProviderSheet` quota card, and `KeyPoolSection` per-account bars).
- [x] **Import a Hermux backup from Settings:** export, preview, and restore `.tar.gz` backups anytime from Settings → About & help → Backup & restore (`backup.py`, `POST /backup/export`, `/backup/inspect`, `/backup/import`, `web/src/backup.ts`, `Backup.tsx`), keeping API keys off by default with strict archive validation, atomic staging/rollback, and allowlisted settings restore (excluding `hm.yolo.v1`).
- [x] **Survive APK reinstall without in-app uninstall:** mirror safe non-secret app UI settings (theme, text size, glass, motion, model bar, voice, favourites, custom models, live mode, profile) into `~/.hermes/mobile/app-settings.json` (`GET`/`PUT /app-settings`) with debounced zero-polling sync and automatic restore on first connect after a fresh APK reinstall, strictly excluding `hm.yolo.v1` and security/approval keys.
- [x] **App language setting & translations:** lightweight zero-dependency i18n framework (`web/src/i18n.ts`, `web/src/locales/{en,ar,es,fr,de,zh}.ts`), Settings → Appearance → Language picker (with Settings search indexing and `hm.lang` reinstall/backup sync), instant live switching, and Arabic RTL polish across `styles.css`, `panel.css`, `menu.css`, `glass.css`, and `motion.css`.
- [x] **Hermes & Hermes Desktop parity audit:** code-verified item-by-item comparison of settings, Gateway RPCs, slash commands, and Dashboard REST APIs against official Hermes and Hermes Desktop ([docs/status/hermes-parity-audit.md](hermes-parity-audit.md)).
- [x] **Load earlier messages from Hermes:** fetch chat history in pages (50 latest messages on open via `session.resume({ omit_messages: true })` + `GET /api/sessions/{id}/messages?limit=50&order=latest` + 50 per "Load earlier messages" tap via `before_cursor`, with graceful fallback to full `session.resume` messages on older Hermes builds, anchored scroll position, bounded message-search jump paging, and translations in all 6 languages).

---

## Waiting on owner (decisions & owner-only actions)

- [ ] **Support link:** choose GitHub Sponsors vs. Ko-fi (or drop) to add to Settings → About and README.
- [ ] **"Blue" features list:** paste the feature list from the private notes/link so it can be triaged.
- [ ] **Bots messaging gateway (Telegram, etc.):** decide whether to add Hermes's messaging gateway or keep it omitted.
- [ ] **Repository rename & release:** approve renaming the repository to Hermux after the next release (`docs/status/repo-rename.md`).
- [ ] **Usage stats ("telemetry") activation:** add the Aptabase key so opt-in unique-user stats go live (UI and "How did you hear about us?" are built).
- [ ] **Deploy Report a problem relay:** deploy the relay service (`relay/`).
- [ ] **Run ChatGPT UI prompts:** run the written prompts in `docs/design/chatgpt-ui-prompts.md` to generate UI ideas.
- [ ] **App-uninstall demo video:** record the phone-to-phone uninstall demo with the new UI.

---

## Needs a physical Android phone

### New / unfinished device work
- [ ] **Test & merge `redesign` → `main`:** verify the accumulated `redesign` build on a phone and merge into `main`.
- [ ] **Live mode continuous listening:** replace Android SpeechRecognizer's per-phrase stop/restart (which causes cut-offs) with continuous on-device listening that transcribes and sends when speech stops.
- [ ] **Live mode look & animations:** build Live mode's dedicated screen using the `redesign` glass/motion system.
- [ ] **Read & summarize phone notifications.**
- [ ] **On-device local model:** run a model directly on the phone (`llama.cpp` or MLC).
- [ ] **Cactus on-device STT engine** + clearer "add an engine" flow for TTS.
- [ ] **Clicky-style screen guidance:** highlight/point on the real screen to show where to tap.
- [ ] **README screenshots:** full phone control, background app control, and Dynamic Island / chip states (working, "Using `<app>`", Done).

### Built, awaiting real-phone confirmation (8)
- [ ] `/yolo` still asking for approval (needs reproduction on phone to see what prompted).
- [ ] Done chip staying until the chat is opened (reproduce if it still dismisses early).
- [ ] Autostart onboarding step showing on phones without an Autostart setting (check vendor detection).
- [ ] "Install all" in onboarding on a fresh install.
- [ ] Tablet side-by-side layout and divider polish on a real tablet.
- [ ] Reinstalling APK without in-app uninstall keeping chats/data.
- [ ] Tapping the "Using `<app>`" chip opening the live viewer + Android 16 thumbnail check.
- [ ] Cold launch speed timing run and model list loading feel on device.

---

## Blocked on upstream

- [ ] **Local ↔ remote Hermes switch:** integrate official Hermes Mobile remote-connection code once released so Hermux can switch sessions between local and remote Hermes Desktop.

---

## Dropped / resolved by owner decision

- [x] **Licence:** stays MIT (2026-11-29).
- [x] **Meta open-source UI repo:** dropped (2026-11-29).
- [x] **ASCII Hermux logo:** dropped (2026-11-28).
