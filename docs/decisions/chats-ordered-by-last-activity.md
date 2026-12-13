# Chats are ordered by last activity, read when the panel opens

**Decided:** 2026-11-16, by the owner, for the interface redesign (built 2026-11-17). This replaces "a message never
moves a chat" (the list used to be in the order the chats were created).

Chats were grouped by the day they were made, and a message never moved one. A chat someone continued this morning
could sit under "Older", and they had to hunt for it. The line under each title said "22 h · 4 msgs": the message count
told nobody anything they act on, while whether the chat is working or finished does.

**So:**

- **The default order and the date groups** (Today, Yesterday, This week, This month, Older) follow each chat's last
  activity, newest first.
- **Sending a message updates activity at once (updated 2026-12-12).** Sending a prompt, steer, edit/retry or skill
  command in the open chat (and a turn finishing in it) records its last-active time immediately (`touchSession`), even
  before the next `session.list` arrives and even for an older chat that was not yet on the first page.
- **Rows never move while someone is looking at them.** The order is a snapshot of each chat's last activity, taken
  only when the side panel opens (before its rows come into view), when the bot changes, when a chat is created,
  deleted, archived or restored, and, while the list is docked on a wide screen, when the user sends a message in the
  open chat, opens another chat, or returns to the foreground. It is never taken while a finger is on the list, during
  a drag or a swipe (one asked for then waits until the finger lifts), and never just because a reply landed in another
  chat. Moving rows under the eye makes people tap the wrong chat; a reply landing elsewhere can wait for the next look
  at the list.
- **Unpinned chats always stay grouped by date and sorted by recent activity (updated 2026-12-13).** The date sections
  (Today, Yesterday, This week, This month, Older) are always shown and follow each chat's last activity, newest first.
  There is no flat "Chats" custom-order mode and no "Sort by recent" button; legacy flat custom orders from earlier
  versions are ignored so date sections always appear.
- **Only Pinned chats are manual across the whole list; unpinned chats reorder inside each date section.** Pinned chats
  keep their saved pin order, and dragging a pinned chat down out of Pinned unpins it back into its date section.
  Long-press-drag inside a date section reorders rows strictly within that section while keeping all date headings
  visible; new activity in a chat unplaces it so it rises to the top of Today.
- **The line under a title:** the time since last activity, then a state word when there is one ("Working" while the
  chat runs, "Finished" while it is unread; the title's band of light and the unread dot stay), then the source when
  the chat did not come from this app. A scheduled job's run shows the job's name with a clock instead of the word
  "cron". The state is text, so it never rests on a colour, and screen readers hear it once.
- **No message count.** The app no longer asks the plugin for it; the plugin keeps the route so an older app still
  works.
- Rows nested under a chat (sub-agents, background tasks, a later task) move with their chat: the order is of
  top-level chats.
