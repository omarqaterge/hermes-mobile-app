package com.omarqaterge.hermesmobile;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * The building blocks of local authentication ({@code hermux-local-v1}): before a client sends anything private to a
 * server on this phone's loopback address, the server proves it holds the shared key, over the client's fresh nonce and
 * the address the client dialled; the client then signs its one request with the same key. {@link LocalClient} is the
 * client half; the server halves come later. The Python twin is {@code hermes-plugin/hermes-mobile/local_auth.py}; both
 * are checked against {@code tools/local-auth-vectors.json}.
 *
 * <p>A proof or MAC is lowercase hex HMAC-SHA256 under the key over eight fields joined by {@code \n} (no trailing
 * newline): {@code hermux-local-v1}, {@code dir}, {@code role}, {@code addr}, {@code nc}, {@code ns}, {@code what},
 * {@code hash}. Every field has a fixed alphabet with no control characters, and {@link #mac} refuses any field outside
 * it (a newline above all), so one field can never spill into the next and two different field lists can never give the
 * same message. Plain Java (no Android classes) so {@code tools/test_local_auth.sh} tests it with a JDK. Nothing here logs.
 */
final class LocalAuth {
    private LocalAuth() {}

    /** The first field of every MAC message: the protocol and its version. */
    static final String VERSION = "hermux-local-v1";
    /** {@code sha256hex} of nothing: the {@code hash} field of a message without a body. */
    static final String EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    /** Which side made a MAC: a server's hello proof, a client's request, a proof over an answer. */
    static final List<String> DIRS = Collections.unmodifiableList(Arrays.asList("server", "client", "answer"));
    /** One label per local server, so a proof for one is never valid for another. */
    static final List<String> ROLES = Collections.unmodifiableList(Arrays.asList("dashboard", "events", "ticker", "bghost"));
    /** {@code ns} of a message that has no server nonce. */
    static final String NO_NONCE = "-";
    /** Shortest key accepted (after trimming), so a mistaken empty or tiny key is refused instead of used. */
    static final int MIN_KEY = 16;
    /** Longest {@code what} field. */
    static final int MAX_WHAT = 2048;

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final char[] HEX = "0123456789abcdef".toCharArray();
    private static final ThreadLocal<Mac> HMAC = new ThreadLocal<>();
    private static final ThreadLocal<MessageDigest> SHA256 = new ThreadLocal<>();

    private static Mac hmacInstance() throws GeneralSecurityException {
        Mac m = HMAC.get();
        if (m == null) {
            m = Mac.getInstance("HmacSHA256");
            HMAC.set(m);
        }
        return m;
    }

    private static MessageDigest sha256Instance() throws GeneralSecurityException {
        MessageDigest md = SHA256.get();
        if (md == null) {
            md = MessageDigest.getInstance("SHA-256");
            SHA256.set(md);
        } else {
            md.reset();
        }
        return md;
    }

    /** A fresh nonce: 16 random bytes as 32 lowercase hex characters. */
    static String nonce() {
        byte[] b = new byte[16];
        RANDOM.nextBytes(b);
        return hex(b);
    }

    /** The key id: the first 8 hex characters of SHA-256 over {@code hermux-kid-v1\n} and the trimmed key text. */
    static String kid(String key) {
        return sha256hex(("hermux-kid-v1\n" + keyText(key)).getBytes(StandardCharsets.UTF_8)).substring(0, 8);
    }

    /** Validates {@code key} via {@link #keyText} and builds a reusable HMAC-SHA256 key spec. */
    static SecretKeySpec keySpec(String key) {
        return new SecretKeySpec(keyText(key).getBytes(StandardCharsets.UTF_8), "HmacSHA256");
    }

    /**
     * The MAC of one message. Throws {@link IllegalArgumentException} (naming the field, never its value) when a field is
     * missing or outside its alphabet: {@code dir} and {@code role} from their lists, {@code addr} {@code 127.0.0.1:<port>},
     * {@code nc} a nonce, {@code ns} a nonce or {@code -}, {@code what} printable ASCII (spaces allowed), {@code hash} 64
     * lowercase hex characters.
     */
    static String mac(String key, String dir, String role, String addr, String nc, String ns, String what, String hash) {
        return mac(keySpec(key), dir, role, addr, nc, ns, what, hash);
    }

    /** As {@link #mac(String, String, String, String, String, String, String, String)} with a pre-validated key spec. */
    static String mac(SecretKeySpec spec, String dir, String role, String addr, String nc, String ns, String what, String hash) {
        if (spec == null) throw new IllegalArgumentException("key");
        if (!DIRS.contains(dir)) throw new IllegalArgumentException("dir");
        if (!ROLES.contains(role)) throw new IllegalArgumentException("role");
        if (!isAddr(addr)) throw new IllegalArgumentException("addr");
        if (!isNonce(nc)) throw new IllegalArgumentException("nc");
        if (!NO_NONCE.equals(ns) && !isNonce(ns)) throw new IllegalArgumentException("ns");
        if (!isWhat(what)) throw new IllegalArgumentException("what");
        if (!isHash(hash)) throw new IllegalArgumentException("hash");
        String msg = VERSION + "\n" + dir + "\n" + role + "\n" + addr + "\n" + nc + "\n" + ns + "\n" + what + "\n" + hash;
        try {
            Mac m = hmacInstance();
            m.init(spec);
            return hex(m.doFinal(msg.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            HMAC.remove();
            throw new IllegalStateException("HmacSHA256 unavailable");
        }
    }

    /** Lowercase hex SHA-256 of some bytes ({@code null} counts as none). */
    static String sha256hex(byte[] b) {
        if (b == null || b.length == 0) return EMPTY_HASH;
        try {
            return hex(sha256Instance().digest(b));
        } catch (GeneralSecurityException e) {
            SHA256.remove();
            throw new IllegalStateException("SHA-256 unavailable");
        }
    }

    /**
     * Constant-time equality for MACs, proofs and nonces: false when either is null or the lengths differ, otherwise every
     * character is compared whatever the first difference (an XOR loop; {@code MessageDigest.isEqual} is not relied on
     * because its timing has varied between builds).
     */
    static boolean same(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int d = 0;
        for (int i = 0; i < a.length(); i++) d |= a.charAt(i) ^ b.charAt(i);
        return d == 0;
    }

    /**
     * True when {@code got} is the nonce {@code want} (compared in constant time); false whenever {@code want} is not a
     * nonce (no run under way, say), so an unset value never matches an unset value.
     */
    static boolean nonceMatches(String want, String got) {
        return isNonce(want) && same(want, got);
    }

    /**
     * The nonce one awaited result must carry (a command's result broadcast, say): {@link #arm} makes a fresh one for
     * each run, {@link #take} accepts only that nonce, once, and nothing while none is awaited. Never logged. Thread-safe.
     */
    static final class Awaited {
        private final java.util.concurrent.atomic.AtomicReference<String> want = new java.util.concurrent.atomic.AtomicReference<>();

        /** A fresh nonce for the next result (the one before it no longer counts). */
        String arm() {
            String n = nonce();
            want.set(n);
            return n;
        }

        /** No result is awaited any more. */
        void clear() { want.set(null); }

        /** True whenever {@code got} is the awaited nonce (constant time), without using it up: for a result that comes
         *  in more than one message (an install session's prompt, then its final answer). */
        boolean matches(String got) {
            return nonceMatches(want.get(), got);
        }

        /** True, once, when {@code got} is the awaited nonce (constant time); false otherwise, and then nothing changes. */
        boolean take(String got) {
            String w = want.get();
            return nonceMatches(w, got) && want.compareAndSet(w, null);
        }
    }

    private static final java.util.concurrent.atomic.AtomicInteger RUNS = new java.util.concurrent.atomic.AtomicInteger(RANDOM.nextInt());

    /**
     * The request code of one run's result PendingIntent: {@code base} plus the next value of one process-wide counter
     * that starts at a random value (so neither a new activity nor a new process starts again at the same code), in
     * {@code 0..0xffff}. Callers also pass {@code FLAG_CANCEL_CURRENT}, so a code met again replaces the old intent.
     */
    static int nextRequestCode(int base) {
        return requestCode(base, RUNS.incrementAndGet());
    }

    /** {@code base} plus the low 16 bits of {@code run}. */
    static int requestCode(int base, int run) {
        return base + (run & 0xffff);
    }

    /** True for exactly 32 lowercase hex characters; anything else is never "close enough". */
    static boolean isNonce(String s) { return isHex(s, 32); }

    /** True for a key id: exactly 8 lowercase hex characters. */
    static boolean isKid(String s) { return isHex(s, 8); }

    /** True for a {@code hash} field: exactly 64 lowercase hex characters. */
    static boolean isHash(String s) { return isHex(s, 64); }

    /** True for {@code 127.0.0.1:<port>} with a port from 1 to 65535 written without leading zeros. */
    static boolean isAddr(String s) {
        String p = "127.0.0.1:";
        if (s == null || !s.startsWith(p)) return false;
        String n = s.substring(p.length());
        if (n.isEmpty() || n.length() > 5 || n.charAt(0) == '0') return false;
        for (int i = 0; i < n.length(); i++) if (n.charAt(i) < '0' || n.charAt(i) > '9') return false;
        int port = Integer.parseInt(n);
        return port >= 1 && port <= 65535;
    }

    /** The address a client dials and a server names for a port. */
    static String addr(int port) { return "127.0.0.1:" + port; }

    /**
     * The key id a client's hello names (its {@code kid} hint), or null: a hint that isn't exactly 8 lowercase hex
     * characters counts as absent. The hint is not secret; a server proves with the accepted key it names, else with
     * its current key.
     */
    static String hint(String kid) { return isKid(kid) ? kid : null; }

    /**
     * The arguments of a hello's query {@code v=<n>&nc=<nonce>[&kid=<kid>]} (any order, each at most once, nothing
     * else): {@code {nc, kid}} with {@code kid} null when absent or malformed ({@link #hint}); null for anything else.
     */
    static String[] helloArgs(String query) {
        if (query == null) return null;
        String v = null, nc = null, kid = null;
        boolean sawKid = false;
        for (String part : query.split("&", -1)) {
            int e = part.indexOf('=');
            if (e < 0) return null;
            String k = part.substring(0, e), val = part.substring(e + 1);
            if (k.equals("v") && v == null) v = val;
            else if (k.equals("nc") && nc == null) nc = val;
            else if (k.equals("kid") && !sawKid) { sawKid = true; kid = val; }
            else return null;
        }
        if (v == null || nc == null || !isVersion(v) || !isNonce(nc)) return null;
        return new String[] {nc, hint(kid)};
    }

    /** A hello's version argument: a positive decimal number of at most 3 digits without leading zeros. */
    static boolean isVersion(String v) {
        if (v == null || v.isEmpty() || v.length() > 3 || v.charAt(0) == '0') return false;
        for (int i = 0; i < v.length(); i++) if (v.charAt(i) < '0' || v.charAt(i) > '9') return false;
        return true;
    }

    /** The hello's request target a client sends: {@code /hermux/hello?v=1&nc=<nc>}, plus {@code &kid=<kid>} for a hint. */
    static String helloTarget(String nc, String kid) {
        return "/hermux/hello?v=1&nc=" + nc + (hint(kid) != null ? "&kid=" + kid : "");
    }

    private static boolean isWhat(String s) {
        if (s == null || s.isEmpty() || s.length() > MAX_WHAT) return false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x20 || c > 0x7e) return false;
        }
        return true;
    }

    private static boolean isHex(String s, int n) {
        if (s == null || s.length() != n) return false;
        for (int i = 0; i < n; i++) {
            char c = s.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        return true;
    }

    /**
     * The key text as used: surrounding ASCII whitespace (space, tab, CR, LF, VT, FF) removed, as Python's
     * {@code strip(" \t\r\n\x0b\x0c")} does, then refused unless it is at least {@link #MIN_KEY} printable ASCII
     * characters. The same rule on both sides means a key is either used identically or refused by both.
     */
    static String keyText(String key) {
        if (key == null) throw new IllegalArgumentException("key");
        int a = 0, z = key.length();
        while (a < z && isSpace(key.charAt(a))) a++;
        while (z > a && isSpace(key.charAt(z - 1))) z--;
        String k = key.substring(a, z);
        if (k.length() < MIN_KEY) throw new IllegalArgumentException("key");
        for (int i = 0; i < k.length(); i++) {
            char c = k.charAt(i);
            if (c < 0x21 || c > 0x7e) throw new IllegalArgumentException("key");
        }
        return k;
    }

    private static boolean isSpace(char c) {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == 0x0b || c == '\f';
    }

    private static String hex(byte[] b) {
        char[] out = new char[b.length * 2];
        for (int i = 0; i < b.length; i++) {
            out[2 * i] = HEX[(b[i] >> 4) & 0xf];
            out[2 * i + 1] = HEX[b[i] & 0xf];
        }
        return new String(out);
    }
}
