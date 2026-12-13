### 3.13 Drawer + session list

The drawer is the left-hand panel with the profile switcher, the New chat button, three navigation tiles and the list of chats. It is always mounted (`App.tsx` renders `Drawer`); the `drawer` flag in the store (`web/src/store.ts`) slides it in.

**Source files:** `web/src/components/Drawer.tsx` (`Drawer`), `web/src/components/SessionList.tsx` (`SessionList`, `SwipeRow`, `useDrag`, `SessionMenu`), `web/src/chatorder.ts` (`DAY_GROUPS`, `SECTION_ORDER_TAG`, `groupByDate`, `orderSection`, `orderChats`, `dayLabel`, `sectionManualIds`, `replaceSectionOrder`, `removeManualId` and the snapshot helpers), `web/src/chatsnapshot.ts` (when the order is read: `takeChatSnapshot`, `useChatSnapshot`, `chatListChanged`, `onChatSent`, `holdChatSnapshot`, `panelOpenGestureStarted`, `panelOpenGestureEnded`, `onAppResume`), `web/src/order.ts` (`useOrder`, `updateOrder`, `unplaceChat`), `web/src/unread.ts` (`ago`, `lastActive`, `touchSession`; used here for the "time ago" text and last-activity ordering), `drawerdrag.ts` (the drawer following the finger on a swipe).

#### Drawer
**Opens from:** the Sessions button in the chat header (`aria-label` "Sessions", or "Sessions (unread chats)" when a chat finished while you were elsewhere); a swipe right on a chat, which slides it in under the finger (`web/src/swipe.ts`, `web/src/drawerdrag.ts`; 3.1 has the rules); switching profile closes it. **Closes with:** tapping the dimmed backdrop, a swipe left on the drawer (not on a chat row) or the backdrop, which pushes it back under the finger, Android Back (`App.tsx` handles Back: it closes the drawer first), opening a chat, New chat, or one of the three tiles. **Source:** `web/src/components/Drawer.tsx` `Drawer`.

**Layout, top to bottom:**
| Element | Looks like | Tap | Long-press / swipe | States (empty, loading, error, disabled) |
|---|---|---|---|---|
| Profile switch | Round avatar with the first letter of the profile's display name (or id), the name, a dim line under it (the profile description, or "Main profile" for `default`), a ▾ / ▴ arrow | Opens / closes the profile list | none | Falls back to the profile id while the profile list has not loaded |
| Profile list (only while open) | One row per profile: small avatar, display name, ` · model` in dim text when the profile has a model. The current profile is highlighted | A profile: haptic, closes the list, calls `switchProfile(name)` (see Data) | none | — |
| ＋ New bot / manage bots… | Dim last row of the profile list | Closes the list and the drawer, opens the Bots screen (3.16) | none | — |
| ＋ New chat | Full-width primary button | `startDraft()`: opens the empty new-chat screen and closes the drawer. The chat is only created when the first message is sent | none | — |
| Navigation tiles | Three tiles in a grid: ☤ Hermux, 🤖 Bots, ⚙ Settings | Haptic, then opens the screen `hub`, `bots` or `settings` (clears `screenProfile` and `screenBack`) and closes the drawer | none | — |
| Search sessions… | Text field (placeholder "Search sessions…") | Filters the list below (see Session list) | none | — |
| Session list | Scrolling area, see below | | | |

**Data:** reads `drawer`, `profiles`, `profile` from the store. `switchProfile` (in `web/src/gateway.ts`) stores the id in `hm.profile`, resets the page size to 80 chats, shows the cached list for that profile (`hm.sessions.v1.<profile>`), then loads the list and the default model from Hermes. The profile list itself comes from the `profiles.list` RPC (`loadProfiles`).
**Rules:** the Hermux tile replaces five separate drawer entries: Skills, Memory, Cron, Files and Projects live on the Hermux hub (3.14). There is no messaging-channel entry anywhere.

#### Session list
**Opens from:** inside the Drawer. **Source:** `web/src/components/SessionList.tsx` `SessionList`.

**Layout, top to bottom** (each part only appears when it has content):
| Element | Looks like | Tap | Long-press / swipe | States |
|---|---|---|---|---|
| "Loading sessions…" / "No sessions yet" | Dim text | — | — | Loading shows while the first list loads; the empty text when Hermes has no chats |
| 📌 Pinned heading + pinned rows | Heading, then the pinned chats in the saved pin order. While a chat is dragged, the block is shown even if empty and says "Drop here to pin" | Row: open the chat | See "Row gestures" | While a pinned row is dragged below the block, the heading gains " · release to unpin" |
| Date headings + chat rows | Always shown for unpinned chats: Today, Yesterday, This week (under 7 days), This month (under 31 days), Older (with heading role). The day is the chat's last activity as of the latest snapshot (`dayLabel`) | Row: open the chat | See "Row gestures" | Rows inside each section are newest active first, from the snapshot, with optional within-section drag positions |
| In messages | Appears under the chats when the search text has 2 or more characters and Hermes found matches. Each hit: chat title and a one-line snippet with the matched words highlighted | Opens that chat, then scrolls to the match (`jump` in the store, `web/src/jump.ts`) | — | Search results come 350 ms after the last key press; an error shows no group |
| Show older chats | Button; label "Loading…" while loading | Raises the page size by 100 and reloads the list. Shown only when the list is as long as the current page (80 chats at first) | — | Disabled while loading |
| 🗄 Archived (n) ▸ | Toggle button, the count appears once loaded | Opens / closes the archived list and loads it | — | "Loading…", then the rows, or "Nothing archived. Swipe a chat right to archive it." |

