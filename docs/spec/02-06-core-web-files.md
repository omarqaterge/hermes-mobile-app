### 2.6 Core web files

These files carry the plumbing every screen uses. Screens are in 3.

- `main.tsx` — entry point; imports `secure-bridge.ts` first, then the styles (`styles.css`, then `glass.css` and
  `motion.css`), applies the saved language (`applyLang`), theme and the look (`applyLook`), opens the first-run flow on a fresh install and renders
  `App` (3.1).
- `i18n.ts` and `locales/{en,ar,es,fr,de,zh}.ts` — lightweight zero-dependency app internationalisation and RTL support: `LANG_KEY` (`hm.lang`), `LocaleCode`, `LangChoice`, `LangOption`, `LANG_OPTIONS`, `LOCALES`, `MessageKey`, `Messages`, `LangState`, `isValidLang`, `langNativeName`, `savedLang`, `resolveLang`, `isRtl`, `t`, `applyLang` (sets `<html lang>` and `<html dir="rtl|ltr">` live without reload), `setLang` (persists and notifies `settings-dirty.ts`), and `useLang` (`useSyncExternalStore` React hook). English (`locales/en.ts`) is the typed source of truth; `i18n.test.ts` enforces 100% key and `{var}` placeholder parity across all locales.
- `glass.css` — the glass material (`docs/decisions/glass-and-motion.md`, Exact LC-2 + Zero Edge): its tokens per theme
  (`--glass-filter`, `--glass-panel-filter`, `--glass-tint`, `--drawer-bar-tint`, `--glass-edge` for inner dividers/fields,
  `--glass-shadow`, `--glass-bar-shadow`, `--glass-bar-bottom-shadow`, `--glass-sheet-shadow`, `--glass-dim`,
  `--glass-accent`, `--glass-err`, `--glass-group`, `--glass-field`, `--scrim`, with `--glass-blur: 14px`), the `.glass`
  class and the surfaces that carry it (bars, sheets, dialogs, toasts, the slash menu, the tray hint, the scrubber's
  label), the solid fallback (`html[data-glass='off']` and WebViews without `backdrop-filter`), and the chat screen's
  layout under its bars (3.2, Bars). Details in 3.20, Glass.
- `motion.css` — the motion system: springs (`--spring-settle`, `--spring-bounce`, `--spring-gentle`), the fade curve
  (`--ease-fade`), lengths (`--motion-quick`, `--motion-base`, `--motion-settle`, `--motion-bounce`,
  `--motion-stagger`, `--cascade-stagger`), how far things travel (`--motion-move`), the Crisp Cascade · 0.85x reveal
  animations (`cascade-step`, `cascade-rail`, `.turn-reveal`, `.cascade-sub`), the three levels and what moves (3.20, Motion).
- `motion.ts` — the look's two settings and the motion helpers: `MotionLevel`, `defaultMotion`,
  `motionChoice`, `defaultGlass`, `glassChoice`, `motionLevel`, `glassOn`, `applyLook`, `setMotionLevel`, `setGlass`,
  the hooks `useMotionLevel` and `useGlass`, `lessMotion` (true when movement should be left out), `stagger` (a row's
  arrival delay), `cascade` (Crisp Cascade · 0.85x stagger delay style for `.turn-reveal` and `.cascade-sub`, capped at index `8`),
  and `setAppAway` / `pauseWhenHidden`, which stop CSS animations while the app is away or an element
  is off screen (2.5). Tests in `motion.test.ts`.
