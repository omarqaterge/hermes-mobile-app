### 2.5 Battery: what wakes the phone

Hermes runs under proot, which roughly doubles the cost of anything that polls, so the design avoids polling and
holds the CPU only while there is work (measurements: `docs/battery.md`, `docs/battery-report.md`).

- **No permanent wake lock.** `hermes-services` releases a Termux wake lock left by older versions once per boot
  and removes `termux-wake-lock` from the boot script.
- **Supervisor loops.** A program that keeps ending within a minute is started less often (10 s doubling to 5 min), and the
  `dashboard` loop starts nothing while another dashboard answers: one HTTP request a minute from bash while the phone is
  awake, instead of Debian every 14 s (6.2).
- **Working wake lock.** `HermesService.updateWake` holds one non-reference-counted partial wake lock
  (`hermes:working`) until the latest of: the last status beat + 55 s while a turn works, an approval's deadline
  + 5 s, the cron alarm's hold. A turn whose beats stop for 50 s (`WORKING_TTL_MS`) is treated as over.
- **Cron.** The ticker reports the next due job (`wake_at`); the service sets an exact (or inexact, if exact alarms
  aren't allowed) `RTC_WAKEUP` alarm, holds the CPU up to 150 s when it fires, pokes the ticker on 9122 and releases
  early on `cron_idle`. The alarm time is saved and re-armed after the app restarts.
- **Service timers** use `Handler.postDelayed` (no CPU wake): the update check every 12 h, the one Shizuku check at
  90 s, the bg-app card's 130 s expiry. While local authentication's compatibility window is open (2.3), one inexact
  `ELAPSED_REALTIME` alarm an hour (`HermesService.lookLater`, never waking the phone: delivered at its next wake),
  gone once the window is closed.
- **Waiting for Hermes.** `HermesService.watchReady` probes the dashboard with capped exponential backoff
  (`500 ms → 1 s → 2 s → 4 s`) on the bounded `SVC_POOL` executor (no wake lock), only after the page asks
  (`watchHermes`, once per outage) and only while the app is on screen. It stops when the dashboard answers, when
  the app leaves the screen, or after 3 minutes (`READY_WATCH_MS`). A port nobody listens on refuses at once, so a
  try does not reach Python or proot.
- **WebView background lifecycle.** `MainActivity` keeps `RENDERER_PRIORITY_IMPORTANT` (`waivedWhenNotVisible=false`)
  and avoids `web.onPause()` / `pauseTimers()` (waiving the renderer to `adj=900` causes OEM power managers to freeze
  it, leaving a black frame on return until the first tap). Because Chromium also reclaims its `DrawFunctor` after 10 s
  hidden (`FUNCTOR_RECLAIM_DELAY_MS`) and OEM managers may still idle the renderer during screen-off, returning via
  `onResume`, `onWindowVisibilityChanged(VISIBLE)`, or `onWindowFocusChanged(true)` runs a one-frame zero-layout paint
  nudge (`window.__hmRepaint`) paired with `WebView.requestLayout()` and `WebView.postVisualStateCallback` so `invalidate()`
  runs *after* fresh tiles commit. While hidden, Android's `WindowVisibility(GONE)` plus `window.hermesPause()` stop
  page timers and animations, `onTrimMemory` evicts idle transport pools, idle STT models, and frame caches, and
  `onDestroy` detaches and destroys the WebView. Approval countdown notifications pause 1 Hz updates while the screen
  is off and resume on `ACTION_SCREEN_ON`.
- **Dashboard & Hermes idle tuning.** `hermes-services` launches the dashboard directly via `env` with `MALLOC_ARENA_MAX=2`,
  `MALLOC_MMAP_THRESHOLD_=131072`, `MALLOC_TRIM_THRESHOLD_=131072`, `HERMES_DASHBOARD_SELFTEST_INTERVAL=0`,
  `HERMES_DISABLE_EAGER_WARMUP=1`, `HERMES_AUTO_ARCHIVE_INITIAL_DELAY_S=3600`, `HERMES_WATCHER_MIN_TICK_S=2.0`,
  `HERMES_WATCHER_IDLE_TICK_S=60.0`, `HERMES_STATUS_CACHE_TTL_S=10`, `HERMES_DISABLE_NOUS_KEEPALIVE=1`,
  `HERMES_GATEWAY_HEARTBEAT_REFRESH_S=0`, `HERMES_UVICORN_IDLE_LOOP=1`, `HERMES_LOOP_HEARTBEAT_S=0`,
  `HERMES_SQLITE_CACHE_KB=2000`, `HERMES_ANYIO_THREADS=12`, `HERMES_THREAD_STACK_KB=512`, and
  `HERMES_DISPLAY_LEASE_POLL_S=30` (paired with Hermes patches `0006`–`0013` and plugin watcher throttling / post-boot
  and post-turn `gc.collect()` + `malloc_trim(0)`). `cron_ticker.py` merges its wake reporter into the single tick loop,
  caches jobs/homes, and sleeps dynamically up to 3600 s (`WAKE_CHECK=600`) when no job is due soon.
- **Page timers** stop or slow down when the page is hidden: the status line's elapsed-time ticker (`useElapsed` in `Tray.tsx`, 1 s) runs only while a turn runs, the page is visible and the status line is on screen (not while the composer's tray is closed), and clears itself on `visibilitychange` to hidden, when the turn ends and on unmount; socket beat 15 s (`gateway.ts`), health ping every
  minute while visible and the full `GET /api/status` (~0.26 s of dashboard CPU) every 10 minutes or when the
  status sheet opens (`health.ts`), activity poll 3 s while the banner shows something else 9 s (`activity.ts`),
  canvas list every 6 s only while the panel is open. Chromium freezes the hidden page about a minute in; the
  liveness logic treats that gap as a freeze, not a dead socket.
