---
rank: normal
---
- **App update notifications now arrive reliably while the phone sleeps.** Background release checks now run on a non-waking real-time alarm every 6 hours (instead of a Handler delay that paused during deep sleep and could stretch into days), catch up when you open Hermux, retry after 15 minutes if the phone was offline or a release file was still uploading, and no longer mark a version as already announced if notifications were turned off at the time. Verified with Java unit tests, Android compile, Android lint, and spec checks; not yet tried on a physical phone.
