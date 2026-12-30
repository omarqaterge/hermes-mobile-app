package com.omarqaterge.hermesmobile;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import javax.crypto.spec.SecretKeySpec;

/**
 * The app as a client of the dashboard on {@code 127.0.0.1:9119} after local authentication ({@link LocalAuth}): REST
 * calls whose answers must prove they come from the server holding the shared key, and the decision of what the app
 * shows when the dashboard can't be verified. The session token itself comes from {@link LocalClient#dashboardToken}.
 *
 * <p><b>REST.</b> {@link #open} sends one request with the session token, and {@code X-Hermux-Nonce: <fresh nonce>};
 * the answer's head must carry {@code X-Hermux-Proof: 1 <kid> <proof>} exactly once, the {@code answer} proof over that
 * nonce, the address dialled and {@code rest <status>} (the body is not covered, so it streams as before). Without a
 * valid proof the answer is dropped unread and {@link NotVerified} ("Hermes isn't answering") is thrown; the caller
 * then drops its token, so the next call says hello again. Without a token nothing is sent at all.
 *
 * <p><b>What the user sees</b> is decided by {@link Watch}, a pure function of the failure reasons. Plain Java (no
 * Android classes) so {@code tools/test_local_dashboard.sh} tests it with a JDK. Nothing here logs.
 */
final class LocalDashboard {
    private LocalDashboard() {}

    static final int PORT = 9119;
    static final int CONNECT_MS = 3000;
    /** The status line and headers of a REST answer. */
    static final int MAX_HEAD = 32768;
    static final String NONCE_HEADER = "X-Hermux-Nonce";
    static final String PROOF_HEADER = "x-hermux-proof";
    /**
     * The hello before an answer from a notification (Approve, Stop) may take this long (each read too): the guard
     * answers it on the dashboard's event loop, which a busy Hermes can hold for a while, and such an answer should wait
     * for that, not fail at once. (Before local authentication a REST call waited up to 120 s for its answer; that wait
     * is unchanged.) Every other call (the page's REST, media) has the token step's 5 s and one try, so a port that
     * answers nothing holds a request only briefly.
     */
    static final int REST_HELLO_MS = 30_000;
    /** Hellos before such an answer gives up when none is answered: each on a new connection, never a body resent. */
    static final int REST_HELLO_TRIES = 2;

    /** The hello of a REST call: {deadline in ms, tries}; the long wait only for answers from a notification. */
    static int[] helloPlan(boolean waitLong) {
        return waitLong ? new int[] {REST_HELLO_MS, REST_HELLO_TRIES} : new int[] {LocalClient.HELLO_DEADLINE_MS, 1};
    }

    // ---- what the user sees (spec 4.3) ----

    static final String ALERT_TITLE = "Hermux stopped talking to Hermes";
    static final String ALERT_TEXT = "Something else on this phone answered instead of Hermes, so Hermux sent it nothing. "
            + "Restart the phone to fix it.";
    static final String ALERT_MORE = "If this comes back, an app installed recently may be the cause.";
    static final String UPDATE_TITLE = "Update the Hermux plugin";
    static final String UPDATE_TEXT = "This Hermux needs the newer plugin in Hermes. Hermux is updating it.";
    /** A plugin the app won't replace by itself (held, or changed by hand). */
    static final String UPDATE_HELD_TEXT = "This Hermux needs the newer plugin in Hermes. Settings → About & help → Hermux plugin → Update anyway.";
    /**
     * The plugin notice's text: "Hermux is updating it" only while {@code PluginSync} will update by itself
     * ({@code wanted}: the plugin is older and the automatic tries are not used up), and never for a plugin held or
     * changed by hand; otherwise it points at Update anyway.
     */
    static String updateText(String state, boolean wanted) {
        if ("held".equals(state) || "modified".equals(state)) return UPDATE_HELD_TEXT;
        return wanted ? UPDATE_TEXT : UPDATE_HELD_TEXT;
    }

    /**
     * What to do with the plugin notice: {@code post} it when it should be up and isn't, or is up with another text;
     * {@code cancel} it when it is up and shouldn't be; else {@code none}.
     */
    static String noticeAction(boolean shown, String shownText, boolean on, String text) {
        if (on) return !shown || shownText == null || !shownText.equals(text) ? "post" : "none";
        return shown ? "cancel" : "none";
    }

    /** The page's callback for the alert banner, and the two alerts it can show. */
    static final String ALERT_CALLBACK = "__hmLocalAlert";
    static final String ALERT_EVENTS = "events", ALERT_DASHBOARD = "dashboard";

    /**
     * The script that tells the page which alert to show: {@code window.__hmLocalAlert && window.__hmLocalAlert('<kind>')},
     * or {@code (null)} for none. Anything but {@link #ALERT_EVENTS} or {@link #ALERT_DASHBOARD} counts as none.
     */
    static String alertJs(String kind) {
        String arg = ALERT_EVENTS.equals(kind) || ALERT_DASHBOARD.equals(kind) ? "'" + kind + "'" : "null";
        return "window." + ALERT_CALLBACK + " && window." + ALERT_CALLBACK + "(" + arg + ")";
    }

    /** The one alert the page shows: the app's own port first (nothing reaches the app), then the dashboard. */
    static String alertKind(boolean events, boolean dashboard) {
        return events ? ALERT_EVENTS : dashboard ? ALERT_DASHBOARD : null;
    }

