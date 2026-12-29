### 3.20 Shared UI kit + hard UI rules

**Source files:** `web/src/components/ui.tsx`, `web/src/dialog.tsx`, `web/src/components/useSheetDrag.ts`, `web/src/components/useOverscrollBounce.ts`, the primitives in `web/src/components/Screens.tsx`, `web/src/components/Linked.tsx`, `web/src/theme.ts`, `web/src/backstack.ts` (the Android Back stack the sheets register with, 3.1).

**`icons.tsx` — the one place icons come from.** `Icon` draws an icon by name (`n`): 24 x 24, stroke only, `currentColor`, 1em unless `size` is given, hidden from screen readers unless it has a `label` (then `role="img"`). `IconName` is the list of names; `iconOf(x)` draws a string that is an icon name and passes anything else through, so rows, chips, options and dialogs take `icon="trash"`. Every UI icon across the app (including composer buttons, message actions, audio/TTS/video controls, queued message controls, screen back buttons, markdown checkboxes/links, and canvas/share/skills icons) routes through `Icon` rather than hand-rolled inline `<svg>` paths; the only non-`Icon` inline SVGs in `web/src` are `HermuxMark`, `BrandLogo`, `ContextRing`, and `DrawnMark`. The shapes are lucide-react 0.575.0 (ISC, `THIRD_PARTY.md`), imported only in this file. `tools/check-no-emoji.py` keeps emoji and icon glyphs out of the rest of `web/src`. Where a tick or cross showed a state, the icon carries a label (a task step is "done", "in progress", "cancelled" or "to do"; `stepWord` in `toolsay.ts`).

**`BrandLogo.tsx` / `brand-logos.ts` / `brand-logos-data.ts` — authentic Hermux, AI provider, and model logos.** `HermuxMark` renders the single shared Hermux caduceus mark (`HERMUX_MARK` from `hermux-mark.ts`) on the empty chat screen, the drawer brand header, and empty-background previews. `ModelLogo` and `ProviderLogo` (`BrandLogo`) render bundled, zero-network SVG marks from `@lobehub/icons-static-svg` (MIT, `THIRD_PARTY.md`) wherever a model or provider appears (`ModelSheet`, `ModelPicker`, composer `.model-chip` and Add sheet, `ChatMenuSheet`, Chat details `SessionActionsSheet`, `Drawer` bot dock and bot switcher, `Bots` list and bot detail sheet, `SubAgentSheet`, Settings hub and Models page, fallback chain, `ProviderList`, `ProviderSheet`, `ProviderUsageCard` / `ModelQuotaPreview`, and `DeviceLoginSheet`). `resolveModelBrand` identifies the model maker first (covering mixed-provider subscriptions and routers such as OpenRouter, GitHub Copilot, Antigravity, Bedrock, Vertex AI, Nous Portal, Kilo Code, OpenCode, Ollama and LM Studio) before falling back to `resolveProviderBrand`, and `brandSvgMarkup` scopes internal SVG gradient/mask IDs per mounted instance via React `useId()` while monochrome marks inherit `currentColor` across Dark, OLED and Light themes.

