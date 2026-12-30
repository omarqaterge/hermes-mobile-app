### 3.9 OpenUI cards

**Files:** `OpenUIBlock.tsx` (the block in a message), `openui-entry.tsx` (lazy renderer bundle), `openui-lib.ts` (component library and the reference text), `openui-date.tsx` (the DatePicker replacement), `openui-hold.ts` (web pictures held back), `openui-msg.ts` (button text, link check, saved form state, day text), `openui-query.ts` (the live-data tool client).

Hermux may answer with interactive cards (tables, charts, buttons, forms, steps) instead of prose. The reply contains a fenced block with the language `openui-lang` (the language `openui` also works). The app draws it with OpenUI's own chat component library. This is the one place where the app does not use its own native-style controls (owner decision); the canvas stays for things the user asks to build or write.

#### How a card is drawn

1. `CodeBlock` in `web/src/components/Markdown.tsx` sees the fence language and renders `web/src/components/OpenUIBlock.tsx` `OpenUIBlock`, with a fallback: a plain code block whose bar says "openui-lang (not shown)".
2. The renderer is a lazy bundle. `web/src/openui-entry.tsx` (renderer, OpenUI's component library, its own copy of React and its CSS, about 4 MB) is built on its own by `web/vite.config.ts` (`lazyBundle`) into an external script `dist/lazy/hm-openui.js` (served from Android assets on `https://hm-asset.invalid/lazy/` or `./lazy/` in browser/devserver). Nothing parses it at start. The first card calls `runLazy('hm-openui', '__hmOpenUI')` in `web/src/lazy.ts`, which loads the script once. In a development build the module is imported directly instead.
3. Each card gets its own React root inside its own shadow root (`mount` in `openui-entry.tsx`). The app's Markdown CSS cannot leak in, and OpenUI's CSS stays out of the app. One parsed stylesheet is shared by every shadow root and by the document (for popups that Radix portals to `<body>`). `ThemeProvider` follows the app theme (`data-theme` on the root element: light, otherwise dark). A render error inside a card is caught by a boundary and reported as a `render-error`.
4. While the bundle loads the block shows the text "Loading card…". If it cannot load, or the parser reports `parse-failed`, `parse-exception` or `no-root` once the reply has finished streaming, the fallback code block shows instead. Other errors keep the card and add the line "⚠ Part of this card couldn’t be shown". While the reply is still streaming, errors are ignored and the card redraws as text arrives.
5. Taps inside a card belong to the card: the click does not reach the message (no time toggle, no tap-to-copy), and swipes and the pull-up gesture skip it (`.hm-openui` in `SKIP` of `swipe.ts` and `pullbtw.ts`).

#### What the card can do

| Card action | Result |
|---|---|
| Button / list item / follow-up with `@ToAssistant("...")` | Sends that text as the user's next message (`actionMessage` in `web/src/openui-msg.ts`): the words, then, when the button is inside a form, the form's values as lines `- field: value` (booleans as yes/no, lists joined with commas, empty values left out, `$`-variables never sent), then an optional `(context)`. Haptic tap, then `sendPrompt` (but text that starts with `/` is refused with the toast "Cards can’t run commands. Type the command yourself." (`isCommandText`): a card must never run a slash command such as `/yolo on`, 2.3). |
| Same, while Hermux is still answering | Nothing is sent; toast "Hermux is still answering. Try again when it’s done" |
| Same, in a view that is not a chat reply (canvas, files, /btw) | Toast "Open the chat to use this". Only chat replies are interactive (`interactive` is set in `ChatItems.tsx`). |
| `@OpenUrl` | Opens the link outside the app, only for `http` or `https` (`safeHttpUrl`); otherwise toast "That link can’t be opened". In a chat that has read phone data (3.3, which also says: `OpenUIBlock` empties every remote address string in the card's source with `dropRemoteStrings`, so `Image`, `ImageBlock`, `ImageGallery`, `ImageText` and the other image components have nothing to fetch, and the card shows "Images from the web are held back: this chat has read phone data"; the address of a button's `@OpenUrl` stays) the dialog "Open this address?" shows the site, the full address and its query first, and it opens only on Open (`openChecked`) |
| Any other action type | Ignored |

#### Web pictures in a card

A web address in a card can carry out what the agent has read (a prompt injection can write one, and a `Query` answer can
be joined into it), so a card's web pictures wait for a tap in every chat, as pictures in replies do (2.3).

- `openui-entry.tsx` wraps the renderer of every component in the library (`holding`, through
  `library.extend({ components: { override } })`; same names and schemas, so the reference text and the parser don't
  change). While `BlockProps.holdImages` is on, the wrapper hands the component its props through `holdProps`
  (`web/src/openui-hold.ts`): every string that is a web address (`isWebAddress`: `http:`, `https:`, `ftp:` or `//`,
  whitespace and control characters ignored) becomes empty, and in text that names an address every `![` becomes `\![`,
  so a Markdown image shows as a link instead. It runs on the props the card's expressions produced, so an address
  built with `+`, held in a `$variable` or returned by `Query` is caught, whichever component would draw it (`Image`,
  `ImageBlock`, `ImageGallery`, an `OptionCard` picture, a source's favicon, which OpenUI builds from the source's
  address). Child components are held by their own wrapper; a button's `action` is left alone, because `@OpenUrl` opens
  only through the page (above).
- The wrapper reports the sites it left out (`siteOf`) through `BlockProps.onHeld`, once per new site.
- `OpenUIBlock` sets `holdImages` until the user taps **Load images** in the line under the card, "Images from the web are
  held back (site, site, site and N more)" (`siteList`, `.card-held`). The tap is per card and lasts while the card is
  on screen; reopening the chat holds them again.
- In a chat that has read phone data the pictures stay held with no tap: `dropRemoteStrings` also empties the source's
  address strings, the line is "Images from the web are held back: this chat has read phone data", and the shell refuses
  the requests anyway (3.3).
- `RULES` tells the model that web pictures in a card show only after "Load images", so a card must make sense without
  them.
- Checked: `openui-entry.test.tsx` (a literal, a `//` address, an address joined with `+` and a Markdown image are not
  drawn; the sites are reported; `@OpenUrl` still opens; with `holdImages` off they are drawn) and the browser checks at
  the end of `07-reply-rendering.cjs` (nothing is fetched before the tap, the line names both sites, Load images fetches
  them) and the controls in `29-phone-data.cjs`.

#### Form fields (two fixes around OpenUI)

- **Dates.** OpenUI's own `DatePicker` keeps the picked day as a JavaScript `Date`, and its "required" check (`isEmpty` in lang-core) calls any object without own keys empty, so a Date always failed with "This field is required" while the field showed the day. `web/src/openui-date.tsx` replaces the component (`library.extend({ components: { override } })` in `openui-entry.tsx`; same name, props and description, so the reference text does not change). The calendar closes once the day (both ends of a range) is picked; OpenUI leaves it open over the buttons below. The day is kept as local text `YYYY-MM-DD` (`dayText`, `textDay` in `openui-msg.ts`; a range as `{from, to}`, counted for "required" only once both ends are picked). An older saved state holding the ISO text of a Date is still read (`textDay`). In the message a day reads `2026-10-15` and a range `2026-10-15 to 2026-10-19` (`formFields`).
- **Fields tied to a `$variable`.** `Select("role", items, null, rules, $role)` keeps its value in the card's variables, not under the form's field names, so the form's values reached Hermes without it. `withBoundValues` in `openui-entry.tsx` parses the card (`createParser`), finds the fields of the pressed button's form whose `value` is a `$variable`, and copies each value into the form state under the field name before `onAction`.
- Checked: in web-e2e with real Chrome, a real shadow root and real mouse clicks and touch taps, a card form with a required list picker (Radix Select, popup portalled to `<body>`), text and date; in vitest (`openui-form.test.tsx`) also text area, checkboxes, radio buttons and chips. Only the date failed.

#### Saved form state

What you typed or picked survives leaving and reopening the chat. State is saved in `localStorage` under `hm.openui.v1`, keyed by `<stored chat id>:<hash of the card code>`, 400 ms after the last change. At most the newest 150 cards and 300,000 characters are kept (`saveUiState`). A card that is still streaming has no key and saves nothing. A chat that is still opening uses its own stored id, so a card reopened from another chat finds its state.

#### Live data (Query)

- A card can read live data with `Query(...)`. The tool client is `makeToolClient` in `web/src/openui-query.ts`; each call goes to `POST /openui/call` with `{ name, args }` (`/api/plugins/hermes-mobile/openui/call`).
- Read-only tools only. The allowed list is `hermes-plugin/hermes-mobile/openui_tools.json`: `web_search`, `find_chats`. Cards read no files ([cards-read-no-files](../decisions/cards-read-no-files.md)): a card runs its calls with no approval and can join one answer into the next call or into a picture's address, and Hermes's read denylist covers only its own credential files. `openui_query.py` never serves the tools in `NEVER` (`read_file`, `search_files`, `write_file`, `patch`, `terminal`, `execute_code`, `process_manage`), even when the list names them. The plugin enforces the same list: a tool outside it gets 403, a call that takes over 30 s gets 504, a failing tool gets 502. A card can never write; any change goes through a button that asks Hermes in the chat, where the user approves it.
- **After a phone-data read a card can't search the web.** A card's call reaches the plugin with no chat (`session_id=None`), so the plugin's ask for chats that have read phone data (5.1) never sees it, and the shell's filter (3.3) lets `localhost` through. So `OpenUIBlock` wraps the call in `guardedCall` (`web/src/openui-query.ts`), which, while the chat on screen has read phone data (read at call time), refuses every tool not in `CARD_LOCAL_TOOLS` (`find_chats`, which stays on the phone) with `QUERY_GUARDED`, "Cards can’t search the web in a chat that has read phone data. Ask Hermux instead.", without calling. A saved answer is still shown. Checked in `openui-query.test.ts` and at the end of `29-phone-data.cjs` (no `web_search` call in such a chat, `find_chats` still; the control chat makes both).
- Bounds: the same call (same chat, tool and arguments) made within 15 minutes (`QUERY_FRESH_MS`) gets the saved answer, also after reopening the chat, but only the card's first call; a Refresh button's repeat call goes to the network. One card instance makes at most 30 network calls (`QUERY_MAX_CALLS`); the 31st returns the error text "This card asked for data too often. Ask Hermux to refresh it." (`QUERY_TOO_OFTEN`). This stops a model-written refresh interval from polling for ever. Errors come back as an error result inside the card.
- Answers are stored through the same `hm.openui.v1` store, under keys starting `q:`.

#### What Hermes is taught (`web/src/openui-lib.ts`)

- `library` is OpenUI's chat library unchanged; the root component is Card. `PREAMBLE`, `RULES` (OpenUI's chat rules without "generate realistic/plausible data", plus the app's own: use only real data, every block is a complete program starting with `root = Card(...)`, buttons use `@ToAssistant`, `@OpenUrl` takes https links only, web pictures show only after "Load images", phone width about 380 px with at most 4 table columns, never give Query a refresh interval, cards only read) and `EXAMPLES` (the two shortest of OpenUI's examples) feed `referenceText()`. That text, also listing the Query tools and the `$variable` bindings, is the body of the plugin's Hermes skill `hermes-plugin/hermes-mobile/skills/openui/SKILL.md` (`skillText()` adds `SKILL_FRONTMATTER`), which Hermes serves as `skill_view("hermes-mobile:openui")` (5.6). The plugin's prompt section tells app chats to load it before their first block. `npm run gen:openui` in `web/` regenerates the file; `openui-lib.ts` is imported only by the lazy bundle and its test, so the 4 MB never enters the main bundle.
- On/off: Settings → Behaviour → Replies, row "Dynamic UI" (`GET` and `PUT /openui`; applies to new chats only, because Hermes freezes the system prompt per chat). Cards already in chats keep showing either way.
- Read aloud: `speakable()` in `web/src/voice.ts` replaces a card by "(card shown in the app)." (and the notification text ends "[card]").

**Rules:** no card ever sends on its own: only a tap sends a message. The card library is the single exception to the native-controls rule.
