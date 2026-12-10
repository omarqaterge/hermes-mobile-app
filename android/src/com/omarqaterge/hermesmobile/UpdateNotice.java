package com.omarqaterge.hermesmobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Tells the user once per release that a newer app version is on GitHub. One small HTTPS request at most every
 * CHECK_MS of real time (the service arms a non-waking ELAPSED_REALTIME alarm and MainActivity.onResume catches up
 * when due); no wake lock. Tapping the notice opens the app and starts the same download + install as
 * Settings → About → Update (the system installer still asks to confirm).
 */
final class UpdateNotice {
    static final String CH_UPDATE = "update";
    static final int UPDATE_ID = 10;
    static final long CHECK_MS = UpdateNoticePlan.CHECK_MS;
    private static final String API = "https://api.github.com/repos/omarqaterge/hermes-mobile-app/releases/latest";
    private static final int MAX_BYTES = 1_000_000;
    private static boolean busy = false;
    private static volatile long lastAttempt = 0;

    private UpdateNotice() {}

    /** "v0.8.21+devtools" → [0,8,21]; anything that isn't dotted numbers counts as 0 (same rule as UpdateVersion and web/src/releasenotes.ts). */
    static int[] parts(String v) {
        if (v == null) return new int[0];
        String[] p = v.trim().replaceFirst("^[vV]", "").replaceFirst("[-+].*$", "").split("\\.");
        int[] r = new int[p.length];
        for (int i = 0; i < p.length; i++) {
            try {
                r[i] = Integer.parseInt(p[i].trim());
            } catch (Exception e) {
                r[i] = 0;
            }
        }
        return r;
    }

    static boolean isNewer(String latest, String current) {
        return UpdateVersion.newer(latest, current);
    }

    /** True only when Android will actually show a notification on CH_UPDATE (not blocked app-wide or muted on the channel). */
    static boolean canNotify(Context ctx) {
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null || !nm.areNotificationsEnabled()) return false;
            HermesService.createChannels(ctx);
            NotificationChannel ch = nm.getNotificationChannel(CH_UPDATE);
            return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
        } catch (Exception e) {
            return false;
        }
    }

    /** Real-time delay (ms) until the next scheduled background check. */
    static long nextDelayMs(Context ctx, boolean initial) {
        Context app = ctx.getApplicationContext();
        SharedPreferences sp = app.getSharedPreferences("update_notice", Context.MODE_PRIVATE);
        return UpdateNoticePlan.nextDelayMs(System.currentTimeMillis(), sp.getLong("checked", 0), lastAttempt, initial);
    }

    /** Checks in a background thread if the last check is older than CHECK_MS (or force). Safe to call often. */
    static void check(Context ctx, boolean force) {
        Context app = ctx.getApplicationContext();
        // Do not hit GitHub or burn the checked window while notifications are disabled: once the user allows them,
        // the next resume checks right away instead of waiting CHECK_MS.
        if (!force && !canNotify(app)) return;
        SharedPreferences sp = app.getSharedPreferences("update_notice", Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        synchronized (UpdateNotice.class) {
            if (busy || !UpdateNoticePlan.shouldCheck(now, sp.getLong("checked", 0), lastAttempt, force)) return;
            busy = true;
            lastAttempt = now;
        }
        new Thread(() -> {
            try {
                run(app, sp);
            } catch (Exception ignored) {
                // offline or GitHub limiting requests: retry after RETRY_MS (on alarm or next resume)
            } finally {
                synchronized (UpdateNotice.class) {
                    busy = false;
                }
                HermesService.rearmUpdateCheck();
            }
        }, "hermes-update-check").start();
    }

    private static void run(Context ctx, SharedPreferences sp) throws Exception {
        String current = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        HttpURLConnection c = (HttpURLConnection) new URL(API).openConnection();
        String body;
        try {
            c.setConnectTimeout(10_000);
            c.setReadTimeout(15_000);
            c.setRequestProperty("Accept", "application/vnd.github+json");
            c.setRequestProperty("User-Agent", "Hermux/" + (current == null || current.isEmpty() ? "0" : current));
            if (c.getResponseCode() != 200) return;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0 && out.size() < MAX_BYTES) {
                    out.write(buf, 0, Math.min(n, MAX_BYTES - out.size()));
                }
            }
            body = new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            c.disconnect();
        }
        JSONObject rel = new JSONObject(body);
        String latest = UpdateNoticePlan.normalizeTag(rel.optString("tag_name", ""));
        JSONArray assets = rel.optJSONArray("assets");
        String apkUrl = "";
        for (int i = 0; assets != null && i < assets.length(); i++) {
            JSONObject a = assets.getJSONObject(i);
            if (a.optString("name").toLowerCase(Locale.ROOT).endsWith(".apk"))
                apkUrl = a.optString("browser_download_url", "");
        }
        boolean hasApk = !apkUrl.isEmpty();
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        UpdateNoticePlan.Outcome outcome = UpdateNoticePlan.decide(current, latest, hasApk, sp.getString("notified", ""));
        boolean posted = false;
        if (outcome == UpdateNoticePlan.Outcome.CANCEL) {
            if (nm != null) nm.cancel(UPDATE_ID); // installed (or the release was pulled): the notice has nothing left to say
        } else if (outcome == UpdateNoticePlan.Outcome.NOTIFY) {
            posted = notify(ctx, latest, apkUrl);
            if (posted) sp.edit().putString("notified", latest).apply();
        }
        if (UpdateNoticePlan.saveChecked(outcome, posted)) {
            sp.edit().putLong("checked", System.currentTimeMillis()).apply();
        }
    }

    private static boolean notify(Context ctx, String latest, String apkUrl) {
        try {
            if (!canNotify(ctx)) return false;
            Intent open = IntentGate.mark(ctx, new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK));
            open.putExtra("updateUrl", apkUrl); // MainActivity checks it is an official release URL
            Notification.Builder b = new Notification.Builder(ctx, CH_UPDATE)
                    .setSmallIcon(R.drawable.ic_stat_hermes)
                    .setContentTitle("Hermux " + latest + " is available")
                    .setContentText("Tap to download and install it.")
                    .setAutoCancel(true);
            b.setContentIntent(PendingIntent.getActivity(ctx, UPDATE_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return false;
            nm.notify(UPDATE_ID, b.build());
            return true;
        } catch (Exception e) {
            return false; // notifications not allowed: ask again at the next check
        }
    }
}