**`ui.tsx` — the app's own form controls.** Nothing here uses the browser or Android defaults.
| Component | What it is | Behaviour |
|---|---|---|
| `Section` | A grouped card with an optional heading and footer text | Class `set-section`; the title is the heading (an `<h3>`); a titled section is a `group` (`role="group"`) named by that heading (`aria-labelledby`) |
| `Row` | One row of a section: optional icon chip, title, sub line, value, trailing control, a chevron icon | With `onClick` it is a button (haptic on tap, can be `disabled`, `danger` makes the icon and title red); without it a static row |
| `IconChip`, `Tone` | A drawn icon (an icon name string or an element; `iconOf` turns a name into the icon); inside `.set-row` lists it renders as a plain 20 px dim icon in a fixed-width column with no coloured square (keeping semantic colour only on destructive actions or when `iconState` / `state` marks a state-reporting row), while attention cards (`.attn-card`) and picker rows keep their coloured square chip | Colour comes from CSS variables |
| `Toggle` | A switch (`role="switch"`, `aria-checked`) | Haptic; its `aria-label` is the label |
| `ToggleRow` | A row whose whole width flips a `Toggle` | The switch's `aria-label` is the title when it is text, else "Toggle" |
| `PickerSheet`, `Option`, `PickerQuickAction` | A bottom sheet listing choices with a tick icon on the current one (or a right chevron when `chevron` is set, and an optional top strip of equal `.menu-action` tiles via `quickActions`); options may have a group heading, sub text and icon. Each group's options sit on one card (`.picker-card`) with the menus' row look: at least 52 px tall, hairlines between rows | Picking an option calls `onPick` and closes; registers with Android Back; draggable by its grip |
| `SelectRow` | A row that shows the current choice as its sub line and opens a `PickerSheet` | The replacement for `<select>` |
| `SliderRow` | A title, the formatted value and a styled range slider | The one place a range input is used; it is drawn with the app's CSS (the `--pct` fill) |
| `Collapse` | Wraps a body that opens and closes: mounts the children, then animates the wrapper's height and opacity (180 ms, Web Animations API); a body it has just mounted starts from height 0, so opening slides in; on close animates to 0, holds height 0 and opacity 0 inline once the animation ends (so it is never painted at full size before it goes), then unmounts (a timer of 280 ms unmounts it if the animation never reports finishing). `overflow: hidden` only while animating. Flipping `open` mid-animation continues from the current height | Used by `ToolCard`, `Reasoning` (the thought text), the todo list in `StatusBar` and the file list of `TurnChangesCard`. Not used for folded runs of tool calls, which stay instant (the chat keeps one child per item). When animations are not Full (`lessMotion`: the level is Reduced or Off, or the phone asks for reduced motion) it mounts and unmounts at once |
| `Chevron` | A right-pointing SVG chevron (`.chevron`) that turns 90 degrees when `open`, with a `transition: transform .18s` | Replaces the text chevrons (`▾`/`▸`) in `.chev` spans: tool run heads, `Reasoning`, the todo list, the changed-files card and the Archived row. The profile switch in the drawer keeps its text `▴`/`▾` |
| `MenuSheet` | The frame of every menu of a thing (the chat menu, a chat row's menu, folder/project menus, the new-chat menu): a frosted glass bottom sheet with the grip and a scrolling body, `role="dialog"` with an `aria-label` (solid `--surface` fallback when glass is off) | Tap outside, Android Back (`useBackHandler`) or a drag down by the top strip closes it |
| `MenuHeader` | The menu's title (two lines at most, then cut), an optional dim line under it (one line), an optional icon button on the right (44 px) | The header strip is where the sheet is dragged down |
| `MenuActions`, `MenuAction` | A strip of up to four equal tiles, each an icon above a short label, at least 64 px tall; `name` is the accessible name when it says more than the label (it starts with the label); `count` shows a small number on the icon; `active` highlights toggled states (such as Pinned) | Haptic on tap; labels never wrap (cut with an ellipsis) |
| `MenuGroup` | A group of rows on one card (`.set-card`: a faint solid tint on glass); groups are 12 px apart | |
| `MenuRow` | Icon, title, an optional line under it, and on the right a chevron (`chevron`: it opens another sheet), a switch (`on` and `onSwitch`: the whole row is the switch, `role="switch"` with `aria-checked`, and it flips in place) or nothing. `danger`: red icon and text. `disabled`: dimmed, with the reason as the line under it. At least 52 px tall; title and line never wrap | The line is the row's description (`aria-describedby`), so its accessible name is the title alone; haptic on tap |
| `MenuNote` | A dim note at the end of a menu | |
| `Segmented` | A row of buttons, one selected; each says whether it is the chosen one (`aria-pressed`), and the chosen one settles in with a small bounce (`motion-choose`) | Used for the text-size choice and the Animations level in Appearance (the Memory screen's two tabs are plain styled buttons) |

**Glass** (`web/src/glass.css`, `docs/decisions/glass-and-motion.md`). Things that float over the chat use the Exact LC-2
with Zero Edge (Pure Depth) material, blurring what lies behind them: the chat screen's two bars (`.bar-top`,
`.bar-bottom`, which have the `.glass` class; 3.2 Bars), every `.sheet` (sheets, menus, pickers, dialogs, including
row/folder/project menus over the side panel), toasts, the filter popover (`.drawer-filter-menu`), the slash-command
menu, the tray hint (`.tray-hint`) and the scrubber's label (`.scrub-bubble`). Content never is: messages, cards, the
chat list, full screens and anything inside a glass surface stay as they were (a group inside a glass surface gets a
faint solid tint, `--glass-group`, never a second blur). The material sits on `::before` for bars and sheets and
directly on smaller popups. A 14 px backdrop blur (`saturate(145%)`, brightness `0.86` in Dark/OLED and `1.04` in
Light) softens the chat while letting broad shapes and colours show clearly through the even tint. No gradient, white
inset ring, specular rim, outer neutral border, or bar divider hairline is drawn — floating glass surfaces separate
purely on blur, tint floor, and soft ambient shadow (`--glass-shadow`, `--glass-bar-shadow`, `--glass-bar-bottom-shadow`,
`--glass-sheet-shadow`), keeping the original 20 px top corners and plain grip. The tint and blur move with the sheet
and never intercept a touch. Text keeps at least 4.5:1 contrast over each theme's real chat surfaces (`--bg`, `--user`,
and `--raised` / `--surface-2`) in all three themes, with stronger glass text tokens (`--glass-dim`, `--glass-accent`,
`--glass-err`; Dark and OLED keep `--glass-accent` at `#d18f2c` to match `--accent`, `docs/decisions/accent-colours.md`).
OLED black uses a deeper dark neutral veil; Light is a warm frosted white. Warnings keep their solid colour. At most
three surfaces blur at once: the two bars, and while a sheet covers the chat its bars stop blurring
(`.app:has(> .sheet-backdrop)`); while a finger is on the scrubber (`<html data-scrubbing>`) a toast is solid. A glass
surface moves but never fades (a fading element cuts its blur off). With Glass effects off (`html[data-glass='off']`)
or in a WebView without `backdrop-filter`, the same surfaces are solid `--surface` / `--surface-2` with `--border`
hairlines and the same layout. The scrim behind a sheet is a plain dim (`--scrim`), never a full-screen blur.

