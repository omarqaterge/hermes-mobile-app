### 4.2 Manifest: components and permissions

**Application.** `android:name=".HermuxApp"` (the diagnostic log, 4.1), `android:allowBackup="false"`, theme `HermesTheme`, label `Hermux`, network security config as above.

**Components.**

| Component | Exported | What it is |
|---|---|---|
| `.IslandPanel` | no | `launchMode="singleTask"`, its own task (`taskAffinity=""`), `excludeFromRecents`, theme `IslandTheme` (see-through, no title, no dim; `IslandNoAnimation` turns off every window and task animation of the system's own), `windowSoftInputMode="adjustResize\|stateHidden"`, handles `orientation`, `screenSize`, `screenLayout`, `smallestScreenSize`, `keyboardHidden`, `keyboard`, `uiMode`, `density` itself. No `showWhenLocked`: not shown over the lock screen, so Android asks for the unlock first. The island panel (3.22). |
| `.MainActivity` | yes | `launchMode="singleTask"`, `requireContentUriPermissionFromCaller="read"` (Android 15+: an app that starts it with a content address, as a share does, must be able to read that address itself; older Android ignores the attribute and `MainActivity.shareGranted` checks instead, 2.3), `windowSoftInputMode="adjustResize"`, handles `orientation`, `screenSize`, `screenLayout`, `smallestScreenSize`, `keyboardHidden`, `keyboard`, `uiMode`, `density`, `fontScale` itself (no restart on rotate, display-size, font-size or dark-mode change; `onConfigurationChanged` records `currentFontScale`, keeps the WebView's text zoom at 100 %, and calls `window.__hmSystemTheme()` and `window.__hmPhoneTextScale()` so the page re-resolves the System theme and Phone default text size in place without closing open canvases, sheets or screens). Intent filters: `MAIN`/`LAUNCHER`; `ASSIST` and `VOICE_COMMAND` with `DEFAULT` (phone assistant, 4.6); `SEND` and `SEND_MULTIPLE` for `*/*` (Share to Hermux: text, links, photos, PDFs, any file). Meta-data `android.app.shortcuts` points at `res/xml/shortcuts.xml`. |
| `.HermesService` | no | `foregroundServiceType="specialUse"` with the property `PROPERTY_SPECIAL_USE_FGS_SUBTYPE` = "Pinned status of the on-device Hermux agent and delivery of its notifications". |
| `.SttProbe` | no | `android:process=":sttprobe"`: checks an on-device speech model in a process of its own, so a model the speech engine can't run ends only that process (4.6). |
| `.CameraProvider` | no | Authority `com.omarqaterge.hermesmobile.camera`, `grantUriPermissions="true"`. |
| `.ShizukuProvider` | yes | Authority `com.omarqaterge.hermesmobile.shizuku`, `multiprocess="false"`, protected by the permission `INTERACT_ACROSS_USERS_FULL` so only the system or the shell (Shizuku's server) can call it. |
| `.WakeReceiver` | no | Cron alarm. |
| `.StartReceiver` | yes | Termux keeper restarts the service. It stays exported because Termux's `am broadcast` runs as Termux's own user and holds no permission the receiver could require; it carries no data and only starts this app's own service and asks its listener to try its port again (at most every 10 s), so a broadcast from anything else can do no more than that. |
| `.BootReceiver` | no | `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`. |

**`<queries>`** (package visibility for Android 11+): `com.termux`, `com.termux.api`, `moe.shizuku.privileged.api`, `com.termux.boot`, the twelve phone-maker system apps that `Autostart` knows (`com.miui.securitycenter`, `com.hihonor.systemmanager`, `com.huawei.systemmanager`, `com.coloros.safecenter`, `com.oppo.safe`, `com.oneplus.security`, `com.vivo.permissionmanager`, `com.iqoo.secure`, `com.asus.mobilemanager`, `com.meizu.safe`, `com.letv.android.letvsafe`, `com.transsion.phonemaster`), the intents `TTS_SERVICE` and `RecognitionService` (to bind the system speech services), and `PROCESS_TEXT` with `text/plain` (so the text-selection menu can list other apps' Speak and Translate).

**Permissions.** 23 are named in the manifest as `android.permission.*`; two more are other-package permissions.

| Permission | Kind | Why the app needs it |
|---|---|---|
| `INTERNET` | normal | Loopback sockets to Hermes (`127.0.0.1:9119`), the GitHub update check and APK download (`UpdateNotice`, `MainActivity.startUpdate`), the helper-app downloads from F-Droid and GitHub. |
| `POST_NOTIFICATIONS` | runtime (Android 13+) | Every notification. Asked at start by `MainActivity.requestRuntimePermissions`; also fixable from the Setup check (`setupFix` `notifications`). |
| `USE_BIOMETRIC` | normal | Confirm approvals with fingerprint (3.6): `ApprovalLock` shows `BiometricPrompt` on API 28+. Without it the prompt would fail and only the screen lock would be offered. |
| `VIBRATE` | normal | Used by `MainActivity.performScrubVibration` (`vibrateScrub` bridge method) via `VibratorManager` / `Vibrator` (`VibrationAttributes.USAGE_MEDIA` on API 33+, `AudioAttributes.USAGE_MEDIA` on API 26–32) using `VibrationEffect.createOneShot` with perceptual duration and amplitude scaling for the 0–100 Vibration strength setting (chat scrub bar and reasoning slider); the regular `haptic` bridge still uses `performHapticFeedback`. |
| `FOREGROUND_SERVICE` | normal | `HermesService` runs in the foreground (`startForeground`). |
| `FOREGROUND_SERVICE_SPECIAL_USE` | normal (Android 14+) | The service type `specialUse` that `HermesService` declares. |
| `RECEIVE_BOOT_COMPLETED` | normal | `BootReceiver` starts the service after a reboot. |
| `POST_PROMOTED_NOTIFICATIONS` | normal (Android 16) | Lets the status notification be promoted to a Live Update (status-bar chip, the "island" on some phones). Without it the notification is still posted as a normal ongoing one. |
| `REQUEST_DELETE_PACKAGES` | normal | Android's uninstall prompt for the helper apps and this app (`Uninstall.uninstallApp`, `ACTION_DELETE`). |
| `RECORD_AUDIO` | runtime | Dictation and Live mode (`Voice.startListening`). Asked on first use; denial reports `mic-denied` to the page. |
| `READ_CONTACTS` | runtime | Phone data for the agent (3.15 "Phone data for the agent"): the contacts reader. Asked only when the Contacts switch is turned on (`MainActivity.phoneDataTurnOn`, request code `REQ_PHONE_DATA`), never at start-up (`requestRuntimePermissions` does not list it) or by Setup. |
| `READ_CALENDAR` | runtime | Phone data for the agent: the calendar reader. Asked only when the Calendar switch is turned on. |
| `READ_CALL_LOG` | runtime | Phone data for the agent: the call log reader. Asked only when the Call log switch is turned on. |
| `READ_SMS` | runtime | Phone data for the agent: the messages reader (read only; no send or receive permission is declared). Asked only when the Messages (SMS) switch is turned on. |
| `ACCESS_COARSE_LOCATION` | runtime | Phone data for the agent: approximate location only (no fine location is declared). Asked only when the Location (approximate) switch is turned on. |
| `READ_MEDIA_IMAGES` | runtime (Android 13+) | Phone data for the agent: the latest-photos details reader (`PhoneData.permission` picks it on API 33+). `READ_MEDIA_VISUAL_USER_SELECTED` is not declared. |
| `READ_EXTERNAL_STORAGE` | runtime (`maxSdkVersion` 32) | The same photos reader on Android 8 to 12. Not declared for Android 13+. |
| `WAKE_LOCK` | normal | `HermesService.updateWake` holds a partial wake lock (`hermes:working`) only while Hermux works, an approval waits, or a cron job is due. |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | normal | The Setup check's "let it run in the background" prompt (`setupFix` `battery-app`). |
| `USE_EXACT_ALARM` | normal (Android 13+) | The exact alarm that wakes the phone for a due cron job (`scheduleWake` uses `setExactAndAllowWhileIdle` when `canScheduleExactAlarms()` is true, otherwise `setAndAllowWhileIdle`). |
| `REQUEST_INSTALL_PACKAGES` | special app access | Hands the downloaded release APK and the helper apps to the system installer (`PackageInstaller` sessions). The user confirms each install; `setupFix` `install-permission` opens the "install unknown apps" page for this app. |
| `WRITE_SECURE_SETTINGS` | development, never asked for | Only granted by the installer (adb, or Shizuku's shell `pm grant`). Lets `ShizukuKeeper` turn Wireless debugging (`adb_wifi_enabled`) on and off. |
| `ACCESS_NETWORK_STATE` | normal | `ShizukuKeeper`: is the phone on Wi-Fi, and one `NetworkCallback` while waiting for Wi-Fi. |
| `INTERACT_ACROSS_USERS_FULL` | not requested | Appears only as the `android:permission` of `ShizukuProvider`. It is a permission no ordinary app holds, which keeps other apps from calling the provider. |

Other-package permissions:

- `com.termux.permission.RUN_COMMAND`: starts commands in Termux (`startHermesNow`, the key share, the probe, `Uninstall.run`, the Shizuku keeper). Termux must also have `allow-external-apps=true`. Asked at start together with `POST_NOTIFICATIONS` (`MainActivity.requestRuntimePermissions`, once per install when missing, and only for `RUN_COMMAND` once `termuxSupportsRunCommand` sees that the installed Termux actually defines `com.termux.permission.RUN_COMMAND` and exports `com.termux.app.RunCommandService`; Google Play Termux omits both).
- `moe.shizuku.manager.permission.API_V23`: only listed, never asked for. Shizuku's server calls the providers of apps that list it, which is how `ShizukuProvider` learns Shizuku is running.

**Version checks.** Every call above API 26 is behind a `Build.VERSION.SDK_INT` check; `tools/api-check.sh` (7.2) proves it in CI. Checked on an Android 8.0 emulator: the app starts and its service runs. The page itself needs a WebView that runs ES2022 (`web/vite.config.ts` target): an old, never-updated Android System WebView (for example Chrome 58 on a stock Android 8 image) can't run it, and `web/index.html` then shows "Hermux can't start" with the WebView version and asks to update Android System WebView or Chrome (only when the app hasn't started after 8 s and the WebView is older than Chrome 100; `main.tsx` sets `window.__hmRan` once it has).

**Android versions of the diagnostic log:** why earlier runs ended (`getHistoricalProcessExitReasons`) needs Android 11 (API 30); on older Android the log has everything else. Listed in the "Android versions" table (`docs/android-versions.md`).