- **Glass and animations** (`docs/decisions/redesign-costs-no-speed-or-battery.md`) add no timer, no polling and no
  wake. One-off movements are under half a second and change only position, scale or opacity; a second after the last
  change no animation runs. Every CSS animation stands still while the app is away (`setAppAway` from
  `window.hermesPause` and `visibilitychange`, `<html data-app-away>`), and one given to `pauseWhenHidden` also while
  its element is off screen. At most three surfaces blur at once. Glass starts on and Animations follow only the
  phone's "Remove animations" (the phone's memory and cores play no part; the shell cannot tell the page that battery
  saver is on). With Glass effects off and Animations Off, scrolling and a streamed reply cost what they did before
  glass and motion, and the chat list opens at once (numbers in `docs/performance-history.md`).
- **The agent's animations** (3.2, Agent motion) add no timer, poll or per-frame script: each is a CSS animation that
  exists only under Full and only while its state is true (a turn runs, Hermux thinks, a step or a sub-agent runs, the
  chat list shows a chat that needs you), stepped to about 24 frames a second, a transform or an opacity of a layer that
  already exists, and stands still while the app is away or its element is off screen. Two repeating animations at
  most: the text box's light and the newest live thing (a reply's orb or caret, a running step, a sub-agent group's line
  or lanes); while Hermux waits for the person, none. The step's ring is the spinners' shared 8 Hz tick, as before.
- **Termux loops:** `hermes-services` uses a zero-fork bash-builtin PID fast-path when all services are already
  running; the app-keeper stays in-process, probes 9121 every 300 s via `/dev/tcp`, verifies with `hm-local hello`
  every 6th round (`HM_KEEPER_HELLO_EVERY=6`, every 30 min), and only starts a Java VM (`am`) when the service is
  down or doesn't verify; memory sync runs natively in Termux (zero proot boots) when `python3` and `git` are
  available, checking a dirty marker (`memory-dirty`) and file mtimes in pure bash every 300 s (`HM_MEMSYNC_POLL`) and pulling remotes
  every 30 min (`HM_MEMSYNC_REMOTE_EVERY`).
