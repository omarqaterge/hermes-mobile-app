---
rank: small
---
- **Diagnostic logs capture connection drops and survive long reports.** When the chat connection fails to open or drops, the diagnostic log now records why (missing token, failed connection, close reason, or request timing) without repeating the same failure, keeps agent status and crash summaries when a GitHub report link has to be shortened, and recovers cleanly from corrupted log files or offline log clears. Verified with unit, browser, plugin, shell, and Java checks and live on Android 15 emulators; not tried on a physical phone.