**Motion** (`web/src/motion.css`, `web/src/motion.ts`). Everything that moves uses the same springs and lengths
(2.6). What moves, in Full:
- sheets and menus spring up from the bottom (`motion-rise`), dialogs rise with a small bounce (`motion-pop`) and sink
  away when answered (`motion-sink`, `LEAVE_MS` 240 ms in `dialog.tsx`); the scrim fades in and out (`motion-fade`,
  `motion-fade-out`); the slash menu lifts (`motion-lift`);
- the chat screen stays full size while sheets, dialogs, pages and the side panel slide over it (only the scrim dims it; no background scaling);
- the chat list slides in on the gentle spring (220 ms); full-screen pages slide cleanly over (`motion-page`);
- buttons and rows press in under the finger (`scale` 0.92 for buttons, 0.98 for rows) and spring back;
- switches move with a bounce; the chosen segment and a picker's check settle in (`motion-choose`);
- toasts drop in with a bounce and leave softly (`motion-toast`, `motion-toast-out`; `Toasts` in `App.tsx` keeps a
  leaving toast for `TOAST_LEAVE_MS`, 240 ms, hidden from screen readers); banners in the bars fade in;
- a list that shows once can let its rows arrive in a stagger (`.motion-in` with `stagger(i)`, `motion-row`); the chat
  list does not (it opens many times a day, and a stagger doubled its work);
