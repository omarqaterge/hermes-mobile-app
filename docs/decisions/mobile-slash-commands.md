# Trim non-mobile and UI-covered slash commands from the `/` menu

**Decided:** 2026-12-13, by the owner (for `redesign`).

Hermes's `commands.catalog` includes dozens of slash commands written for the terminal TUI, desktop apps, Docker hosts,
or multi-user messaging gateways, as well as commands the `redesign` interface now covers with dedicated buttons, sheets
and screens. Leaving them in the composer's `/` autocomplete menu clutters mobile autocomplete with entries that do
nothing on Android, contradict mobile safety rules, or behave worse than the native UI (for example `/queue` submits
immediately instead of queuing, `/branch` branches only inside the hidden slash worker, and `/retry`/`/undo` leave
stale messages on screen).

**So:**

- Hide these commands (and their aliases) from the mobile `/` autocomplete menu via `APP_COVERED` in
  `web/src/commands.ts`. Manually typed commands still go through `runSlash` with its existing lock-screen,
  phone-data (`detachedWork`) and approval-loosening guards unchanged.
- **Removed from the `/` menu — terminal, TUI, desktop or server-only:**
  - `/mouse`, `/density`, `/logs` — Hermes `_TUI_EXTRA` terminal commands with no mobile UI equivalent.
  - `/battery`, `/focus` — terminal status-bar and focus-view toggles ignored by the WebView UI.
  - `/prompt` (alias `/compose` was already hidden) — CLI `$EDITOR` composer.
  - `/wake` — desktop Python wake-word listener (Hermux uses native Android voice and Live mode).
  - `/egress` — Docker egress proxy status (Android/proot has no Docker).
  - `/handoff` — hand off to Telegram/Discord/etc. ([app-is-the-only-front-end.md](app-is-the-only-front-end.md)).
  - `/browser` — desktop Chromium CDP attachment.
  - `/journey` (aliases `/learning`, `/memory-graph`) — CLI ANSI timeline with interactive `stdio` subcommands.
  - `/whoami` — multi-user messaging-gateway role check (`admin`/`user`).
  - `/codex-runtime` (alias `/codex_runtime`) — desktop Codex app-server runtime toggle.
  - `/subscription` (alias `/upgrade`), `/topup` — Nous Portal CLI billing helpers that try `webbrowser.open()` inside
    proot Debian; provider setup and quota live in Settings → Models.
- **Removed from the `/` menu — mobile architecture and safety policy:**
  - `/bg` — background sessions are held back ([nested-chats.md](nested-chats.md)).
  - `/heartbeat` (alias `/hb`) — runs an in-process timer inside the ephemeral slash worker instead of the live chat;
    durable schedules belong in the Scheduled (`cron`) screen.
  - `/debug` — uploads unscrubbed Hermes logs externally; use Settings → About & help → Report a problem instead.
- **Removed from the `/` menu — covered by native `redesign` UI:**
  - `/queue` (alias `/q`), `/steer` (alias `/s`) — composer Queue and Steer buttons plus inline queue cards.
  - `/branch` (alias `/fork`) — assistant message Branch action (`session.branch`, lineage and lock-screen aware).
  - `/retry`, `/undo` — assistant message Retry, user message Edit, and Chat menu → Undo last turn.
  - `/rollback` — Chat menu → File checkpoints.
  - `/save` — Chat menu → Share (Android share sheet).
  - `/export`, `/import` — Settings → About & help → Backup & restore.
  - `/approvals` — composer Auto button and Settings → Access & privacy → Approvals.
  - `/tools` — Settings → Connectors and Behaviour (the CLI command modifies `platform="cli"` and resets only the worker).
  - `/status`, `/version` (alias `/v`) — Backend status sheet, Chat details sheet, and Settings → About & help.
  - `/help` — dumps the full CLI list (including hidden terminal commands); the `/` menu itself is the command list.
- **Kept in the `/` menu (21 built-ins + all skills):**
  - Core mobile / UI-paired: `/btw`, `/yolo`, `/goal`, `/subgoal`, `/personality`, `/learn`, `/refine`, `/moa`,
    `/bundles`, `/plan`, `/review`, `/init`.
  - Power-user / partial-UI-overlap kept for now: `/compress`, `/context`, `/usage`, `/agents`, `/loop`, `/diff`,
    `/worktree`, `/suggestions`, `/blueprint`.
- **Deferred for a later decision:** whether to expose `/fast` in the `/` menu (currently hidden as `"advanced"` in
  `web/vendor/desktop-slash-registry.json` despite `gateway.ts` handling it via `config.set`) and whether to filter or
  remove the unused `CommandsSheet` in `web/src/components/Sheets.tsx`.
