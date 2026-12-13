# Chats are ordered by last activity, read when the panel opens

**Decided:** 2026-11-16, by the owner (updated 2026-12-12 to ship on `main` and record activity immediately on send; updated 2026-12-13 so unpinned chats always stay grouped by date and sorted by recent activity, with reordering inside each date section only). This replaces "a message never moves a chat" and the old flat custom-order mode ("Sort by recent").

Chats were grouped by the day they were made, and later a flat custom order hid every date section with no way to return to recent date grouping once entered. A chat someone continued this morning could stay buried under an earlier week or disappear from "Today".

**So:**

- **Unpinned chats always stay grouped by date and sorted by recent activity.** The date sections (`Today`, `Yesterday`, `This week`, `This month`, `Older`) are always shown and follow each chat's last activity, newest first. There is no flat "Chats" custom mode and no "Sort by recent" button; legacy flat custom orders saved by earlier versions are ignored so date sections always appear.
- **Only Pinned chats are manual across the whole list.** Pinned chats keep their saved pin order; dragging a chat up into Pinned pins it, and dragging a pinned chat down out of Pinned unpins it back into its date section.
- **You can reorder chats inside each date section.** Long-press-drag reorders chats within their own date section (`Today`, `Yesterday`, `This week`, `This month`, `Older`) without hiding headings or crossing into another date section. Sending a message or receiving new activity in a chat unplaces it from its within-section order so it rises to the top of `Today`.
- **Sending a message updates activity at once.** Sending a prompt, steer, edit/retry or skill command in a chat (and a turn finishing in the open chat) records its last-active time immediately (`touchSession`), even before the next `session.list` arrives and even for an older chat that was not yet on the first page.
- **Rows never move while someone is looking at them.** The order is a snapshot of each chat's last activity, taken when the drawer opens (before its rows come into view), when the profile changes, when a chat is created, deleted, archived or restored, and, while the list is docked on a wide screen, when the user sends a message in the open chat, opens another chat, or returns to the app. It is never taken while a finger is on the list, during a drag or a swipe (one asked for then waits until the finger lifts), and never just because a reply landed in another chat.
