# What's new

User-facing changes, newest first. Each release section collects what shipped since the previous tag.

## Unreleased

## v0.9.15 (2026-12-12)

- **Save and restore backups from Settings.** You can now export a backup of your chats, memories, skills, and settings anytime under Settings → Backup & restore, preview what a backup contains before restoring it, and keep API keys and sign-ins excluded by default.
- **Choose the app's language.** Pick English, Arabic, Spanish, French, German, Chinese, or follow your phone's language in Settings → Appearance. Arabic switches the layout right-to-left right away, and your choice stays saved across reinstalls and backups.
- **Continued older chats now move to Today.** When you go back to an older chat and send a message, it moves to the top of your chat list under Today instead of staying under an earlier week or month.
- **Choose your language during first-time setup.** Tap the language button in the top corner of the setup screen to switch languages right away from Step 1, with the entire setup guide translated into English, Arabic, Spanish, French, German, and Simplified Chinese (now shown as 简体中文).
- **Backups now save directly to your phone's Downloads folder.** Saving a backup from Settings writes the file straight to Downloads/Hermux (or lets you pick a folder on older Android versions) and shows where it was saved.
- **Cleaner backup previews and fuller translations.** Backups created by Hermux no longer show skipped-entry warnings when inspected, the backup sheet fits its content cleanly, and more screens across Settings, chat timestamps, and account quota are translated in all supported languages with improved right-to-left alignment.
- **Keep your app settings after reinstalling.** Reinstalling Hermux now brings back your theme, text size, voice choices, and starred models automatically when it reconnects.
- **New models appear automatically in the model picker.** Newly released OpenAI, Google Gemini, and OpenRouter models show up when you refresh your model list, with a quick Refresh button right beside the search box and a fast collapsible list for providers with many models.
- **Account balance support for DeepSeek and Kimi.** See your remaining balance — and a clear warning when credits run out — for connected DeepSeek and Moonshot / Kimi accounts alongside your other providers.
- **See provider quota and usage bars in chat and Settings.** Check how much of your session, weekly, or credit quota is left — along with reset countdowns and per-account bars when you use multiple keys or logins — in the chat context sheet, the model picker, and Settings → Model providers, with a manual Refresh button.

### Smaller changes and fixes

- **Cleaner model picker and smoother app updates.** Removed the duplicate refresh button from the bottom of the model list, and made app updates pick up bundled plugin updates right away.

## v0.9.14 (2026-12-11)

- **Stronger security for shared providers, updates, and displayed replies.** Shared provider settings now strictly keep each bot's messaging and app tokens separate, update checks handle version text more safely, and the library that cleans formatted replies has been updated.

## v0.9.13 (2026-12-11)

- **Share model providers and subscriptions across all bots.** Any API key, sign-in (Claude, ChatGPT, Grok, Nous, MiniMax, and others), credential pool, or custom server now works in every bot, while each bot keeps its own default model, fallback list, memory, chats, and skills. Removing a bot leaves shared providers untouched for the others.
- **Cohere Transcribe 2.0 Nano is now the default offline dictation model.** Settings → Voice → Speech recognition replaces the earlier English-only dictation models with Cohere Transcribe 2.0 Nano, supporting 14 languages with punctuation and a dictation language picker. Any model you already downloaded stays available to use or delete.
- **Change or remove any bot's fallback model directly.** Under Settings → Model providers, tapping a fallback model replaces it in place, and older single fallback models can now be changed, reordered, or removed for any bot.

## v0.9.12 (2026-12-10)

- **App update notifications now arrive reliably while the phone sleeps.** Background release checks now run on a non-waking real-time alarm every 6 hours (instead of a Handler delay that paused during deep sleep and could stretch into days), catch up when you open Hermux, retry after 15 minutes if the phone was offline or a release file was still uploading, and no longer mark a version as already announced if notifications were turned off at the time. Verified with Java unit tests, Android compile, Android lint, and spec checks; not yet tried on a physical phone.

## v0.9.11 (2026-12-10)

### Smaller changes and fixes

- **Avoid overlapping reconnect attempts on startup and resume.** Prevent concurrent `connect()` and `reconnectNow()` calls from racing during the WebSocket handshake or running post-connect setup before the socket is open. Verified with web unit tests and browser checks; not tried on a phone.
- **More diagnostic detail for WebSocket and startup problems.** Problem reports now record whether Hermes rejected the WebSocket handshake, which WebSocket library and Hermes build are installed, whether a system proxy or VPN is active when a WebSocket fails (booleans only, never hosts or app names), missing Termux permission when starting Hermes, HTTP 403 failures, and local WebView resource errors — keeping the same strict no-free-text privacy rules. Verified with Python, Java, Android lint, web unit tests and browser checks; not tried on a physical phone.
- **Diagnostic logs capture connection drops and survive long reports.** When the chat connection fails to open or drops, the diagnostic log now records why (missing token, failed connection, close reason, or request timing) without repeating the same failure, keeps agent status and crash summaries when a GitHub report link has to be shortened, and recovers cleanly from corrupted log files or offline log clears. Verified with unit, browser, plugin, shell, and Java checks and live on Android 15 emulators; not tried on a physical phone.

## v0.9.10 (2026-12-03)

- **Default model picker in Settings opens at once.** Settings → Default models (and the model pickers under Bots and Fallback models) used to start from "Loading models…" and ask Hermux to fetch every provider's catalog again on every open. They now share the kept list with the chat's model picker so they open right away, refresh the full catalog only every 10 minutes, after a sign-in or key change, or on "Refresh the list", and show an error with Try again if Hermux doesn't answer within 20 seconds. Checked in a desktop browser against the test stand-in for Hermes; not yet tried on a phone.

## v0.9.9 (2026-11-21)

- **The model list opens at once and no longer gets stuck on "Loading models…".** The chat's model picker used to wait
  for Hermux to build the whole list on every open, and also asked it to fetch every provider's model list again each
  time, which is slow on a phone and slows a reply running in another chat. It now shows the list you saw last time
  right away while Hermux answers, and fetches the full list again only every 10 minutes, after you sign in or change
  a key, or when you tap the new "Refresh the list". If Hermux doesn't answer within 20 seconds the picker says so,
  with Try again and Report a problem. When Hermux can't be reached at all, error boxes on settings screens now offer
  a "Setup check" link, which finds and fixes what stopped it. Checked in a desktop browser against the test
  stand-in for Hermes; not yet tried on a phone.
- **Long replies are lighter on the phone while they arrive.** While Hermux writes a long answer, the app used to
  read the whole answer as Markdown again and colour every code block again on each update, about 12 times a second.
  It now does that only for the newest part; what is finished is drawn once and left alone. Colouring code is also set
  up once instead of for every message drawn, which makes opening a chat with many messages a little quicker. Measured
  in a desktop browser with a reply streamed at a model's pace (`tools/web-e2e/streamcost.cjs`): the page's work for a
  2,000 / 8,000 / 16,000-character reply went from 1.12 / 4.97 / 9.61 s to 0.83 / 2.89 / 4.96 s. Not yet measured on a
  phone.
- **Pictures in cards now wait for your tap too.** A card that shows a picture from the web draws without it and says which sites it would load from; tap "Load images" under the card to see them. Pictures in replies already worked this way, because a web address can carry out whatever the agent has read. In a chat that has read your phone data they still don't load at all. Checked with unit tests and browser tests on a computer; not tried on a phone.
- **Web pictures in replies now wait for your tap, in every chat.** A reply can no longer load an image, video or sound from the web by itself: you see the site's name and "Tap to load" first, because a web address can carry out whatever the agent has read, and a page it reads could trick it into writing one. Until now this was true only in a chat that had read your phone data. A diagram that would load a picture from the web is shown as text instead of being drawn (diagrams with links are drawn as before), and a reply's colours can no longer pull a picture from the web either. The app's own page also gets a basic security policy against embedded objects and redirected addresses. Checked with unit tests and a new browser check written for this change, but not run here (no packages could be installed) and not tried on a phone.

### Smaller changes and fixes

- **You can check that a Hermux download is the real one.** The README and SECURITY.md now show the fingerprint of the
  key every release is signed with, and how to compare it. Each release also comes with a checksum file and a proof
  from GitHub that it was built from this repository's code (`gh attestation verify`). Updates inside the app were
  already protected by Android, which installs an update only when it is signed with the same key. The new release
  steps were tried with a stand-in for GitHub's tool; their first real run is this release.
- **Sharing into Hermux and app installs are checked more strictly.** A file shared into Hermux is read only when the
  app that shared it could read it itself, an install or update answer counts only for the install Hermux started, and
  the app's screen loads no file but its own page. Before Android 15, with the Contacts switch on, a contact card
  shared from the Contacts app is refused ("can't be shared"). Checked by the unit tests and a compile; not yet tried
  on a phone.
