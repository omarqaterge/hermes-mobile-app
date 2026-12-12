# Chats are ordered by last activity, read when the panel opens

**Decided:** 2026-11-16, by the owner (updated 2026-12-12 to also ship on `main` and record activity immediately on send). This replaces "a message never moves a chat" (the list used to be in the order the chats were created).

Chats were grouped by the day they were made, and a message never moved one. A chat someone continued this morning could sit under "This week" or "Older", and they had to hunt for it.

**So:**

- **The default order and the date groups** (Today, Yesterday, This week, This month, Older) follow each chat's last activity, newest first.
- **Sending a message updates activity at once.** Sending a prompt, steer, edit/retry or skill command in a chat (and a turn finishing in the open chat) records its last-active time immediately (`touchSession`), even before the next `session.list` arrives and even for an older chat that was not yet on the first page.
- **Rows never move while someone is looking at them.** The order is a snapshot of each chat's last activity, taken when the drawer opens (before its rows come into view), when the profile changes, when a chat is created, deleted, archived or restored, and, while the list is docked on a wide screen, when the user sends a message in the open chat, opens another chat, or returns to the app. It is never taken while a finger is on the list, during a drag or a swipe (one asked for then waits until the finger lifts), and never just because a reply landed in another chat.
- **A custom order stays as it is.** After a drag the list keeps the person's order exactly as before; "Sort by recent" still sorts it once by activity and keeps it custom. Pinned chats keep their pin order.