- Crisp Cascade progressive rail reveal: opening a collapsed `Worked #s` turn or folded `ToolRunHead` draws its
  downward `::before` stem first (`.cascade-rail-head`, `18 ms` `--cascade-head` × `1.1` linear, or `.cascade-rail-extend`
  for the bottom half when already connected above), handing off at constant speed into each revealed `.rail-row.cascade-rail`
  segment (`34 ms` `--cascade-stagger` capped at index `8`, `36 ms` `--cascade-rail` linear full draw, `18 ms` half draw for
  `.cascade-rail-end`); rail rows and `.rail-reveal` wrappers stay vertically stationary so the vertical line stays unbroken,
  while each circle (`::after`) blooms in place (`cascade-node`, `174 ms`, bouncing in right as the beam reaches `--rail-y`)
  paired with its content (`cascade-content`, `184 ms` `--cascade-step`, `5 px` horizontal settle + fade; non-rail steps use
  `.turn-reveal` `cascade-step`, max `474 ms < 500 ms` total). Opening non-rail collapsible sections (sub-agent groups,
  `Thought` reasoning blocks, individual tool call cards, and `TurnChangesCard` lists) reveals inner items/sections
  sequentially via `.cascade-sub` (`170 ms var(--spring-settle)`, `5 px` upward glide + opacity fade, `34 ms`
  `--cascade-stagger` capped at index `8`, max `442 ms < 500 ms`). Conditional mounting is preserved so closed sections cost
  nothing (3.3);
- the composer's tray rises from behind the text box and sinks back (`.tray-settle`: `translate` on the settle spring,
  `opacity` on the fade curve), following the finger during a drag on its handle; the handle has no
  shimmer (the text box's light moves while a reply runs); the tray's hint lifts in
  (`motion-lift`) (3.4 Tray).

Reduced: no travel, short fades only (Crisp Cascade degrades to `0 ms` stagger, `0` travel, `120 ms` / `110 ms` opacity
fades for `.turn-reveal` / `.cascade-sub`, and no rail draw), and the repeating animations (the working shimmer, the caret, pulsing
dots, the skeleton shimmer) stand still; the state still shows in words or a still mark. Off: every change is instant (`0 ms`), the older
animations of `styles.css` and the inline transitions of drags included; they are named one by one in `motion.css`
(a rule matching every element would slow every restyle), and `motion.test.ts` fails when `styles.css` gains an
animation the list does not name. `Collapse`, `Chevron`, the send button's face change (`face-in`) and smooth scrolls
(the scroll button, a footnote link, a message being edited) follow the level through `lessMotion`. Every animation
changes only position, scale or opacity, is under half a second, and never delays or blocks a tap; a repeating one
stops while the app is away (`setAppAway` sets `<html data-app-away>`) and while its element is off screen
(`pauseWhenHidden` sets `data-motion-paused`).

**`dialog.tsx` — in-app dialogs.** `confirmDialog({ title, message, list, icon, confirmLabel, cancelLabel, danger, warn })` returns a promise of true / false; `promptDialog({ …, placeholder, value, match })` returns the text or `null`; `choiceDialog({ …, choices })` returns the chosen option's `value` or `null` (each choice carries `value`, `label`, optional `sub`, `icon` and `tone`: `default` / `primary` / `danger`). Setting `warn: true` renders an amber warning card (`.dialog-warn`, warning icon, `--warn-bg` / `--warn-border` callout box, centred floating card on wide screens). When `match` is set the confirm button stays disabled until the typed text equals it (type-the-name deletes). `DialogHost` (mounted once in `App.tsx`) shows the first queued request as a bottom sheet (or warning card) with `role="alertdialog"`; further requests wait in a queue. Cancel, Escape, the backdrop, dragging down and Android Back all answer "no" (`false` / `null`). The danger style uses a 🗑 icon and the red button, labelled Delete unless `confirmLabel` says otherwise. These replace the browser's `confirm()` and `prompt()`. An answered dialog's promise resolves at once; under Full its sheet then sinks away for `LEAVE_MS` (240 ms, the `leaving` class, backdrop hidden from screen readers and taps) before it is removed, otherwise it goes at once. `useDialogOpen` is true while one is on screen, so other sheets (the What's new after an update) can wait for it.

