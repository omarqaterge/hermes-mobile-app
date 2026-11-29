---
rank: normal
---
- **Security hardening across /btw, taint, canvas, and lock screen:** closes `/btw` immediately on chat switch to prevent cross-chat leakage, closes Python file-writer gaps in phone-data taint checks, blocks saving canvas edits to Python `site-packages`/editor/autostart hooks, hardens Mermaid against CSS `@import`/escape fetches, treats bridged `phone_data` tool cards as plain text, and hides `Branch` over the lock screen.