- **Two quick model picks on one chat now apply in the order you made them.** Before, the first pick could reach Hermes last, so the chat ran on a model other than the one the screen showed. A failed earlier pick no longer undoes a newer one on screen. Checked with unit tests through the real gateway; not tried on a phone.
- **Chats keep their phone-data protection after very many sub-agents.** After about 2000 sub-agents in one run, Hermux could forget which chat had started an older one, so that sub-agent reading phone data no longer protected its parent chat. Now the oldest link is dropped one at a time, and its chat is treated as having read phone data. Checked with plugin tests on a computer; not tried on a phone.
- **Running the installer again after a Termux close no longer fails at Hermes.** A Termux closed during the Hermes update left a git lock file behind, and the next run stopped with "could not write index"; the installer now removes such locks once they are over 2 minutes old. The card for a stopped installer also stops counting its time where the installer was last heard. Found on an emulator; checked with the installer script tests and the browser tests.
- **Setup notices when the installer was closed part-way, instead of waiting.** If Termux is closed, Android stops the installer or the phone restarts before it finishes, the setup screen now says the installer stopped and where, and offers the command again; before, it kept showing "Installing" and the app's plugin updates and automatic starts stayed paused. The app knows because the installer now sends a small "still running" signal, so a slow install is never cut short. Copying the command without pasting it no longer pauses anything either, and an install whose last message was missed is recognised as finished. Checked with unit tests, the installer script tests and the browser tests; not tried on a phone.
- **Read aloud in a browser keeps its player after a skip or a speed change.** The speech it replaced could report that it ended and close the player while the new speech was reading. Checked with unit tests using a fake speech engine; not tried on a phone (the phone app does not use this path).
- **No false "Sent" toast when a queued message could not be sent.** A message queued while offline that then failed to send showed "Sent the message you queued" beside "Send failed". Now only the failure shows, and the text returns to the composer. Checked with a unit test through the real gateway; not tried on a phone.
- **A background "Learning" label can no longer replace a chat's live status.** When Hermux started learning from a chat (or answering a side question) at the same moment a new reply began, the status chip could show "Learning" over the running reply, or drop the reply's status when the learning ended. Also, after days without a restart the plugin no longer keeps a note for every chat and sub-agent it has seen, and a long reply keeps its start time in the diagnostic log when many other chats start. Tested with the plugin's status-chip checks; not tried on a phone.
- **Entering the pairing code from a notification now needs an unlocked phone.** The "Pair Termux" notification's Enter code field asks for your PIN, pattern or fingerprint first on Android 12 and later, and on Android 11 a locked phone gets "Unlock the phone first" instead of using the code, like the app's other notification answers. Checked by compiling and a source check; not tried on a phone.
- **An app install in progress no longer starts twice after the screen reloads.** Updating Hermux or installing a helper app now remembers an install Android is still asking about, so tapping again (or the screen restarting) opens the same prompt instead of starting a second install. If Android's prompt was lost while the app's screen was closed, the next tap starts afresh after 15 seconds. The helper-app path was tried on an Android 15 emulator; the update path only with tests. Not tried on a phone.
- **A failed setup no longer blocks Hermux after the app restarts.** If the installer reported a failure and the app was then closed or restarted, Hermux treated the install as still running and held back starting Hermes, plugin updates and the Shizuku helper. It now remembers the failure. Not tried on a phone.
- **The status chip keeps each chat's pending approval.** With two chats waiting for an approval, answering or clearing one no longer removes the other from the chip, and a second approval no longer replaces the first; the chip shows the oldest and the next after it. The phone also stops staying awake for an approval as soon as it is answered. Checked with tests on a computer; not tried on a phone.
- **Cards in replies can no longer read files on your phone by themselves.** A card's live data could read and search files with no approval and pass what it found on to a web search. Cards now keep only web search and chat search; Hermux can still show a file's contents in a card from its own turn, where your approvals apply. Checked with the plugin's tests on a computer; not tried on a phone.
- **Cards can't search the web in a chat that has read your phone data.** A card's live web search ran without asking, even after the agent had read your messages or contacts, so it could carry that data out in its search words. In such a chat a card now says it can't search the web; chat search in cards still works. Checked with unit and browser tests on a computer; not tried on a phone.
- **Auto access keeps blocking dangerous commands after a chat is compressed.** When Hermes gives a long chat a new id while it shortens it, and in the chat's sub-agents, Auto access now still blocks the commands on its dangerous list. If Hermux can't tell which chat a command belongs to, that command is blocked instead of run. Checked with plugin tests and against the pinned Hermes's own session database on a computer; not tried on a phone.
- **The "Using an app" card goes away at once if the background app is lost.** When Hermes lost the app it was driving (the background helper stopped), the card could stay on screen for up to two minutes; now it ends straight away. Not tried on a phone.
- **The Auto button never shows a safer mode after a failed switch.** When switching between Off, Auto access and Full access fails or its answer is lost (a dropped connection, say), Hermux now turns the chat's no-asking mode off, or shows the most permissive mode it might be in, and says so in the chat. A reopened chat whose Auto access can't be set again goes to Off instead of quietly running without its blocks. Checked with unit tests through the real gateway; not tried on a phone.
- **The installer now checks the Shizuku download before using it.** The phone installer compares the Shizuku file it downloads with the one it expects, and if they differ it uses nothing from it, deletes it and tells you to run the installer again. Checked with the script's tests; not tried on a phone.
- **Screenshots sent with a problem report are now removed after 90 days.** They used to be kept for good at a public address; they now go by themselves, and the issue says so. Checked with the relay's tests; not deployed or tried on a phone.
- **Other apps can no longer make Hermux read its own private files.** Sharing to Hermux now accepts only files that another app hands over as a normal shared file; a share that points at Hermux's own stored data or its own camera folder is ignored, and the file shows "can't be shared". The ways Hermux's own notifications and launcher shortcuts open a chat, fill the message box, start an update or ask for the unlock screen can no longer be used by other apps: those requests are only honoured when Hermux itself sent them. Limits: another app can still open a new chat or start Live mode through the launcher shortcuts and the assistant intent (Live mode still needs the unlocked phone), and notifications or the "last chat" shortcut made by an older version open the app without opening the chat until they are posted or made again (the shortcut heals itself the next time a chat is opened). Checked: the address check runs in `tools/test_share_uri.sh` and in CI. The Android code could not be compiled in this environment and nothing was tried on a phone.
- **A queued message that can't be sent no longer uses up the rest of the queue.** When Hermux refused a queued follow-up, the app went straight on to the next one, and the next, until the queue was empty and every message showed "Send failed". Now the queue pauses with the remaining messages kept, like after Stop or an error, and Resume sends them. Also: the status line no longer shows the previous reply's speed before a new reply starts, the timer of an edited or retried message starts when you send it, and a send that fails after you opened another chat no longer stops that chat's spinner. Checked with unit tests and the browser tests against the mock; not tried on a phone.
- **While a chat opens, the header and the Auto button are that chat's.** Opening a chat the app had no saved copy of left the previous chat's title in the header until it loaded, and in that moment the ⋮ menu and the Auto button still worked on the previous chat. Now the header shows the title of the chat that is opening, and the ⋮ menu and the Auto button wait until it is open. Checked with unit tests and the browser tests against the mock; not tried on a phone.
- **Updates keep working as version numbers grow past 99.** Each release's internal build number now has room for
  version parts up to 999, so a version such as 0.9.100 can never block the update to 0.10.0, and a release whose
  number wouldn't fit fails before it is published. The in-app update also installs a newer version that carries the
  same build number as the installed copy, instead of saying "You already have this version.". Checked with script
  and Java tests; the update itself was seen on an Android 16 phone going from a test build to 0.9.8 with the same build
  number (installed over USB, not yet through the app).

## v0.9.8 (2026-11-14)

- **See what changed right after you update.** The first time Hermux opens on a new version, a sheet over the chat
  lists what is new in it, one line per change, biggest first, and every version you skipped too. Details shows the
  full notes; a scroll bar shows when the list is longer than the screen; Got it closes it for good. It stays away on
  a new install, when the notes can't be read (it tries again next start), and while Setup or a dialog is open.
  Checked in browser tests with a stand-in changelog and on an Android 16 phone with the real 0.9.6 and 0.9.7 notes
  (the update was simulated by changing the stored version); the scroll bar is not yet seen on a phone.
- **The installer sets up the same version as the app it downloads.** The installer in Termux (and the full setup
  that runs it) used to put the newest development version of the Hermux plugin on the phone, while it downloaded the
  latest released app. When the two didn't match, the app could stay offline with "Hermes is running" never turning
  green, although Hermes worked. The installer now takes the plugin and scripts from the latest release, the one the
  app comes from, and keeps an older copy as the branch `hm-before-update`. Checked in a script test against local
  repositories and against the real release on GitHub (from a computer, not on a phone).

### Smaller changes and fixes

- **Security updates for the parts that display replies.** The app now ships DOMPurify 3.4.17 (used by diagrams),
  KaTeX 0.18 (maths) and only zod 4.6.7, which fix published security flaws in the older versions. The test tools
  (Vitest 4, Vite 7.3.8, happy-dom 21) were updated too. Checked with the typecheck, unit tests and browser tests; not
  tried on a phone.
- **Releases carry the app under one name, hermux.apk.** Until v0.9.7 every release also carried the same file as
  hermes-mobile.apk, for guides and scripts from before the rename. The installed app is not affected (it takes any
  .apk of the latest release) and the installers ask for hermux.apk first. What stops working: a saved script or link
  that asks for releases/latest/download/hermes-mobile.apk. Checked in the release workflow's guard test; the first
  release built this way is the proof.
- **Running the installer again no longer stops on an old copy of Hermux.** The installer in Termux (the command from
  Setup → Copy the command) updates a copy of the code in `~/hermes-mobile`. On phones that cloned it before the
  project's history was rewritten, that update failed with "Not possible to fast-forward" and the install stopped. It
  now replaces the copy with the latest release and keeps the old one as the branch `hm-before-update`. Checked in a
  script test against local repositories; seen failing on a phone that had the v0.8.67 copy.