**`useSheetDrag.ts`.** Every bottom sheet (`Sheet`, `PickerSheet`, `MenuSheet`, dialogs) uses this hook. A sheet's height is its most, and it has two resting places: that height, or closed. A primary-button touch that starts within the top 64 px of the sheet (the full-width grip and title strip) drags it once it moves past 4 px, unless it starts on a control there (a button, a field, a switch, a link, or `.btw-tabs`), which keeps its own tap or horizontal scroll. Only the active `pointerId` drives the drag. Down, the sheet follows the finger. Up, it stretches from its bottom edge (`scaleY`, origin at the bottom, as Android's overscroll does) by `sheetStretch`: ever more slowly, never more than 4 % (`STRETCH_MAX`). Where it goes when let go is `sheetRest`: closed after a drag of more than 110 px (`CLOSE_PX`) or a third of the sheet's height, whichever is less, or a flick faster than 0.5 px/ms (`FLICK_SPEED`) over at least 30 px, unless the user flicked back up (trailing velocity over the last 100 ms) before pulling past 60 % of the sheet's height; else back to its height. Back, it springs with the bounce spring (`--spring-bounce`, `--motion-bounce`, motion.css), so it lands with a small overshoot; closing, it slides off with the gentle spring over `--motion-base` (220 ms, instant when Animations are Off) and dialogs skip their separate sink exit. Animations Reduced and Off change those tokens, so it fades or jumps instead. The phone gives one tick (`haptic`) each time the drag crosses the point where letting go would close it, either way. Once back in place (on `transitionend` or a safety fallback timer), the inline styles are removed, so the sheet's own CSS applies again.