- `agentmotion.ts` — the states the agent's animations are tied to (3.2, Agent motion), each a pure function with no
  timer: `composerLight` (`Light`: `working` while a turn or the chat's sub-agents run, `waiting` while Hermux waits for
  the person, else none), `stepEnd` (`StepEnd`: how a step seen running ended, `done` or `failed`; null for one read
  from history), `toolLive` (a tool card runs while `running` or `generating`), `noteSent` / `justSent` (the message the
  composer just sent, within `SENT_WINDOW_MS`, lifts once), `turnTick` (one light tick on the phone when a turn finishes
  on screen with an answer: same chat, page visible, not over the lock screen), `liveStep` (the one running tool card
  whose words shimmer: the newest of the running turn, none while a sub-agent group's line shimmers) and `workRail`
  (`RailPos`, `RailInfo`, `RailInput`: computes the vertical process rail positions and active/waiting links for
  contiguous thinking and tool rows, stopping cleanly before the reply). Tests in `agentmotion.test.ts`.
- `AgentMotion.tsx` (in `components/`) — the shared pieces of those animations: `EdgeLight` (the light round the text
  box and the background-app card: an always-present `.edge-light` whose conic layer turns under a mask while
  `working`, amber and still while `waiting`, fading in and out, given to `pauseWhenHidden` while it turns), `ThinkOrb`
  (the turning, breathing orb beside "Thinking…"),
  `DrawnMark` (a tick or a cross that draws itself once when `draw` is set) and `useStepEnd` (`stepEnd` kept across
  renders, so a mark draws once).
- `agent-motion.css` — every animation of 3.2 Agent motion, on `motion.css`'s tokens only, imported by `main.tsx` after
  `pages.css`.
- `barinsets.ts` — the heights of the chat screen's two bars: `watchBars` measures them with a `ResizeObserver` and
  writes `--bar-top` / `--bar-bottom` on `.stage`; `barInsets()` gives them to the scroll code and `onBarInsets` tells
  a listener when they change (3.2, Bars). The `Insets` type is `{ top, bottom }`.
- `library.ts` — which part of the Library page shows (`LibraryPart`: `canvases`, `files`, `projects`), remembered in `hm.libraryPart` (`savedPart`, `savePart`), and `openLibrary(part?)`, which opens the page (3.14).
- `search.ts` — helpers and API loaders for the unified Search screen (`SearchScope`, `ChatFileItem`, `filterSessions`, `buildFileJump`, `fetchChatFiles`, `fetchGallerySearch`, `openChatFromSearch`) across chats, canvas artifacts and sent/received chat files (3.13). Tests in `search.test.ts`.
- `SearchScreen.tsx` (in `components/`) — full-screen unified Search page (`screen = 'search'`, 3.13) with scope tabs (All, Chats, Canvases, Files), live chat/message/sub-agent/canvas/file search, in-app canvas & file/document viewers, and Go to chat / Open canvas actions.
- `panelvalues.ts` — the short values on the side panel's rows (3.13): `refreshPanelValues` reads the jobs and skills lists when the panel opens (docked: at start and when the app returns), at most once a minute per bot (`PANEL_VALUES_TTL_MS`), with no timer; `usePanelValues` gives them to the panel; `scheduledValue` and `nextLabel` turn the jobs list into "next 07:00", "next Mon 09:00", "None yet" or "Paused". Tests in `panelvalues.test.ts`.
- `schedule.ts` — client-side validation, plain-words summary and response verification for scheduled jobs (3.14): `parseSchedule` mirrors Hermes's `cron/jobs.py` grammar (intervals, `in <duration>` delays, weekday/daily phrases, 5-field cron expressions with calendar-date and `croniter`-matched day-of-week checks, future ISO timestamps requiring a time part before any offset), `jobEditSchedule` extracts an editable schedule string from a stored job (preferring structured `run_at`/`expr`/`minutes` over prose `display`), and `scheduleMismatch` checks whether Hermes's returned job contradicts the requested schedule, `run_at` or `next_run_at`. Tests in `schedule.test.ts`.
- `Library.tsx` (in `components/`) — the Library page (3.14).
- `projects.ts` — Hermes projects store and RPC helpers (`Project`, `ProjectSession`, `ProjectsSnapshot`, `shortProjectPath`, `refreshProjects`, `loadProjectSessions`, `useProjects`, `createProject`, `deleteProject`, `startProjectChat`) shared by the side panel's collapsible Projects section (with `hm.projects.collapsed` in `hm.projects`) and Library → Projects (3.13, 3.14).
- `ProjectSheet.tsx` (in `components/`) — frosted-glass `NewProjectSheet` setup card (`projectSlug`, `normalizeRepoUrl`, `repoNameFromUrl`) shared by the side panel's Projects `+` button and Library → Projects (3.13, 3.14): supports Local folder (with inline folder browser, live Git detection, and discovered Git repo chips) and GitHub / Git repository setup (repo URL, clone folder, optional branch, notes, and start-chat switch).
- `panel.css` — the side panel's look (3.13): the glass sheet over the chat, its inside, the docked column on wide screens and the chat stepping back behind it.
- `menu.css` — the menus' look (3.20 `MenuSheet` and its parts; the chat menu 3.5, a chat row's menu 3.13): header, quick-action tiles, groups and rows, the rows of `PickerSheet`, and Chat details' long values.
- `settings.css` — the Settings main page (3.15): one line per row (title, line and value cut with an ellipsis, so a narrow screen or a wider font never wraps them) and the attention cards (`.attn-card`: solid, a gold or red border, `--text` and `--glass-dim` text, a 44 px button, the shared row arrival).
- `waiting.ts` — The plugin's `waiting` list as the page should show it, after requests that ended here (`visibleWaiting`, ignoring future `last` timestamps past `now + ASK_SLACK_S`). It also keeps when each request reached the page (`noteArrived`, `arrivedAt`, at most 200), and `subAgentAsks` says whether the feed says a sub-agent of a chat asks for an `approval`: an `approval` entry from a sub-agent whose newest request began within `ASK_SLACK_S` (5 s) before or after this one arrived (`at - ASK_SLACK_S` to `at + ASK_SLACK_S`), and none from the chat itself.
- `subagents.ts` — A chat's sub-agents: the records from events, `subagent.list` and the plugin, grouping, nesting, state words, the open and closed rows of the list (3.3, 3.13). After a compression a chat's old stored id leads to its new one (`moveChat`, `resolveChat`; every id that leads there is told of a change and counts in the list's sets, and `setNestedFeed` / `loadNestedCounts` resolve incoming keys through `resolveChat`). `onNestedChange` tells a listener which chat's sub-agents changed; `subSheetChat` returns the chat the open sub-agent sheet belongs to so navigation closes it when switching away; `storedChildIds` and `storedParentChain` ask the plugin (`GET /nested`) which stored chats belong to a chat and the full real parent chain (parent sub-agents and verified compression segments) for Continue. This is the part every start needs; what only the rows and the sheet need is in the lazy bundle `hm-subagents` (below, `lazy.ts`).
- `components/SubAgentsCore.tsx` — What of the sub-agent interface every start needs: the group's line (`SubGroupHead`, `groupProps`), the chevron on a chat's row (`NestedToggle`, `useListShown`), and stand-ins for `SubGroupRows`, `NestedRows` and `SubAgentSheet` that draw the real ones once the bundle has run. `loadSubAgentUi` runs it once and adds its CSS as `<style id="hm-subagents-css">`. It is asked for when a group's line is on screen, when a sheet opens, and for a chat with sub-agents when the chat list shows or its rows are open, so a chat without sub-agents never runs it and the rows are ready before they can be tapped. `subagents-core.css` holds the styles of what shows before that (the line, the chevron, who asks on the request sheet), so nothing moves when the bundle arrives. A failed load leaves the line working and is tried again at the next need; a sheet that was waiting for it closes.
- `slashwords.ts` — Reads a slash command the way Hermes does (`hermesSlash`: one reading gives the name, the arguments and `body`, the command text the page sends, with Python's separators and every mix of slashes and spaces in front taken off, keeping U+FEFF as Hermes does; `yoloOffArg` for a `/yolo` argument that turns Full access off; and `hermesShlex` for `shlex.split`; `hermesCommand` turns a typed name into the built-in command Hermes's slash worker runs, by an alias or a beginning it expands, from Hermes's own command table in `web/vendor/hermes-commands.json`), names the commands that start an agent apart from the chat or change a board (`detachedWork`, `detachedRefusal`, `kanbanReadOnly`), the commands that may run over the lock screen (`lockSafeCommand`) and the ones that turn approvals off (`loosensApprovals`; 3.4).
- `access-confirm.ts` — What asks before access is loosened, shared: `confirmFullAccess` and `confirmChatAccess` (the Auto button and `/yolo`, 3.2), `confirmDefaultAccess` (Settings → Auto for all chats, 3.15) and `confirmLooseApprovals` (`/approvals off` and `smart`, 3.4); `confirmItsYou` adds the fingerprint step to each of them (3.6) and `loosensAccess` says whether a change lets more run without asking. `FULL_ACCESS_TITLE` and `FULL_ACCESS_CONFIRM` are the warning's title and button.
- `needsyou.ts` — Which chats wait for the person's answer (`needsOf`, `openNeeds`, `useListedNeeds`): the chat list's Needs you group, the header button and the banner (3.13).
- `chatactions.ts` — Pin, Archive and Delete for a chat (`pinChat`, `archiveChat`, `deleteChat`), shared by the chat menu and the chat list (3.5, 3.13).
- `ChatMenu.tsx` (in `components/`) — the chat menu, the new-chat menu and their shared header (3.5).
- `tray.ts` — the composer's tray (3.4 Tray): `useTray` / `trayState` (`TrayState`: `mode`, `open`, `hint`), `trayForChat`, `trayFirstSend`, `takeTrayJump` (true once after a change that came with another chat, so the tray takes it without moving), `setTrayOpen`, `dismissTrayHint`, `modelBarMode` / `setModelBarMode` (`ModelBarMode`, `hm.modelBar`), `HINT_MS`, the one-time hint key `hm.trayHint.v1`, and `resetTrayForTests`. Tests in `tray.test.ts`.
- `Tray.tsx` (in `components/`) — the tray's pieces: `TrayBody` (the body above the text box and its movement), `TrayHandle` (the handle and the hint, in the bottom bar), `StatusLine` (the live status line, with `useElapsed`) and `LastSpeed` (the last reply's speed beside the ring) (3.4 Tray).
- `videoembed.ts` — which addresses play inside the chat and each one's player address; `VideoEmbed.tsx` (in `components/`) draws the card and the player (3.3, Video player).
- `stats.ts` — opt-in usage stats (spec 2.3): `startStats` runs once from `main.tsx`, after the first render; with no app key it does nothing.
- `report.ts` — Report a problem (spec 3.21): what a report holds (`reportDetails`), the log scrubber (`scrubLog`), the filled-in GitHub new-issue link (`fallbackUrl`) and sending through the relay (`sendReport`).
- `Report.tsx` (in `components/`) — the Report a problem sheet, its Settings row and the link error states show (spec 3.21).
- `DiagRows.tsx` (in `components/`) — Settings → Access & privacy's switch and delete button for the diagnostic log (3.21).
- `DynamicUI.tsx` (in `components/`) — Settings → Behaviour → Replies: the Dynamic UI switch (`useDynamicUI` reads and writes the plugin's `/openui`; `DynamicUIRow` is the row), moved from the main page (3.15).
- `applog.ts` — what the page itself adds to the diagnostic log: `startAppLog` runs once from `main.tsx`; the shape of page errors and error toasts, never their words. `openChatText` gives the scrubber the open chat's text.
- `diaglog.ts` — the page's side of the diagnostic log: `logEvent` checks every part of an event (`checkedFields`) and hands it to the shell, or keeps it in memory in a plain browser; `stackFrames`, `noteConn`, `noteRpc` and `routeName` say what is taken from an error, a connection, a gateway call and a dashboard path. It sends nothing.
- `diagnostics.ts` — what Report a problem may include (`collectDiagnostics`, `diagnosticsText`) and the Settings switch and delete button (`diagnosticsEnabled`, `setDiagnosticsEnabled`, `clearDiagnostics`, `flushDiagToPlugin`).
- `secure-bridge.ts` — takes the bridge key with `handshake()` and replaces `window.HermesAndroid` with the keyed
  wrapper over `METHODS` (2.3).
- `bridge.ts` — typed wrappers over the native bridge with browser fallbacks: `baseUrl`, `wsUrl` (fresh token per
  connect, `getTokenAsync` with a 15 s limit, `/__token` on the dev server), `startHermes`, `notify` /
  `cancelNotification`, `appInBackground`, `openExternal`, `copyText` / `copyRich`, `haptic`, `scrubHaptic` (browser fallback via `navigator.vibrate` on the `3`–`18` ms `t^1.35` perceptual curve) / `savedScrubHaptic` / `setScrubHaptic` / `normalizeScrubHaptic`, native image
  save/share (`nativeImage`, `window.__hmImage`), setup facts and fixes (`setupState`, `setupFix`,
  `installHelperApp`, `probeTermux`, `copySetupCommand`, `setupProgress`, `onSetupEvent` fed by
  `window.hermesSetupInstall`, `hermesTermuxProbe`, `hermesSetupLine`, `hermesSetupChanged`), `signInTermux`,
  `installUpdate`, `appVersion`, `openFile`, `sharedItem`, `setLastChat`, `chatSeen`, `setUnseen`, `shareText`
  (≤ 400,000 characters), `bgState`, `bgFrameAsync`, `bgAction`, `remoteDebuggingState`, `openRemoteDebugging`, `turnOffRemoteDebugging` (`remotedebug.ts`, 2.3). In a plain browser the dev values come from
  `sessionStorage` (`hm.devBase`, `hm.devToken`), never the URL.
- `api.ts` — `api(method, path, body, {profile})` for dashboard REST. In the app it goes through the bridge
  (`httpAsync` → `window.__hmHttp(id, status, body)`); in a browser through the dev server's `/__api` proxy. It adds
  `profile=` unless `profile: false` or the path has one, parses JSON, throws `ApiError` ("Hermux unreachable: …"
  for status 0, the server's `detail` or "HTTP n" for ≥ 400). Also `qs` and `refreshLogins`
  (`refreshLogins(profile?)`, `POST /refresh-logins` with optional `?profile=`, never throws).
- `gateway.ts` — the WebSocket client (`JsonRpcGatewayClient`, 120 s request timeout, own heartbeat off) and
  everything about chats: connect/reconnect/liveness, `rpc`, sessions and profiles, open/new/delete/rename/
  archive/branch, paginated chat resume (`session.resume` with `omit_messages: true` paired with the latest 50
  messages from `GET /api/sessions/{id}/messages?limit=51&offset=0&order=latest&include_compacted=true`, falling
  back seamlessly to full `session.resume` messages on older Hermes builds or when `/messages` fails),
  `loadEarlierMessages` (on-demand older-page fetch using Hermes's reverse `offset`, stepping past any overlap from
  newly arrived messages, duplicate-load and chat-switch guards, and inline retry error), `loadEarlierToMark` (loads
  earlier history up to a picked unloaded scrubber mark using `from_end`-sized pages, serialized with
  `loadEarlierMessages`), `fetchUserMarksSafe` (non-blocking prefetch of `GET /api/plugins/hermes-mobile/user-marks`),
  send/steer/slash commands, attachments, model and reasoning, access modes, server requests,
  streaming events → chat items, edit/retry, turn stats, compress (2.2.1–2.2.5).
- `history-paging.ts` — pure helpers for server-side paginated chat history: `HISTORY_PAGE_SIZE` (50 messages per
  page), `MAX_JUMP_PAGES` (8-page bound for message-search jumps), `MAX_SCRUB_PAGE_SIZE` (499), `SCRUB_LOAD_BUFFER`
  (24), `MAX_SCRUB_PAGES` (20), `scrubPageSize` (sizes an `order=latest` jump fetch from `fromEnd`), `HistoryPagination`, `HistoryPageResponse`,
  `ParsedHistoryPage`, `messagesEndpoint` (builds `/api/sessions/{id}/messages?limit=51&offset=N&order=latest&include_compacted=true`
  overfetching by 1 sentinel row), `normalizeRestMessages` (converts Hermes REST `as_wire_row` / display-projected
  rows and gateway rows into `TranscriptMessage[]`, indexing assistant `tool_calls` for tool rows and filtering
  hidden scaffolds), `parseHistoryPage` (validates response shape, enforces the `order === 'latest'` echo guard,
  and derives `hasMore` and `nextOffset` from the sentinel row), `mergePrependedItems` (prepends older pages
  without duplicates while keeping existing item references), and `mergeReconnectTail` (reconciles a fresh tail
  page on same-chat reconnect without dropping already-loaded earlier pages or duplicating un-keyed live items
  before the overlap anchor). Tests in `history-paging.test.ts`.
- `inflight.ts` — pure helpers for reconciling Hermes's live `inflight` snapshot and terminal `message.complete`
  text with already-stored chat items: `InflightOptions`, `stripShownAssistant` (removes already-persisted
  assistant commentary segments from Hermes's flat `\n\n`-joined `inflight.assistant`, handling DB-ahead prefixes
  and paginated turns), `applyInflight` (adds only an unpersisted prompt — matching normalized attachments,
  skills, mid-turn steers and paginated tails — and any remaining unpersisted reply text), and `finalTailForTurn`
  (prevents `message.complete` without an open streaming item from re-appending already-shown turn text). Tests
  in `inflight.test.ts`.
- `store.ts` — the app state (`AppState`) with `getState`, `setState`, `subscribe`, `useStore`, `updateActive`,
  `toast` (one copy per text, at most 3 on screen, 3.5 s), the `ChatItem` kinds (`user`, `assistant`, `tool`,
  `notice`, `subagent`, keeping durable `rowId` on `user`, `assistant` and `notice` items), `ActiveSession`
  (including `historyHasMore`, `historyOffset`, `loadingEarlier`, `earlierError` and `scrubMarks` for paginated history and full-chat scrubbing), the
  `Screen` and `Sheet` types, `hydrate` (stored transcript → items, skipping hidden rows and rows a resume repeats),
  `splitAttachments` (`@file:` / `@image:` back into chips), `addsToScreen` and
  `closeScreen`. The initial state reads `hm.profile`, the text scale (`initialTextScale` from `textscale.ts`:
  `hm.textScale`, else the phone's font size), `hm.lastSession`, `hm.outbox.v1` and the cached chat.
- `chatview.ts` — which chat the screen shows, worked out in one place from the store's `opening`, `preview` and
  `active` (3.2, "While a chat opens"): `viewKind` (`ChatViewKind`), `viewSettled`, `screenChat`, `shownItems`,
  `shownKey`, `shownTitle`. Pure functions of the state, used as `useStore` selectors.
- `turn.ts` — one turn of the open chat as an explicit state machine (idle → sent → streaming → idle); `gateway.ts`
  changes `running`, `status`, `turnStart`, `tps` and `openAssistantId` only through its steps. `turnSent` (the page
  sent a prompt: the clock starts, the last turn's status text and speed are cleared), `turnStarted` (Hermes's
  `message.start`: keeps the send's start time) and `turnOver` (back to idle: nothing of the live readout stays)
  return the fields to set (`TurnFields`). `TurnEnd` names how a turn ended: `done`, `failed` (`message.complete` with
  an error), `stopped` (Stop) or `not-sent` (`prompt.submit` failed); `noteTurnEnd` records an ending that is not
  `done`, `takeTurnEnd` reads it once when the turn ends, and `queueGoesOn` says whether the queue sends its next
  message (only after `done`). In `gateway.ts`, `endTurn` applies `turnOver` to the chat whose turn it was and to no
  other.
- `textscale.ts` — Appearance → Text size (3.15): `TEXT_SIZES`, `clampTextScale`, `savedTextChoice`, `phoneTextScale` (bridge `phoneTextScale`), `initialTextScale`, `chooseTextScale`. Imports nothing of the store, which reads it while it loads.
- `reasoning-slider.ts` and `ReasoningSlider.tsx` (in `components/`) — Appearance → Reasoning slider and Model sheet effort control (`hm.reasoningSlider`): 13 styles (default `block-quad` `4B · Quadrant` with Quadrants charset `0`, molten `spectrum` palette at 24 FPS, plus `pure-ascii`, `liquid-capsule`, `ansi-block` Retro ANSI Block-Shade Liquid Bar, and 9 more ASCII/bar variants), character set, color palette (`gold`, `spectrum`, `thermal`, `mono`), speed preferences, flat 56 px bar without bulge/scale distortion, slot-roll effort label animation, and adjustable vibration strength via `scrubHaptic()` (`hm.scrubHaptic`).
- `profile-avatars.ts` and `ProfileAvatar.tsx` (in `components/`) — Per-profile custom avatar storage (`hm.profileAvatars.v1`, mirrored via `settings-sync.ts`) and UI (`ProfileAvatarBadge`, `ProfileAvatarPicker`): supports first-letter default from the profile title, Lucide icon presets (`PROFILE_ICON_NAMES`), emoji presets or typed emoji (`PROFILE_EMOJI_PRESETS`, `firstEmojiGrapheme`), and cropped local image upload (`resizeAvatarImage`). Tests in `profile-avatars.test.ts`.
- `empty-bg.ts` and `EmptyBg.tsx` (in `components/`) — Appearance → Empty chat background and new-chat mark backdrop (`hm.emptyBg`): 6 ASCII styles (`contour`, `molten` default, `blueprint`, `helix`, `braille`, `horizon`), plus `dots` (Classic Dots) and `off` (None), with `motion` (`gentle` / `still`) and `presence` (`subtle` / `balanced` / `vivid`) preferences.
- `notifychoice.ts` — Settings → Notifications (3.15, 4.3): `readNotifyState` and `setNotifyChoice` (bridge `notifyChoices`, `setNotifyChoice`), `notifyChoicesAvailable`, `openNotificationSettings` and `turnOnNotifications` (bridge `setupFix`), `notifySummary`, and `window.hermesNotifyChanged`, which sends `NOTIFY_CHANGED`.
- `NotificationsPage.tsx` (in `components/`) — the Notifications page and `useNotifyState` (3.15).
- `approval-lock.ts` — Confirm approvals with fingerprint (3.6): `approvalLockAvailable`, `approvalLockState`, `approvalNeedsConfirm`, `confirmAllow` (bridge `confirmApproval`, answered through `window.hermesApprovalConfirm`), `confirmAlways` (bridge `confirmIdentity`, for a setting that asks on every change), `setApprovalLock`, `forgetApprovalConfirm`; confirmations are keyed by the approval's live session (runtime id), at most `CONFIRMED_MAX`.
- `chatcache.ts` — last-seen items of recent chats (`rememberChat`, `cachedChat`, `forgetChat`, `saveChatToDisk`)
  (2.2.5).
- `boot.ts` — start-up timing marks (`bootMark`, `lastBoot`, `bootSummary`; `onBootMark` tells listeners about each new mark and `useBootSummary` is the live line for Settings) in `hm.boot.v1`; the shell logs its own
  stages to logcat tag `hmboot`.
- `lazy.ts` — `runLazy(id, global)`: big optional bundles (Mermaid as `hm-mermaid`, OpenUI as `hm-openui`, KaTeX and
  highlight.js as `hm-rich`, sub-agent rows and sheet as `hm-subagents` via `subagents-ui-entry.tsx` and
  `subagents-view.ts`, Settings/Bots as `hm-settings`, hub screens as `hm-screens`, first-run setup as `hm-setup`,
  modals/sheets as `hm-modals`, Canvas as `hm-canvas`, drag-tree as `hm-dragtree`, vendor brand SVGs as
  `hm-brand-logos`, and non-English locales as `hm-locale-*`) ship as external `web/dist/lazy/*.js` files
  (`vite.config.ts` `lazyBundle`, served over `https://hm-asset.invalid/lazy/*.js` in Android WebView and `/lazy/*.js`
  in `devserver.py`) and run once on first use; a failed load can be retried. App-owned bundles built with `hostedByApp`
  share one React/store instance through `lazy-host.ts` (`window.__hmHost`, aliased to `window.__hmSubAgentHost`).
  `lazy-host.test.ts` and `subagents-host.test.ts` check that every hosted import is present.
- `lazy-host.ts` — builds and installs `window.__hmHost` (aliased to `window.__hmSubAgentHost`) before any hosted lazy
  bundle runs so all external IIFE bundles share a single React, ReactDOM, and store instance.
- `stream-tail.ts` — external per-item streaming tail store (`useSyncExternalStore`) that routes pure text and reasoning
  deltas directly to the active streaming `AssistantMsg` and rAF-batched scroll pin without cloning `active.items` or
  re-rendering `Chat` on every flush.
- `diagnostics-prefs.ts` — main-bundle diagnostic logging toggle, clear, and plugin-sync helpers (`diagnosticsEnabled`,
  `setDiagnosticsEnabled`, `clearDiagnostics`, `flushDiagToPlugin`) kept separate from `report.ts` so startup never
  pulls report collection into `index.html`.
- `report-open.ts` — lightweight open/close store (`openReport`, `closeReport`, `useReportOpen`) for the Report a
  problem sheet so error views and Settings never import `Report.tsx` into the main bundle.
- `reasoning-slider-store.ts` — lightweight main-bundle preference store for the reasoning slider (shared by
  `settings-sync.ts` and `lazy-host.ts`), keeping the full ASCII/block style definitions inside lazy bundles.
- `setup-boot.ts` — boot-time welcome state and setup probes (`welcomeDone`, `markWelcomeDone`, `modelConnected`)
  extracted from `Setup.tsx` so initial startup never pulls the Setup UI into `index.html`.
- `dragtree-lazy.ts` and `dragtree-entry.ts` — lazy loader (`getDragTree`, `loadDragTree`) and `hm-dragtree` bundle
  entry (`dragtree.ts` + `dragdropfx.ts`) prefetched when the side-panel chat list mounts.
- `brand-logos-entry.ts` — `hm-brand-logos` lazy bundle entry exposing `BRAND_SVGS` on `window.__hmBrandLogos` on demand.
- `canvas-entry.tsx`, `modals-entry.tsx`, `screens-entry.tsx`, `settings-entry.tsx`, and `setup-entry.tsx` — Vite lazy
  IIFE bundle entries for `hm-canvas`, `hm-modals`, `hm-screens`, `hm-settings`, and `hm-setup`.
- `CanvasCore.tsx` (in `components/`) — main-bundle 1-selector gates (`CanvasPull`, `CanvasPanel`) that load `hm-canvas`
  only when the Canvas panel opens.
- `ModalsCore.tsx` (in `components/`) — main-bundle 1-selector gates and lazy loaders for `hm-modals` (`BtwSheet`,
  `StatsCard`, `WhatsNewAfterUpdate`, `StarCard`, `ReportHost`, and chat sheets) with zero chunk load while closed,
  load/error fallback sheets (`RequestFallback`, `SheetFallback`), `useSheetOpenSync` (`html[data-sheet-open='1']`), and `bare`/`usableInApp` re-exports.
- `LazyScreens.tsx` (in `components/`) — zero-flicker lazy loaders for `hm-settings`, `hm-screens`, and `hm-setup`,
  rendering a matching `ScreenShell` on frame 0 while the local script runs.
- `Shell.tsx` (in `components/`) — shared screen, sheet, and loader chrome (`ScreenShell`, `Sheet`, `TYPE_ICON`)
  decoupled from `Screens.tsx` and `Canvas.tsx` so main and lazy bundles share one lightweight shell.
- `SetUi.tsx` (in `components/`) — shared settings UI helpers (`ModelPicker`, `ProfileChips`, `forProfiles`,
  `setProfileModel`, `profileLabel`) decoupled from `Settings.tsx` to avoid circular imports.
- `ChatMenuHeader.tsx` (in `components/`) — shared chat menu title and inline-rename header used by `SessionList.tsx`
  and lazy `ChatMenu.tsx`.
- `HermuxMark.tsx` (in `components/`) — standalone Hermux SVG emblem decoupled from `brand-logos-data.ts` so first
  paint never loads vendor logos.
- `mdsplit.ts` — `splitStream`: cuts a streaming reply's Markdown into parts at the start of top-level blocks, so only
  the last part is read again on each update (3.3, "A reply that arrives in pieces"). `REMARK` is the list of Markdown
  extensions the splitter and `Markdown` share; `MIN_PART` the shortest finished part.
- `rich.ts` — math and code colours on demand. `rich-entry.ts` (built as `hm-rich`, about 0.8 MB: `rehype-katex`,
  `rehype-highlight`, highlight.js's `github-dark` palette and KaTeX's CSS with its woff2 fonts inlined) sets
  `window.__hmRich`. `needsRich(text)` says whether a message has math or a code block (`$`, `\(`, `\[`, a fence, an
  indented block, `<pre>`); `loadRich` runs the bundle once, adds its CSS as `<style id="hm-rich-css">` after the
  page's own and tells the subscribers (`subscribeRich`, `richApi`, which `Markdown` reads with
  `useSyncExternalStore`). Before that, a formula shows as its TeX in inline code and code blocks have no colours;
  every message re-renders once it is loaded. The bundle hands out `rehype-highlight` through `highlightOnce`, which
  builds its 37 language definitions once per setting: the plugin itself builds them each time it joins a processor,
  and `react-markdown` makes a processor for every drawing of every message.
- `player.ts` — the read-aloud player's decisions as pure functions (phases, stale `tts-done`, pace, position, pause/resume place); `voice.ts` calls them and keeps the bridge, timers and store (see 3.11).
- `health.ts` — the header dot and status sheet data: `checkHealth` (ping `gateway.ping` with 8 s timeout, plus
  `GET /api/status` without `profile=`), `startHealthPolling` (2.5; returns false when it was already running, so `App` asks for only a ping on a reconnect and the full status is sent once at start-up), `dotState`: `wait` while connecting, `err`
  when not open, `warn` when the status call failed, the dashboard or storage component isn't ok/unknown, or disk
  or memory pressure is critical, else `ok`. Messaging-platform health is ignored on purpose.
- `conn.ts` — the gateway connection's decisions as pure functions (states idle, connecting, open, waiting to retry;
  the table is in its header); `gateway.ts` keeps the timers and side effects. `BEAT_MS` (15 s liveness beat),
  `DEADLINE_MS` (45 s of silence drops the socket), `BACKOFF_BASE_MS` (600 ms) and `BACKOFF_CAP_MS` (15 s) are the
  constants. `retryDelayMs` gives the wait before a retry (0 when Hermes was seen answering, else the doubling
  backoff), `retryBanner` the header text ("Reconnecting…" for tries 1 and 2, "Starting Hermux…" after),
  `retryHermesSteps` whether the try asks the shell to watch for Hermes (try 1) or start it (try 2 and every 6th), and
  `beatDecision` (type `BeatDecision`) what one beat does: `ping`, `fresh-window` (the page was frozen) or `dead`.
- `agentbuild.ts` — "is this chat's agent ready?" per live chat (states unknown, building, ready, switching; the table
  and the two past bugs are in its header). `createAgentBuilds` makes the bookkeeping (its timer can be injected for
  tests); `gateway.ts` holds one as `agents` and keeps the RPCs. `BUILD_CAP_MS` (20 s) is how long a pick waits for
  `session.info`, `READY_CAP` (200) how many announced runtimes are remembered. The `AgentBuilds` operations:
  `trackBuild` starts waiting for a runtime's agent after a create or resume (not when it is already ready, which is
  how a warm resume does not wait), `markBuilt` records that the agent was announced (the `session.info` event, or
  the cap; safe before `trackBuild`), `whenBuilt` is what `setModel` awaits before `config.set`, `whenSwitched` is
  what `sendPrompt` awaits so a model picked a moment ago applies (a failed switch does not block it), `runSwitch`
  runs one switch after any earlier switch of the same chat has settled (failed or not), so picks reach Hermes in order, and records it in flight until it settles, and `buildState` (type `BuildState`) names the state.

#### Gateway RPCs (all calls the page makes)

All go through `rpc` in `gateway.ts`, which adds `profile`. "Used by" = file and function.

| Method | Used by | What for |
|---|---|---|
| `command.dispatch` | `gateway.ts` `runSlash` | Fallback when `slash.exec` refuses a command (skills and other routed commands); its `type` says exec, alias, send, skill or prefill. |
| `commands.catalog` | `commands.ts` `fetchCatalog`; `components/Sheets.tsx` `CommandsSheet` | The slash-command and skill list for autocomplete (cached in `hm.cmds.v1`) and the commands sheet. |
| `config.set` | `gateway.ts` `yoloRpc`, `runSlash` (`/fast`), `setModel`, `setReasoning` | Per-chat settings: `yolo` `'1'`/`'0'`, `fast` (on/off/toggle/status), `model` as `<model> --provider <p> --session` (sent after the agent build finished), `reasoning`. |
| `file.attach` | `gateway.ts` `attachFile` | Copies a non-image file (data URL, ≤ 20 MB) into the chat's workspace; returns its `@file:` reference. |
| `gateway.ping` | `gateway.ts` liveness beat, `checkSocket`, `connectionAlive`; `health.ts` `checkHealth` | Is the socket alive; round-trip time for the status sheet. |
| `image.attach` | `gateway.ts` `carryAttachments`, `resendFrom` | Re-queues a photo Hermes already has (by path) on a new runtime or for an edited turn. |
| `image.attach_bytes` | `gateway.ts` `attachFile` | Queues a new photo (base64, ≤ 20 MB) for the next message. |
| `image.detach` | `gateway.ts` `detachAttachment`, `resendFrom` | Takes a queued photo back out of Hermes's queue. |
| `model.options` | `components/Sheets.tsx` `ModelSheet`; `components/SignIn.tsx` `afterSignIn` | Model list per provider; first the cached list, then `refresh: true` after `refreshLogins`. |
| `profiles.list` | `gateway.ts` `loadProfiles` | Bots for the side panel's bot sheet and bar; sent last after connect (slow). |
| `projects.create` | `projects.ts` `createProject` | New project with one folder, made active. |
| `projects.delete` | `projects.ts` `deleteProject`; `components/Screens.tsx` `ProjectsScreen` | Delete a project. |
| `projects.discover_repos` | `components/ProjectSheet.tsx` `NewProjectSheet` | Discover local Git repositories for quick-pick setup chips. |
| `projects.list` | `components/Screens.tsx` `ProjectsScreen` | List projects (the Library's Projects part). |
| `projects.project_sessions` | `components/Screens.tsx` `ProjectsScreen` | Chats of one project. |
| `projects.set_active` | `components/Screens.tsx` `ProjectsScreen` | Make a project active before starting a chat in it. |
| `prompt.btw` | `btw.ts` | A side question on a snapshot of the chat; the answer comes as `btw.complete` (180 s limit). |
| `prompt.submit` | `gateway.ts` `sendPrompt`, `runSlash`, `resendFrom` | Send a turn (`surface: 'mobile'`); for skills with `display_kind`/`title_preview`; for edit/retry with `truncate_before_row_id`, `confirm_truncate`, `confirm_empty_truncate`. |
| `session.branch` | `gateway.ts` `branchAt` | Fork the chat up to a turn (`count`); renamed "⎇ <title>" (numbered when taken). |
| `session.close` | `gateway.ts` `closeLater`, `closeActiveIfIdle`, `deleteSession`, `setModel` | Close a runtime: warm-chat eviction (`closeLater` checks `active`, `warm` and `kept` before closing; a chat kept open for its sub-agents or its reply joins the warm ones once that has ended, `warmUp`), profile switch, before delete (also a chat kept open for its sub-agents), an empty chat replaced for a model pick. |
| `session.compress` | `gateway.ts` `compressChat` | Summarise older turns (300 s timeout); adds "Context compressed: a → b messages", links the new stored id with `noteLineage`, and moves sub-agent records with `moveChat` (background/`kept` `session.info` updates do the same and update the `kept` entry's `storedId`). |
| `session.context_breakdown` | `gateway.ts` `refreshCtx` | Context fill when the provider reports none. |
| `session.create` | `gateway.ts` `newSession` | New chat: `source: 'mobile'`, optional `cwd` + `cwd_explicit`, `model`, `provider`, `reasoning_effort`. |
| `session.delete` | `gateway.ts` `deleteSession` | Delete a stored chat (after closing its live runtimes). |
| `session.history` | `gateway.ts` `userRowId` | Stored rows, to find a user message's row id for edit/retry/stats. |
| `session.control` | `gateway.ts` `goalAction` | Goal sheet buttons: `goal.pause`, `goal.resume`, `goal.clear`; the goal is re-read afterwards. |
| `session.control.read` | `gateway.ts` `loadGoal` | After a chat is created or opened, from the `goal` chat-open step (not awaited, errors ignored): the chat's goal for the goal line. |
| `session.interrupt` | `gateway.ts` `interrupt` | Stop the running turn. |
| `session.list` | `gateway.ts` `loadSessions`, `loadArchived` | Drawer list (limit 80, +100 per Show more); archived = `include_hidden` list minus the normal list (limit 200 each). |
| `session.resume` | `gateway.ts` `resumeSession`, `syncRunning` | Open a stored chat (60 s timeout; `inflight` adds a live turn); check whether a turn is still running (20 s). |
| `session.set_hidden` | `gateway.ts` `setArchived` | Archive / unarchive (Hermes's hidden flag, as Desktop). |
| `session.steer` | `gateway.ts` `sendPrompt` | A message sent while a turn runs steers it. |
| `session.title` | `gateway.ts` `renameSession` | Rename the open chat (any chat: `PATCH /api/sessions/{id}` in `renameStored`). |
| `session.undo` | `gateway.ts` `undoLast` | Undo the last turn, then reload the chat. |
| `session.workspace.move` | `projects.ts` `assignChatToProject` | Fallback RPC moving a chat into a project's workspace folder when `PATCH /api/sessions/{id}` `project_membership` is unavailable. |
| `setup.runtime_check` | `components/Setup.tsx` `modelConnected` | Can Hermes serve a model (same resolver as a new chat). |
| `setup.status` | `components/Setup.tsx` `modelConnected` (fallback); `components/Connect.tsx` `WelcomeBody` | Is a provider configured. |
| `slash.exec` | `gateway.ts` `runSlash` | Run a slash command; output becomes a notice. |

Server → page requests handled: `approval`, `clarify`, `secret`, `sudo`, `otp`, `connection.request`
(`SERVER_REQUESTS`); answered with `answerRequest` (`req.respond`) or `rejectRequest` (error -32000 "cancelled by
user"). UI: 3.6.