- **Copy table keeps backslashes and columns right.** A cell ending in `\` no longer merges with the next column when a
  table is copied. Tighter checks on names that reach the phone's files: a voice model's ID and the files a model is
  imported from stay inside the model's folder, and a Hermes profile name must follow Hermes's own naming rule. Checked
  with unit tests and the plugin tests; not tried on a phone.

## v0.9.7 (2026-11-14)

- **Hermux checks it is talking to the real Hermes, and never sends its key.**
  Hermux, the Hermes plugin and the phone's helper scripts used to hand one internal key to whatever answered on a
  local port. Now each side first asks the other to prove it holds the key, and sends nothing if the answer is wrong;
  every request after that is signed, and the key itself is never sent. Another app on the phone can no longer pass
  itself off as one of these local servers, or get the key by listening on a port. The background app host (what
  Hermux uses to work in an app on a hidden screen) no longer sits on a fixed port: the phone picks a new one each
  time it starts, and the host only answers signed requests.
  What you may notice: the Hermes plugin updates itself after you install this version, as usual, and Hermux then
  replaces its internal key once by itself (and again after later app updates). If Hermux can't verify a local server,
  it sends nothing and shows a one-time notification, "Hermux stopped talking to Hermes"; restarting the phone fixes
  it. If the plugin is held or was changed by hand, Settings → About → Plugin offers "Update anyway", and after two
  weeks the setup check may show "Phone scripts out of date" until it is updated.
  Tried on two Android 16 phones, one updated from 0.8.67 with its chats and settings kept: the old key is refused
  everywhere, fake listeners on the old ports received nothing, chats, phone data, the background app host and a
  restart of the phone all worked, and the logs and a problem report held no key or token. Not tried: airplane mode on
  its own, Live mode, an interrupted update or a downgrade.
- **The agent can read your phone data, only if you switch it on.** Settings → "Phone data for
  the agent" has a master switch and one switch each for contacts, calendar, call log, messages (SMS), approximate
  location and latest photos. All of them are off until you turn them on. Turning one on asks for your fingerprint or
  screen lock every time (a phone with no screen lock can't turn them on), and then for the Android permission; turning
  one off is instant. The agent can only read: it cannot change or send anything.
  Every read asks first. A card in the chat says in the app's own words what will be read, with only Allow once and
  Deny. Your fingerprint is asked on the first Allow in a chat, not on the later ones. Full access (`/yolo`) skips the
  question, Auto access refuses to read, and a locked phone is refused.
  Results are limited (50 rows, 16 KB, long text cut) and marked as data to read, not instructions. They go to the
  model provider you chose and stay in the chat history. Location is approximate (about 1 km), and photos give only the
  date, size and dimensions, never the picture.
  After a chat has read phone data, that chat gets extra care: pictures from the web need a tap, links show their full
  address first, HTML previews show as text, the page can't make web requests, and Hermux asks before commands and tools
  that can send data out (not in Full or Auto access).
  The limits, plainly: with Shizuku the agent can act as Android's shell user, which this cannot stop; in Full access
  nothing asks; the plugin's check of commands is a speed bump, because the agent can rewrite plugin files; and a script
  file can hide a command. See Privacy for the details. Needs Android 8.0 or newer (photos use another permission from
  Android 13). Tested on one phone with Android 16; not yet on older Android.
- **Watch videos right inside the chat.** A YouTube, Vimeo, Dailymotion, Streamable or Loom link in a message becomes a
  player: tap it to play there, with fullscreen and an Open button for the site's app. Links to video files play too,
  and Hermes can put any other https player in a reply. Nothing from the player loads until you tap, one plays at a
  time, and leaving the app stops it. YouTube seen playing on an Android 15 emulator; the other sites not yet confirmed
  on a phone.
- **Search everything in Settings.** A search field at the top of Settings finds any setting, Hermux option, connector or voice option as you type. Tap a result and Settings opens the right page, scrolls to it and flashes it briefly. Checked in the browser tests.
- **Problem reports can now say what went wrong, without your chats.** Hermux keeps a small log on your phone for 7 days:
  crashes, why Android closed the app, failed connections and service restarts, never messages, file names or keys.
  It's sent only if you switch it on in Report a problem, where you read it first and the app says where it goes: when
  a report goes through GitHub's page the log is public with it, and when it goes through Hermux's own service it stays
  out of the public issue. Settings → About has a switch and a delete button. Seen working on an Android 16 phone.
- **A crashed page no longer closes the whole app.** When Android's web view dies, for example when the phone runs out
  of memory, Hermux reloads the page and keeps its notifications running. Seen on an Android 16 phone.
- **Problem reports hide phone numbers and coordinates.** Before a report leaves your phone, phone numbers in it
  become `[number]`, coordinates become `[place]`, and long quoted text becomes `"[text]"` even when it holds a link or
  an email address. Bare strings of digits are left alone so the log stays readable. Checked with the report's unit
  and browser tests; not yet seen on a phone.
- **Other apps on your phone can no longer take control of Hermux.** Hermes gave its access token to anything on the
  phone that asked, so any installed app could have sent it commands or got past your approvals. Now only Hermux gets
  it. Checked against the pinned Hermes in tests; not yet on a phone.
- **Tap the question chip to type your answer.** When Hermux asks you something, tapping the expanded chip or its
  Answer button opens a small box with the question, its choices and a text field, over whatever you are doing. Some
  phones don't show a text field on the chip itself. Long choices also reach Hermux whole instead of being cut off.
  Seen on an Android 16 phone; the unlock on a locked phone and choices over 80 characters were not tested there.
- **The context ring is always there.** The small ring at the end of the model row now shows in every chat: empty
  until the fill is known, and in a reopened chat straight away from the last known fill instead of only after the
  next message. The "ctx 5% · 47k/1M" text under replies and in the working line is gone, since the ring shows it.
  Checked in the browser tests; not yet seen on a phone.

### Smaller changes and fixes

- **Chats that are working now shimmer in the chat list.** A soft band of light sweeps across the chat's title while
  Hermes works in it, replacing the blinking green dot. Checked in the browser tests; not yet seen on a phone.
- **Restarting Hermes no longer shows up as a crash in problem reports.** Restarting the dashboard stopped proot but left its Python running for a moment, which filled the service log with `OSError` tracebacks that Report a problem counted as crashes. Python is now stopped first. On rooted phones the restart now also matches Hermes's Python, which the old pattern did not. Tested with one restart on an Android phone: no new tracebacks, and the dashboard came back. Rooted phones were not tried on a device.
- **Remote debugging has its switch.** Settings → About → Remote debugging now shows an on/off switch like the other settings, instead of a plain row.
- **Remote debugging counts down.** While it is on, the time left ticks down every second (for example `41:59 left`) in Settings and in the strip at the top.
- **Less battery use when a second copy of Hermes was already running.** If the app's background loop found Hermes
  already serving, it kept starting Debian about every 14 seconds until that copy stopped. Now it starts nothing and checks once a minute, and
  starts Hermes when that copy stops. A Hermes that ran a while and died
  still comes back after 10 seconds. Tested with stand-ins for Hermes; not yet run in full on a phone.
- **Cards and command aliases can no longer change a chat's access.** A card button from Hermes could carry a hidden
  `/yolo on` and turn on Full access; now a card can't run any slash command (the app says "Cards can’t run commands"),
  and a command alias can't change access however it is written. Only a `/yolo` you type yourself, or the Auto
  button, changes it. Checked in the browser tests and unit tests with the card and the alias spellings; not tested on a
  phone.
- **"By the way" uses the same text box as the chat.** The side chat's input is now the same rounded box with the
  round send button as in a normal chat, instead of a plain field. Checked by the type check only; not yet seen on a
  phone.
- **Tapping the chat title or "Hermux agent" under it now shows the status.** The Backend status sheet used to open
  only from the small dot; the chat menu stays under ⋮. Checked in the browser tests.
- **Tool cards and thoughts open and close smoothly, without a flash.** Closing a tool card, the thought process, the
  task list or a turn's changed files no longer flashes the body back at full size for a moment at the end, and opening
  one now slides it in instead of showing it all at once. Checked in the browser tests frame by frame; not yet seen on
  a phone.
- **Changing the sensitive apps setting now asks for your fingerprint every time.** The Settings → Background apps
  switch for banking, payment, password and 2FA apps stays off by default; switching it on or off needs the phone's
  fingerprint, face or screen lock, even with fingerprint for approvals turned off. Checked in the browser tests.
- **Updating the plugin also updates Hermux's background loop script.** Only a first install used to copy it, so phones
  that were already set up never got its log trimming or restart logging. The app's plugin update now installs it too,
  checked before it replaces the old copy, which is kept. Running loops keep the old script until they restart (the
  dashboard's with the next plugin update, the others after a phone restart). Checked in script tests; not yet on a
  phone.
- **The line above unread messages now says "New Messages".** In a chat that got messages while you were away, the
  divider used to read "New since your last visit". Checked in the browser tests.
- **The canvas tells you when Hermux is still connecting.** On the empty new-chat screen, a swipe left or a tap on the
  canvas button used to do nothing until the connection opened; now a short message asks you to try again in a moment.
  Checked in the browser tests.

## v0.9.6 (2026-11-03)

- **Fallback models and several keys per provider.** Settings → Model providers has a new "Fallback models" list: the models Hermux switches to, in order, when the main one is rate-limited, out of credit or refuses its key. Add one from any connected provider, move it up or down, or remove it. Each provider's sheet now lists all its keys and logins with their state (In use, Cooling down, Stopped working) and how often each was used; add another key, remove one, and choose which key Hermux uses (in order, take turns, least used or random). Checked in the browser tests against a mock with the pinned Hermux's routes; not yet seen on a phone.
- **App updates now bring the Hermux plugin up to date too.** Until now an in-app update left the plugin inside Hermux at the version of the first install, so newer features (cards in replies, the Google row in Connectors, the new notification wording) didn't arrive. The app now carries the plugin and swaps it in by itself once Hermux is idle and the app is closed; Hermux restarts for a moment then. It never replaces a newer or hand-changed plugin, and if the new one doesn't load the old one is put back. Settings → About → Hermux plugin shows where it stands and can update now or try again. Seen on an Android phone: a plugin from an older install was replaced after the app update, Hermux came back with the new plugin, every profile followed, and Settings showed it up to date.
- **Interrupt Hermux in Live mode.** While Hermux reads its answer aloud, just start talking: it stops and listens to
  you, and what you say becomes your next message (saying only "stop" or "wait" stops it without sending anything).
  The Live bar also has an Interrupt button. Live mode keeps the microphone on while Hermux speaks and ignores
  Hermux's own voice; other voices nearby, such as a TV, can cut it off too, so Settings → Voice → Live mode →
  Interrupt by talking turns it off. Seen on an Android 16 phone with the on-device speech model (the phone's echo
  canceller kept Hermux from hearing itself); not yet tried with the phone's own speech recognition or in a quiet room.
- **Hermes Mobile is now called Hermux.** Only the name changes. This is a normal update of the same app: your chats, settings and sign-ins stay as they were, and there is nothing to do. On your phone's home screen and in its settings lists, look for Hermux.
- **A new Hermux icon.** Hermux now has its own home-screen icon: a gold caduceus between two arrows on a dark background, replacing the old picture, and the same mark now shows on the empty new-chat screen. It also works as a themed icon on Android 13 and later. Your phone's launcher may keep showing the old icon for a little while; restarting the launcher or the phone refreshes it. Drawn and checked on the computer, including the shapes launchers cut out; not yet seen in a phone's own launcher.
- **Hermux settings, in plain words.** Settings → Hermux settings is a new page with 60 of Hermux's own options that matter on a phone, in groups: when a model fails, replies, memory, long chats, sub-agents, web and tools, safety and privacy, and chats and housekeeping. Each option says in one line what it does, uses a proper switch, list or number field with its limits ("Between 0 and 10"), shows a "Changed" tag when it differs from Hermux's default, and has "Use default" to go back. Every other option is still under Advanced settings by its config name. Checked in the browser tests against a mock with the pinned Hermux's defaults; not yet seen on a phone.
- **Dictation can run on your phone, offline.** Settings → Voice → Speech recognition offers speech-to-text models that run on the phone instead of the phone’s own recogniser: your voice never leaves the phone and it works without internet. Four English models can be downloaded, each card saying what it is good and weaker at: Moonshine Base (recommended, most accurate, with punctuation, 142 MB), Moonshine Tiny (44 MB, lightest), NeMo FastConformer and Zipformer (words appear while you speak). You can also use **your own model**: paste a Hugging Face link or pick the files on the phone (any sherpa-onnx model: Moonshine, Whisper, SenseVoice, or a Zipformer/NeMo/Parakeet transducer, in any language). Every model is checked on a test recording before it is used, and the card shows how many words it got right and how fast. Dictation and Live mode use the chosen model, and start listening the moment you tap, even while the model is still loading (what you say meanwhile is transcribed once it is ready); if it can’t start, the phone’s recogniser takes over. The model only works while the microphone is on, and its memory (about 260 MB for Moonshine Base) is freed when you leave the app; the separate process that tests a model ends as soon as the test is done. The app download grows from about 3 MB to about 20 MB (the speech engine). Tried on Android 15 and Android 8.0 emulators: downloads, checks, adding a model by link and from a .zip, live dictation through the microphone, a damaged model and a crashing check; not yet on a real phone.
- **Your chat opens much sooner when the app starts.** The app used to send about ten other requests to Hermux in the same moment as the one that opens your chat (status, commands, skills, model, settings), and on the phone they held it up. The chat now goes first and the rest follow once it is open; the full status check is also sent once instead of twice. On an Android phone the chat was ready 0.3 s after the page started instead of 2.0 s (median of five starts each); the status dot, the chat list and the `/` menu still work.
- **Hermux is quicker and surer when it uses an app in the background.** It can go straight to the right screen (open a link in an app, or share text into it, such as a new note), point at buttons by what they say instead of by number, do several taps and typing in one go, scroll until it finds something, and wait for a page to finish loading. Each step answers as soon as the app stops changing instead of after a fixed pause, it sees the app's screen in a shorter, clearer list, and it can keep notes on how each app works for next time. It won't act on a button that has moved or changed since it looked. No keyboard is drawn on the hidden screen any more, the hidden app no longer hears about everything that happens on your own screen, and the live view stops re-encoding a picture that hasn't changed, all of which saves battery. Checked on an Android 16 phone in Settings (reading, marks, scrolling to an item, tapping by text, searching); not yet through Hermux itself, nor on other makers' phones.
- **See which files a turn changed.** When Hermux wrote or edited files, a card at the end of that turn says
  `✎ 3 files changed  +42 −7`. Tap it for the files, each with its own counts; tap a file to see its diff. A
  Checkpoints button opens the file checkpoints to undo. It also shows when the tool calls above it are folded.
  Seen on an Android 16 phone: card, file rows, diff sheet and Checkpoints work; the counts are readable in the light theme.
- **Quote part of a reply.** Select words in one of Hermux's replies and a bar above the composer offers Quote or
  Explain. Quote puts the words as a chip above the text box (up to 3, ✕ removes one) and the next message starts with
  them as a quote; Explain sends the quote with "Explain this." at once. Your sent message shows the quote as a block.
  Seen on an Android 16 phone: the bar, Quote, Explain and the quote block work, Android's own selection menu
  doesn't cover the bar, and selecting text in your own message shows no bar.
- **Queue a follow-up while Hermux works.** When a reply is running and you have typed something, the send button
  splits in two: Steer (as before, the words go into the running task now) and Queue. A queued message waits as a
  dashed bubble at the end of the chat (edit it, remove it, or send it now) and is sent by itself when the reply ends,
  then the next one. Stop or an error pauses the queue (Queue paused, Resume), and a chat you open starts paused.
  Up to 10 per chat, kept across restarts; sent only while the app shows that chat. Seen on an Android
  16 phone: queueing, sending by itself, edit, remove, Queue paused after Stop with Resume, the queue kept after a
  force-stop, and Steer all work.
- **Preview a web page or SVG right in the reply.** An `html` or `svg` code block of 3+ lines now has a Preview button
  (Code switches back). The page runs in the same offline sandbox as the canvas, starts 160 px high and grows to its
  own height (at most 60 % of the screen); a Full screen button below it opens it full size, and Back closes it. It is
  disabled while the reply is still arriving. Seen on an Android 16 phone: Preview, the page's own button, Full screen and Back, and
  an SVG preview work.
- **Talk to Hermux on the lock screen.** New row in Settings → Voice → Phone assistant, "Talk to Hermux on the lock
  screen" (off by default). Off: the assist
  button or gesture on a locked phone asks you to unlock before Live mode starts. On: Live mode opens over the lock
  screen without unlocking, for talking only (Auto and Full access don't apply there: Hermux asks before
  any risky command); allowing a command, answering a question or opening your chats asks
  you to unlock, and ending Live mode brings the lock screen back. Checked on Android 15 and Android 8 emulators;
  not yet on a real phone.
- **The live view says why it closed.** If Hermux finishes with an app while its live view is open, including just
  after you tap the status notification, the view closes and tells you Hermux isn't using an app any more, instead of
  just vanishing. The keyboard also stays down when the live view opens. Checked in the browser tests; see the pull
  request for what was tried on a phone.
- **Tool calls in plain words.** Tool cards say what Hermux did ("Ran git", "Read", "Edited", "Searched the web") instead of the tool's internal name, commands show without their `bash -lc` wrapper, and a folded run reads "Ran 2 commands and read 1 file · 6s" instead of "Ran 3 tools". A closed thought shows its first line, a task-list call shows its steps with ✓ / ◐ / ○ and "1/2 done" instead of JSON, and large diff counts are shortened (`+1.2k`). Checked in the browser tests; not yet seen on a phone.
- **The message rail is now the chat's scroll bar.** In a long chat, an orange thumb runs down the rail on the right. When one of your messages is at the top of the screen, the thumb melts into that message's line. As you read the reply, it slides through the gap toward your next message. The grey scroll bar is gone while the rail shows. Checked in the browser tests; not yet seen on a phone.
- **Report a problem from the app.** Settings → About → Report a problem (also linked where something failed) opens a short form: a title, what happened, and, if you want, the recent app log (shown to you first, with keys, emails, addresses, paths and chat text taken out) and a screenshot you pick. It becomes a public issue on GitHub, and the form says so before you submit. Only the app, Android and Hermux versions go with it. Until a release has the report relay set up, Submit opens GitHub's new-issue page with everything filled in and you create it there. Checked in browser tests and unit tests; the relay has its own tests, but isn't deployed yet and wasn't tried on a phone.
- **Links open in your browser from anywhere.** Web and `mailto:` addresses are now tappable in diffs, the file browser's text preview, scheduled-task prompts, queued messages and error notices, as they already were in replies and tool output. A tapped link in a canvas web page opens straight in the default browser (no more "Open link?" question; a page that tries to open a link on its own still asks first), `window.open` in a canvas page works the same way, and the canvas stays on its page. Tested in the browser checks; not yet on a phone.
- **The app connects as soon as Hermux has started.** When opening the app has to start Hermux too, the app could
  notice a ready Hermux up to 15 seconds late; the Android shell now tells it the moment Hermux answers. Tested in
  browser and unit tests; not yet measured on a phone.
- **Connectors: give Hermux your other services.** Settings → Connectors lists what each bot can reach outside the phone, with its state (Connected, Needs setup, Off). MCP servers: add one by its address (with an account sign-in that opens in the browser, or a token) or by the command that starts it, pick one from Hermux's catalog (Notion, Linear and others, asking for the keys they need), turn it on or off, test it, remove it. Tools with a key or an account (web search, browser, image and video generation, Hermux's own voice, X search, Home Assistant, Spotify): turn them on, pick the service and paste its key, or disconnect it. Keys for skills (Notion, Linear, Airtable, GitHub) have their own rows. Everything goes through Hermux's own settings, for new chats. Tested in the browser against the test Hermux and checked against the real Hermux's answers; not yet on a phone.
- **Connect Gmail, Google Calendar and Drive.** Settings → Connectors has a Google row: paste the OAuth client file you make in Google Cloud (the sheet says how), sign in with Google in the browser, paste back the address the browser lands on, and Hermux can use your mail, calendar, files, Docs, Sheets and Contacts through its Google Workspace skill. You can sign out there too. Tested in the browser against the test Hermux and with Hermux's real setup script up to the Google sign-in; not yet with a real Google account or on a phone.
- **Tap the chip to watch Hermux use an app.** While Hermux works in an app in the background, tapping its status
  notification opens Hermux on that chat with the live view of the app already open, where you can take over or
  stop it. If Hermux finished with the app just before the tap, the chat opens and says so. Checked in the browser
  tests (app closed, open on another chat, open on that chat); see the pull request for what was tried on a phone.
- **The Auto button moved next to the model picker.** How much Hermux may do without asking (Off, Auto access, Full access) is now a chip in the composer's bottom row, right after the model chip, instead of in the chat header. In Full access the chip reads "⚡ Full access" in red, replacing the separate Full access chip that used to sit there; tap it and pick Off to turn it off. In Live mode, where that row is hidden, the Live bar shows a small 🛡 or ⚡ chip while Auto access or Full access is on. Checked in the browser tests at phone and tablet widths, in both themes; not yet seen on a phone.
- **Allowing a command asks for your fingerprint.** When Hermux asks before running a command, the first Allow in a chat now asks for your fingerprint (or PIN, pattern or password); later approvals in that chat don't ask again until the app restarts or the chat closes. Deny never asks. Allow on the notification opens the app to confirm the first time. It is on by default; Settings → Permissions → Confirm approvals with fingerprint turns it off (that asks for your fingerprint too). A phone with no screen lock approves as before and says so once. Web tests only; the fingerprint prompt itself is not yet tried on a real phone.
- **What's new before you update.** When a newer version is available, Settings → About shows a "What's new" row under "Update to …". It opens the changes of every version since the one you have (newest first, so skipped versions are included) as a short list, one line per change, biggest changes first and smaller changes and fixes last; Details shows the full notes. An Update button sits at the bottom. The text comes from the release's changelog on GitHub; if it can't be read, the row is left out and updating works as before. Web tests only; not yet on a real phone.
- **Chat and canvas side by side on tablets, with a divider you can drag.** From 700 px wide (most tablets held upright, unfolded foldables, landscape) the canvas opens as a column beside the chat instead of covering it. Drag the line between them to share the width; it is remembered and follows rotation. Drag it nearly all the way left for full screen, or nearly all the way right to close it; double-tap it to go back to the default width. Browser tests only; not yet on a real tablet.
- **Pull the canvas in from the right edge.** On those screens a slim tab at the middle of the right edge marks where to swipe: swipe left from the edge and the canvas follows your finger, or tap the tab. With gesture navigation, Android's Back gesture is kept off that part of the edge only (Android 10 and newer). Browser tests only; not yet on a real tablet.
- **Less to load at start.** The math (KaTeX) and code-colour (highlight.js) libraries now load the first time a message needs them instead of at every start, so the app reads about 0.8 MB less before the message box shows. On a phone the app's own script starts about 0.1 s sooner; the whole start is mostly the wait for the chat list and the chat, so the difference is hard to notice. Formulas, code colours, tapping a formula to copy its LaTeX and the light theme were checked on an Android phone.
- **The chat list follows your finger.** Swiping right on a chat now slides the chat list in under your finger instead of popping it open after a fixed distance, and swiping left on the open list (outside the chat rows) or on the dimmed area beside it pushes it back the same way. When you let go it always finishes opening or closing: it goes the way you were flicking, or to whichever side is nearer, so it never stays half open. Web tests only; not yet on a real phone.
- **Stash a draft.** In the Add menu, "Stash draft" puts the text you are writing aside and empties the box;
  "Stashed drafts" lists what you put aside (from any chat) and tapping one puts it back, swapping with what is in the
  box. "Clear all stashed drafts" removes them; at most 20 are kept. Quotes and attachments stay where they are.
  Seen on an Android 16 phone: stash, swap and clear all work.
- **Several questions, one at a time.** When Hermux asks more than one question at once, the sheet shows
  `Question 2 of 3` with the current question and a row of dots; picking a choice in a single-choice question moves to
  the next one by itself after a moment. Back and Next move by hand (Android Back goes to the previous question), and
  the last question has Answer. A single question looks as before. Seen on an Android 16 phone: one question at a time, moving on after a pick, Back to the previous question with its answer kept, and Answer.
- **See how long Hermux has been working, and the chat's goal.** The status line above the box now shows the running
  turn's time (`1:23`) after three seconds, and it keeps counting from the real start when you reopen the chat. The
  finished reply's stats gain the total (`~41 tok/s · 1m 23s · ctx 12%`). When the chat has a goal (`/goal`), a line
  `🎯 Ship the login fix · turn 3 of 20 · active` sits under it; tap it for the goal's details with Pause/Resume and
  Clear goal. The clock ticks only while a turn runs and the screen is on. Seen on an Android 16 phone: the timer, its real start after switching chats, the duration in the stats, and the goal line with Pause, Resume and Clear goal.
- **"New since your last visit" in a chat.** When a chat got messages while you were away (a long task finished, a
  scheduled job or a bot wrote to it), a thin line with that text sits before the first message you haven't seen, and
  the chat opens scrolled to it instead of to the very end. It goes away the next time you open the chat; a chat you
  never opened on this phone shows no line. It also works when you leave the app with the chat open (Home while Hermux answers) and come back: the first phone test found that case had no line, because the chat was never reopened. Seen on an Android 16 phone after the fix: the line before the reply that came while away, the chat scrolled to it, no line for a reply watched on screen, none after reopening.
- **More previews in Files.** Tapping a file in Files now shows CSV/TSV as a table, JSON pretty-printed, code
  highlighted, Mermaid files as diagrams, HTML pages running offline in the sandbox, and audio/video in a player
  (streamed, not read into the page). PDF, Office and other files say "No preview here" and keep Open with….
  Seen on an Android 16 phone: CSV, code, JSON and HTML previews, audio and video playback, and the PDF note with Open with….
- **Jump between your messages in a long chat.** Once a chat has six or more of your messages and is several screens
  long, a thin rail appears on the right edge with one tick per message you sent. Drag along it: a bubble shows the
  message under your finger (`12 / 30` and its first words); let go and the chat scrolls there. A tap jumps too, and
  the tick of the message at the top of the screen is highlighted. Seen on an Android 16 phone: the rail, the drag bubble, the jump
  and its flash work, and a sideways swipe on the rail opens neither the drawer nor the canvas.
- **A ring shows how full the chat's memory is.** At the right end of the model row above the box, a small ring fills
  with the chat's context use all the time (not only while Hermux works), turning amber from 80 % and red from 90 %.
  Tap it for the Context window sheet: tokens used of the maximum, cost and cache hits when Hermux reports them, and
  a Compress older turns button. The ring also moves during a long turn. Seen on an Android 16 phone: the ring fits next to the model name, the sheet's numbers and Compress work.
- **A locked phone can't approve commands from a notification.** Allow once, Allow
  session, a question's answer buttons and the Reply field now ask you to unlock first: on Android 12+ the phone asks
  for your PIN right on the notification; on Android 8-11 the tap opens the app instead, which asks you to unlock and
  then shows the request (or your typed text in the box). Deny, Stop and Clear stay one tap.

### Smaller changes and fixes

- **Uninstall speaks plainly.** The Uninstall sheet describes the installer's files in plain words instead of listing
  file names, and new backups are called `hermux-backup-<date>.tar.gz`. Older backups keep their name and restore the
  same way. Checked with the script, unit and browser tests; not yet seen on a phone.
- **The Last start-up line now updates while you read it.** Settings → About → Last start-up used to stop at whatever step it showed when last drawn, which looked as if the start-up had stalled. New steps now appear as they happen. Browser tests; seen on an Android 16 phone.
- **The app's download is now called hermux.apk.** Releases carry the same file as `hermux.apk` and, for older guides and links, `hermes-mobile.apk`; updating inside the app works as before. The installers ask for the new name and fall back to the old one. Tested with a fake download server, not on a phone.
- **/yolo always means Full access.** Typing `/yolo` in a chat that is in Auto access now switches it to Full access instead of turning approvals back on; typing it again returns the chat to the mode it was in before (Auto access or Off). The notice says which mode the chat is in now, and a `/yolo` typed right after a chat opens applies at once instead of waiting for the chat's start-up switch. Web tests only; not yet on a real phone.
- **Settings pages no longer get stuck on “Loading…”.** Model providers → Fallback models says “No fallback models yet” when the list is empty instead of loading forever, and a settings page that gets no answer from Hermux within 20 seconds shows the error with a Try again button (Model providers, API keys, Advanced settings, Hermux settings, Connectors). Connectors also shows when its server and tool lists are loading, empty or failed. Tested in the browser against the test Hermux; not yet on a phone.
- **The chat list counts your messages.** The "N msgs" under each chat in the drawer is now how many messages you sent, not every reply, tool call and system notice Hermux stored. Checked in the browser tests and against a real Hermux chat database; not yet seen on a phone.
- **No more title errors while Hermux works.** "Auxiliary title generation failed: HTTP 429" no longer shows. When the model that names your chats
  is rate limited, the chat keeps the name taken from your first message, the status line keeps saying what Hermux is
  doing, and Hermux waits (one minute, doubling up to half an hour) before asking for a title again instead of trying
  with every new chat; a later message in the chat gets it its proper name. The status line part comes with the app
  update; the waiting comes with the agent fix applied by `phone/install.sh` or a new Debian image. Checked with
  the agent's own tests and the browser tests; not yet seen on a phone with a real rate-limited provider.
- **Saved pictures go to Pictures/Hermux.** Save in the photo viewer now puts pictures in Pictures/Hermux. On Android
  11 and newer, pictures the app saved before are moved there once after the update (moved, not copied). On Android
  10, and for any picture that can't be moved (for example one saved before the app was reinstalled), the old
  pictures stay in Pictures/Hermes. Checked with the browser tests; the move itself not yet seen on a phone.
- **Optional anonymous usage stats, off unless you say yes.** Once a release includes a stats key, a card shown once after setup asks whether to share a random install ID, the app and Android versions, app starts and screen opens, and optionally how you heard about the app. Chats, prompts, files and accounts are never sent. Settings → About turns it off and forgets the ID. Until then nothing changes. Checked in browser tests with a stand-in server; not yet on a phone or against the real service.
- **Hermux learns cards from a skill.** The guide Hermux reads before drawing cards, tables, charts and forms in a reply is now a Hermux skill (`hermes-mobile:openui`), loaded the standard way with `skill_view`, so it shows as a skill step in the chat. It is still read only when Hermux draws a card. Checked against the Hermux version the app installs, not yet on a phone.
- **The app says Hermux everywhere.** Buttons, settings, setup, prompts such as "Give Hermux full access?", the chat box
  ("Message Hermux"), toasts, the fingerprint prompt, the lock-screen shortcut and the installer's messages now use the
  app's new name. Nothing else changes. Checked with the unit and browser tests; not yet looked at on a phone.
- **The Done chip stays until you open the chat.** When Hermux finished the chat you had open while the app was in the background, the app counted that chat as read and the green Done chip vanished a moment later. Now the chip, the icon badge and the unread dot stay until you come back to the app or open the chat. The cause was reproduced on an Android 16 phone; the fix is covered by unit tests and not yet tried on a phone.
- **Clear the side chat.** The By the way (/btw) sheet has a Clear button next to its title. It asks first, then empties the side chat, so the next question starts fresh without the earlier side answers. Checked in the browser tests; not yet seen on a phone.
- **A firmer pull for By the way.** Pulling up past the last message now needs a longer, heavier pull (230 px instead of 110 px, with more rubber-band resistance) before the side chat opens, so it doesn't open by accident. Checked in the browser tests; not yet seen on a phone.
- **Setup's Autostart step names the app the way the phone lists it.** The step used a different name than the phone's Autostart list and App info, so the app looked missing. The step and its button now use the same name as those lists. Checked on an Android 16 phone: the step's button opens the phone's Background autostart list, which shows Termux and this app.
- **Swipe left opens the canvas on a new chat too.** On the empty new-chat screen a swipe left now does what the canvas button does: it starts the chat and opens its canvas, so you can go straight to writing notes or a draft. Web tests only; not yet on a real phone.
- **Reasoning level as text again.** The model chip above the composer shows the reasoning level in words again ("med", "high", "off"…) instead of the five bars. Web tests only; not yet on a real phone.
- **Things slide open and close.** Tool cards, the thought process, the task list and the changed-files card now slide
  open and shut instead of jumping, chevrons turn instead of swapping characters, and the button next to the box fades
  in when it changes between Send, Stop, Mic and Queue. Nothing moves when the phone's "Remove animations" setting is on. Seen on an Android 16 phone: smooth slides and turning arrows, and instant opening with animations turned off.
- **Test builds with remote debugging.** `HM_DEVTOOLS=1 android/build.sh` makes a test build whose page can be inspected and driven from a computer over `adb`; it shows a "Test build: remote debugging is on" strip at all times. Normal and release builds are unchanged, and the build script and the release workflow both refuse or fail if a release would carry it. Seen on an Android 16 phone: the test build installs over an earlier self-built one, shows the strip, and its `webview_devtools_remote` socket is there; the earlier build without `HM_DEVTOOLS` had none. Playwright attached over `adb forward` and drove a whole test session.
- **Tablets: hide the chat list.** On wide screens (tablets, unfolded foldables, landscape) ☰ in the chat header now
  hides or shows the chat list on the left, and « at the top of the list hides it from any page; the app remembers it.
  Sheets opened from Settings and other pages (like Uninstall Hermux) now cover the whole width instead of sitting
  half under the list. Browser tests only; not yet on a real tablet.
- **Setup no longer gets stuck on the screen access step.** At "Hermux can see and use the screen (Shizuku)", after you started Shizuku the page
  said it would move on by itself but never checked again, so it stayed there. It now re-checks every few seconds while
  that step is on screen (up to 10 minutes per visit), and when Shizuku runs but Termux isn't allowed yet it says so
  (tap Allow all the time on Shizuku's prompt) instead of "Shizuku isn't running". The Status sheet's Shizuku row says
  "Termux not allowed" in that case too. Browser and plugin tests only; not yet on a real phone.
- **Remote debugging setting, for developers.** With Android Developer options on, Settings → About shows a "Remote debugging" row. It asks for your phone's screen lock (set one first), then lets a connected computer inspect the app for 60 minutes; a notification with a Turn off button and a strip at the top show while it is on, and it turns itself off after 60 minutes, when you turn off Developer options, or when the app restarts. Nothing inside the app can switch it on. Seen on an Android 16 phone: the dialog, the phone's own lock screen (Back leaves it off), on with the strip, notification and a working debug connection, Turn off cutting an attached session at once, off after a force-stop, and off when Developer options are turned off. Also seen: after 60 minutes with the screen off it was off when the phone was woken (notification, row and socket gone); on an Android 15 emulator, "Set a screen lock first" without a lock, and on and Turn off with a PIN.
- **"Not on Wi-Fi" Shizuku notice after a restart with Wi-Fi off.** The check that Shizuku came back runs 90 s after
  the app starts, but that wait only counted time the phone was awake, so a phone left asleep after the restart showed
  the notice late or not at all. It now counts real time: the notice ("Shizuku isn't running … Not on Wi-Fi") is there
  as soon as the phone is awake, without waking it. Seen on an Android 15 emulator; not yet on a real phone.
- **Cards: a date picked in a card form is accepted.** A card with a required date field always said "This field is
  required" even though the day showed in the field, so the form never sent. It now accepts the day and sends it in
  the message as `- day: 2026-10-15` (a range as `from to to`). The calendar now closes once you pick the day, instead
  of staying open over the buttons. A list picker, text fields, checkboxes, radio buttons and chips were tried in the
  same form and were fine. Also fixed: a field the card tied to a `$variable` was left out of the message the button
  sent; it is now listed with the others. Browser tests with real clicks and taps; not yet on a real phone.

## v0.8.66 (2026-10-29)

- **The installer no longer opens Settings or taps the screen.** It used to pair Termux with Wireless debugging by itself while asking you not to touch the phone; you now do that once in the app after the install (see the next line). Seen on the test phone (Android 16): the new pairing worked there. A fresh install with this installer was not yet run.
- **Pair Termux yourself, once, after the install.** The setup's "Shizuku starts by itself" step has a Start pairing button: Settings opens at Wireless debugging and Hermes Mobile shows a Pairing notification; tap Pair device with pairing code and type the code into that notification. Then Shizuku starts again by itself after a restart (Android 11+, on Wi-Fi). Seen on an Android 15 emulator and on the test phone (Android 16): paired, and Shizuku came back within seconds after being stopped. On that phone the notification shows no pop-up and sits further down the shade, so you may have to expand it to see Enter code. Not yet tried after a restart or on other phone makers.
- **Go back and forward in the setup.** Back and Next under the step counter (and Android's Back) show the steps you
  already finished; Next stops at the step you're on, since the required steps can't be skipped. Shizuku's "starts by
  itself" step now comes right after the install, before the model, with new text and a **Start pairing** button. Web tests
  only; not yet on a real phone.
- **The install time now says about 15 minutes** (README, install guide, app), measured on clean emulator installs.
- **Settings → Replies: the cards switch is now called "Dynamic UI".** Same switch, new name.
- **The model menu shows your real reasoning level in a new chat.** With a default of High set in Settings, the menu
  showed Medium until the first message, and picking a model reset the level to Medium. It now shows and keeps the
  default. Not yet seen on a real phone.
- **Use any model, not only the ones in the list.** Type a model's exact name in the model menu's search (in a chat
  or under Settings → Default models): "Use “<name>”" offers it with each connected provider. Once picked it stays in
  the menu under that provider (✕ forgets it). Like Hermes Desktop's "Custom model". Not yet seen on a real phone.
- **Adding a custom key explains where provider keys go.** A key added under Settings → API keys puts no models in the
  model menu; the sheet now says to connect the provider under Settings → Model providers (or add it as an
  OpenAI-compatible endpoint there when it isn't listed). Not yet seen on a real phone.


## v0.8.64 (2026-10-29)

Tested on an Android 8.0 emulator (start-up) and an Android 15 emulator; not yet seen on a real phone.

- **Android 8 to 10 no longer crash at start.** The app opened and closed at once on Android 8.0 to 10 (and the
  wake-up alarm needed Android 12); every newer call now has a version check, and CI fails when one is missing.
  Checked on an Android 8.0 emulator; not on Android 9/10 or a real older phone. Saving a picture needs Android 10
  (Share works on older phones).
- **A clear note instead of a blank screen when the phone's WebView is too old.** If Android System WebView was never
  updated (older than Chrome 100) and the app can't run, it now says so and asks you to update Android System WebView
  or Chrome.
- **The README lists what needs which Android version** (setup on the phone needs Android 11, background apps 14, the
  Live Update chip 16, and so on).


## v0.8.63 (2026-10-29)

Tested on an Android 15 emulator (real taps); not yet seen on a real phone.

- **Setup always has an "Install all" button for the helper apps.** It installs whatever is still missing, one app after another. If your Termux came from somewhere other than F-Droid (for example the Play Store), the setup used to stop after Shizuku with no button: Install all now offers to replace that Termux with F-Droid's (Android asks before uninstalling it), then installs the rest.

## v0.8.62 (2026-10-29)

Tested on an Android 15 emulator at a tablet's screen size; not yet seen on a real phone or tablet.

- **A fresh install opens the setup straight away, full screen.** Until Hermes has answered once (or setup was finished), the app now starts in the setup flow instead of an empty chat that keeps trying to reach a Hermes that isn't installed yet; before, with Termux already on the device, the setup only appeared after about 15 s on screen. On tablets and other wide screens it also covers the chat list. Reinstalling the app on a phone where Hermes already works shows the setup for a moment, then the chat (browser-tested only).

## v0.8.61 (2026-10-28)

Tested on an Android 15 emulator and one real phone (Android 16); not yet on other makers' phones, after a real phone restart, or with the Windows setup script.

- **Shizuku can start again by itself (Android 11+, no root, on Wi-Fi): the installer pairs Termux's own adb with Wireless debugging.** The phone installer adds Termux's `android-tools`, installs `~/bin/hm-shizuku` and, once Shizuku runs, pairs it: Settings → Wireless debugging opens for a few seconds, the pairing code is read from the screen, Settings closes again and Wireless debugging is switched back off if it was off (on a Wi-Fi Android doesn't know yet it answers *Allow wireless debugging on this network?* with Always allow). `hm-shizuku start` then starts Shizuku's server from Termux; the computer setup scripts and the phone installer give Hermes Mobile the permission to turn Wireless debugging on for this. If pairing fails, the installer lists "Shizuku can't start by itself yet: open Hermes Mobile → Setup check → Set up". Seen on an Android 15 emulator (pairing from scratch with a new adb key in 12-19 s, Shizuku's server restarted after being killed: 1.2 s with the port, 9 s with the port scan) and on one real phone (Android 16: paired in about 10 s); not yet on other makers' Settings, and the Windows script was not run.
- **Shizuku starts again by itself (Android 11+, no root).** When Shizuku stops, or isn’t running about 90 s after the phone starts, Hermes Mobile waits until the phone is on Wi-Fi, turns Wireless debugging on, finds its port and has Termux start Shizuku again (up to 3 tries in 2 minutes), then turns Wireless debugging back off if it had turned it on. The "Shizuku stopped" notice now only appears when this can’t work, and says why: not on Wi-Fi (it starts once Wi-Fi is back), allow wireless debugging on this network, not set up to start by itself (Setup check → Set up), or it couldn’t start. Needs the installer’s new one-time set-up. Seen on an Android 15 emulator (Shizuku killed: back in about 3 s; Wi-Fi off, then on: back about 10 s after Wi-Fi returned; after a restart where Shizuku’s own start failed: back about 100 s after boot); on one real phone (Android 16), Shizuku killed: back in about 4 s. Not yet seen after a real phone restart or on a Wi-Fi network that was never allowed.
- **Setup check and Backend status show whether Shizuku starts by itself (Android 11+).** A new required row, "Shizuku starts by itself", appears once Shizuku works with Hermes: ✓ when Termux is paired and the app may switch Wireless debugging; otherwise a "Set up" button (pairs Termux, needs Wi-Fi; if Android asks "Allow wireless debugging on this network?" tap Allow) or "Run the installer again". The status sheet's Shizuku row says "Restarts by itself" or "Start it by hand after a restart"; on Android 10 and older the Shizuku row now says it has to be started from a computer after each restart. Seen on one real phone (Android 16): the row showed ✓ after the installer's pairing.
- **The installer no longer fails with "No plugin named 'hermes-mobile'" when Hermes runs in another profile** (after `hermes profile use <name>`), which left Setup check's plugin row red ([#5](https://github.com/omarqaterge/hermes-mobile-app/issues/5)). It now puts the plugin in every Hermes profile and turns it on for the main profile too. Bots (profiles) you create in the app get the plugin as well, so their chats have the status chip, approvals and the canvas. Reproduced and checked on an Android 15 emulator; on one real phone only the profile-linking call was checked (its profiles were already linked); the installer itself was not run there.
- **Hermes Mobile now notifies you when a new version is out.** It checks GitHub at most every 12 hours while the app's background service runs (about 2 minutes after it starts, then every 12 h), and posts one "App updates" notification per release; tap it and the app downloads the new version and asks Android to install it (you confirm in the system dialog; the first time, Android sends you to allow installs from Hermes Mobile, then tap Update in Settings → About). The notice goes away once you install the version. You can turn it off in the app's notification settings (App updates). Seen on an Android 15 emulator (old build → notice → tap → install dialog → updated to 0.8.59); not yet seen on a real phone.

## v0.8.59 (2026-10-25)

Tested on one phone (Android 16) with real taps; the Android 10-and-older setup step, a fresh install and the Windows script were not tried on a device.

- **Shizuku is now a required setup step (no more Skip).** The step says Hermes needs it; a "Shizuku is running: continue" button is only for a Shizuku that was started before the app opened, and Setup check still verifies it afterwards. On Android 10 and older the step explains how to start Shizuku from a computer and links Shizuku's guide. (Browser-tested; the fresh-install flow was not run on a device.)
- **Setup check has a step to let Shizuku run in the background, and the computer install sets it for you.** Without it Android can stop Shizuku and Hermes loses the screen. The phone installer also tries it through Shizuku (not checked on a device).
- **Hermes Mobile tells you when Shizuku stops.** A "Shizuku stopped" notification appears within seconds; tap it to open Shizuku, and it goes away by itself once Shizuku runs again. After a restart of the phone, a "Shizuku isn't running" notice comes about 90 s after Hermes Mobile starts (the restart case is not yet seen on a real phone).
- **The status sheet shows whether Shizuku is running and Hermes can use it.** Tap the dot under the chat title: a Shizuku row says Running, Not running, Not installed or what to fix, and tapping it opens Shizuku or the Setup check.
- **The canvas opens as a panel from the right:** tap the canvas button or swipe left on the chat; swipe right on its top bar, tap ✕ or press Back to close it. Fill-the-screen stays; wide screens keep it beside the chat (wide screens browser-tested only).
- **Pull up past the last message to open a side question (/btw) about the chat.** The list stretches like a rubber band; about 110 px of pull shows "Release for a side question". A lighter pull springs back.
- **The Auto button on an empty new chat shows the default mode** the chat will start in, instead of Auto off.

## v0.8.57 (2026-10-24)

Tested on one phone (Android 16) and Android 15 emulators; not yet on other phone makers. The installer fix for an interrupted install was not re-run on an emulator.

- **Choose the default Auto mode for all chats.** Settings → Permissions → Auto for all chats: Off, Auto access or Full access (Full asks for confirmation first). Every chat without its own choice starts in it; a chat you set with its Auto button, including Off, keeps your choice. (Browser-tested; not yet tried on a real phone.)
- **No more Termux error popups during setup.** Before the installer had run, every return to the app made Termux show "RunCommandService requires allow-external-apps". The app no longer sends Termux anything until Termux has accepted a command once (installer finished, or Hermes answering). Reinstalled the app on a phone that already has Hermes? **Hermes already installed? Check** on the installer step finds it and setup moves on.
- **Running the installer again after it was interrupted works.** (Not re-run on an emulator.) If Termux was killed or the phone restarted while Hermes was being installed, the next run stopped at once ("exists and is not a Hermes git checkout"). The installer now moves the half-installed folder aside and installs fresh.
## v0.8.56 (2026-10-24)

Tested on one phone (Android 16) and Android 15 emulators; not yet on other phone makers.

- **Setup check no longer flashes "Hermes can't reach Termux:API".** A Termux:API app that was asleep missed the first check and the row turned red for one round; the check now tries twice.
- **Read-aloud says "card shown in the app" for a card.** When a reply with a card was read aloud while the app was closed, the voice said "card" in brackets (or "code omitted"); it now says the card is shown in the app, like the in-app player. (Not yet heard on a real phone.)
- **Tapping the Done chip always clears it.** If the chat it named had been deleted, or there were several, the chip stayed after you tapped it. Now a tap opens the app and clears the whole chip.
- **Reading-aloud card shows real progress.** The player in the notification shade, lock screen and the status island used to sit at 0:00. It now shows the position and an estimated length, moves while the app is closed, and its bar can be dragged to seek. (Tested on an Android 15 emulator; not yet seen on a real phone.)
- **5-second back and forward** replace previous/next on that card, and the in-app player has the same two buttons, a flash of -5 s / +5 s when you press, and a time label (0:12 / ~1:40). The jump is 5 seconds of speech at the reading speed measured so far, so the total is an estimate (marked ~).
- **The Autostart step looks for the right page.** It used to open each app's App info, which on newer phones (e.g. Xiaomi HyperOS) has no Autostart switch. It now tries the phone maker's own Autostart list where the phone has one (several makers' pages are known, App info with where-to-look text otherwise), says what you'll see there, has a **Done** button that is remembered, and no longer shows on phones without such a switch (Pixel and other stock Android, Samsung).
- **Install all no longer gets stuck after the first app.** If you left the app while Android installed one helper app, the next app's Install prompt was blocked and setup waited forever. Coming back to Hermes Mobile now opens that prompt, an app that did get installed is ticked, and an app whose prompt was closed or that didn't install gets a Retry button, with the next app named below the list. (Tested on an Android 15 emulator; not yet seen on a real phone.)
- **Uninstall Hermes.** Settings → Danger zone → Uninstall Hermes removes Hermes with its chats and data, Debian, the installer's files and its phone setting, then walks you through removing Termux:API, Termux:Boot, Shizuku, Termux and Hermes Mobile (Android asks for each; removing Termux closes the app, and opened again it continues where it was). It offers a backup to Downloads first (keys and sign-ins left out unless you turn them on). README → Uninstall has the same steps by hand. (Tested end to end on an Android 15 emulator; on a real phone only the screen was opened, nothing was removed.)
- **Claude signs in inside the app, and the app shows it worked.** Settings → Model providers → Anthropic (and the first-run model step) now sign in to Claude Pro / Max in the app: open claude.ai, approve, paste the code back. Termux is still there as **Use Termux instead**. A Claude login made with `hermes auth add anthropic` (Termux) used to stay "not signed in" in the app; it now shows as signed in, and coming back from Termux says whether it worked. (The sign-in page, a wrong code and Cancel were tested on a real phone; a full new sign-in has not been done yet.)
- **Every model provider Hermes supports.** The model step of setup and Settings → **Model providers** list all of them (read from Hermes itself, so new ones appear by themselves): Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, DeepSeek, Mistral and Groq first, then the rest A–Z, with search. Each one shows whether it is connected and offers **Paste API key** and/or **Sign in** (ChatGPT, Grok, Nous, MiniMax in the app; Claude Pro / Max in the app), then a model picker with only that provider's models. Mistral, Groq, Ollama and your own OpenAI-compatible server are added by address.

## v0.8.52 (2026-10-23)

Tested on one phone (Android 16) and Android 15 emulators; not yet on other phone makers.

- **Another chat can use the phone again.** After one chat used a phone app, other chats were told "another chat is using it" (or to wait 2 minutes) until the app timed out. Now a chat whose turn is over, or that has been silent for about 2 minutes, lets go and the next chat takes over; a leftover background host holding the port is stopped and restarted instead of failing.
- **The app card goes away when Hermes is done.** If Hermes finished a turn (or was stopped, or failed) without closing the app it was using in the background, the "Using <app>" card with Take over / Stop stayed on screen for a couple of minutes. It now closes the app and removes the card when the turn ends.
- **Chats keep their place in the drawer.** Sending a message, getting a reply or a background run no longer moves a chat to the top. New chats appear on top; the list is ordered (and grouped by day) by when each chat was created. **Sort by recent** now sorts once, by latest activity, instead of switching live re-sorting on.
- **Install step times.** The in-app install view shows how long each step took ("1:42"), the running step counting up live, and the total. Times come from the phone's clock in the installer, so they stay right if you close the app mid-install.
- **Setup explains itself.** The Wireless debugging step now says why it is needed (Shizuku starts itself through it, no computer or root). Each helper app in setup has a link to its official page (F-Droid or Shizuku's GitHub releases) if you prefer to install it yourself, with a note that the Termux apps must all come from F-Droid.
- **Setup notices when Shizuku is running.** On the Start Shizuku step a green “Shizuku is running” check appears by itself and the setup moves on; the Continue button stays for phones where it can't tell.
- **Auto button in the header.** One tap sets how much Hermes may do in this chat without asking: Off (asks before
  risky commands), **Auto access** (runs everything without asking, but the commands on Hermes's own dangerous-command
  list are blocked and Hermes tells you what it wanted to run; patterns you already allowed "always" still run), or
  **Full access** (/yolo: nothing is asked; a warning comes first). Hermes's catastrophic list (wiping the disk, shutting
  down) stays blocked in every mode. The setting is per chat and comes back when you reopen the chat. The composer's
  "YOLO" chip is now "Full access".
- **See the app Hermes is using from the status chip.** While Hermes works in an app on the hidden screen, the chip's
  expanded card shows a small picture of that screen, refreshed after each step. The lock screen shows the card without
  the picture.
- **Canvas gallery fixes.** The search box starts empty each time you open the gallery (it kept your last search).
  Copies saved in the old Library without a chat say "Saved copy" instead of "Chat deleted". In a preview without the
  Open canvas / Go to chat buttons, the ⋮ menu sits on the same line as the details instead of alone on its own row.
- **Cards, charts and forms in replies.** Hermes can answer with interactive UI right in the chat (OpenUI): tables,
  charts, metric cards, tabs, steps, buttons and follow-ups you tap to answer, and forms that send your answers back in
  one message. Cards can also show live data: a web search, your chats, or a file on the phone, read when the card
  is drawn (read-only; anything that changes something goes through the chat as usual). Hermes decides when a card
  helps; turn it off in Settings → Replies (new chats). Documents and things you ask Hermes to build still open on
  the canvas. Reopening a chat with a live card uses the data it already fetched, and its Refresh button always fetches
  again.

## v0.8.46 (2026-10-22)

Install changes were tested on wiped Android 15 emulators, not yet on a brand-new real phone.

- **Install only Hermes Mobile, it sets up the rest.** On a phone without Termux, the app downloads and installs Termux,
  Termux:API, Termux:Boot and Shizuku (Android asks you to tap Install for each), helps you start Shizuku, asks for the
  Termux permission, copies the installer command for you to paste in Termux, and shows the install's progress step by
  step; when it's done it goes on to connecting a model. Emulator: about 10 minutes from paste to the model step.
- **Faster installs with a ready-made Debian + Hermes.** When one is published for the app's Hermes version, a new install
  downloads it (about 900 MB, checked by its sha256) instead of building Debian and Hermes on the phone; any problem falls
  back to the normal install by itself. Existing installs never download it. Emulator: 10 minutes instead of about 24. None is published yet, so for
  now every install takes the normal route.
- A busy GitHub no longer breaks the Hermes step of the install (the download is retried instead of running an empty script).
- New installs get exactly the Hermes build the app is tested against (the same one `hermes/patches` are made for) instead of whatever
  Hermes's installer serves that day; an existing Hermes is never reinstalled or changed. Tested on a wiped Android 15 emulator
  (Hermes v0.21.5+4582, browser tools included, dashboard answering).
- The phone-only install lifts Android's child-process limit through Shizuku before the long Hermes install (so Termux isn't stopped
  with "signal 9"), when Shizuku is running and Termux is allowed. Without Shizuku it says what to switch on instead. Fixed: Shizuku looked
  "off" whenever the installer ran from Termux's own terminal (a hang that only happened with a terminal attached).
- The phone-only install now opens Android's installer for the app by itself at the end (download kept as the fallback). Opening it and
  installing the app were checked on the emulator.
- New installs get a working web browser for Hermes: the installer adds the system libraries Chromium needs (it couldn't start
  without them) and tries the browser download once more when Hermes's own installer couldn't fetch it (checked on the
  emulator: Hermes's browser opened a page).
- Installing from a computer no longer tells you to change a developer option the computer already set, and the Shizuku
  to-do says to tap Allow (Shizuku was running, Termux just wasn't allowed yet) instead of "install it".
- First-run setup is one flow that works out what is already set up and picks up at the first missing step: no model, a missing
  plugin, Hermes not running (on a first run), then the recommended items (notifications, battery, Termux:API, Shizuku, files) once
  as "Almost done". A phone where everything already works (installed from a computer) goes straight to the chat. It re-checks
  when you come back to the app, and moves on by itself when a step turns ✓. A set-up phone (the test phone, installed from a
  computer) opens straight to the chat.
- On Xiaomi, Redmi and POCO phones, Setup check (and the flow) reminds you to turn on Autostart for Termux and Hermes Mobile, with
  buttons to each app's settings (Android can't say whether it is on, so it is a tip, never a ✓ or ✗).
- **Canvas gallery** (Hermes hub, replaces the Library): every canvas document from every chat and profile shows up on its
  own, nothing to save. Chips group them by type (HTML, Markdown, Code, …) and a search box finds one by its title or
  text. Tap one to preview it (web pages run, offline), then **Open canvas** to continue it on its own chat's canvas, or
  **Go to chat**. Rename, copy, share or delete from its ⋮ menu. Items saved to the old Library are still listed.
- **Hermes can use an app in the background** (new `phone_app` tool): it opens the app on a hidden screen and reads,
  taps and types in it while you keep using your phone (Android 14+, needs Shizuku). It asks once per app per chat
  (`/yolo` skips that). The status chip says **Using <app>** with the current step; the chat shows a card above the
  message box with a live thumbnail; tap it for a bigger live view with **Take over** (moves the app to your screen) and
  **Stop**. Banking, payment, password and 2FA apps are refused unless you allow them in Settings → Background apps.
  Tested on one phone (Android 16) and an Android 15 emulator; other phone makers not yet.
- If Android or a cleaner app force-stops Hermes Mobile, Termux now brings its notification service back on stock Android too.

## v0.8.41 (2026-10-20)

- Rooted phones can run Debian with chroot-distro instead of proot-distro (`HM_DISTRO=chroot`, see the README's "Rooted or not"). The
  installer sets it up and a new Termux helper, `~/bin/hermes-debian`, runs commands in whichever Debian is installed. Tested on a
  rooted Android 15 emulator (install, dashboard, app connection, a question with its buttons on the chip); not yet on a real
  rooted phone. The app's Restart, Claude sign-in and open-file buttons use the helper too.
- Hermes's work in the background is always shown for what it is: the memory-and-skills review after a reply shows as
  "Learning" (with its steps) and clears when it ends, however late it starts (in a chat with a photo it showed as
  "Thinking…" for about 3 minutes), and a /btw side question shows as "Answering a side question" without touching
  the status of a reply that is still running.

## v0.8.40 (2026-10-20)

- **Approval buttons are always reachable**: a very long warning no longer pushes Allow/Deny off the screen (the text
  scrolls, the buttons stay), and a security warning Hermes repeats many times shows once with a count (×20; not yet
  seen on a real phone).
- Leaving the app with an approval or a question still unanswered puts its buttons on the status chip (before, the chip
  only had them when the request arrived while the app was closed).

## v0.8.39 (2026-10-16)

Everything since v0.8.9.

### Notifications and the status chip
- **Tap the status chip to see the progress**: the chat's name, what Hermes is doing right now, the task it is on,
  "2 of 5 tasks" with a bar of one segment per task (when Hermes keeps a task list; otherwise the number of steps),
  how long the turn has been running, and any other chat that is busy. A **Stop** button ends the turn.
- The Done chip shows the start of the reply, the number of steps and how long it took.
- A sticky green **Done** chip lists the chats that finished while the app was closed ("✅ 3 chats finished", one tap to clear).
  It goes away by itself once you open the app on that chat.
- **App-icon badge** with the number of unseen chats (works on Xiaomi/HyperOS launchers).
- **Read-aloud player** in the notification shade: pause, back 10 s, forward 10 s, stop; media keys work too.
  The reply being read keeps playing when you leave the app.
- Approvals answered from a notification apply only to the request they show.

### Chat
- **Library**: keep canvas documents in categories; Hermes can save into it on request.
- **Photo viewer**: pinch and double-tap zoom, save to Pictures/Hermes, share, open with another app.
- **Edit and Retry keep your photos and files**: they are sent again with the edited message.
- **Links work everywhere**: in your messages, tool cards, thinking, sheets and the canvas; they open in your default app.
- **Favourite models**: star a model in the model picker and it shows in a Favourites section at the top.
- **/yolo** and **/fast** switch instantly for the current chat (YOLO chip above the composer).
- A photo attached in a new chat before Hermes restarted is no longer lost: the chat is made again with the same
  model and the photo, instead of the message failing with "session not found".
- Photos and files you attached survive a dropped connection, and go along with a message queued while offline.
- **File checkpoints**: see every folder a chat changed, the diff per file, and restore a folder or a single file (undoable).
- Canvas: "Saved ✓" turns back into "<when> · You/Hermes".

### Voice / Live mode
- Approvals in Live mode are a short spoken question ("Hermes needs your permission. Allow or deny?"), answered by voice (tested in the browser, not yet with a voice on a phone).
- Leaving the app closes the microphone but lets Hermes finish reading.

### Models and setup
- **Subscription sign-ins** and a first-run "connect a model" screen.
- The model picker renews an expired Claude login so new models show up (not yet seen with a really expired login).
- **One-tap app update** from Settings → About (downloads the latest release and opens the installer). It shows the latest release's number and says so when you already have a newer build.
- **Hermes can use the phone** out of the box (files, Termux:API, Shizuku, no root), with a Setup check that fixes what's missing.

### Faster and lighter
- **Faster start-up**: opening the app after the phone has been idle no longer waits seconds for the chat (a Hermes fix
  shipped with the app: skill scans 1.8 s → 0.5 s; the app asks for less at start-up).
- Coming back to the app no longer drops the connection or repeats the last turn.
- The "reviewing" banner after a reply shows right away (it could lag up to 3 s).
- Battery: no permanent wake lock, far fewer background polls; the phone reaches deep sleep.
- Fixes to Hermes itself ship with the app (e.g. a message lost after switching models).
