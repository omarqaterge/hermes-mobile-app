package com.omarqaterge.hermesmobile;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Native shell for the Hermes phone UI. The UI itself is a single self-contained HTML file
 * in assets/www (loaded from file://, which the Hermes gateway accepts as a non-web origin).
 * This class only provides what a web page cannot do on its own: read the dashboard session
 * token (no CORS), start Hermes in Termux, notifications, file picking, haptics.
 */
public class MainActivity extends Activity {
    static final String BASE_URL = "http://127.0.0.1:9119";
    static final int REQ_FILES = 41;
    static final int REQ_CAMERA = 42;
    static final int REQ_DEVTOOLS = 43;
    static final int REQ_STT_FILES = 44; // Settings → Voice → Speech recognition → files on the phone
    static final int REQ_BACKUP_SAVE = 45; // API 26-28 SAF picker for Settings → Backup & restore
    static final int REQ_DOWNLOAD_SAVE = 49; // API 26-28 SAF picker for saving text/markdown downloads
    static final long MAX_BACKUP_BYTES = 50L * 1024 * 1024;
    static final long MAX_DOWNLOAD_BYTES = 10L * 1024 * 1024;
    static final String BACKUP_EXPORT_PATH = "/api/plugins/hermes-mobile/backup/export";

    private static final class PendingBackup {
        final int id;
        final java.io.File tempFile;
        final String filename;
        final long sizeBytes;
        PendingBackup(int id, java.io.File tempFile, String filename, long sizeBytes) {
            this.id = id;
            this.tempFile = tempFile;
            this.filename = filename;
            this.sizeBytes = sizeBytes;
        }
    }
    private final Object backupLock = new Object();
    private PendingBackup pendingBackup = null;

    private static final class PendingDownload {
        final int id;
        final java.io.File tempFile;
        final String filename;
        final String mime;
        final long sizeBytes;
        PendingDownload(int id, java.io.File tempFile, String filename, String mime, long sizeBytes) {
            this.id = id;
            this.tempFile = tempFile;
            this.filename = filename;
            this.mime = mime;
            this.sizeBytes = sizeBytes;
        }
    }
    private final Object downloadLock = new Object();
    private PendingDownload pendingDownload = null;

    WebView web;
    ValueCallback<Uri[]> fileCallback;
    java.io.File cameraFile;
    volatile boolean foreground = false;
    /** Read by HermesService: skip reply/approval alerts while the chat is on screen. */
    static volatile boolean visible = false;
    long lastStartRequest = 0;
    String pendingSession = null;
    String pendingDraft = null;
    /** The working chip was tapped while Hermes used an app for that chat: open its live viewer too. */
    static final String EXTRA_BG_VIEW = "bgView";
    boolean pendingBgView = false;
    /** The live activity, so HermesService can hand it answers typed into notifications. */
    static volatile MainActivity current;
    /** "Share to Hermes": files another app shared, read on demand by the page (Bridge.sharedItem). */
    final java.util.List<Uri> sharedUris = new java.util.ArrayList<>();
    String pendingShareText = null;
    boolean shareWaiting = false;
    boolean pageReady = false;
    /** Latest system fontScale (updated in onCreate and onConfigurationChanged); read on the JavaBridge thread. */
    volatile float currentFontScale = 1f;
    FrameLayout root;
    final Handler handler = new Handler(Looper.getMainLooper());
    static final long RENDER_GONE_WINDOW_MS = 60_000;
    static final int RENDER_GONE_MAX = 3;
    static long renderGoneAt = 0;
    static int renderGoneCount = 0;
    private long visualStateSeq = 0;
    private boolean needsResumePaint = false;

    @Override
    protected void onCreate(Bundle state) {
        // Start-up timing (logcat tag hmboot; the page's own marks are in Settings → About → Last start-up).
        bootT0 = 0; // each launch counts from its own create
        bootLog("create");
        super.onCreate(state);
        currentFontScale = getResources().getConfiguration().fontScale;
        IntentGate.strip(this, getIntent()); // before any extra is read: only this app's own intents may carry session, draft…
        // Last theme background the page chose (OLED black or default), so launch doesn't flash.
        int bg = getSharedPreferences("hm", MODE_PRIVATE).getInt("bg", Color.parseColor("#0E1115"));
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(bg);

        root = new FrameLayout(this);
        root.setBackgroundColor(bg);
        root.setFilterTouchesWhenObscured(true); // drop obscured touches (tapjacking protection for approvals and phone-data switches)
        if (devtoolsBuild()) WebView.setWebContentsDebuggingEnabled(true); // test builds only (HM_DEVTOOLS=1)
        web = new WebView(this) {
            @Override
            protected void onWindowVisibilityChanged(int visibility) {
                super.onWindowVisibilityChanged(visibility);
                if (visibility != View.VISIBLE) {
                    needsResumePaint = true;
                } else if (visible && needsResumePaint) {
                    nudgeWebViewPaint(true);
                }
            }
        };
        web.setBackgroundColor(bg);
        web.setFilterTouchesWhenObscured(true);
        // Keep the renderer at the app's priority while hidden, so it is still alive when a notification
        // answer needs the page (see wakePage).
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        setBarIcons(bg); // needs the window's decor view, so only after setContentView

        // Edge-to-edge (enforced from targetSdk 35): pad for system bars and the keyboard.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT < 30) { // WindowInsets.Type and Insets fields are API 29/30
                int l = insets.getSystemWindowInsetLeft(), t = insets.getSystemWindowInsetTop(),
                        r = insets.getSystemWindowInsetRight(), b = insets.getSystemWindowInsetBottom();
                if (v.getPaddingLeft() != l || v.getPaddingTop() != t || v.getPaddingRight() != r || v.getPaddingBottom() != b) {
                    v.setPadding(l, t, r, b);
                }
                return insets.consumeSystemWindowInsets();
            }
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            int l = bars.left, t = bars.top, r = bars.right, b = Math.max(bars.bottom, ime.bottom);
            if (v.getPaddingLeft() != l || v.getPaddingTop() != t || v.getPaddingRight() != r || v.getPaddingBottom() != b) {
                v.setPadding(l, t, r, b);
            }
            return WindowInsets.CONSUMED;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true); // the app page itself is file:///android_asset
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.addJavascriptInterface(new Bridge(), "HermesAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                bootLog("page-started");
                newBridgeKey();
                lastPushedBgJson = null;
                resetBgFrameCache();
                PhoneDataGrants.fullAccess("", false); // no Full access pass outlives the page that set it; resume re-applies them
                RemoteGuard.reset(); // fail closed: remote loads stay refused until this page reports the active chat
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                bootLog("page-finished");
                pageReady = true;
                openPendingSession();
                deliverShare();
                if (overLock) web.evaluateJavascript("window.hermesLockView && window.hermesLockView(true)", null);
                deliverShortcut();
                pushLocalAlert(); // the current state, none included: an alert already on when this page loaded shows
            }

            /** The page's renderer died (out of memory, or a crash). Without this, Android ends the whole app with it,
             *  the service and its notifications too. This WebView can't be used again: a new activity makes a new one. */
            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                HermuxApp.log(MainActivity.this).event("webview", "render_gone",
                        "crashed", String.valueOf(detail.didCrash()), "priority", String.valueOf(detail.rendererPriorityAtExit()));
                if (web == view) web = null;
                root.removeView(view);
                view.destroy();
                long now = android.os.SystemClock.elapsedRealtime();
                renderGoneCount = now - renderGoneAt < RENDER_GONE_WINDOW_MS ? renderGoneCount + 1 : 1;
                renderGoneAt = now;
                // A page that kills its renderer every time must not restart for ever: back to the launcher, service still on.
                if (renderGoneCount > RENDER_GONE_MAX) finishAndRemoveTask();
                else {
                    // What opened this activity was delivered already: the new page must not jump to that chat or apply its draft again.
                    getIntent().removeExtra("session");
                    getIntent().removeExtra("draft");
                    recreate();
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, android.webkit.WebResourceError err) {
                if (req == null || err == null) return;
                String target = localWebTarget(req.getUrl());
                if (target != null) {
                    HermuxApp.log(MainActivity.this).event("webview", "load_error",
                            "target", target, "code", String.valueOf(err.getErrorCode()),
                            "main", String.valueOf(req.isForMainFrame()));
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse resp) {
                if (req == null || resp == null) return;
                int status = resp.getStatusCode();
                if (status != 401 && status != 403 && status < 500) return;
                String target = localWebTarget(req.getUrl());
                if (target != null) {
                    HermuxApp.log(MainActivity.this).event("webview", "http_error",
                            "target", target, "status", String.valueOf(status));
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost();
                if (ASSET_HOST.equalsIgnoreCase(host) && "https".equals(u.getScheme())) return lazyAsset(u);
                if (EMBED_HOST.equals(host)) return embedPage(u);
                if (!MEDIA_HOST.equals(host)) return RemoteGuard.isBlocked() && RemoteGuard.blocks(u.toString()) ? remoteRefused() : null;
                return media(u, req.getRequestHeaders());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                // Canvas pages and video players run in sandboxed frames: their navigations never leave the app.
                if (!req.isForMainFrame()) return true;
                Uri u = req.getUrl();
                // The app's own page only: any other file would load as a main frame of its own, with a new bridge key.
                if ("file".equals(u.getScheme())) return !ownPage(u);
                // Synthetic internal hosts never navigate the top-level frame or launch an external browser.
                if (ASSET_HOST.equalsIgnoreCase(u.getHost()) || MEDIA_HOST.equalsIgnoreCase(u.getHost()) || EMBED_HOST.equalsIgnoreCase(u.getHost())) return true;
                // A chat that has read phone data: a bare link the page didn't wrap must not leave the app (the address dialog's confirmed path is openExternal).
                // The same for mailto:, tel:, sms:, geo:, market: and intent: (mailto:x?body=<rows> opens a filled-in email): only the address dialog's confirmed open may.
                if (RemoteGuard.isBlocked() && RemoteGuard.refusesNavigation(u.toString())) return true;
                if (safeLink(u)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    } catch (Exception ignored) {
                    }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                if (params.isCaptureEnabled() && takePhoto()) return true;
                try {
                    Intent i = params.createIntent();
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)
                        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    startActivityForResult(i, REQ_FILES);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }

            /** A video player's fullscreen button (or the page's own request). */
            @Override
            public void onShowCustomView(View view, CustomViewCallback cb) {
                if (fullView != null) {
                    cb.onCustomViewHidden();
                    return;
                }
                enterFullscreen(view, cb);
            }

            @Override
            public void onHideCustomView() {
                leaveFullscreen();
            }
        });

        current = this;
        startUpdateFromIntent(getIntent());
        if (getIntent().getBooleanExtra("clearDone", false)) { getIntent().removeExtra("clearDone"); HermesService.clearDoneChip(); }
        pendingSession = getIntent().getStringExtra("session");
        pendingDraft = getIntent().getStringExtra("draft");
        pendingBgView = takeBgView(getIntent());
        takeShare(getIntent());
        pendingShortcut = shortcutOf(getIntent());
        applyLockScreen(getIntent());
        startTokenPrefetch(); // overlap dashboard hello/token handshake with WebView HTML parse
        bootLog("load-url");
        web.loadUrl(PAGE);
        // Defer non-critical startup IPCs and housekeeping past the first frame / loadUrl dispatch.
        handler.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (!HermesService.running) HermesService.start(MainActivity.this);
            requestRuntimePermissions();
            startHermes(); // no-op if already running; the supervisor script is idempotent
            HermesService.createChannels(MainActivity.this);
            if (!devtoolsBuild()) DevTools.recheck(MainActivity.this);
            HTTP_POOL.execute(() -> PicturesFolder.moveOld(getApplicationContext()));
        });
    }

    private static long bootT0 = 0;

    /** One start-up stage to logcat (`adb logcat -s hmboot`): ms since this process's first mark, plus uptime. */
    static void bootLog(String stage) {
        long now = android.os.SystemClock.uptimeMillis();
        if (bootT0 == 0) bootT0 = now;
        android.util.Log.i("hmboot", stage + " +" + (now - bootT0) + "ms (uptime " + now + ")");
    }

    static final String PERM_RUN_COMMAND = "com.termux.permission.RUN_COMMAND";
    static final int REQ_RUNTIME_START = 7;
    /** User-triggered permission ask from Setup (Allow button): falls back to Settings if Android shows no dialog. */
    static final int REQ_RUNTIME_SETUP = 48;
    /** Below this duration (ms), a denied requestPermissions() with no rationale before/after means Android showed no dialog. */
    static final long SILENT_PERM_DENY_MS = 350L;
    private long setupPermAt;
    private boolean setupPermAskedNotif;
    private boolean setupPermAskedRun;
    private boolean setupPermRationaleNotif;
    private boolean setupPermRationaleRun;

    private boolean permAsked(String key) {
        return getSharedPreferences("hm", MODE_PRIVATE).getBoolean(key, false);
    }

    private void markPermAsked(String key) {
        getSharedPreferences("hm", MODE_PRIVATE).edit().putBoolean(key, true).apply();
    }

    /** True when a user-triggered permission ask was denied without Android showing a usable dialog (either permanently
     *  denied on an earlier ask, or denied immediately by Android/OEM without showing a prompt). */
    static boolean shouldOpenSettingsAfterDeny(
            boolean granted, boolean askedBefore, boolean rationaleBefore, boolean rationaleAfter, long elapsedMs) {
        if (granted) return false;
        if (rationaleBefore || rationaleAfter) return false;
        return askedBefore || elapsedMs < SILENT_PERM_DENY_MS;
    }

    void requestRuntimePermissions() {
        java.util.ArrayList<String> want = new java.util.ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !permAsked("perm_asked_notif"))
            want.add(Manifest.permission.POST_NOTIFICATIONS);
        if (termuxSupportsRunCommand()
                && checkSelfPermission(PERM_RUN_COMMAND) != PackageManager.PERMISSION_GRANTED
                && !permAsked("perm_asked_run"))
            want.add(PERM_RUN_COMMAND);
        if (!want.isEmpty()) requestPermissions(want.toArray(new String[0]), REQ_RUNTIME_START);
    }

    /** User tapped Allow in Setup: ask Android for missing runtime permissions, and if Android shows no dialog (denied
     *  before with "don't ask again", or the phone suppresses prompts for a third-party permission) open the matching
     *  system settings page instead of silently doing nothing. */
    void requestSetupPermissions() {
        java.util.ArrayList<String> want = new java.util.ArrayList<>();
        boolean wantNotif = Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
        boolean wantRun = termuxSupportsRunCommand()
                && checkSelfPermission(PERM_RUN_COMMAND) != PackageManager.PERMISSION_GRANTED;
        if (wantNotif) want.add(Manifest.permission.POST_NOTIFICATIONS);
        if (wantRun) want.add(PERM_RUN_COMMAND);
        if (want.isEmpty()) {
            setupChanged();
            return;
        }
        setupPermAt = android.os.SystemClock.elapsedRealtime();
        setupPermAskedNotif = permAsked("perm_asked_notif");
        setupPermAskedRun = permAsked("perm_asked_run");
        setupPermRationaleNotif = wantNotif && Build.VERSION.SDK_INT >= 33
                && shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        setupPermRationaleRun = wantRun && shouldShowRequestPermissionRationale(PERM_RUN_COMMAND);
        requestPermissions(want.toArray(new String[0]), REQ_RUNTIME_SETUP);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == Voice.REQ_MIC) {
            voice.onPermission(results);
            return;
        }
        if (code == REQ_PHONE_DATA) {
            phoneDataPermissionResult(results);
            return;
        }
        if (code == REQ_NOTIFY) { // Settings → Notifications asked: the page reads the state again
            if (web != null) web.evaluateJavascript("window.hermesNotifyChanged && window.hermesNotifyChanged()", null);
            return;
        }
        if (code == REQ_RUNTIME_START || code == REQ_RUNTIME_SETUP) {
            long elapsed = android.os.SystemClock.elapsedRealtime() - setupPermAt;
            boolean runSilent = false;
            boolean notifSilent = false;
            if (perms != null && results != null && perms.length > 0) {
                for (int i = 0; i < perms.length && i < results.length; i++) {
                    boolean granted = results[i] == PackageManager.PERMISSION_GRANTED;
                    if (PERM_RUN_COMMAND.equals(perms[i])) {
                        markPermAsked("perm_asked_run");
                        if (code == REQ_RUNTIME_SETUP) {
                            boolean after = shouldShowRequestPermissionRationale(PERM_RUN_COMMAND);
                            runSilent = shouldOpenSettingsAfterDeny(granted, setupPermAskedRun, setupPermRationaleRun, after, elapsed);
                        }
                    } else if (Build.VERSION.SDK_INT >= 33 && Manifest.permission.POST_NOTIFICATIONS.equals(perms[i])) {
                        markPermAsked("perm_asked_notif");
                        if (code == REQ_RUNTIME_SETUP) {
                            boolean after = shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
                            notifSilent = shouldOpenSettingsAfterDeny(granted, setupPermAskedNotif, setupPermRationaleNotif, after, elapsed);
                        }
                    }
                }
            }
            startHermes();
            setupChanged();
            if (runSilent) setupFix("app-settings");
            else if (notifSilent) setupFix("notifications");
            return;
        }
        startHermes();
        setupChanged();
    }

    /** Request code of Settings → Notifications' "Turn on notifications" (Android 13+ only). */
    static final int REQ_NOTIFY = 47;

    /** Android shows this app's notifications at all: the permission (Android 13+) and the app-wide switch. */
    boolean notificationsAllowed() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager nm = getSystemService(NotificationManager.class);
        return nm == null || nm.areNotificationsEnabled();
    }

    /** Android will still show its own permission dialog (13+, refused once, not "don't ask again"); otherwise only the
     *  system page can turn notifications on. */
    boolean notificationsCanAsk() {
        return Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
    }

    // ---- Settings → Phone data for the agent: turning a switch on (the bridge's phoneDataSet) ----
    /** Request code of the one Android permission a phone-data switch asks for; answered before startHermes() in onRequestPermissionsResult. */
    static final int REQ_PHONE_DATA = 46;
    /** One phone-data change in flight at a time (main thread): its page id and the kind waiting for Android's permission dialog. */
    private boolean phoneDataBusy;
    private int phoneDataId;
    private String phoneDataKind;
    /** Bumped by every off (and by onDestroy): a turn-on that started earlier then stores nothing and answers cancel, so an off always wins. */
    private int phoneDataGen;
    /** The {@link #phoneDataGen} the in-flight turn-on started under, and whether its permission was asked before (for "won't ask again"). */
    private int phoneDataMyGen;
    private boolean phoneDataAskedBefore;

    private void phoneDataReply(int id, String result) {
        phoneDataBusy = false;
        phoneDataKind = null;
        if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'" + result + "')", null);
    }

    /** Turning on: the screen lock first (always, here in the shell), then the kind's Android permission unless held. */
    private void phoneDataTurnOn(int id, String kind) {
        if (phoneDataBusy) {
            if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
            return;
        }
        if (!ApprovalLock.secure(this)) {
            if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'nolock')", null);
            return;
        }
        if (!foreground || isFinishing()) { // a prompt needs the app on screen
            if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
            return;
        }
        phoneDataBusy = true;
        phoneDataId = id;
        final int g = phoneDataGen;
        phoneDataMyGen = g;
        // the wording is built here from the kind, never from the page
        String what = "master".equals(kind) ? "Let the agent read phone data" : "Let the agent read phone data: " + kind;
        ApprovalLock.askAlways(this, what, r -> {
            if (g != phoneDataGen) {
                phoneDataReply(id, "cancel"); // switched off meanwhile: the off wins
            } else if (!"ok".equals(r)) {
                phoneDataReply(id, "nolock".equals(r) ? "nolock" : "cancel");
            } else if ("master".equals(kind)) {
                PhoneData.setSwitch(this, kind, true);
                phoneDataReply(id, "ok");
            } else if (PhoneData.permitted(this, kind)) {
                PhoneData.setSwitch(this, kind, true);
                phoneDataReply(id, "ok");
            } else if (isFinishing() || isDestroyed()) {
                phoneDataReply(id, "cancel");
            } else {
                phoneDataKind = kind;
                phoneDataAskedBefore = PhoneData.asked(this, kind);
                requestPermissions(new String[]{PhoneData.permission(kind)}, REQ_PHONE_DATA);
            }
        });
    }

    /** Android's answer for the phone-data permission: store the switch only if the permission is now really held. */
    private void phoneDataPermissionResult(int[] results) {
        String kind = phoneDataKind;
        if (kind == null || !phoneDataBusy) return;
        if (phoneDataMyGen != phoneDataGen || results == null || results.length == 0) {
            phoneDataReply(phoneDataId, "cancel"); // switched off meanwhile, or the dialog was dismissed
        } else if (PhoneData.permitted(this, kind)) {
            PhoneData.markAsked(this, kind);
            PhoneData.setSwitch(this, kind, true);
            phoneDataReply(phoneDataId, "ok");
        } else {
            PhoneData.markAsked(this, kind);
            // blocked only when refused with no rationale AND the dialog had been shown before; otherwise a plain denial
            boolean never = !shouldShowRequestPermissionRationale(PhoneData.permission(kind)) && phoneDataAskedBefore;
            phoneDataReply(phoneDataId, never ? "blocked" : "denied");
        }
    }

    /** Ask Termux to run ~/bin/hermes-services (sshd + dashboard + memory sync; idempotent). Automatic starts (launch,
     *  permission answer, the page's reconnects) wait until Termux has accepted a command once: on a fresh phone before
     *  the installer, Termux refuses each one with an error notification. None either while the installer runs. */
    void startHermes() {
        if (!termuxOk(this) || HermesService.setup(this).installing()) return;
        startHermesNow();
    }

    void startHermesNow() {
        if (Uninstall.started(this)) return; // Settings → Uninstall Hermux removed (or is removing) it
        long now = System.currentTimeMillis();
        if (now - lastStartRequest < 8000) return;
        lastStartRequest = now;
        if (checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) {
            HermesService.noteStartFailed(this, "no_permission");
            return;
        }
        try {
            Intent i = new Intent();
            i.setClassName("com.termux", "com.termux.app.RunCommandService");
            i.setAction("com.termux.RUN_COMMAND");
            i.putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/home/bin/hermes-services");
            i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
            i.putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0");
            startForegroundService(i);
            startError = "";
        } catch (Exception e) {
            // Termux missing or allow-external-apps disabled: the UI shows "Hermes is offline".
            startError = String.valueOf(e.getMessage());
            HermuxApp.log(this).event("service", "start_failed", "error", e.getClass().getSimpleName());
        }
    }

    /** Why the last startHermes failed ("" = the intent went through), for the setup check. */
    volatile String startError = "";

    static final String SHIZUKU = "moe.shizuku.privileged.api";

    boolean installed(String pkg) {
        try {
            getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** True when the installed Termux defines RUN_COMMAND and exports RunCommandService.
     *  Google Play Termux omits both, so Android can never show a prompt for the permission. */
    boolean termuxSupportsRunCommand() {
        if (!installed("com.termux")) return false;
        try {
            PackageManager pm = getPackageManager();
            android.content.pm.PermissionInfo pi = pm.getPermissionInfo(PERM_RUN_COMMAND, 0);
            if (pi == null || !"com.termux".equals(pi.packageName)) return false;
            Intent i = new Intent("com.termux.RUN_COMMAND").setClassName("com.termux", "com.termux.app.RunCommandService");
            android.content.pm.ResolveInfo ri = pm.resolveService(i, 0);
            return ri != null && ri.serviceInfo != null && ri.serviceInfo.exported;
        } catch (Exception e) {
            return false;
        }
    }

    private static final String MAKER = Build.MANUFACTURER.toLowerCase(java.util.Locale.ROOT);
    private volatile String cachedAutostart, cachedAutostartName, cachedAutostartWhere;
    private volatile long cachedTermuxUpdatedAt = -1;
    private volatile String cachedTermuxSigner = "";
    private volatile String cachedAppVersion;

    private String cachedTermuxSigner(android.content.pm.PackageInfo termuxInfo) {
        if (termuxInfo == null) {
            cachedTermuxUpdatedAt = -1;
            cachedTermuxSigner = "";
            return "";
        }
        long upd = termuxInfo.lastUpdateTime;
        if (upd != cachedTermuxUpdatedAt) {
            cachedTermuxSigner = FDROID_SIGNER.equals(signer("com.termux")) ? "fdroid" : "other";
            cachedTermuxUpdatedAt = upd;
        }
        return cachedTermuxSigner;
    }

    /** What the setup check needs to know that only Android can tell. */
    String setupState() {
        android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        org.json.JSONObject o = new org.json.JSONObject();
        try {
            android.content.pm.PackageInfo termuxInfo = null;
            try { termuxInfo = getPackageManager().getPackageInfo("com.termux", 0); } catch (Exception ignored) { }
            boolean termuxInstalled = termuxInfo != null;
            boolean shizukuInstalled = installed(SHIZUKU);
            o.put("termux", termuxInstalled);
            o.put("runCommand", checkSelfPermission("com.termux.permission.RUN_COMMAND") == PackageManager.PERMISSION_GRANTED);
            o.put("notifications", Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
            o.put("batteryApp", pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()));
            o.put("batteryTermux", pm != null && pm.isIgnoringBatteryOptimizations("com.termux"));
            // Shizuku is exempt from battery limits (Android may otherwise stop its server in the background)
            o.put("batteryShizuku", pm != null && shizukuInstalled && pm.isIgnoringBatteryOptimizations(SHIZUKU));
            o.put("sdk", Build.VERSION.SDK_INT); // Wireless debugging (Shizuku start on the phone itself) needs 30
            o.put("termuxApi", installed("com.termux.api"));
            o.put("shizuku", shizukuInstalled);
            o.put("shizukuRunning", ShizukuProvider.running()); // the binder Shizuku's server sent to ShizukuProvider is alive
            // "Shizuku starts by itself": Android 11+, WRITE_SECURE_SETTINGS granted, Termux's adb paired, the keeper's last outcome
            o.put("shizukuAuto", ShizukuKeeper.state(this));
            o.put("maker", MAKER);
            // The Autostart step: "" = this phone has no such switch (step hidden); list/app/settings = the kind of page
            // the button opens; "info" = a maker with the switch but none of its pages opens (App info fallback).
            if (cachedAutostart == null) {
                Autostart.Vendor av = Autostart.vendor(Build.MANUFACTURER, Build.BRAND);
                Autostart.Page ap = av == null ? null : autostartPage(av);
                cachedAutostartName = av == null ? "" : av.name;
                cachedAutostartWhere = av == null ? "" : av.where;
                cachedAutostart = av == null ? "" : ap == null ? "info" : ap.kind;
            }
            o.put("autostart", cachedAutostart);
            o.put("autostartName", cachedAutostartName);
            o.put("autostartWhere", cachedAutostartWhere);
            o.put("startError", startError);
            // App-first setup
            o.put("termuxBoot", installed(TERMUX_BOOT));
            o.put("termuxBootStopped", stopped(TERMUX_BOOT));
            o.put("termuxSigner", cachedTermuxSigner(termuxInfo));
            o.put("termuxVersion", termuxInfo != null && termuxInfo.versionName != null ? termuxInfo.versionName : "");
            o.put("termuxRunCommand", termuxSupportsRunCommand());
            o.put("canInstall", getPackageManager().canRequestPackageInstalls());
            o.put("installing", helperInFlight()); // a helper app download/prompt in flight
            o.put("devOptions", android.provider.Settings.Global.getInt(getContentResolver(), android.provider.Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1);
            o.put("wirelessDebugging", android.provider.Settings.Global.getInt(getContentResolver(), "adb_wifi_enabled", 0) == 1);
            o.put("probe", true);
            // Setup row "Phone scripts out of date": the switch had to close the window by its 14-day cap (LocalKey.scriptsOld).
            boolean scriptsOld = HermesService.keys(this).scriptsOld();
            o.put("phoneScriptsOld", scriptsOld);
            // What its button can do for this plugin: update, replace a hand-changed one, or nothing (LocalKey.scriptsFix).
            o.put("phoneScriptsFix", LocalKey.scriptsFix(getSharedPreferences("hermes", MODE_PRIVATE).getString("plugin_state", "")));
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    static final String TERMUX_BOOT = "com.termux.boot";

    /** Installed but never opened (Android keeps such an app from getting BOOT_COMPLETED). */
    boolean stopped(String pkg) {
        try {
            return (getPackageManager().getApplicationInfo(pkg, 0).flags & android.content.pm.ApplicationInfo.FLAG_STOPPED) != 0;
        } catch (Exception e) {
            return false;
        }
    }

    String versionName(String pkg) {
        try {
            String v = getPackageManager().getPackageInfo(pkg, 0).versionName;
            return v == null ? "" : v;
        } catch (Exception e) {
            return "";
        }
    }

    /** SHA-256 of an installed app's signing certificate (hex), "" if unknown. */
    String signer(String pkg) {
        try {
            if (Build.VERSION.SDK_INT >= 28) {
                android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                return certSha(pi.signingInfo.getApkContentsSigners());
            }
            return certSha(getPackageManager().getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures);
        } catch (Exception e) {
            return "";
        }
    }

    static String certSha(android.content.pm.Signature[] sigs) throws Exception {
        if (sigs == null || sigs.length != 1) return ""; // one signer expected for all four apps
        byte[] d = java.security.MessageDigest.getInstance("SHA-256").digest(sigs[0].toByteArray());
        StringBuilder b = new StringBuilder();
        for (byte x : d) b.append(String.format("%02x", x));
        return b.toString();
    }

    // ── app-first setup: Termux accepts commands? (gates every automatic RUN_COMMAND) ──

    /** True once Termux has run one of our commands (a probe, the dashboard answering, installer DONE). A fresh install
     *  starts false; an update from a build that predates this flag starts true (that phone was set up already). */
    static boolean termuxOk(Context c) {
        android.content.SharedPreferences p = c.getSharedPreferences("hermes", MODE_PRIVATE);
        if (!p.contains("termux_ok")) {
            boolean updated = false;
            try {
                android.content.pm.PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
                updated = pi.firstInstallTime != pi.lastUpdateTime;
            } catch (Exception ignored) {
            }
            p.edit().putBoolean("termux_ok", updated).apply();
            return updated;
        }
        return p.getBoolean("termux_ok", false);
    }

    static void setTermuxOk(Context c) {
        android.content.SharedPreferences p = c.getSharedPreferences("hermes", MODE_PRIVATE);
        if (p.getBoolean("termux_ok", false)) return;
        p.edit().putBoolean("termux_ok", true).apply();
        HermesService.shareKeyAgain(); // the one try at service start was refused (or skipped) on an app-first install
    }

    // ── app-first setup: the probe (what is installed in Termux) ──
    static final String PROBE_ACTION = "com.omarqaterge.hermesmobile.PROBE_RESULT";
    /** Fixed: nothing from the page reaches it. installed = the marker bootstrap writes at DONE. */
    static final String PROBE_SCRIPT = "test -x ~/bin/hermes-services && echo services=yes; test -f ~/.hermes-mobile/installed && echo installed=yes; "
            + "curl -s -m 2 -o /dev/null -w 'dash=%{http_code}' http://127.0.0.1:9119/ 2>/dev/null; true";
    boolean probeReceiverOn = false;
    /** This instance's probe receiver, unregistered in onDestroy (a recreated activity registers its own). */
    android.content.BroadcastReceiver probeReceiver;
    /** The nonce the current probe's result must carry (PluginSync.NONCE_EXTRA), taken once. */
    final LocalAuth.Awaited probeAwaited = new LocalAuth.Awaited();
    long probeSentAt = 0;

    void probeAnswer(String json) {
        String js = "window.hermesTermuxProbe && window.hermesTermuxProbe(" + JSONObject.quote(json) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    /** RUN_COMMAND with a result PendingIntent: Termux answers in ~30-200 ms. At most one in flight (10 s).
     *  Not sent until Termux has accepted a command once (termuxOk: installer DONE, the dashboard answering, an earlier
     *  probe): before the installer has set allow-external-apps, Termux refuses it with an error notification
     *  ("RunCommandService requires allow-external-apps") on every return to the app. The answer is then "not-allowed"
     *  without asking, which is what Termux would say. `force` = the user tapped "Already installed? Check". */
    void probeTermux(boolean force) {
        if (!installed("com.termux")) { probeAnswer("{\"result\":\"error\"}"); return; }
        if (checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) { probeAnswer("{\"result\":\"denied\"}"); return; }
        if (!force && !termuxOk(this)) { probeAnswer("{\"result\":\"not-allowed\",\"asked\":false}"); return; }
        long now = System.currentTimeMillis();
        if (now - probeSentAt < 10_000) return;
        probeSentAt = now;
        // As PluginSync: below API 33 the receiver can't be registered as not exported, so a result counts only with
        // this probe's nonce, which travels inside the PendingIntent only Termux holds.
        final String nonce = probeAwaited.arm();
        if (!probeReceiverOn) {
            android.content.BroadcastReceiver rx = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent in) {
                    String got;
                    try {
                        got = in.getStringExtra(PluginSync.NONCE_EXTRA);
                    } catch (RuntimeException e) {
                        return;
                    }
                    if (!probeAwaited.take(got)) return; // not this probe's nonce, or already taken
                    probeSentAt = 0;
                    Bundle b = in.getBundleExtra("result");
                    String out = b == null ? "" : String.valueOf(b.getString("stdout", ""));
                    String errmsg = b == null ? "" : String.valueOf(b.getString("errmsg", ""));
                    int err = b == null ? 1 : b.getInt("err", -1);
                    org.json.JSONObject o = new org.json.JSONObject();
                    try {
                        if (b == null || err > 0 || errmsg.contains("allow-external-apps")) {
                            o.put("result", "not-allowed");
                        } else {
                            o.put("result", "ran");
                            o.put("services", out.contains("services=yes"));
                            o.put("installed", out.contains("installed=yes"));
                            // This run's DONE wrote the marker but its line never arrived (the app was closed then).
                            if (out.contains("installed=yes")) HermesService.setupFinishedByProbe(MainActivity.this);
                            Matcher m = Pattern.compile("dash=(\\d{3})").matcher(out);
                            o.put("dash", m.find() ? Integer.parseInt(m.group(1)) : 0);
                            setTermuxOk(MainActivity.this);
                        }
                    } catch (Exception ignored) {
                    }
                    probeAnswer(o.toString());
                }
            };
            IntentFilter f = new IntentFilter(PROBE_ACTION);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(rx, f, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(rx, f);
            probeReceiver = rx;
            probeReceiverOn = true;
        }
        try {
            PendingIntent pend = PendingIntent.getBroadcast(this, LocalAuth.nextRequestCode(0x47110000),
                    new Intent(PROBE_ACTION).setPackage(getPackageName()).putExtra(PluginSync.NONCE_EXTRA, nonce),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_CANCEL_CURRENT);
            Intent i = new Intent();
            i.setClassName("com.termux", "com.termux.app.RunCommandService");
            i.setAction("com.termux.RUN_COMMAND");
            i.putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash");
            i.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[]{"-c", PROBE_SCRIPT});
            i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
            i.putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", pend);
            startForegroundService(i);
        } catch (SecurityException e) {
            probeSentAt = 0;
            probeAnswer("{\"result\":\"denied\"}");
        } catch (Exception e) {
            probeSentAt = 0;
            probeAnswer("{\"result\":\"error\"}");
        }
    }

    // ── app-first setup: the installer command and its progress ──
    static final String BOOTSTRAP_URL = "https://raw.githubusercontent.com/omarqaterge/hermes-mobile-app/main/phone/bootstrap.sh";

    /** The bootstrap URL. Emulator test builds only (android/build.sh HM_TEST_BOOTSTRAP_URL): a URL on the emulator's
     *  host (10.0.2.2) serving a working tree. Release builds have no such resource. */
    /** True only in a test build made with HM_DEVTOOLS=1 (android/build.sh): the string resource hm_devtools exists and
     *  is "1". Release builds have no such resource, so WebView remote debugging stays off. */
    boolean devtoolsBuild() {
        return DevTools.testBuild(this);
    }

    String bootstrapUrl() {
        try {
            int id = getResources().getIdentifier("hm_test_bootstrap", "string", getPackageName());
            if (id != 0) {
                String u = getString(id);
                if (u.matches("http://10\\.0\\.2\\.2:[0-9]{2,5}/[A-Za-z0-9._/-]+")) return u;
            }
        } catch (Exception ignored) {
        }
        return BOOTSTRAP_URL;
    }

    /** A new one-time token (24 random bytes), registered with the service, and the command on the clipboard. */
    boolean copySetupCommand() {
        byte[] r = new byte[24];
        new java.security.SecureRandom().nextBytes(r);
        StringBuilder t = new StringBuilder();
        for (byte x : r) t.append(String.format("%02x", x));
        HermesService.startSetup(this, t.toString());
        String cmd = "curl -fsSL " + bootstrapUrl() + " -o hm.sh && HM_APP_TOKEN=" + t + " bash hm.sh";
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = ClipData.newPlainText("Hermux installer", cmd);
            if (Build.VERSION.SDK_INT >= 33) {
                android.os.PersistableBundle extras = new android.os.PersistableBundle();
                extras.putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE, true); // no preview of the token
                clip.getDescription().setExtras(extras);
            }
            cm.setPrimaryClip(clip);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    void pushSetupLine(String line) {
        String js = "window.hermesSetupLine && window.hermesSetupLine(" + JSONObject.quote(line) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    // ── app-first setup: the helper apps (fixed sources and signers; the page only names one of four) ──
    static final String FDROID_SIGNER = "228fb2cfe90831c1499ec3ccaf61e96e8e1ce70766b9474672ce427334d41c42";
    static final String SHIZUKU_SIGNER = "268b5590e868fb08bae7e0ac413564cd1ff88f5ccff74af9dbd0dc918e30db30";
    /** Same file as phone/phone-access.sh and tools/setup-phone.sh. */
    static final String SHIZUKU_APK = "https://github.com/RikkaApps/Shizuku/releases/download/v13.6.0/shizuku-v13.6.0.r1086.2650830c-release.apk";
    static final String HELPER_ACTION = "com.omarqaterge.hermesmobile.HELPER_RESULT";
    /** This instance's receivers (unregistered in onDestroy). The in-flight facts below are static: a recreated activity
     *  (renderer crash, system) must still know an install is pending instead of starting a second session. */
    boolean helperReceiverOn;
    android.content.BroadcastReceiver helperReceiver, updateReceiver;
    /** The helper app being installed, from its download until Android's final answer (null = none). Main thread. One
     *  at a time: a second session while the first prompt is open would stack two installers. */
    static volatile String helperWhich;
    static volatile int helperSession = -1;
    /** The nonce the current helper install's results must carry (PluginSync.NONCE_EXTRA, inside the session's
     *  PendingIntent): below API 33 the receiver can't be registered as not exported. Static like the session. */
    static final LocalAuth.Awaited helperAwaited = new LocalAuth.Awaited();
    /** Android's "Install" prompt for helperWhich, kept until the final answer, and whether it was put on screen. Android
     *  10+ refuses to open an activity from an app that isn't on screen ("Background activity launch blocked"): when
     *  the prompt arrives while the user is elsewhere (a full-screen installer still showing the previous app, Home), it
     *  waits here and opens when Hermux comes back (onResume). */
    static Intent helperConfirm;
    static boolean helperPromptShown;

    void helperFinished() {
        helperAwaited.clear();
        helperWhich = null;
        helperSession = -1;
        helperConfirm = null;
        helperPromptShown = false;
        handler.removeCallbacks(helperPromptCheck);
    }

    void showHelperPrompt() {
        if (helperConfirm == null || helperWhich == null) return;
        try {
            startActivity(new Intent(helperConfirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            helperPromptShown = true;
        } catch (Exception e) {
            String w = helperWhich;
            abandonHelperSession();
            helperFinished();
            helperState(w, "error", 0, "Couldn't open Android's installer.");
        }
    }

    void abandonHelperSession() {
        int id = helperSession;
        if (id < 0) return;
        try {
            getPackageManager().getPackageInstaller().abandonSession(id);
        } catch (Exception ignored) { // already finished or gone
        }
    }

    /** Back in the app with the prompt shown earlier and still no answer: the user left it (Home, another app) or it
     *  closed without telling us. The page offers Retry, which opens the same prompt again. Runs once per return. */
    final Runnable helperPromptCheck = () -> {
        if (foreground && helperWhich != null && helperConfirm != null && helperPromptShown)
            helperState(helperWhich, "prompt", 100, "");
    };

    /** onResume: open a prompt that arrived while the app was in the background, or check on one shown earlier. */
    void resumeHelperInstall() {
        handler.removeCallbacks(helperPromptCheck);
        finishIfInstalled();
        if (helperWhich == null) return;
        String lost = helperWhich;
        if (dropLostHelper()) {
            if (!installed(helperPackage(lost))) helperState(lost, "error", 0, "Android didn't finish the install.");
            return;
        }
        if (helperSession >= 0 && helperConfirm == null && !helperDownloading) {
            // committed but no answer at all: if Android dropped the session, nothing is in flight any more
            android.content.pm.PackageInstaller.SessionInfo si = null;
            try {
                si = getPackageManager().getPackageInstaller().getSessionInfo(helperSession);
            } catch (Exception ignored) {
            }
            if (si == null) {
                String w = helperWhich;
                helperFinished();
                if (!installed(helperPackage(w))) helperState(w, "error", 0, "Android didn't finish the install.");
                return;
            }
        }
        if (helperConfirm == null) return;
        if (!helperPromptShown) showHelperPrompt();
        else handler.postDelayed(helperPromptCheck, 4000);
    }

    static volatile boolean helperDownloading;
    /** When the helper's session commit returned (SystemClock.elapsedRealtime); with InstallPhase.promptLost. */
    static volatile long helperCommittedAt;

    /** Committed, but Android's prompt never reached a receiver and no answer came: abandon it and clear the install so
     *  the next tap starts fresh. True when it did. Main thread. */
    boolean dropLostHelper() {
        if (helperWhich == null || helperDownloading || helperSession < 0 || helperConfirm != null) return false;
        if (!InstallPhase.promptLost(InstallPhase.Phase.COMMITTED, android.os.SystemClock.elapsedRealtime() - helperCommittedAt)) return false;
        abandonHelperSession();
        helperFinished();
        return true;
    }
    /** Asked for by the page but not yet started on the main thread: a re-check in between must not call it stopped. */
    static volatile String helperRequested;

    /** The helper app still in flight for the page ('' = none). Its package already installed means Android's answer is
     *  only late (it can arrive after onResume when the app was in the background): that one counts as finished. */
    String helperInFlight() {
        String w = helperWhich;
        if (w != null && !(!helperDownloading && installed(helperPackage(w)))) return w;
        String r = helperRequested;
        return r == null ? "" : r;
    }

    /** helperWhich got installed but its result hasn't arrived (yet): let the next one start. Main thread. */
    void finishIfInstalled() {
        if (helperWhich != null && !helperDownloading && installed(helperPackage(helperWhich))) {
            helperFinished();
        }
    }

    static String helperPackage(String which) {
        switch (which == null ? "" : which) {
            case "termux": return "com.termux";
            case "termux-api": return "com.termux.api";
            case "termux-boot": return TERMUX_BOOT;
            case "shizuku": return SHIZUKU;
            default: return null;
        }
    }

    void helperState(String which, String state, int pct, String msg) {
        String js = "window.hermesSetupInstall && window.hermesSetupInstall(" + JSONObject.quote(which) + "," + JSONObject.quote(state) + "," + pct + ","
                + JSONObject.quote(msg == null ? "" : msg) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    static boolean fdroidHost(String h) {
        return h.equals("f-droid.org") || h.endsWith(".f-droid.org");
    }

    static boolean githubHost(String h) {
        return h.equals("github.com") || h.endsWith(".githubusercontent.com") || h.equals("githubusercontent.com");
    }

    /** F-Droid's suggested version of a package (not the newest: that may be a beta). */
    static long fdroidVersion(String pkg) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("https://f-droid.org/api/v1/packages/" + pkg).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        try {
            if (c.getResponseCode() != 200) throw new Exception("F-Droid didn't answer (HTTP " + c.getResponseCode() + ").");
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    bo.write(buf, 0, n);
                    if (bo.size() > 256 * 1024) throw new Exception("F-Droid's answer is too large.");
                }
            }
            long v = new JSONObject(bo.toString("UTF-8")).optLong("suggestedVersionCode", 0);
            if (v <= 0) throw new Exception("F-Droid has no version of " + pkg + ".");
            return v;
        } finally {
            c.disconnect();
        }
    }

    void installHelper(final String which) {
        final String pkg = helperPackage(which);
        if (pkg == null) return; // not one of the four: ignored
        if (which.equals(helperRequested)) helperRequested = null;
        if (!getPackageManager().canRequestPackageInstalls()) {
            helperState(which, "permission", 0, "Allow Hermux to install apps, then come back.");
            runOnUiThread(() -> setupFix("install-permission"));
            return;
        }
        finishIfInstalled();
        dropLostHelper(); // a lost prompt must not block this tap for ever: fall through to a fresh install
        if (helperWhich != null) {
            // One at a time. The same app again (the page's Retry): open its prompt again instead of a new download.
            if (helperWhich.equals(which) && helperConfirm != null) showHelperPrompt();
            else helperState(helperWhich, helperDownloading ? "downloading" : "installing", 0, "");
            return;
        }
        helperWhich = which;
        helperDownloading = true;
        new Thread(() -> {
            java.io.File apk = null;
            try {
                boolean shizuku = SHIZUKU.equals(pkg);
                Uri src = Uri.parse(shizuku ? SHIZUKU_APK : "https://f-droid.org/repo/" + pkg + "_" + fdroidVersion(pkg) + ".apk");
                java.io.File dir = new java.io.File(getCacheDir(), "helpers");
                dir.mkdirs();
                apk = new java.io.File(dir, pkg + ".apk");
                helperState(which, "downloading", 0, "");
                final java.io.File out = apk;
                download(src, out, shizuku ? MainActivity::githubHost : MainActivity::fdroidHost, pct -> helperState(which, "downloading", pct, ""));
                // The right app from the right signer, or nothing is installed.
                int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
                android.content.pm.PackageInfo got = getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), flags);
                if (got == null || !pkg.equals(got.packageName)) throw new Exception("The download isn't the expected app.");
                String sha = Build.VERSION.SDK_INT >= 28 ? (got.signingInfo == null ? "" : certSha(got.signingInfo.getApkContentsSigners())) : certSha(got.signatures);
                if (!(shizuku ? SHIZUKU_SIGNER : FDROID_SIGNER).equals(sha)) throw new Exception("The download isn't signed by its maker.");
                helperState(which, "installing", 100, "");
                commitHelper(which, pkg, apk);
                helperCommittedAt = android.os.SystemClock.elapsedRealtime();
                helperDownloading = false;
            } catch (Throwable e) { // an Error too (out of memory, a missing class): the install must not stay "downloading"
                final String msg = e instanceof Error || e.getMessage() == null ? "Install failed." : e.getMessage();
                runOnUiThread(() -> {
                    if (which.equals(helperWhich)) {
                        abandonHelperSession();
                        helperFinished();
                    }
                    helperDownloading = false;
                    helperState(which, "error", 0, msg);
                });
            } finally {
                if (apk != null) apk.delete();
            }
        }, "hm-helper").start();
    }

    /** The instance whose receiver should be registered: this one, or the live one when this one is destroyed (the
     *  download thread of an old instance commits after a recreate; a receiver on a destroyed instance is never
     *  unregistered again). Null = none alive: the prompt may be lost, which the lost-prompt wait then frees. */
    MainActivity liveInstance() {
        if (!isDestroyed()) return this;
        MainActivity c = current;
        return c != null && !c.isDestroyed() ? c : null;
    }

    /** True when an install result carries the nonce of the session that is awaited (its PendingIntent holds it, and
     *  only Android's installer holds that). Extras that can't be read count as no nonce. */
    static boolean installResult(LocalAuth.Awaited awaited, Intent in) {
        try {
            return in != null && awaited.matches(in.getStringExtra(PluginSync.NONCE_EXTRA));
        } catch (RuntimeException e) {
            return false;
        }
    }

    void registerHelperReceiver() {
        MainActivity t = liveInstance();
        if (t != null) t.registerHelperReceiverHere();
    }

    void registerHelperReceiverHere() {
        if (!helperReceiverOn) {
            android.content.BroadcastReceiver rx = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent in) {
                    if (!installResult(helperAwaited, in)) return; // not this install's session
                    String w = in.getStringExtra("which");
                    if (helperPackage(w) == null) return;
                    int st = in.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -1);
                    if (st == android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
                        Intent confirm = in.getParcelableExtra(Intent.EXTRA_INTENT);
                        if (confirm == null || !w.equals(helperWhich)) return;
                        helperConfirm = confirm;
                        helperPromptShown = false;
                        // Only from the screen: Android blocks it from the background, and onResume opens it then.
                        if (foreground) showHelperPrompt();
                    } else if (st == android.content.pm.PackageInstaller.STATUS_SUCCESS) {
                        if (w.equals(helperWhich)) helperFinished();
                        helperState(w, "done", 100, "");
                    } else {
                        if (w.equals(helperWhich)) helperFinished();
                        String m = in.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE);
                        helperState(w, "error", 0, st == android.content.pm.PackageInstaller.STATUS_FAILURE_ABORTED ? "Cancelled." : (m == null ? "Install failed." : m));
                    }
                }
            };
            helperReceiver = rx;
            IntentFilter f = new IntentFilter(HELPER_ACTION);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(rx, f, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(rx, f);
            helperReceiverOn = true;
        }
    }

    void commitHelper(String which, String pkg, java.io.File apk) throws Exception {
        registerHelperReceiver();
        android.content.pm.PackageInstaller pi = getPackageManager().getPackageInstaller();
        android.content.pm.PackageInstaller.SessionParams params = new android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(pkg);
        int id = pi.createSession(params);
        helperSession = id;
        try (android.content.pm.PackageInstaller.Session ses = pi.openSession(id)) {
            try (InputStream in = new java.io.FileInputStream(apk); OutputStream o = ses.openWrite(pkg + ".apk", 0, apk.length())) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                ses.fsync(o);
            }
            PendingIntent pend = PendingIntent.getBroadcast(this, 5000 + id % 1000, new Intent(HELPER_ACTION).setPackage(getPackageName()).putExtra("which", which)
                            .putExtra(PluginSync.NONCE_EXTRA, helperAwaited.arm()),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            ses.commit(pend.getIntentSender());
        }
    }

    /** Open the place that fixes one setup item. Only these fixed targets: nothing from the page reaches an intent. */
    void setupFix(String what) {
        try {
            Intent i;
            switch (what) {
                case "permissions":
                    requestSetupPermissions();
                    return;
                case "start":
                    lastStartRequest = 0;
                    startHermesNow(); // the user asked: no gate
                    return;
                case "install-permission":
                    i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
                    break;
                case "about-phone":
                    i = new Intent(android.provider.Settings.ACTION_DEVICE_INFO_SETTINGS);
                    break;
                case "dev-options":
                    i = new Intent(android.provider.Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS);
                    break;
                case "open-termux-boot":
                    i = getPackageManager().getLaunchIntentForPackage(TERMUX_BOOT);
                    if (i == null) i = new Intent().setClassName(TERMUX_BOOT, TERMUX_BOOT + ".BootActivity");
                    break;
                case "notifications":
                    i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
                    break;
                case "notify-permission":
                    // Settings → Notifications' notice: Android's own dialog where it still asks (13+), else the system page.
                    if (Build.VERSION.SDK_INT >= 33 && notificationsCanAsk()) {
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
                        return;
                    }
                    setupFix("notifications");
                    return;
                case "battery-app":
                    i = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
                    break;
                case "battery-termux":
                    i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:com.termux"));
                    break;
                case "battery-shizuku":
                    i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + SHIZUKU));
                    break;
                case "app-settings":
                    i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
                    break;
                case "autostart":
                    openAutostart(getPackageName());
                    return;
                case "autostart-termux":
                    openAutostart("com.termux");
                    return;
                case "open-termux":
                    i = getPackageManager().getLaunchIntentForPackage("com.termux");
                    if (i == null) return;
                    break;
                case "get-termux":
                    i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://f-droid.org/packages/com.termux/"));
                    break;
                case "replace-termux":
                    // Termux from another source (Play Store, GitHub): Android's own uninstall prompt; the page then installs
                    // F-Droid's set. Never for F-Droid's Termux, never without the user's tap (the page asks first).
                    if (!installed("com.termux") || FDROID_SIGNER.equals(signer("com.termux"))) return;
                    i = new Intent(Intent.ACTION_DELETE, Uri.parse("package:com.termux"));
                    break;
                case "get-termux-api":
                    i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://f-droid.org/packages/com.termux.api/"));
                    break;
                case "get-shizuku":
                    i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://shizuku.rikka.app/download/"));
                    break;
                case "open-shizuku":
                    i = getPackageManager().getLaunchIntentForPackage(SHIZUKU);
                    if (i == null) return;
                    break;
                case "shizuku-pair":
                    // Start pairing: the user pairs Termux himself (notification + Settings); nothing is tapped for him.
                    if (Uninstall.started(this)) return;
                    AdbPairing.begin(this);
                    return;
                case "storage":
                    // Termux asks Android for the files permission ("y": it asks before rebuilding an existing ~/storage).
                    runTermux("/data/data/com.termux/files/usr/bin/bash", new String[]{"-c", "echo y | termux-setup-storage"});
                    return;
                case "restart-hermes":
                    // The hermes-services loop starts the dashboard again within ~10 s; a new one sees what Termux may
                    // reach now (e.g. files granted after Hermes started). Exact match, like install.sh; ~/bin/hermes-debian
                    // also knows a chroot-distro Debian, whose root-owned dashboard Termux can't see.
                    runTermux("/data/data/com.termux/files/usr/bin/bash", new String[]{"-c",
                            "if [ -x ~/bin/hermes-debian ]; then exec ~/bin/hermes-debian --restart; fi; "
                            + "pids=$(pgrep -f 'hermes dashboard --host 127.0.0.1 --port 9119'); [ -n \"$pids\" ] && kill -9 $pids"});
                    return;
                default:
                    return;
            }
            startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            // The direct battery prompt (or the app's notification page) is missing on some ROMs: fall back to the app's own
            // settings page, which every Android has.
            if (what.equals("battery-app") || what.equals("notifications")) setupFix("app-settings");
        }
    }


    /** The intent for one of Autostart's pages; an "app" page gets the package it is for. */
    static Intent autostartIntent(Autostart.Page p, String pkg) {
        Intent i = p.cls != null ? new Intent().setClassName(p.pkg, p.cls) : new Intent(p.action);
        if (p.cls == null && p.pkg != null) i.setPackage(p.pkg);
        if ("app".equals(p.kind)) i.putExtra("packageName", pkg).putExtra("package_name", pkg);
        return i;
    }

    /** Android has this page and lets us open it (exported, no permission we lack). A Settings action counts as there. */
    boolean canOpen(Autostart.Page p) {
        if (p.pkg == null) return true;
        try {
            android.content.pm.ResolveInfo ri = getPackageManager().resolveActivity(autostartIntent(p, getPackageName()), PackageManager.MATCH_DEFAULT_ONLY);
            if (ri == null || ri.activityInfo == null || !ri.activityInfo.exported) return false;
            String perm = ri.activityInfo.permission;
            return perm == null || checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    /** The first page of this maker's that opens, or null. */
    Autostart.Page autostartPage(Autostart.Vendor v) {
        for (Autostart.Page p : v.pages) if (canOpen(p)) return p;
        return null;
    }

    /** Open this phone's Autostart page (for pkg, where the page is per app); else pkg's App info page. */
    void openAutostart(String pkg) {
        Autostart.Vendor v = Autostart.vendor(Build.MANUFACTURER, Build.BRAND);
        if (v != null) {
            for (Autostart.Page p : v.pages) {
                if (!canOpen(p)) continue;
                try {
                    startActivity(autostartIntent(p, pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    return;
                } catch (Exception ignored) {
                    // listed but refused (SecurityException) or gone: try the next one
                }
            }
        }
        try {
            startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception ignored) {
        }
    }

    /** Run a command inside Termux (needs RUN_COMMAND permission + allow-external-apps). */
    void runTermux(String path, String[] args) {
        if (checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) return;
        try {
            Intent i = new Intent();
            i.setClassName("com.termux", "com.termux.app.RunCommandService");
            i.setAction("com.termux.RUN_COMMAND");
            i.putExtra("com.termux.RUN_COMMAND_PATH", path);
            i.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", args);
            i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
            startForegroundService(i);
        } catch (Exception ignored) {
        }
    }

    /** Opens Termux in front on `hermes auth add <provider>` inside Debian, for the logins Hermes only does in a terminal
     *  (Claude subscription). Both names are checked against a strict pattern, so the page can't put anything else in the command. */
    boolean signInTermux(String provider, String profile) {
        if (provider == null || !provider.matches("[a-z0-9][a-z0-9-]{0,39}")) return false;
        if (profile == null) profile = "";
        if (!profile.isEmpty() && !profile.matches("[A-Za-z0-9][A-Za-z0-9_-]{0,63}")) return false;
        if (checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) return false;
        String hermes = profile.isEmpty() || profile.equals("default") ? "hermes" : "hermes -p " + profile;
        String script = "clear; echo 'Signing in to " + provider + " for Hermux.'; "
                + "echo 'To open the link: long-press it, More, Select URL. Then paste the code back here.'; echo; "
                + "if " + DEBIAN + " bash -lc '" + hermes + " auth add " + provider + "'; "
                + "then echo; echo 'Signed in. Go back to Hermux: it shows the login under Subscriptions & accounts.'; "
                + "else echo; echo 'The sign-in did not finish (see the message above). Go back to Hermux and try again.'; fi; "
                + "read -r -p 'Press Enter to close. ' _";
        try {
            Intent i = new Intent();
            i.setClassName("com.termux", "com.termux.app.RunCommandService");
            i.setAction("com.termux.RUN_COMMAND");
            i.putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash");
            i.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[]{"-c", script});
            i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", false);
            i.putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0"); // new session, Termux in front
            startForegroundService(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        IntentGate.strip(this, intent);
        setIntent(intent);
        startUpdateFromIntent(intent);
        if (intent.getBooleanExtra("clearDone", false)) { intent.removeExtra("clearDone"); HermesService.clearDoneChip(); }
        String s = intent.getStringExtra("session");
        boolean bgView = takeBgView(intent);
        if (s != null) {
            pendingSession = s;
            pendingDraft = intent.getStringExtra("draft");
            pendingBgView = bgView;
            openPendingSession();
        }
        if (takeShare(intent)) deliverShare();
        applyLockScreen(intent);
        String sc = shortcutOf(intent);
        if (sc != null) {
            pendingShortcut = sc;
            deliverShortcut();
        }
    }

    /** Launcher shortcut (res/xml/shortcuts.xml): "new" or "live". */
    String pendingShortcut = null;

    /** The shortcut an intent asks for: the "shortcut" extra, or the assist gesture / headset voice button
     *  (Hermes as the phone's digital assistant) → Live mode, or a new chat when the system hints at typing. */
    static String shortcutOf(Intent in) {
        if (in == null) return null;
        String act = in.getAction();
        if (Intent.ACTION_ASSIST.equals(act) || Intent.ACTION_VOICE_COMMAND.equals(act)) {
            if ((in.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null; // reopened from Recents
            return in.getBooleanExtra(Intent.EXTRA_ASSIST_INPUT_HINT_KEYBOARD, false) ? "new" : "live";
        }
        return in.getStringExtra("shortcut");
    }

    // ── the lock screen ──
    // Settings → Voice → Phone assistant → "Talk to Hermes on the lock screen" (pref "lockAssist" in "hm", default off;
    // the page's hm.lockAssist.v1 pushes it through setLockAssist). Off: the assist gesture on a locked phone opens the
    // app behind the lock screen, so Android asks for an unlock first. On: the app shows over the lock screen for
    // talking only (the page's lockview.ts asks for an unlock before anything that acts) until Live mode ends, the
    // phone is unlocked or the app leaves the screen.
    static final String EXTRA_UNLOCK = "unlock";
    boolean overLock = false;
    android.content.BroadcastReceiver unlockedReceiver;

    static boolean keyguardLocked(Context c) {
        android.app.KeyguardManager km = c == null ? null : c.getSystemService(android.app.KeyguardManager.class);
        return km == null || km.isKeyguardLocked();
    }

    static boolean lockAssistOn(Context c) {
        return c.getSharedPreferences("hm", MODE_PRIVATE).getBoolean("lockAssist", false);
    }

    /** Each intent decides afresh: only the assist gesture / voice button with the setting on, on a locked phone,
     *  shows over the lock screen. An intent from a notification answered on a locked phone (HermesService on
     *  Android < 12, extra "unlock") asks for the unlock screen. */
    void applyLockScreen(Intent in) {
        String act = in == null ? null : in.getAction();
        boolean assist = (Intent.ACTION_ASSIST.equals(act) || Intent.ACTION_VOICE_COMMAND.equals(act))
                && (in.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0;
        boolean locked = keyguardLocked(this);
        boolean show = assist && locked && lockAssistOn(this);
        android.util.Log.i("HermesLock", "intent " + act + " locked=" + locked + " setting=" + lockAssistOn(this) + " overLock=" + show);
        showOverLock(show);
        boolean unlock = in != null && in.getBooleanExtra(EXTRA_UNLOCK, false);
        if (unlock) in.removeExtra(EXTRA_UNLOCK);
        if (locked && !show && (assist || unlock)) handler.post(this::askUnlock); // setting off: unlock first
    }

    void showOverLock(boolean on) {
        if (on == overLock && !on) return;
        overLock = on;
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on);
            setTurnScreenOn(on);
        } else {
            int f = android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | android.view.WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            if (on) getWindow().addFlags(f);
            else getWindow().clearFlags(f);
        }
        if (on && unlockedReceiver == null) {
            unlockedReceiver = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context c, Intent i) {
                    showOverLock(false); // unlocked: an ordinary app again
                }
            };
            registerReceiver(unlockedReceiver, new IntentFilter(Intent.ACTION_USER_PRESENT));
        } else if (!on && unlockedReceiver != null) {
            try {
                unregisterReceiver(unlockedReceiver);
            } catch (Exception ignored) {
            }
            unlockedReceiver = null;
        }
        if (pageReady) web.evaluateJavascript("window.hermesLockView && window.hermesLockView(" + on + ")", null);
    }

    /** Android's unlock screen (PIN, pattern, fingerprint); nothing else happens: the user taps again once unlocked. */
    void askUnlock() {
        if (!keyguardLocked(this)) return;
        android.app.KeyguardManager km = getSystemService(android.app.KeyguardManager.class);
        if (km == null) return;
        km.requestDismissKeyguard(this, new android.app.KeyguardManager.KeyguardDismissCallback() {
            @Override
            public void onDismissSucceeded() {
                android.util.Log.i("HermesLock", "unlocked");
                showOverLock(false);
                deliverShortcut(); // Live mode held back until the unlock
            }

            @Override
            public void onDismissError() {
                android.util.Log.i("HermesLock", "unlock screen not shown");
            }
        });
    }

    @Override
    protected void onStop() {
        super.onStop();
        needsResumePaint = true;
        // Keep RENDERER_PRIORITY_IMPORTANT (waivedWhenNotVisible=false) and skip web.onPause(): waiving drops the
        // sandboxed renderer to adj=900 where OEM power managers freeze it, causing a black frame on resume until tap.
        // Android's WindowVisibility(GONE) + window.hermesPause() already stop all hidden page timers and animations.
        PluginSync.maybeApply(this); // the app left the screen: a waiting plugin update may restart Hermes now
        if (overLock) showOverLock(false); // screen off or app left: never shown over the lock screen again by itself
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= TRIM_MEMORY_RUNNING_MODERATE || level == TRIM_MEMORY_UI_HIDDEN) {
            stt.releaseIfIdle();
            synchronized (prefetchLock) {
                if (tokenPrefetch != null && tokenPrefetchAt > 0
                        && android.os.SystemClock.elapsedRealtime() - tokenPrefetchAt >= TOKEN_PREFETCH_TTL_MS) {
                    tokenPrefetch = null;
                }
            }
            resetBgFrameCache();
        }
    }

    void deliverShortcut() {
        if (!pageReady || pendingShortcut == null) return;
        if (!overLock && keyguardLocked(this)) return; // behind the lock screen: wait for the unlock (onResume)
        String sc = pendingShortcut.replaceAll("[^a-z]", "");
        pendingShortcut = null;
        getIntent().removeExtra("shortcut");
        getIntent().setAction(Intent.ACTION_MAIN); // an ASSIST intent must not start Live mode again
        web.evaluateJavascript("window.hermesShortcut && window.hermesShortcut('" + sc + "')", null);
    }

    /** The last opened chat as a dynamic launcher shortcut (it opens through the existing "session" extra). */
    void setLastChat(String id, String title) {
        try {
            android.content.pm.ShortcutManager sm = getSystemService(android.content.pm.ShortcutManager.class);
            if (sm == null) return;
            if (id == null || id.isEmpty()) {
                sm.removeDynamicShortcuts(java.util.Collections.singletonList("last_chat"));
                return;
            }
            String label = title == null || title.trim().isEmpty() ? "Last chat" : title.trim().replaceFirst("^\\u2387\\s*", "");
            if (label.length() > 25) label = label.substring(0, 24) + "…";
            Intent open = IntentGate.mark(this, new Intent(this, MainActivity.class).setAction(Intent.ACTION_VIEW).putExtra("session", id)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP));
            android.content.pm.ShortcutInfo si = new android.content.pm.ShortcutInfo.Builder(this, "last_chat")
                    .setShortLabel(label)
                    .setLongLabel(title == null || title.isEmpty() ? "Last chat" : title.length() > 60 ? title.substring(0, 59) + "…" : title)
                    .setIcon(android.graphics.drawable.Icon.createWithResource(this, R.mipmap.ic_launcher))
                    .setIntent(open)
                    .setRank(0)
                    .build();
            sm.setDynamicShortcuts(java.util.Collections.singletonList(si));
        } catch (Exception ignored) {
            // rate-limited or not supported by the launcher: cosmetic
        }
    }

    /** ACTION_SEND / SEND_MULTIPLE: keep the text and the file URIs for the page. */
    String sharedType;

    /** Only another app's content address may be read: never a file, nor one of this app's own providers (ShareUri). */
    boolean shareable(Uri u) {
        return ShareUri.ok(u.getScheme(), u.getAuthority(), getPackageName()) && shareGranted(u);
    }

    /**
     * The sender must be able to read what it shares. From API 35 Android checks that itself before the activity starts
     * (the manifest's requireContentUriPermissionFromCaller). Before it, an address this app could read with a
     * permission of its own (contacts, messages, photos, once their phone-data switch is on) passes only when the
     * sender handed over its own access to it (a URI grant); ShareUri.needsGrant says when that is asked for.
     */
    boolean shareGranted(Uri u) {
        if (Build.VERSION.SDK_INT >= 35) return true;
        try {
            String auth = u.getAuthority();
            android.content.pm.ProviderInfo p = getPackageManager().resolveContentProvider(auth.substring(auth.lastIndexOf('@') + 1), 0);
            String perm = p == null ? null : p.readPermission;
            boolean held = perm != null && checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
            if (!ShareUri.needsGrant(p != null, perm, held)) return true;
            return checkUriPermission(u, android.os.Process.myPid(), android.os.Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (RuntimeException e) {
            return false;
        }
    }

    boolean takeShare(Intent in) {
        if (in == null) return false;
        String act = in.getAction();
        if (!Intent.ACTION_SEND.equals(act) && !Intent.ACTION_SEND_MULTIPLE.equals(act)) return false;
        sharedUris.clear();
        sharedType = in.getType();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(act)) {
                java.util.ArrayList<Uri> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (l != null) for (Uri u : l) if (u != null && sharedUris.size() < 10 && shareable(u)) sharedUris.add(u);
            } else {
                Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null && shareable(u)) sharedUris.add(u);
            }
        } catch (Exception ignored) {
        }
        CharSequence subject = in.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        CharSequence text = in.getCharSequenceExtra(Intent.EXTRA_TEXT);
        StringBuilder t = new StringBuilder();
        // A shared link often comes with the page title as subject; skip it when the text already has it.
        if (subject != null && subject.length() > 0 && (text == null || !text.toString().contains(subject))) t.append(subject).append("\n");
        if (text != null) t.append(text);
        pendingShareText = t.length() > 100_000 ? t.substring(0, 100_000) : t.toString();
        shareWaiting = true;
        // Handled: a later recreation of the activity must not share the same thing again.
        in.setAction(Intent.ACTION_MAIN);
        return true;
    }

    void deliverShare() {
        if (!pageReady || !shareWaiting) return;
        shareWaiting = false;
        String js = "window.hermesShared && window.hermesShared(" + sharedUris.size() + "," + JSONObject.quote(pendingShareText == null ? "" : pendingShareText) + ")";
        pendingShareText = null;
        web.evaluateJavascript(js, null);
    }

    /** One shared file as {name, mime, b64} (≤ 20 MB), or {name, error}. */
    String readShared(int i) {
        JSONObject o = new JSONObject();
        try {
            if (i < 0 || i >= sharedUris.size()) return o.put("error", "gone").toString();
            Uri u = sharedUris.get(i);
            if (!shareable(u)) return o.put("name", "shared").put("error", "can't be shared").toString();
            String name = null;
            long size = -1;
            try (android.database.Cursor c = getContentResolver().query(u, null, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int ni = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                    int si = c.getColumnIndex(android.provider.OpenableColumns.SIZE);
                    if (ni >= 0) name = c.getString(ni);
                    if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
                }
            } catch (Exception ignored) {
            }
            if (name == null) name = u.getLastPathSegment();
            if (name == null || name.isEmpty()) name = "shared";
            name = name.replaceAll("[/\\\\\\x00-\\x1f]", "_");
            o.put("name", name);
            final long max = 20L * 1024 * 1024;
            if (size > max) return o.put("error", "too large (max 20 MB)").toString();
            // Some providers (Termux, file managers) report no type or a generic one: guess from the name, then
            // take the share's own type when it names one kind (image/png, not image/* or */*).
            String mime = getContentResolver().getType(u);
            if (mime == null || mime.equals("application/octet-stream")) {
                String guess = java.net.URLConnection.guessContentTypeFromName(name);
                if (guess != null) mime = guess;
                else if (sharedType != null && !sharedType.contains("*")) mime = sharedType;
            }
            o.put("mime", mime == null ? "application/octet-stream" : mime);
            try (InputStream in = getContentResolver().openInputStream(u)) {
                if (in == null) return o.put("error", "unreadable").toString();
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                int r;
                while ((r = in.read(buf)) > 0) {
                    out.write(buf, 0, r);
                    if (out.size() > max) return o.put("error", "too large (max 20 MB)").toString();
                }
                o.put("b64", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
            }
            return o.toString();
        } catch (Exception e) {
            try {
                return o.put("error", "unreadable").toString();
            } catch (Exception ignored) {
                return "{\"error\":\"unreadable\"}";
            }
        }
    }

    /** Read once: a recreated activity (rotation, theme) re-reads its intent, and Recents re-sends the original one
     *  (FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY); neither may reopen the viewer. */
    static boolean takeBgView(Intent in) {
        if (in == null || !in.getBooleanExtra(EXTRA_BG_VIEW, false)) return false;
        in.removeExtra(EXTRA_BG_VIEW);
        return (in.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0;
    }

    void openPendingSession() {
        if (!pageReady || pendingSession == null) return;
        String id = pendingSession.replaceAll("[^A-Za-z0-9_.:-]", "");
        pendingSession = null;
        String draft = pendingDraft == null ? "" : pendingDraft;
        pendingDraft = null;
        // The viewer request goes first, so the page knows it when the chat starts opening (bgapp.ts viewerStep).
        String view = pendingBgView ? "window.hermesOpenBgView && window.hermesOpenBgView('" + id + "');" : "";
        pendingBgView = false;
        web.evaluateJavascript(view + "window.hermesOpenSession && window.hermesOpenSession('" + id + "'," + JSONObject.quote(draft) + ")", null);
    }

    /** An answer typed into a notification (HermesService): the page owns the connection Hermes asked on.
     *  `done` gets true when the page took it. Main thread only. */
    void deliverAnswer(String kind, String session, String text, java.util.function.Consumer<Boolean> done) {
        if (!pageReady) {
            done.accept(false);
            return;
        }
        wakePage(30_000);
        String js = "window.hermesAnswer ? window.hermesAnswer(" + JSONObject.quote(kind) + "," + JSONObject.quote(session == null ? "" : session)
                + "," + JSONObject.quote(text) + ") : 'n'";
        web.evaluateJavascript(js, v -> done.accept("\"y\"".equals(v)));
    }

    /** About a minute after the app is hidden, Chromium freezes the page: no timers, network or socket events
     *  until it is shown again, so an answer typed into a notification would sit there. Tell the WebView its
     *  window is visible for a while (that unfreezes the page), then let it sleep again. */
    void wakePage(long ms) {
        if (visible || web == null) return;
        web.dispatchWindowVisibilityChanged(View.VISIBLE);
        handler.removeCallbacks(sleepPage);
        handler.postDelayed(sleepPage, ms);
    }

    final Runnable sleepPage = () -> {
        if (!visible && web != null) web.dispatchWindowVisibilityChanged(View.GONE);
    };

    /** The session token from a verified hello, kept until refreshed or dropped (LocalDashboard.Tokens). */
    final LocalDashboard.Tokens tokens = new LocalDashboard.Tokens();

    private final Object prefetchLock = new Object();
    private java.util.concurrent.Future<String> tokenPrefetch;
    private volatile long tokenPrefetchAt = 0;
    private int tokenPrefetchGen = -1;
    private static final long TOKEN_PREFETCH_TTL_MS = 3000L;

    /** Kick off the dashboard hello/token handshake during onCreate so it overlaps WebView HTML parse. */
    private void startTokenPrefetch() {
        final int gen = LocalDashboard.Tokens.generation();
        synchronized (prefetchLock) {
            tokenPrefetchGen = gen;
            tokenPrefetchAt = 0;
            tokenPrefetch = HTTP_POOL.submit(() -> {
                String t = token(true);
                if (tokenPrefetchGen == gen) tokenPrefetchAt = android.os.SystemClock.elapsedRealtime();
                return t;
            });
        }
    }

    /** Consumes the onCreate token prefetch if still in flight or fetched < 3 s ago and not dropped; null otherwise. */
    private String takePrefetchedToken() {
        java.util.concurrent.Future<String> f;
        int gen;
        synchronized (prefetchLock) {
            f = tokenPrefetch;
            gen = tokenPrefetchGen;
            tokenPrefetch = null;
        }
        if (f == null || gen != LocalDashboard.Tokens.generation()) return null;
        try {
            String t = f.get();
            long at = tokenPrefetchAt;
            if (t == null || t.isEmpty() || gen != LocalDashboard.Tokens.generation()) return null;
            if (at > 0 && android.os.SystemClock.elapsedRealtime() - at >= TOKEN_PREFETCH_TTL_MS) return null;
            return t;
        } catch (Exception e) {
            return null;
        }
    }

    /** An answer from the dashboard had no valid proof: every cached token is dropped, so the next call fetches again. */
    static void dropTokens() {
        LocalDashboard.Tokens.dropAll();
    }

    String token(boolean refresh) {
        String t = tokens.get(refresh, () -> dashboardToken(this));
        if (!t.isEmpty()) setTermuxOk(this); // the dashboard answers: Termux runs Hermes
        return t;
    }

    /** The dashboard serves its page with a session token: the page can connect now. */
    static boolean dashboardAnswers(Context c) {
        return !dashboardToken(c).isEmpty();
    }

    /**
     * The dashboard's session token, "" without one, from a verified dashboard only (LocalClient.dashboardToken: the
     * hello, the signed token step and the proof over the token; the key itself is never sent). Nothing goes to the
     * port before its hello verifies. Every try reports to HermesService (dashboardVerified / dashboardFailed), which
     * decides between "starting", the plugin update notice, sharing the key again and the alert (LocalDashboard.Watch).
     * A token step refused after a good hello (its server nonce was dropped) is tried once more at once.
     */
    static String dashboardToken(Context c) {
        LocalKey keys = HermesService.keys(c);
        for (int attempt = 0; ; attempt++) {
            try {
                String t = LocalClient.dashboardToken(LocalDashboard.PORT, keys);
                HermesService.dashboardVerified(c);
                return t;
            } catch (LocalClient.Unverified u) {
                if ("refused".equals(u.why) && attempt == 0) continue;
                HermesService.dashboardFailed(c, u.why);
                return "";
            } catch (java.io.IOException e) {
                // The hello verified, but no usable token came back (Hermes has none yet while it starts): our dashboard.
                HermesService.dashboardVerified(c);
                HermesService.noteTokenError(c, "no_token");
                return "";
            } catch (LocalKey.NotSaved e) {
                HermesService.noteTokenError(c, "not_saved");
                return "";
            } catch (RuntimeException e) {
                HermesService.noteTokenError(c, "error");
                return "";
            }
        }
    }

    /** HermesService saw the dashboard answer: the page reconnects now. Any thread. */
    void pushHermesReady() {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__hmHermesReady && window.__hmHermesReady()", null); });
    }

    /** The page's alert banner: whichever alert is on (HermesService.alertKind: the listener's port first, then the
     *  dashboard), or none. Any thread. The script is built on the UI thread from the state at that moment, so pushes
     *  from different threads can't arrive out of order with a stale one last. */
    void pushLocalAlert() {
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(LocalDashboard.alertJs(HermesService.alertKind()), null);
        });
    }

    /** Minimal HTTP/1.1 client for the local dashboard: any method may carry a body (DELETE too). */
    /** Only dashboard REST calls: a known verb and a plain /api/ path (no CR/LF or spaces: header injection). */
    static boolean safeRequest(String method, String path) {
        if (method == null || path == null) return false;
        switch (method) {
            case "GET": case "POST": case "PUT": case "DELETE": case "PATCH": break;
            default: return false;
        }
        if (!path.startsWith("/api/") || path.length() > 4096) return false;
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c <= ' ' || c == 127) return false;
        }
        return true;
    }

    static final String PAGE = "file:///android_asset/www/index.html";

    /** True for the app's own page (any query or fragment), the only file the main frame may load. */
    static boolean ownPage(Uri u) {
        if (u == null) return false;
        String s = u.toString();
        int cut = s.length();
        for (int i = 0; i < s.length(); i++) if (s.charAt(i) == '?' || s.charAt(i) == '#') { cut = i; break; }
        return PAGE.equals(s.substring(0, cut));
    }

    /** Links we hand to other apps: web pages, mail and phone numbers only (no intent:, file:, content:, market:…). */
    static boolean safeLink(Uri u) {
        String sc = u == null ? null : u.getScheme();
        if (sc == null) return false;
        sc = sc.toLowerCase(java.util.Locale.ROOT);
        return "http".equals(sc) || "https".equals(sc) || "mailto".equals(sc) || "tel".equals(sc);
    }

    /**
     * One REST call to the dashboard (LocalDashboard.call): the connection's hello verifies first, then the token and
     * the body go on that same connection with a fresh X-Hermux-Nonce, and the answer counts only with a valid
     * X-Hermux-Proof over that nonce, the address and its status. Without a token nothing is sent. Otherwise the caller
     * gets the same error as a dashboard that isn't answering (unverifiedAnswer says what follows).
     */
    static String[] rawHttp(Context c, String method, String path, String token, String body) throws Exception {
        return rawHttp(c, method, path, token, body, false);
    }

    /** As above; {@code waitLong} (answers from a notification: Approve, Stop) gives the hello the long wait
     *  (LocalDashboard.helloPlan); the page's calls keep the short one. */
    static String[] rawHttp(Context c, String method, String path, String token, String body, boolean waitLong) throws Exception {
        if (!safeRequest(method, path)) return new String[]{"400", "blocked request"};
        try {
            String[] r = LocalDashboard.call(LocalDashboard.PORT, HermesService.keys(c), method, path, token, body, 120000, waitLong);
            HermesService.restVerified(c); // its hello and its answer both verified
            return r;
        } catch (LocalDashboard.NotVerified e) {
            unverifiedAnswer(c, e);
            throw e;
        }
    }

    /**
     * A REST call that wasn't verified: a hello that failed (nothing but the hello was sent) goes to HermesService like
     * a failed token try; an answer without a valid proof is recorded and drops every cached token. No token: nothing.
     */
    static void unverifiedAnswer(Context c, LocalDashboard.NotVerified e) {
        if (e.helloFailed) {
            HermesService.dashboardFailed(c, e.why);
            return;
        }
        if ("no_answer".equals(e.why)) return; // there was no token: nothing was sent
        dropTokens();
        HermesService.noteUnverified(c, "dashboard", e.why);
    }

    // ── media streaming: <img>/<video>/<audio> load https://hm-media.invalid/m?k=<key>&p=<path>; we fetch it from
    // the plugin's /media (with the session token and the player's Range header) and hand the socket's stream
    // straight to the WebView. The per-page key keeps canvas frames (which could also request the URL) out.
    static final String MEDIA_HOST = "hm-media.invalid";
    /** Synthetic host serving externalized lazy JS chunks from assets/www/lazy/<name>.js. */
    static final String ASSET_HOST = "hm-asset.invalid";
    private static final Pattern LAZY_ASSET_NAME = Pattern.compile("^[a-z0-9._-]+\\.js$");

    private static final byte[] EMPTY_BYTES = new byte[0];
    private static final java.util.Map<String, String> EMPTY_HEADERS = java.util.Collections.emptyMap();
    private static final java.util.Map<String, String> NO_STORE_HEADERS = java.util.Collections.singletonMap("Cache-Control", "no-store");
    private static final java.util.Map<String, String> LAZY_ASSET_HEADERS;
    static {
        java.util.HashMap<String, String> h = new java.util.HashMap<>(2);
        h.put("Cache-Control", "public, max-age=31536000, immutable");
        h.put("Access-Control-Allow-Origin", "*");
        LAZY_ASSET_HEADERS = java.util.Collections.unmodifiableMap(h);
    }

    WebResourceResponse lazyAsset(Uri u) {
        String p = u == null ? null : u.getPath();
        if (p == null || !p.startsWith("/lazy/")) return plain(404, "Not Found");
        String name = p.substring(6);
        if (name.contains("..") || name.indexOf('/') >= 0 || !LAZY_ASSET_NAME.matcher(name).matches()) {
            return plain(404, "Not Found");
        }
        try {
            InputStream in = getAssets().open("www/lazy/" + name);
            return new WebResourceResponse("application/javascript", "utf-8", 200, "OK", LAZY_ASSET_HEADERS, in);
        } catch (Exception e) {
            return plain(404, "Not Found");
        }
    }

    /** Closed label for our own local WebView targets (never external URLs, hosts or paths). */
    static String localWebTarget(Uri u) {
        if (u == null) return null;
        if (ownPage(u)) return "page";
        if (ASSET_HOST.equalsIgnoreCase(u.getHost())) return "asset";
        if (MEDIA_HOST.equals(u.getHost())) return "media";
        if (EMBED_HOST.equals(u.getHost())) return "embed";
        if ("127.0.0.1".equals(u.getHost())) return "local";
        return null;
    }

    /** Bare proxy/VPN booleans attached only to WebSocket-stage conn connect_failed events (never host, IP, or app name,
     *  and never added to # Phone or healthy sessions). */
    private boolean[] wsNetFlags() {
        boolean hasProxy = false;
        boolean hasVpn = false;
        try {
            android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
            if (cm != null) {
                android.net.ProxyInfo pi = cm.getDefaultProxy();
                if (pi != null) {
                    String host = pi.getHost();
                    Uri pac = pi.getPacFileUrl();
                    hasProxy = (host != null && !host.isEmpty()) || (pac != null && !Uri.EMPTY.equals(pac));
                }
                android.net.Network active = cm.getActiveNetwork();
                if (active != null) {
                    android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                    hasVpn = caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN);
                }
            }
            if (!hasProxy) {
                String sysHost = System.getProperty("http.proxyHost");
                hasProxy = sysHost != null && !sysHost.isEmpty();
            }
        } catch (Exception ignored) {
            // Best effort only.
        }
        return new boolean[]{hasProxy, hasVpn};
    }
    /** Answered here, never by the network: the page around a video player. The app's own page is a file:, which sends
     *  players no Referer, and YouTube then refuses to play ("Error 153"). Its guidance for apps is this very form,
     *  https://<application id>. Nothing here reaches the bridge: that takes the per-page key. */
    static final String EMBED_HOST = "com.omarqaterge.hermesmobile";

    /** The page for one player, or null when the address isn't a plain https one. */
    static String embedHtml(String target) {
        if (target == null || target.length() > 2000 || !target.startsWith("https://")) return null;
        for (int i = 0; i < target.length(); i++) {
            char c = target.charAt(i);
            if (c <= ' ' || c == 127) return null;
        }
        String src = target.replace("&", "&amp;").replace("\"", "&quot;").replace("<", "&lt;").replace(">", "&gt;").replace("'", "&#39;");
        return "<!doctype html><meta charset=utf-8>"
                + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; frame-src https:; style-src 'unsafe-inline'\">"
                + "<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;background:#000;overflow:hidden;display:block}</style>"
                + "<iframe src=\"" + src + "\" allow=\"autoplay; encrypted-media; fullscreen; picture-in-picture\" allowfullscreen referrerpolicy=\"origin\"></iframe>";
    }

    /** An empty 403: a chat that has read phone data, and the request is for the internet (RemoteGuard). */
    static WebResourceResponse remoteRefused() {
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", EMPTY_HEADERS, new java.io.ByteArrayInputStream(EMPTY_BYTES));
    }

    static WebResourceResponse embedPage(Uri u) {
        String html = "/embed".equals(u.getPath()) ? embedHtml(u.getQueryParameter("u")) : null;
        byte[] body = html == null ? EMPTY_BYTES : html.getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse(html == null ? "text/plain" : "text/html", "utf-8", html == null ? 404 : 200, html == null ? "Not Found" : "OK",
                NO_STORE_HEADERS, new java.io.ByteArrayInputStream(body));
    }
    /** Dashboard calls from the page: idle threads are reused (a new one only when all are busy, so a slow call never queues others). */
    /** The page's dashboard calls and background-app frames: at most HTTP_THREADS at once, the rest wait in turn. */
    static final int HTTP_THREADS = 12;
    static final java.util.concurrent.ExecutorService HTTP_POOL = boundedPool(HTTP_THREADS);

    static java.util.concurrent.ExecutorService boundedPool(int n) {
        java.util.concurrent.ThreadPoolExecutor p = new java.util.concurrent.ThreadPoolExecutor(n, n, 30, java.util.concurrent.TimeUnit.SECONDS,
                new java.util.concurrent.LinkedBlockingQueue<>());
        p.allowCoreThreadTimeOut(true); // idle threads go: nothing is kept running while the page is quiet
        return p;
    }

    /** Media requests setting up their connection at once (each says hello first): the rest wait, up to MEDIA_WAIT_MS. */
    static final int MEDIA_AT_ONCE = 6;
    static final long MEDIA_WAIT_MS = 15_000;
    static final java.util.concurrent.Semaphore MEDIA_SLOTS = new java.util.concurrent.Semaphore(MEDIA_AT_ONCE, true);
    private volatile String mediaKey = "";

    WebResourceResponse media(Uri u, java.util.Map<String, String> reqHeaders) {
        String k = u.getQueryParameter("k"), path = u.getQueryParameter("p");
        if (k == null || mediaKey.isEmpty() || !java.security.MessageDigest.isEqual(
                mediaKey.getBytes(StandardCharsets.UTF_8), k.getBytes(StandardCharsets.UTF_8)))
            return plain(403, "Forbidden");
        if (!safeMediaPath(path)) return plain(400, "Bad Request");
        String range = null;
        if (reqHeaders != null) for (java.util.Map.Entry<String, String> h : reqHeaders.entrySet())
            if ("range".equalsIgnoreCase(h.getKey())) range = h.getValue();
        if (range != null && !range.matches("bytes=\\d*-\\d*")) range = null;
        try {
            return mediaGet(path, range);
        } catch (Exception e) {
            return plain(502, "Bad Gateway");
        }
    }

    /** A file path the page may ask for: absolute, no "..", no NUL. */
    static boolean safeMediaPath(String path) {
        return path != null && path.startsWith("/") && !path.contains("..") && path.indexOf('\0') < 0;
    }

    /** GET a phone file through the plugin's /media (renewing the session token once on 401/403). */
    WebResourceResponse mediaGet(String path, String range) throws Exception {
        String q = "/api/plugins/hermes-mobile/media?path=" + java.net.URLEncoder.encode(path, "UTF-8").replace("+", "%20");
        // A few at a time: each holds a WebView thread while its hello (5 s at most) and its head arrive.
        if (!MEDIA_SLOTS.tryAcquire(MEDIA_WAIT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)) return plain(503, "Busy");
        try {
            WebResourceResponse r = streamGet(this, q, token(false), range);
            if (r.getStatusCode() == 401 || r.getStatusCode() == 403) r = streamGet(this, q, token(true), range);
            return r;
        } finally {
            MEDIA_SLOTS.release();
        }
    }

    /** A whole phone file (same route and checks as media()), or null when it's missing or over maxBytes. */
    byte[] mediaBytes(String path, int maxBytes) {
        if (!safeMediaPath(path)) return null;
        try {
            WebResourceResponse r = mediaGet(path, null);
            try (InputStream in = r.getData()) {
                if (r.getStatusCode() != 200 || in == null) return null;
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    all.write(buf, 0, n);
                    if (all.size() > maxBytes) return null;
                }
                return all.toByteArray();
            }
        } catch (Exception e) {
            return null;
        }
    }

    // ── images from the lightbox: Save (Pictures/Hermux, PicturesFolder) and Share (a copy in cache/share, served by CameraProvider) ──
    static final int MAX_IMAGE = 30 * 1024 * 1024;

    /** The image's bytes: base64 from the page (blob:/data: images) or the phone file at `path`. */
    byte[] imageBytes(String path, String b64) {
        if (b64 != null && !b64.isEmpty()) {
            if (b64.length() > MAX_IMAGE / 3 * 4 + 8) return null;
            try {
                return android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return null;
            }
        }
        return mediaBytes(path, MAX_IMAGE);
    }

    /** "jpg", "png", "webp" or "gif" from the file's first bytes, else from the name; null when it isn't one of those. */
    static String imageExt(byte[] b, String name) {
        if (b != null && b.length >= 12) {
            if ((b[0] & 0xff) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "png";
            if ((b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8) return "jpg";
            if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "gif";
            if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "webp";
        }
        String n = name == null ? "" : name.toLowerCase(java.util.Locale.ROOT);
        Matcher m = Pattern.compile("\\.(jpe?g|png|webp|gif)$").matcher(n);
        return m.find() ? (m.group(1).equals("jpeg") ? "jpg" : m.group(1)) : null;
    }

    static String imageMime(String ext) {
        return "jpg".equals(ext) ? "image/jpeg" : "image/" + ext;
    }

    /** A file name safe for the gallery: letters, digits, dot, dash, underscore, space; ends in `ext`. */
    static String imageName(String name, String ext) {
        String base = name == null ? "" : name.replaceAll("[^A-Za-z0-9._ -]", "_").replaceAll("^[. ]+", "");
        base = base.replaceAll("(?i)\\.(jpe?g|png|webp|gif)$", "");
        if (base.length() > 80) base = base.substring(0, 80);
        if (base.trim().isEmpty()) base = "hermux-" + System.currentTimeMillis();
        return base + "." + ext;
    }

    boolean saveImageNow(String name, String path, String b64) {
        // MediaStore's RELATIVE_PATH / IS_PENDING / VOLUME_EXTERNAL_PRIMARY are API 29; older Android would need the
        // storage permission, which the app doesn't ask for. Share still works there.
        if (Build.VERSION.SDK_INT < 29) return false;
        byte[] data = imageBytes(path, b64);
        String ext = imageExt(data, name);
        if (data == null || data.length == 0 || ext == null) return false;
        android.content.ContentResolver cr = getContentResolver();
        android.content.ContentValues v = new android.content.ContentValues();
        v.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, imageName(name, ext));
        v.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, imageMime(ext));
        v.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, PicturesFolder.relativePath());
        v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = null;
        try {
            uri = cr.insert(android.provider.MediaStore.Images.Media.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
            if (uri == null) return false;
            try (OutputStream out = cr.openOutputStream(uri)) {
                if (out == null) throw new java.io.IOException("no stream");
                out.write(data);
            }
            v.clear();
            v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, v, null, null);
            return true;
        } catch (Exception e) {
            if (uri != null) try { cr.delete(uri, null, null); } catch (Exception ignored) { }
            return false;
        }
    }

    boolean shareImageNow(String name, String path, String b64) {
        byte[] data = imageBytes(path, b64);
        String ext = imageExt(data, name);
        if (data == null || data.length == 0 || ext == null) return false;
        java.io.File dir = CameraProvider.shareDir(this);
        long now = System.currentTimeMillis();
        java.io.File[] old = dir.listFiles();
        if (old != null) for (java.io.File f : old) if (now - f.lastModified() > 3600_000L) f.delete();
        java.io.File f = new java.io.File(dir, "share-" + now + "." + ext);
        try (OutputStream out = new java.io.FileOutputStream(f)) {
            out.write(data);
        } catch (Exception e) {
            return false;
        }
        Uri uri = CameraProvider.uriFor(f);
        Intent send = new Intent(Intent.ACTION_SEND).setType(imageMime(ext)).putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri("image", uri)); // carries the grant through the chooser
        runOnUiThread(() -> {
            try {
                startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {
            }
        });
        return true;
    }

    /** Runs Save/Share off the page's thread and answers through window.__hmImage(id, ok). */
    void imageJob(int id, java.util.concurrent.Callable<Boolean> job) {
        HTTP_POOL.execute(() -> {
            boolean done;
            try {
                done = job.call();
            } catch (Exception e) {
                done = false;
            }
            final String js = "window.__hmImage && window.__hmImage(" + id + "," + done + ")";
            runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
        });
    }

    // ── Settings → Backup & restore: stream .tar.gz straight from the local dashboard to Downloads/Hermux (API 29+)
    // or a temp cache file + SAF ACTION_CREATE_DOCUMENT (API 26–28), with zero base64 IPC round-trip. ──

    static String defaultBackupFilename() {
        String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US).format(new java.util.Date());
        return "hermux-backup-" + stamp + ".tar.gz";
    }

    static String sanitizeBackupFilename(String disposition) {
        if (disposition != null) {
            Matcher m = Pattern.compile("filename=\"?([^;\r\n\"]+)\"?", Pattern.CASE_INSENSITIVE).matcher(disposition);
            if (m.find()) {
                String raw = m.group(1).trim();
                int slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
                if (slash >= 0) raw = raw.substring(slash + 1);
                raw = raw.replaceAll("[^A-Za-z0-9._-]", "_").replaceAll("^\\.+", "");
                if (!raw.isEmpty() && raw.length() <= 120) {
                    String low = raw.toLowerCase(java.util.Locale.ROOT);
                    if (low.endsWith(".tar.gz") || low.endsWith(".tgz")) return raw;
                }
            }
        }
        return defaultBackupFilename();
    }

    private static long parseContentLength(String header) {
        if (header == null || header.isEmpty() || header.length() > 12) return -1;
        for (int i = 0; i < header.length(); i++) {
            char c = header.charAt(i);
            if (c < '0' || c > '9') return -1;
        }
        try {
            return Long.parseLong(header);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static String readLineAscii(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream(32);
        int prev = -1;
        while (true) {
            int b = in.read();
            if (b < 0) return line.size() == 0 ? null : new String(line.toByteArray(), StandardCharsets.ISO_8859_1);
            if (prev == '\r' && b == '\n') {
                byte[] arr = line.toByteArray();
                return new String(arr, 0, Math.max(0, arr.length - 1), StandardCharsets.ISO_8859_1);
            }
            if (line.size() > 1024) throw new java.io.IOException("Malformed chunk header");
            line.write(b);
            prev = b;
        }
    }

    private static long copyBackupStream(LocalDashboard.Reply r, OutputStream out, long maxBytes) throws java.io.IOException {
        byte[] buf = new byte[65536];
        long total = 0;
        if (r.chunked()) {
            while (true) {
                String sizeLine = readLineAscii(r.body);
                if (sizeLine == null) break;
                int semi = sizeLine.indexOf(';');
                String hex = (semi >= 0 ? sizeLine.substring(0, semi) : sizeLine).trim();
                int chunkSize;
                try {
                    chunkSize = Integer.parseInt(hex, 16);
                } catch (NumberFormatException e) {
                    throw new java.io.IOException("Malformed chunk size");
                }
                if (chunkSize < 0) throw new java.io.IOException("Malformed chunk size");
                if (chunkSize == 0) break;
                int left = chunkSize;
                while (left > 0) {
                    int n = r.body.read(buf, 0, Math.min(buf.length, left));
                    if (n <= 0) throw new java.io.IOException("Incomplete backup download");
                    total += n;
                    if (total > maxBytes) throw new java.io.IOException("Backup exceeds 50 MB limit");
                    out.write(buf, 0, n);
                    left -= n;
                }
                int cr = r.body.read();
                int lf = r.body.read();
                if (cr != '\r' || lf != '\n') throw new java.io.IOException("Malformed chunk terminator");
            }
            return total;
        }
        long expected = parseContentLength(r.header("content-length"));
        if (expected > maxBytes) throw new java.io.IOException("Backup exceeds 50 MB limit");
        if (expected >= 0) {
            long left = expected;
            while (left > 0) {
                int n = r.body.read(buf, 0, (int) Math.min(buf.length, left));
                if (n <= 0) throw new java.io.IOException("Incomplete backup download");
                out.write(buf, 0, n);
                total += n;
                left -= n;
            }
            return total;
        }
        int n;
        while ((n = r.body.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) throw new java.io.IOException("Backup exceeds 50 MB limit");
            out.write(buf, 0, n);
        }
        return total;
    }

    private static String readBackupError(LocalDashboard.Reply r) {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[1024];
            int n;
            while (out.size() < 4096 && (n = r.body.read(buf, 0, Math.min(buf.length, 4096 - out.size()))) > 0) {
                out.write(buf, 0, n);
            }
            byte[] raw = r.chunked() ? LocalDashboard.dechunk(out.toByteArray()) : out.toByteArray();
            String text = new String(raw, StandardCharsets.UTF_8).trim();
            if (text.startsWith("{")) {
                String detail = new JSONObject(text).optString("detail", "");
                if (!detail.isEmpty()) return detail;
            }
            if (!text.isEmpty() && text.length() <= 200) return text;
        } catch (Exception ignored) {
        }
        return "HTTP " + r.status;
    }

    private LocalDashboard.Reply openBackupExport(byte[] payload) throws java.io.IOException {
        LocalDashboard.Reply r = openBackupExportOnce(payload, token(false));
        if (r.status == 401 || r.status == 403) {
            r.close();
            r = openBackupExportOnce(payload, token(true));
        }
        return r;
    }

    private LocalDashboard.Reply openBackupExportOnce(byte[] payload, String tok) throws java.io.IOException {
        try {
            LocalDashboard.Reply r = LocalDashboard.open(
                    LocalDashboard.PORT, HermesService.keys(this), "POST", BACKUP_EXPORT_PATH,
                    tok, payload, "application/gzip, application/json", null, 120000);
            HermesService.restVerified(this);
            return r;
        } catch (LocalDashboard.NotVerified e) {
            unverifiedAnswer(this, e);
            throw e;
        }
    }

    private static JSONObject backupResult(boolean ok, String filename, String location, long sizeBytes, boolean cancelled, String error) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", ok);
            if (filename != null) o.put("filename", filename);
            if (location != null) o.put("location", location);
            if (ok) o.put("sizeBytes", sizeBytes);
            if (cancelled) o.put("cancelled", true);
            if (error != null && !error.isEmpty()) o.put("error", error);
        } catch (Exception ignored) {
        }
        return o;
    }

    private void answerBackup(int id, JSONObject result) {
        final String js = "window.__hmBackup && window.__hmBackup(" + id + "," + JSONObject.quote(result.toString()) + ")";
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    void saveBackupAsync(final int id, final boolean includeKeys, final String appSettingsJson) {
        HTTP_POOL.execute(() -> {
            byte[] payload;
            try {
                JSONObject req = new JSONObject();
                req.put("include_keys", includeKeys);
                if (appSettingsJson != null && !appSettingsJson.trim().isEmpty()) {
                    req.put("settings", new JSONObject(appSettingsJson));
                }
                payload = req.toString().getBytes(StandardCharsets.UTF_8);
            } catch (Exception e) {
                answerBackup(id, backupResult(false, null, null, 0, false, "Invalid settings payload"));
                return;
            }

            try (LocalDashboard.Reply r = openBackupExport(payload)) {
                if (r.status < 200 || r.status >= 300) {
                    answerBackup(id, backupResult(false, null, null, 0, false, readBackupError(r)));
                    return;
                }
                final String filename = sanitizeBackupFilename(r.header("content-disposition"));
                if (Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentResolver cr = getContentResolver();
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, filename);
                    v.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "application/gzip");
                    v.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Hermux");
                    v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri uri = null;
                    try {
                        uri = cr.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                        if (uri == null) throw new java.io.IOException("Couldn't create file in Downloads/Hermux");
                        long written;
                        try (OutputStream out = cr.openOutputStream(uri)) {
                            if (out == null) throw new java.io.IOException("Couldn't open output stream");
                            written = copyBackupStream(r, out, MAX_BACKUP_BYTES);
                            out.flush();
                        }
                        if (written <= 0) throw new java.io.IOException("Empty backup archive");
                        v.clear();
                        v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0);
                        cr.update(uri, v, null, null);
                        answerBackup(id, backupResult(true, filename, "Downloads/Hermux/" + filename, written, false, null));
                    } catch (Exception e) {
                        if (uri != null) {
                            try { cr.delete(uri, null, null); } catch (Exception ignored) { }
                        }
                        answerBackup(id, backupResult(false, filename, null, 0, false,
                                e.getMessage() != null ? e.getMessage() : "Couldn't save backup"));
                    }
                } else {
                    java.io.File temp = new java.io.File(getCacheDir(), "backup-" + id + "-" + System.currentTimeMillis() + ".tar.gz");
                    long written;
                    try (OutputStream out = new java.io.FileOutputStream(temp)) {
                        written = copyBackupStream(r, out, MAX_BACKUP_BYTES);
                        out.flush();
                        if (written <= 0) throw new java.io.IOException("Empty backup archive");
                    } catch (Exception e) {
                        temp.delete();
                        answerBackup(id, backupResult(false, filename, null, 0, false,
                                e.getMessage() != null ? e.getMessage() : "Couldn't save backup"));
                        return;
                    }
                    PendingBackup prev;
                    final PendingBackup next = new PendingBackup(id, temp, filename, written);
                    synchronized (backupLock) {
                        prev = pendingBackup;
                        pendingBackup = next;
                    }
                    if (prev != null) {
                        prev.tempFile.delete();
                        answerBackup(prev.id, backupResult(false, prev.filename, null, 0, true, null));
                    }
                    runOnUiThread(() -> {
                        try {
                            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                                    .addCategory(Intent.CATEGORY_OPENABLE)
                                    .setType("application/gzip")
                                    .putExtra(Intent.EXTRA_TITLE, filename);
                            startActivityForResult(i, REQ_BACKUP_SAVE);
                        } catch (Exception e) {
                            PendingBackup dropped = null;
                            synchronized (backupLock) {
                                if (pendingBackup == next) {
                                    dropped = pendingBackup;
                                    pendingBackup = null;
                                }
                            }
                            if (dropped != null) dropped.tempFile.delete();
                            answerBackup(id, backupResult(false, filename, null, 0, false, "Couldn't open file saver"));
                        }
                    });
                }
            } catch (Exception e) {
                answerBackup(id, backupResult(false, null, null, 0, false,
                        e.getMessage() != null ? e.getMessage() : "Couldn't export backup"));
            }
        });
    }

    private void finishBackupSaf(int result, Intent data) {
        final PendingBackup p;
        synchronized (backupLock) {
            p = pendingBackup;
            pendingBackup = null;
        }
        if (p == null) return;
        final Uri target = result == RESULT_OK && data != null ? data.getData() : null;
        if (target == null) {
            p.tempFile.delete();
            answerBackup(p.id, backupResult(false, p.filename, null, 0, true, null));
            return;
        }
        HTTP_POOL.execute(() -> {
            try (InputStream in = new java.io.FileInputStream(p.tempFile);
                 OutputStream out = getContentResolver().openOutputStream(target)) {
                if (out == null) throw new java.io.IOException("Couldn't open selected file");
                byte[] buf = new byte[65536];
                long written = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();
                answerBackup(p.id, backupResult(true, p.filename, p.filename, written, false, null));
            } catch (Exception e) {
                answerBackup(p.id, backupResult(false, p.filename, null, 0, false,
                        e.getMessage() != null ? e.getMessage() : "Couldn't save backup"));
            } finally {
                p.tempFile.delete();
            }
        });
    }

    // ── Save a UTF-8 text or Markdown file (e.g. chat transcript export) to Downloads/Hermux (API 29+)
    // or a temp cache file + SAF ACTION_CREATE_DOCUMENT (API 26–28). ──

    static String defaultTranscriptFilename() {
        String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US).format(new java.util.Date());
        return "hermux-chat-" + stamp + ".md";
    }

    static String sanitizeDownloadFilename(String rawName) {
        if (rawName != null) {
            String raw = rawName.trim();
            int slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
            if (slash >= 0) raw = raw.substring(slash + 1);
            raw = raw.replaceAll("[^A-Za-z0-9._-]", "_").replaceAll("^\\.+", "");
            if (!raw.isEmpty() && raw.length() <= 120) {
                String low = raw.toLowerCase(java.util.Locale.ROOT);
                if (low.endsWith(".md") || low.endsWith(".txt")) return raw;
            }
        }
        return defaultTranscriptFilename();
    }

    static String sanitizeDownloadMime(String rawMime) {
        if ("text/plain".equalsIgnoreCase(rawMime)) return "text/plain";
        return "text/markdown";
    }

    private void answerDownload(int id, JSONObject result) {
        final String js = "window.__hmDownload && window.__hmDownload(" + id + "," + JSONObject.quote(result.toString()) + ")";
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    void saveDownloadAsync(final int id, final String rawFilename, final String rawMime, final String text) {
        HTTP_POOL.execute(() -> {
            final String filename = sanitizeDownloadFilename(rawFilename);
            final String mime = sanitizeDownloadMime(rawMime);
            if (text == null || text.isEmpty()) {
                answerDownload(id, backupResult(false, filename, null, 0, false, "Nothing to export"));
                return;
            }
            final byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_DOWNLOAD_BYTES) {
                answerDownload(id, backupResult(false, filename, null, 0, false, "Transcript exceeds 10 MB limit"));
                return;
            }
            if (Build.VERSION.SDK_INT >= 29) {
                android.content.ContentResolver cr = getContentResolver();
                android.content.ContentValues v = new android.content.ContentValues();
                v.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, filename);
                v.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime);
                v.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Hermux");
                v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = null;
                try {
                    uri = cr.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new java.io.IOException("Couldn't create file in Downloads/Hermux");
                    try (OutputStream out = cr.openOutputStream(uri)) {
                        if (out == null) throw new java.io.IOException("Couldn't open output stream");
                        out.write(bytes);
                        out.flush();
                    }
                    v.clear();
                    v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0);
                    cr.update(uri, v, null, null);
                    answerDownload(id, backupResult(true, filename, "Downloads/Hermux/" + filename, bytes.length, false, null));
                } catch (Exception e) {
                    if (uri != null) {
                        try { cr.delete(uri, null, null); } catch (Exception ignored) { }
                    }
                    answerDownload(id, backupResult(false, filename, null, 0, false,
                            e.getMessage() != null ? e.getMessage() : "Couldn't save file"));
                }
            } else {
                java.io.File temp = new java.io.File(getCacheDir(), "download-" + id + "-" + System.currentTimeMillis() + ".tmp");
                try (OutputStream out = new java.io.FileOutputStream(temp)) {
                    out.write(bytes);
                    out.flush();
                } catch (Exception e) {
                    temp.delete();
                    answerDownload(id, backupResult(false, filename, null, 0, false,
                            e.getMessage() != null ? e.getMessage() : "Couldn't save file"));
                    return;
                }
                PendingDownload prev;
                final PendingDownload next = new PendingDownload(id, temp, filename, mime, bytes.length);
                synchronized (downloadLock) {
                    prev = pendingDownload;
                    pendingDownload = next;
                }
                if (prev != null) {
                    prev.tempFile.delete();
                    answerDownload(prev.id, backupResult(false, prev.filename, null, 0, true, null));
                }
                runOnUiThread(() -> {
                    try {
                        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                                .addCategory(Intent.CATEGORY_OPENABLE)
                                .setType(mime)
                                .putExtra(Intent.EXTRA_TITLE, filename);
                        startActivityForResult(i, REQ_DOWNLOAD_SAVE);
                    } catch (Exception e) {
                        PendingDownload dropped = null;
                        synchronized (downloadLock) {
                            if (pendingDownload == next) {
                                dropped = pendingDownload;
                                pendingDownload = null;
                            }
                        }
                        if (dropped != null) dropped.tempFile.delete();
                        answerDownload(id, backupResult(false, filename, null, 0, false, "Couldn't open file saver"));
                    }
                });
            }
        });
    }

    private void finishDownloadSaf(int result, Intent data) {
        final PendingDownload p;
        synchronized (downloadLock) {
            p = pendingDownload;
            pendingDownload = null;
        }
        if (p == null) return;
        final Uri target = result == RESULT_OK && data != null ? data.getData() : null;
        if (target == null) {
            p.tempFile.delete();
            answerDownload(p.id, backupResult(false, p.filename, null, 0, true, null));
            return;
        }
        HTTP_POOL.execute(() -> {
            try (InputStream in = new java.io.FileInputStream(p.tempFile);
                 OutputStream out = getContentResolver().openOutputStream(target)) {
                if (out == null) throw new java.io.IOException("Couldn't open selected file");
                byte[] buf = new byte[65536];
                long written = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();
                answerDownload(p.id, backupResult(true, p.filename, p.filename, written, false, null));
            } catch (Exception e) {
                answerDownload(p.id, backupResult(false, p.filename, null, 0, false,
                        e.getMessage() != null ? e.getMessage() : "Couldn't save file"));
            } finally {
                p.tempFile.delete();
            }
        });
    }

    static WebResourceResponse plain(int code, String reason) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, NO_STORE_HEADERS, new java.io.ByteArrayInputStream(EMPTY_BYTES));
    }

    /** GET on the dashboard whose body stays a live stream (the socket closes with it). Like rawHttp: the hello on the
     *  same connection first, then the token with a fresh X-Hermux-Nonce, and the answer's head must carry a valid
     *  X-Hermux-Proof (the body is not covered, so it streams as before); otherwise it is dropped unread. */
    static WebResourceResponse streamGet(Context ctx, String path, String token, String range) throws Exception {
        if (!safeRequest("GET", path)) return plain(400, "Bad Request");
        LocalDashboard.Reply r;
        try {
            r = LocalDashboard.open(LocalDashboard.PORT, HermesService.keys(ctx), "GET", path, token, null, null, range, 60000);
            HermesService.restVerified(ctx);
        } catch (LocalDashboard.NotVerified e) {
            unverifiedAnswer(ctx, e);
            throw e;
        }
        try {
            int code = r.status;
            String reason = !r.reason.isEmpty() ? r.reason : (code == 206 ? "Partial Content" : "OK");
            String ct = r.header("content-type");
            String type = ct != null ? ct.split(";")[0].trim() : "application/octet-stream";
            if (code < 200 || code >= 300) {
                r.close();
                return plain(code, code == 404 ? "Not Found" : "Error");
            }
            InputStream stream = r.chunked() ? new LocalDashboard.ChunkedInputStream(r.body) : r.body;
            return new WebResourceResponse(type, null, code, reason, LocalDashboard.mediaHeaders(r), stream);
        } catch (Exception e) {
            r.close();
            throw e;
        }
    }

    static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        byte[] buf = new byte[32768];
        int r;
        while ((r = in.read(buf)) > 0) all.write(buf, 0, r);
        return all.toByteArray();
    }

    static byte[] dechunk(byte[] b) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int i = 0;
        while (i < b.length) {
            int eol = i;
            while (eol + 1 < b.length && !(b[eol] == 13 && b[eol + 1] == 10)) eol++;
            String hex = new String(b, i, eol - i, StandardCharsets.ISO_8859_1).split(";")[0].trim();
            int n;
            try { n = Integer.parseInt(hex, 16); } catch (Exception e) { break; }
            if (n == 0) break;
            out.write(b, eol + 2, Math.min(n, b.length - eol - 2));
            i = eol + 2 + n + 2;
        }
        return out.toByteArray();
    }

    /** Runs a command in Debian from a Termux shell: ~/bin/hermes-debian knows proot-distro and chroot-distro; an older
     *  install without it is proot-distro. */
    static final String DEBIAN = "$( [ -x ~/bin/hermes-debian ] && echo ~/bin/hermes-debian || echo proot-distro login debian -- )";

    /** Map a path Hermes sees (Debian) to one Termux can open (proot-distro; hermes-debian --open handles both). */
    static String hostPath(String p) {
        if (p.startsWith("/root/") || p.equals("/root"))
            return "/data/data/com.termux/files/usr/var/lib/proot-distro/containers/debian/rootfs" + p;
        if (p.startsWith("/sdcard")) return "/storage/emulated/0" + p.substring(7);
        return p;
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        visible = true;
        needsResumePaint = true;
        handler.removeCallbacks(sleepPage);
        // Back in the app on the chat that was open: it is seen now (no chat switch tells the service that).
        String shown = HermesService.lastShownChat;
        if (shown != null) {
            HermesService.openChat = shown;
            HermesService.seen(shown);
        }
        if (!HermesService.running) HermesService.start(this);
        HermesService.ensureListening(); // its port not open: try again now (rate-limited)
        pushLocalAlert(); // the current state, none included: a page that missed a push (or kept a stale one) catches up
        // Pinned approval popups: the in-app sheet takes over, so none can be left stuck.
        if (HermesService.approvalNotifPosted) {
            HermesService.approvalNotifPosted = false;
            NotificationManager nm = getSystemService(NotificationManager.class);
            for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications())
                if (n.getId() == 2 && n.getTag() != null && n.getTag().startsWith("approval:")) nm.cancel(n.getTag(), 2);
        }
        HermesService.BgApp b = HermesService.bgApp;
        String bgJson = b == null ? "null" : b.pageJson();
        boolean bgChanged = !bgJson.equals(lastPushedBgJson);
        if (bgChanged) {
            lastPushedBgJson = bgJson;
            resetBgFrameCache();
        }
        if (web != null) {
            web.evaluateJavascript(
                    "window.hermesResume && window.hermesResume();"
                            + "window.hermesSetupChanged && window.hermesSetupChanged();"
                            + (bgChanged ? "window.__hmBg && window.__hmBg(" + bgJson + ");" : ""),
                    null);
            nudgeWebViewPaint(false);
        }
        deliverShortcut(); // the assist gesture's Live mode, held back while the phone was locked
        ensureInstallReceivers();
        resumeHelperInstall();
        resumeUpdateInstall();
        showUpdatePrompt();
        handler.post(() -> {
            if (!isFinishing() && !isDestroyed()) DevTools.recheck(MainActivity.this);
        }); // out of time, or Developer options turned off meanwhile: off
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus) {
            needsResumePaint = true;
        } else if (visible && needsResumePaint) {
            nudgeWebViewPaint(true);
        }
    }

    /**
     * Chromium WebView reclaims its DrawFunctor/SkiaOutputSurfaceImpl after 10 s hidden (FUNCTOR_RECLAIM_DELAY_MS),
     * and OEM power managers may idle the renderer while the screen is off. The first Activity draw on return can
     * paint only the base background color (#000000 in OLED dark) before tiles are re-rasterized, leaving a black
     * screen until the next tap or DOM change. Requesting a layout pass plus a postVisualStateCallback barrier forces
     * Blink to commit a fresh CompositorFrame and invalidates the WebView after that frame is ready to draw.
     */
    private void nudgeWebViewPaint(boolean triggerJs) {
        final WebView w = web;
        if (w == null || !visible || isFinishing() || isDestroyed()) return;
        w.requestLayout();
        w.postInvalidateOnAnimation();
        if (triggerJs) {
            w.evaluateJavascript("window.__hmRepaint && window.__hmRepaint()", null);
        }
        final long seq = ++visualStateSeq;
        w.postVisualStateCallback(seq, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                if (requestId != visualStateSeq || !visible || web != w || isFinishing() || isDestroyed()) return;
                if (hasWindowFocus()) needsResumePaint = false;
                w.invalidate();
                w.postInvalidateOnAnimation();
                if (root != null) root.postInvalidateOnAnimation();
            }
        });
    }

    private String lastPushedBgJson;
    private final Object bgFrameLock = new Object();
    private byte[] lastBgFrameBytes;
    private String lastBgFrameTs;
    private int lastBgFramePort;
    private int lastBgFrameW;
    private String lastBgFrameSession;
    private String lastBgFramePkg;

    private void resetBgFrameCache() {
        synchronized (bgFrameLock) {
            lastBgFrameBytes = null;
            lastBgFrameTs = null;
        }
    }

    /** The setup flow re-checks (a permission dialog or a settings page may have changed something). */
    void setupChanged() {
        if (web != null) web.evaluateJavascript("window.hermesSetupChanged && window.hermesSetupChanged()", null);
    }

    /** Tell the page which app Hermes drives in the background (state without port/token) or null. Any thread. */
    void pushBg() {
        HermesService.BgApp b = HermesService.bgApp;
        final String bgJson = b == null ? "null" : b.pageJson();
        resetBgFrameCache();
        runOnUiThread(() -> {
            lastPushedBgJson = bgJson;
            if (web != null) web.evaluateJavascript("window.__hmBg && window.__hmBg(" + bgJson + ")", null);
        });
    }

    /** The largest answer taken from the background host (a frame of the hidden display). */
    static final int BG_MAX_ANSWER = 4_000_000;

    /**
     * One request to the background host on 127.0.0.1. When the plugin started it with local authentication
     * ({@code BgApp.mac}), the host is verified first (LocalClient, role bghost, its per-start token as the key) and the
     * request goes signed on that same connection; nothing is sent to a host that doesn't prove the token. An older
     * plugin's host (no local authentication) gets nothing at all. Never in the URL, never logged.
     */
    static byte[] bgRequest(HermesService.BgApp b, String method, String path, int[] status) throws Exception {
        return bgRequest(b, method, path, status, null);
    }

    static byte[] bgRequest(HermesService.BgApp b, String method, String path, int[] status, String[] frameTsOut) throws Exception {
        if (b.mac) {
            byte[] body = "POST".equals(method) ? "{}".getBytes(StandardCharsets.US_ASCII) : null;
            try (LocalClient.Session s = LocalClient.open("bghost", b.port, LocalClient.single(b.token))) {
                LocalClient.Answer a = s.request(method, path, body, BG_MAX_ANSWER);
                status[0] = a.status;
                if (frameTsOut != null && frameTsOut.length > 0) frameTsOut[0] = a.frameTs;
                return a.body;
            } catch (LocalClient.Unverified u) {
                HermesService svc = HermesService.instance;
                if (svc != null) HermesService.noteUnverified(svc, "bghost", u.why);
                throw u;
            }
        }
        // An older plugin's host (no "auth":"mac") never gets here: LocalClient.bgMode gives it no BgApp, so nothing
        // (the token, taps, typed text) goes to a host that hasn't proved the token.
        throw new java.io.IOException("not verified");
    }

    /** Dark icons on light bars and the reverse, decided from the page background. */
    void setBarIcons(int bg) {
        boolean lightBg = (0.299 * Color.red(bg) + 0.587 * Color.green(bg) + 0.114 * Color.blue(bg)) > 153;
        if (Build.VERSION.SDK_INT < 30) { // getInsetsController is API 30; the old flags do the same
            View d = getWindow().getDecorView();
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            d.setSystemUiVisibility(lightBg ? d.getSystemUiVisibility() | flags : d.getSystemUiVisibility() & ~flags);
            return;
        }
        int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        try {
            android.view.WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) c.setSystemBarsAppearance(lightBg ? mask : 0, mask);
        } catch (RuntimeException ignored) {
            // icon colours are cosmetic: never let them take the app down
        }
    }

    /** The phone switched light/dark or font size: keep the WebView's own zoom at 100 % and let the page
     *  re-resolve the "System" theme and "Phone default" text size without restarting the activity. */
    @Override
    public void onConfigurationChanged(android.content.res.Configuration cfg) {
        super.onConfigurationChanged(cfg);
        if (cfg != null && cfg.fontScale > 0) currentFontScale = cfg.fontScale;
        if (web != null) {
            if (web.getSettings().getTextZoom() != 100) web.getSettings().setTextZoom(100);
            web.evaluateJavascript(
                    "window.__hmSystemTheme && window.__hmSystemTheme(); window.__hmPhoneTextScale && window.__hmPhoneTextScale()",
                    null);
        }
    }

    @Override
    protected void onPause() {
        foreground = false;
        visible = false;
        needsResumePaint = true;
        HermesService.openChat = null; // nothing is on screen any more: a chat finishing now counts as unseen
        PhoneDataRoute.flushChats(); // write the record of chats that read phone data now (its saves are batched)
        voice.cancelListening(); // never leave the microphone open in the background
        stt.release(); // nor an on-device speech model in memory
        // The open chat was seen until now: messages that arrive meanwhile get "New Messages" on return.
        if (web != null) web.evaluateJavascript("window.hermesPause && window.hermesPause()", null);
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (fullView != null) {
            leaveFullscreen();
            return;
        }
        web.evaluateJavascript("(window.hermesBack && window.hermesBack()) ? 'y' : 'n'", v -> {
            if (!"\"y\"".equals(v)) moveTaskToBack(true);
        });
    }

    // ---- A video player in fullscreen: its view covers the page, without the system bars, turning with the phone ----
    View fullView;
    WebChromeClient.CustomViewCallback fullCallback;

    void enterFullscreen(View view, WebChromeClient.CustomViewCallback cb) {
        fullView = view;
        fullCallback = cb;
        view.setBackgroundColor(Color.BLACK);
        root.setBackgroundColor(Color.BLACK);
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);
        systemBars(false);
    }

    /** From Back, or from the player's own button. Safe to call twice: the callback tells the page, which may call back. */
    void leaveFullscreen() {
        View view = fullView;
        if (view == null) return;
        WebChromeClient.CustomViewCallback cb = fullCallback;
        fullView = null;
        fullCallback = null;
        root.removeView(view);
        root.setBackgroundColor(getSharedPreferences("hm", MODE_PRIVATE).getInt("bg", Color.parseColor("#0E1115")));
        setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        systemBars(true);
        if (cb != null) cb.onCustomViewHidden();
    }

    @SuppressWarnings("deprecation")
    private void systemBars(boolean show) {
        if (Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (show) c.show(WindowInsets.Type.systemBars());
            else {
                c.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(show ? View.SYSTEM_UI_FLAG_VISIBLE
                    : View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    /** Composer → Camera (`<input capture>`): the camera app writes a full-size photo into our cache. */
    boolean takePhoto() {
        try {
            java.io.File dir = CameraProvider.dir(this);
            java.io.File[] old = dir.listFiles();
            if (old != null) for (java.io.File f : old) f.delete(); // the page already read the last one
            cameraFile = new java.io.File(dir, "photo-" + System.currentTimeMillis() + ".jpg");
            Uri out = CameraProvider.uriFor(cameraFile);
            Intent i = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(android.provider.MediaStore.EXTRA_OUTPUT, out)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            i.setClipData(ClipData.newRawUri("photo", out)); // carries the grant to the camera app
            startActivityForResult(i, REQ_CAMERA);
            return true;
        } catch (Exception e) {
            cameraFile = null;
            return false; // no camera app: fall back to the normal picker
        }
    }

    // ---- Settings → About → Remote debugging (DevTools): only a NATIVE dialog + the phone's screen-lock screen turn it on ----
    private android.app.AlertDialog devtoolsDialog;
    private boolean devtoolsPending = false;

    /** Page asked to open the confirmation (Bridge.openRemoteDebugging). Main thread. Nothing is turned on here. */
    void askRemoteDebugging() {
        if (!foreground || isFinishing() || devtoolsPending) return;
        if (devtoolsDialog != null && devtoolsDialog.isShowing()) return;
        if (DevTools.isOn() || !DevTools.developerOptionsOn(this)) return;
        devtoolsDialog = new android.app.AlertDialog.Builder(this)
                .setTitle("Turn on remote debugging?")
                .setMessage("A computer connected to this phone will be able to read and control Hermux, including your chats, for 60 minutes. You will be asked for your screen lock. Only continue if you started this yourself.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Continue", (d, w) -> askScreenLock())
                .show();
    }

    private void askScreenLock() {
        if (!DevTools.hasScreenLock(this)) {
            android.widget.Toast.makeText(this, "Set a screen lock first", android.widget.Toast.LENGTH_LONG).show();
            return;
        }
        try {
            android.app.KeyguardManager km = getSystemService(android.app.KeyguardManager.class);
            Intent i = km.createConfirmDeviceCredentialIntent("Turn on remote debugging", "Confirm it is you");
            if (i == null) {
                android.widget.Toast.makeText(this, "Set a screen lock first", android.widget.Toast.LENGTH_LONG).show();
                return;
            }
            devtoolsPending = true;
            startActivityForResult(i, REQ_DEVTOOLS);
        } catch (Exception e) {
            devtoolsPending = false;
        }
    }

    /** The page re-reads the remote-debugging state (a fixed script, no data). */
    void devtoolsChanged() {
        if (web != null && pageReady) web.evaluateJavascript("window.dispatchEvent(new Event('hm-devtools'))", null);
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req == REQ_BACKUP_SAVE) {
            finishBackupSaf(result, data);
            return;
        }
        if (req == REQ_DOWNLOAD_SAVE) {
            finishDownloadSaf(result, data);
            return;
        }
        if (req == REQ_STT_FILES) {
            java.util.ArrayList<Uri> uris = new java.util.ArrayList<>();
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null)
                    for (int k = 0; k < data.getClipData().getItemCount(); k++) uris.add(data.getClipData().getItemAt(k).getUri());
                else if (data.getData() != null) uris.add(data.getData());
            }
            stt.addFromFiles(uris);
            return;
        }
        if (ApprovalLock.isOurs(req)) {
            ApprovalLock.onResult(this, req, result);
            return;
        }
        if (req == REQ_DEVTOOLS) {
            boolean asked = devtoolsPending;
            devtoolsPending = false;
            if (asked && result == RESULT_OK) DevTools.turnOn(this);
            return;
        }
        if (req == REQ_CAMERA && fileCallback != null) {
            java.io.File f = cameraFile;
            cameraFile = null;
            boolean got = result == RESULT_OK && f != null && f.length() > 0;
            fileCallback.onReceiveValue(got ? new Uri[]{Uri.fromFile(f)} : null);
            fileCallback = null;
            return;
        }
        if (req == REQ_FILES && fileCallback != null) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    uris = new Uri[n];
                    for (int k = 0; k < n; k++) uris[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
            return;
        }
        super.onActivityResult(req, result, data);
    }


    final LocalStt stt = new LocalStt(this); // before voice, which uses it
    final Voice voice = new Voice(this);

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        ApprovalLock.activityGone(this);
        PhoneDataGrants.fullAccess("", false); // the page that set a Full access pass is gone with the activity
        phoneDataGen++;
        phoneDataBusy = false; // a change waiting on Android's permission dialog is dropped: nothing is stored
        phoneDataKind = null;
        // This instance's install receivers go with it; a recreated activity registers its own (ensureInstallReceivers).
        // The in-flight install's facts are static, so the new instance carries on instead of starting a second session.
        if (probeReceiver != null) {
            try { unregisterReceiver(probeReceiver); } catch (Exception ignored) { }
            probeReceiver = null;
            probeReceiverOn = false;
        }
        if (helperReceiver != null) {
            try { unregisterReceiver(helperReceiver); } catch (Exception ignored) { }
            helperReceiver = null;
            helperReceiverOn = false;
        }
        if (updateReceiver != null) {
            try { unregisterReceiver(updateReceiver); } catch (Exception ignored) { }
            updateReceiver = null;
            updateReceiverOn = false;
        }
        voice.destroy();
        stt.destroy();
        synchronized (backupLock) {
            if (pendingBackup != null) {
                pendingBackup.tempFile.delete();
                pendingBackup = null;
            }
        }
        synchronized (downloadLock) {
            if (pendingDownload != null) {
                pendingDownload.tempFile.delete();
                pendingDownload = null;
            }
        }
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            web.stopLoading();
            if (root != null) root.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // The bridge object is injected into EVERY frame of the WebView, including sandboxed iframes that show
    // untrusted HTML (the canvas). So every call needs a per-page-load secret that only the app's own page
    // receives, once, through handshake(). Frames that merely see the object can't use it.
    // Making the next key (UI thread) and handing one out (JavaBridge thread) share BridgeKey's lock.
    private final BridgeKey pageKey = new BridgeKey();

    void newBridgeKey() {
        byte[] b = new byte[24];
        new java.security.SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        pageKey.next(sb.toString());
        new java.security.SecureRandom().nextBytes(b);
        StringBuilder mk = new StringBuilder();
        for (byte x : b) mk.append(String.format("%02x", x));
        mediaKey = mk.toString();
    }

    /** Wide screens: while the web shows the canvas pull tab at the right edge, keep Android's Back gesture off the
     *  24 x 200 dp strip behind it (Android's per-edge limit is 200 dp), so a swipe from there reaches the page. The
     *  rest of the edge keeps Back. The rect follows rotations and resizes. */
    boolean edgeGrab, edgeGrabHooked;

    void applyEdgeGrab() {
        if (Build.VERSION.SDK_INT < 29 || web == null) return; // setSystemGestureExclusionRects is API 29; older Android has no edge gesture
        if (!edgeGrabHooked) {
            edgeGrabHooked = true;
            web.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> applyEdgeGrab());
        }
        java.util.List<Rect> rects = new java.util.ArrayList<>();
        if (edgeGrab) {
            float d = getResources().getDisplayMetrics().density;
            int w = web.getWidth(), h = web.getHeight();
            int gw = Math.round(24 * d), gh = Math.min(h, Math.round(200 * d));
            int top = (h - gh) / 2;
            rects.add(new Rect(w - gw, top, w, top + gh));
        }
        web.setSystemGestureExclusionRects(rects);
    }

    boolean ok(String key) {
        return pageKey.matches(key);
    }

    // ---- In-app update: download the release APK from this project's GitHub releases, check it, hand it to the system installer ----
    static final String UPDATE_ACTION = "com.omarqaterge.hermesmobile.UPDATE_RESULT";
    /** The update's phase, process-wide, until Android answers (not until the commit returns). */
    static InstallPhase.Phase updatePhase = InstallPhase.Phase.IDLE;
    static volatile int updateSession = -1;
    /** The nonce the current update's results must carry, as helperAwaited. */
    static final LocalAuth.Awaited updateAwaited = new LocalAuth.Awaited();
    /** When the update's session commit returned (SystemClock.elapsedRealtime); with InstallPhase.promptLost. */
    static volatile long updateCommittedAt;
    boolean updateReceiverOn;

    static synchronized InstallPhase.Phase updatePhase() { return updatePhase; }

    static synchronized InstallPhase.Phase updateEvent(InstallPhase.Event e) {
        updatePhase = InstallPhase.next(updatePhase, e);
        if (updatePhase == InstallPhase.Phase.IDLE) updateSession = -1;
        return updatePhase;
    }
    /** The update's "Install" prompt, waiting for the app to be on screen (main thread). */
    static Intent updateConfirm;
    /** The prompt kept until Android's final answer, so a second tap can open it again. */
    static Intent updateConfirmKept;

    void abandonUpdateSession() {
        int id = updateSession;
        if (id < 0) return;
        try {
            getPackageManager().getPackageInstaller().abandonSession(id);
        } catch (Exception ignored) { // already finished or gone
        }
    }

    void showUpdatePrompt() {
        Intent i = updateConfirm;
        updateConfirm = null;
        if (i == null) return;
        try {
            startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            updateEvent(InstallPhase.Event.PROMPT_OPENED);
        } catch (Exception e) {
            abandonUpdateSession();
            updateEvent(InstallPhase.Event.FAILED);
            updateState("error", 0, "Couldn't open the installer.");
        }
    }

    /** A recreated activity has no receivers: register them again when an install is still in flight. */
    void ensureInstallReceivers() {
        try {
            if (helperWhich != null && !helperReceiverOn) registerHelperReceiver();
            if (InstallPhase.hasSession(updatePhase()) && !updateReceiverOn) registerUpdateReceiver();
        } catch (Exception ignored) {
        }
    }

    /** onResume: a committed update whose session Android dropped without an answer is over; let the next tap start. */
    void resumeUpdateInstall() {
        if (!InstallPhase.hasSession(updatePhase()) || updateSession < 0) return;
        if (InstallPhase.promptLost(updatePhase(), android.os.SystemClock.elapsedRealtime() - updateCommittedAt)) {
            abandonUpdateSession();
            updateConfirm = null;
            updateConfirmKept = null;
            updateEvent(InstallPhase.Event.SESSION_GONE);
            updateState("error", 0, "Install failed.");
            return;
        }
        android.content.pm.PackageInstaller.SessionInfo si = null;
        try {
            si = getPackageManager().getPackageInstaller().getSessionInfo(updateSession);
        } catch (Exception ignored) {
        }
        if (si == null) {
            updateConfirm = null;
            updateConfirmKept = null;
            updateEvent(InstallPhase.Event.SESSION_GONE);
        }
    }

    /** Only this project's release assets (https), nothing else is ever downloaded and installed. */
    static boolean updateUrlOk(Uri u) {
        return u != null && UpdateUrl.ok(u.getScheme(), u.getHost(), u.getPath());
    }

    void updateState(String state, int pct, String msg) {
        String js = "window.hermesUpdate && window.hermesUpdate(" + JSONObject.quote(state) + "," + pct + "," + JSONObject.quote(msg == null ? "" : msg) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    /** The "update available" notification carries the release APK URL; startUpdate re-checks that it is official. */
    void startUpdateFromIntent(Intent in) {
        String url = in == null ? null : in.getStringExtra("updateUrl");
        if (url == null) return;
        in.removeExtra("updateUrl");
        startUpdate(url);
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(android.content.pm.PackageInfo p) {
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    void startUpdate(String url) {
        Uri u = Uri.parse(url == null ? "" : url);
        if (!updateUrlOk(u)) { updateState("error", 0, "That isn't an official Hermux download."); return; }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            updateState("permission", 0, "Allow Hermux to install updates, then tap Update again.");
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                } catch (Exception ignored) {
                }
            });
            return;
        }
        synchronized (MainActivity.class) {
            InstallPhase.Retry r = InstallPhase.retry(updatePhase, android.os.SystemClock.elapsedRealtime() - updateCommittedAt);
            if (r == InstallPhase.Retry.START && updatePhase != InstallPhase.Phase.IDLE) {
                // Committed, but Android's prompt never reached a receiver: abandon that session and start fresh.
                abandonUpdateSession();
                updateConfirm = null;
                updateConfirmKept = null;
                updateEvent(InstallPhase.Event.SESSION_GONE);
            }
            if (r == InstallPhase.Retry.SHOW_PROMPT) {
                // Android's prompt is already waiting or was shown: open it again, never a second session.
                updateConfirm = updateConfirmKept;
                runOnUiThread(this::showUpdatePrompt);
                return;
            }
            if (r == InstallPhase.Retry.WAIT) return; // downloading or committed: one at a time
            updateEvent(InstallPhase.Event.REQUEST);
        }
        new Thread(() -> {
            try {
                java.io.File dir = new java.io.File(getCacheDir(), "update");
                dir.mkdirs();
                java.io.File apk = new java.io.File(dir, "hermes-mobile.apk");
                updateState("downloading", 0, "");
                download(u, apk, MainActivity::githubHost, pct -> updateState("downloading", pct, ""));
                // Must be this app, newer than what is installed (UpdateVersion). The installer also refuses a different signing key.
                android.content.pm.PackageInfo got = getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), 0);
                android.content.pm.PackageInfo mine = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (got == null || !getPackageName().equals(got.packageName)) throw new Exception("The download isn't a Hermux app file.");
                String no = UpdateVersion.refusal(versionCode(got), got.versionName, versionCode(mine), mine.versionName);
                if (no != null) throw new Exception(no);
                updateState("installing", 100, "");
                commitInstall(apk);
                updateCommittedAt = android.os.SystemClock.elapsedRealtime();
                updateEvent(InstallPhase.Event.COMMIT_RETURNED);
            } catch (Throwable e) { // an Error too: the phase must not stay set
                abandonUpdateSession();
                updateEvent(InstallPhase.Event.FAILED);
                updateState("error", 0, e.getMessage() == null ? "Update failed." : e.getMessage());
            }
        }, "hm-update").start();
    }

    /** https download with a redirect host allowlist and a 150 MB cap; pct gets the progress (0-100). */
    void download(Uri start, java.io.File out, java.util.function.Predicate<String> hostOk, java.util.function.IntConsumer pct) throws Exception {
        URL url = new URL(start.toString());
        if (!"https".equals(url.getProtocol()) || !hostOk.test(url.getHost())) throw new Exception("Download failed (unexpected host).");
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) url.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("Download failed (redirect).");
                URL next = new URL(url, loc);
                String h = next.getHost();
                if (!"https".equals(next.getProtocol()) || !hostOk.test(h))
                    throw new Exception("Download failed (unexpected host).");
                url = next;
                continue;
            }
            if (code != 200) { c.disconnect(); throw new Exception("Download failed (HTTP " + code + ")."); }
            long total = c.getContentLengthLong();
            if (total > 150L * 1024 * 1024) { c.disconnect(); throw new Exception("Download is too large."); }
            long done = 0;
            int lastPct = -1;
            try (InputStream in = new BufferedInputStream(c.getInputStream()); java.io.FileOutputStream fo = new java.io.FileOutputStream(out)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    fo.write(buf, 0, n);
                    done += n;
                    if (done > 150L * 1024 * 1024) throw new Exception("Download is too large.");
                    int p = total > 0 ? (int) (done * 100 / total) : 0;
                    if (p != lastPct) { lastPct = p; pct.accept(p); }
                }
            } finally {
                c.disconnect();
            }
            return;
        }
        throw new Exception("Download failed (too many redirects).");
    }

    void registerUpdateReceiver() {
        MainActivity t = liveInstance();
        if (t != null) t.registerUpdateReceiverHere();
    }

    void registerUpdateReceiverHere() {
        if (!updateReceiverOn) {
            android.content.BroadcastReceiver rx = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent in) {
                    if (!installResult(updateAwaited, in)) return; // not this update's session
                    int st = in.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -1);
                    if (st == android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
                        Intent confirm = in.getParcelableExtra(Intent.EXTRA_INTENT);
                        if (confirm != null) {
                            // Android blocks opening it from the background: the user left during the download, so it
                            // opens when the app is back on screen (onResume).
                            updateConfirm = confirm;
                            updateConfirmKept = confirm;
                            updateEvent(InstallPhase.Event.PROMPT_ARRIVED);
                            if (foreground) showUpdatePrompt();
                        }
                    } else {
                        updateAwaited.clear(); // the final answer: nothing more is awaited for this session
                        updateConfirm = null;
                        updateConfirmKept = null;
                        updateEvent(InstallPhase.Event.ANSWERED);
                        if (st == android.content.pm.PackageInstaller.STATUS_SUCCESS) return;
                        String m = in.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE);
                        updateState("error", 0, st == android.content.pm.PackageInstaller.STATUS_FAILURE_ABORTED ? "Update cancelled." : (m == null ? "Install failed." : m));
                    }
                }
            };
            updateReceiver = rx;
            IntentFilter f = new IntentFilter(UPDATE_ACTION);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(rx, f, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(rx, f);
            updateReceiverOn = true;
        }
    }

    void commitInstall(java.io.File apk) throws Exception {
        registerUpdateReceiver();
        android.content.pm.PackageInstaller pi = getPackageManager().getPackageInstaller();
        int id = pi.createSession(new android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL));
        updateSession = id;
        try (android.content.pm.PackageInstaller.Session ses = pi.openSession(id)) {
            try (InputStream in = new java.io.FileInputStream(apk); OutputStream o = ses.openWrite("hermes-mobile.apk", 0, apk.length())) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                ses.fsync(o);
            }
            PendingIntent pend = PendingIntent.getBroadcast(this, id, new Intent(UPDATE_ACTION).setPackage(getPackageName())
                            .putExtra(PluginSync.NONCE_EXTRA, updateAwaited.arm()),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            ses.commit(pend.getIntentSender());
        }
    }

    final class Bridge {
        /** First caller after a page load gets the key (the app's own script runs first); later callers get nothing. */
        @JavascriptInterface
        public String handshake() {
            return pageKey.take();
        }

        @JavascriptInterface
        public void speak(String key, String text, String cfg) {
            if (!ok(key)) return;
            runOnUiThread(() -> voice.speak(text, cfg));
        }

        /** Settings → About → Remote debugging: asks the SHELL to show its own confirmation. It turns nothing on (that
         *  needs the phone's screen lock, handled in native code); no bridge method can turn remote debugging on. */
        @JavascriptInterface
        public void openRemoteDebugging(String key) {
            if (!ok(key)) return;
            runOnUiThread(MainActivity.this::askRemoteDebugging);
        }

        /** {"available":bool,"on":bool,"minutesLeft":int}: read-only. */
        @JavascriptInterface
        public String remoteDebuggingState(String key) {
            if (!ok(key)) return "";
            return DevTools.stateJson(MainActivity.this);
        }

        /** Turning off is always safe. (A test build keeps debugging on regardless.) */
        @JavascriptInterface
        public void turnOffRemoteDebugging(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> DevTools.turnOff(MainActivity.this));
        }

        /** Read-aloud mode for the background service: {"global":bool,"sessions":{id:bool},"tts":{…}}. */
        @JavascriptInterface
        public void setReadAloud(String key, String json) {
            if (!ok(key)) return;
            if (json == null || json.length() > 200_000) return;
            try {
                new JSONObject(json); // must be valid JSON
            } catch (Exception e) {
                return;
            }
            getSharedPreferences("hm", MODE_PRIVATE).edit().putString("readaloud", json).apply();
        }

        /** Whether Hermux is the phone's digital assistant app (the assist gesture opens Live mode). */
        @JavascriptInterface
        public boolean isAssistant(String key) {
            if (!ok(key)) return false;
            if (Build.VERSION.SDK_INT < 29) return false;
            try {
                android.app.role.RoleManager rm = getSystemService(android.app.role.RoleManager.class);
                return rm != null && rm.isRoleHeld(android.app.role.RoleManager.ROLE_ASSISTANT);
            } catch (Exception e) {
                return false;
            }
        }

        /** Settings → Phone assistant → "Talk to Hermes on the lock screen": kept in the preferences, so the assist
         *  gesture knows it before the page loads (after a reboot, from the lock screen). */
        @JavascriptInterface
        public void setLockAssist(String key, boolean on) {
            if (!ok(key)) return;
            getSharedPreferences("hm", MODE_PRIVATE).edit().putBoolean("lockAssist", on).apply();
        }

        /** Allow on an approval (ApprovalLock): asks for the biometric or screen lock unless this live session (`runtime`,
         *  the approval's Hermes runtime id) is already confirmed or the setting is off, then calls
         *  window.hermesApprovalConfirm(id, "ok" | "cancel" | "nolock"). An "ok" is filed under that runtime id only. */
        @JavascriptInterface
        public void confirmApproval(String key, int id, String runtime, String what) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                java.util.function.Consumer<String> done = r -> {
                    if (web != null) web.evaluateJavascript("window.hermesApprovalConfirm && window.hermesApprovalConfirm(" + id + ",'" + r + "')", null);
                };
                if (!foreground || isFinishing()) done.accept("cancel"); // a prompt needs the app on screen
                else ApprovalLock.ask(MainActivity.this, runtime, what == null ? "" : what, done);
            });
        }

        /** A setting that asks on every change (ApprovalLock.askAlways): always asks for the biometric or screen lock, then
         *  calls window.hermesApprovalConfirm(id, "ok" | "cancel" | "nolock"). */
        @JavascriptInterface
        public void confirmIdentity(String key, int id, String what) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                java.util.function.Consumer<String> done = r -> {
                    if (web != null) web.evaluateJavascript("window.hermesApprovalConfirm && window.hermesApprovalConfirm(" + id + ",'" + r + "')", null);
                };
                if (!foreground || isFinishing()) done.accept("cancel"); // a prompt needs the app on screen
                else ApprovalLock.askAlways(MainActivity.this, what == null ? "" : what, done);
            });
        }

        /** Settings → Phone data for the agent: JSON of booleans (PhoneData.stateJson). */
        @JavascriptInterface
        public String phoneDataState(String key) {
            if (!ok(key)) return "";
            return PhoneData.stateJson(MainActivity.this);
        }

        /** Turns a phone-data switch ("master" or a kind) on or off, then calls window.hermesPhoneData(id, "ok" | "cancel" | "nolock" |
         *  "denied" | "blocked"). Off is immediate and never touches permissions. On always asks for the screen lock here in the shell
         *  (no page path skips it), then for the kind's Android permission. */
        @JavascriptInterface
        public void phoneDataSet(String key, int id, String kind, boolean on) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                if (kind == null || !PhoneData.isSwitch(kind)) {
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
                } else if (!on) {
                    phoneDataGen++; // an on still in flight now stores nothing
                    PhoneData.setSwitch(MainActivity.this, kind, false);
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'ok')", null);
                } else if (!PhoneData.READY) {
                    // the feature is not switched on in this build: no prompt, nothing stored
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
                } else {
                    phoneDataTurnOn(id, kind);
                }
            });
        }

        /** Opens Android's settings page for this app (for a permission Android won't ask for again). */
        @JavascriptInterface
        public void phoneDataOpenSettings(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                } catch (Exception ignored) {
                    // no settings app to open
                }
            });
        }

        /** The user tapped Allow on a phone-data approval text: PhoneDataGrants.issue. */
        @JavascriptInterface
        public boolean phoneDataGrant(String key, String description) {
            return ok(key) && PhoneDataGrants.issue(description);
        }

        /** The user moved this chat (its live session id, the page's runtimeId) in or out of Full access: PhoneDataGrants.fullAccess. */
        @JavascriptInterface
        public void phoneDataFullAccess(String key, String session, boolean on) {
            if (!ok(key)) return;
            PhoneDataGrants.fullAccess(session, on);
        }

        /** The page says whether the chat on screen has read phone data: while true, RemoteGuard refuses every request to the internet. */
        @JavascriptInterface
        public void remoteBlock(String key, boolean on) {
            if (!ok(key)) return;
            RemoteGuard.setBlocked(on);
        }

        /** Did a read request for this chat id (the live session, the stored chat or an ancestor) ever reach the app? The page asks before it draws a chat. */
        @JavascriptInterface
        public boolean phoneDataTainted(String key, String id) {
            return ok(key) && PhoneDataRoute.chats(MainActivity.this).contains(id);
        }

        /** Has any read request ever been recorded (or lost to overflow)? For a saved document whose chat is unknown. */
        @JavascriptInterface
        public boolean phoneDataAnyRead(String key) {
            return ok(key) && PhoneDataRoute.chats(MainActivity.this).any();
        }

        /** Did the record overflow (a flood of read requests filled it)? Then every chat counts as having read until the user clears it in Settings. */
        @JavascriptInterface
        public boolean phoneDataOverflowed(String key) {
            return ok(key) && PhoneDataRoute.chats(MainActivity.this).overflowed();
        }

        /** Was an id ever dropped because even the largest record was full? Then every chat counts as having read until Forget. */
        @JavascriptInterface
        public boolean phoneDataLost(String key) {
            return ok(key) && PhoneDataRoute.chats(MainActivity.this).lost();
        }

        /** Settings → Phone data: forget the record of chats that read (they lose their protection) and the overflow flag. Asks for the screen lock here; answers window.hermesPhoneData(id, "ok" | "cancel" | "nolock"). */
        @JavascriptInterface
        public void phoneDataForget(String key, int id) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                if (!foreground || isFinishing()) {
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
                    return;
                }
                ApprovalLock.askAlways(MainActivity.this, "Forget which chats have read phone data", r -> {
                    if ("ok".equals(r)) PhoneDataRoute.chats(MainActivity.this).forgetAll();
                    String res = "ok".equals(r) ? "ok" : "nolock".equals(r) ? "nolock" : "cancel";
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'" + res + "')", null);
                });
            });
        }

        /** Settings → Phone data: raise the record's cap by 2000 (up to 20000) and clear the overflow flag; nothing is forgotten. Asks for the screen lock here; answers window.hermesPhoneData(id, "ok" | "full" (already at the maximum) | "cancel" | "nolock"). */
        @JavascriptInterface
        public void phoneDataAllowMore(String key, int id) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                if (!foreground || isFinishing()) {
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'cancel')", null);
                    return;
                }
                ApprovalLock.askAlways(MainActivity.this, "Allow more chats that have read phone data", r -> {
                    boolean more = "ok".equals(r) && PhoneDataRoute.chats(MainActivity.this).allowMore();
                    String res = "ok".equals(r) ? (more ? "ok" : "full") : "nolock".equals(r) ? "nolock" : "cancel";
                    if (web != null) web.evaluateJavascript("window.hermesPhoneData && window.hermesPhoneData(" + id + ",'" + res + "')", null);
                });
            });
        }

        /** The user tapped "Tap to load" for exactly this address: RemoteGuard lets that one request through, once, for 60 s. */
        @JavascriptInterface
        public void remoteAllowOnce(String key, String url) {
            if (!ok(key)) return;
            RemoteGuard.allowOnce(url);
        }

        /** Settings → Notifications: {"finishes","needsMe","allowed","canAsk"} (NotifyChoice.json); "" without the key. */
        @JavascriptInterface
        public String notifyChoices(String key) {
            if (!ok(key)) return "";
            return NotifyChoice.json(NotifyChoice.finishes(MainActivity.this), NotifyChoice.needsMe(MainActivity.this), notificationsAllowed(), notificationsCanAsk());
        }

        /** Sets one choice: `which` "finishes" or "needsMe", `value` exactly "true" or "false" (anything else changes
         *  nothing and answers false). The service re-posts its chip at once. */
        @JavascriptInterface
        public boolean setNotifyChoice(String key, String which, String value) {
            if (!ok(key)) return false;
            if (!NotifyChoice.set(MainActivity.this, which, value)) return false;
            HermesService.notifyChoicesChanged();
            return true;
        }

        /** Android's font size (Settings → Display → Font size) as a scale, 1 = normal; 0 without the key. The page clamps it
         *  to its own range while the person has chosen no size (Appearance → Text size → Phone default). */
        @JavascriptInterface
        public float phoneTextScale(String key) {
            if (!ok(key)) return 0f;
            float fs = currentFontScale;
            return fs > 0 ? fs : getResources().getConfiguration().fontScale;
        }

        /** {"on":bool,"secure":bool}: Settings → Permissions → "Confirm approvals with fingerprint". */
        @JavascriptInterface
        public String approvalLockState(String key) {
            if (!ok(key)) return "";
            return ApprovalLock.stateJson(MainActivity.this);
        }

        @JavascriptInterface
        public void setApprovalLock(String key, boolean on) {
            if (!ok(key)) return;
            ApprovalLock.setOn(MainActivity.this, on);
        }

        /** A live Hermes session (runtime id) closed: drop its confirmation (tidying; its id never comes back). */
        @JavascriptInterface
        public void forgetApproval(String key, String runtime) {
            if (!ok(key)) return;
            ApprovalLock.forget(runtime);
        }

        /** Shown over the lock screen: bring up Android's unlock screen before something that acts. */
        @JavascriptInterface
        public void requestUnlock(String key) {
            if (!ok(key)) return;
            runOnUiThread(MainActivity.this::askUnlock);
        }

        /** Live mode ended over the lock screen: the lock screen covers the app again. */
        @JavascriptInterface
        public void leaveLockScreen(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> showOverLock(false));
        }

        /** A provider login that Hermes only does in a terminal: run it in Termux (false = couldn't start it). */
        @JavascriptInterface
        public boolean signInTermux(String key, String provider, String profile) {
            if (!ok(key)) return false;
            return MainActivity.this.signInTermux(provider, profile);
        }

        /** Opens the system page where the digital assistant app is chosen (the role can't be requested directly). */
        @JavascriptInterface
        public void openAssistantSettings(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                for (String a : new String[] {android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS, android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS, android.provider.Settings.ACTION_SETTINGS}) {
                    try {
                        startActivity(new Intent(a).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                        return;
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        /** Opens the app of an installed text-to-speech engine (only real engines), e.g. ElevenReader, to pick its voice. */
        @JavascriptInterface
        public void openTtsEngineApp(String key, String pkg) {
            if (!ok(key)) return;
            if (pkg == null || pkg.length() > 200) return;
            runOnUiThread(() -> {
                try {
                    boolean isEngine = false;
                    for (android.content.pm.ResolveInfo ri : getPackageManager().queryIntentServices(new Intent("android.intent.action.TTS_SERVICE"), 0))
                        if (ri.serviceInfo != null && pkg.equals(ri.serviceInfo.packageName)) isEngine = true;
                    if (!isEngine) return;
                    Intent i = getPackageManager().getLaunchIntentForPackage(pkg);
                    if (i != null) startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {
                }
            });
        }

        /** Android share sheet for a text (a canvas document). */
        @JavascriptInterface
        public void shareText(String key, String title, String text) {
            if (!ok(key)) return;
            if (text == null || text.length() > 400_000) return;
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).putExtra(Intent.EXTRA_SUBJECT, title == null ? "" : title);
                    startActivity(Intent.createChooser(i, title == null ? "Share" : title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void listVoices(String key, String cfg) {
            if (!ok(key)) return;
            runOnUiThread(() -> voice.listVoices(cfg));
        }

        @JavascriptInterface
        public void stopSpeaking(String key) {
            if (!ok(key)) return;
            runOnUiThread(voice::stopSpeaking);
        }

        /** The in-app player's pause / play, shared with the "Reading aloud" card: play | pause | toggle | rew | ff | stop. */
        @JavascriptInterface
        public void ttsControl(String key, String cmd) {
            if (!ok(key)) return;
            if (cmd == null || !cmd.matches("play|pause|toggle|rew|ff|stop")) return;
            Voice.control(cmd);
        }

        @JavascriptInterface
        public void startListening(String key) {
            if (!ok(key)) return;
            runOnUiThread(voice::startListening);
        }

        /** Live mode: listen while Hermes speaks (barge-in); the reading goes on. */
        @JavascriptInterface
        public void startListeningOver(String key) {
            if (!ok(key)) return;
            runOnUiThread(voice::startListeningOver);
        }

        @JavascriptInterface
        public void stopListening(String key) {
            if (!ok(key)) return;
            runOnUiThread(voice::stopListening);
        }

        /** Immediate stop (ending Live mode, muting, leaving the chat for another screen): releases the microphone now. */
        @JavascriptInterface
        public void cancelListening(String key) {
            if (!ok(key)) return;
            runOnUiThread(voice::cancelListening);
        }

        /** On-device dictation models (LocalStt): JSON {chosen, language, sample, importing?, importError?, models: [...]}. */
        @JavascriptInterface
        public String listSttModels(String key) {
            if (!ok(key)) return "{}";
            return stt.list();
        }

        @JavascriptInterface
        public void downloadSttModel(String key, String id) {
            if (!ok(key)) return;
            stt.download(id);
        }

        @JavascriptInterface
        public void cancelSttDownload(String key, String id) {
            if (!ok(key)) return;
            stt.cancel(id);
        }

        @JavascriptInterface
        public void deleteSttModel(String key, String id) {
            if (!ok(key)) return;
            stt.delete(id);
        }

        /** The model dictation uses; "" = the phone's own speech recognition. */
        @JavascriptInterface
        public void setSttModel(String key, String id) {
            if (!ok(key)) return;
            stt.choose(id);
        }

        /** The language Cohere Transcribe dictation uses (e.g. "en"). */
        @JavascriptInterface
        public void setSttLanguage(String key, String lang) {
            if (!ok(key)) return;
            stt.setLanguage(lang);
        }

        @JavascriptInterface
        public void testSttModel(String key, String id) {
            if (!ok(key)) return;
            stt.test(id);
        }

        /** A Hugging Face model link (https://huggingface.co/owner/model). */
        @JavascriptInterface
        public void addSttModelUrl(String key, String url) {
            if (!ok(key)) return;
            stt.addFromUrl(url);
        }

        /** Android's document picker for a model's files (or a .zip of them); the result goes to LocalStt. */
        @JavascriptInterface
        public void pickSttModelFiles(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(i, REQ_STT_FILES);
                } catch (Exception ignored) {
                }
            });
        }

        /** getToken without blocking the page: the answer comes back as window.__hmToken(id, token). */
        @JavascriptInterface
        public void getTokenAsync(String key, final int id) {
            if (!ok(key)) return;
            HTTP_POOL.execute(() -> {
                long t0 = android.os.SystemClock.uptimeMillis();
                bootLog("token-start");
                String t = takePrefetchedToken();
                if (t == null) t = token(true);
                bootLog("token-end " + (android.os.SystemClock.uptimeMillis() - t0) + "ms" + (t == null || t.isEmpty() ? " (none)" : ""));
                String js = "window.__hmToken && window.__hmToken(" + id + "," + JSONObject.quote(t) + ")";
                runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
            });
        }

        @JavascriptInterface
        public String getToken(String key) {
            if (!ok(key)) return "";
            return dashboardToken(MainActivity.this);
        }


        @JavascriptInterface
        public void httpAsync(String key, final int id, final String method, final String path, final String body) {
            if (!ok(key)) return;
            HTTP_POOL.execute(() -> {
                String[] res;
                try {
                    res = rawHttp(MainActivity.this, method, path, token(false), body);
                    if ("401".equals(res[0]) || "403".equals(res[0])) res = rawHttp(MainActivity.this, method, path, token(true), body);
                } catch (Exception e) {
                    res = new String[]{"0", String.valueOf(e.getMessage())};
                }
                final String js = "window.__hmHttp && window.__hmHttp(" + id + "," + res[0] + "," + JSONObject.quote(res[1]) + ")";
                runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
            });
        }

        /** The background app's state (no port/token) as JSON, or "" when none. */
        @JavascriptInterface
        public String bgState(String key) {
            if (!ok(key)) return "";
            HermesService.BgApp b = HermesService.bgApp;
            return b == null ? "" : b.pageJson();
        }

        /** The latest frame of the hidden display as window.__hmBgFrame(id, "data:image/jpeg;base64,…"), "" on unchanged/none/error. */
        @JavascriptInterface
        public void bgFrameAsync(String key, final int id, final int maxW) {
            if (!ok(key)) return;
            final HermesService.BgApp b = HermesService.bgApp;
            final int cw = Math.max(120, Math.min(maxW, 1080));
            HTTP_POOL.execute(() -> {
                String data = "";
                try {
                    if (b != null) {
                        String since = null;
                        synchronized (bgFrameLock) {
                            if (lastBgFrameTs != null && !lastBgFrameTs.isEmpty()
                                    && lastBgFramePort == b.port && lastBgFrameW == cw
                                    && b.session.equals(lastBgFrameSession) && b.pkg.equals(lastBgFramePkg)) {
                                since = lastBgFrameTs;
                            }
                        }
                        int[] st = new int[1];
                        String[] tsOut = new String[1];
                        String path = "/frame?w=" + cw + (since != null ? "&since=" + since : "");
                        byte[] img = bgRequest(b, "GET", path, st, tsOut);
                        if (st[0] == 304) {
                            data = "";
                        } else if (st[0] == 200 && img.length > 0) {
                            boolean same;
                            synchronized (bgFrameLock) {
                                same = lastBgFrameBytes != null
                                        && lastBgFramePort == b.port
                                        && lastBgFrameW == cw
                                        && b.session.equals(lastBgFrameSession)
                                        && b.pkg.equals(lastBgFramePkg)
                                        && java.util.Arrays.equals(img, lastBgFrameBytes);
                                if (!same) {
                                    lastBgFrameBytes = img;
                                    lastBgFramePort = b.port;
                                    lastBgFrameW = cw;
                                    lastBgFrameSession = b.session;
                                    lastBgFramePkg = b.pkg;
                                }
                                lastBgFrameTs = tsOut[0];
                            }
                            if (!same) {
                                data = "data:image/jpeg;base64," + android.util.Base64.encodeToString(img, android.util.Base64.NO_WRAP);
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
                final String js = "window.__hmBgFrame && window.__hmBgFrame(" + id + "," + JSONObject.quote(data) + ")";
                runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
            });
        }

        /** "stop" closes the hidden display, "take_over" moves the app to the real screen. Returns "ok" at once or "error: …". */
        @JavascriptInterface
        public String bgAction(String key, String what) {
            if (!ok(key)) return "error: denied";
            final String path = "stop".equals(what) ? "/close" : "take_over".equals(what) ? "/hand_over" : null;
            if (path == null) return "error: unknown action";
            final HermesService.BgApp b = HermesService.bgApp;
            if (b == null) return "error: no background app";
            HTTP_POOL.execute(() -> {
                try {
                    int[] st = new int[1];
                    bgRequest(b, "POST", path, st);
                    if (st[0] != 200) return;
                } catch (Exception ignored) {
                    return; // the host did not answer: keep the card, the plugin's "done" clears it
                }
                HermesService s = HermesService.instance;
                if (s != null) s.main.post(() -> s.setBgApp(null));
            });
            return "ok";
        }

        @JavascriptInterface
        public void openFile(String key, String path) {
            if (!ok(key)) return;
            if (path == null || !path.startsWith("/") || path.contains("..") || path.indexOf('\0') >= 0) return;
            // "$1"/"$2" are arguments, never part of the script, so the path can't run anything.
            runTermux("/data/data/com.termux/files/usr/bin/bash", new String[]{"-c",
                    "if [ -x ~/bin/hermes-debian ]; then exec ~/bin/hermes-debian --open \"$1\"; fi; exec termux-open \"$2\"",
                    "hm-open", path, hostPath(path)});
        }

        @JavascriptInterface
        public void saveImage(String key, int id, String name, String path, String b64) {
            if (!ok(key)) return;
            imageJob(id, () -> saveImageNow(name, path, b64));
        }

        @JavascriptInterface
        public void shareImage(String key, int id, String name, String path, String b64) {
            if (!ok(key)) return;
            imageJob(id, () -> shareImageNow(name, path, b64));
        }

        /** Stream a .tar.gz backup from the local dashboard to Downloads/Hermux (API 29+) or SAF picker (API 26–28); answers window.__hmBackup(id, json). */
        @JavascriptInterface
        public void saveBackup(String key, final int id, final boolean includeKeys, final String appSettingsJson) {
            if (!ok(key)) return;
            saveBackupAsync(id, includeKeys, appSettingsJson);
        }

        /** Save a UTF-8 text/Markdown file (e.g. exported chat transcript) to Downloads/Hermux (API 29+) or SAF picker (API 26–28); answers window.__hmDownload(id, json). */
        @JavascriptInterface
        public void saveDownload(String key, final int id, final String filename, final String mime, final String text) {
            if (!ok(key)) return;
            saveDownloadAsync(id, filename, mime, text);
        }

        @JavascriptInterface
        public String getBaseUrl(String key) {
            if (!ok(key)) return "";
            return BASE_URL;
        }

        @JavascriptInterface
        public void startHermes(String key) {
            if (!ok(key)) return;
            runOnUiThread(MainActivity.this::startHermes);
        }

        @JavascriptInterface
        public void watchHermes(String key) {
            if (!ok(key)) return;
            HermesService.watchReady();
        }

        @JavascriptInterface
        public void notify(String key, String title, String body, String tag) {
            if (!ok(key)) return;
            // Only masked prompts (a password, secret or code Hermes asks for) come here: "When Hermux needs me" covers them.
            if (!NotifyChoice.needsMe(MainActivity.this)) return;
            Intent open = IntentGate.mark(MainActivity.this, new Intent(MainActivity.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP));
            PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            // "needs_you": the old "hermes" channel is deleted by HermesService, and posts to it were dropped.
            Notification n = new Notification.Builder(MainActivity.this, HermesService.CH_ALERT)
                    .setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setColor(Color.parseColor("#D9A441"))
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .build();
            getSystemService(NotificationManager.class).notify(tag, 1, n);
        }

        @JavascriptInterface
        public void setBackground(String key, String hex) {
            if (!ok(key)) return;
            final int c;
            try {
                c = Color.parseColor(hex);
            } catch (IllegalArgumentException e) {
                return;
            }
            getSharedPreferences("hm", MODE_PRIVATE).edit().putInt("bg", c).apply();
            runOnUiThread(() -> {
                getWindow().setStatusBarColor(c);
                getWindow().setNavigationBarColor(c);
                setBarIcons(c);
                root.setBackgroundColor(c);
                web.setBackgroundColor(c);
            });
        }

        /** Is the phone in dark mode? (The "System" theme follows it.) */
        @JavascriptInterface
        public boolean isSystemDark(String key) {
            if (!ok(key)) return false;
            return (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        }

        @JavascriptInterface
        public void cancelNotification(String key, String tag) {
            if (!ok(key)) return;
            getSystemService(NotificationManager.class).cancel(tag, 1);
        }

        @JavascriptInterface
        public void openExternal(String key, String url) {
            if (!ok(key)) return;
            Uri u = Uri.parse(url);
            if (!safeLink(u)) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void copyText(String key, String text) {
            if (!ok(key)) return;
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Hermux", text));
        }

        @JavascriptInterface
        public void copyRich(String key, String text, String html) {
            if (!ok(key)) return;
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newHtmlText("Hermux", text, html));
        }

        @JavascriptInterface
        public void haptic(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> web.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP));
        }

        @JavascriptInterface
        public void vibrateScrub(String key, String level) {
            if (!ok(key)) return;
            int intensity = parseScrubIntensity(level);
            if (intensity <= 0) return;
            performScrubVibration(intensity);
        }

        /** The canvas pull tab is on screen (true) or gone (false): see applyEdgeGrab. */
        @JavascriptInterface
        public void setEdgeGrab(String key, boolean on) {
            if (!ok(key)) return;
            runOnUiThread(() -> {
                edgeGrab = on;
                applyEdgeGrab();
            });
        }

        @JavascriptInterface
        public boolean isInForeground(String key) {
            if (!ok(key)) return false;
            return foreground;
        }

        /** Prefix of streamed media URLs for this page load; append the URL-encoded phone path. */
        @JavascriptInterface
        public String mediaBase(String key) {
            if (!ok(key)) return "";
            return "https://" + MEDIA_HOST + "/m?k=" + mediaKey + "&p=";
        }

        @JavascriptInterface
        public void setLastChat(String key, String id, String title) {
            if (!ok(key)) return;
            if (id != null && (id.length() > 200 || !id.matches("[A-Za-z0-9_.:-]*"))) return;
            final String t = title == null ? "" : title.length() > 200 ? title.substring(0, 200) : title;
            runOnUiThread(() -> MainActivity.this.setLastChat(id, t));
        }

        /** The page opened this chat: it is on screen (no sticky Done for it) and no longer unseen. */
        @JavascriptInterface
        public void chatSeen(String key, String id) {
            if (!ok(key)) return;
            if (id == null || id.isEmpty()) { // the new-chat screen: no chat on screen
                HermesService.openChat = null;
                HermesService.lastShownChat = null;
                return;
            }
            if (id.length() > 200 || !id.matches("[A-Za-z0-9_.:-]*")) return;
            // Engage RemoteGuard synchronously on the native side as soon as a tainted chat opens.
            if (PhoneDataRoute.chats(MainActivity.this).contains(id)) RemoteGuard.setBlocked(true);
            HermesService.openChat = id;
            HermesService.lastShownChat = id;
            HermesService.seen(id);
        }

        /** The page's unread chats for one profile, [{id,title}] (≤ 500). */
        @JavascriptInterface
        public void setUnseen(String key, String profile, String json) {
            if (!ok(key)) return;
            if (profile == null || profile.length() > 100 || json == null || json.length() > 200_000) return;
            try {
                org.json.JSONArray src = new org.json.JSONArray(json);
                org.json.JSONArray rows = new org.json.JSONArray();
                for (int k = 0; k < src.length() && rows.length() < 500; k++) {
                    org.json.JSONObject o = src.optJSONObject(k);
                    if (o == null) continue;
                    String id = o.optString("id", "");
                    if (id.isEmpty() || id.length() > 200 || !id.matches("[A-Za-z0-9_.:-]*")) continue;
                    String t = o.optString("title", "");
                    rows.put(new org.json.JSONObject().put("id", id).put("title", t.length() > 200 ? t.substring(0, 200) : t));
                }
                HermesService.replaceUnseen(profile, rows);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String sharedItem(String key, int index) {
            if (!ok(key)) return "";
            return readShared(index);
        }

        @JavascriptInterface
        public String setupState(String key) {
            if (!ok(key)) return "{}";
            return MainActivity.this.setupState();
        }

        @JavascriptInterface
        public void setupFix(String key, final String what) {
            if (!ok(key) || what == null) return;
            runOnUiThread(() -> MainActivity.this.setupFix(what));
        }

        /** App-first setup: install one of four helper apps (anything else is ignored); status via window.hermesSetupInstall. */
        @JavascriptInterface
        public void installHelperApp(String key, final String which) {
            if (!ok(key) || helperPackage(which) == null) return;
            helperRequested = which;
            runOnUiThread(() -> MainActivity.this.installHelper(which));
        }

        /** App-first setup: ask Termux what is installed (fixed script); answer via window.hermesTermuxProbe. */
        @JavascriptInterface
        public void probeTermux(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> MainActivity.this.probeTermux(false));
        }

        /** The user asked: really send the probe, even before Termux has accepted a command (may show Termux's error). */
        @JavascriptInterface
        public void probeTermuxNow(String key) {
            if (!ok(key)) return;
            runOnUiThread(() -> MainActivity.this.probeTermux(true));
        }

        /** App-first setup: copy the installer command with a new one-time progress token. The page never sees it. */
        @JavascriptInterface
        public boolean setupCommand(String key) {
            if (!ok(key)) return false;
            return MainActivity.this.copySetupCommand();
        }

        /** Settings → Uninstall Hermux: run phone/uninstall.sh in Termux (fixed flags + the app's settings JSON). */
        @JavascriptInterface
        public String uninstallStart(String key, boolean backup, boolean keys, String settings) {
            if (!ok(key)) return "error";
            return Uninstall.run(MainActivity.this, backup, keys, settings);
        }

        /** {started, running, removed, result}; a finished cleanup also calls window.hermesUninstallDone(). */
        @JavascriptInterface
        public String uninstallState(String key) {
            if (!ok(key)) return "";
            return Uninstall.state(MainActivity.this);
        }

        /** The Hermux plugin in Debian against this APK's copy (Settings → About); a change calls window.hermesPluginState(). */
        @JavascriptInterface
        public String pluginState(String key) {
            if (!ok(key)) return "";
            return PluginSync.state(MainActivity.this);
        }

        /** Settings → About: update the plugin now (force = also replace a copy changed by hand). Never a downgrade, and
         *  the script refuses while Hermes works. "ok", "busy", "working", "not-ready" or "error: …". */
        @JavascriptInterface
        public String pluginUpdate(String key, boolean force) {
            if (!ok(key)) return "";
            return PluginSync.userUpdate(MainActivity.this, force);
        }

        /** As pluginUpdate, after the page's question was answered yes (a running answer or job may be cut off). */
        @JavascriptInterface
        public String pluginUpdateConfirmed(String key, boolean force) {
            if (!ok(key)) return "";
            return PluginSync.userUpdate(MainActivity.this, force, true);
        }

        /** Android's uninstall prompt for termux-api, termux-boot, shizuku, termux or self (nothing else). */
        @JavascriptInterface
        public boolean uninstallApp(String key, String which) {
            if (!ok(key)) return false;
            return Uninstall.uninstallApp(MainActivity.this, which);
        }

        /** App-first setup: the installer's progress so far ({active, lines, done, fail}). */
        @JavascriptInterface
        public String setupProgress(String key) {
            if (!ok(key)) return "";
            return HermesService.setup(MainActivity.this).json();
        }

        @JavascriptInterface
        public void installUpdate(String key, final String url) {
            if (!ok(key)) return;
            MainActivity.this.startUpdate(url);
        }

        /** The diagnostic log, for Report a problem and nothing else: {enabled, phone, lines}. Read on the phone; only
         *  the page's own report sheet can send it, after showing it (web/src/report.ts). */
        @JavascriptInterface
        public String diagLog(String key) {
            if (!ok(key)) return "";
            org.json.JSONObject o = new org.json.JSONObject();
            try {
                DiagLog d = HermuxApp.log(MainActivity.this);
                o.put("enabled", d.enabled());
                o.put("phone", d.enabled() ? HermuxApp.phoneFacts(MainActivity.this) : new org.json.JSONObject());
                o.put("lines", new org.json.JSONArray(d.read(System.currentTimeMillis() / 1000)));
            } catch (Exception ignored) {
            }
            return o.toString();
        }

        /** Whether the log is on, for Settings: reads nothing of the log. */
        @JavascriptInterface
        public boolean diagEnabled(String key) {
            return ok(key) && HermuxApp.log(MainActivity.this).enabled();
        }

        /** One event from the page; DiagLog checks every part, so the page can't write free text either. */
        @JavascriptInterface
        public void diagEvent(String key, String area, String event, String fields) {
            if (!ok(key)) return;
            try {
                org.json.JSONArray a = new org.json.JSONArray(fields == null || fields.isEmpty() ? "[]" : fields);
                int n = Math.min(a.length() & ~1, 2 * DiagLog.MAX_FIELDS);
                String[] kv = new String[n];
                for (int i = 0; i < n; i++) kv[i] = a.optString(i);
                if ("conn".equals(area) && "connect_failed".equals(event) && DiagLog.isWsConnectFailure(kv) && n + 4 <= 2 * DiagLog.MAX_FIELDS) {
                    boolean[] net = wsNetFlags();
                    kv = java.util.Arrays.copyOf(kv, n + 4);
                    kv[n] = "proxy";
                    kv[n + 1] = String.valueOf(net[0]);
                    kv[n + 2] = "vpn";
                    kv[n + 3] = String.valueOf(net[1]);
                }
                HermuxApp.log(MainActivity.this).event(area, event, kv);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void diagClear(String key) {
            if (ok(key)) HermuxApp.log(MainActivity.this).clear();
        }

        /** Settings → About → Keep a diagnostic log. Off also deletes what was kept. */
        @JavascriptInterface
        public void setDiagEnabled(String key, boolean on) {
            if (ok(key)) HermuxApp.setEnabled(MainActivity.this, on);
        }

        @JavascriptInterface
        public String appVersion(String key) {
            if (!ok(key)) return "";
            String v = cachedAppVersion;
            if (v != null) return v;
            try {
                v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                if (v != null) cachedAppVersion = v;
                return v != null ? v : "?";
            } catch (Exception e) {
                return "?";
            }
        }
    }

    private static int parseScrubIntensity(String raw) {
        if (raw == null) return 0;
        String s = raw.trim().toLowerCase(java.util.Locale.US);
        if (s.isEmpty() || "off".equals(s)) return 0;
        if ("light".equals(s)) return 15;
        if ("medium".equals(s)) return 35;
        if ("strong".equals(s)) return 70;
        try {
            int val = Integer.parseInt(s);
            return Math.max(0, Math.min(100, val));
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    @SuppressWarnings("deprecation")
    private void performScrubVibration(int intensity) {
        if (intensity <= 0) return;
        try {
            Vibrator v = null;
            if (Build.VERSION.SDK_INT >= 31) {
                VibratorManager vm = (VibratorManager) getApplicationContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) v = vm.getDefaultVibrator();
            }
            if (v == null) {
                v = (Vibrator) getApplicationContext().getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (v == null || !v.hasVibrator()) return;
            // Always use createOneShot rather than Composition primitives: some vendor vibrator HALs
            // report primitives supported while ignoring the float scale and playing a fixed waveform.
            double t = Math.max(0.0, Math.min(1.0, (intensity - 1) / 99.0));
            double curve = Math.pow(t, 1.35);
            VibrationEffect effect;
            if (v.hasAmplitudeControl()) {
                long durationMs = Math.max(3L, Math.round(3.0 + 15.0 * curve));
                int amplitude = Math.max(12, Math.min(235, (int) Math.round(12.0 + 223.0 * curve)));
                effect = VibrationEffect.createOneShot(durationMs, amplitude);
            } else {
                long durationMs = Math.max(3L, Math.round(3.0 + 19.0 * curve));
                effect = VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE);
            }
            // Use USAGE_MEDIA rather than USAGE_TOUCH / bare vibrate() (USAGE_UNKNOWN) so the app's own
            // Vibration strength setting still fires when Android's system Touch feedback is turned off,
            // while still respecting master vibration and DND. Calling vibrate() directly on the
            // JavaBridge binder thread avoids UI-frame delay and atomically replaces any in-flight pulse.
            if (Build.VERSION.SDK_INT >= 33) {
                VibrationAttributes attrs = new VibrationAttributes.Builder()
                        .setUsage(VibrationAttributes.USAGE_MEDIA)
                        .build();
                v.vibrate(effect, attrs);
            } else {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                v.vibrate(effect, attrs);
            }
        } catch (Throwable ignored) {
            // Vendor vibrator quirks must never interrupt scrubbing.
        }
    }
}
