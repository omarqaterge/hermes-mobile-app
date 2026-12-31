package com.omarqaterge.hermesmobile;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * The diagnostic log on the phone: what happened in the app, never what the user said or did. This class is the whole
 * policy: an event is an area, an event name and short fields, each checked against a fixed shape when it is written,
 * so free text (a message, a path, an exception's words) can't get in; two files of MAX_BYTES at most in a folder
 * Android doesn't back up; lines older than MAX_AGE_SEC dropped on read; RATE_MAX events a minute at most. Nothing here
 * sends anything: Report a problem reads it, only when the user includes it. Plain Java (no Android classes) so
 * tools/test_diag_log.sh tests it with a JDK.
 */
final class DiagLog {
    static final int MAX_BYTES = 128 * 1024;
    static final long MAX_AGE_SEC = 7 * 86_400;
    static final int RATE_MAX = 30;
    /** Long enough for a model or exception name, too short for a sentence or for the common keys (40 and more). */
    static final int MAX_VALUE = 32;
    static final int MAX_FIELDS = 8;
    static final int MAX_FRAMES = 8;
    static final int MAX_STACK = 400;

    private static final Pattern NAME = Pattern.compile("[a-z][a-z0-9_]{0,23}");
    /** Starts with an identifier/number/sign char (never '+', rejecting compact E.164 phone numbers like +31612345678
     *  while keeping versions such as 1.4.0+devtools and negative error codes such as -2). */
    private static final Pattern VALUE = Pattern.compile("[A-Za-z0-9_-][A-Za-z0-9_.:+-]{0," + (MAX_VALUE - 1) + "}");
    /** A filtered stack, built only by stackOf: Class.method:line,Class.method:line */
    private static final Pattern STACK = Pattern.compile("[A-Za-z0-9_.:$<>,-]{1," + MAX_STACK + "}");

    private static final long IDLE_CLOSE_MS = 5_000L;
    private static volatile java.util.concurrent.ScheduledThreadPoolExecutor sharedIo;

    private static java.util.concurrent.ScheduledThreadPoolExecutor io() {
        java.util.concurrent.ScheduledThreadPoolExecutor p = sharedIo;
        if (p != null) return p;
        synchronized (DiagLog.class) {
            if (sharedIo == null) {
                java.util.concurrent.ScheduledThreadPoolExecutor e = new java.util.concurrent.ScheduledThreadPoolExecutor(
                        1, r -> { Thread t = new Thread(r, "hermes-diag-io"); t.setDaemon(true); return t; });
                e.setKeepAliveTime(15, java.util.concurrent.TimeUnit.SECONDS);
                e.allowCoreThreadTimeOut(true);
                e.setRemoveOnCancelPolicy(true);
                sharedIo = e;
            }
            return sharedIo;
        }
    }

    /** Runs one-off diagnostic startup/maintenance work on DiagLog's shared single-thread executor. */
    static void runIo(Runnable r) {
        if (r == null) return;
        try {
            io().execute(r);
        } catch (Throwable ignored) {
        }
    }

    private final File current;
    private final File older;
    private final java.util.concurrent.ScheduledThreadPoolExecutor writer;
    private FileOutputStream out;
    private long currentBytes = -1;
    private long writeGen = 0;
    private java.util.concurrent.ScheduledFuture<?> idleClose;
    private volatile boolean enabled = true;
    private long prunedAt = 0;
    private long rateMinute = 0;
    private int rateCount = 0;
    private int dropped = 0;

    /** folder: the app's no-backup folder on the phone. */
    DiagLog(File folder) {
        this(folder, false);
    }

    DiagLog(File folder, boolean async) {
        current = new File(folder, "events.log");
        older = new File(folder, "events.log.1");
        writer = async ? io() : null;
    }

    private void flush(long timeoutMs) {
        if (writer == null) return;
        try {
            java.util.concurrent.Future<?> f = writer.submit(() -> { });
            if (timeoutMs > 0) f.get(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS);
            else f.get();
        } catch (Throwable ignored) {
        }
    }

    void setEnabled(boolean on) {
        enabled = on;
        flush(0);
        synchronized (this) {
            if (!on) clearLocked();
        }
    }

    boolean enabled() {
        return enabled;
    }

    /** One event; fields are name, value, name, value. Anything the wrong shape is written as "?". Never throws. */
    void event(String area, String name, String... fields) {
        event(System.currentTimeMillis() / 1000, area, name, fields);
    }

    void event(long atSec, String area, String name, String... fields) {
        if (!enabled) return;
        if (writer != null) {
            final String[] copy = fields == null ? null : fields.clone();
            try {
                writer.execute(() -> writeEvent(atSec, false, area, name, copy));
            } catch (Throwable ignored) {
            }
            return;
        }
        writeEvent(atSec, false, area, name, fields);
    }

    private synchronized void writeEvent(long atSec, boolean bypassLimit, String area, String name, String... fields) {
        try {
            if (!enabled) return;
            long minute = System.currentTimeMillis() / 60_000;
            if (minute != rateMinute) {
                rateMinute = minute;
                rateCount = 0;
            }
            if (!bypassLimit && ++rateCount > RATE_MAX) {
                dropped++;
                return;
            }
            String extra = "";
            if (dropped > 0) {
                extra = stamp(atSec) + " log dropped count=" + dropped + "\n";
                dropped = 0;
            }
            pruneDaily();
            write(extra + stamp(atSec) + " " + line(area, name, fields) + "\n", !bypassLimit && writer != null);
        } catch (Throwable ignored) {
            // Logging must never take the app down.
        }
    }

    /** "area event a=1 b=2", every part checked. Exposed for the tests. */
    static String line(String area, String name, String... fields) {
        StringBuilder s = new StringBuilder(safeName(area)).append(' ').append(safeName(name));
        int n = fields == null ? 0 : Math.min(fields.length / 2, MAX_FIELDS);
        for (int i = 0; i < n; i++) {
            String k = safeName(fields[2 * i]);
            String v = fields[2 * i + 1];
            boolean ok = v != null && ("at".equals(k) ? STACK : VALUE).matcher(v).matches();
            s.append(' ').append(k).append('=').append(ok ? v : "?");
        }
        return s.toString();
    }

    private static String safeName(String n) {
        return n != null && NAME.matcher(n).matches() ? n : "unknown";
    }

    /** Short exception class name, even for anonymous subclasses (whose getSimpleName() is empty). */
    static String typeName(Throwable t) {
        if (t == null) return "?";
        String s = t.getClass().getSimpleName();
        if (!s.isEmpty()) return s;
        Class<?> sup = t.getClass().getSuperclass();
        if (sup != null && !sup.getSimpleName().isEmpty()) return sup.getSimpleName();
        String full = t.getClass().getName();
        int dot = full.lastIndexOf('.');
        return dot >= 0 ? full.substring(dot + 1) : full;
    }

    /** True for a WebSocket-stage conn connect_failed (token succeeded, only the WS failed — not no_token/token_timeout). */
    static boolean isWsConnectFailure(String[] kv) {
        if (kv == null) return false;
        for (int i = 0; i + 1 < kv.length; i += 2) {
            if ("why".equals(kv[i])) {
                String why = kv[i + 1];
                return why != null && !why.isEmpty() && !"no_token".equals(why) && !"token_timeout".equals(why);
            }
        }
        return false;
    }

    /** An uncaught exception: type names and the frames of our own code, never the exception's words. */
    void crash(Throwable t, String threadName, String ownPackage) {
        String type = typeName(t);
        Throwable root = t;
        for (int i = 0; root != null && root.getCause() != null && root.getCause() != root && i < 8; i++) root = root.getCause();
        String rootType = root == null || root == t ? "" : typeName(root);
        String thread = "main".equals(threadName) ? "main" : "other";
        // Prefer the root cause's frames in our package; if the root cause is a framework/JDK error with none, keep the outer frames.
        String at = stackOf(root, ownPackage);
        if ("none".equals(at) && root != t) at = stackOf(t, ownPackage);
        flush(200);
        long now = System.currentTimeMillis() / 1000;
        if (rootType.isEmpty()) writeEvent(now, true, "crash", "java", "type", type, "thread", thread, "at", at);
        else writeEvent(now, true, "crash", "java", "type", type, "cause", rootType, "thread", thread, "at", at);
    }

    /** Up to MAX_FRAMES frames of our own package, without the package's name. Other frames are left out: they say
     *  little, and only our own code's names are known to hold nothing of the user's. */
    static String stackOf(Throwable t, String ownPackage) {
        if (t == null) return "none";
        StringBuilder s = new StringBuilder();
        int n = 0;
        for (StackTraceElement f : t.getStackTrace()) {
            String c = f.getClassName();
            if (ownPackage == null || !c.startsWith(ownPackage + ".")) continue;
            String frame = c.substring(ownPackage.length() + 1) + "." + f.getMethodName() + ":" + f.getLineNumber();
            if (n++ == MAX_FRAMES || s.length() + frame.length() + 1 > MAX_STACK) break; // a longer value would be refused whole
            if (s.length() > 0) s.append(',');
            s.append(frame);
        }
        return s.length() == 0 ? "none" : s.toString();
    }

    /** Reads lines leniently (invalid UTF-8 bytes from a crash mid-write become U+FFFD instead of wiping the whole file). */
    private static String[] readLinesLenient(File f) throws Exception {
        byte[] raw = Files.readAllBytes(f.toPath());
        if (raw.length == 0) return new String[0];
        return new String(raw, StandardCharsets.UTF_8).split("\r?\n");
    }

    private static final class Entry {
        final long at;
        final String line;
        Entry(long at, String line) { this.at = at; this.line = line; }
    }

    /** Every line younger than MAX_AGE_SEC, oldest first (sorted chronologically, stable within the same second). */
    List<String> read(long nowSec) {
        flush(0);
        synchronized (this) {
            List<Entry> entries = new ArrayList<>();
            long oldest = nowSec - MAX_AGE_SEC;
            for (File f : new File[]{older, current}) {
                if (!f.isFile()) continue;
                try {
                    for (String l : readLinesLenient(f)) {
                        int sp = l.indexOf(' ');
                        if (sp <= 0) continue;
                        try {
                            long at = Long.parseLong(l.substring(0, sp));
                            if (at >= oldest) entries.add(new Entry(at, pretty(at) + l.substring(sp)));
                        } catch (NumberFormatException ignored) {
                            // not one of ours
                        }
                    }
                } catch (Exception ignored) {
                    // unreadable: as if empty
                }
            }
            entries.sort((a, b) -> Long.compare(a.at, b.at));
            List<String> out = new ArrayList<>(entries.size());
            for (Entry e : entries) out.add(e.line);
            return out;
        }
    }

    /** Once a day at most: a quiet phone must not keep old lines on disk until the file happens to fill up. */
    private void pruneDaily() {
        long now = System.currentTimeMillis() / 1000;
        if (now - prunedAt < 86_400) return;
        prunedAt = now;
        pruneLocked(now);
    }

    /** Takes lines older than MAX_AGE_SEC out of both files, replacing atomically so a crash mid-prune can't wipe them. */
    void prune(long nowSec) {
        flush(0);
        synchronized (this) {
            pruneLocked(nowSec);
        }
    }

    private void pruneLocked(long nowSec) {
        long oldest = nowSec - MAX_AGE_SEC;
        for (File f : new File[]{older, current}) {
            if (!f.isFile()) continue;
            try {
                String[] raw = readLinesLenient(f);
                List<String> keep = new ArrayList<>();
                for (String l : raw) {
                    int sp = l.indexOf(' ');
                    try {
                        if (sp > 0 && Long.parseLong(l.substring(0, sp)) >= oldest) keep.add(l);
                    } catch (NumberFormatException ignored) {
                        // not one of ours: goes
                    }
                }
                if (keep.size() == raw.length) continue;
                if (f == current) closeStreamLocked();
                if (keep.isEmpty()) f.delete();
                else {
                    File tmp = new File(f.getParentFile(), f.getName() + ".tmp");
                    Files.write(tmp.toPath(), keep, StandardCharsets.UTF_8);
                    if (!tmp.renameTo(f)) {
                        Files.write(f.toPath(), keep, StandardCharsets.UTF_8);
                        tmp.delete();
                    }
                }
            } catch (Exception ignored) {
                // left for the next time
            }
        }
    }

    void clear() {
        flush(0);
        synchronized (this) {
            clearLocked();
        }
    }

    private void clearLocked() {
        closeStreamLocked();
        current.delete();
        older.delete();
        dropped = 0;
        rateCount = 0;
    }

    private void closeStreamLocked() {
        writeGen++;
        if (idleClose != null) {
            idleClose.cancel(false);
            idleClose = null;
        }
        if (out != null) {
            try { out.close(); } catch (Exception ignored) { }
            out = null;
        }
        currentBytes = -1;
    }

    private synchronized void closeStreamIfIdle(long gen) {
        if (gen == writeGen) closeStreamLocked();
    }

    private void write(String text, boolean keepOpen) throws Exception {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (!keepOpen) {
            closeStreamLocked();
            File dir = current.getParentFile();
            if (dir != null && !dir.isDirectory()) dir.mkdirs();
            if (current.length() + bytes.length > MAX_BYTES) {
                older.delete();
                current.renameTo(older);
            }
            try (FileOutputStream o = new FileOutputStream(current, true)) {
                o.write(bytes);
                o.flush();
            }
            return;
        }
        if (out != null && currentBytes + bytes.length > MAX_BYTES) {
            closeStreamLocked();
            older.delete();
            current.renameTo(older);
        }
        if (out == null) {
            File dir = current.getParentFile();
            if (dir != null && !dir.isDirectory()) dir.mkdirs();
            long len = current.length();
            if (len + bytes.length > MAX_BYTES) {
                older.delete();
                current.renameTo(older);
                len = 0;
            }
            out = new FileOutputStream(current, true);
            currentBytes = len;
        }
        try {
            out.write(bytes);
            out.flush();
            currentBytes += bytes.length;
        } catch (Exception e) {
            closeStreamLocked();
            throw e;
        }
        final long gen = ++writeGen;
        if (idleClose != null) idleClose.cancel(false);
        idleClose = writer.schedule(() -> closeStreamIfIdle(gen), IDLE_CLOSE_MS, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    private static String stamp(long atSec) {
        return Long.toString(atSec);
    }

    /** Month, day and time in UTC: no year and no time zone. */
    static String pretty(long atSec) {
        SimpleDateFormat f = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(atSec * 1000));
    }
}