**`Screens.tsx` primitives.** `ScreenShell` is the frame of every full screen: top bar with the Back button (`aria-label` "Back", calls `closeScreen()` or the screen's own `onBack`), the title, optional action buttons, then the body. The title is the page's level-1 heading (`role="heading"`, `aria-level` 1) and the screen a region (`role="region"`) named by it (`aria-labelledby`), so screen readers and the browser checks find the open page by role and name; neither changes anything on screen. `Sheet` is the tall bottom sheet used by every form (grip, title, content; backdrop tap, grip drag and Android Back close it). `useLoader(load, deps)` runs an async load, keeps `data`, `error`, `loading`, `reload` and `setData`, and reloads when `deps` change; only the latest load counts (an older one that answers late is dropped). A load that takes longer than `LOAD_LIMIT_MS` (20 s, `web/src/timelimit.ts` `timeLimit`, which rejects with a `TimeLimitError`) ends in the error "Hermux didn’t answer in time.", so "Loading…" never stays; if its answer still comes later it fills the screen. `Status` shows the shared states: an error notice (`LoadError`: the error and, when the screen passes `onRetry`, a "Try again" button that calls `reload`; when the dashboard didn't answer at all, an error starting "Hermux unreachable", also a "Setup check" link that opens the Setup check screen, as its other links do), "Loading…" while loading with nothing yet, or the screen's empty text (nothing when that is empty).

**The inner pages' shared pieces** (the design rules on the pages behind the side panel and Settings; `web/src/pages.css`).
- `EmptyState` (`ui.tsx`): an empty list's place: a drawn icon, a title, one or two sentences and at most one gold button
  (`action`, `onAction`). It is a group named by its title, so checks and screen readers find it by role and name. `Status`
  takes it as `emptyState` and shows it instead of the dim `emptyText` once the list loaded empty.
- `BotTag` (`components/BotTag.tsx`): the bot a page applies to, in its top bar: a small pill with the bot icon and the
  bot's name (`role="note"`, accessible name "Bot: <name>"), cut with an ellipsis inside the bar's height. It draws
  nothing with one bot. Used by Skills, Memory, Scheduled (the open bot) and by Settings' bot pages (the page's bot).
- `AboutThis` (`components/AboutThis.tsx`): a row "About this" at the end of a section; it opens a sheet with the longer
  explanation, so the section's footer stays one sentence.
- `toastNewChats` (`web/src/newchats.ts`, `NEW_CHATS_NOTE`): the confirmation after a change only new chats see (Hermux
  fixes a chat's tools, connectors, model and reply options when it starts). The text gets ". Applies to new chats."
  unless it already names new chats, and the toast carries the button New chat, which closes the page or sheet and
  starts a chat with `startDraft`, as the side panel's New chat does. It stays 6 s. A toast with a button (`Toast`'s
  `action` in `store.ts`, the fourth argument of `toast`) takes taps (`with-action`); the rest of the toast strip lets
  them through; tapping the button removes the toast.
- `pages.css`: on wide screens page content keeps a centred maximum width of 720 px and bottom sheets 640 px (the top bar
  and the backdrop still span the window). On the pages and in their sheets pills, buttons, card buttons, breadcrumbs, the
  two- and three-way switches and list rows are at least 44 px tall; the top bar's buttons, switches and the search's
  clear button get a transparent `::after` layer that takes taps over 44 px without growing. On the chat screen nothing
  grows (decision `chat-height-belongs-to-content.md`): the photo and file remove buttons, the compress hint's
  close button, the canvas tools and Close canvas, and the reply actions get the same kind of layer. The reply actions sit
  44 px apart centre to centre (gap 15 px) and the canvas tools 8 px apart, so neighbouring layers don't overlap; a reply
  action's layer reaches 4 px up (never over the message above) and the rest down, into the gap before the next message.
  No text on these pages is under 12 px (tags, connector states, group titles). Section titles (`.group-title`, `.set-heading`, `.picker-group`) are sentence case, 0.8 rem, weight 600 and dim (`--glass-dim` / `--p-dim` on glass; "Needs you" stays amber). Selected segments (`.seg button.on`, `.segmented button.on`) use `--raised` with `--text` and a subtle shadow, selected pills (`.pill.on`) use `--raised` (`--surface-2` in Light) with `--text` and a 1 px `--dim` border, card text actions (`.card-actions button`) use `--text` (Delete stays red), and user bubbles use neutral `--user` with transparent border. Light theme: text these pages show reaches 4.5:1 (3:1 when large): primary gold buttons use `--accent-2` behind `--accent-ink`, `.mini`, `.conn-setup`, and `.set-value.strong` use `--glass-accent`, green words and dim words on `--surface-2` use darker mixes of the same variables.

**`Linked.tsx`.** `Linked` renders plain text with web addresses (`http(s)://`, `www.`) and `mailto:` addresses as links (`linkParts` in `web/src/text.ts`) that open through the `openExternal` bridge call, so outside the app in the default browser or mail app (a tap on a link stops the message bubble's own tap). It is used wherever plain text from Hermux or the user is shown: tool cards (arguments, summary, output, and task steps), user, `/btw` question and queued messages, approval and question sheets, subagent cards, diff lines (`DiffView`), CSV table cells (`CsvTable`) and text documents in the canvas, gallery and file browser, the scheduled-task prompt, and the error notices of hub screens and the gallery.

**`theme.ts`.** See Appearance (3.15): `savedTheme`, `resolveTheme`, `applyTheme`, `setTheme`, `systemDark`.

**Hard UI rules (the owner rejected the alternatives):**
- No native form controls (`<select>`, checkbox, radio, date or time inputs) and no browser `confirm()`, `prompt()` or `alert()`. Use `SelectRow` / `PickerSheet`, `SliderRow`, `Toggle` / `ToggleRow`, `Segmented` from `ui.tsx` and `confirmDialog` / `promptDialog` from `dialog.tsx`. The only native-looking inputs are text fields, the password field for keys and the hidden file input behind the Upload button.
- All colours come from CSS variables, never hard-coded, because a Light theme exists (`data-theme="light"`).
- No messaging-channel UI (Telegram and the like). The app is the only front end; the Keys and Advanced settings pages hide those fields.
- Session list gestures stay as in 3.13: swipe right Archive, swipe left Delete with confirm, ⋮ menu, long-press-drag-release reorder with no mode or handles, drag into Pinned.
- No "update Hermes" button: agent updates ship with an app release.
- Store selectors must never return a fresh `[]` or `{}`; no periodic loop or wake lock without a bound.

**File index for sections 3.13 to 3.20** (bare file names; all under `web/src/`, the screens and sheets in `components/`):
| File | Role |
|---|---|
| `Drawer.tsx` | The side panel: search, the Scheduled, Skills and Library rows, the chat list, and the bottom bar (bot, Settings, New chat); the bot sheet |
| `Library.tsx` | The Library page: Canvases, Files and Projects behind a switch |
| `SessionList.tsx` | The chat list: groups, swipe rows, long-press-drag reorder, item menu, search hits, archive |
| `dragtree.ts` | Unified physical push-apart drag engine for `SessionList`: frozen scroll-content tree snapshots (`buildDragTreeSnapshot`), minimal-cover compositor-only `translate3d` displacement and ancestor `.folder-chats::before` vertical guide-rail scaling (`computeIntraListStep`, `computeTreeDisplacement`, `TreeDragDisplacer`), dynamic 3-piece orange `.drag-drop-frame` controller, frozen chat drop-zone/hysteresis/merge resolver (`buildChatDragSnapshot`, `resolveChatDropZone`, `findChatMergeTarget`), and folder/subfolder insert displacement (`resolveFolderInsertDisplacement`) (3.13) |
| `dragdropfx.ts` | Option 3 (Tactile Drop & Catch) drop-landing animation controller (`DropFxController`, `canPlayDropFx`): WAAPI ghost flight, touchdown compression, neighbor micro-nudges, collapsed folder and project catch pockets, cancel snap-back, motion gating, and interruption cleanup (3.13) |
| `chatorder.ts` | Pure date-section grouping and ordering of the Chats list (`DAY_GROUPS`, `SECTION_ORDER_TAG`, `groupByDate`, `orderSection`, `orderChats`, `dayLabel`, `sectionManualIds`, `replaceSectionOrder`, `removeManualId`, `restoreAside`) and the snapshot helpers (`activityTimes`, `sameTimes`, `frozenActivity`, `mergeListed`, `createdMs`) |
| `chatactions.ts` | Pin, Archive and Delete for a chat (`pinChat`, `archiveChat`, `deleteChat`): one copy, used by the chat menu (3.5) and the chat list (3.13), with the same toasts, confirmation and `chatListChanged` |
| `ChatMenu.tsx` | The chat menu from the header (`ChatMenuSheet`), the new-chat menu (`DraftMenuSheet`) and the header they share with a chat row's menu (`ChatMenuHeader`) (3.5) |
| `chatsnapshot.ts` | When the Chats list's order is read: the snapshot of each chat's last activity, taken when the panel opens, the bot changes, the user sends in the open chat while docked, or a chat is created, deleted, archived or restored, never under a finger (`takeChatSnapshot`, `useChatSnapshot`, `chatListChanged`, `onChatSent`, `holdChatSnapshot`, `panelOpenGestureStarted`, `panelOpenGestureEnded`, `onAppResume`; 3.13) |
| `order.ts` | Pins and custom order per profile, in `localStorage` and mirrored to the plugin |
| `Screens.tsx` | The Skills, Memory, Scheduled (`CronScreen`), Files and Projects screens, plus `ScreenShell`, `EmbeddedShell`, `Sheet`, `useLoader`, `Status` |
| `jobwords.ts` | Scheduled's card words: `whenWords`, `nextRunWords`, `lastRunWords`, `lastFailed`, `jobPaused` (unit-tested) |
| `BotTag.tsx` | The bot a page applies to, in its top bar, only with several bots |
| `AboutThis.tsx` | The "About this" row and its sheet |
| `newchats.ts` | `toastNewChats`: "Applies to new chats" with the button New chat |
| `pages.css` | The inner pages: centred widths, 44 px targets, the empty states, the bot pill, the toast's button, Light contrast |
| `Settings.tsx` | The Settings screen and its pages, the model picker, key and option sheets |
| `Bots.tsx` | The Bots screen and its sheets (create, bot, SOUL.md, rename) |
| `Providers.tsx` | The provider list, provider sheet and own-endpoint sheet |
| `HermesSettings.tsx` | Settings → Behaviour: the grouped Hermes options and the sheet that edits one |
| `Connectors.tsx` | Settings → Connectors: MCP servers, the catalog, tools with a key and skill keys, with their sheets |
| `Rotation.tsx` | Provider rotation: the fallback models list and a provider's keys and logins (credential pool) |
| `providers.ts` | Pure provider catalog: merges Hermes's key list, sign-ins and saved endpoints into rows |
| `Connect.tsx` | The device-code sign-in sheet and the Welcome (model step) body |
| `SignIn.tsx` | The Claude sign-in sheet and the credential-pool sign-in check |
| `Linked.tsx` | Text with tappable web addresses |
| `Setup.tsx` | The Setup check screen, the first-run flow and its three step cards |
| `setupflow.ts` | Pure setup logic: the ordered rows, the next step, installer progress parsing |
| `statusrows.ts` | The Shizuku row of the Status sheet |
| `timelimit.ts` | `timeLimit` and `LOAD_LIMIT_MS`: the 20 s bound `useLoader` puts on every screen's load (and the chat's model picker on its first answer) |
| `Uninstall.tsx` | The Danger zone section, the uninstall sheet and its resume at start-up |
| `uninstall.ts` | Pure uninstall logic and the shell calls |
| `plugin-sync.ts` | Settings → About & help → Hermux plugin: `pluginRow` (the state → value, sub, tap action; unit-tested), `updateAnswer`, the shell calls `pluginState` / `pluginUpdate`, and `usePluginState`, refreshed by `window.hermesPluginState()` |
| `update.ts` | The in-app app-update check and install request |
| `releasenotes.ts` | Pure version comparison (`isNewer`), the What's new sections of the changelog (`notesSince`), a section's one-line-per-change summary (`headlines`, `NotesGroup`), and what the after-update sheet does at a start (`afterUpdatePlan`, `isReleaseVersion`) |
| `SttSettings.tsx` | Settings → Voice → Speech recognition: the phone's recogniser, the on-device model cards and Your own model |
| `stt.ts` | The on-device model list from the shell (`listSttModels`, `stt-models` events), its actions, `fmtSize`, `chosenSttName`, `testSummary` |
| `settings-search.ts` | Settings search: the list of everything in Settings and `searchSettings` (3.15) |
| `settings-live.ts` | Settings search over what the running Hermes has: connectors, providers, config options, skills, bots (3.15) |
| `flash.ts` | `findSettingsTarget`, `flashElement` and `flashClass`: scroll to a Settings row or section and flash it, or apply a restartable CSS flash class with timer cleanup |
| `hermes-update.ts` | The phone's Hermes version and its match with the version the app was made for |
| `theme.ts` | The four themes and how they reach the page and Android |
| `ui.tsx` | Sections, rows, switches, pickers, sliders, segmented control, `EmptyState`, `Collapse`, `Chevron` |
| `dialog.tsx` | `confirmDialog`, `promptDialog`, `choiceDialog` and their host |
| `useSheetDrag.ts` | Dragging bottom sheets: down to close, back to their height with a spring, a stretch when pulled up |
| `useOverscrollBounce.ts` | Rubber-band overscroll (`installOverscrollBounce` + `useOverscrollBounce`) at the top and bottom of Settings pages (`ScreenShell` `rubberBand`, including Setup check) and at the top edge only of the Chat list (`edges: 'top'`, `--overscroll-y`, leaving the bottom for `/btw`), springing back on release and respecting `data-motion="off"` |