    // ---- which plugin is installed ----

    /**
     * The {@code BUILD_STAMP} of the first released plugin that answers the hello, or 0 while that release is not cut.
     * While 0, only a plugin at least as new as this APK's own (which answers it) counts as known to.
     *
     * <p>RELEASE-CHECKLIST: before the first release with local authentication, set this to the commit time
     * ({@code git log -1 --format=%ct}) of the merge that brought local authentication into {@code main}: a plugin
     * stamp is its build's last commit time, so every plugin built from that merge on answers the hello and none built
     * before it does. Leaving it at 0 is safe (nothing is sent either way), only less precise.
     */
    static final long P_HELLO = 0;

    /**
     * The plugin state for a {@code HMPLUGIN BUSY <why>} answer: {@code busy-unknown} for {@code unknown} (an old plugin's
     * guard after local authentication's switch can't say whether Hermes works: no automatic retry, and the user's tap
     * first warns that a running answer or job may be cut off), else {@code busy} (tried again by itself).
     */
    static String busyState(String why) {
        return "unknown".equals(why) ? "busy-unknown" : "busy";
    }

    /** What the app knows of the installed plugin: it answers the hello, it is too old to, or it isn't known yet. */
    enum Plugin { HELLO, OLD, UNKNOWN }

    /**
     * From the app's own knowledge only (the stamp {@code PluginSync} last read from disk in Debian, and the stamp of the
     * plugin inside this APK), never from what a port says: {@link Plugin#HELLO} when the installed stamp is at least
     * {@link #P_HELLO} (once set) or at least the APK's; {@link Plugin#UNKNOWN} when no stamp is known.
     */
    static Plugin plugin(String installed, String apk) {
        long i = stamp(installed), a = stamp(apk);
        if (i <= 0) return Plugin.UNKNOWN;
        if ((P_HELLO > 0 && i >= P_HELLO) || (a > 0 && i >= a)) return Plugin.HELLO;
        return Plugin.OLD;
    }

    private static long stamp(String s) {
        if (s == null || s.isEmpty() || s.length() > 12) return -1;
        for (int i = 0; i < s.length(); i++) if (s.charAt(i) < '0' || s.charAt(i) > '9') return -1;
        return Long.parseLong(s);
    }

    // ---- REST with a proof over each answer ----

    /**
     * Not sent, or the answer dropped, with the same words as a dashboard that is down: {@code why} is one of
     * {@link LocalClient#REASONS} ({@code no_answer} also when there was no token, so nothing was sent), and
     * {@code helloFailed} says the connection's hello did not verify (then nothing but the hello was sent).
     */
    static final class NotVerified extends IOException {
        final String why;
        final boolean helloFailed;
        NotVerified(String why, boolean helloFailed) {
            super("Hermes isn't answering");
            this.why = LocalClient.REASONS.contains(why) ? why : "no_hello";
            this.helloFailed = helloFailed;
        }
    }

    /**
     * The session token cache of one caller (the activity, the service): a token is fetched again when asked to, when
     * none is held, or when {@link #dropAll} was called since it was fetched (an answer without a valid proof). Every
     * cache shares that one generation, so one drop reaches all of them. Thread-safe.
     */
    static final class Tokens {
        private static final java.util.concurrent.atomic.AtomicInteger GEN = new java.util.concurrent.atomic.AtomicInteger();
        private String token = "";
        private int gen = -1;

        /** Every cached token is dropped: the next {@link #get} of every cache fetches again. */
        static void dropAll() {
            GEN.incrementAndGet();
            evictIdle();
        }

        /** Current generation counter (incremented by {@link #dropAll}). */
        static int generation() { return GEN.get(); }

        /** The cached token, or a fresh one from {@code fetch} ("" for none). */
        synchronized String get(boolean refresh, java.util.function.Supplier<String> fetch) {
            int g = GEN.get();
            if (refresh || token.isEmpty() || g != gen) {
                String t = fetch.get();
                token = t == null ? "" : t;
                gen = g; // a drop during the fetch makes the next get fetch again
            }
            return token;
        }
    }

