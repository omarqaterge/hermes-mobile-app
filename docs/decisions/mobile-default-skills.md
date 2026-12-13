# Turn off non-mobile bundled skills by default on phones

**Decided:** 2026-12-13, by the owner (for `redesign`).

Hermes ships 58 bundled skills written for macOS, Hermes Desktop, messaging gateways, external desktop CLIs, heavy
desktop rendering toolchains, and software-development workstations. On an Android phone those skills waste system-prompt
tokens and clutter the Skills screen and `/` autocomplete menu when they cannot run or do not fit everyday mobile use.
Previously `default_skills.py` only disabled the 6 macOS/desktop-only skills (`DESKTOP_ONLY_SKILLS`).

**So:**

- Disable 28 bundled skills by default on Android phones (`DEFAULT_DISABLED_SKILLS` in
  `hermes-plugin/hermes-mobile/default_skills.py`), leaving them visible and toggleable in Skills so any user who wants
  one can turn it back on permanently.
- **Disabled by default — macOS and Hermes Desktop (`DESKTOP_ONLY_SKILLS`, 6, unchanged from v1):**
  `apple-notes`, `apple-reminders`, `computer-use`, `findmy`, `imessage`, `inspecting-hermes-desktop-dom`.
- **Disabled by default — non-mobile gateways, desktop CLIs, heavy renderers, TUI debuggers, and coding-workstation
  workflows (`NON_MOBILE_EXTRA_SKILLS`, 22, added in v2):**
  - Messaging gateway, Kanban dispatcher, and upstream repo authoring: `teams-meeting-pipeline` (Teams gateway,
    [app-is-the-only-front-end.md](app-is-the-only-front-end.md)), `sdlc-review` (Kanban worker),
    `hermes-agent-skill-authoring` (upstream `hermes-agent` repo PRs, explicitly not for user-local skills).
  - External desktop coding-agent CLIs: `claude-code`, `codex`, `opencode`.
  - Heavy desktop media toolchains and missing external CLIs: `manim-video` (Manim CE + `texlive-full`), `ascii-video`
    (heavy FFmpeg ASCII video rendering), `songsee` (requires Go toolchain), `himalaya` (external IMAP/SMTP CLI; phones
    use Google Workspace), `box` (Box CLI), `xurl` (X developer CLI).
  - TUI / DAP debuggers and software-dev workstation workflows: `node-inspect-debugger`, `python-debugpy`,
    `codebase-inspection`, `dogfood`, `github`, `requesting-code-review`, `simplify-code`, `spike`,
    `systematic-debugging`, `test-driven-development`.
- **Kept enabled by default (30 bundled skills + the `openui` plugin skill):**
  `hermes-agent` (essential), `google-workspace`, `email-inbox-triage`, `maps`, `pdf`, `docx`, `xlsx`, `powerpoint`,
  `document-to-action-items`, `meeting-action-items`, `weekly-review-planning`, `product-price-monitor`,
  `competitor-news-monitor`, `grounded-citations`, `blocked-page-recovery`, `arxiv`, `llm-wiki`, `youtube-content`,
  `humanizer`, `baoyu-infographic`, `songwriting-and-ai-music`, `notion`, `airtable`, `obsidian`, `gif-search`,
  `architecture-diagram`, `claude-design`, `design-md`, `p5js`, `popular-web-designs`.
- **Preserve user overrides and rollback safety:** seeding is guarded per profile by `<profile>/mobile/.default-skills-v2`
  (and also writes `.default-skills-v1` on fresh profiles so rolling back to `main` never re-disables a skill the user
  turned back on). Profiles that already carry `.default-skills-v1` receive only the 22 newly added skills in
  `NON_MOBILE_EXTRA_SKILLS`, never re-disabling any v1 skill the user had already turned back on. Seeding runs on
  dashboard startup and `POST /profiles/link` for the root profile and all named profiles (`seed_all_if_on_phone`), as
  well as on agent `register(ctx)` (`seed_if_on_phone`).