A session row shows, from left to right:
- an unread dot (`aria-label` "Finished, not opened yet") when the chat has more messages than you last saw, it is not the open chat and it is not working;
- 📌 for a pinned chat;
- the title (via `Title`, which also renders the branch marker), else the first-message preview, else "Untitled". While the chat is running (the open chat's own turn, or any chat in the plugin's activity feed; a background memory/skills review does not count) a soft band of light sweeps across the title line (`.session-title.working`, keyframes `working-shimmer`) and screen readers hear "Working". The band is a mask over the line, so the 📌, the branch icon and any emoji keep their colours. It redraws 24 times a second, is paused while the chat list is closed on a phone (the docked list on a wide screen keeps it running), and with reduced motion the line stays still and dimmed;
- under it, in dim text: time since last activity (now, N min, N h, N d, N wk, or a date after about two months), then ` · N msgs`, where N counts only the messages you sent (no replies, tool calls or Hermux's own notices; `sentCounts` in the store, filled by `loadSentCounts` in `web/src/sent-counts.ts` from the plugin's `POST /sent-counts` after each `session.list`, asking again only for chats whose `message_count` changed; left out until that answer arrives or when the plugin is too old to have the route), then ` · <source>` when the chat did not come from this app (`source` other than `mobile`);
- a ⋮ button on the right (`aria-label` "Chat options") that opens the item menu. It stops the pointer from starting a swipe or drag.

**Row gestures** (a row is a `SwipeRow`; touch only, no handles, no edit mode):
| Gesture | What happens |
|---|---|
| Tap | Haptic, `resumeSession(id)` opens the chat. A toast shows any error. A tap that moved more than 6 px is ignored. |
| Swipe right | The row slides and a blue "Archive" strip (🗄) shows behind it (label "Unarchive" in the archived list). Past 30 % of the row width the strip is armed and the phone ticks. Release past it: the row slides out and the chat is archived (toast "Archived"; "Restored" when unarchiving). Release earlier: it springs back (220 ms). |
| Swipe left | A red "Delete" strip (🗑) shows. Past 30 % of the width it is armed. Release past it: the row springs back and a confirmation dialog asks `Delete “<title>”?` ("The whole conversation is removed. This cannot be undone.", red Delete button). Only after the user confirms is the chat deleted (toast "Deleted"). |
| Swipe detection | A horizontal move of more than 10 px that is at least 1.3 times the vertical move starts the swipe (the pointer is captured). A vertical move of more than 10 px is a scroll. The row follows the finger up to 90 % of its width. |
| Long-press, then move | After 450 ms without moving, the phone vibrates and the row lifts. Keep the finger down and move: the row follows the finger, the others slide aside to show the gap, and the list auto-scrolls when the finger is within 72 px of the top or bottom edge of the list. Release to drop it in place. Nothing is saved while dragging: the new order is committed on release. A long-press released without moving does nothing. |
| Drag a chat up into Pinned | Drag past the bottom edge of the Pinned block (the block is highlighted and a gap opens where it will land). Release: the chat is pinned at that spot (toast "Pinned"). |
| Drag a pinned chat down out of Pinned | Drag below the block (the heading says "· release to unpin"). Release: the chat is unpinned and returns to its own date section (toast "Unpinned"). |
| Drag inside a section | Pinned: sets the pin order. Date section (Today, Yesterday, This week, This month, Older): reorders rows strictly within that section while keeping all date headings visible, and saves that section's order (`replaceSectionOrder`). |

Reordering is switched off while the search field has text, and archived rows cannot be dragged. Dragging a chat to Pinned works only from the Chats list.