    /**
     * True when {@code values} (every {@code X-Hermux-Proof} header of the answer) is exactly one {@code 1 <kid> <proof>}
     * whose proof is the {@code answer} MAC under the key {@code keys} knows by that kid, over {@code nc}, the address
     * dialled and {@code rest <status>}. Anything else, a key that can't be used included, is false.
     */
    static boolean proofOk(LocalClient.KeySet keys, int port, String nc, int status, List<String> values) {
        if (keys == null || values == null || values.size() != 1 || status < 100 || status > 999) return false;
        String v = values.get(0);
        if (v == null || v.length() > 256) return false;
        String[] p = v.split(" ", -1);
        if (p.length != 3 || !"1".equals(p[0]) || !LocalAuth.isKid(p[1]) || !LocalAuth.isHash(p[2])) return false;
        try {
            SecretKeySpec spec = keys.specByKid(p[1]);
            if (spec == null) return false;
            String want = LocalAuth.mac(spec, "answer", "dashboard", LocalAuth.addr(port), nc, LocalAuth.NO_NONCE,
                    "rest " + status, LocalAuth.EMPTY_HASH);
            return LocalAuth.same(want, p[2]);
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** A verified answer: status, reason, headers (in their order, names as sent) and the body as a live stream. */
    static final class Reply implements Closeable {
        final int status;
        final String reason;
        final List<String[]> headers;
        final InputStream body;
        private final Socket sock;

        private Reply(int status, String reason, List<String[]> headers, InputStream body, Socket sock) {
            this.status = status; this.reason = reason; this.headers = headers; this.body = body; this.sock = sock;
        }

        /** A header's value (any case) when it is there exactly once; null otherwise. */
        String header(String name) {
            String found = null;
            int n = 0;
            for (String[] h : headers) if (h[0].equalsIgnoreCase(name)) { found = h[1]; n++; }
            return n == 1 ? found : null;
        }

        boolean chunked() {
            String te = header("transfer-encoding");
            return te != null && te.toLowerCase(Locale.ROOT).contains("chunked");
        }

        @Override public void close() {
            try { sock.close(); } catch (IOException ignored) { }
        }
    }

    /**
     * Sends one request to {@code 127.0.0.1:port} on a connection whose hello verified, and returns its answer once the
     * head's proof checks out too ({@link #proofOk} over this request's own fresh nonce). The hello comes first, on the
     * same socket ({@link LocalClient#open}, role {@code dashboard}: the dashboard guard answers it with a length and
     * keeps the connection open), so the token and the body go only to the server that has just proved it holds the key.
     * {@code token} is the session token: without one nothing is sent at all. {@code accept} and {@code range} are
     * optional headers; a body goes as {@code application/json}. The head must arrive within {@code readMs} in all (the
     * body afterwards gets {@code readMs} per read, so a long stream keeps going). The body stays on the socket; closing
     * the returned stream (or the {@link Reply}) closes it. A failed hello, or a head without a valid proof, malformed or
     * over {@link #MAX_HEAD}: the socket is closed and {@link NotVerified} says why.
     */
    static Reply open(int port, LocalClient.KeySet keys, String method, String path, String token, byte[] body,
                      String accept, String range, int readMs) throws IOException {
        return open(port, keys, method, path, token, body, accept, range, readMs, false);
    }

    private static final int CALL_BUF_SIZE = 8192;
    private static final int STREAM_BUF_SIZE = 65536;
    private static final int POOL_MAX_IDLE = 4;
    private static final long POOL_IDLE_TTL_NANOS = 15_000_000_000L;
    private static final byte[] EMPTY_BYTES = new byte[0];

    /** Verified loopback HTTP/1.1 keep-alive connection held idle for {@link #call} reuse. */
    private static final class PooledConn {
        final int port;
        final Socket sock;
        final BufferedSocketIn in;
        final String kid;
        final int tokenGen;
        long idleAtNanos;

        PooledConn(int port, Socket sock, BufferedSocketIn in, String kid, int tokenGen) {
            this.port = port;
            this.sock = sock;
            this.in = in;
            this.kid = kid;
            this.tokenGen = tokenGen;
            this.idleAtNanos = System.nanoTime();
        }

        void closeQuietly() {
            try { sock.close(); } catch (IOException ignored) { }
        }
    }

    private static final class StalePooled extends IOException {}

    private static final ArrayDeque<PooledConn> IDLE_POOL = new ArrayDeque<>(POOL_MAX_IDLE);

    private static boolean isIdempotent(String method) {
        return "GET".equals(method) || "HEAD".equals(method);
    }

    /** Closes all idle pooled loopback connections (called on memory pressure or token drop). */
    static void evictIdle() {
        List<PooledConn> toClose;
        synchronized (IDLE_POOL) {
            if (IDLE_POOL.isEmpty()) return;
            toClose = new ArrayList<>(IDLE_POOL);
            IDLE_POOL.clear();
        }
        for (PooledConn c : toClose) c.closeQuietly();
    }

    private static void evictPort(int port) {
        List<PooledConn> toClose = null;
        synchronized (IDLE_POOL) {
            for (Iterator<PooledConn> it = IDLE_POOL.iterator(); it.hasNext(); ) {
                PooledConn c = it.next();
                if (c.port == port) {
                    it.remove();
                    if (toClose == null) toClose = new ArrayList<>(2);
                    toClose.add(c);
                }
            }
        }
        if (toClose != null) for (PooledConn c : toClose) c.closeQuietly();
    }

    private static PooledConn checkout(int port, LocalClient.KeySet keys) {
        long now = System.nanoTime();
        int gen = Tokens.generation();
        List<PooledConn> toClose = null;
        PooledConn picked = null;
        synchronized (IDLE_POOL) {
            for (Iterator<PooledConn> it = IDLE_POOL.iterator(); it.hasNext(); ) {
                PooledConn c = it.next();
                long age = now - c.idleAtNanos;
                boolean dead = age < 0 || age > POOL_IDLE_TTL_NANOS
                        || c.tokenGen != gen
                        || c.sock.isClosed() || !c.sock.isConnected()
                        || c.sock.isInputShutdown() || c.sock.isOutputShutdown()
                        || c.in.available() != 0;
                if (dead) {
                    it.remove();
                    if (toClose == null) toClose = new ArrayList<>(2);
                    toClose.add(c);
                    continue;
                }
                if (c.port != port) continue;
                boolean keyOk;
                try {
                    keyOk = c.kid != null && keys != null && keys.specByKid(c.kid) != null;
                } catch (RuntimeException e) {
                    keyOk = false;
                }
                if (!keyOk) {
                    it.remove();
                    if (toClose == null) toClose = new ArrayList<>(2);
                    toClose.add(c);
                    continue;
                }
                it.remove();
                picked = c;
                break;
            }
        }
        if (toClose != null) for (PooledConn c : toClose) c.closeQuietly();
        return picked;
    }

    private static void checkin(PooledConn c) {
        if (c == null) return;
        if (c.tokenGen != Tokens.generation()
                || c.sock.isClosed() || !c.sock.isConnected()
                || c.sock.isInputShutdown() || c.sock.isOutputShutdown()
                || c.in.available() != 0) {
            c.closeQuietly();
            return;
        }
        c.idleAtNanos = System.nanoTime();
        PooledConn evicted = null;
        synchronized (IDLE_POOL) {
            if (IDLE_POOL.size() >= POOL_MAX_IDLE) evicted = IDLE_POOL.pollLast();
            IDLE_POOL.offerFirst(c);
        }
        if (evicted != null) evicted.closeQuietly();
    }

    private static LocalClient.Session dialHello(int port, LocalClient.KeySet keys, boolean waitLong) throws NotVerified {
        int[] plan = helloPlan(waitLong);
        LocalClient.Session session = null;
        for (int attempt = 1; session == null; attempt++) {
            try {
                session = LocalClient.open("dashboard", port, keys, plan[0]);
            } catch (LocalClient.Unverified u) {
                // Nothing but the hello was sent. With the long wait, a hello without an answer (a busy dashboard, or
                // none) gets one more try on a new connection with a new hello; any other failure is final.
                if (!"no_answer".equals(u.why) || attempt >= plan[1]) throw new NotVerified(u.why, true);
            }
        }
        return session;
    }

    private static byte[] buildRequestHead(int port, String method, String path, String token, String nc,
                                           byte[] body, String accept, String range, boolean keepAlive) {
        StringBuilder h = new StringBuilder(256);
        h.append(method).append(' ').append(path).append(" HTTP/1.1\r\nHost: ").append(LocalAuth.addr(port))
         .append(keepAlive ? "\r\nConnection: keep-alive\r\n" : "\r\nConnection: close\r\n");
        if (accept != null) h.append("Accept: ").append(accept).append("\r\n");
        h.append("X-Hermes-Session-Token: ").append(token).append("\r\n");
        h.append(NONCE_HEADER).append(": ").append(nc).append("\r\n");
        if (range != null) h.append("Range: ").append(range).append("\r\n");
        if (body != null) h.append("Content-Type: application/json\r\nContent-Length: ").append(body.length).append("\r\n");
        h.append("\r\n");
        return h.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static void writeRequest(OutputStream out, byte[] head, byte[] body) throws IOException {
        if (body == null || body.length == 0) {
            out.write(head);
        } else if (body.length <= 8192) {
            byte[] combined = new byte[head.length + body.length];
            System.arraycopy(head, 0, combined, 0, head.length);
            System.arraycopy(body, 0, combined, head.length, body.length);
            out.write(combined);
        } else {
            out.write(head);
            out.write(body);
        }
        out.flush();
    }

    private static boolean responseCloses(List<String[]> headers) {
        for (String[] h : headers) {
            if (!h[0].equalsIgnoreCase("connection")) continue;
            for (String tok : h[1].split(",")) {
                if ("close".equalsIgnoreCase(tok.trim())) return true;
            }
        }
        return false;
    }

    private static String singleHeader(List<String[]> headers, String name) {
        String found = null;
        int n = 0;
        for (String[] h : headers) if (h[0].equalsIgnoreCase(name)) { found = h[1]; n++; }
        return n == 1 ? found : null;
    }

    private static boolean hasHeader(List<String[]> headers, String name) {
        for (String[] h : headers) if (h[0].equalsIgnoreCase(name)) return true;
        return false;
    }

    private static long parseContentLength(String length) {
        if (length == null || length.isEmpty() || length.length() > 10) return -1;
        for (int i = 0; i < length.length(); i++) if (length.charAt(i) < '0' || length.charAt(i) > '9') return -1;
        long n = Long.parseLong(length);
        return n > Integer.MAX_VALUE - 8 ? -1 : n;
    }

    /** As above; {@code waitLong} gives the hello {@link #helloPlan}'s long wait (answers from a notification). */
    static Reply open(int port, LocalClient.KeySet keys, String method, String path, String token, byte[] body,
                      String accept, String range, int readMs, boolean waitLong) throws IOException {
        if (token == null || token.isEmpty() || !LocalClient.isToken(token)) throw new NotVerified("no_answer", false);
        LocalClient.Session session = dialHello(port, keys, waitLong);
        Socket sock = session.handOff();
        String nc = LocalAuth.nonce();
        boolean ok = false;
        try {
            byte[] headBytes = buildRequestHead(port, method, path, token, nc, body, accept, range, false);
            sock.setSoTimeout(readMs);
            writeRequest(sock.getOutputStream(), headBytes, body);
            BufferedSocketIn in = new BufferedSocketIn(sock.getInputStream(), sock, STREAM_BUF_SIZE);
            String head = readHead(in, sock, System.nanoTime() + readMs * 1_000_000L, readMs);
            if (head == null) throw new NotVerified("no_hello", false);
            sock.setSoTimeout(readMs);
            String[] lines = head.split("\r\n", -1);
            int status = statusOf(lines[0]);
            if (status < 0) throw new NotVerified("no_hello", false);
            String[] st = lines[0].split(" ", 3);
            String reason = st.length > 2 ? st[2].trim() : "";
            List<String[]> hs = new ArrayList<>();
            List<String> proofs = new ArrayList<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon <= 0) throw new NotVerified("no_hello", false);
                String name = lines[i].substring(0, colon).trim(), val = lines[i].substring(colon + 1).trim();
                hs.add(new String[] {name, val});
                if (name.equalsIgnoreCase(PROOF_HEADER)) proofs.add(val);
            }
            if (!proofOk(keys, port, nc, status, proofs)) {
                evictPort(port);
                throw new NotVerified("bad_proof", false);
            }
            ok = true;
            return new Reply(status, reason, Collections.unmodifiableList(hs), in, sock);
        } finally {
            if (!ok) try { sock.close(); } catch (IOException ignored) { }
        }
    }

    /** One request, its whole answer read: {status, body as UTF-8} (a chunked body joined). As {@link #open}. */
    static String[] call(int port, LocalClient.KeySet keys, String method, String path, String token, String body,
                         int readMs) throws IOException {
        return call(port, keys, method, path, token, body, readMs, false);
    }

    /**
     * As above; {@code waitLong} as in {@link #open}. Idempotent {@code GET}/{@code HEAD} calls reuse a bounded
     * HTTP/1.1 keep-alive pool of verified loopback sockets (each request still carries a fresh {@code X-Hermux-Nonce}
     * and verifies {@code X-Hermux-Proof}); stale pooled sockets transparently retry once on a fresh verified hello.
     */
    static String[] call(int port, LocalClient.KeySet keys, String method, String path, String token, String body,
                         int readMs, boolean waitLong) throws IOException {
        if (token == null || token.isEmpty() || !LocalClient.isToken(token)) throw new NotVerified("no_answer", false);
        byte[] payload = body == null ? null : body.getBytes(StandardCharsets.UTF_8);
        boolean keepAlive = isIdempotent(method);
        if (keepAlive) {
            PooledConn pooled = checkout(port, keys);
            if (pooled != null) {
                try {
                    return executeCall(pooled, port, keys, method, path, token, payload, readMs, true, true);
                } catch (StalePooled e) {
                    pooled.closeQuietly();
                }
            }
        }
        int gen = Tokens.generation();
        LocalClient.Session session = dialHello(port, keys, waitLong);
        String kid = session.kid();
        Socket sock = session.handOff();
        PooledConn fresh;
        try {
            fresh = new PooledConn(port, sock, new BufferedSocketIn(sock.getInputStream(), sock, CALL_BUF_SIZE), kid, gen);
        } catch (IOException e) {
            try { sock.close(); } catch (IOException ignored) { }
            throw e;
        }
        try {
            return executeCall(fresh, port, keys, method, path, token, payload, readMs, keepAlive, false);
        } catch (StalePooled impossible) {
            fresh.closeQuietly();
            throw new NotVerified("no_hello", false);
        }
    }

    private static String[] executeCall(PooledConn conn, int port, LocalClient.KeySet keys, String method, String path,
                                        String token, byte[] payload, int readMs, boolean keepAlive, boolean reused)
            throws IOException {
        String nc = LocalAuth.nonce();
        boolean returned = false;
        try {
            byte[] headBytes = buildRequestHead(port, method, path, token, nc, payload, "application/json", null, keepAlive);
            try {
                conn.sock.setSoTimeout(readMs);
                writeRequest(conn.sock.getOutputStream(), headBytes, payload);
            } catch (IOException e) {
                if (reused) throw new StalePooled();
                throw e;
            }
            long beforeRead = conn.in.totalRead();
            String head;
            try {
                head = readHead(conn.in, conn.sock, System.nanoTime() + readMs * 1_000_000L, readMs);
            } catch (SocketTimeoutException e) {
                throw e;
            } catch (IOException e) {
                if (reused && conn.in.totalRead() == beforeRead) throw new StalePooled();
                throw e;
            }
            if (head == null) {
                if (reused && conn.in.totalRead() == beforeRead) throw new StalePooled();
                throw new NotVerified("no_hello", false);
            }
            conn.sock.setSoTimeout(readMs);
            String[] lines = head.split("\r\n", -1);
            int status = statusOf(lines[0]);
            if (status < 0) throw new NotVerified("no_hello", false);
            boolean http11 = lines[0].startsWith("HTTP/1.1 ");
            List<String[]> hs = new ArrayList<>();
            List<String> proofs = new ArrayList<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon <= 0) throw new NotVerified("no_hello", false);
                String name = lines[i].substring(0, colon).trim(), val = lines[i].substring(colon + 1).trim();
                hs.add(new String[] {name, val});
                if (name.equalsIgnoreCase(PROOF_HEADER)) proofs.add(val);
            }
            if (!proofOk(keys, port, nc, status, proofs)) {
                evictPort(port);
                throw new NotVerified("bad_proof", false);
            }
            String te = singleHeader(hs, "transfer-encoding");
            boolean chunked = te != null && te.toLowerCase(Locale.ROOT).contains("chunked");
            long clen = parseContentLength(singleHeader(hs, "content-length"));
            byte[] rest;
            boolean bodyComplete;
            if ("HEAD".equals(method) || status == 204 || status == 304) {
                rest = EMPTY_BYTES;
                bodyComplete = true;
            } else if (chunked) {
                ChunkedInputStream cis = new ChunkedInputStream(conn.in);
                rest = readAll(cis);
                bodyComplete = cis.isCleanEnd() && !hasHeader(hs, "content-length");
            } else if (clen >= 0) {
                rest = readExactOrEof(conn.in, clen);
                bodyComplete = (rest.length == clen);
            } else {
                rest = readAll(conn.in);
                bodyComplete = false;
            }
            if (keepAlive && bodyComplete && http11 && !responseCloses(hs) && conn.in.available() == 0) {
                returned = true;
                checkin(conn);
            }
            return new String[] {String.valueOf(status), new String(rest, StandardCharsets.UTF_8)};
        } finally {
            if (!returned) conn.closeQuietly();
        }
    }

    /** {@code HTTP/1.x NNN[ reason]}: the status, or -1. */
    static int statusOf(String line) {
        if (line == null || !line.startsWith("HTTP/1.") || line.length() < 12 || line.charAt(8) != ' ') return -1;
        String code = line.substring(9, 12);
        for (int i = 0; i < 3; i++) if (code.charAt(i) < '0' || code.charAt(i) > '9') return -1;
        if (line.length() > 12 && line.charAt(12) != ' ') return -1;
        return Integer.parseInt(code);
    }

    /** Buffered socket reader whose {@link #available()} reports only buffered bytes (no syscall), and whose
     *  {@link #close()} closes the underlying socket. */
    private static final class BufferedSocketIn extends InputStream {
        private final InputStream raw;
        private final Socket sock;
        private final byte[] buf;
        private int pos, lim;
        private long totalRead;

        BufferedSocketIn(InputStream raw, Socket sock, int size) {
            this.raw = raw;
            this.sock = sock;
            this.buf = new byte[size];
        }

        long totalRead() { return totalRead; }

        @Override public int available() { return lim - pos; }

        private boolean fill() throws IOException {
            int n = raw.read(buf, 0, buf.length);
            if (n <= 0) return false;
            pos = 0;
            lim = n;
            totalRead += n;
            return true;
        }

        @Override public int read() throws IOException {
            if (pos == lim && !fill()) return -1;
            return buf[pos++] & 0xff;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (len <= 0) return 0;
            if (pos < lim) {
                int take = Math.min(len, lim - pos);
                System.arraycopy(buf, pos, b, off, take);
                pos += take;
                return take;
            }
            if (len >= buf.length) {
                int n = raw.read(b, off, len);
                if (n > 0) totalRead += n;
                return n;
            }
            if (!fill()) return -1;
            int take = Math.min(len, lim - pos);
            System.arraycopy(buf, pos, b, off, take);
            pos += take;
            return take;
        }

        @Override public void close() throws IOException {
            try { raw.close(); } finally { sock.close(); }
        }
    }

    /** Streaming HTTP/1.1 Transfer-Encoding: chunked decoder; avoids buffering the whole response in heap. */
    static final class ChunkedInputStream extends InputStream {
        private static final int MAX_TRAILERS = 8192;
        private final InputStream in;
        private int rem = 0;
        private boolean eof = false;
        private boolean cleanEnd = false;
        private boolean needCrLf = false;

        ChunkedInputStream(InputStream in) { this.in = in; }

        /** True when the terminating {@code 0} chunk and trailing header block through its blank line were consumed cleanly. */
        boolean isCleanEnd() { return cleanEnd; }

        private boolean consumeTrailers() throws IOException {
            int total = 0;
            while (true) {
                int lineLen = 0;
                while (true) {
                    int c = in.read();
                    if (c < 0) return false;
                    if (++total > MAX_TRAILERS) return false;
                    if (c == '\r') {
                        int lf = in.read();
                        if (lf != '\n') return false;
                        total++;
                        break;
                    }
                    if (c == '\n') break;
                    lineLen++;
                }
                if (lineLen == 0) return true;
            }
        }

        private boolean nextChunk() throws IOException {
            if (eof) return false;
            if (needCrLf) {
                int cr = in.read();
                if (cr < 0) { eof = true; return false; }
                if (cr == '\r') {
                    int lf = in.read();
                    if (lf != '\n') { eof = true; return false; }
                } else if (cr != '\n') {
                    eof = true;
                    return false;
                }
                needCrLf = false;
            }
            StringBuilder sb = new StringBuilder(16);
            while (true) {
                int c = in.read();
                if (c < 0) { eof = true; return false; }
                if (c == '\r') {
                    int lf = in.read();
                    if (lf != '\n') { eof = true; return false; }
                    break;
                }
                if (c == '\n') break;
                if (sb.length() < 64) sb.append((char) c);
            }
            String line = sb.toString();
            int semi = line.indexOf(';');
            String hex = (semi >= 0 ? line.substring(0, semi) : line).trim();
            int n;
            try { n = Integer.parseInt(hex, 16); } catch (NumberFormatException e) { eof = true; return false; }
            if (n < 0) { eof = true; return false; }
            if (n == 0) {
                eof = true;
                cleanEnd = consumeTrailers();
                return false;
            }
            rem = n;
            needCrLf = true;
            return true;
        }

        @Override public int read() throws IOException {
            if (rem == 0 && !nextChunk()) return -1;
            int c = in.read();
            if (c < 0) { eof = true; return -1; }
            rem--;
            return c;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (len <= 0) return 0;
            if (rem == 0 && !nextChunk()) return -1;
            int r = in.read(b, off, Math.min(len, rem));
            if (r < 0) { eof = true; return -1; }
            rem -= r;
            return r;
        }

        @Override public void close() throws IOException {
            in.close();
        }
    }

    /**
     * The head up to (not including) the blank line; null when it ends early or passes {@link #MAX_HEAD}. The whole head
     * must arrive by {@code deadline} (System.nanoTime): each blocking read waits only for what is left of it (at most
     * {@code readMs}), so a server sending a byte at a time can't stretch it.
     */
    static String readHead(InputStream in, Socket sock, long deadline, int readMs) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream(512);
        int a = -1, b = -1, c = -1;
        while (true) {
            if (in.available() == 0) {
                long left = (deadline - System.nanoTime()) / 1_000_000L;
                if (left <= 0) throw new java.net.SocketTimeoutException("head");
                sock.setSoTimeout((int) Math.max(1, Math.min(readMs, left)));
            }
            int x = in.read();
            if (x < 0) return null;
            if (head.size() >= MAX_HEAD) return null;
            head.write(x);
            if (a == '\r' && b == '\n' && c == '\r' && x == '\n') {
                byte[] all = head.toByteArray();
                return new String(all, 0, all.length - 4, StandardCharsets.ISO_8859_1);
            }
            a = b; b = c; c = x;
        }
    }

    /**
     * The body by its {@code Content-Length} (plain digits; fewer bytes when the stream ends first), so the call doesn't
     * wait for the server to close; to the end of the stream without one.
     */
    static byte[] readLength(InputStream in, String length) throws IOException {
        long n = parseContentLength(length);
        if (n < 0) return readAll(in);
        return readExactOrEof(in, n);
    }

    private static byte[] readExactOrEof(InputStream in, long n) throws IOException {
        if (n == 0) return EMPTY_BYTES;
        ByteArrayOutputStream all = new ByteArrayOutputStream((int) Math.min(n, 65536));
        byte[] buf = LocalClient.borrowBuf16k();
        try {
            long left = n;
            while (left > 0) {
                int r = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (r <= 0) break;
                all.write(buf, 0, r);
                left -= r;
            }
            return all.toByteArray();
        } finally {
            LocalClient.returnBuf16k(buf);
        }
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        byte[] buf = LocalClient.borrowBuf16k();
        try {
            for (int r; (r = in.read(buf)) > 0; ) all.write(buf, 0, r);
            return all.toByteArray();
        } finally {
            LocalClient.returnBuf16k(buf);
        }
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
            if (n <= 0) break;
            out.write(b, eol + 2, Math.max(0, Math.min(n, b.length - eol - 2)));
            i = eol + 2 + n + 2;
        }
        return out.toByteArray();
    }

    // ---- what to do when the dashboard isn't verified ----

    /**
     * The app's reaction to each try at the dashboard's token (a pure function of the reasons, the app's knowledge of
     * the plugin and the time): nothing answering ({@code no_answer}) is Hermes starting, no alert; something answering
     * without a valid hello ({@code no_hello}, {@code old_version}) is an older plugin when the app knows it is
     * ({@link Plugin#OLD}: the "Update the Hermux plugin" notice), nothing while it is being updated, and otherwise the key
     * is shared again once (a dashboard of ours whose key file is missing answers without a hello too) and, with a
     * plugin known to answer the hello, an alert once it was seen twice at least {@link #NO_HELLO_GAP_MS} apart; a hello
     * naming another address ({@code bad_addr}) is an alert at once; a wrong proof or an unknown key id ({@code bad_proof},
     * {@code unknown_kid}) may be Termux's copy of the key being out of date, so the key is shared again (once in an
     * episode, through Termux, never to the port), the dashboard is tried again after {@link #STALE_RETRY_MS} and once
     * more at {@link #STALE_LAST_MS} after the share (a slow Termux start), and a failure after that is an alert only
     * when the share was handed over; {@code refused} after a good hello is our own dashboard, no alert. A verified hello
     * ends the episode and clears everything. Each {@link Step} asks for at most one later try. Before an alert an
     * episode asks for a few (the 10 s no-hello try, the wait until 20 s after a share, the 5 s and 20 s tries after a
     * stale key), and a no-hello first seen again after {@link #NO_HELLO_WINDOW_MS} asks for one more 10 s try; once an
     * alert is up, at most {@link #ALERT_TRIES} more, spaced 30 s doubling to 5 min, counted only when one is due. So the
     * tries are bounded and spread out, and nothing loops. Thread-safe.
     */
    static final class Watch {
        enum Act { NONE, CLEAR, UPDATE_PLUGIN, SHARE_KEY, ALERT }

        /** What to do now, and when to try again ({@code recheckMs}; -1 for no later try). */
        static final class Step {
            final Act act;
            final long recheckMs;
            Step(Act act, long recheckMs) { this.act = act; this.recheckMs = recheckMs; }
            @Override public String toString() { return act + (recheckMs >= 0 ? "+" + recheckMs : ""); }
        }

        static final long NO_HELLO_GAP_MS = 10_000;
        /** A first {@code no_hello} older than this no longer counts towards a second one. */
        static final long NO_HELLO_WINDOW_MS = 300_000;
        /** After the key was shared: the first try again, and the last one before an alert. */
        static final long STALE_RETRY_MS = 5_000, STALE_LAST_MS = 20_000;
        /** While an alert is up the dashboard is tried again, so it can clear: 30 s, then doubling to 5 min, 8 times. */
        static final long ALERT_FIRST_MS = 30_000, ALERT_CAP_MS = 300_000;
        static final int ALERT_TRIES = 8;

        private static final Step NONE = new Step(Act.NONE, -1), CLEAR = new Step(Act.CLEAR, -1),
                UPDATE = new Step(Act.UPDATE_PLUGIN, -1),
                SHARE = new Step(Act.SHARE_KEY, -1);

        private long firstNoHello = -1, sharedAt = -1;
        private boolean handed, lastAsked;
        private int alerts;
        /** When the alert's later try is due (monotonic ms); -1 while none is scheduled. */
        private long alertDueAt = -1;

        /**
         * An alert, with the next later try while it is up (bounded: {@link #ALERT_TRIES}, then none). A failure before
         * the scheduled try is due (the page's own calls, say) neither counts as a try nor moves it (it asks again for the
         * same due time, so a try the caller replaced meanwhile is restored): only a failure at or after the due time
         * counts, so the tries stay spread out for as long as they last.
         */
        private Step alert(long nowMs) {
            if (alertDueAt >= 0 && nowMs < alertDueAt) return new Step(Act.ALERT, alertDueAt - nowMs);
            int n = alerts++;
            if (n >= ALERT_TRIES) {
                alertDueAt = -1;
                return new Step(Act.ALERT, -1);
            }
            long d = Math.min(ALERT_CAP_MS, ALERT_FIRST_MS << Math.min(n, 10));
            alertDueAt = nowMs + d;
            return new Step(Act.ALERT, d);
        }

        /** A hello verified (and a token came back): alerts and notices go, and every count starts again. */
        synchronized Step verified() {
            firstNoHello = -1;
            sharedAt = -1;
            handed = false;
            lastAsked = false;
            alerts = 0;
            alertDueAt = -1;
            return CLEAR;
        }

        /** After {@link Act#SHARE_KEY}: whether the key's command reached Termux (else a later failure alerts nobody). */
        synchronized void shared(boolean handedOver) { handed = handedOver; }

        /** The key is shared now when it wasn't in this episode yet. */
        private boolean shareNow(long nowMs) {
            if (sharedAt >= 0) return false;
            sharedAt = nowMs;
            handed = false;
            lastAsked = false;
            return true;
        }

        /** One try failed with {@code why} (one of {@link LocalClient#REASONS}) at {@code nowMs} (a monotonic clock). */
        synchronized Step failed(String why, long nowMs, Plugin plugin, boolean updating) {
            if (why == null) why = "no_hello";
            switch (why) {
                case "no_answer":
                    firstNoHello = -1; // starting (or restarting): a no_hello on either side of it is not "twice"
                    return NONE;
                case "refused":
                    return NONE; // the hello proved our key: our dashboard, which refused this one token step
                case "bad_addr":
                    return alert(nowMs);
                case "unknown_kid":
                case "bad_proof": {
                    if (shareNow(nowMs)) return new Step(Act.SHARE_KEY, STALE_RETRY_MS);
                    long since = nowMs - sharedAt;
                    if (since < STALE_RETRY_MS) return NONE; // the key may still be on its way
                    if (since < STALE_LAST_MS) {
                        if (lastAsked) return NONE;
                        lastAsked = true;
                        return new Step(Act.NONE, STALE_LAST_MS - since); // Termux may be slow to start: one more try
                    }
                    return handed ? alert(nowMs) : NONE;
                }
                default: { // no_hello, old_version
                    if (plugin == Plugin.OLD) return UPDATE;
                    if (updating) {
                        firstNoHello = -1;
                        return NONE;
                    }
                    boolean share = shareNow(nowMs); // sharing never touches the port
                    if (plugin != Plugin.HELLO) {
                        firstNoHello = -1;
                        return share ? SHARE : NONE;
                    }
                    if (firstNoHello < 0 || nowMs - firstNoHello > NO_HELLO_WINDOW_MS) {
                        firstNoHello = nowMs;
                        return new Step(share ? Act.SHARE_KEY : Act.NONE, NO_HELLO_GAP_MS);
                    }
                    if (nowMs - firstNoHello >= NO_HELLO_GAP_MS) {
                        // The key was shared in this episode: give Termux until STALE_LAST_MS after it, once.
                        long since = nowMs - sharedAt;
                        if (sharedAt >= 0 && since < STALE_LAST_MS) {
                            if (lastAsked) return NONE;
                            lastAsked = true;
                            return new Step(Act.NONE, STALE_LAST_MS - since);
                        }
                        return alert(nowMs);
                    }
                    return share ? SHARE : NONE;
                }
            }
        }
    }

    /** Builds a header map for {@code WebResourceResponse}: the headers a media answer passes on, plus no-store. */
    static Map<String, String> mediaHeaders(Reply r) {
        Map<String, String> hs = new LinkedHashMap<>();
        for (String[] h : r.headers) {
            String ln = h[0].toLowerCase(Locale.ROOT);
            if (ln.equals("content-length") || ln.equals("content-range") || ln.equals("accept-ranges")) hs.put(h[0], h[1]);
        }
        hs.put("Cache-Control", "no-store");
        return hs;
    }
}
