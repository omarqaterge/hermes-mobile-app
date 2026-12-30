# Fixes to Hermes itself

Hermux runs an unmodified [Hermes Agent](https://github.com/NousResearch/hermes-agent) build, plus the small
fixes in `patches/`. Each one is a plain `git format-patch` file, applied on top of the Hermes build the app is made for
(`web/vendor/hermes-shared/.hermes-commit`) and offered upstream, so the list shrinks as Hermes merges them.

| Patch | What it fixes | Upstream |
|---|---|---|
| `0001-fix-agent-keep-marker-merged-user-rows-addressable` | A message merged into a model-switch marker could not be edited or retried ("target user message is no longer in session history") | NousResearch/hermes-agent@696f6e9, already on Hermes main: a backport for the pinned build |
| `0002-fix-tui_gateway-keep-the-prompt-a-model-switch-marker-absorbed` | The message sent right after a model switch (or the first message, when the model was picked before it) disappeared from the model's history at the next switch, while the chat still showed it | Offered upstream (Refs NousResearch/hermes-agent#131382) |
| `0003-perf-yaml-reuse-a-per-thread-reader-in-safe_load` | Every YAML read built a new parser (~7 ms each on a phone), so a skill scan took ~1.8 s while holding up the chat's other requests at start-up; now ~0.5 s | To be offered upstream (branch `perf/yaml-reuse-parser`) |
| `0004-fix-title-back-off-quietly-when-the-title-model-s-provider-is-busy` | A rate-limited title model ("Auxiliary title generation failed: HTTP 429") warned in every new chat and got one more request per chat; now it is logged only, title requests back off (60 s doubling to 30 min) and the chat keeps its instant title until a later turn names it | To be offered upstream |
| `0005-fix-models-dynamically-discover-new-provider-models` | New models released on OpenAI API, Google Gemini, and OpenRouter were hidden behind static lists; now OpenAI appends live chat/reasoning models from `/v1/models` (filtering non-chat entries and redundant dated snapshots), Gemini queries native v1beta `/models?pageSize=100` using header auth (`x-goog-api-key`), and OpenRouter appends up to 250 newest live tool-calling chat models from its single `/api/v1/models` fetch | To be offered upstream |
| `0006-perf-change-watcher-dynamic-sleep-and-idle-backoff` | `tui_gateway/change_watcher.py` woke every 0.5 s regardless of watch cadence or connected clients; now it sleeps dynamically to the next due watch (configurable via `HERMES_WATCHER_MIN_TICK_S`), backs off when zero clients are connected (`HERMES_WATCHER_IDLE_TICK_S`) while waking immediately on client connect, throttles approval-mode checks, and only wakes room drivers when group watches run | To be offered upstream |
| `0007-perf-dashboard-idle-loops-and-startup-warmup` | Dashboard background loops polled at idle and eagerly warmed heavy modules at startup; now `HERMES_DASHBOARD_SELFTEST_INTERVAL` (`<= 0` disables), `HERMES_DISABLE_EAGER_WARMUP`, and `HERMES_AUTO_ARCHIVE_INITIAL_DELAY_S` gate startup/idle work, the PTY reaper waits on an `asyncio.Event` when no PTYs exist, and the session notification poller stretches or parks its queue wait when no background work is active | To be offered upstream |
| `0008-perf-status-endpoint-and-config-mtime-cache` | `GET /api/status` repeatedly parsed `config.yaml`, opened `state.db` three times, re-read `install_id`, and refreshed gateway topology every 10 s; now raw config reads reuse an mtime/size-keyed cache with copy isolation, `state.db` probes coalesce into one read-only open with FTS-idle caching, `install_id` is memoized per home root, topology cache TTL rises to 60 s with `profiles/` mtime invalidation, and `/api/status` serves a 5 s profile-isolated snapshot cache | To be offered upstream |
| `0009-perf-context-breakdown-cache-static-tiers` | `session.context_breakdown` rebuilt static prompt/tool/rule/skill token counts on every call and scanned context files twice on cold calls; now static breakdown tiers and context-file manifests are cached on the agent (invalidated on `invalidate_system_prompt()` or tool list changes), and cold RPCs share a scoped `context_discovery_memo()` so each context file is read and threat-scanned once | To be offered upstream |
| `0010-perf-web-server-lazy-heavy-imports` | Importing `hermes_cli.web_server` eagerly loaded ~818 unused agent/tool/local-runtime/wake-word/psutil modules (+64–75 MB RSS on cold boot); now compaction summary markers live in the dependency-free `agent.compression_marker` leaf, `web_routers/sessions.py` imports `is_malformed_db_error` from `hermes_state_errors`, `hermes_cli/local_runtime` and `web_routers/local_models.py` are lazy (with PEP 562 `__getattr__` seams), and eager `agent.model_metadata` / `tools.wake_word` / `toolsets` / `psutil` imports in config/kanban modules are deferred | To be offered upstream |
| `0011-perf-web-server-idle-wakeups-and-asgi-middleware` | Uvicorn's 10 Hz `main_loop` poll and hardcoded 2 s `_loop_heartbeat` accounted for ~630 idle wakeups/min, and 6 Starlette `BaseHTTPMiddleware` layers added TaskGroup/task overhead to every HTTP request; now `_EventDrivenUvicornServer` (`HERMES_UVICORN_IDLE_LOOP=1`) parks on an `asyncio.Event` at 0 Hz with a lazy 1 s-cached HTTP `Date` header, `_loop_heartbeat` is gated by `HERMES_LOOP_HEARTBEAT_S`, all dashboard HTTP middleware layers are pure ASGI preserving exact order and auth/host/plugin-gate semantics, `HERMES_THREAD_STACK_KB` and `HERMES_ANYIO_THREADS` are honored, and `/api/status` serves cached pre-encoded UTF-8 JSON bytes | To be offered upstream |
| `0012-perf-sqlite-session-list-and-tool-result-indexes` | `/tool-result` lookups did a full `SCAN messages`, session-list previews scanned non-user rows and ran `REPLACE()` over untruncated multi-KB `content`, and SQLite page cache was only configurable via `config.yaml`; now `idx_messages_tool_call_id` (partial), `idx_messages_session_role_ts_id`, `idx_sessions_list_opt`, and partial `idx_sessions_pinned_opt` eliminate scans/temp B-trees, legacy NULL session flags are healed on open, `_PREVIEW_RAW_SELECT` slices via `SUBSTR()` before `REPLACE()`, and `apply_database_pragmas()` honors `HERMES_SQLITE_CACHE_KB` | To be offered upstream |
| `0013-perf-tui-gateway-event-driven-idle-loops` | Remaining `tui_gateway` background loops still woke periodically while idle; now `HostedRoomRuntime` parks on `_wake.wait()` at 0 Hz when zero hosted rooms/leases exist (woken on room create/send/promote/stop), `_NotifStopEvent` pushes `_NotifStopSentinel` onto custom queues without `not_empty` so `_notif_wait_queue` blocks without 0.5 s polling slices, and `methods_display_watch` honors `HERMES_DISPLAY_LEASE_POLL_S` (including `<= 0` to stop after seeding) | To be offered upstream |

## On the phone

`phone/install.sh` copies the patches into Debian and runs `phone/hermes-patches.sh apply`. The changes sit in the Hermes
checkout as ordinary uncommitted edits, so you can always see and undo them (inside Debian):

```bash
bash ~/.hermes/scripts/hermes-patches.sh status ~/.hermes/hermes-mobile-patches   # applied / pending / upstream / conflict
bash ~/.hermes/scripts/hermes-patches.sh revert ~/.hermes/hermes-mobile-patches   # back to upstream's files
git -C ~/.hermes/hermes-agent diff                                               # exactly what changed
```

`install.sh` restarts a running Hermes so the change loads; after a manual `apply`/`revert`, re-run it or reboot the
phone. `apply` is all or nothing: a
patch that no longer fits the installed Hermes stops it with nothing changed. A patch whose upstream commit Hermes already
contains reads as `upstream` and is skipped. `hermes update` stashes the edits and puts them back after the update.

## Changing the list

- **New fix:** make the commit in a `hermes-agent` clone checked out at the pinned build, with a test that fails without
  it, then `git format-patch -1 --no-signature -o hermes/patches` and number it after the last one. Open the same fix
  as a PR upstream (rebased onto their `main`) and link it in the table.
- **Moving to a newer Hermes** (together with `web/vendor/hermes-shared`): also set `HERMES_COMMIT` in `phone/bootstrap.sh` to the new
  full SHA, the same as `.hermes-commit`/`.hermes-version` (new installs get exactly that build; CI's `tools/test_bootstrap_pin.sh`
  enforces it); delete the patches that read `upstream`,
  re-make any that read `conflict` on the new build, and update the table.
- `tools/test_hermes_patches.sh` (also run by CI) checks that every patch applies to the pinned build and reverts cleanly,
  and shows how each one fares on upstream `main`.
- Checking 0002 by hand: `tools/hermes_repro_model_switch.py` reproduces the lost message on a Hermes checkout with a fake
  model (no key needed); `tools/probe_model_switch.py` runs the same story against the phone's real Hermes and models.