**Item menu** (⋮ button): a bottom sheet (`SessionMenu`, dismissable by the grip like every sheet) with the chat title and these entries:
| Entry | What it does |
|---|---|
| Rename | Swaps the list for a field "Chat title" and a Save button. Saving calls `renameStored` (`PATCH /api/sessions/<id>`), keeps any branch marker in the title (`keepBranch`) and toasts "Renamed". |
| Pin to top / Unpin | Not shown for archived chats. Pin puts the chat first in Pinned (toast "Pinned"); Unpin removes it (toast "Unpinned"). |
| Archive / Unarchive | Archive calls the `session.set_hidden` RPC with `hidden: true` (the same flag Hermes Desktop uses), drops the chat from Pinned, and starts a new draft if it was the open chat. Unarchive sets it to false. |
| Delete | Same confirmation as the left swipe. Deleting closes the chat's live sessions first (Hermes refuses to delete a live one), calls `session.delete`, removes it from Pinned and the custom order, and asks the plugin to clean up the chat's attachments (`POST /cleanup`). |

**Order and pins.** Decision: [chats-ordered-by-last-activity.md](../decisions/chats-ordered-by-last-activity.md). Unpinned chats are always grouped into date sections (`groupByDate`: Today, Yesterday, This week, This month, Older) by last activity from the snapshot; only Pinned chats are manual across the whole list. Inside each date section, `orderSection` orders rows by last activity newest first (then `createdMs`, then `id`), while honouring any within-section drag positions saved in `order.manual` (marked with `SECTION_ORDER_TAG` `'#sections'`; legacy flat arrays from earlier versions without that prefix are ignored so date sections always show). Newly active or created chats sort above a section's placed rows and older newly loaded rows sort below; when a chat gets new activity (`touchSession` or a `message_count` change in `noteSessions`), `unplaceChat` removes it from `order.manual` (`removeManualId`) so it rises to the top of Today. Last activity is `lastActive` (the time the chat's message count last changed or the user sent a message / a turn finished in it via `touchSession`, tracked in `hm.seen.v1.<profile>`, else its start time; an off-page chat touched before it is listed keeps its touched time when `noteSessions` later adopts its count), read from a snapshot so rows never move while someone looks at them: `web/src/chatsnapshot.ts` keeps each listed chat's activity time (`activityTimes`) as of the latest snapshot, and the list sorts and groups by those frozen times (`frozenActivity`; the date headings as of the snapshot's time too). `takeChatSnapshot` reads the times again only:
- when the drawer starts to open: the `drawer` flag turning on (the menu button, anything else that opens it), or a swipe that starts pulling it in (`panelOpenGestureStarted` from `web/src/drawerdrag.ts`, before the drawer comes into view; `panelOpenGestureEnded` when the swipe ends, so its own `drawer` change takes no second one);
- when the first list from Hermes arrives after start (the one before it may come from the cache), and when the profile changes;
- when a chat is created: a new list holds a chat made less than five minutes before the last snapshot or after it (`CREATED_MARGIN_MS`);
- when a chat is deleted, archived or restored (`chatListChanged`, also called from `ChatMenuSheet` on delete; a restored chat comes back with the next list, which takes the snapshot);
- when the user sends a message in the open chat (`onChatSent` from `gateway.ts`: right away while the list is docked on a wide screen, or once the chat arrives in the list if it had been off the page; on a phone the drawer takes its snapshot when it opens);
- while the list is docked on a wide screen: when another chat is opened, and when the app returns to the foreground (`onAppResume`, from `window.hermesResume`).
It is never taken while a finger (or a mouse button or pen) is down on the drawer, followed by touch events so a scroll counts as down, nor while a row is lifted for a drag (`holdChatSnapshot`): a snapshot asked for then is taken when the finger lifts or the row is dropped. A reply landing in another chat updates its unread dot and time text, not its place, until the next snapshot; a list that adds chats without one of the moments above keeps existing rows in place (`mergeListed`). A snapshot with the same chats, times, profile and day as the last one (`sameTimes`) changes nothing and renders nothing. `web/src/order.ts` keeps `{ pinned, manual, at }` per profile under the key family `hm.order.v1` (stored as `hm.order.v1.<profile>`), and mirrors it to the phone with `PUT /prefs` (debounced 1 s). Once per profile and run it reads `GET /prefs`: the copy with the newer `at` wins (the local copy is uploaded when it is newer). Both are routes of the Hermux plugin under `/api/plugins/hermes-mobile`.

**Search.** The field filters chats by title and first-message preview (case-insensitive substring). With 2 or more characters it also calls `GET /api/sessions/search?q=…&limit=25` after a 350 ms pause for the "In messages" group.

**Data:** RPCs `session.list` (page of 80, then +100), `session.set_hidden`, `session.delete`; archived list = `session.list` with `include_hidden` minus the normal list (limit 200 each); `GET /prefs` / `PUT /prefs`; local keys `hm.order.v1.<profile>`, `hm.seen.v1.<profile>`, `hm.sessions.v1.<profile>`.
**Rules (owner decisions, do not undo):** swipe right = Archive, swipe left = Delete with a confirm, the ⋮ menu has Pin / Archive / Delete (and Rename), reorder is long-press-drag-release with no mode and no handles, pinning is dragging into Pinned. Pin-by-swipe, long-press menus and a rearrange mode were rejected.

---
